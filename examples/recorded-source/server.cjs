// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

const http = require("node:http");
const topics = ["/left", "/right"];
const events = Array.from({ length: 10 }, (_, sec) =>
  topics.map((topic, index) => ({ topic, sec, value: index * 100 + sec })),
).flat();

const server = http.createServer((req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Content-Type", "application/json");
  const { pathname, searchParams } = new URL(req.url, "http://localhost");
  if (pathname === "/demo/metadata") {
    res.end(JSON.stringify({ start: { sec: 0, nsec: 0 }, end: { sec: 9, nsec: 0 }, topics }));
  } else if (pathname === "/demo/events") {
    const requested = searchParams.get("topics")?.split(",") ?? [];
    const start = BigInt(searchParams.get("start") ?? 0);
    const end = BigInt(searchParams.get("end") ?? 9000000000);
    const rows = events.filter(({ topic, sec }) => {
      const time = BigInt(sec) * 1000000000n;
      return requested.includes(topic) && time >= start && time <= end;
    });
    const latest = new Map(rows.map((row) => [row.topic, row]));
    res.end(JSON.stringify(searchParams.get("backfill") === "true" ? [...latest.values()] : rows));
  } else {
    res.writeHead(404).end();
  }
});
if (require.main === module) server.listen(8791, "127.0.0.1");
module.exports = server;
