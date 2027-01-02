// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import {
  CubePrimitive,
  FrameTransforms,
  LinePrimitive,
  LineType,
  SceneEntity,
  SceneEntityDeletionType,
  SceneUpdate,
  TextPrimitive,
} from "@foxglove/schemas";
import { mat3, quat, vec3 } from "gl-matrix";

import { ObjectPool } from "@lichtblick/den/collection";
import { toNanoSec } from "@lichtblick/rostime";
import {
  FRAME_TRANSFORM_DATATYPES,
  FRAME_TRANSFORMS_DATATYPES,
} from "@lichtblick/suite-base/panels/ThreeDeeRender/foxglove";
import {
  normalizeColorRGBA,
  normalizeFrameTransform,
  normalizePose,
  normalizeTime,
  normalizeTransformStamped,
  normalizeVector3,
} from "@lichtblick/suite-base/panels/ThreeDeeRender/normalizeMessages";
import {
  TF_DATATYPES,
  TRANSFORM_STAMPED_DATATYPES,
  TFMessage,
} from "@lichtblick/suite-base/panels/ThreeDeeRender/ros";
import {
  Pose,
  Transform,
  TransformTree,
  makePose,
} from "@lichtblick/suite-base/panels/ThreeDeeRender/transforms";

import {
  EntityPickRecord,
  TopicGeometryBatch,
  WorkerSceneUpdateItem,
  WorkerTransformUpdate,
} from "./types";
import { UNIT_CUBE_CORNERS, UNIT_CUBE_EDGES } from "./unitCubeMesh";

const DEFAULT_FRAME_PREFERENCE = ["base_link", "odom", "map", "earth"];
const textEncoder = new TextEncoder();

type NormalizedCube = {
  pose: Pose;
  size: { x: number; y: number; z: number };
  color: [number, number, number, number];
};

type NormalizedLine = {
  type: LineType;
  pose: Pose;
  thickness: number;
  points: { x: number; y: number; z: number }[];
  color: [number, number, number, number];
  colors: [number, number, number, number][];
};

type NormalizedText = {
  pose: Pose;
  text: string;
  fontSize: number;
  color: [number, number, number, number];
};

type NormalizedEntity = {
  id: string;
  frameId: string;
  timestampNs: bigint;
  receiveTimeNs: bigint;
  lifetimeNs: bigint;
  metadata: { key: string; value: string }[];
  cubes: NormalizedCube[];
  lines: NormalizedLine[];
  texts: NormalizedText[];
};

function clampByte(value: number): number {
  if (!Number.isFinite(value)) {
    return 255;
  }
  const scaled = value <= 1 ? value * 255 : value;
  return Math.max(0, Math.min(255, Math.round(scaled)));
}

function colorToRgbaBytes(
  c: Partial<{ r: number; g: number; b: number; a: number }> | undefined,
): [number, number, number, number] {
  const norm = normalizeColorRGBA(c);
  return [clampByte(norm.r), clampByte(norm.g), clampByte(norm.b), clampByte(norm.a)];
}

function normalizeCube(raw: Partial<CubePrimitive>): NormalizedCube {
  return {
    pose: normalizePose(raw.pose),
    size: normalizeVector3(raw.size ?? { x: 1, y: 1, z: 1 }),
    color: colorToRgbaBytes(raw.color),
  };
}

function normalizeLine(raw: Partial<LinePrimitive>): NormalizedLine {
  const points = (raw.points ?? []).map((pt) => normalizeVector3(pt));
  const color = colorToRgbaBytes(raw.color);
  const colors = (raw.colors ?? []).map((c) => colorToRgbaBytes(c));
  return {
    type: raw.type ?? LineType.LINE_STRIP,
    pose: normalizePose(raw.pose),
    thickness: typeof raw.thickness === "number" && raw.thickness > 0 ? raw.thickness : 0.1,
    points,
    color,
    colors,
  };
}

function normalizeText(raw: Partial<TextPrimitive>): NormalizedText {
  return {
    pose: normalizePose(raw.pose),
    text: typeof raw.text === "string" ? raw.text : "",
    fontSize: typeof raw.font_size === "number" && raw.font_size > 0 ? raw.font_size : 14,
    color: colorToRgbaBytes(raw.color),
  };
}

export function normalizeFrameId(frameId: string): string {
  return frameId.startsWith("/") ? frameId.slice(1) : frameId;
}

