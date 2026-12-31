// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { v4 as uuid } from "uuid";

import { parseChannel } from "@lichtblick/mcap-support";
import { Time, fromNanoSec, toNanoSec } from "@lichtblick/rostime";
import { Immutable, MessageEvent } from "@lichtblick/suite";

import type { DesktopMedia } from "../desktopMedia";
import type { GetBackfillMessagesArgs, IteratorResult } from "./IterablePlayer/IIterableSource";
import { PLAYER_CAPABILITIES } from "./constants";
import { unpack } from "./nativePacket";
import { receiveRecord } from "./recordTransfer";
import {
  Player,
  PlayerPresence,
  PlayerState,
  PlayerStateActiveData,
  SubscribePayload,
} from "./types";

type Bridge = Pick<
  DesktopMedia,
  "startRecord" | "requestRecord" | "requestPlayback" | "closeRecord"
>;
type Header = {
  start: string;
  end: string;
  warnings: string[];
  channels: {
    name: string;
    schemaName: string;
    schema: Uint8Array;
    count: number;
  }[];
};
type Batch = {
  time: string;
  playing: boolean;
  speed: number;
  bytes: number;
  messages: { topic: string; time: string; size: number; message: unknown }[];
};
type Control = {
  topics?: string[];
  seek?: string;
  playing?: boolean;
  until?: string;
  speed?: number;
};

export class NativePlayer implements Player {
  readonly #id = uuid();
  readonly #files: File[];
  readonly #bridge: Bridge;
  readonly #names = new Map<string, string>();
  #listener?: (state: PlayerState) => Promise<void>;
  #closed = false;
  #timer?: ReturnType<typeof setTimeout>;
  #pending: Control = { topics: [] };
  #subscriptions: string[] = [];
  #revision = 0;
  #ready = false;
  #busy = false;
  // At most one packet may arrive while the previous listener is running.
  #delivery: Promise<void> = Promise.resolve();
  #restarted = false;
  #until?: string;
  #data?: PlayerStateActiveData;
  #warnings: string[] = [];
  #progress: PlayerState["progress"] = {};
  public constructor(files: File[], bridge: Bridge) {
    this.#files = files;
    this.#bridge = bridge;
  }

