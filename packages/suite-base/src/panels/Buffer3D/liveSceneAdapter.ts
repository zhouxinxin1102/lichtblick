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

import {
  buildRoadArrowTriangles,
  parseFillPattern,
  parseLineStyle,
  parseRoadArrowType,
  triangulatePolygon,
} from "./adPrimitives";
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

interface RawSphere {
  pose?: RawPose;
  size?: Partial<Vec3>;
  color?: Partial<Rgba>;
}

interface RawCylinder {
  pose?: RawPose;
  size?: Partial<Vec3>;
  bottom_scale?: number;
  top_scale?: number;
  color?: Partial<Rgba>;
}

interface RawTriangleList {
  pose?: RawPose;
  points?: ReadonlyArray<Partial<Vec3>>;
  color?: Partial<Rgba>;
  colors?: ReadonlyArray<Partial<Rgba>>;
  indices?: ReadonlyArray<number>;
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
  spheres?: ReadonlyArray<RawSphere>;
  cylinders?: ReadonlyArray<RawCylinder>;
  triangles?: ReadonlyArray<RawTriangleList>;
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
  readonly spheres: ReadonlyArray<RawSphere>;
  readonly cylinders: ReadonlyArray<RawCylinder>;
  readonly triangles: ReadonlyArray<RawTriangleList>;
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

