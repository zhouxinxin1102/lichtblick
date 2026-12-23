// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { parseChannel } from "@lichtblick/mcap-support";
import { compare } from "@lichtblick/rostime";
import { Immutable, RecordedSource, RecordedSourceFactory, MessageEvent } from "@lichtblick/suite";

import {
  GetBackfillMessagesArgs,
  Initialization,
  ISerializedIterableSource,
  IteratorResult,
  MessageIteratorArgs,
} from "../IIterableSource";

export function recordedSourceError(error: unknown, fallback: string): Error {
  // Opt in to diagnostics only for messages the trusted extension has marked safe.
  return new Error(
    error instanceof Error && error.name === "RecordedSourceError"
      ? error.message.slice(0, 512)
      : fallback,
  );
}

export function loadRecordedSource(
  bundle: string,
  params: Record<string, string | undefined>,
): RecordedSource {
  const module: { exports: { createSource?: RecordedSourceFactory } } = { exports: {} };
  // The extension supplies an independent bundle. No activation closures cross the worker boundary.
  // eslint-disable-next-line no-new-func, @typescript-eslint/no-implied-eval
  const evaluate = new Function("module", "exports", bundle);
  evaluate(module, module.exports);
  if (typeof module.exports.createSource !== "function") {
    throw new Error("Missing createSource export");
  }
  return module.exports.createSource(params);
}

function own(event: MessageEvent<Uint8Array>): MessageEvent<Uint8Array> {
  const message = new Uint8Array(event.message);
  return { ...event, message, sizeInBytes: message.byteLength };
}

export class RecordedSourceAdapter implements ISerializedIterableSource {
  public readonly sourceType = "serialized";
  readonly #session = new AbortController();
  public constructor(private readonly source: RecordedSource) {}
  public async initialize(): Promise<Initialization> {
    try {
      const { start, end, topics, alerts } = await this.source.initialize(this.#session.signal);
      if (
        ![start, end].every(
          (t) =>
            Number.isSafeInteger(t.sec) && Number.isInteger(t.nsec) && t.nsec >= 0 && t.nsec < 1e9,
        ) ||
        compare(start, end) > 0 ||
        new Set(topics.map((t) => t.name)).size !== topics.length
      ) {
        throw new Error("Invalid recording metadata");
      }
      const topicStats: Initialization["topicStats"] = new Map();
      const datatypes: Initialization["datatypes"] = new Map();
      for (const topic of topics) {
        const { datatypes: parsed } = parseChannel({
          messageEncoding: topic.messageEncoding,
          schema:
            topic.schemaName != undefined &&
            topic.schemaEncoding != undefined &&
            topic.schemaData != undefined
              ? { name: topic.schemaName, encoding: topic.schemaEncoding, data: topic.schemaData }
              : undefined,
        });
        for (const [name, definition] of parsed) {
          datatypes.set(name, definition);
        }
        if (topic.numMessages != undefined) {
          topicStats.set(topic.name, { numMessages: topic.numMessages });
        }
      }
      return {
        start,
        end,
        topics,
        topicStats,
        alerts: alerts ?? [],
        profile: undefined,
        datatypes,
        publishersByTopic: new Map(),
      };
    } catch (error: unknown) {
      throw recordedSourceError(error, "Recorded source initialization failed");
    }
  }
  private signal(request?: AbortSignal): AbortSignal {
    return request ? AbortSignal.any([request, this.#session.signal]) : this.#session.signal;
  }
  public async *messageIterator(
    args: Immutable<MessageIteratorArgs>,
  ): AsyncIterableIterator<IteratorResult<Uint8Array>> {
    const signal = this.signal(args.abort);
    const { start, end, topics } = args;
    if (isCanceled(signal) || topics.size === 0) {
      return;
    }
    try {
      let previous = start;
      for await (const event of this.source.messageIterator({
        signal,
        start,
        end,
        topics: [...topics.keys()],
      })) {
        if (isCanceled(signal)) {
          return;
        }
        if (
          !topics.has(event.topic) ||
          (previous && compare(previous, event.receiveTime) > 0) ||
          (end && compare(event.receiveTime, end) > 0)
        ) {
          throw new Error("Invalid recorded event");
        }
        previous = event.receiveTime;
        yield { type: "message-event", msgEvent: own(event) };
      }
    } catch (error: unknown) {
      if (!isCanceled(signal)) {
        throw recordedSourceError(error, "Recorded source iteration failed");
      }
    }
  }
  public async getBackfillMessages(
    args: Immutable<GetBackfillMessagesArgs>,
  ): Promise<MessageEvent<Uint8Array>[]> {
    const signal = this.signal(args.abortSignal);
    if (isCanceled(signal) || args.topics.size === 0) {
      return [];
    }
    try {
      const messages = await this.source.getBackfillMessages({
        signal,
        time: args.time,
        topics: [...args.topics.keys()],
      });
      if (isCanceled(signal)) {
        return [];
      }
      const seen = new Set<string>();
      for (const event of messages) {
        if (
          !args.topics.has(event.topic) ||
          seen.has(event.topic) ||
          compare(event.receiveTime, args.time) > 0
        ) {
          throw new Error("Invalid backfill");
        }
        seen.add(event.topic);
      }
      return messages.map(own);
    } catch (error: unknown) {
      if (isCanceled(signal)) {
        return [];
      }
      throw recordedSourceError(error, "Recorded source backfill failed");
    }
  }
  public async terminate(): Promise<void> {
    this.#session.abort();
    await this.source.terminate();
  }
}

function isCanceled(signal: AbortSignal): boolean {
  return signal.aborted;
}
