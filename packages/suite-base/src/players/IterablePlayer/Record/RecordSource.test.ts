// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { readFileSync } from "fs";
import path from "path";

import { mockTopicSelection } from "@lichtblick/suite-base/test/mocks/mockTopicSelection";

import { DeserializingIterableSource } from "../DeserializingIterableSource";
import { RecordSource } from "./RecordSource";

const wasm = new WebAssembly.Module(
  new Uint8Array(readFileSync(path.join(__dirname, "reader.wasm"))),
);
const demo = readFileSync(path.join(__dirname, "demo.record"));
const topics = mockTopicSelection("/demo/point", "/demo/status");
function open(data = demo) {
  return new DeserializingIterableSource(
    new RecordSource(wasm, data.length, (offset, len) => data.subarray(offset, offset + len)),
  );
}

it("plays Cyber Record with embedded descriptors and preserves nanosecond ordering", async () => {
  const player = open();
  const init = await player.initialize();
  expect(init.alerts).toEqual([]);
  expect(init.topics.map((t) => t.name).sort()).toEqual([...topics.keys()]);
  const events = [];
  for await (const item of player.messageIterator({ topics })) {
    if (item.type === "message-event") {
      events.push(item.msgEvent);
    }
  }
  expect(events).toHaveLength(30);
  expect(events[0]).toMatchObject({ schemaName: "demo.Point", message: { label: "point-0" } });
  expect(events[29]).toMatchObject({
    schemaName: "demo.Status",
    receiveTime: { sec: 1700000001, nsec: 410000000 },
    message: { ok: true, text: "ok" },
  });
  expect(events[28]?.message).toMatchObject({ x: 14, y: 28 });
});

it("filters by inclusive time and topic, then backfills both topics after a backward seek", async () => {
  const player = open();
  await player.initialize();
  const time = { sec: 1700000001, nsec: 0 };
  const items = [];
  for await (const item of player.messageIterator({
    topics: mockTopicSelection("/demo/point"),
    start: time,
    end: time,
  })) {
    items.push(item);
  }
  expect(items).toMatchObject([{ msgEvent: { message: { label: "point-10" } } }]);
  const result = await player.getBackfillMessages({
    topics,
    time: { sec: 1700000000, nsec: 500000000 },
  });
  expect(result).toMatchObject([{ message: { text: "ok" } }, { message: { label: "point-5" } }]);
});

it("recovers complete chunks without the trailing index", async () => {
  let end = 2064;
  while (demo.readUInt32LE(end) !== 3) {
    end += 16 + Number(demo.readBigUInt64LE(end + 8));
  }
  const player = open(demo.subarray(0, end));
  const init = await player.initialize();
  expect(init.alerts.length).toBeGreaterThan(0);
  let count = 0;
  for await (const item of player.messageIterator({ topics })) {
    if (item.type === "message-event") {
      ++count;
    }
  }
  expect(count).toBe(30);
});

it("rejects non-record input", async () => {
  await expect(open(Buffer.from("invalid")).initialize()).rejects.toThrow();
});

it("reads only the relevant chunk and reuses cached locators for direct payload reads", async () => {
  const read = jest.fn((offset: number, len: number) => demo.subarray(offset, offset + len));
  const source = new RecordSource(wasm, demo.length, read);
  const { start } = await source.initialize();
  read.mockClear();
  const messages = [];
  for await (const item of source.messageIterator({ topics, start, end: start })) {
    messages.push(item);
  }
  expect(messages).toHaveLength(1);
  const firstReadBytes = read.mock.calls.reduce((sum, [, len]) => sum + len, 0);
  expect(firstReadBytes).toBeLessThan(demo.length);

  read.mockClear();
  const replay = [];
  for await (const item of source.messageIterator({ topics, start, end: start })) {
    replay.push(item);
  }
  expect(replay).toHaveLength(1);
  expect(read).toHaveBeenCalledTimes(1);
  expect(read.mock.calls[0]![1]).toBeLessThan(100);
});