function normalizeEntity(
  raw: Partial<SceneEntity>,
  receiveTimeNs: bigint,
  fallbackIndex: number,
): NormalizedEntity {
  const id = typeof raw.id === "string" && raw.id.length > 0 ? raw.id : `entity-${fallbackIndex}`;
  const frameId = typeof raw.frame_id === "string" ? normalizeFrameId(raw.frame_id) : "";
  const timestamp = normalizeTime(raw.timestamp);
  const timestampNs = toNanoSec(timestamp);
  const lifetime = normalizeTime(raw.lifetime);
  const lifetimeNs = toNanoSec(lifetime);
  const metadata = (raw.metadata ?? []).map((entry) => ({
    key: String(entry.key),
    value: String(entry.value),
  }));

  const cubes: NormalizedCube[] = [];
  for (const cube of raw.cubes ?? []) {
    cubes.push(normalizeCube(cube));
  }

  const lines: NormalizedLine[] = [];
  for (const line of raw.lines ?? []) {
    if (line.points.length >= 2) {
      lines.push(normalizeLine(line));
    }
  }

  const texts: NormalizedText[] = [];
  for (const text of raw.texts ?? []) {
    if (text.text.length > 0) {
      texts.push(normalizeText(text));
    }
  }

  return {
    id,
    frameId,
    timestampNs,
    receiveTimeNs,
    lifetimeNs,
    metadata,
    cubes,
    lines,
    texts,
  };
}

const tempPose: Pose = makePose();
const tempFramePos = vec3.create();
const tempFrameQuat = quat.create();
const tempPrimPos = vec3.create();
const tempPrimQuat = quat.create();
const tempWorldPos = vec3.create();
const tempWorldQuat = quat.create();
const tempRotMat = mat3.create();
const tempCorner = vec3.create();
const tempCorners: vec3[] = Array.from({ length: 8 }, () => vec3.create());

function composePose(framePose: Pose, localPose: Pose, outPos: vec3, outQuat: quat): void {
  vec3.set(tempFramePos, framePose.position.x, framePose.position.y, framePose.position.z);
  quat.set(
    tempFrameQuat,
    framePose.orientation.x,
    framePose.orientation.y,
    framePose.orientation.z,
    framePose.orientation.w,
  );
  if (quat.squaredLength(tempFrameQuat) === 0) {
    quat.identity(tempFrameQuat);
  } else {
    quat.normalize(tempFrameQuat, tempFrameQuat);
  }

  vec3.set(tempPrimPos, localPose.position.x, localPose.position.y, localPose.position.z);
  quat.set(
    tempPrimQuat,
    localPose.orientation.x,
    localPose.orientation.y,
    localPose.orientation.z,
    localPose.orientation.w,
  );
  if (quat.squaredLength(tempPrimQuat) === 0) {
    quat.identity(tempPrimQuat);
  } else {
    quat.normalize(tempPrimQuat, tempPrimQuat);
  }

  vec3.transformQuat(outPos, tempPrimPos, tempFrameQuat);
  vec3.add(outPos, outPos, tempFramePos);
  quat.multiply(outQuat, tempFrameQuat, tempPrimQuat);
  quat.normalize(outQuat, outQuat);
}

/**
 * Stateful geometry and transform engine that runs inside the Web Worker (or directly in unit tests).
 * Converts incoming TF and SceneUpdate messages into deck.gl binary attribute batches.
 */
export class DeckGeometryEngine {
  #transformPool = new ObjectPool<Transform>(Transform.Empty);
  #transformTree = new TransformTree(this.#transformPool);
  #topicEntities = new Map<string, Map<string, NormalizedEntity>>();
  #topicLastTimes = new Map<string, { receiveTimeNs: bigint; messageTimeNs: bigint }>();
  #knownEntityFrames = new Set<string>();
  #batchVersion = 0;

  public reset(options: { clearTransforms: boolean }): void {
    this.#topicEntities.clear();
    this.#topicLastTimes.clear();
    this.#knownEntityFrames.clear();
    if (options.clearTransforms) {
      this.#transformTree.clear();
    }
  }

  public clearTopic(topic: string): void {
    this.#topicEntities.delete(topic);
    this.#topicLastTimes.delete(topic);
  }

