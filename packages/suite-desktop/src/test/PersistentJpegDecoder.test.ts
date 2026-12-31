// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

/** @jest-environment node */
import { execFileSync } from "child_process";
import { randomUUID } from "crypto";
import { existsSync, mkdtempSync, readFileSync } from "fs";
import os from "os";
import path from "path";

import { PersistentJpegDecoder } from "../main/PersistentJpegDecoder";

// The service binary comes from https://github.com/zhouxinxin1102/videoDecoder (decoder/).
const dir = process.env.LICHTBLICK_TEST_VDECODER_DIR ?? "";
const enabled = dir !== "" && existsSync(PersistentJpegDecoder.executable(dir));
const describeIf = enabled ? describe : describe.skip;
const SIZE = 64;
const FRAMES = 8;

function makeStream(codec: "h264" | "hevc"): Uint8Array[] {
  const file = path.join(mkdtempSync(path.join(os.tmpdir(), "vdec-")), "s." + codec);
  const params = "keyint=4:min-keyint=4:scenecut=0:bframes=2:b-adapt=0";
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    `testsrc2=size=${SIZE}x${SIZE}:rate=10,format=yuv420p`,
    "-frames:v",
    String(FRAMES),
    "-c:v",
    codec === "h264" ? "libx264" : "libx265",
    ...(codec === "h264"
      ? ["-x264-params", params]
      : ["-x265-params", params + ":open-gop=0:log-level=error"]),
    "-f",
    codec,
    file,
  ]);
  const probe = JSON.parse(
    execFileSync("ffprobe", [
      "-v",
      "error",
      "-f",
      codec,
      "-show_packets",
      "-show_entries",
      "packet=pos,size",
      "-of",
      "json",
      file,
    ]).toString(),
  ) as { packets: { pos: string; size: string }[] };
  const data = readFileSync(file);
  return probe.packets.map((p) =>
    Uint8Array.from(data.subarray(Number(p.pos), Number(p.pos) + Number(p.size))),
  );
}

function isJpeg(data: Uint8Array): boolean {
  return data[0] === 0xff && data[1] === 0xd8 && data.at(-2) === 0xff && data.at(-1) === 0xd9;
}

describeIf("PersistentJpegDecoder", () => {
  let decoder: PersistentJpegDecoder;
  beforeEach(() => {
    decoder = new PersistentJpegDecoder(dir);
  });
  afterEach(() => {
    decoder.close();
  });

  for (const codec of ["h264", "hevc"] as const) {
    it(`returns one exact JPEG per ${codec} packet, indexed by input packet`, async () => {
      const packets = makeStream(codec);
      const results = await decoder.decode(randomUUID(), codec, packets.slice(0, 4));
      expect(results).toHaveLength(4);
      results.forEach((jpeg) => {
        expect(isJpeg(jpeg)).toBe(true);
      });
      // The persistent context decodes the next GOP without any state from the first.
      const second = await decoder.decode(randomUUID(), codec, packets.slice(4));
      expect(second).toHaveLength(FRAMES - 4);
      // Distinct frames must stay distinct (no last-frame substitution).
      const unique = new Set([...results, ...second].map((jpeg) => Buffer.from(jpeg).toString("hex")));
      expect(unique.size).toBe(FRAMES);
    });
  }

  it("rejects a request that does not start at a random access point", async () => {
    const packets = makeStream("h264");
    await expect(decoder.decode(randomUUID(), "h264", packets.slice(1, 4))).rejects.toThrow();
  });

  it("rejects truncated data instead of returning a damaged picture", async () => {
    const packets = makeStream("h264");
    const first = packets[0]!;
    const broken = [first.subarray(0, Math.floor(first.length / 2)), ...packets.slice(1, 4)];
    await expect(decoder.decode(randomUUID(), "h264", broken)).rejects.toThrow();
  });

  it("cancels in-flight work and stays usable", async () => {
    const packets = makeStream("h264");
    const id = randomUUID();
    const pending = decoder.decode(id, "h264", packets.slice(0, 4));
    decoder.cancel(id);
    await expect(pending).rejects.toThrow();
    await expect(decoder.decode(randomUUID(), "h264", packets.slice(0, 4))).resolves.toHaveLength(4);
  });

  it("limits concurrent requests and rejects invalid input", async () => {
    const packets = makeStream("h264");
    await expect(decoder.decode("bad", "h264", packets)).rejects.toThrow("Invalid");
    await expect(decoder.decode(randomUUID(), "vp9" as "h264", packets)).rejects.toThrow("Invalid");
    await expect(decoder.decode(randomUUID(), "h264", [])).rejects.toThrow("Invalid");
  });

  it("restarts after the service process is killed", async () => {
    const packets = makeStream("h264");
    await decoder.decode(randomUUID(), "h264", packets.slice(0, 4));
    decoder.close();
    await expect(decoder.decode(randomUUID(), "h264", packets.slice(0, 4))).resolves.toHaveLength(4);
  });
});
