// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { parseChannel } from "@lichtblick/mcap-support";
import { compare, fromNanoSec, toNanoSec, Time } from "@lichtblick/rostime";
import { MessageEvent } from "@lichtblick/suite";

import type {
  GetBackfillMessagesArgs,
  Initialization,
  ISerializedIterableSource,
  IteratorResult,
  MessageIteratorArgs,
} from "../IIterableSource";

type Chunk = { offset: bigint; size: number; start: bigint; end: bigint };
type Reader = {
  memory: WebAssembly.Memory;
  index: (size: bigint) => number;
  load: (offset: bigint, size: number) => number;
};
type Event = MessageEvent<Uint8Array>;
type Visitor = (name: string, time: bigint, data: Uint8Array) => void;

export class RecordSource implements ISerializedIterableSource {
  public readonly sourceType = "serialized";
  readonly #chunks: Chunk[] = [];
  readonly #schemas = new Map<string, string>();
  readonly #reader: Reader;
  readonly #size: number;
  readonly #warnings: string[] = [];
  readonly #init: Initialization = {
    start: { sec: 0, nsec: 0 },
    end: { sec: 0, nsec: 0 },
    topics: [],
    topicStats: new Map(),
    datatypes: new Map(),
    profile: undefined,
    publishersByTopic: new Map(),
    alerts: [],
  };
  #visitor?: Visitor;

  public constructor(
    module: WebAssembly.Module,
    size: number,
    read: (offset: number, length: number) => Uint8Array,
  ) {
    this.#size = size;
    const decoder = new TextDecoder();
    const view = (ptr: number, len: number) => new Uint8Array(this.#reader.memory.buffer, ptr, len);
    const text = (ptr: number, len: number) => decoder.decode(view(ptr, len));
    this.#reader = new WebAssembly.Instance(module, {
      env: {
        read_at: (offset: bigint, ptr: number, len: number) => {
          if (offset < 0n || offset + BigInt(len) > BigInt(size)) {
            return 0;
          }
          const data = read(Number(offset), len);
          view(ptr, len).set(data);
          return data.length;
        },
        warning: (ptr: number, len: number) => this.#warnings.push(text(ptr, len)),
        channel: (
          p: number,
          n: number,
          t: number,
          l: number,
          s: number,
          b: number,
          count: bigint,
        ) => {
          const name = text(p, n);
          const schemaName = text(t, l).replace(/^\./, "");
          const schemaData = view(s, b).slice();
          try {
            if (schemaData.length === 0) {
              throw new Error("Missing ProtoDesc");
            }
            const parsed = parseChannel({
              messageEncoding: "protobuf",
              schema: { name: schemaName, encoding: "protobuf", data: schemaData },
            });
            for (const [key, value] of parsed.datatypes) {
              this.#init.datatypes.set(key, value);
            }
            this.#schemas.set(name, schemaName);
            this.#init.topics.push({
              name,
              schemaName,
              schemaData,
              schemaEncoding: "protobuf",
              messageEncoding: "protobuf",
            });
            this.#init.topicStats.set(name, { numMessages: Number(count) });
            this.#init.publishersByTopic.set(name, new Set([name]));
          } catch (error) {
            this.#warnings.push(name + ": " + String(error));
          }
        },
        chunk: (offset: bigint, length: bigint, start: bigint, end: bigint) => {
          if (
            length > 256n * 1024n * 1024n ||
            offset < 0n ||
            length < 0n ||
            offset + length > BigInt(size) ||
            end < start
          ) {
            throw new Error("Invalid or oversized Cyber Record chunk");
          }
          this.#chunks.push({ offset, size: Number(length), start, end });
        },
        message: (p: number, n: number, time: bigint, d: number, l: number) =>
          this.#visitor?.(text(p, n), time, view(d, l)),
      },
    }).exports as unknown as Reader;
  }

  public async initialize(): Promise<Initialization> {
    if (this.#reader.index(BigInt(this.#size)) === 0 || this.#chunks.length === 0 || this.#schemas.size === 0) {
      throw new Error(this.#warnings.join("; ") || "No readable Cyber Record messages");
    }
    this.#chunks.sort((a, b) => Number(a.start - b.start));
    this.#init.start = fromNanoSec(this.#chunks[0]!.start);
    this.#init.end = fromNanoSec(
      this.#chunks.reduce((last, c) => (c.end > last ? c.end : last), 0n),
    );
    this.#init.alerts = this.#warnings.map((message) => ({ severity: "warn", message }));
    return this.#init;
  }

  public getStart(): Time {
    return this.#init.start;
  }
  public getEnd(): Time {
    return this.#init.end;
  }

  #visit(chunk: Chunk, visitor: Visitor): void {
    this.#visitor = visitor;
    try {
      if (this.#reader.load(chunk.offset, chunk.size) === 0) {
        throw new Error("Malformed Cyber Record chunk at " + String(chunk.offset));
      }
    } finally {
      this.#visitor = undefined;
    }
  }

  #event(topic: string, time: bigint, data: Uint8Array): Event {
    const receiveTime = fromNanoSec(time);
    // Comlink transfers the result. Never transfer WASM memory or a cached view.
    return {
      topic,
      receiveTime,
      publishTime: receiveTime,
      schemaName: this.#schemas.get(topic)!,
      message: data.slice(),
      sizeInBytes: data.length,
    };
  }

  public async *messageIterator(
    args: MessageIteratorArgs,
  ): AsyncIterableIterator<IteratorResult<Uint8Array>> {
    const start = toNanoSec(args.start ?? this.#init.start);
    const end = toNanoSec(args.end ?? this.#init.end);
    if (args.topics.size === 0 || end < start) {
      return;
    }
    const pending: Event[] = [];
    const chunks = this.#chunks.filter((c) => c.end >= start && c.start <= end);
    for (const [i, chunk] of chunks.entries()) {
      if (args.abort?.aborted === true) {
        return;
      }
      this.#visit(chunk, (topic, time, data) => {
        if (time >= start && time <= end && args.topics.has(topic) && this.#schemas.has(topic)) {
          pending.push(this.#event(topic, time, data));
        }
      });
      // Hold only the tail that can overlap the following chunk.
      pending.sort((a, b) => compare(a.receiveTime, b.receiveTime));
      const next = chunks[i + 1]?.start;
      let count = 0;
      for (const msgEvent of pending) {
        if (next != undefined && toNanoSec(msgEvent.receiveTime) >= next) {
          break;
        }
        yield { type: "message-event", msgEvent };
        ++count;
      }
      pending.splice(0, count);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }

  public async getBackfillMessages(args: GetBackfillMessagesArgs): Promise<Event[]> {
    const target = toNanoSec(args.time);
    const latest = new Map<string, Event>();
    const chunks = this.#chunks
      .filter((c) => c.start <= target)
      .sort((a, b) => Number(b.end - a.end));
    for (const chunk of chunks) {
      if (args.abortSignal?.aborted === true) {
        return [];
      }
      if (
        latest.size === args.topics.size &&
        [...latest.values()].every((m) => toNanoSec(m.receiveTime) >= chunk.end)
      ) {
        break;
      }
      this.#visit(chunk, (topic, time, data) => {
        if (time > target || !args.topics.has(topic) || !this.#schemas.has(topic)) {
          return;
        }
        const old = latest.get(topic);
        if (!old || time >= toNanoSec(old.receiveTime)) {
          latest.set(topic, this.#event(topic, time, data));
        }
      });
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    return [...latest.values()].sort((a, b) => compare(a.receiveTime, b.receiveTime));
  }
}
