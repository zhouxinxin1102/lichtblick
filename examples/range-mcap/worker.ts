// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { McapIndexedReader, type McapTypes } from "@mcap/core";
import { Heap } from "heap-js";

import { loadDecompressHandlers } from "@lichtblick/mcap-support";
import type { MessageEvent, RecordedSource, RecordedSourceFactory, Time } from "@lichtblick/suite";

import { mockObjectOpener, type OpenObject, RangeSourceError } from "./objectReader";

const NSEC = 1_000_000_000n;
const MIB = 1024n * 1024n;
const MAX_SHARDS = 32;
const MAX_RANGE = 16n * MIB;
const MAX_HEADER_OR_SUMMARY = 4n * MIB;
const MAX_CURSOR_WEIGHT = 128n * MIB;
const MAX_BACKFILL_BYTES = Number(64n * MIB);
const MAX_ACTIVE_QUERIES = 4;

type Event = MessageEvent<Uint8Array>;
type Initialization = Awaited<ReturnType<RecordedSource["initialize"]>>;
type Reader = McapIndexedReader<AbortSignal>;
type Shard = {
  index: number;
  reader: Reader;
  topics: Set<string>;
  start: bigint;
  end: bigint;
};
type Cursor = {
  shard: Shard;
  iterator: AsyncGenerator<McapTypes.Message, void, void>;
  message: McapTypes.Message;
};

const toNsec = ({ sec, nsec }: Time): bigint => BigInt(sec) * NSEC + BigInt(nsec);
const toTime = (ns: bigint): Time => ({ sec: Number(ns / NSEC), nsec: Number(ns % NSEC) });
const compare = (a: bigint, b: bigint): number => (a < b ? -1 : a > b ? 1 : 0);

function shardError(index: number, error: unknown): Error {
  let message = "Invalid or unsupported indexed MCAP data";
  if (error instanceof RangeSourceError) {
    message = error.message;
  } else if (error instanceof Error && error.message.startsWith("File is not indexed")) {
    message = "File is not indexed";
  }
  return new RangeSourceError(`MCAP object #${index + 1}: ${message}`, { cause: error });
}

function toEvent(reader: Reader, message: McapTypes.Message): Event {
  const channel = reader.channelsById.get(message.channelId);
  if (!channel) {
    throw new RangeSourceError(`Missing channel ${message.channelId} in MCAP summary`);
  }
  return {
    topic: channel.topic,
    schemaName: reader.schemasById.get(channel.schemaId)?.name ?? "",
    receiveTime: toTime(message.logTime),
    publishTime: toTime(message.publishTime),
    message: message.data,
    sizeInBytes: message.data.byteLength,
  };
}

function inspectChunks(reader: Reader): { start: bigint; end: bigint; weight: bigint } {
  if (
    reader.chunkIndexes.length === 0 ||
    reader.channelsById.size === 0 ||
    reader.statistics?.chunkCount === 0
  ) {
    throw new RangeSourceError("MCAP must have chunk, message and channel indexes");
  }

  // Estimate the peak of simultaneously live chunks in mcap/core. Index entries
  // are parsed into JS tuples and bigints, so reserve several times their wire size.
  const chunks = reader.chunkIndexes
    .slice()
    .sort((a, b) => compare(a.messageStartTime, b.messageStartTime));
  const active = new Heap<{ end: bigint; weight: bigint }>((a, b) => compare(a.end, b.end));
  const indexedChannels = new Set<number>();
  let liveWeight = 0n;
  let peakWeight = 0n;
  let end = 0n;
  for (const chunk of chunks) {
    if (
      chunk.messageIndexOffsets.size === 0 ||
      chunk.messageIndexLength === 0n ||
      chunk.messageStartTime > chunk.messageEndTime
    ) {
      throw new RangeSourceError("Every MCAP chunk must have a valid message index");
    }
    for (const channelId of chunk.messageIndexOffsets.keys()) {
      if (!reader.channelsById.has(channelId)) {
        throw new RangeSourceError(`Missing indexed channel ${channelId} in MCAP summary`);
      }
      indexedChannels.add(channelId);
    }
    if (
      chunk.uncompressedSize > MAX_RANGE ||
      chunk.chunkLength > MAX_RANGE ||
      chunk.messageIndexLength > MAX_RANGE
    ) {
      throw new RangeSourceError("MCAP chunk or message index exceeds the 16 MiB limit");
    }
    for (
      let first = active.peek();
      first && first.end < chunk.messageStartTime;
      first = active.peek()
    ) {
      liveWeight -= active.pop()!.weight;
    }
    const weight = chunk.uncompressedSize + chunk.chunkLength + chunk.messageIndexLength * 8n;
    active.push({ end: chunk.messageEndTime, weight });
    liveWeight += weight;
    peakWeight = liveWeight > peakWeight ? liveWeight : peakWeight;
    end = chunk.messageEndTime > end ? chunk.messageEndTime : end;
  }
  for (const [channelId, count] of reader.statistics?.channelMessageCounts ?? []) {
    if (count > 0n && !indexedChannels.has(channelId)) {
      throw new RangeSourceError(`Missing message index for channel ${channelId}`);
    }
  }
  return { start: chunks[0]!.messageStartTime, end, weight: peakWeight };
}