  public getTopics(): string[] {
    return Array.from(this.#topicEntities.keys());
  }

  public getAvailableFrames(): string[] {
    const frames = new Set<string>(this.#knownEntityFrames);
    for (const frame of this.#transformTree.frames().keys()) {
      if (frame.length > 0) {
        frames.add(frame);
      }
    }
    return Array.from(frames).sort();
  }

  public getFrameOptions(): { label: string; value: string }[] {
    const treeList = this.#transformTree.frameList();
    const seen = new Set(treeList.map((item) => item.value));
    const extras = Array.from(this.#knownEntityFrames)
      .filter((f) => f.length > 0 && !seen.has(f))
      .sort()
      .map((f) => ({ label: `${f} (no transform)`, value: f }));
    return [...treeList, ...extras];
  }

  public resolveRenderFrameId(requested: string | undefined): string {
    if (requested != undefined && requested.length > 0) {
      return normalizeFrameId(requested);
    }
    const available = this.getAvailableFrames();
    for (const preferred of DEFAULT_FRAME_PREFERENCE) {
      if (available.includes(preferred)) {
        return preferred;
      }
    }
    return available[0] ?? "";
  }

  public applyTransformUpdate(update: WorkerTransformUpdate): boolean {
    const { schemaName, message } = update;
    if (message == undefined || typeof message !== "object") {
      return false;
    }

    let changed = false;
    const addTf = (
      rawChildFrameId: string,
      rawParentFrameId: string,
      stampNs: bigint,
      tx: number,
      ty: number,
      tz: number,
      qx: number,
      qy: number,
      qz: number,
      qw: number,
    ) => {
      const childFrameId = normalizeFrameId(rawChildFrameId);
      const parentFrameId = normalizeFrameId(rawParentFrameId);
      if (!childFrameId || !parentFrameId) {
        return;
      }
      const tf = this.#transformPool.acquire();
      tf.setPositionRotation([tx, ty, tz], [qx, qy, qz, qw]);
      this.#transformTree.addTransform(childFrameId, parentFrameId, stampNs, tf);
      changed = true;
    };

    if (FRAME_TRANSFORM_DATATYPES.has(schemaName)) {
      const tf = normalizeFrameTransform(message);
      addTf(
        tf.child_frame_id,
        tf.parent_frame_id,
        toNanoSec(tf.timestamp),
        tf.translation.x,
        tf.translation.y,
        tf.translation.z,
        tf.rotation.x,
        tf.rotation.y,
        tf.rotation.z,
        tf.rotation.w,
      );
    } else if (FRAME_TRANSFORMS_DATATYPES.has(schemaName)) {
      const msg = message as Partial<FrameTransforms>;
      for (const rawTf of msg.transforms ?? []) {
        const tf = normalizeFrameTransform(rawTf);
        addTf(
          tf.child_frame_id,
          tf.parent_frame_id,
          toNanoSec(tf.timestamp),
          tf.translation.x,
          tf.translation.y,
          tf.translation.z,
          tf.rotation.x,
          tf.rotation.y,
          tf.rotation.z,
          tf.rotation.w,
        );
      }
    } else if (TF_DATATYPES.has(schemaName)) {
      const msg = message as Partial<TFMessage>;
      for (const rawTf of msg.transforms ?? []) {
        const tf = normalizeTransformStamped(rawTf);
        addTf(
          tf.child_frame_id,
          tf.header.frame_id,
          toNanoSec(tf.header.stamp),
          tf.transform.translation.x,
          tf.transform.translation.y,
          tf.transform.translation.z,
          tf.transform.rotation.x,
          tf.transform.rotation.y,
          tf.transform.rotation.z,
          tf.transform.rotation.w,
        );
      }
    } else if (TRANSFORM_STAMPED_DATATYPES.has(schemaName)) {
      const tf = normalizeTransformStamped(message);
      addTf(
        tf.child_frame_id,
        tf.header.frame_id,
        toNanoSec(tf.header.stamp),
        tf.transform.translation.x,
        tf.transform.translation.y,
        tf.transform.translation.z,
        tf.transform.rotation.x,
        tf.transform.rotation.y,
        tf.transform.rotation.z,
        tf.transform.rotation.w,
      );
    }

    return changed;
  }

  public applySceneUpdate(item: WorkerSceneUpdateItem): void {
    const receiveTimeNs = BigInt(item.receiveTimeNs);
    const sceneUpdate = (item.message ?? {}) as Partial<SceneUpdate>;
    let entityMap = this.#topicEntities.get(item.topic);
    if (!entityMap) {
      entityMap = new Map<string, NormalizedEntity>();
      this.#topicEntities.set(item.topic, entityMap);
    }

    let latestMessageTimeNs = receiveTimeNs;

    if (item.sceneUpdateMode === "snapshot") {
      // Full snapshot replaces previous entities; empty snapshot clears all old primitives.
      entityMap.clear();
      const rawEntities = sceneUpdate.entities ?? [];
      for (let i = 0; i < rawEntities.length; i++) {
        const raw = rawEntities[i];
        if (!raw) {
          continue;
        }
        const entity = normalizeEntity(raw, receiveTimeNs, i);
        if (entity.frameId.length > 0) {
          this.#knownEntityFrames.add(entity.frameId);
        }
        if (entity.timestampNs > 0n) {
          latestMessageTimeNs = entity.timestampNs;
        }
        entityMap.set(entity.id, entity);
      }
      this.#topicLastTimes.set(item.topic, {
        receiveTimeNs,
        messageTimeNs: latestMessageTimeNs,
      });
      return;
    }

    // Incremental / stateful mode: process deletions in strict order, then upserts.
    for (const deletion of sceneUpdate.deletions ?? []) {
      const delType = deletion.type;
      if (delType === SceneEntityDeletionType.ALL) {
        entityMap.clear();
      } else if (deletion.id.length > 0) {
        entityMap.delete(deletion.id);
      }
    }

    const rawEntities = sceneUpdate.entities ?? [];
    for (let i = 0; i < rawEntities.length; i++) {
      const raw = rawEntities[i];
      if (!raw) {
        continue;
      }
      const entity = normalizeEntity(raw, receiveTimeNs, i);
      if (entity.frameId.length > 0) {
        this.#knownEntityFrames.add(entity.frameId);
      }
      if (entity.timestampNs > 0n) {
        latestMessageTimeNs = entity.timestampNs;
      }
      entityMap.set(entity.id, entity);
    }

    this.#topicLastTimes.set(item.topic, {
      receiveTimeNs,
      messageTimeNs: latestMessageTimeNs,
    });
  }

  public buildTopicBatch(params: {
    topic: string;
    renderFrameId: string;
    currentTimeNs: bigint;
    generation: number;
    coalescedCount: number;
  }): TopicGeometryBatch {
    const startMs = performance.now();
    const { topic, renderFrameId, currentTimeNs, generation, coalescedCount } = params;
    const entityMap = this.#topicEntities.get(topic);
    const lastTimes = this.#topicLastTimes.get(topic);
    const receiveTimeNs = lastTimes?.receiveTimeNs ?? currentTimeNs;
    const messageTimeNs = lastTimes?.messageTimeNs ?? currentTimeNs;

    const renderFrame =
      renderFrameId.length > 0 ? this.#transformTree.frame(renderFrameId) : undefined;
    const fixedFrameId = renderFrame ? renderFrame.root().id : renderFrameId;

    const missingTransformFramesSet = new Set<string>();
    const activeEntities: { entity: NormalizedEntity; pose: Pose }[] = [];

    if (entityMap) {
      for (const entity of entityMap.values()) {
        // Expire entities with explicit non-zero lifetime
        if (entity.lifetimeNs > 0n) {
          const refTime = entity.timestampNs > 0n ? entity.timestampNs : entity.receiveTimeNs;
          if (currentTimeNs > refTime + entity.lifetimeNs) {
            continue;
          }
        }

        const framePose = makePose();
        if (
          renderFrameId.length > 0 &&
          entity.frameId.length > 0 &&
          entity.frameId !== renderFrameId
        ) {
          const srcTime = entity.timestampNs > 0n ? entity.timestampNs : currentTimeNs;
          const ok = this.#transformTree.apply(
            framePose,
            tempPose,
            renderFrameId,
            fixedFrameId,
            entity.frameId,
            currentTimeNs,
            srcTime,
          );
          if (!ok) {
            missingTransformFramesSet.add(entity.frameId);
            continue;
          }
        }
        activeEntities.push({ entity, pose: framePose });
      }
    }

    // Pass 1: count primitives for exact single-allocation typed arrays
    let cubeCount = 0;
    let pathCount = 0;
    let pathVertexCount = 0;
    let textCount = 0;
    const encodedTexts: Uint8Array[] = [];
    let totalTextBytes = 0;

    for (const { entity } of activeEntities) {
      cubeCount += entity.cubes.length;
      for (const line of entity.lines) {
        if (line.type === LineType.LINE_LIST) {
          const segs = Math.floor(line.points.length / 2);
          pathCount += segs;
          pathVertexCount += segs * 2;
        } else if (line.type === LineType.LINE_LOOP) {
          if (line.points.length >= 2) {
            pathCount += 1;
            pathVertexCount += line.points.length + 1;
          }
        } else {
          if (line.points.length >= 2) {
            pathCount += 1;
            pathVertexCount += line.points.length;
          }
        }
      }
      for (const text of entity.texts) {
        const bytes = textEncoder.encode(text.text);
        encodedTexts.push(bytes);
        totalTextBytes += bytes.length;
        textCount += 1;
      }
    }

    // Allocate owned TypedArrays
    const cubePositions = new Float32Array(cubeCount * 3);
    const cubeModelMatrices = new Float32Array(cubeCount * 12);
    const cubeColors = new Uint8Array(cubeCount * 4);
    const cubeEntityIndices = new Uint32Array(cubeCount);

    const wireframeCount = cubeCount * 12;
    const wireframeSources = new Float32Array(wireframeCount * 3);
    const wireframeTargets = new Float32Array(wireframeCount * 3);
    const wireframeColors = new Uint8Array(wireframeCount * 4);
    const wireframeEntityIndices = new Uint32Array(wireframeCount);

    const pathStartIndices = new Uint32Array(pathCount + 1);
    const pathPositions = new Float32Array(pathVertexCount * 3);
    const pathColors = new Uint8Array(pathVertexCount * 4);
    const pathWidths = new Float32Array(pathVertexCount);
    const pathEntityIndices = new Uint32Array(pathCount);

    const textStartIndices = new Uint32Array(textCount);
    const textBytes = new Uint8Array(totalTextBytes);
    const textPositions = new Float32Array(textCount * 3);
    const textColors = new Uint8Array(textCount * 4);
    const textSizes = new Float32Array(textCount);
    const textEntityIndices = new Uint32Array(textCount);

    const entities: EntityPickRecord[] = [];

    // Pass 2: fill binary attributes
    let cubeIdx = 0;
    let wireIdx = 0;
    let pathIdx = 0;
    let vertexIdx = 0;
    let textIdx = 0;
    let textByteOffset = 0;

    for (let entityIdx = 0; entityIdx < activeEntities.length; entityIdx++) {
      const { entity, pose: framePose } = activeEntities[entityIdx]!;
      entities.push({
        id: entity.id,
        frameId: entity.frameId,
        timestampNs: entity.timestampNs.toString(),
        receiveTimeNs: entity.receiveTimeNs.toString(),
        metadata: entity.metadata,
      });

      // Cubes + 12-edge wireframes
      for (const cube of entity.cubes) {
        composePose(framePose, cube.pose, tempWorldPos, tempWorldQuat);
        mat3.fromQuat(tempRotMat, tempWorldQuat);

        const sx = cube.size.x;
        const sy = cube.size.y;
        const sz = cube.size.z;

        const posBase = cubeIdx * 3;
        cubePositions[posBase] = tempWorldPos[0];
        cubePositions[posBase + 1] = tempWorldPos[1];
        cubePositions[posBase + 2] = tempWorldPos[2];

        // Column-major mat3 * diag(sx, sy, sz), followed by [0, 0, 0] translation
        const matBase = cubeIdx * 12;
        cubeModelMatrices[matBase] = tempRotMat[0] * sx;
        cubeModelMatrices[matBase + 1] = tempRotMat[1] * sx;
        cubeModelMatrices[matBase + 2] = tempRotMat[2] * sx;
        cubeModelMatrices[matBase + 3] = tempRotMat[3] * sy;
        cubeModelMatrices[matBase + 4] = tempRotMat[4] * sy;
        cubeModelMatrices[matBase + 5] = tempRotMat[5] * sy;
        cubeModelMatrices[matBase + 6] = tempRotMat[6] * sz;
        cubeModelMatrices[matBase + 7] = tempRotMat[7] * sz;
        cubeModelMatrices[matBase + 8] = tempRotMat[8] * sz;
        cubeModelMatrices[matBase + 9] = 0;
        cubeModelMatrices[matBase + 10] = 0;
        cubeModelMatrices[matBase + 11] = 0;

        const colBase = cubeIdx * 4;
        cubeColors[colBase] = cube.color[0];
        cubeColors[colBase + 1] = cube.color[1];
        cubeColors[colBase + 2] = cube.color[2];
        cubeColors[colBase + 3] = cube.color[3];
        cubeEntityIndices[cubeIdx] = entityIdx;

        // Compute 8 world-space corners for wireframe edges
        for (let c = 0; c < 8; c++) {
          const localCorner = UNIT_CUBE_CORNERS[c]!;
          vec3.set(tempCorner, localCorner[0] * sx, localCorner[1] * sy, localCorner[2] * sz);
          vec3.transformQuat(tempCorners[c]!, tempCorner, tempWorldQuat);
          vec3.add(tempCorners[c]!, tempCorners[c]!, tempWorldPos);
        }

        const wireAlpha = Math.max(cube.color[3], 200);
        for (let e = 0; e < 12; e++) {
          const [a, b] = UNIT_CUBE_EDGES[e]!;
          const pa = tempCorners[a]!;
          const pb = tempCorners[b]!;
          const wPosBase = wireIdx * 3;
          wireframeSources[wPosBase] = pa[0];
          wireframeSources[wPosBase + 1] = pa[1];
          wireframeSources[wPosBase + 2] = pa[2];
          wireframeTargets[wPosBase] = pb[0];
          wireframeTargets[wPosBase + 1] = pb[1];
          wireframeTargets[wPosBase + 2] = pb[2];

          const wColBase = wireIdx * 4;
          wireframeColors[wColBase] = cube.color[0];
          wireframeColors[wColBase + 1] = cube.color[1];
          wireframeColors[wColBase + 2] = cube.color[2];
          wireframeColors[wColBase + 3] = wireAlpha;
          wireframeEntityIndices[wireIdx] = entityIdx;
          wireIdx++;
        }

        cubeIdx++;
      }

      // Lines / Trajectories
      for (const line of entity.lines) {
        composePose(framePose, line.pose, tempWorldPos, tempWorldQuat);

        const writeLineVertex = (
          pt: { x: number; y: number; z: number },
          ptIdx: number,
          outVertexIdx: number,
        ): number => {
          vec3.set(tempCorner, pt.x, pt.y, pt.z);
          vec3.transformQuat(tempCorner, tempCorner, tempWorldQuat);
          vec3.add(tempCorner, tempCorner, tempWorldPos);

          const vPosBase = outVertexIdx * 3;
          pathPositions[vPosBase] = tempCorner[0];
          pathPositions[vPosBase + 1] = tempCorner[1];
          pathPositions[vPosBase + 2] = tempCorner[2];

          const rgba = line.colors[ptIdx] ?? line.color;
          const vColBase = outVertexIdx * 4;
          pathColors[vColBase] = rgba[0];
          pathColors[vColBase + 1] = rgba[1];
          pathColors[vColBase + 2] = rgba[2];
          pathColors[vColBase + 3] = rgba[3];

          pathWidths[outVertexIdx] = line.thickness;
          return outVertexIdx + 1;
        };

        if (line.type === LineType.LINE_LIST) {
          const segs = Math.floor(line.points.length / 2);
          for (let s = 0; s < segs; s++) {
            pathStartIndices[pathIdx] = vertexIdx;
            pathEntityIndices[pathIdx] = entityIdx;
            vertexIdx = writeLineVertex(line.points[s * 2]!, s * 2, vertexIdx);
            vertexIdx = writeLineVertex(line.points[s * 2 + 1]!, s * 2 + 1, vertexIdx);
            pathIdx++;
          }
        } else if (line.type === LineType.LINE_LOOP && line.points.length >= 2) {
          pathStartIndices[pathIdx] = vertexIdx;
          pathEntityIndices[pathIdx] = entityIdx;
          for (let p = 0; p < line.points.length; p++) {
            vertexIdx = writeLineVertex(line.points[p]!, p, vertexIdx);
          }
          vertexIdx = writeLineVertex(line.points[0]!, 0, vertexIdx);
          pathIdx++;
        } else if (line.points.length >= 2) {
          pathStartIndices[pathIdx] = vertexIdx;
          pathEntityIndices[pathIdx] = entityIdx;
          for (let p = 0; p < line.points.length; p++) {
            vertexIdx = writeLineVertex(line.points[p]!, p, vertexIdx);
          }
          pathIdx++;
        }
      }

      // Texts
      for (const text of entity.texts) {
        composePose(framePose, text.pose, tempWorldPos, tempWorldQuat);
        const bytes = encodedTexts[textIdx]!;
        textStartIndices[textIdx] = textByteOffset;
        textBytes.set(bytes, textByteOffset);
        textByteOffset += bytes.length;

        const tPosBase = textIdx * 3;
        textPositions[tPosBase] = tempWorldPos[0];
        textPositions[tPosBase + 1] = tempWorldPos[1];
        textPositions[tPosBase + 2] = tempWorldPos[2];

        const tColBase = textIdx * 4;
        textColors[tColBase] = text.color[0];
        textColors[tColBase + 1] = text.color[1];
        textColors[tColBase + 2] = text.color[2];
        textColors[tColBase + 3] = text.color[3];

        textSizes[textIdx] = text.fontSize;
        textEntityIndices[textIdx] = entityIdx;
        textIdx++;
      }
    }

    pathStartIndices[pathCount] = vertexIdx;
    this.#batchVersion += 1;

    return {
      topic,
      generation,
      batchVersion: this.#batchVersion,
      receiveTimeNs: receiveTimeNs.toString(),
      messageTimeNs: messageTimeNs.toString(),
      renderFrameId,
      cubes: {
        count: cubeCount,
        positions: cubePositions,
        modelMatrices: cubeModelMatrices,
        colors: cubeColors,
        entityIndices: cubeEntityIndices,
      },
      wireframes: {
        count: wireframeCount,
        sourcePositions: wireframeSources,
        targetPositions: wireframeTargets,
        colors: wireframeColors,
        entityIndices: wireframeEntityIndices,
      },
      paths: {
        pathCount,
        vertexCount: pathVertexCount,
        startIndices: pathStartIndices,
        positions: pathPositions,
        colors: pathColors,
        widths: pathWidths,
        entityIndices: pathEntityIndices,
      },
      texts: {
        count: textCount,
        startIndices: textStartIndices,
        textBytes,
        positions: textPositions,
        colors: textColors,
        sizes: textSizes,
        entityIndices: textEntityIndices,
      },
      entities,
      missingTransformFrames: Array.from(missingTransformFramesSet).sort(),
      availableFrames: this.getAvailableFrames(),
      buildDurationMs: performance.now() - startMs,
      coalescedCount,
    };
  }
}