  public setListener(listener: (state: PlayerState) => Promise<void>): void {
    if (this.#listener) {
      throw new Error("Native player listener already registered");
    }
    this.#listener = listener;
    void this.#open().catch((err: unknown) => {
      this.#fail(err);
    });
  }
  async #emit(presence: PlayerPresence, error?: string): Promise<void> {
    if (this.#closed) {
      return;
    }
    await this.#listener?.({
      presence,
      playerId: this.#id,
      name: this.#files.map((f) => f.name).join(", "),
      fileCount: this.#files.length,
      profile: undefined,
      urlState: { sourceId: "apollo-record" },
      progress: this.#progress,
      alerts:
        error != undefined
          ? [{ severity: "error", message: error }]
          : this.#warnings.map((message) => ({ severity: "warn", message })),
      capabilities: [PLAYER_CAPABILITIES.playbackControl, PLAYER_CAPABILITIES.setSpeed],
      activeData: presence === PlayerPresence.PRESENT ? this.#data : undefined,
    });
  }
  // State can change across every awaited IPC call.
  #cancelled(signal?: AbortSignal): boolean {
    return this.#closed || signal?.aborted === true;
  }

  async #open(): Promise<void> {
    await this.#emit(PlayerPresence.INITIALIZING);
    if (this.#closed) {
      return;
    }
    const init = unpack<Header>(await this.#bridge.startRecord(this.#id, this.#files));
    if (this.#cancelled()) {
      await this.#bridge.closeRecord(this.#id);
      return;
    }
    this.#warnings = init.warnings;
    const startTime = fromNanoSec(BigInt(init.start));
    const data: PlayerStateActiveData = {
      startTime,
      endTime: fromNanoSec(BigInt(init.end)),
      currentTime: startTime,
      messages: [],
      totalBytesReceived: 0,
      lastSeekTime: Date.now(),
      speed: 1,
      isPlaying: false,
      topics: [],
      topicStats: new Map(),
      datatypes: new Map(),
      publishedTopics: new Map(),
    };
    for (const ch of init.channels) {
      this.#names.set(ch.name, ch.schemaName);
      data.topics.push({ name: ch.name, schemaName: ch.schemaName });
      data.topicStats.set(ch.name, { numMessages: ch.count });
      data.publishedTopics?.set(ch.name, new Set([ch.name]));
      try {
        const { datatypes } = parseChannel({
          messageEncoding: "protobuf",
          schema: {
            name: ch.schemaName,
            encoding: "protobuf",
            data: ch.schema,
          },
        });
        for (const [key, val] of datatypes) {
          data.datatypes.set(key, val);
        }
      } catch (err) {
        this.#warnings.push(ch.name + ": " + String(err));
      }
    }
    this.#data = data;
    this.#ready = true;
    this.#schedule(0);
  }
  #fail(error: unknown): void {
    if (!this.#closed) {
      void this.#emit(PlayerPresence.ERROR, String(error)).catch(() => undefined);
      this.close();
    }
  }
  #schedule(delay: number): void {
    if (!this.#ready || this.#busy || this.#closed) {
      return;
    }
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      void this.#tick().catch((err: unknown) => {
        this.#fail(err);
      });
    }, delay);
  }
  async #request(command: object): Promise<Batch> {
    const wire = JSON.stringify(command) ?? "{}";
    const { packet } = await receiveRecord(async (channel, secret) => ({
      packet: await this.#bridge.requestRecord(this.#id, wire, channel, secret),
    }));
    return unpack<Batch>(packet);
  }
  #events(reply: Batch): MessageEvent[] {
    return reply.messages.map((m) => {
      const receiveTime = fromNanoSec(BigInt(m.time));
      return {
        topic: m.topic,
        schemaName: this.#names.get(m.topic) ?? "",
        message: m.message,
        sizeInBytes: m.size,
        receiveTime,
        publishTime: receiveTime,
      };
    });
  }
  async #tick(): Promise<void> {
    if (this.#closed || !this.#data) {
      return;
    }
    this.#busy = true;
    const started = performance.now();
    const revision = this.#revision;
    const command = this.#pending;
    this.#pending = {};
    let response: { packet: Uint8Array; token?: string };
    try {
      const wire = JSON.stringify(command) ?? "{}";
      response = await receiveRecord(async (channel, secret) =>
        this.#bridge.requestPlayback
          ? await this.#bridge.requestPlayback(this.#id, wire, channel, secret)
          : { packet: await this.#bridge.requestRecord(this.#id, wire, channel, secret) },
      );
    } catch (error) {
      await this.#delivery;
      // Only retry a lost transport once. Decoder errors in valid replies
      // still reach the caller, including corrupt or unsupported records.
      if (this.#cancelled() || this.#restarted) {
        throw error;
      }
      this.#restarted = true;
      this.#ready = false;
      const previous = this.#data;
      await this.#emit(PlayerPresence.RECONNECTING);
      await this.#bridge.closeRecord(this.#id);
      if (this.#cancelled()) {
        return;
      }
      this.#pending = {
        seek: String(toNanoSec(previous.currentTime)),
        speed: previous.speed,
        playing: previous.isPlaying,
        ...command,
        ...this.#pending,
        topics: this.#subscriptions,
        until: this.#until,
      };
      this.#names.clear();
      this.#progress = {};
      this.#busy = false;
      await this.#open();
      return;
    }
    const received = performance.now();
    await this.#delivery;
    const { packet, token } = response;
    if (this.#cancelled()) {
      return;
    }
    if (revision !== this.#revision) {
      this.#busy = false;
      this.#schedule(0);
      return;
    }
    const parseStart = performance.now();
    const reply = unpack<Batch>(packet, this.#id, token);
    const old = this.#data;
    const messages = this.#events(reply);
    // Evictable local chunks do not indicate which parts of the file can be played.
    this.#progress = { memoryInfo: { "Native Record cache": reply.bytes } };
    this.#data = {
      ...old,
      currentTime: fromNanoSec(BigInt(reply.time)),
      isPlaying: reply.playing,
      speed: reply.speed,
      messages,
      lastSeekTime:
        command.seek != undefined || command.topics != undefined
          ? Math.max(Date.now(), old.lastSeekTime + 1)
          : old.lastSeekTime,
      totalBytesReceived: old.totalBytesReceived + messages.reduce((n, m) => n + m.sizeInBytes, 0),
    };
    const delivering = performance.now();
    // Set window.lichtblickRecordTimings = [] in DevTools for a bounded trace.
    // Only numeric metrics are retained, never message payloads.
    const timings = (
      globalThis as typeof globalThis & { lichtblickRecordTimings?: Record<string, number>[] }
    ).lichtblickRecordTimings;
    const bytes = packet.byteLength;
    const messageCount = messages.length;
    const previousTime = old.currentTime;
    const currentTime = this.#data.currentTime;
    this.#delivery = this.#emit(PlayerPresence.PRESENT)
      .then(() => {
        if (Array.isArray(timings) && timings.length < 300 && Object.isExtensible(timings)) {
          timings.push({
            started,
            advanceMs: Number(toNanoSec(currentTime) - toNanoSec(previousTime)) / 1e6,
            request: received - started,
            wait: parseStart - received,
            unpack: delivering - parseStart,
            listener: performance.now() - delivering,
            bytes,
            messages: messageCount,
          });
        }
      })
      .catch((err: unknown) => {
        this.#fail(err);
      });
    this.#busy = false;
    if (Object.keys(this.#pending).length > 0) {
      this.#schedule(0);
    } else if (reply.playing) {
      // Target a 16 ms period including IPC, listener backpressure and unpacking.
      this.#schedule(Math.max(0, 16 - (performance.now() - started)));
    }
  }
  public setSubscriptions(subs: Immutable<SubscribePayload[]>): void {
    const topics = [...new Set(subs.map((s) => s.topic))].sort();
    if (JSON.stringify(topics) === JSON.stringify(this.#subscriptions)) {
      return;
    }
    this.#subscriptions = topics;
    this.#pending.topics = topics;
    ++this.#revision;
    this.#schedule(0);
  }
  public startPlayback(): void {
    this.#pending.playing = true;
    this.#until = undefined;
    delete this.#pending.until;
    this.#schedule(0);
  }
  public pausePlayback(): void {
    this.#pending.playing = false;
    this.#until = undefined;
    delete this.#pending.until;
    this.#schedule(0);
  }
  public playUntil(t: Time): void {
    this.#pending.playing = true;
    this.#until = String(toNanoSec(t));
    this.#pending.until = this.#until;
    this.#schedule(0);
  }
  public seekPlayback(t: Time): void {
    this.#until = undefined;
    delete this.#pending.until;
    this.#pending.seek = String(toNanoSec(t));
    ++this.#revision;
    this.#schedule(0);
  }
  public setPlaybackSpeed(speed: number): void {
    this.#pending.speed = speed;
    this.#schedule(0);
  }
  public async getBackfillMessages(args: GetBackfillMessagesArgs): Promise<MessageEvent[]> {
    if (!this.#ready || this.#cancelled(args.abortSignal)) {
      return [];
    }
    const batch = await this.#request({
      op: "backfill",
      end: String(toNanoSec(args.time)),
      topics: [...args.topics.keys()],
    });
    return this.#cancelled(args.abortSignal) ? [] : this.#events(batch);
  }
  public getRawBatchIterator(
    topic: string,
    opt?: { start?: Time; end?: Time; abort?: AbortSignal },
  ): AsyncIterableIterator<IteratorResult> {
    return this.#iterate(topic, "protobuf", opt);
  }
  public getBatchIterator(
    topic: string,
    opt?: { start?: Time; end?: Time; abort?: AbortSignal },
  ): AsyncIterableIterator<IteratorResult> {
    return this.#iterate(topic, "decoded", opt);
  }
  async *#iterate(
    topic: string,
    format: "protobuf" | "decoded",
    opt?: { start?: Time; end?: Time; abort?: AbortSignal },
  ): AsyncIterableIterator<IteratorResult> {
    if (!this.#data) {
      return;
    }
    const end = toNanoSec(opt?.end ?? this.#data.endTime);
    for (
      let start = toNanoSec(opt?.start ?? this.#data.startTime);
      start <= end;
      start += 100000000n
    ) {
      if (this.#cancelled(opt?.abort)) {
        return;
      }
      const last = start + 99999999n;
      const batch = await this.#request({
        op: "range",
        format,
        topics: [topic],
        start: String(start),
        end: String(last > end ? end : last),
      });
      for (const msgEvent of this.#events(batch)) {
        if (this.#cancelled(opt?.abort)) {
          return;
        }
        yield { type: "message-event", msgEvent };
      }
    }
  }
  public close(): void {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    clearTimeout(this.#timer);
    this.#data = undefined;
    void this.#bridge.closeRecord(this.#id).catch(() => undefined);
  }
  public setPublishers(): void {}
  public setGlobalVariables(): void {}
  public setParameter(): void {
    throw new Error("Read-only Record");
  }
  public publish(): void {
    throw new Error("Read-only Record");
  }
  public async callService(): Promise<never> {
    throw new Error("Read-only Record");
  }
}