export function createMergedSource(
  references: readonly string[],
  openObject: OpenObject,
): RecordedSource {
  const lifetime = new AbortController();
  let shards: Shard[] = [];
  let activeQueries = 0;

  async function* readShard(
    shard: Shard,
    options: Parameters<Reader["readMessages"]>[0],
    signal: AbortSignal,
  ): AsyncGenerator<McapTypes.Message, void, void> {
    try {
      for await (const message of shard.reader.readMessages({ ...options, readOptions: signal })) {
        signal.throwIfAborted();
        yield message;
      }
    } catch (error) {
      signal.throwIfAborted();
      throw shardError(shard.index, error);
    }
  }

  function beginQuery(request: AbortSignal): AbortSignal {
    const signal = AbortSignal.any([request, lifetime.signal]);
    signal.throwIfAborted();
    if (activeQueries >= MAX_ACTIVE_QUERIES) {
      throw new RangeSourceError("Too many concurrent MCAP queries (maximum 4)");
    }
    activeQueries++;
    return signal;
  }

  return {
    async initialize(request): Promise<Initialization> {
      const signal = AbortSignal.any([request, lifetime.signal]);
      const handlers = await loadDecompressHandlers();
      const decompressHandlers: McapTypes.DecompressHandlers = {};
      for (const [encoding, decompress] of Object.entries(handlers)) {
        decompressHandlers[encoding] = (bytes, size) => {
          if (size > MAX_RANGE) {
            throw new RangeSourceError("MCAP decompression exceeds the 16 MiB limit");
          }
          return decompress(bytes, size);
        };
      }
      const topics = new Map<string, Initialization["topics"][number]>();
      const opened: Shard[] = [];
      let start: bigint | undefined;
      let end = 0n;
      let weight = 0n;
      // Open sequentially so only one header or summary is being parsed at a time.
      for (const [index, reference] of references.entries()) {
        try {
          signal.throwIfAborted();
          const object = await openObject(reference, signal);
          const reader = await McapIndexedReader.Initialize<AbortSignal>({
            decompressHandlers,
            readOptions: signal,
            readable: {
              size: async () => object.size,
              read: async (offset, length, readSignal = lifetime.signal) => {
                if (offset < 0n || length <= 0n || offset + length > object.size) {
                  throw new RangeSourceError(
                    `Invalid object byte range (offset ${offset}, length ${length})`,
                  );
                }
                if (length > (readSignal === signal ? MAX_HEADER_OR_SUMMARY : MAX_RANGE)) {
                  throw new RangeSourceError(
                    `MCAP byte range exceeds the read limit (length ${length})`,
                  );
                }
                readSignal.throwIfAborted();
                const bytes = await object.read(offset, Number(length), readSignal);
                readSignal.throwIfAborted();
                if (bytes.byteLength !== Number(length)) {
                  throw new RangeSourceError(`Truncated object byte range at offset ${offset}`);
                }
                return bytes;
              },
            },
          });
          const { start: shardStart, end: shardEnd, weight: shardWeight } = inspectChunks(reader);
          weight += shardWeight;
          if (weight > MAX_CURSOR_WEIGHT) {
            throw new RangeSourceError(
              "Combined MCAP chunk and message index budget exceeds 128 MiB per query",
            );
          }
          start = start == undefined || shardStart < start ? shardStart : start;
          end = shardEnd > end ? shardEnd : end;
          const shardTopics = new Set<string>();
          const schemasByTopic = new Map<string, number>();
          for (const channel of reader.channelsById.values()) {
            const schema = reader.schemasById.get(channel.schemaId);
            if (channel.schemaId !== 0 && !schema) {
              throw new RangeSourceError(
                `Missing schema ${channel.schemaId} for channel ${channel.id}`,
              );
            }
            const existing = topics.get(channel.topic);
            if (existing && !shardTopics.has(channel.topic)) {
              throw new RangeSourceError(
                `A topic appears in more than one shard (channel ${channel.id})`,
              );
            }
            if (
              existing &&
              (existing.messageEncoding !== channel.messageEncoding ||
                schemasByTopic.get(channel.topic) !== channel.schemaId)
            ) {
              throw new RangeSourceError(
                `Inconsistent schema or encoding for channel ${channel.id}`,
              );
            }
            schemasByTopic.set(channel.topic, channel.schemaId);
            const count = reader.statistics?.channelMessageCounts.get(channel.id);
            const numMessages = count == undefined ? undefined : Number(count);
            topics.set(channel.topic, {
              name: channel.topic,
              schemaName: schema?.name ?? "",
              messageEncoding: channel.messageEncoding,
              schemaData: schema?.data,
              schemaEncoding: schema?.encoding,
              numMessages: existing
                ? existing.numMessages != undefined && numMessages != undefined
                  ? existing.numMessages + numMessages
                  : undefined
                : numMessages,
            });
            shardTopics.add(channel.topic);
          }
          opened.push({ index, reader, topics: shardTopics, start: shardStart, end: shardEnd });
        } catch (error) {
          signal.throwIfAborted();
          throw shardError(index, error);
        }
      }
      signal.throwIfAborted();
      shards = opened;
      return { start: toTime(start ?? 0n), end: toTime(end), topics: [...topics.values()] };
    },

    async *messageIterator(query) {
      const start = query.start && toNsec(query.start);
      const end = query.end && toNsec(query.end);
      if (query.topics.length === 0 || (start != undefined && end != undefined && start > end)) {
        return;
      }

      const signal = beginQuery(query.signal);
      const cursors = new Set<Cursor["iterator"]>();
      const heap = new Heap<Cursor>((a, b) =>
        a.message.logTime === b.message.logTime
          ? a.shard.index - b.shard.index
          : compare(a.message.logTime, b.message.logTime),
      );
      async function advance(shard: Shard, iterator: Cursor["iterator"]) {
        const result = await iterator.next();
        if (result.done === true) {
          cursors.delete(iterator);
        } else {
          heap.push({ shard, iterator, message: result.value });
        }
      }

      try {
        const pending = shards
          .filter(
            (shard) =>
              (start == undefined || shard.end >= start) &&
              (end == undefined || shard.start <= end),
          )
          .sort((a, b) => (a.start === b.start ? a.index - b.index : compare(a.start, b.start)));
        for (let index = 0; index < pending.length || !heap.isEmpty(); ) {
          signal.throwIfAborted();
          const next = pending[index];
          const first = heap.peek();
          // A shard may produce a message before (or tied with) the current heap head.
          if (next && (!first || next.start <= first.message.logTime)) {
            index++;
            const matching = query.topics.filter((topic) => next.topics.has(topic));
            if (matching.length > 0) {
              const iterator = readShard(
                next,
                { startingAt: start, endingAt: end, topics: matching },
                signal,
              );
              cursors.add(iterator);
              await advance(next, iterator);
            }
          } else {
            const { message, shard, iterator } = heap.pop()!;
            yield toEvent(shard.reader, message);
            await advance(shard, iterator);
          }
        }
      } finally {
        await Promise.allSettled([...cursors].map(async (cursor) => await cursor.return()));
        activeQueries--;
      }
    },

    async getBackfillMessages(query) {
      if (query.topics.length === 0) {
        return [];
      }
      const signal = beginQuery(query.signal);
      try {
        const time = toNsec(query.time);
        const latest = new Map<string, { event: Event; logTime: bigint }>();
        const requestedTopics = new Set(query.topics);
        let bytes = 0;
        for (const shard of shards) {
          if (shard.start > time) {
            continue;
          }
          for (const topic of requestedTopics) {
            if (!shard.topics.has(topic)) {
              continue;
            }
            for await (const message of readShard(
              shard,
              { endingAt: time, topics: [topic], reverse: true },
              signal,
            )) {
              const existing = latest.get(topic);
              if (!existing || message.logTime > existing.logTime) {
                bytes += message.data.byteLength - (existing?.event.sizeInBytes ?? 0);
                if (bytes > MAX_BACKFILL_BYTES) {
                  throw new RangeSourceError("MCAP backfill exceeds the 64 MiB message budget");
                }
                const event = toEvent(shard.reader, message);
                // Keep a small backfill message from retaining the entire chunk.
                latest.set(topic, {
                  event: { ...event, message: event.message.slice() },
                  logTime: message.logTime,
                });
              }
              break;
            }
          }
        }
        return [...latest.values()]
          .sort((a, b) => compare(a.logTime, b.logTime))
          .map(({ event }) => event);
      } finally {
        activeQueries--;
      }
    },

    async terminate() {
      lifetime.abort();
      shards = [];
    },
  };
}

export const createSource: RecordedSourceFactory = (params) => {
  const references = (params.objects ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (
    references.length === 0 ||
    references.length > MAX_SHARDS ||
    new Set(references).size !== references.length ||
    references.some((ref) => !/^cos:\/\/[^/\s?#]+\/[^\s]+$/.test(ref))
  ) {
    throw new RangeSourceError("Enter 1–32 distinct cos://bucket/path references, one per line");
  }
  let endpoint: URL;
  try {
    endpoint = new URL(params.endpoint ?? "");
  } catch {
    throw new RangeSourceError("Enter a valid HTTP(S) Range service endpoint");
  }
  if (
    !["http:", "https:"].includes(endpoint.protocol) ||
    endpoint.username ||
    endpoint.password ||
    endpoint.hash
  ) {
    throw new RangeSourceError(
      "Range service endpoint must be HTTP(S), without credentials or a fragment",
    );
  }
  return createMergedSource(references, mockObjectOpener(endpoint));
};
