// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

const { McapWriter } = require("@mcap/core");
const { createServer } = require("node:http");
const { zstdCompressSync } = require("node:zlib");

async function fixture(topic, samples, compressed) {
  const buffers = [];
  let size = 0n;
  const writer = new McapWriter({
    writable: {
      position: () => size,
      async write(buffer) {
        buffers.push(Buffer.from(buffer));
        size += BigInt(buffer.byteLength);
      },
    },
    chunkSize: 1024,
    compressChunk: compressed
      ? (data) => ({ compression: "zstd", compressedData: zstdCompressSync(data) })
      : undefined,
  });
  await writer.start({ profile: "", library: "range-mcap-fixtures" });
  const schemaId = await writer.registerSchema({
    name: "demo.RangeSample",
    encoding: "jsonschema",
    data: Buffer.from(
      JSON.stringify({
        type: "object",
        properties: { value: { type: "number" } },
      }),
    ),
  });
  const channelId = await writer.registerChannel({
    topic,
    schemaId,
    messageEncoding: "json",
    metadata: new Map(),
  });
  for (const [sequence, [sec, nsec, value]] of samples.entries()) {
    const logTime = BigInt(sec) * 1_000_000_000n + BigInt(nsec);
    await writer.addMessage({
      channelId,
      sequence,
      logTime,
      publishTime: logTime - 1n,
      data: Buffer.from(JSON.stringify({ value, padding: "x".repeat(2048) })),
    });
  }
  await writer.end();
  return Buffer.concat(buffers);
}

async function createFixtures() {
  return new Map([
    [
      "cos://demo/left",
      await fixture(
        "/left",
        [
          [1, 0, 10],
          [3, 0, 30],
          [5, 0, 50],
          [8, 0, 80],
        ],
        false,
      ),
    ],
    [
      "cos://demo/right",
      await fixture(
        "/right",
        [
          [2, 0, 20],
          [3, 0, 31],
          [3, 1, 32],
          [7, 0, 70],
        ],
        true,
      ),
    ],
  ]);
}

function createMockRangeServer(objects, { beforeRead, log = () => {} } = {}) {
  const server = createServer((req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "HEAD, GET, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Range");
    res.setHeader("Access-Control-Expose-Headers", "Content-Range");
    if (req.method === "OPTIONS") {
      res.writeHead(204).end();
      return;
    }
    const pathname = new URL(req.url, "http://localhost").pathname;
    let reference;
    try {
      if (pathname.startsWith("/api/oss/")) {
        reference = "cos://" + pathname.slice("/api/oss/".length).split("/").map(decodeURIComponent).join("/");
      }
    } catch {
      res.writeHead(400).end();
      return;
    }
    const bytes = objects.get(reference);
    if (!bytes) {
      res.writeHead(404).end();
      return;
    }
    if (req.method === "HEAD") {
      res.writeHead(200, { "Content-Length": bytes.length }).end();
      return;
    }
    const match = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? "");
    const offset = Number(match?.[1]);
    const last = Number(match?.[2]);
    if (req.method !== "GET" || !match || offset > last || last >= bytes.length) {
      res.writeHead(416, { "Content-Range": `bytes */${bytes.length}` }).end();
      return;
    }
    const length = last + 1 - offset;
    log({ reference, offset, length });
    if (beforeRead?.({ req, res, reference, offset, length, size: bytes.length })) {
      return;
    }
    res.writeHead(206, { "Content-Range": `bytes ${offset}-${last}/${bytes.length}` });
    res.end(bytes.subarray(offset, last + 1));
  });
  return server;
}

if (require.main === module) {
  createFixtures()
    .then((objects) => {
      createMockRangeServer(objects, { log: (read) => console.log(read) }).listen(
        8792,
        "127.0.0.1",
        () => {
          console.log("Synthetic MCAP Range service listening on http://127.0.0.1:8792");
        },
      );
    })
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
}
module.exports = { createFixtures, createMockRangeServer };
