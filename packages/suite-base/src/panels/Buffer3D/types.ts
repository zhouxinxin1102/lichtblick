// SPDX-FileCopyrightText: Copyright (C) 2023-2027 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

export type SlotKey = "lines" | "boxes" | "arrows" | "triangles" | "spheres" | "cylinders";

/**
 * Autonomous-driving lane line styles (4-bit value 0..15 packed into line vertices):
 * 0: solid
 * 1: dashed
 * 2: double_solid
 * 3: double_dashed
 * 4: left_solid_right_dashed
 * 5: left_dashed_right_solid
 * 6: short_dashed (intersection guide line)
 * 7: curb (alternating high-contrast road edge blocks)
 * 8: fishbone (speed-reduction outer dashed + inner solid)
 */
export type LineStyle = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

/**
 * Procedural ground/polygon fill patterns (4-bit value 0..15 packed into triangle vertices):
 * 0: solid fill (drivable area, stop bar, road arrow, generic polygon)
 * 1: crosswalk (zebra stripes along U)
 * 2: hatch (45-deg diagonal diversion / no-entry stripes)
 * 3: grid (criss-cross no-parking box)
 */
export type FillPattern = 0 | 1 | 2 | 3;

export type RoadArrowType =
  | "straight"
  | "left"
  | "right"
  | "straight_left"
  | "straight_right"
  | "u_turn"
  | "left_right";

export interface SlotLayout {
  readonly strideBytes: number;
  readonly floatsPerRecord: number;
  readonly capacity: number;
}

export interface FramePacket {
  readonly slotKey: SlotKey;
  readonly count: number;
  readonly buffer: ArrayBuffer;
}

export interface EntityMetadata {
  readonly stableId: number;
  readonly topic: string;
  readonly topicIndex: number;
  readonly entityId: string;
  readonly frameId: string;
  readonly timestampSec: number;
  readonly cubeCount: number;
  readonly arrowCount: number;
  readonly lineCount: number;
  readonly sphereCount: number;
  readonly cylinderCount: number;
  readonly triangleCount: number;
  readonly metadata: ReadonlyArray<{ readonly key: string; readonly value: string }>;
}

export interface PickedEntity {
  readonly stableId: number;
}

export interface FrameOption {
  readonly label: string;
  readonly value: string;
}

export interface Buffer3DConfig {
  fixedFrame?: string;
  showGrid: boolean;
  showHud?: boolean;
  demoMode?: boolean;
  topicVisible: Record<string, boolean>;
  topicHighlight: Record<string, boolean>;
}

export interface TopicInfoItem {
  readonly topic: string;
  readonly topicIndex: number;
  readonly entityCount: number;
  readonly color: readonly [number, number, number];
}

export const PICK_STABLE_ID_MASK = 0x00ffffff; // 24-bit unique entity ID (~16.7M entities)

/**
 * Pack a topic index (0..255) and 4-bit style/pattern (0..15) into a float32-safe integer.
 */
export function packTopicAndStyle(topicIndex: number, style: number): number {
  const ns = Math.max(0, Math.min(255, Math.floor(topicIndex)));
  const st = Math.max(0, Math.min(15, Math.floor(style)));
  return ns * 16 + st;
}

export function unpackTopicAndStyle(packed: number): { topicIndex: number; style: LineStyle } {
  const raw = Math.floor(packed);
  const topicIndex = Math.floor(raw / 16) & 0xff;
  const styleRaw = raw & 0x0f;
  const style = (styleRaw <= 8 ? styleRaw : 0) as LineStyle;
  return { topicIndex, style };
}

/**
 * Pack a topic index (0..255) and normalized opacity/confidence [0, 1] into a float32.
 */
export function packTopicAndAlpha(topicIndex: number, alpha: number): number {
  const ns = Math.max(0, Math.min(255, Math.floor(topicIndex)));
  const clamped = Math.max(0, Math.min(1, alpha));
  return ns * 1024 + Math.round(clamped * 1000);
}

export function unpackTopicAndAlpha(packed: number): { topicIndex: number; alpha: number } {
  const raw = Math.floor(packed);
  const topicIndex = Math.floor(raw / 1024) & 0xff;
  const alpha = (raw % 1024) / 1000;
  return { topicIndex, alpha: Math.max(0, Math.min(1, alpha)) };
}

/**
 * Encode a 24-bit stableId into RGBA8 for 1x1 GPU ID picking (A = 255 when non-zero).
 */
export function encodePickId(stableId: number): [number, number, number, number] {
  const id = stableId & PICK_STABLE_ID_MASK;
  if (id === 0) {
    return [0, 0, 0, 0];
  }
  const r = (id >>> 16) & 0xff;
  const g = (id >>> 8) & 0xff;
  const b = id & 0xff;
  return [r, g, b, 255];
}

export function decodePickId(r: number, g: number, b: number, a: number): PickedEntity | undefined {
  if (a === 0) {
    return undefined;
  }
  const id = (((r & 0xff) << 16) | ((g & 0xff) << 8) | (b & 0xff)) >>> 0;
  if (id === 0) {
    return undefined;
  }
  return { stableId: id };
}
