// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { McapWriter, TempBuffer } from "@mcap/core";
import { readFile, writeFile } from "node:fs/promises";

const output = process.argv[2] ?? "demo-objects.mcap";
const buffer = new TempBuffer();
const writer = new McapWriter({ writable: buffer });
const encoder = new TextEncoder();

await writer.start({ library: "Lichtblick synthetic converter demo", profile: "" });
const schemaId = await writer.registerSchema({
  name: "demo.Objects",
  encoding: "jsonschema",
  data: new Uint8Array(await readFile(new URL("./demoObjects.schema.json", import.meta.url))),
});
for (const source of ["perception", "prediction"]) {
  const channelId = await writer.registerChannel({
    schemaId,
    topic: `/${source}/objects`,
    messageEncoding: "json",
    metadata: new Map(),
  });
  const frames = ["ABC", "BA", "BD", "", "AD"];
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
            trackId: `00${"ABCD".indexOf(id) + 1}`,
            x: second * 0.4,
            y: "ABCD".indexOf(id) + (source === "prediction" ? 5 : 0),
            z: 0,
            label: `${id} @ ${second}`,
            attributes: {
              state: second === 5 ? 99 : 2,
              motion: { state: 2 },
              score: second,
              notes: [`Unused in geometry: ${id}`, `frame ${second}`],
              related: [...ids].filter((other) => other !== id),
            },
          })),
        }),
      ),
    });
  }
}
await writer.end();
await writeFile(output, buffer.get());
console.log(`Wrote ${output}`);