it("reports unsupported compression instead of playing an empty timeline", async () => {
  const compressed = Buffer.from(demo);
  // Field 3 of the fixture header is the compression enum.
  compressed[21] = 1;
  await expect(open(compressed).initialize()).rejects.toThrow("Compressed Cyber Record");
});

it("steps strictly on the selected topic, reusing the index without further file reads", async () => {
  const read = jest.fn((offset: number, len: number) => demo.subarray(offset, offset + len));
  const source = new RecordSource(wasm, demo.length, read);
  const { start } = await source.initialize();
  expect(await source.getAdjacentMessageTime("/demo/point", start, "previous")).toBeUndefined();
  expect(await source.getAdjacentMessageTime("/demo/point", start, "next")).toEqual({
    sec: 1700000000,
    nsec: 100000000,
  });
  read.mockClear();
  expect(await source.getAdjacentMessageTime("/demo/status", start, "next")).toEqual({
    sec: 1700000000,
    nsec: 10000000,
  });
  expect(read).not.toHaveBeenCalled();
});

it("orders and backfills using configured embedded timestamps and reads raw locators", async () => {
  const read = jest.fn((offset: number, len: number) => demo.subarray(offset, offset + len));
  const source = new RecordSource(wasm, demo.length, read, {
    axis: "measured",
    rules:
      "topic /demo/point measured 1 float64 s\ntype demo.Status measured 3 varint s\ntopic /demo/point published 2 float64 s",
  });
  const player = new DeserializingIterableSource(source);
  const init = await player.initialize();
  expect(init.start).toEqual({ sec: 0, nsec: 0 });
  expect(init.end).toEqual({ sec: 14, nsec: 0 });
  read.mockClear();
  const events = [];
  for await (const item of player.messageIterator({
    topics: mockTopicSelection("/demo/point"),
    start: { sec: 5, nsec: 0 },
    end: { sec: 5, nsec: 0 },
  })) {
    events.push(item);
  }
  expect(events).toMatchObject([
    {
      msgEvent: {
        receiveTime: { sec: 5, nsec: 0 },
        publishTime: { sec: 10, nsec: 0 },
        message: { label: "point-5" },
      },
    },
  ]);
  expect(read).toHaveBeenCalledTimes(1);
  expect(read.mock.calls[0]![1]).toBeLessThan(100);
  expect(await source.getAdjacentMessageTime("/demo/point", { sec: 5, nsec: 0 }, "next")).toEqual({
    sec: 6,
    nsec: 0,
  });
  const backfill = await player.getBackfillMessages({ topics, time: { sec: 5, nsec: 0 } });
  expect(backfill).toHaveLength(2);
  expect(backfill.find((item) => item.topic === "/demo/point")?.message).toMatchObject({
    label: "point-5",
  });
});

it("uses publication time as an independent axis and warns about recording-time fallback", async () => {
  const source = new RecordSource(
    wasm,
    demo.length,
    (offset, len) => demo.subarray(offset, offset + len),
    {
      axis: "published",
      rules: "topic /demo/point published 2 float64 s",
    },
  );
  const init = await source.initialize();
  expect(init.alerts.some((alert) => alert.message.includes("/demo/status"))).toBe(true);
  const items = [];
  for await (const item of source.messageIterator({
    topics: mockTopicSelection("/demo/point"),
    start: { sec: 4, nsec: 0 },
    end: { sec: 4, nsec: 0 },
  })) {
    items.push(item);
  }
  expect(items).toMatchObject([
    { msgEvent: { receiveTime: { sec: 4, nsec: 0 }, publishTime: { sec: 4, nsec: 0 } } },
  ]);
  expect(
    await source.getAdjacentMessageTime("/demo/point", { sec: 4, nsec: 0 }, "previous"),
  ).toEqual({ sec: 2, nsec: 0 });
});
