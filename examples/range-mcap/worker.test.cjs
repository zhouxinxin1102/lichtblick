// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

const assert = require("node:assert/strict");
const { once } = require("node:events");
const { before, test } = require("node:test");

const { buildWorker } = require("./build.cjs");
const { createFixtures, createMockRangeServer } = require("./server.cjs");

const topics = ["/left", "/right"];
const time = (sec, nsec = 0) => ({ sec, nsec });
const values = (events) =>
  events.map((event) => [
    event.topic,
    event.receiveTime.sec,
    event.receiveTime.nsec,
    JSON.parse(Buffer.from(event.message)).value,
  ]);
let createSource;
let fixtures;

before(async () => {
  const bundle = await buildWorker();
  const workerModule = { exports: {} };
  // Evaluate the standalone worker bundle the same way as the host.
  // eslint-disable-next-line no-new-func
  new Function("module", "exports", bundle)(workerModule, workerModule.exports);
  createSource = workerModule.exports.createSource;
  fixtures = await createFixtures();
});

async function setup(t, beforeRead, objects = fixtures) {
  const requests = [];
  const server = createMockRangeServer(objects, { beforeRead, log: (read) => requests.push(read) });
  const httpRequests = [];
  server.on("request", (req) => httpRequests.push([req.method, req.url]));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const endpoint = `http://127.0.0.1:${server.address().port}`;
  function open(refs = "\n cos://demo/left \r\n\ncos://demo/right\n") {
    const source = createSource({ endpoint, objects: refs });
    t.after(() => source.terminate());
    return source;
  }
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { requests, open, endpoint, httpRequests };
}

test("uses OSS paths for HEAD and GET, including encoded nested keys", async (t) => {
  const reference = "cos://demo/folder/a%?#.mcap";
  const { open, httpRequests } = await setup(t, undefined, new Map([[reference, fixtures.get("cos://demo/left")]]));
  await open(reference).initialize(new AbortController().signal);
  assert.deepEqual(httpRequests[0], ["HEAD", "/api/oss/demo/folder/a%25%3F%23.mcap"]);
  assert.ok(httpRequests.some(([method, url]) => method === "GET" && url === httpRequests[0][1]));
});

test("unifies schemas, preserves nanosecond order and ties, and reads indexed ranges", async (t) => {
  const { requests, open } = await setup(t);
  const source = open();
  const signal = new AbortController().signal;
  const init = await source.initialize(signal);
  assert.deepEqual(init.start, time(1));
  assert.deepEqual(init.end, time(8));
  assert.deepEqual(
    init.topics.map(({ name, schemaName, numMessages }) => [name, schemaName, numMessages]),
    [
      ["/left", "demo.RangeSample", 4],
      ["/right", "demo.RangeSample", 4],
    ],
  );
  assert.equal(JSON.parse(Buffer.from(init.topics[0].schemaData)).properties.value.type, "number");

  for (const [reference, bytes] of fixtures) {
    const reads = requests.filter((read) => read.reference === reference);
    assert.deepEqual(reads.map(({ offset }) => offset).slice(0, 3), [0, 8, bytes.length - 37]);
    const footer = reads[2];
    const summary = reads[3];
    assert.equal(summary.offset + summary.length, footer.offset);
    assert.ok(reads.reduce((sum, read) => sum + read.length, 0) < bytes.length);
  }

  requests.length = 0;
  const seek = { topics: ["/left"], start: time(5), end: time(5), signal };
  assert.deepEqual(values(await Array.fromAsync(source.messageIterator(seek))), [
    ["/left", 5, 0, 50],
  ]);
  assert.ok(requests.length > 0);
  assert.ok(
    requests.every(
      ({ reference, offset, length }) =>
        reference === "cos://demo/left" && offset > 0 && length < fixtures.get(reference).length,
    ),
  );
  const soughtBytes = requests.reduce((sum, read) => sum + read.length, 0);
  assert.ok(soughtBytes < fixtures.get("cos://demo/left").length / 2);

  const all = await Array.fromAsync(source.messageIterator({ topics, signal }));
  assert.deepEqual(values(all), [
    ["/left", 1, 0, 10],
    ["/right", 2, 0, 20],
    ["/left", 3, 0, 30],
    ["/right", 3, 0, 31],
    ["/right", 3, 1, 32],
    ["/left", 5, 0, 50],
    ["/right", 7, 0, 70],
    ["/left", 8, 0, 80],
  ]);
  assert.deepEqual(all[0].publishTime, time(0, 999_999_999));
  const reverseInput = open("cos://demo/right\ncos://demo/left");
  await reverseInput.initialize(signal);
  assert.deepEqual(
    values(
      await Array.fromAsync(
        reverseInput.messageIterator({ topics, signal, start: time(3), end: time(3) }),
      ),
    ),
    [
      ["/right", 3, 0, 31],
      ["/left", 3, 0, 30],
    ],
  );

  for (const target of [time(7), time(3), time(3), time(3, 1)]) {
    const backfill = await source.getBackfillMessages({
      topics: [...topics, "/missing", "/left"],
      time: target,
      signal,
    });
    const expected = topics.map((topic) =>
      all
        .filter(
          (event) =>
            event.topic === topic &&
            (event.receiveTime.sec < target.sec ||
              (event.receiveTime.sec === target.sec && event.receiveTime.nsec <= target.nsec)),
        )
        .at(-1),
    );
    assert.deepEqual(values(backfill), values(expected));
  }
  requests.length = 0;
  for (const query of [
    { topics: [], signal },
    { topics: ["/missing"], signal },
    { topics, signal, start: time(9) },
    { topics, signal, start: time(7), end: time(2) },
  ]) {
    assert.deepEqual(await Array.fromAsync(source.messageIterator(query)), []);
  }
  assert.deepEqual(await source.getBackfillMessages({ topics, time: time(0), signal }), []);
  assert.deepEqual(requests, []);
});