export function collectBatchTransferables(batches: readonly TopicGeometryBatch[]): ArrayBuffer[] {
  const seen = new Set<ArrayBuffer>();
  const buffers: ArrayBuffer[] = [];
  const add = (buf: ArrayBufferLike) => {
    if (
      buf.byteLength > 0 &&
      Object.prototype.toString.call(buf) === "[object ArrayBuffer]" &&
      !seen.has(buf as ArrayBuffer)
    ) {
      seen.add(buf as ArrayBuffer);
      buffers.push(buf as ArrayBuffer);
    }
  };

  for (const batch of batches) {
    add(batch.cubes.positions.buffer);
    add(batch.cubes.modelMatrices.buffer);
    add(batch.cubes.colors.buffer);
    add(batch.cubes.entityIndices.buffer);

    add(batch.wireframes.sourcePositions.buffer);
    add(batch.wireframes.targetPositions.buffer);
    add(batch.wireframes.colors.buffer);
    add(batch.wireframes.entityIndices.buffer);

    add(batch.paths.startIndices.buffer);
    add(batch.paths.positions.buffer);
    add(batch.paths.colors.buffer);
    add(batch.paths.widths.buffer);
    add(batch.paths.entityIndices.buffer);

    add(batch.texts.startIndices.buffer);
    add(batch.texts.textBytes.buffer);
    add(batch.texts.positions.buffer);
    add(batch.texts.colors.buffer);
    add(batch.texts.sizes.buffer);
    add(batch.texts.entityIndices.buffer);
  }

  return buffers;
}
