// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { McapWriter, TempBuffer } from "@mcap/core";
import { writeFile } from "node:fs/promises";

const output = process.argv[2] ?? "demo-objects.mcap";
const buffer = new TempBuffer();
const writer = new McapWriter({ writable: buffer });
const encoder = new TextEncoder();

await writer.start({ library: "Lichtblick synthetic converter demo", profile: "" });
const schemaId = await writer.registerSchema({
  name: "demo.Objects",
  encoding: "jsonschema",
  data: encoder.encode(
    JSON.stringify({
      type: "object",
      required: ["objects"],
      properties: {
        objects: {
          type: "array",
          items: {
            type: "object",
            required: ["id", "x", "y", "z", "label"],
            properties: {
              id: { type: "string" },
              x: { type: "number" },
              y: { type: "number" },
              z: { type: "number" },
              label: { type: "string" },
            },
          },
        },
      },
    }),
  ),
});
const channelId = await writer.registerChannel({
  schemaId,
  topic: "/demo/objects",
  messageEncoding: "json",
  metadata: new Map(),
});
const frames = ["ABC", "AB", "BD", "", "AD"];
for (const [index, ids] of frames.entries()) {
  const second = index + 1;
  await writer.addMessage({
    channelId,
    sequence: second - 1,
    logTime: BigInt(second) * 1_000_000_000n,
    publishTime: BigInt(second) * 1_000_000_000n,
    data: encoder.encode(
      JSON.stringify({
        objects: Array.from(ids, (id) => ({
          id,
          x: second * 0.4,
          y: "ABCD".indexOf(id),
          z: 0,
          label: `${id} @ ${second}`,
        })),
      }),
    ),
  });
}
await writer.end();
await writeFile(output, buffer.get());
console.log(`Wrote ${output}`);
