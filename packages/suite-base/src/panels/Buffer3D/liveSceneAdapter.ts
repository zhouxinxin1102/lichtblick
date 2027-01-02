// SPDX-FileCopyrightText: Copyright (C) 2023-2027 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { ObjectPool } from "@lichtblick/den/collection";
import { toNanoSec, toSec, Time } from "@lichtblick/rostime";
import {
  makePose,
  Pose,
  Transform,
  TransformTree,
} from "@lichtblick/suite-base/panels/ThreeDeeRender/transforms";

import { BufferPool } from "./bufferPool";
import { DEFAULT_TOPIC_PALETTE, SLOT_LAYOUTS } from "./constants";
import {
  EntityMetadata,
  FrameOption,
  FramePacket,
  packTopicAndAlpha,
  packTopicAndStyle,
  SlotKey,
  TopicInfoItem,
} from "./types";

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

interface Quat {
  x: number;
  y: number;
  z: number;
  w: number;
}

interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

interface RawPose {
  position?: Partial<Vec3>;
  orientation?: Partial<Quat>;
}

interface RawCube {
  pose?: RawPose;
  size?: Partial<Vec3>;
  color?: Partial<Rgba>;
}

interface RawArrow {
  pose?: RawPose;
  shaft_length?: number;
  shaft_diameter?: number;
  head_length?: number;
  head_diameter?: number;
  color?: Partial<Rgba>;
}

interface RawLine {
  type?: number; // 0: LINE_STRIP, 1: LINE_LOOP, 2: LINE_LIST
  pose?: RawPose;
  thickness?: number;
  points?: ReadonlyArray<Partial<Vec3>>;
  color?: Partial<Rgba>;
}

interface RawEntity {
  timestamp?: Partial<Time>;
  frame_id?: string;
  id?: string;
  frame_locked?: boolean;
  metadata?: ReadonlyArray<{ key?: string; value?: string }>;
  cubes?: ReadonlyArray<RawCube>;
  arrows?: ReadonlyArray<RawArrow>;
  lines?: ReadonlyArray<RawLine>;
}

interface RawDeletion {
  type?: number; // 0: MATCHING_ID, 1: ALL
  id?: string;
}

export interface RawSceneUpdateMessage {
  deletions?: ReadonlyArray<RawDeletion>;
  entities?: ReadonlyArray<RawEntity>;
}

interface RawTransformEntry {
  timestamp?: Partial<Time>;
  header?: { stamp?: Partial<Time>; frame_id?: string };
  parent_frame_id?: string;
  child_frame_id?: string;
  translation?: Partial<Vec3>;
  rotation?: Partial<Quat>;
  transform?: {
    translation?: Partial<Vec3>;
    rotation?: Partial<Quat>;
  };
}

interface StoredEntity {
  readonly stableId: number;
  readonly topic: string;
  readonly topicIndex: number;
  readonly entityId: string;
  readonly frameId: string;
  readonly timestamp: Time;
  readonly frameLocked: boolean;
  readonly cubes: ReadonlyArray<RawCube>;
  readonly arrows: ReadonlyArray<RawArrow>;
  readonly lines: ReadonlyArray<RawLine>;
  readonly metadata: ReadonlyArray<{ readonly key: string; readonly value: string }>;
}

function normalizeFrameId(frameId: string): string {
  return frameId.startsWith("/") ? frameId.slice(1) : frameId;
}

function normalizeTime(raw?: Partial<Time>, fallback?: Time): Time {
  if (raw != undefined && typeof raw.sec === "number") {
    return { sec: raw.sec, nsec: typeof raw.nsec === "number" ? raw.nsec : 0 };
  }
  return fallback ?? { sec: 0, nsec: 0 };
}

function normalizeQuat(q: Quat): [number, number, number, number] {
  const len = Math.hypot(q.x, q.y, q.z, q.w);
  if (len < 1e-8) {
    return [0, 0, 0, 1];
  }
  return [q.x / len, q.y / len, q.z / len, q.w / len];
}

