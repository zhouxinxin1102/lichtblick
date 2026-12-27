// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { createRequire } from "node:module";
import { McapWriter, TempBuffer } from "@mcap/core";
import { readFile, writeFile } from "node:fs/promises";

const { RawImage } = createRequire(import.meta.url)("@foxglove/schemas/jsonschema");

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
            bbox: {
              x: 45 + "ABCD".indexOf(id) * 125 + second * 5 + (source === "prediction" ? 10 : 0),
              y: 120 + ("ABCD".indexOf(id) % 2) * 70,
              width: 90,
              height: 65,
            },
            confidence: 0.95 - "ABCD".indexOf(id) * 0.1,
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
const imageSchemaId = await writer.registerSchema({
  name: "foxglove.RawImage",
  encoding: "jsonschema",
  data: encoder.encode(JSON.stringify(RawImage)),
});
const imageChannelId = await writer.registerChannel({
  schemaId: imageSchemaId,
  topic: "/demo/camera/image",
  messageEncoding: "json",
  metadata: new Map(),
});
for (let second = 1; second <= 5; second++) {
  const width = 640;
  const height = 360;
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 3;
      const grid = x % 40 === 0 || y % 40 === 0;
      pixels[offset] = grid ? 65 : 20;
      pixels[offset + 1] = grid ? 80 : 30;
      pixels[offset + 2] = grid ? 95 : 45;
    }
  }
  for (const id of ["ABC", "BA", "BD", "", "AD"][second - 1]) {
    const x0 = 45 + "ABCD".indexOf(id) * 125 + second * 5;
    const y0 = 120 + ("ABCD".indexOf(id) % 2) * 70;
    for (let y = y0; y < y0 + 65; y++) {
      for (let x = x0; x < x0 + 90; x++) {
        const offset = (y * width + x) * 3;
        pixels[offset] = 45;
        pixels[offset + 1] = 110;
        pixels[offset + 2] = 160;
      }
    }
  }
  await writer.addMessage({
    channelId: imageChannelId,
    sequence: second - 1,
    logTime: BigInt(second) * 1_000_000_000n,
    publishTime: BigInt(second) * 1_000_000_000n,
    data: encoder.encode(
      JSON.stringify({
        timestamp: { sec: second, nsec: 0 },
        frame_id: "demo_camera",
        width,
        height,
        encoding: "rgb8",
        step: width * 3,
        data: pixels.toString("base64"),
      }),
    ),
  });
}
await writer.end();
await writeFile(output, buffer.get());
console.log(`Wrote ${output}`);