test("canceling a pending range leaves another cursor running and termination aborts remaining work", async (t) => {
  const started = Promise.withResolvers();
  const closed = Promise.withResolvers();
  const secondRead = Promise.withResolvers();
  const secondClose = Promise.withResolvers();
  let hold;
  const { open } = await setup(t, ({ res, reference }) => {
    if (reference !== "cos://demo/left" || !hold) {
      return false;
    }
    res.once("close", hold.closed.resolve);
    hold.started.resolve();
    return true;
  });
  const a = new AbortController();
  const b = new AbortController();
  const source = open();
  await source.initialize(b.signal);
  hold = { started, closed };
  const first = source
    .messageIterator({ topics: ["/left"], signal: a.signal })
    [Symbol.asyncIterator]()
    .next();
  const rejected = assert.rejects(first, { name: "AbortError" });
  await started.promise;
  const other = source
    .messageIterator({ topics: ["/right"], signal: b.signal })
    [Symbol.asyncIterator]();
  assert.equal((await other.next()).value.topic, "/right");
  a.abort();
  await rejected;
  await closed.promise;
  assert.equal((await other.next()).value.receiveTime.sec, 3);
  await other.return();

  hold = { started: secondRead, closed: secondClose };
  const last = source
    .messageIterator({ topics: ["/left"], signal: b.signal })
    [Symbol.asyncIterator]()
    .next();
  const lastRejected = assert.rejects(last, { name: "AbortError" });
  await secondRead.promise;
  await source.terminate();
  await lastRejected;
  await secondClose.promise;
});

test("rejects invalid input, missing objects, range errors, truncated bodies and corrupt indexes", async (t) => {
  let failure;
  const corrupt = Buffer.from(fixtures.get("cos://demo/left"));
  corrupt[corrupt.length - 1] = 0;
  const unindexed = Buffer.from(fixtures.get("cos://demo/left"));
  unindexed.writeBigUInt64LE(0n, unindexed.length - 28);
  const { open, endpoint } = await setup(
    t,
    ({ res, offset, length, size }) => {
      if (failure === "short") {
        res
          .writeHead(206, { "Content-Range": `bytes ${offset}-${offset + length - 1}/${size}` })
          .end("x");
      } else if (failure === "oversized") {
        res
          .writeHead(206, { "Content-Range": `bytes ${offset}-${offset + length - 1}/${size}` })
          .end(Buffer.alloc(length + 1));
      } else if (failure) {
        res.writeHead(failure).end();
      }
      return Boolean(failure);
    },
    new Map([...fixtures, ["cos://demo/corrupt", corrupt], ["cos://demo/unindexed", unindexed]]),
  );
  const signal = new AbortController().signal;
  assert.throws(() => createSource({ endpoint, objects: "https://demo/foo" }), /one per line/);
  assert.throws(
    () => createSource({ endpoint: "file:///tmp", objects: "cos://demo/left" }),
    /HTTP/,
  );
  await assert.rejects(
    open("cos://demo/left\ncos://demo/absent").initialize(signal),
    /object #2.*404/,
  );
  await assert.rejects(
    open("cos://demo/corrupt").initialize(signal),
    /object #1.*Invalid or unsupported indexed MCAP/i,
  );
  await assert.rejects(open("cos://demo/unindexed").initialize(signal), /not indexed/i);
  for (const [mode, pattern] of [
    [403, /HTTP 403/],
    [416, /HTTP 416/],
    [200, /HTTP 200/],
    ["short", /Truncated object range/],
    ["oversized", /Oversized object range/],
  ]) {
    failure = mode;
    await assert.rejects(open().initialize(signal), pattern);
  }
  failure = undefined;
  const source = open();
  await source.initialize(signal);
  failure = 416;
  await assert.rejects(
    Array.fromAsync(source.messageIterator({ topics, signal })),
    /object #1.*416/,
  );
});