function applyRawPose(out: Pose, pose?: RawPose): void {
  out.position.x = pose?.position?.x ?? 0;
  out.position.y = pose?.position?.y ?? 0;
  out.position.z = pose?.position?.z ?? 0;
  const qx = pose?.orientation?.x ?? 0;
  const qy = pose?.orientation?.y ?? 0;
  const qz = pose?.orientation?.z ?? 0;
  const qw = pose?.orientation?.w ?? 1;
  const len = Math.hypot(qx, qy, qz, qw);
  if (len < 1e-8) {
    out.orientation.x = 0;
    out.orientation.y = 0;
    out.orientation.z = 0;
    out.orientation.w = 1;
  } else {
    out.orientation.x = qx / len;
    out.orientation.y = qy / len;
    out.orientation.z = qz / len;
    out.orientation.w = qw / len;
  }
}

function rotatePointByQuat(x: number, y: number, z: number, q: Quat): [number, number, number] {
  const uvx = q.y * z - q.z * y;
  const uvy = q.z * x - q.x * z;
  const uvz = q.x * y - q.y * x;
  const uuvx = q.y * uvz - q.z * uvy;
  const uuvy = q.z * uvx - q.x * uvz;
  const uuvz = q.x * uvy - q.y * uvx;
  return [x + 2 * (q.w * uvx + uuvx), y + 2 * (q.w * uvy + uuvy), z + 2 * (q.w * uvz + uuvz)];
}

function composePoint(
  localX: number,
  localY: number,
  localZ: number,
  pose: Pose,
): [number, number, number] {
  const [rx, ry, rz] = rotatePointByQuat(localX, localY, localZ, pose.orientation);
  return [pose.position.x + rx, pose.position.y + ry, pose.position.z + rz];
}

function composeQuat(a: Quat, b: Quat): Quat {
  return {
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
  };
}

/**
 * Ingests live Lichtblick SceneUpdate and TF messages, resolves frame transforms
 * through the existing TransformTree, and packs active primitives into reusable
 * fixed-stride Float32Array buffers.
 */
export class LiveSceneAdapter {
  readonly #pool: BufferPool;
  readonly #transformPool = new ObjectPool(Transform.Empty);
  readonly #transformTree = new TransformTree(this.#transformPool);

  readonly #topicIndices = new Map<string, number>();
  readonly #topicEntities = new Map<string, Map<string, StoredEntity>>();
  readonly #stableIdByKey = new Map<string, number>();
  readonly #entityByStableId = new Map<number, StoredEntity>();
  readonly #knownEntityFrames = new Set<string>();

  readonly #tmpInputPose = makePose();
  readonly #tmpOutputPose = makePose();

  #nextTopicIndex = 1;
  #nextStableId = 1;
  #tfUpdateCount = 0;

  public constructor(pool: BufferPool = new BufferPool()) {
    this.#pool = pool;
  }

  public getTfUpdateCount(): number {
    return this.#tfUpdateCount;
  }

