// SPDX-FileCopyrightText: Copyright (C) 2023-2027 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

export type SlotKey = "lines" | "boxes" | "arrows";

export type LineStyle = 0 | 1 | 2; // 0: solid, 1: dashed, 2: double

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
 * Pack a topic index (0..255) and line style (0..15) into a float32-safe integer.
 */
export function packTopicAndStyle(topicIndex: number, style: LineStyle): number {
  const ns = Math.max(0, Math.min(255, Math.floor(topicIndex)));
  const st = Math.max(0, Math.min(15, Math.floor(style)));
  return ns * 16 + st;
}

export function unpackTopicAndStyle(packed: number): { topicIndex: number; style: LineStyle } {
  const raw = Math.floor(packed);
  const topicIndex = Math.floor(raw / 16) & 0xff;
  const styleRaw = raw & 0x0f;
  const style: LineStyle = styleRaw === 1 || styleRaw === 2 ? styleRaw : 0;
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
