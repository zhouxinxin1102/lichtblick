// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0
// Test-only encoder. The client ships only a decoder.
const { CompressedVideo } = require("@foxglove/schemas/jsonschema");
const { McapWriter, TempBuffer } = require("@mcap/core");
const { execFileSync } = require("node:child_process");
const { writeFileSync } = require("node:fs");

async function create() {
  const stream = execFileSync("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "testsrc2=s=96x64:r=5",
    "-frames:v",
    "6",
    "-c:v",
    "libx265",
    "-preset",
    "ultrafast",
    "-x265-params",
    "aud=1:bframes=0:keyint=3:min-keyint=3:scenecut=0:repeat-headers=1:pools=none:frame-threads=1:log-level=error",
    "-f",
    "hevc",
    "pipe:1",
  ]);
  const delimiter = Buffer.from([0, 0, 0, 1, 0x46]);
  const frames = [];
  for (let offset = 0; offset < stream.length; ) {
    const next = stream.indexOf(delimiter, offset + delimiter.length);
    frames.push(stream.subarray(offset, next < 0 ? stream.length : next));
    if (next < 0) {
      break;
    }
    offset = next;
  }
  if (frames.length !== 6) {
    throw new Error("Missing HEVC access units");
  }
  const writable = new TempBuffer();
  const writer = new McapWriter({ writable });
  await writer.start({ profile: "", library: "desktop HEVC test" });
  const schemaId = await writer.registerSchema({
    name: "foxglove.CompressedVideo",
    encoding: "jsonschema",
    data: Buffer.from(JSON.stringify(CompressedVideo)),
  });
  const channelId = await writer.registerChannel({
    topic: "/camera",
    schemaId,
    messageEncoding: "json",
    metadata: new Map(),
  });
  for (const [sequence, frame] of frames.entries()) {
    const logTime = BigInt(sequence) * 200000000n;
    const timestamp = { sec: Math.floor(sequence / 5), nsec: (sequence % 5) * 200000000 };
    const data = Buffer.from(
      JSON.stringify({
        timestamp,
        frame_id: "camera",
        format: "h265",
        data: frame.toString("base64"),
      }),
    );
    await writer.addMessage({ channelId, sequence, logTime, publishTime: logTime, data });
  }
  await writer.end();
  writeFileSync(process.argv[2], writable.get());
}
void create();
