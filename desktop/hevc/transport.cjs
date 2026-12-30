// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// Linux, Node 24. Run with the path to the freshly built helper.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");

const { HevcDecoder } = require("../../packages/suite-desktop/src/main/hevcDecoder.ts");

function slots(size) {
  return fs.readdirSync("/proc/self/fd").filter((fd) => {
    try {
      return (
        fs.readlinkSync("/proc/self/fd/" + fd).startsWith("/dev/shm/lichtblick-") &&
        (size == null || fs.fstatSync(Number(fd)).size === size)
      );
    } catch {
      return false;
    }
  }).length;
}

async function test() {
  const stream = execFileSync("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "testsrc2=s=320x180:r=30",
    "-frames:v",
    "12",
    "-c:v",
    "libx265",
    "-preset",
    "ultrafast",
    "-x265-params",
    "aud=1:bframes=0:pools=none:frame-threads=1:log-level=error:colormatrix=bt709",
    "-f",
    "hevc",
    "pipe:1",
  ]);
  const reference = execFileSync(
    "ffmpeg",
    [
      "-v",
      "error",
      "-f",
      "hevc",
      "-i",
      "pipe:0",
      "-f",
      "rawvideo",
      "-pix_fmt",
      "yuv420p",
      "pipe:1",
    ],
    { input: stream, maxBuffer: 2000000 },
  );
  const delimiter = Buffer.from("000000014601", "hex");
  const frames = [];
  for (let offset = 0; offset < stream.length;) {
    const next = stream.indexOf(delimiter, offset + delimiter.length);
    frames.push(stream.subarray(offset, next < 0 ? stream.length : next));
    if (next < 0) {break;}
    offset = next;
  }
  assert.equal(frames.length, 12);
  for (const mode of ["rgba", "yuv", "shm"]) {
    process.env.LICHTBLICK_HEVC_TRANSPORT = mode;
    const before = slots();
    const a = new HevcDecoder(process.argv[2]);
    const b = new HevcDecoder(process.argv[2]);
    try {
      assert.equal(slots(), before + (mode === "shm" ? 2 : 0));
      const size = 320 * 180 * (mode === "rgba" ? 4 : 1.5);
      const first = a.decode(frames[0]);
      await assert.rejects(a.decode(frames[0]), /concurrent/);
      const outputs = [await first];
      for (let i = 1; i < frames.length; ++i) {
        const [current, previous] = await Promise.all([
          a.decode(frames[i]),
          b.decode(frames[i - 1]),
        ]);
        assert.deepEqual(previous, outputs[i - 1]);
        outputs.push(current);
      }
      assert.equal(outputs[0].pixels.length, size);
      if (mode === "shm") {assert.equal(slots(size), 2);}
      if (mode !== "rgba") {
        assert.equal(outputs[0].format, "I420");
        assert.equal(outputs[0].bt709, true);
        assert.equal(Buffer.concat(outputs.map((f) => f.pixels)).equals(reference), true);
      }
      const pending = b.decode(frames.at(-1));
      b.close();
      await assert.rejects(pending, /closed/);
      console.log(mode, size, "bytes per frame");
    } finally {
      a.close();
      b.close();
    }
    assert.equal(slots(), before);
  }
}
void test();