  public getAvailableFrames(): string[] {
    const frames = new Set<string>(this.#transformTree.frames().keys());
    for (const frame of this.#knownEntityFrames) {
      if (frame.length > 0) {
        frames.add(frame);
      }
    }
    return Array.from(frames).sort();
  }

  public getFrameOptions(): FrameOption[] {
    const treeList = this.#transformTree.frameList();
    const seen = new Set(treeList.map((item) => item.value));
    const extras = Array.from(this.#knownEntityFrames)
      .filter((f) => f.length > 0 && !seen.has(f))
      .sort()
      .map((f) => ({ label: `${f} (no transform)`, value: f }));
    return [...treeList, ...extras];
  }

  public getResolvedFixedFrame(fixedFrame?: string): string | undefined {
    if (fixedFrame != undefined && fixedFrame.length > 0) {
      return normalizeFrameId(fixedFrame);
    }
    return this.chooseDefaultFixedFrame();
  }

  public getTopicInfos(): TopicInfoItem[] {
    const infos: TopicInfoItem[] = [];
    for (const [topic, topicIndex] of this.#topicIndices) {
      const entityCount = this.#topicEntities.get(topic)?.size ?? 0;
      const color = DEFAULT_TOPIC_PALETTE[(topicIndex - 1) % DEFAULT_TOPIC_PALETTE.length] ?? [
        0.24, 0.76, 0.98,
      ];
      infos.push({ topic, topicIndex, entityCount, color });
    }
    return infos.sort((a, b) => a.topic.localeCompare(b.topic));
  }

  public reset(): void {
    this.#transformTree.clear();
    this.#topicEntities.clear();
    this.#entityByStableId.clear();
    this.#knownEntityFrames.clear();
    this.#tfUpdateCount = 0;
  }

  public recycle(slotKey: SlotKey, buffer: ArrayBuffer): boolean {
    return this.#pool.recycle(slotKey, buffer);
  }

  public inspect(stableId: number): EntityMetadata | undefined {
    const entity = this.#entityByStableId.get(stableId);
    if (!entity) {
      return undefined;
    }
    return {
      stableId: entity.stableId,
      topic: entity.topic,
      topicIndex: entity.topicIndex,
      entityId: entity.entityId,
      frameId: entity.frameId,
      timestampSec: toSec(entity.timestamp),
      cubeCount: entity.cubes.length,
      arrowCount: entity.arrows.length,
      lineCount: entity.lines.length,
      metadata: entity.metadata,
    };
  }

  public addTransformMessage(msg: unknown, fallbackTime?: Time): void {
    if (msg == undefined || typeof msg !== "object") {
      return;
    }
    const record = msg as { transforms?: ReadonlyArray<RawTransformEntry> };
    const transforms = record.transforms;
    if (Array.isArray(transforms)) {
      for (const entry of transforms as ReadonlyArray<RawTransformEntry>) {
        this.#addSingleTransform(entry, fallbackTime);
      }
      return;
    }
    this.#addSingleTransform(msg, fallbackTime);
  }

  #addSingleTransform(entry: RawTransformEntry, fallbackTime?: Time): void {
    const rawParentFrameId = entry.parent_frame_id ?? entry.header?.frame_id;
    const rawChildFrameId = entry.child_frame_id;
    if (
      rawParentFrameId == undefined ||
      rawChildFrameId == undefined ||
      rawChildFrameId.length === 0
    ) {
      return;
    }
    const parentFrameId = normalizeFrameId(rawParentFrameId);
    const childFrameId = normalizeFrameId(rawChildFrameId);
    if (parentFrameId.length === 0 || childFrameId.length === 0) {
      return;
    }
    const t = entry.translation ?? entry.transform?.translation;
    const r = entry.rotation ?? entry.transform?.rotation;
    if (!t || !r) {
      return;
    }
    const time = normalizeTime(entry.timestamp ?? entry.header?.stamp, fallbackTime);
    const tf = new Transform(
      [t.x ?? 0, t.y ?? 0, t.z ?? 0],
      [r.x ?? 0, r.y ?? 0, r.z ?? 0, r.w ?? 1],
    );
    this.#transformTree.addTransform(childFrameId, parentFrameId, toNanoSec(time), tf);
    this.#tfUpdateCount += 1;
  }

  public addSceneUpdateMessage(
    topic: string,
    msg: RawSceneUpdateMessage,
    fallbackTime?: Time,
    sceneUpdateMode?: "incremental" | "snapshot",
  ): void {
    const topicIndex = this.#getOrCreateTopicIndex(topic);
    let bucket = this.#topicEntities.get(topic);
    if (!bucket) {
      bucket = new Map();
      this.#topicEntities.set(topic, bucket);
    }

    if (sceneUpdateMode === "snapshot") {
      for (const old of bucket.values()) {
        this.#entityByStableId.delete(old.stableId);
      }
      bucket.clear();
    } else {
      const deletions = msg.deletions;
      if (Array.isArray(deletions)) {
        for (const del of deletions as ReadonlyArray<RawDeletion>) {
          if (del.type === 1) {
            for (const old of bucket.values()) {
              this.#entityByStableId.delete(old.stableId);
            }
            bucket.clear();
          } else if (del.id != undefined) {
            const old = bucket.get(del.id);
            if (old) {
              this.#entityByStableId.delete(old.stableId);
              bucket.delete(del.id);
            }
          }
        }
      }
    }

    const entities = msg.entities;
    if (!Array.isArray(entities)) {
      return;
    }

    for (const raw of entities as ReadonlyArray<RawEntity>) {
      const entityId = raw.id ?? "";
      const stableId = this.#getOrCreateStableId(topic, entityId);
      const timestamp = normalizeTime(raw.timestamp, fallbackTime);
      const metadata: { key: string; value: string }[] = [];
      const rawMeta = raw.metadata;
      if (Array.isArray(rawMeta)) {
        for (const item of rawMeta as ReadonlyArray<{ key?: string; value?: string }>) {
          if (item.key != undefined) {
            metadata.push({ key: item.key, value: item.value ?? "" });
          }
        }
      }

      const frameId = raw.frame_id != undefined ? normalizeFrameId(raw.frame_id) : "";
      if (frameId.length > 0) {
        this.#knownEntityFrames.add(frameId);
      }

      const stored: StoredEntity = {
        stableId,
        topic,
        topicIndex,
        entityId,
        frameId,
        timestamp,
        frameLocked: raw.frame_locked === true,
        cubes: Array.isArray(raw.cubes) ? raw.cubes : [],
        arrows: Array.isArray(raw.arrows) ? raw.arrows : [],
        lines: Array.isArray(raw.lines) ? raw.lines : [],
        metadata,
      };
      bucket.set(entityId, stored);
      this.#entityByStableId.set(stableId, stored);
    }
  }

  public chooseDefaultFixedFrame(): string | undefined {
    const frames = this.getAvailableFrames();
    if (frames.length === 0) {
      return undefined;
    }
    for (const preferred of ["base_link", "odom", "map", "world", "ego"]) {
      if (frames.includes(preferred)) {
        return preferred;
      }
    }
    return frames[0];
  }

  /**
   * Packs all live entities transformed into `fixedFrame` into reusable slot buffers.
   */
  public packFrame(fixedFrame: string | undefined, currentTime: Time): FramePacket[] {
    const lineBuf = this.#pool.acquire("lines");
    const boxBuf = this.#pool.acquire("boxes");
    const arrBuf = this.#pool.acquire("arrows");

    if (!lineBuf || !boxBuf || !arrBuf) {
      if (lineBuf) {
        this.#pool.recycle("lines", lineBuf);
      }
      if (boxBuf) {
        this.#pool.recycle("boxes", boxBuf);
      }
      if (arrBuf) {
        this.#pool.recycle("arrows", arrBuf);
      }
      return [];
    }

    const lineView = new Float32Array(lineBuf);
    const boxView = new Float32Array(boxBuf);
    const arrView = new Float32Array(arrBuf);

    const lineStride = SLOT_LAYOUTS.lines.floatsPerRecord;
    const boxStride = SLOT_LAYOUTS.boxes.floatsPerRecord;
    const arrStride = SLOT_LAYOUTS.arrows.floatsPerRecord;

    const lineCap = SLOT_LAYOUTS.lines.capacity;
    const boxCap = SLOT_LAYOUTS.boxes.capacity;
    const arrCap = SLOT_LAYOUTS.arrows.capacity;

    let lineVerts = 0;
    let boxCount = 0;
    let arrCount = 0;

    const resolvedFixed =
      fixedFrame != undefined && fixedFrame.length > 0
        ? normalizeFrameId(fixedFrame)
        : this.chooseDefaultFixedFrame();

    for (const entity of this.#entityByStableId.values()) {
      const paletteColor = DEFAULT_TOPIC_PALETTE[
        (entity.topicIndex - 1) % DEFAULT_TOPIC_PALETTE.length
      ] ?? [0.24, 0.76, 0.98];

      const srcTime = entity.frameLocked ? currentTime : entity.timestamp;
      const canTransform =
        resolvedFixed != undefined &&
        entity.frameId.length > 0 &&
        this.#transformTree.hasFrame(resolvedFixed) &&
        this.#transformTree.hasFrame(entity.frameId);

      // Cubes -> instanced boxes: center(3), scale(3), quat(4), color(3), stableId(1), packed(1)
      for (const cube of entity.cubes) {
        if (boxCount >= boxCap) {
          break;
        }
        applyRawPose(this.#tmpInputPose, cube.pose);
        const pose = this.#resolvePose(
          this.#tmpInputPose,
          entity.frameId,
          resolvedFixed,
          srcTime,
          currentTime,
          { canTransform },
        );
        if (!pose) {
          continue;
        }
        const [qx, qy, qz, qw] = normalizeQuat(pose.orientation);
        const off = boxCount * boxStride;
        const alpha = cube.color?.a ?? 1;
        boxView[off] = pose.position.x;
        boxView[off + 1] = pose.position.y;
        boxView[off + 2] = pose.position.z;
        boxView[off + 3] = cube.size?.x ?? 1;
        boxView[off + 4] = cube.size?.y ?? 1;
        boxView[off + 5] = cube.size?.z ?? 1;
        boxView[off + 6] = qx;
        boxView[off + 7] = qy;
        boxView[off + 8] = qz;
        boxView[off + 9] = qw;
        boxView[off + 10] = cube.color?.r ?? paletteColor[0];
        boxView[off + 11] = cube.color?.g ?? paletteColor[1];
        boxView[off + 12] = cube.color?.b ?? paletteColor[2];
        boxView[off + 13] = entity.stableId;
        boxView[off + 14] = packTopicAndAlpha(entity.topicIndex, alpha);
        boxCount += 1;
      }

      // Arrows -> instanced cones: center(3), len(1), radius(1), quat(4), color(3), stableId(1), packed(1)
      for (const arrow of entity.arrows) {
        if (arrCount >= arrCap) {
          break;
        }
        applyRawPose(this.#tmpInputPose, arrow.pose);
        const pose = this.#resolvePose(
          this.#tmpInputPose,
          entity.frameId,
          resolvedFixed,
          srcTime,
          currentTime,
          { canTransform },
        );
        if (!pose) {
          continue;
        }
        const [qx, qy, qz, qw] = normalizeQuat(pose.orientation);
        const off = arrCount * arrStride;
        const len = Math.max(0.2, (arrow.shaft_length ?? 1.0) + (arrow.head_length ?? 0.35));
        const radius = Math.max(0.05, (arrow.head_diameter ?? 0.56) * 0.5);
        const alpha = arrow.color?.a ?? 1;
        arrView[off] = pose.position.x;
        arrView[off + 1] = pose.position.y;
        arrView[off + 2] = pose.position.z;
        arrView[off + 3] = len;
        arrView[off + 4] = radius;
        arrView[off + 5] = qx;
        arrView[off + 6] = qy;
        arrView[off + 7] = qz;
        arrView[off + 8] = qw;
        arrView[off + 9] = arrow.color?.r ?? paletteColor[0];
        arrView[off + 10] = arrow.color?.g ?? paletteColor[1];
        arrView[off + 11] = arrow.color?.b ?? paletteColor[2];
        arrView[off + 12] = entity.stableId;
        arrView[off + 13] = packTopicAndAlpha(entity.topicIndex, alpha);
        arrCount += 1;
      }

      // Lines -> ribbon triangles in lines slot: x, y, z, s, side, r, g, b, packed, stableId, alpha
      for (const line of entity.lines) {
        const pts = line.points;
        if (!pts || pts.length < 2) {
          continue;
        }
        applyRawPose(this.#tmpInputPose, line.pose);
        const pose = this.#resolvePose(
          this.#tmpInputPose,
          entity.frameId,
          resolvedFixed,
          srcTime,
          currentTime,
          { canTransform },
        );
        if (!pose) {
          continue;
        }
        const halfWidth = Math.max(0.03, (line.thickness ?? 0.12) * 0.5);
        const lr = line.color?.r ?? paletteColor[0];
        const lg = line.color?.g ?? paletteColor[1];
        const lb = line.color?.b ?? paletteColor[2];
        const alpha = line.color?.a ?? 1;
        const packed = packTopicAndStyle(entity.topicIndex, 0);
        const isList = line.type === 2;
        const isLoop = line.type === 1;
        const step = isList ? 2 : 1;
        const end = isLoop ? pts.length : pts.length - 1;
        let runningS = 0;

        for (let i = 0; i < end && lineVerts + 6 <= lineCap; i += step) {
          const p0Raw = pts[i];
          const p1Raw = pts[(i + 1) % pts.length];
          if (!p0Raw || !p1Raw) {
            continue;
          }
          const [x0, y0, z0] = composePoint(p0Raw.x ?? 0, p0Raw.y ?? 0, p0Raw.z ?? 0, pose);
          const [x1, y1, z1] = composePoint(p1Raw.x ?? 0, p1Raw.y ?? 0, p1Raw.z ?? 0, pose);
          const dx = x1 - x0;
          const dy = y1 - y0;
          const segLen = Math.hypot(dx, dy);
          const nx = segLen > 1e-5 ? (-dy / segLen) * halfWidth : 0;
          const ny = segLen > 1e-5 ? (dx / segLen) * halfWidth : halfWidth;
          const s0 = runningS;
          const s1 = runningS + segLen;
          runningS = s1;

          const quad: readonly [number, number, number, number, number][] = [
            [x0 - nx, y0 - ny, z0, s0, -1],
            [x0 + nx, y0 + ny, z0, s0, 1],
            [x1 + nx, y1 + ny, z1, s1, 1],
            [x0 - nx, y0 - ny, z0, s0, -1],
            [x1 + nx, y1 + ny, z1, s1, 1],
            [x1 - nx, y1 - ny, z1, s1, -1],
          ];
          for (const [vx, vy, vz, vs, vside] of quad) {
            const off = lineVerts * lineStride;
            lineView[off] = vx;
            lineView[off + 1] = vy;
            lineView[off + 2] = vz;
            lineView[off + 3] = vs;
            lineView[off + 4] = vside;
            lineView[off + 5] = lr;
            lineView[off + 6] = lg;
            lineView[off + 7] = lb;
            lineView[off + 8] = packed;
            lineView[off + 9] = entity.stableId;
            lineView[off + 10] = alpha;
            lineVerts += 1;
          }
        }
      }
    }

    return [
      { slotKey: "lines", count: lineVerts, buffer: lineBuf },
      { slotKey: "boxes", count: boxCount, buffer: boxBuf },
      { slotKey: "arrows", count: arrCount, buffer: arrBuf },
    ];
  }

  #resolvePose(
    input: Pose,
    srcFrameId: string,
    fixedFrameId: string | undefined,
    srcTime: Time,
    dstTime: Time,
    { canTransform }: { canTransform: boolean },
  ): Pose | undefined {
    if (!canTransform || fixedFrameId == undefined || srcFrameId === fixedFrameId) {
      return input;
    }
    const srcTimeNs = toNanoSec(srcTime);
    const dstTimeNs = toNanoSec(dstTime);
    const transformed = this.#transformTree.apply(
      this.#tmpOutputPose,
      input,
      fixedFrameId,
      undefined,
      srcFrameId,
      dstTimeNs,
      srcTimeNs,
    );
    if (!transformed) {
      // Fallback: when timestamps differ wildly on static/sparse frames, try latest srcTime
      if (srcTimeNs !== dstTimeNs) {
        return this.#transformTree.apply(
          this.#tmpOutputPose,
          input,
          fixedFrameId,
          undefined,
          srcFrameId,
          srcTimeNs,
          srcTimeNs,
        );
      }
      return undefined;
    }
    return transformed;
  }

  #getOrCreateTopicIndex(topic: string): number {
    const existing = this.#topicIndices.get(topic);
    if (existing != undefined) {
      return existing;
    }
    const idx = Math.min(255, this.#nextTopicIndex);
    this.#nextTopicIndex += 1;
    this.#topicIndices.set(topic, idx);
    return idx;
  }

  #getOrCreateStableId(topic: string, entityId: string): number {
    const key = `${topic}\0${entityId}`;
    const existing = this.#stableIdByKey.get(key);
    if (existing != undefined) {
      return existing;
    }
    const id = this.#nextStableId;
    this.#nextStableId += 1;
    this.#stableIdByKey.set(key, id);
    return id;
  }
}

export { composeQuat };
