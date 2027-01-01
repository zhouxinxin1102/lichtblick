// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

/** @jest-environment node */
import { execFileSync } from "child_process";
import { randomUUID } from "crypto";
import { existsSync } from "fs";
import path from "path";

import { CompressedVideo } from "@foxglove/schemas/jsonschema";

import { parseChannel } from "@lichtblick/mcap-support";
import { compare } from "@lichtblick/rostime";
import { MessageEvent } from "@lichtblick/suite";
import type { ISerializedIterableSource } from "@lichtblick/suite-base/src/players/IterablePlayer/IIterableSource";
import { JpegRecordSource } from "@lichtblick/suite-base/src/players/IterablePlayer/Record/JpegRecordSource";

import { IterableJpegDecoder, parseMultipartJpegs } from "../main/IterableJpegDecoder";

const dir = process.env.LICHTBLICK_TEST_FFMPEG_DIR ?? "/usr/bin";
const decoderDirectory = process.env.LICHTBLICK_TEST_JPEG_DECODER_DIR ?? dir;
const ffmpeg = path.join(dir, process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg");
const ffprobe = path.join(dir, process.platform === "win32" ? "ffprobe.exe" : "ffprobe");
const run = (binary: string, args: string[], input?: Buffer) =>
  execFileSync(binary, args, {
    input,
    maxBuffer: 8 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
  });
const enabled = existsSync(ffmpeg) && existsSync(ffprobe);
const encoders = enabled ? run(ffmpeg, ["-hide_banner", "-encoders"]).toString() : "";
if (
  process.env.LICHTBLICK_TEST_JPEG_DECODER_DIR &&
  (!encoders.includes("libx264") || !encoders.includes("libx265"))
) {
  throw new Error("Bundled decoder regression requires fixture generator with H264/H265 encoders");
}
const colors = [25, 50, 80, 110, 140, 170, 200, 230];
const schemaData = new TextEncoder().encode(JSON.stringify(CompressedVideo));
const time = (n: number) => ({ sec: 1, nsec: n * 100_000_000 });

function makeStream(codec: "h264" | "hevc") {
  const params = "aud=1:keyint=4:min-keyint=4:scenecut=0:bframes=2:b-adapt=0:repeat-headers=1";
  const bytes = run(
    ffmpeg,
    [
      "-v",
      "error",
      "-f",
      "rawvideo",
      "-pixel_format",
      "rgb24",
      "-video_size",
      "64x64",
      "-framerate",
      "10",
      "-i",
      "pipe:0",
      "-c:v",
      codec === "h264" ? "libx264" : "libx265",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      ...(codec === "h264"
        ? ["-x264-params", params]
        : ["-x265-params", params + ":open-gop=0:pools=none:frame-threads=1:log-level=error"]),
      "-f",
      codec,
      "pipe:1",
    ],
    Buffer.concat(colors.map((value) => Buffer.alloc(64 * 64 * 3, value))),
  );
  const probe = JSON.parse(
    run(
      ffprobe,
      [
        "-v",
        "error",
        "-f",
        codec,
        "-show_packets",
        "-show_frames",
        "-show_entries",
        "packet=pos,size:frame=pkt_pos,pict_type",
        "-of",
        "json",
        "-i",
        "pipe:0",
      ],
      bytes,
    ).toString(),
  ) as {
    packets_and_frames: (
      | { type: "packet"; pos: string; size: string }
      | { type: "frame"; pkt_pos: string; pict_type: string }
    )[];
  };
  const packets = probe.packets_and_frames.flatMap((item) =>
    item.type === "packet" ? [item] : [],
  );
  const frames = probe.packets_and_frames.flatMap((item) => (item.type === "frame" ? [item] : []));
  expect(packets).toHaveLength(8);
  expect(frames.some((frame) => frame.pict_type === "B")).toBe(true);
  const displayIndices = packets.map((p) => frames.findIndex((f) => f.pkt_pos === p.pos));
  expect(displayIndices).not.toEqual(colors.map((_, i) => i));
  return {
    packets: packets.map(
      (p) => new Uint8Array(bytes.subarray(Number(p.pos), Number(p.pos) + Number(p.size))),
    ),
    displayIndices,
  };
}

function checkColor(jpeg: Uint8Array, value: number): void {
  const rgb = run(
    ffmpeg,
    [
      "-v",
      "error",
      "-f",
      "mjpeg",
      "-i",
      "pipe:0",
      "-f",
      "rawvideo",
      "-pix_fmt",
      "rgb24",
      "-threads",
      "1",
      "pipe:1",
    ],
    Buffer.from(jpeg),
  );
  expect(rgb.length).toBe(64 * 64 * 3);
  const mean = rgb.reduce((sum, channel) => sum + channel, 0) / rgb.length;
  expect(Math.abs(mean - value)).toBeLessThan(12);
}

function fixture(packets: Uint8Array[], codec: string): ISerializedIterableSource {
  const events: MessageEvent<Uint8Array>[] = packets.flatMap((data, i) =>
    ["front", "rear"].map((camera) => {
      const message = new TextEncoder().encode(
        JSON.stringify({
          timestamp: time(i),
          frame_id: camera,
          format: codec,
          data: Buffer.from(data).toString("base64"),
        }),
      );
      return {
        topic: `/${camera}/video`,
        schemaName: "foxglove.CompressedVideo",
        receiveTime: time(i),
        publishTime: time(i),
        message,
        sizeInBytes: message.length,
      };
    }),
  );
  return {
    sourceType: "serialized",
    async initialize() {
      return {
        start: time(0),
        end: time(7),
        topics: ["front", "rear"].map((camera) => ({
          name: `/${camera}/video`,
          schemaName: "foxglove.CompressedVideo",
          messageEncoding: "json",
          schemaEncoding: "jsonschema",
          schemaData,
        })),
        profile: undefined,
        datatypes: new Map(),
        publishersByTopic: new Map(),
        topicStats: new Map(),
        alerts: [],
      };
    },
    async *messageIterator(args) {
      for (const msgEvent of events) {
        if (args.abort?.aborted) {
          return;
        }
        if (
          args.topics.has(msgEvent.topic) &&
          (!args.start || compare(msgEvent.receiveTime, args.start) >= 0) &&
          (!args.end || compare(msgEvent.receiveTime, args.end) <= 0)
        ) {
          yield { type: "message-event", msgEvent };
        }
      }
    },
    async getBackfillMessages(args) {
      return [...args.topics.keys()].flatMap((topic) => {
        const event = events.findLast(
          (e) => e.topic === topic && compare(e.receiveTime, args.time) <= 0,
        );
        return event ? [event] : [];
      });
    },
  };
}

for (const codec of ["h264", "hevc"] as const) {
  const testCodec = encoders.includes(codec === "h264" ? "libx264" : "libx265") ? test : test.skip;
  testCodec(
    `${codec}: real B-frame GOPs, JPEG identity, playback and cold seek`,
    async () => {
      const { packets, displayIndices } = makeStream(codec);
      const decoder = new IterableJpegDecoder(decoderDirectory);
      const decode = jest.fn(
        async (id: string, c: typeof codec | "h264" | "hevc", data: Uint8Array[]) =>
          await decoder.decode(id, c, data),
      );
      const source = new JpegRecordSource(fixture(packets, codec === "hevc" ? "h265" : codec), {
        decode,
        cancel: async (id) => {
          decoder.cancel(id);
        },
      });
      const init = await source.initialize();
      expect(init.topics.map((topic) => topic.name)).toEqual([
        "/front/video",
        "/rear/video",
        "/front/video/jpeg",
        "/rear/video/jpeg",
      ]);
      const raw = new Map([["/front/video", { topic: "/front/video" }]]);
      const jpeg = new Map([["/front/video/jpeg", { topic: "/front/video/jpeg" }]]);
      for await (const event of source.messageIterator({
        topics: raw,
        consumptionType: "partial",
      })) {
        expect(event.type).toBe("message-event");
      }
      expect(decode).not.toHaveBeenCalled();
      const [seek] = await source.getBackfillMessages({
        topics: jpeg,
        time: time(2),
      });
      const jpegTopic = init.topics.find((t) => t.name === "/front/video/jpeg")!;
      expect(jpegTopic.messageEncoding).toBe("ros1");
      expect(jpegTopic.schemaEncoding).toBe("ros1msg");
      const { deserialize: deserializeJpeg } = parseChannel({
        messageEncoding: jpegTopic.messageEncoding!,
        schema: {
          name: jpegTopic.schemaName!,
          encoding: jpegTopic.schemaEncoding!,
          data: jpegTopic.schemaData!,
        },
      });
      const readJpeg = (msg: Uint8Array) =>
        deserializeJpeg(msg) as {
          header: { stamp: unknown; frame_id: string };
          format: string;
          data: Uint8Array;
        };
      expect(seek?.receiveTime).toEqual(time(2));
      const seekMsg = readJpeg(seek!.message);
      expect(seekMsg.header.stamp).toEqual(time(2));
      expect(seekMsg.header.frame_id).toBe("front");
      checkColor(Buffer.from(seekMsg.data), colors[displayIndices[2]!]!);
      let count = 0;
      for await (const item of source.messageIterator({
        topics: new Map([...raw, ...jpeg]),
        consumptionType: "partial",
      })) {
        if (item.type !== "message-event") {
          throw new Error(JSON.stringify(item));
        }
        if (item.msgEvent.topic !== "/front/video/jpeg") {
          continue;
        }
        const msg = readJpeg(item.msgEvent.message);
        expect(msg.format).toBe("jpeg");
        expect(msg.header.stamp).toEqual(time(count));
        expect(item.msgEvent.publishTime).toEqual(time(count));
        checkColor(Buffer.from(msg.data), colors[displayIndices[count]!]!);
        count++;
      }
      expect(count).toBe(8);
      expect(decode).toHaveBeenCalledTimes(2);
      const rear = new Map([["/rear/video/jpeg", { topic: "/rear/video/jpeg" }]]);
      const both = await source.getBackfillMessages({
        topics: new Map([...jpeg, ...rear]),
        time: time(1),
      });
      expect(both).toHaveLength(2);
      expect(both.map((event) => event.topic)).toEqual(["/front/video/jpeg", "/rear/video/jpeg"]);
      for (const event of both) {
        const msg = readJpeg(event.message);
        expect(event.receiveTime).toEqual(time(1));
        expect(msg.header.frame_id).toBe(event.topic.split("/")[1]);
        checkColor(Buffer.from(msg.data), colors[displayIndices[1]!]!);
      }
      expect(decode).toHaveBeenCalledTimes(3);
      const id = randomUUID();
      const canceled = decoder.decode(id, codec, packets.slice(0, 4));
      decoder.cancel(id);
      await expect(canceled).rejects.toThrow();
      await expect(decoder.decode(randomUUID(), codec, [Uint8Array.of(1, 2, 3)])).rejects.toThrow();
      await expect(decoder.decode(randomUUID(), codec, packets.slice(0, 4))).resolves.toHaveLength(
        4,
      );
      await source.terminate();
    },
    60_000,
  );
}

test("rejects incomplete or malformed multipart JPEG output", () => {
  expect(() =>
    parseMultipartJpegs(
      Buffer.from(
        "--ffmpeg\r\nContent-type: image/jpeg\r\nContent-length: 4\r\n\r\n\xff\xd8\xff\xd9\r\n",
        "latin1",
      ),
    ),
  ).toThrow();
});
