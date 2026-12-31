// SPDX-License-Identifier: MPL-2.0
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const path = require("node:path");
const fixture = require("./fixture.json");

const target = process.argv[2] ?? process.platform + "-" + process.arch;
const dir = process.argv[3] ?? path.join(__dirname, "dist", target);
const extension = target.startsWith("win32-") ? ".exe" : "";
const run = (binary, args, input) =>
  execFileSync(path.join(dir, binary + extension), args, {
    input,
    maxBuffer: 8 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
  });
for (const [codec, encoded] of Object.entries(fixture)) {
  const data = Buffer.from(encoded, "base64");
  const opts = ["-threads", "1", "-err_detect", "explode", "-max_pixels", "9437184", "-f", codec];
  const frames = JSON.parse(
    run(
      "ffprobe",
      [
        "-v",
        "error",
        ...opts,
        "-show_frames",
        "-show_entries",
        "frame=pkt_pos,pict_type,width,height,key_frame",
        "-of",
        "json",
        "-i",
        "pipe:0",
      ],
      data,
    ),
  ).frames;
  assert.equal(frames.length, 4);
  assert.ok(frames.some((frame) => frame.pict_type === "B"));
  assert.equal(new Set(frames.map((frame) => frame.pkt_pos)).size, 4);
  const jpeg = run(
    "ffmpeg",
    [
      "-v",
      "error",
      "-xerror",
      ...opts,
      "-i",
      "pipe:0",
      "-map",
      "0:v:0",
      "-vf",
      "showinfo=checksum=0",
      "-fps_mode",
      "passthrough",
      "-c:v",
      "mjpeg",
      "-threads",
      "1",
      "-q:v",
      "3",
      "-f",
      "mpjpeg",
      "pipe:1",
    ],
    data,
  );
  assert.equal(jpeg.toString("latin1").match(/Content-type: image\/jpeg/g)?.length, 4);
  console.log("Bundled JPEG smoke passed:", target, codec);
}
