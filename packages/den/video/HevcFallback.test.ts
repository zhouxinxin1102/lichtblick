// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { VideoPlayer } from "./VideoPlayer";

const originals = {
  VideoDecoder: globalThis.VideoDecoder,
  VideoFrame: globalThis.VideoFrame,
  EncodedVideoChunk: globalThis.EncodedVideoChunk,
};

class Frame {
  public timestamp: number;
  public options: VideoFrameBufferInit;
  public codedWidth = 2;
  public codedHeight = 2;
  public constructor(_pixels: Uint8Array, opts: VideoFrameBufferInit) {
    this.timestamp = opts.timestamp;
    this.options = opts;
  }
  public clone() {
    return this;
  }
  public close = jest.fn();
}
const config = { codec: "hvc1.1.6.L93.B0" };
const key = { data: new Uint8Array([1, 2]), timestampMicros: 10, type: "key" as const };
const pixels = { pixels: new Uint8Array(16), width: 2, height: 2 };
function setup() {
  globalThis.VideoFrame = Frame as unknown as typeof VideoFrame;
  const bridge = {
    status: jest.fn(),
    decode: jest.fn(async () => pixels),
    close: jest.fn(async () => undefined),
  };
  const player = new VideoPlayer(bridge);
  return { player, bridge };
}

afterEach(() => {
  Object.assign(globalThis, originals);
});

it("replays the chain to the requested timestamp and releases the session on seek", async () => {
  const { player, bridge } = setup();
  await player.init(config);
  const result = await player.decodeFrames([key, { ...key, type: "delta", timestampMicros: 55 }]);
  expect(result).toMatchObject({ type: "target", frame: { timestamp: 55 } });
  expect(bridge.decode).toHaveBeenCalledTimes(2);
  player.resetForSeek();
  expect(bridge.close).toHaveBeenCalledTimes(1);
  expect(player.isInitialized()).toBe(false);
  player.close();
});

it("discards a late reply after close", async () => {
  const { player, bridge } = setup();
  await player.init(config);
  bridge.decode.mockImplementationOnce(async () => {
    player.close();
    return pixels;
  });
  expect(await player.decodeFrames([key])).toEqual({ type: "aborted" });
  expect(player.lastVideoFrame).toBeUndefined();
});

it("falls back after synchronous configuration rejection", async () => {
  globalThis.VideoDecoder = class {
    public static async isConfigSupported() {
      return { supported: true };
    }
    public configure() {
      throw new Error("unsupported profile");
    }
    public close = jest.fn();
  } as unknown as typeof VideoDecoder;
  const { player, bridge } = setup();
  await player.init(config);
  expect(bridge.status).toHaveBeenCalledWith(expect.stringContaining("unsupported profile"));
  expect((await player.decodeFrames([key])).type).toBe("target");
  player.close();
});

it("retries the first keyframe after an asynchronous WebCodecs error", async () => {
  globalThis.VideoDecoder = class {
    public static async isConfigSupported() {
      return { supported: true };
    }
    public state = "configured";
    public constructor(private init: VideoDecoderInit) {}
    public configure = jest.fn();
    public decode() {
      queueMicrotask(() => {
        this.init.error(new DOMException("HEVC failed"));
      });
    }
    public close = jest.fn();
  } as unknown as typeof VideoDecoder;
  globalThis.EncodedVideoChunk = jest.fn();
  const { player, bridge } = setup();
  await player.init(config);
  expect((await player.decodeFrames([key])).type).toBe("target");
  expect(bridge.decode).toHaveBeenCalledTimes(1);
  player.close();
});

it.each(["I420", "NV12"] as const)("preserves %s color metadata and timestamps", async (format) => {
  const { player, bridge } = setup();
  const yuv = { ...pixels, pixels: new Uint8Array(6), format, bt709: true };
  bridge.decode.mockResolvedValueOnce(yuv);
  await player.init(config);
  expect(await player.decodeFrames([key])).toMatchObject({
    type: "target",
    frame: {
      options: {
        format,
        colorSpace: { matrix: "bt709", fullRange: false },
        timestamp: key.timestampMicros,
      },
    },
  });
  player.close();
});
