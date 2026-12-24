// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { parseChannel } from "@lichtblick/mcap-support";
import { fromNanoSec, toNanoSec } from "@lichtblick/rostime";
import { Immutable, MessageEvent } from "@lichtblick/suite";

import {
  GetBackfillMessagesArgs,
  Initialization,
  ISerializedIterableSource,
  IteratorResult,
  MessageIteratorArgs,
  TopicWithDecodingInfo,
} from "../IIterableSource";

const loader = "foxglove:loader/loader@0.1.0";
const reader = "foxglove:loader/reader@0.1.0";
type Func = (...args: (number | bigint)[]) => number;
type Input = { size: number; read(offset: number, length: number): Uint8Array };

// Canonical ABI for the core wasm32 module emitted by wit-bindgen 0.49.
// Pointers are offsets. Never retain views over a call that could grow memory.
export class DataLoaderSource implements ISerializedIterableSource {
  public readonly sourceType = "serialized";
  private memory!: WebAssembly.Memory;
  private readonly functions = new Map<string, Func>();
  private readonly readers = new Map<number, { file: Input; offset: number }>();
  private readonly channels = new Map<number, TopicWithDecodingInfo>();
  private readonly iterators = new Set<number>();
  private handle?: number;
  private closed = false;
  private nextReader = 1;
  public constructor(
    private readonly url: string,
    private readonly files: Map<string, Input>,
  ) {}
  private view() {
    return new DataView(this.memory.buffer);
  }
  private bytes(ptr: number, len: number) {
    return new Uint8Array(this.memory.buffer, ptr, len);
  }
  private string(ptr: number, len: number) {
    return new TextDecoder().decode(this.bytes(ptr, len));
  }
  private text(p: number) {
    return this.string(this.view().getUint32(p, true), this.view().getUint32(p + 4, true));
  }
  private list<T>(p: number, stride: number, read: (offset: number) => T): T[] {
    const base = this.view().getUint32(p, true);
    const length = this.view().getUint32(p + 4, true);
    this.bytes(base, length * stride);
    return Array.from({ length }, (_, i) => read(base + i * stride));
  }
  private call(name: string, ...args: (number | bigint)[]) {
    const fn = this.functions.get(name);
    if (!fn) {
      throw new Error("Missing " + name);
    }
    return fn(...args) >>> 0;
  }
  private alloc(length: number, align: number) {
    return length === 0 ? align : this.call("cabi_realloc", 0, 0, align, length);
  }
  private imports(): WebAssembly.Imports {
    const get = (id: number) => {
      const entry = this.readers.get(id);
      if (!entry) {
        throw new Error("Unknown reader");
      }
      return entry;
    };
    const log = (level: "log" | "warn" | "error") => (p: number, n: number) => {
      console[level](this.string(p, n));
    };
    return {
      ["foxglove:loader/console@0.1.0"]: {
        log: log("log"),
        warn: log("warn"),
        error: log("error"),
      },
      [reader]: {
        open: (p: number, n: number) => {
          const name = this.string(p, n);
          const file = this.files.get(name);
          if (!file) {
            throw new Error("File not selected: " + name);
          }
          const id = this.nextReader++;
          this.readers.set(id, { file, offset: 0 });
          return id;
        },
        "[resource-drop]reader": (id: number) => this.readers.delete(id),
        "[method]reader.size": (id: number) => BigInt(get(id).file.size),
        "[method]reader.position": (id: number) => BigInt(get(id).offset),
        "[method]reader.seek": (id: number, pos: bigint) => {
          const entry = get(id);
          entry.offset = Math.min(Number(BigInt.asUintN(64, pos)), entry.file.size);
          return BigInt(entry.offset);
        },
        "[method]reader.read": (id: number, p: number, n: number) => {
          const entry = get(id);
          const dest = this.bytes(p >>> 0, n >>> 0);
          const data = entry.file.read(
            entry.offset,
            Math.min(dest.length, entry.file.size - entry.offset),
          );
          dest.set(data);
          entry.offset += data.length;
          return BigInt(data.length);
        },
      },
      // Guest-owned handles use their representation as identity within this instance.
      ["[export]" + loader]: {
        "[resource-new]data-loader": (rep: number) => rep,
        "[resource-new]message-iterator": (rep: number) => rep,
        "[resource-drop]data-loader": (rep: number) =>
          this.call(loader + "#[dtor]data-loader", rep),
        "[resource-drop]message-iterator": (rep: number) =>
          this.call(loader + "#[dtor]message-iterator", rep),
      },
    };
  }
  private method<T>(name: string, args: (number | bigint)[], decode: (ptr: number) => T): T {
    const key = loader + "#[method]" + name;
    const ptr = this.call(key, ...args);
    try {
      return decode(ptr);
    } finally {
      this.call("cabi_post_" + key, ptr);
    }
  }
  private result(ptr: number, alignment: number) {
    if (this.view().getUint8(ptr) !== 0) {
      throw new Error(this.text(ptr + alignment));
    }
    return ptr + alignment;
  }
  public async initialize(): Promise<Initialization> {
    if (this.closed || this.handle != undefined) {
      throw new Error("Inactive or already initialized loader");
    }
    const raw = atob(this.url.split(",")[1] ?? "");
    const mod = await WebAssembly.compile(Uint8Array.from(raw, (c) => c.charCodeAt(0)));
    const imports = this.imports();
    for (const item of WebAssembly.Module.imports(mod)) {
      if (typeof imports[item.module]?.[item.name] !== "function") {
        throw new Error("Unsupported Data Loader import " + item.module + "." + item.name);
      }
    }
    const { exports } = await WebAssembly.instantiate(mod, imports);
    if (!this.active()) {
      throw new Error("Loader closed");
    }
    if (!(exports.memory instanceof WebAssembly.Memory)) {
      throw new Error("Missing Data Loader memory");
    }
    this.memory = exports.memory;
    const methods = [
      "data-loader.initialize",
      "data-loader.create-iterator",
      "data-loader.get-backfill",
      "message-iterator.next",
    ].map((n) => loader + "#[method]" + n);
    for (const key of [
      "cabi_realloc",
      loader + "#[constructor]data-loader",
      loader + "#[dtor]data-loader",
      loader + "#[dtor]message-iterator",
      ...methods,
      ...methods.map((n) => "cabi_post_" + n),
    ]) {
      const fn = exports[key];
      if (typeof fn !== "function") {
        throw new Error("Unsupported Data Loader ABI, expected " + key);
      }
      this.functions.set(key, fn as Func);
    }
    const paths = this.alloc(this.files.size * 8, 4);
    let pos = paths;
    for (const path of this.files.keys()) {
      const data = new TextEncoder().encode(path);
      const ptr = this.alloc(data.length, 1);
      this.bytes(ptr, data.length).set(data);
      this.view().setUint32(pos, ptr, true);
      this.view().setUint32(pos + 4, data.length, true);
      pos += 8;
    }
    this.handle = this.call(loader + "#[constructor]data-loader", paths, this.files.size);
    try {
      return this.method("data-loader.initialize", [this.handle], (ptr) =>
        this.metadata(this.result(ptr, 8)),
      );
    } catch (error) {
      await this.terminate();
      throw error;
    }
  }
  private metadata(p: number): Initialization {
    const v = this.view();
    const schemas = new Map(
      this.list(
        p + 8,
        28,
        (s) =>
          [
            v.getUint16(s, true),
            {
              schemaName: this.text(s + 4),
              schemaEncoding: this.text(s + 12),
              schemaData: this.bytes(v.getUint32(s + 20, true), v.getUint32(s + 24, true)).slice(),
            },
          ] as const,
      ),
    );
    const topicStats: Initialization["topicStats"] = new Map();
    const names = new Set<string>();
    const topics = this.list(p, 40, (c) => {
      const id = v.getUint16(c, true);
      const name = this.text(c + 8);
      const schema = v.getUint8(c + 2) !== 0 ? schemas.get(v.getUint16(c + 4, true)) : undefined;
      if (v.getUint8(c + 2) !== 0 && !schema) {
        throw new Error("Unknown schema for " + name);
      }
      if (names.has(name) || this.channels.has(id)) {
        throw new Error("Duplicate channel or topic " + name);
      }
      names.add(name);
      const topic = {
        name,
        schemaName: schema?.schemaName,
        messageEncoding: this.text(c + 16),
        ...schema,
      };
      this.channels.set(id, topic);
      if (v.getUint8(c + 24) !== 0) {
        topicStats.set(name, {
          numMessages: Number(v.getBigUint64(c + 32, true)),
        });
      }
      return topic;
    });
    const datatypes: Initialization["datatypes"] = new Map();
    const alerts: Initialization["alerts"] = this.list(p + 32, 24, (a) => ({
      severity: (["info", "warn", "error"] as const)[v.getUint8(a)] ?? "error",
      message: this.text(a + 4),
      tip: v.getUint8(a + 12) !== 0 ? this.text(a + 16) : undefined,
    }));
    // Serialized sources must also expose parsed type definitions to the player.
    // The player creates its own message deserializers from the same raw schemas.
    for (const topic of topics) {
      const { schemaName, schemaEncoding, schemaData, messageEncoding } = topic;
      try {
        const { datatypes: channelDatatypes } = parseChannel({
          messageEncoding,
          schema:
            schemaName != undefined && schemaEncoding != undefined && schemaData != undefined
              ? { name: schemaName, encoding: schemaEncoding, data: schemaData }
              : undefined,
        });
        for (const [name, definition] of channelDatatypes) {
          if (!datatypes.has(name)) {
            datatypes.set(name, definition);
          }
        }
      } catch (error) {
        alerts.push({
          severity: "error",
          message: `Error parsing schema for topic ${topic.name}: ${String(error)}`,
        });
      }
    }
    return {
      topics,
      topicStats,
      start: fromNanoSec(v.getBigUint64(p + 16, true)),
      end: fromNanoSec(v.getBigUint64(p + 24, true)),
      datatypes,
      publishersByTopic: new Map(),
      profile: undefined,
      alerts,
    };
  }
  private message(p: number): MessageEvent<Uint8Array> {
    const v = this.view();
    const topic = this.channels.get(v.getUint16(p, true));
    if (!topic) {
      throw new Error("Unknown message channel");
    }
    const data = this.bytes(v.getUint32(p + 24, true), v.getUint32(p + 28, true)).slice();
    return {
      topic: topic.name,
      schemaName: topic.schemaName ?? "",
      receiveTime: fromNanoSec(v.getBigUint64(p + 8, true)),
      publishTime: fromNanoSec(v.getBigUint64(p + 16, true)),
      message: data,
      sizeInBytes: data.length,
    };
  }
  private active(args: Pick<Immutable<MessageIteratorArgs>, "abort"> = {}) {
    return !this.closed && args.abort?.aborted !== true;
  }
  private selection({ topics }: Immutable<MessageIteratorArgs>) {
    const ids = Array.from(this.channels).filter(([, topic]) => topics.has(topic.name));
    const p = this.alloc(ids.length * 2, 2);
    ids.forEach(([id], i) => {
      this.view().setUint16(p + i * 2, id, true);
    });
    return [p, ids.length] as const;
  }
  public async *messageIterator(
    args: Immutable<MessageIteratorArgs>,
  ): AsyncIterableIterator<IteratorResult<Uint8Array>> {
    if (this.closed || this.handle == undefined || args.abort?.aborted === true) {
      return;
    }
    const [p, count] = this.selection(args);
    if (count === 0) {
      return;
    }
    const { start, end } = args;
    const id = this.method(
      "data-loader.create-iterator",
      [
        this.handle,
        start ? 1 : 0,
        start ? toNanoSec(start) : 0n,
        end ? 1 : 0,
        end ? toNanoSec(end) : 0n,
        p,
        count,
      ],
      (r) => this.view().getUint32(this.result(r, 4), true),
    );
    this.iterators.add(id);
    try {
      while (this.active(args)) {
        const msgEvent = this.method("message-iterator.next", [id], (r) =>
          this.view().getUint8(r) !== 0 ? this.message(this.result(r + 8, 8)) : undefined,
        );
        if (!msgEvent) {
          return;
        }
        yield { type: "message-event", msgEvent };
      }
    } finally {
      if (this.iterators.delete(id)) {
        this.call(loader + "#[dtor]message-iterator", id);
      }
    }
  }
  public async getBackfillMessages(
    args: Immutable<GetBackfillMessagesArgs>,
  ): Promise<MessageEvent<Uint8Array>[]> {
    if (this.closed || this.handle == undefined || args.abortSignal?.aborted === true) {
      return [];
    }
    const [p, count] = this.selection(args);
    if (count === 0) {
      return [];
    }
    return this.method(
      "data-loader.get-backfill",
      [this.handle, toNanoSec(args.time), p, count],
      (r) => this.list(this.result(r, 4), 32, (m) => this.message(m)),
    );
  }
  public async terminate(): Promise<void> {
    if (!this.active()) {
      return;
    }
    this.closed = true;
    try {
      for (const id of this.iterators) {
        this.call(loader + "#[dtor]message-iterator", id);
      }
      if (this.handle != undefined) {
        this.call(loader + "#[dtor]data-loader", this.handle);
      }
    } finally {
      this.iterators.clear();
      this.readers.clear();
      this.functions.clear();
      this.files.clear();
      this.channels.clear();
    }
  }
}
