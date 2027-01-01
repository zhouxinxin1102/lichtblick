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

type Chunk = {
  offset: bigint;
  size: number;
  start: bigint;
  end: bigint;
  lazy: boolean;
  locators?: Locator[];
};
export type RecordTimeAxis = "recorded" | "measured" | "published";
export type RecordTimelineOptions = { axis: RecordTimeAxis; rules: string };
type Locator = {
  topic: string;
  time: bigint;
  offset: number;
  length: number;
  published?: bigint;
};

function boundary(entries: readonly Locator[], time: bigint, inclusive: boolean): number {
  let lo = 0;
  let hi = entries.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    const value = entries[mid]!.time;
    if (value < time || (inclusive && value === time)) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

type Reader = {
  memory: WebAssembly.Memory;
  index: (size: bigint) => number;
  timeline: (size: bigint, axis: number) => number;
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
  #locators?: Locator[];
  readonly #byTopic = new Map<string, Locator[]>();

  public constructor(
    module: WebAssembly.Module,
    size: number,
    private readonly read: (offset: number, length: number) => Uint8Array,
    private readonly options: RecordTimelineOptions = {
      axis: "recorded",
      rules: "",
    },
  ) {
    this.#size = size;
    const decoder = new TextDecoder();
    const config = new TextEncoder().encode(options.rules);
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
          countsKnown: number,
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
              schema: {
                name: schemaName,
                encoding: "protobuf",
                data: schemaData,
              },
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
            if (countsKnown !== 0) {
              this.#init.topicStats.set(name, { numMessages: Number(count) });
            }
            this.#init.publishersByTopic.set(name, new Set([name]));
          } catch (error) {
            this.#warnings.push(name + ": " + String(error));
          }
        },
        chunk: (offset: bigint, length: bigint, start: bigint, end: bigint, lazy: number) => {
          if (
            length > 256n * 1024n * 1024n ||
            offset < 0n ||
            length < 0n ||
            offset + length > BigInt(size) ||
            end < start
          ) {
            throw new Error("Invalid or oversized Cyber Record chunk");
          }
          this.#chunks.push({ offset, size: Number(length), start, end, lazy: lazy !== 0 });
        },
        config_len: () => config.length,
        read_config: (ptr: number, len: number) => view(ptr, len).set(config),
        locator: (
          p: number,
          n: number,
          time: bigint,
          offset: bigint,
          length: number,
          published: bigint,
          hasPublished: number,
        ) => {
          const topic = text(p, n);
          if (!this.#schemas.has(topic)) {
            return;
          }
          if (offset < 0n || offset + BigInt(length) > BigInt(size)) {
            throw new Error("Invalid Record message locator");
          }
          const entry = {
            topic,
            time,
            offset: Number(offset),
            length,
            published: hasPublished !== 0 ? published : undefined,
          };
          this.#locators!.push(entry);
          let entries = this.#byTopic.get(topic);
          if (!entries) {
            entries = [];
            this.#byTopic.set(topic, entries);
          }
          entries.push(entry);
        },
        message: (p: number, n: number, time: bigint, d: number, l: number) =>
          this.#visitor?.(text(p, n), time, view(d, l)),
      },
    }).exports as unknown as Reader;
  }

  public async initialize(): Promise<Initialization> {
    if (
      this.#reader.index(BigInt(this.#size)) === 0 ||
      this.#chunks.length === 0 ||
      this.#schemas.size === 0
    ) {
      throw new Error(this.#warnings.join("; ") || "No readable Cyber Record messages");
    }
    this.#chunks.sort((a, b) => Number(a.start - b.start));
    this.#init.start = fromNanoSec(this.#chunks[0]!.start);
    this.#init.end = fromNanoSec(
      this.#chunks.reduce((last, c) => (c.end > last ? c.end : last), 0n),
    );
    if (this.options.axis !== "recorded") {
      this.#buildTimeline();
      if (this.#locators!.length === 0) {
        throw new Error("No readable timeline messages");
      }
      this.#init.start = fromNanoSec(this.#locators![0]!.time);
      this.#init.end = fromNanoSec(this.#locators!.at(-1)!.time);
    }
    this.#init.alerts = this.#warnings.map((message) => ({
      severity: "warn",
      message,
    }));
    return this.#init;
  }

  public getStart(): Time {
    return this.#init.start;
  }
  public getEnd(): Time {
    return this.#init.end;
  }

  #buildTimeline(): void {
    if (this.#locators) {
      return;
    }
    this.#locators = [];
    try {
      const axes = ["recorded", "measured", "published"];
      if (!this.#reader.timeline(BigInt(this.#size), axes.indexOf(this.options.axis))) {
        throw new Error(this.#warnings.at(-1) ?? "Record timeline scan failed");
      }
    } catch (error) {
      this.#locators = undefined;
      this.#byTopic.clear();
      throw error;
    }
  }

  public async getAdjacentMessageTime(
    topic: string,
    time: Time,
    direction: "previous" | "next",
  ): Promise<Time | undefined> {
    this.#buildTimeline();
    const entries = this.#byTopic.get(topic) ?? [];
    const index =
      direction === "previous"
        ? boundary(entries, toNanoSec(time), false) - 1
        : boundary(entries, toNanoSec(time), true);
    const entry = entries[index];
    return entry ? fromNanoSec(entry.time) : undefined;
  }

  #indexedEvent(entry: Locator): Event {
    const raw = this.read(entry.offset, entry.length);
    if (raw.length !== entry.length) {
      throw new Error("Truncated Record message payload");
    }
    const event = this.#event(entry.topic, entry.time, raw);
    return {
      ...event,
      publishTime: entry.published == undefined ? undefined : fromNanoSec(entry.published),
    };
  }

  #resolveChunk(chunk: Chunk): void {
    if (!chunk.lazy) {
      return;
    }
    const header = (offset: bigint, expected: number): bigint => {
      if (offset < 0n || offset + 16n > BigInt(this.#size)) {
        throw new Error("Invalid Cyber Record section offset");
      }
      const bytes = this.read(Number(offset), 16);
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      if (bytes.length !== 16 || view.getUint32(0, true) !== expected) {
        throw new Error("Invalid Cyber Record section header");
      }
      return view.getBigUint64(8, true);
    };
    const body = chunk.offset + 16n + header(chunk.offset, 1);
    const size = header(body, 2);
    if (size > 256n * 1024n * 1024n || body + 16n + size > BigInt(this.#size)) {
      throw new Error("Invalid or oversized Cyber Record chunk");
    }
    chunk.offset = body + 16n;
    chunk.size = Number(size);
    chunk.lazy = false;
  }

  #indexChunk(chunk: Chunk): Locator[] {
    if (chunk.locators) {
      return chunk.locators;
    }
    this.#resolveChunk(chunk);

    const chunkStart = Number(chunk.offset);
    const chunkEnd = chunkStart + chunk.size;
    const decoder = new TextDecoder();
    const locators: Locator[] = [];

    // Small buffered window avoids excessive read() calls on tiny headers while
    // skipping large message payloads via offset arithmetic without reading them.
    const WINDOW_SIZE = 4096;
    let buf = new Uint8Array(0);
    let bufStart = 0;

    const ensure = (pos: number, needed: number, limit: number): void => {
      const avail = bufStart + buf.length - pos;
      if (avail >= needed) {
        return;
      }
      const toRead = Math.min(Math.max(needed, WINDOW_SIZE), limit - pos);
      if (toRead <= 0) {
        throw new Error("Malformed Cyber Record chunk at " + String(chunk.offset));
      }
      buf = this.read(pos, toRead);
      bufStart = pos;
      if (buf.length < needed) {
        throw new Error("Malformed Cyber Record chunk at " + String(chunk.offset));
      }
    };

    const readByte = (pos: number, limit: number): number => {
      ensure(pos, 1, limit);
      return buf[pos - bufStart]!;
    };

    const readVarint = (pos: number, limit: number): [bigint, number] => {
      let value = 0n;
      let shift = 0n;
      let cur = pos;
      while (shift < 70n) {
        if (cur >= limit) {
          throw new Error("Malformed Cyber Record chunk at " + String(chunk.offset));
        }
        const byte = readByte(cur++, limit);
        value |= BigInt(byte & 0x7f) << shift;
        if ((byte & 0x80) === 0) {
          return [value, cur];
        }
        shift += 7n;
      }
      throw new Error("Malformed Cyber Record chunk at " + String(chunk.offset));
    };

    const readBytes = (pos: number, len: number, limit: number): Uint8Array => {
      if (pos + len > limit) {
        throw new Error("Malformed Cyber Record chunk at " + String(chunk.offset));
      }
      if (pos >= bufStart && pos + len <= bufStart + buf.length) {
        return buf.subarray(pos - bufStart, pos - bufStart + len);
      }
      return this.read(pos, len);
    };

    const skipField = (pos: number, wire: number, limit: number): number => {
      switch (wire) {
        case 0: {
          const [, next] = readVarint(pos, limit);
          return next;
        }
        case 1:
          if (pos + 8 > limit) {
            throw new Error("Malformed Cyber Record chunk at " + String(chunk.offset));
          }
          return pos + 8;
        case 2: {
          const [len, afterLen] = readVarint(pos, limit);
          const next = afterLen + Number(len);
          if (next > limit) {
            throw new Error("Malformed Cyber Record chunk at " + String(chunk.offset));
          }
          return next;
        }
        case 5:
          if (pos + 4 > limit) {
            throw new Error("Malformed Cyber Record chunk at " + String(chunk.offset));
          }
          return pos + 4;
        default:
          throw new Error("Malformed Cyber Record chunk at " + String(chunk.offset));
      }
    };

    let pos = chunkStart;
    while (pos < chunkEnd) {
      const [tag, afterTag] = readVarint(pos, chunkEnd);
      const field = Number(tag >> 3n);
      const wire = Number(tag & 7n);
      if (field === 1 && wire === 2) {
        const [msgLen, msgStart] = readVarint(afterTag, chunkEnd);
        const msgEnd = msgStart + Number(msgLen);
        if (msgEnd > chunkEnd) {
          throw new Error("Malformed Cyber Record chunk at " + String(chunk.offset));
        }
        let mpos = msgStart;
        let topic = "";
        let time = 0n;
        let payloadOffset = msgEnd;
        let payloadLength = 0;
        while (mpos < msgEnd) {
          const [mtag, mafterTag] = readVarint(mpos, msgEnd);
          const mfield = Number(mtag >> 3n);
          const mwire = Number(mtag & 7n);
          if (mfield === 1 && mwire === 2) {
            const [len, afterLen] = readVarint(mafterTag, msgEnd);
            const n = Number(len);
            topic = decoder.decode(readBytes(afterLen, n, msgEnd));
            mpos = afterLen + n;
          } else if (mfield === 2 && mwire === 0) {
            const [val, next] = readVarint(mafterTag, msgEnd);
            time = val;
            mpos = next;
          } else if (mfield === 3 && mwire === 2) {
            const [len, afterLen] = readVarint(mafterTag, msgEnd);
            payloadOffset = afterLen;
            payloadLength = Number(len);
            mpos = afterLen + payloadLength;
            if (mpos > msgEnd) {
              throw new Error("Malformed Cyber Record chunk at " + String(chunk.offset));
            }
          } else {
            mpos = skipField(mafterTag, mwire, msgEnd);
          }
        }
        if (this.#schemas.has(topic)) {
          locators.push({ topic, time, offset: payloadOffset, length: payloadLength });
        }
        pos = msgEnd;
      } else {
        pos = skipField(afterTag, wire, chunkEnd);
      }
    }

    locators.sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
    chunk.locators = locators;
    return locators;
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
    if (this.options.axis !== "recorded") {
      const entries = this.#locators!;
      const last = boundary(entries, end, true);
      for (let i = boundary(entries, start, false); i < last; i++) {
        if (args.abort?.aborted === true) {
          return;
        }
        const entry = entries[i]!;
        if (args.topics.has(entry.topic)) {
          yield { type: "message-event", msgEvent: this.#indexedEvent(entry) };
        }
        if (i % 256 === 0) {
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
        }
      }
      return;
    }
    const pending: Locator[] = [];
    const chunks = this.#chunks.filter((c) => c.end >= start && c.start <= end);
    for (const [i, chunk] of chunks.entries()) {
      if (args.abort?.aborted === true) {
        return;
      }
      const locators = this.#indexChunk(chunk);
      const last = boundary(locators, end, true);
      for (let j = boundary(locators, start, false); j < last; j++) {
        const entry = locators[j]!;
        if (args.topics.has(entry.topic)) {
          pending.push(entry);
        }
      }
      // Hold only the tail that can overlap the following chunk.
      pending.sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
      const next = chunks[i + 1]?.start;
      let count = 0;
      for (const entry of pending) {
        if (next != undefined && entry.time >= next) {
          break;
        }
        if (args.abort?.aborted === true) {
          return;
        }
        yield { type: "message-event", msgEvent: this.#indexedEvent(entry) };
        ++count;
      }
      pending.splice(0, count);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }

  public async getBackfillMessages(args: GetBackfillMessagesArgs): Promise<Event[]> {
    const target = toNanoSec(args.time);
    if (this.options.axis !== "recorded") {
      const events: Event[] = [];
      for (const topic of args.topics.keys()) {
        if (args.abortSignal?.aborted === true) {
          return [];
        }
        const entries = this.#byTopic.get(topic) ?? [];
        const entry = entries[boundary(entries, target, true) - 1];
        if (entry) {
          events.push(this.#indexedEvent(entry));
        }
      }
      return events.sort((a, b) => compare(a.receiveTime, b.receiveTime));
    }
    const latest = new Map<string, Locator>();
    const chunks = this.#chunks
      .filter((c) => c.start <= target)
      .sort((a, b) => Number(b.end - a.end));
    for (const chunk of chunks) {
      if (args.abortSignal?.aborted === true) {
        return [];
      }
      if (
        latest.size === args.topics.size &&
        [...latest.values()].every((m) => m.time >= chunk.end)
      ) {
        break;
      }
      const locators = this.#indexChunk(chunk);
      const last = boundary(locators, target, true);
      for (let j = last - 1; j >= 0; j--) {
        const entry = locators[j]!;
        if (!args.topics.has(entry.topic)) {
          continue;
        }
        const old = latest.get(entry.topic);
        if (!old || entry.time > old.time) {
          latest.set(entry.topic, entry);
        }
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    return [...latest.values()]
      .sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0))
      .map((entry) => this.#indexedEvent(entry));
  }
}
