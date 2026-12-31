// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { v4 as uuid } from "uuid";

import { parseChannel } from "@lichtblick/mcap-support";
import { Time, fromNanoSec, toNanoSec } from "@lichtblick/rostime";
import { Immutable, MessageEvent } from "@lichtblick/suite";

import { type DesktopMedia, rememberRecordBytes } from "../desktopMedia";
import type { GetBackfillMessagesArgs, IteratorResult } from "./IterablePlayer/IIterableSource";
import { PLAYER_CAPABILITIES } from "./constants";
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
  ranges: [string, string][];
  messages: { topic: string; time: string; size: number; message: unknown }[];
};
type Control = {
  topics?: string[];
  seek?: string;
  playing?: boolean;
  until?: string;
  speed?: number;
};

function unpack<T>(packet: Uint8Array, session?: string, token?: string): T {
  const end = 4 + new DataView(packet.buffer, packet.byteOffset, packet.length).getUint32(0, true);
  if (end > packet.length) {
    throw new Error("Truncated native metadata");
  }
  const value = JSON.parse(
    new TextDecoder().decode(packet.subarray(4, end)),
    (_key, v: unknown) => {
      if (v == null || typeof v !== "object") {
        return v;
      }
      if ("$bytes" in v) {
        const [offset, len] = v.$bytes as [number, number];
        if (
          !Number.isSafeInteger(offset) ||
          !Number.isSafeInteger(len) ||
          offset < 0 ||
          len < 0 ||
          offset + len > packet.length - end
        ) {
          throw new Error("Invalid native byte range");
        }
        // A sole large payload can own the packet. Never share a detachable
        // backing buffer across sibling messages or retain it for a tiny field.
        const bytes =
          len >= 65536 && offset === 0 && len === packet.length - end
            ? packet.subarray(end)
            : packet.slice(end + offset, end + offset + len);
        if (session && token && len >= 4096) {
          rememberRecordBytes(bytes, { session, token, offset: end + offset, length: len });
        }
        return bytes;
      }
      if ("$int" in v) {
        return BigInt(v.$int as string);
      }
      if ("$map" in v) {
        return Object.fromEntries(v.$map as [string, unknown][]);
      }
      if ("$float" in v) {
        return v.$float === "inf" ? Infinity : v.$float === "-inf" ? -Infinity : NaN;
      }
      return v;
    },
  ) as T & { error?: string };
  if (value.error != undefined) {
    throw new Error(value.error);
  }
  return value;
}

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
    const { packet, token } = response;
    if (this.#cancelled()) {
      return;
    }
    if (revision !== this.#revision) {
      this.#busy = false;
      this.#schedule(0);
      return;
    }
    const reply = unpack<Batch>(packet, this.#id, token);
    const old = this.#data;
    const messages = this.#events(reply);
    const start = toNanoSec(old.startTime);
    const fraction = (ns: string) =>
      Number(BigInt(ns) - start) / Math.max(1, Number(toNanoSec(old.endTime) - start));
    this.#progress = {
      memoryInfo: { "Native Record cache": reply.bytes },
      fullyLoadedFractionRanges: reply.ranges
        .map(([a, b]) => ({ start: fraction(a), end: fraction(b) }))
        .sort((a, b) => a.start - b.start),
    };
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
    await this.#emit(PlayerPresence.PRESENT);
    this.#busy = false;
    if (Object.keys(this.#pending).length > 0) {
      this.#schedule(0);
    } else if (reply.playing) {
      this.#schedule(16);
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