  public removeTopic(topic: string): void {
    const bucket = this.#topicEntities.get(topic);
    if (bucket) {
      for (const old of bucket.values()) {
        this.#entityByStableId.delete(old.stableId);
      }
      this.#topicEntities.delete(topic);
    }
    this.#topicIndices.delete(topic);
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
      sphereCount: entity.spheres.length,
      cylinderCount: entity.cylinders.length,
      triangleCount: entity.triangles.length,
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
        spheres: Array.isArray(raw.spheres) ? raw.spheres : [],
        cylinders: Array.isArray(raw.cylinders) ? raw.cylinders : [],
        triangles: Array.isArray(raw.triangles) ? raw.triangles : [],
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
    const triBuf = this.#pool.acquire("triangles");
    const sphBuf = this.#pool.acquire("spheres");
    const cylBuf = this.#pool.acquire("cylinders");

    if (!lineBuf || !boxBuf || !arrBuf || !triBuf || !sphBuf || !cylBuf) {
      if (lineBuf) {
        this.#pool.recycle("lines", lineBuf);
      }
      if (boxBuf) {
        this.#pool.recycle("boxes", boxBuf);
      }
      if (arrBuf) {
        this.#pool.recycle("arrows", arrBuf);
      }
      if (triBuf) {
        this.#pool.recycle("triangles", triBuf);
      }
      if (sphBuf) {
        this.#pool.recycle("spheres", sphBuf);
      }
      if (cylBuf) {
        this.#pool.recycle("cylinders", cylBuf);
      }
      return [];
    }

    const lineView = new Float32Array(lineBuf);
    const boxView = new Float32Array(boxBuf);
    const arrView = new Float32Array(arrBuf);
    const triView = new Float32Array(triBuf);
    const sphView = new Float32Array(sphBuf);
    const cylView = new Float32Array(cylBuf);

    const lineStride = SLOT_LAYOUTS.lines.floatsPerRecord;
    const boxStride = SLOT_LAYOUTS.boxes.floatsPerRecord;
    const arrStride = SLOT_LAYOUTS.arrows.floatsPerRecord;
    const triStride = SLOT_LAYOUTS.triangles.floatsPerRecord;
    const sphStride = SLOT_LAYOUTS.spheres.floatsPerRecord;
    const cylStride = SLOT_LAYOUTS.cylinders.floatsPerRecord;

    const lineCap = SLOT_LAYOUTS.lines.capacity;
    const boxCap = SLOT_LAYOUTS.boxes.capacity;
    const arrCap = SLOT_LAYOUTS.arrows.capacity;
    const triCap = SLOT_LAYOUTS.triangles.capacity;
    const sphCap = SLOT_LAYOUTS.spheres.capacity;
    const cylCap = SLOT_LAYOUTS.cylinders.capacity;

    let lineVerts = 0;
    let boxCount = 0;
    let arrCount = 0;
    let triVerts = 0;
    let sphCount = 0;
    let cylCount = 0;

    const pushTriangleVertex = (
      x: number,
      y: number,
      z: number,
      u: number,
      v: number,
      r: number,
      g: number,
      b: number,
      packed: number,
      stableId: number,
      alpha: number,
    ): void => {
      const off = triVerts * triStride;
      triView[off] = x;
      triView[off + 1] = y;
      triView[off + 2] = z;
      triView[off + 3] = u;
      triView[off + 4] = v;
      triView[off + 5] = r;
      triView[off + 6] = g;
      triView[off + 7] = b;
      triView[off + 8] = packed;
      triView[off + 9] = stableId;
      triView[off + 10] = alpha;
      triVerts += 1;
    };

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

      const lineStyle = parseLineStyle(entity.metadata);
      const fillPattern = parseFillPattern(entity.metadata);
      const roadArrowType = parseRoadArrowType(entity.metadata);

      // Cubes -> instanced boxes (or flat crosswalk quad if metadata requests crosswalk)
      for (const cube of entity.cubes) {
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
        const sx = cube.size?.x ?? 1;
        const sy = cube.size?.y ?? 1;
        const sz = cube.size?.z ?? 1;
        const cr = cube.color?.r ?? paletteColor[0];
        const cg = cube.color?.g ?? paletteColor[1];
        const cb = cube.color?.b ?? paletteColor[2];
        const alpha = cube.color?.a ?? 1;

        if (fillPattern != undefined && fillPattern !== 0 && triVerts + 6 <= triCap) {
          const hx = sx * 0.5;
          const hy = sy * 0.5;
          const packed = packTopicAndStyle(entity.topicIndex, fillPattern);
          const corners: readonly [number, number, number, number][] = [
            [-hx, -hy, 0, 0],
            [hx, -hy, sx, 0],
            [hx, hy, sx, sy],
            [-hx, -hy, 0, 0],
            [hx, hy, sx, sy],
            [-hx, hy, 0, sy],
          ];
          for (const [lx, ly, u, v] of corners) {
            const [wx, wy, wz] = composePoint(lx, ly, 0, pose);
            pushTriangleVertex(wx, wy, wz, u, v, cr, cg, cb, packed, entity.stableId, alpha);
          }
          continue;
        }

        if (boxCount >= boxCap) {
          continue;
        }
        const [qx, qy, qz, qw] = normalizeQuat(pose.orientation);
        const off = boxCount * boxStride;
        boxView[off] = pose.position.x;
        boxView[off + 1] = pose.position.y;
        boxView[off + 2] = pose.position.z;
        boxView[off + 3] = sx;
        boxView[off + 4] = sy;
        boxView[off + 5] = sz;
        boxView[off + 6] = qx;
        boxView[off + 7] = qy;
        boxView[off + 8] = qz;
        boxView[off + 9] = qw;
        boxView[off + 10] = cr;
        boxView[off + 11] = cg;
        boxView[off + 12] = cb;
        boxView[off + 13] = entity.stableId;
        boxView[off + 14] = packTopicAndAlpha(entity.topicIndex, alpha);
        boxCount += 1;
      }

      // Spheres -> instanced ellipsoids
      for (const sphere of entity.spheres) {
        if (sphCount >= sphCap) {
          break;
        }
        applyRawPose(this.#tmpInputPose, sphere.pose);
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
        const off = sphCount * sphStride;
        const alpha = sphere.color?.a ?? 1;
        sphView[off] = pose.position.x;
        sphView[off + 1] = pose.position.y;
        sphView[off + 2] = pose.position.z;
        sphView[off + 3] = sphere.size?.x ?? 1;
        sphView[off + 4] = sphere.size?.y ?? 1;
        sphView[off + 5] = sphere.size?.z ?? 1;
        sphView[off + 6] = qx;
        sphView[off + 7] = qy;
        sphView[off + 8] = qz;
        sphView[off + 9] = qw;
        sphView[off + 10] = sphere.color?.r ?? paletteColor[0];
        sphView[off + 11] = sphere.color?.g ?? paletteColor[1];
        sphView[off + 12] = sphere.color?.b ?? paletteColor[2];
        sphView[off + 13] = entity.stableId;
        sphView[off + 14] = packTopicAndAlpha(entity.topicIndex, alpha);
        sphCount += 1;
      }

      // Cylinders -> instanced tapered cylinders / traffic cones
      for (const cyl of entity.cylinders) {
        if (cylCount >= cylCap) {
          break;
        }
        applyRawPose(this.#tmpInputPose, cyl.pose);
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
        const sx = cyl.size?.x ?? 1;
        const sy = cyl.size?.y ?? sx;
        const baseRadius = Math.max(0.02, (sx + sy) * 0.25);
        const bottomRadius = Math.max(0.005, baseRadius * (cyl.bottom_scale ?? 1));
        const topRadius = Math.max(0.005, baseRadius * (cyl.top_scale ?? 1));
        const height = Math.max(0.02, cyl.size?.z ?? 1);
        const alpha = cyl.color?.a ?? 1;
        const off = cylCount * cylStride;
        cylView[off] = pose.position.x;
        cylView[off + 1] = pose.position.y;
        cylView[off + 2] = pose.position.z;
        cylView[off + 3] = bottomRadius;
        cylView[off + 4] = topRadius;
        cylView[off + 5] = height;
        cylView[off + 6] = qx;
        cylView[off + 7] = qy;
        cylView[off + 8] = qz;
        cylView[off + 9] = qw;
        cylView[off + 10] = cyl.color?.r ?? paletteColor[0];
        cylView[off + 11] = cyl.color?.g ?? paletteColor[1];
        cylView[off + 12] = cyl.color?.b ?? paletteColor[2];
        cylView[off + 13] = entity.stableId;
        cylView[off + 14] = packTopicAndAlpha(entity.topicIndex, alpha);
        cylCount += 1;
      }

      // Arrows -> either flat road-surface guidance arrows (triangles) or 3D instanced arrows
      for (const arrow of entity.arrows) {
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
        const ar = arrow.color?.r ?? paletteColor[0];
        const ag = arrow.color?.g ?? paletteColor[1];
        const ab = arrow.color?.b ?? paletteColor[2];
        const alpha = arrow.color?.a ?? 1;

        if (roadArrowType != undefined) {
          const len = Math.max(0.8, (arrow.shaft_length ?? 3.0) + (arrow.head_length ?? 1.0));
          const width = Math.max(0.4, arrow.head_diameter ?? 1.6);
          const arrowTris = buildRoadArrowTriangles(roadArrowType, len, width);
          if (triVerts + arrowTris.length <= triCap) {
            const packed = packTopicAndStyle(entity.topicIndex, 0);
            for (const v of arrowTris) {
              const [wx, wy, wz] = composePoint(v.x, v.y, v.z, pose);
              pushTriangleVertex(wx, wy, wz, v.u, v.v, ar, ag, ab, packed, entity.stableId, alpha);
            }
          }
          continue;
        }

        if (arrCount >= arrCap) {
          continue;
        }
        const [qx, qy, qz, qw] = normalizeQuat(pose.orientation);
        const off = arrCount * arrStride;
        const len = Math.max(0.2, (arrow.shaft_length ?? 1.0) + (arrow.head_length ?? 0.35));
        const radius = Math.max(0.05, (arrow.head_diameter ?? 0.56) * 0.5);
        arrView[off] = pose.position.x;
        arrView[off + 1] = pose.position.y;
        arrView[off + 2] = pose.position.z;
        arrView[off + 3] = len;
        arrView[off + 4] = radius;
        arrView[off + 5] = qx;
        arrView[off + 6] = qy;
        arrView[off + 7] = qz;
        arrView[off + 8] = qw;
        arrView[off + 9] = ar;
        arrView[off + 10] = ag;
        arrView[off + 11] = ab;
        arrView[off + 12] = entity.stableId;
        arrView[off + 13] = packTopicAndAlpha(entity.topicIndex, alpha);
        arrCount += 1;
      }

      // TriangleListPrimitive -> triangles slot (supports optional indices, per-vertex colors, and fillPattern)
      for (const triList of entity.triangles) {
        const pts = triList.points;
        if (!pts || pts.length < 3) {
          continue;
        }
        applyRawPose(this.#tmpInputPose, triList.pose);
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
        const packed = packTopicAndStyle(entity.topicIndex, fillPattern ?? 0);
        const defR = triList.color?.r ?? paletteColor[0];
        const defG = triList.color?.g ?? paletteColor[1];
        const defB = triList.color?.b ?? paletteColor[2];
        const defA = triList.color?.a ?? 1;
        const indices = triList.indices;
        const colors = triList.colors;

        if (indices && indices.length >= 3) {
          const triCount = Math.floor(indices.length / 3);
          for (let t = 0; t < triCount && triVerts + 3 <= triCap; t++) {
            const i0 = indices[t * 3]!;
            const i1 = indices[t * 3 + 1]!;
            const i2 = indices[t * 3 + 2]!;
            const p0 = pts[i0];
            const p1 = pts[i1];
            const p2 = pts[i2];
            if (!p0 || !p1 || !p2) {
              continue;
            }
            const verts: readonly [Partial<Vec3>, number][] = [
              [p0, i0],
              [p1, i1],
              [p2, i2],
            ];
            for (const [p, vi] of verts) {
              const lx = p.x ?? 0;
              const ly = p.y ?? 0;
              const lz = p.z ?? 0;
              const [wx, wy, wz] = composePoint(lx, ly, lz, pose);
              const vc = colors?.[vi];
              pushTriangleVertex(
                wx,
                wy,
                wz,
                lx,
                ly,
                vc?.r ?? defR,
                vc?.g ?? defG,
                vc?.b ?? defB,
                packed,
                entity.stableId,
                vc?.a ?? defA,
              );
            }
          }
        } else {
          const triCount = Math.floor(pts.length / 3);
          for (let t = 0; t < triCount && triVerts + 3 <= triCap; t++) {
            for (let k = 0; k < 3; k++) {
              const vi = t * 3 + k;
              const p = pts[vi];
              if (!p) {
                continue;
              }
              const lx = p.x ?? 0;
              const ly = p.y ?? 0;
              const lz = p.z ?? 0;
              const [wx, wy, wz] = composePoint(lx, ly, lz, pose);
              const vc = colors?.[vi];
              pushTriangleVertex(
                wx,
                wy,
                wz,
                lx,
                ly,
                vc?.r ?? defR,
                vc?.g ?? defG,
                vc?.b ?? defB,
                packed,
                entity.stableId,
                vc?.a ?? defA,
              );
            }
          }
        }
      }

      // Lines -> ribbon triangles in lines slot (with 9 AD lane styles) and/or filled polygons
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
        const lr = line.color?.r ?? paletteColor[0];
        const lg = line.color?.g ?? paletteColor[1];
        const lb = line.color?.b ?? paletteColor[2];
        const alpha = line.color?.a ?? 1;

        // Filled polygon (crosswalk / diversion hatch / yellow grid / drivable area)
        if (fillPattern != undefined && pts.length >= 3) {
          const worldPts = pts.map((p) => {
            const [wx, wy, wz] = composePoint(p.x ?? 0, p.y ?? 0, p.z ?? 0, pose);
            return { x: wx, y: wy, z: wz };
          });
          const polyTris = triangulatePolygon(worldPts);
          if (triVerts + polyTris.length <= triCap) {
            const packedTri = packTopicAndStyle(entity.topicIndex, fillPattern);
            for (const v of polyTris) {
              pushTriangleVertex(
                v.x,
                v.y,
                v.z,
                v.u,
                v.v,
                lr,
                lg,
                lb,
                packedTri,
                entity.stableId,
                alpha,
              );
            }
          }
          // Keep crisp solid outline for hatched diversion zones and no-parking grids;
          // crosswalks and solid drivable areas render purely as filled triangles.
          if (fillPattern === 0 || fillPattern === 1) {
            continue;
          }
        }

        const effectiveStyle = fillPattern != undefined ? 0 : lineStyle;
        const isCompositeLane =
          effectiveStyle === 2 ||
          effectiveStyle === 3 ||
          effectiveStyle === 4 ||
          effectiveStyle === 5 ||
          effectiveStyle === 8;
        const defaultThickness = isCompositeLane ? 0.36 : 0.14;
        const halfWidth = Math.max(0.03, (line.thickness ?? defaultThickness) * 0.5);
        const packed = packTopicAndStyle(entity.topicIndex, effectiveStyle);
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
      { slotKey: "triangles", count: triVerts, buffer: triBuf },
      { slotKey: "spheres", count: sphCount, buffer: sphBuf },
      { slotKey: "cylinders", count: cylCount, buffer: cylBuf },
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
