// SPDX-FileCopyrightText: Copyright (C) 2023-2027 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { SLOT_LAYOUTS } from "./constants";
import {
  decodePickId,
  encodePickId,
  packTopicAndAlpha,
  packTopicAndStyle,
  unpackTopicAndAlpha,
  unpackTopicAndStyle,
} from "./types";

describe("Buffer3D types and packing helpers", () => {
  it("matches expected fixed-stride Float32Array slot layouts", () => {
    expect(SLOT_LAYOUTS.lines.strideBytes).toBe(SLOT_LAYOUTS.lines.floatsPerRecord * 4);
    expect(SLOT_LAYOUTS.boxes.strideBytes).toBe(SLOT_LAYOUTS.boxes.floatsPerRecord * 4);
    expect(SLOT_LAYOUTS.arrows.strideBytes).toBe(SLOT_LAYOUTS.arrows.floatsPerRecord * 4);
  });

  it("round-trips topicIndex and line style", () => {
    for (const idx of [0, 1, 17, 255]) {
      for (const style of [0, 1, 2] as const) {
        const packed = packTopicAndStyle(idx, style);
        expect(unpackTopicAndStyle(packed)).toEqual({ topicIndex: idx, style });
      }
    }
  });

  it("round-trips topicIndex and alpha with clamping", () => {
    expect(unpackTopicAndAlpha(packTopicAndAlpha(3, 0.735))).toEqual({
      topicIndex: 3,
      alpha: 0.735,
    });
    expect(unpackTopicAndAlpha(packTopicAndAlpha(0, -0.5))).toEqual({
      topicIndex: 0,
      alpha: 0,
    });
    expect(unpackTopicAndAlpha(packTopicAndAlpha(255, 1.5))).toEqual({
      topicIndex: 255,
      alpha: 1,
    });
  });

  it("encodes and decodes 24-bit stableId pick pixels", () => {
    const [r, g, b, a] = encodePickId(123456);
    expect(decodePickId(r, g, b, a)).toEqual({ stableId: 123456 });

    const [r2, g2, b2, a2] = encodePickId(0x00ffffff);
    expect(decodePickId(r2, g2, b2, a2)).toEqual({ stableId: 0x00ffffff });

    expect(decodePickId(0, 0, 0, 0)).toBeUndefined();
    expect(decodePickId(0, 0, 1, 0)).toBeUndefined();
  });
});
