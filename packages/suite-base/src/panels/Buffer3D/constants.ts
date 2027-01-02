// SPDX-FileCopyrightText: Copyright (C) 2023-2027 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import type { Buffer3DConfig, SlotKey, SlotLayout } from "./types";

export const BUFFER_3D_PANEL_TYPE = "Buffer3D";

/**
 * Fixed-stride Float32Array slot layouts sized for live SceneUpdate streams.
 */
export const SLOT_LAYOUTS: Record<SlotKey, SlotLayout> = {
  // x, y, z, s, side, r, g, b, packedTopicStyle, stableId, alpha
  lines: {
    strideBytes: 44,
    floatsPerRecord: 11,
    capacity: 120_000,
  },
  // x, y, z, sx, sy, sz, qx, qy, qz, qw, r, g, b, stableId, packedTopicAlpha
  boxes: {
    strideBytes: 60,
    floatsPerRecord: 15,
    capacity: 4_096,
  },
  // x, y, z, len, radius, qx, qy, qz, qw, r, g, b, stableId, packedTopicAlpha
  arrows: {
    strideBytes: 56,
    floatsPerRecord: 14,
    capacity: 4_096,
  },
  // x, y, z, u, v, r, g, b, packedTopicPattern, stableId, alpha
  triangles: {
    strideBytes: 44,
    floatsPerRecord: 11,
    capacity: 180_000,
  },
  // x, y, z, sx, sy, sz, qx, qy, qz, qw, r, g, b, stableId, packedTopicAlpha
  spheres: {
    strideBytes: 60,
    floatsPerRecord: 15,
    capacity: 4_096,
  },
  // x, y, z, bottomRadius, topRadius, height, qx, qy, qz, qw, r, g, b, stableId, packedTopicAlpha
  cylinders: {
    strideBytes: 60,
    floatsPerRecord: 15,
    capacity: 4_096,
  },
};

export const SLOT_KEYS: readonly SlotKey[] = [
  "lines",
  "boxes",
  "arrows",
  "triangles",
  "spheres",
  "cylinders",
];

export const BUFFER_COPIES_PER_SLOT = 2;

export const DATA_TEXTURE_SIZE = 256;

export const PICK_HOVER_THROTTLE_MS = 45;

export const DEFAULT_TOPIC_PALETTE: readonly (readonly [number, number, number])[] = [
  [0.24, 0.76, 0.98],
  [0.98, 0.74, 0.24],
  [0.34, 0.92, 0.62],
  [0.98, 0.45, 0.42],
  [0.72, 0.56, 0.98],
  [0.96, 0.58, 0.84],
];

export const BUFFER_3D_DEFAULT_CONFIG: Buffer3DConfig = {
  showGrid: true,
  showHud: true,
  demoMode: false,
  topicVisible: {},
  topicHighlight: {},
};
