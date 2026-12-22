// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

/** @type {import("@lichtblick/suite").RecordedSourceFactory} */
exports.createSource = ({ endpoint, recording }) => {
  const base = new URL("/" + encodeURIComponent(recording) + "/", endpoint);
  const encoder = new TextEncoder();
  async function request(path, signal) {
    const response = await fetch(new URL(path, base), { signal });
    if (!response.ok) {
      throw new Error("Recording request failed");
    }
    return await response.json();
  }

  const nanos = (time) => BigInt(time.sec) * 1000000000n + BigInt(time.nsec);
  async function events({ topics, signal, start, end }, backfill) {
    const query = new URLSearchParams({ topics: topics.join(","), backfill: String(backfill) });
    if (start) query.set("start", String(nanos(start)));
    if (end) query.set("end", String(nanos(end)));
    const rows = await request("events?" + query, signal);
    return rows.map(({ topic, sec, value }) => {
      const message = encoder.encode(JSON.stringify({ value }));
      return {
        topic,
        receiveTime: { sec, nsec: 0 },
        schemaName: "demo.Value",
        message,
        sizeInBytes: message.length,
      };
    });
  }
  return {
    async initialize(signal) {
      const metadata = await request("metadata", signal);
      const schemaData = encoder.encode(
        JSON.stringify({
          type: "object",
          properties: { value: { type: "number" } },
        }),
      );
      return {
        ...metadata,
        topics: metadata.topics.map((name) => ({
          name,
          schemaName: "demo.Value",
          messageEncoding: "json",
          schemaEncoding: "jsonschema",
          schemaData,
          numMessages: 10,
        })),
      };
    },
    async *messageIterator(query) {
      yield* await events(query, false);
    },
    async getBackfillMessages(query) {
      return await events({ ...query, end: query.time }, true);
    },
    async terminate() {
      // The host aborts all request signals before calling terminate.
    },
  };
};
