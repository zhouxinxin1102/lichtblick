// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { LineType, SceneEntityDeletionType, SceneUpdate } from "@foxglove/schemas";

import { DeckGeometryEngine, collectBatchTransferables } from "./geometryBuilder";

function makeVehicleSceneUpdate(id: string, frameId: string, x: number): SceneUpdate {
  return {
    deletions: [],
    entities: [
      {
        id,
        frame_id: frameId,
        timestamp: { sec: 10, nsec: 0 },
        lifetime: { sec: 0, nsec: 0 },
        frame_locked: true,
        metadata: [{ key: "class", value: "car" }],
        arrows: [],
        spheres: [],
        cylinders: [],
        triangles: [],
        models: [],
        cubes: [
          {
            pose: {
              position: { x, y: 2, z: 1 },
              // 90 deg yaw around Z
              orientation: { x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 },
            },
            size: { x: 4, y: 2, z: 1.5 },
            color: { r: 0.2, g: 0.6, b: 1.0, a: 0.8 },
          },
        ],
        lines: [
          {
            type: LineType.LINE_STRIP,
            pose: { position: { x: 0, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
            thickness: 0.2,
            scale_invariant: false,
            points: [
              { x, y: 2, z: 0 },
              { x: x + 3, y: 2, z: 0 },
              { x: x + 6, y: 3, z: 0 },
            ],
            color: { r: 0, g: 1, b: 0, a: 1 },
            colors: [],
            indices: [],
          },
        ],
        texts: [
          {
            pose: { position: { x, y: 2, z: 2.5 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
            billboard: true,
            font_size: 14,
            scale_invariant: true,
            color: { r: 1, g: 1, b: 1, a: 1 },
            text: `车辆-${id}`,
          },
        ],
      },
    ],
  };
}

describe("DeckGeometryEngine", () => {
  it("packs oriented cubes, trajectories, and UTF-8 texts into transferable binary attributes", () => {
    const engine = new DeckGeometryEngine();
    const update = makeVehicleSceneUpdate("veh-1", "base_link", 5);
    const frozenSnapshot = JSON.stringify(update);

    engine.applySceneUpdate({
      topic: "/perception/vehicles",
      message: update,
      receiveTimeNs: "10000000000",
      sceneUpdateMode: "snapshot",
    });

    const batch = engine.buildTopicBatch({
      topic: "/perception/vehicles",
      renderFrameId: "base_link",
      currentTimeNs: 10_000_000_000n,
      generation: 1,
      coalescedCount: 0,
    });

    // Cubes
    expect(batch.cubes.count).toBe(1);
    expect(batch.cubes.positions[0]).toBeCloseTo(5);
    expect(batch.cubes.positions[1]).toBeCloseTo(2);
    expect(batch.cubes.positions[2]).toBeCloseTo(1);
    // 90 deg Z rotation: col0 = (0, 4, 0), col1 = (-2, 0, 0), col2 = (0, 0, 1.5)
    expect(batch.cubes.modelMatrices[0]).toBeCloseTo(0, 4);
    expect(batch.cubes.modelMatrices[1]).toBeCloseTo(4, 4);
    expect(batch.cubes.modelMatrices[3]).toBeCloseTo(-2, 4);
    expect(batch.cubes.modelMatrices[4]).toBeCloseTo(0, 4);
    expect(batch.cubes.modelMatrices[8]).toBeCloseTo(1.5, 4);
    expect(batch.cubes.entityIndices[0]).toBe(0);

    // Wireframes (12 edges per cube)
    expect(batch.wireframes.count).toBe(12);
    expect(batch.wireframes.entityIndices[11]).toBe(0);

    // Paths (startIndices includes trailing vertexCount sentinel for deck.gl _pathType: "open")
    expect(batch.paths.pathCount).toBe(1);
    expect(batch.paths.vertexCount).toBe(3);
    expect(Array.from(batch.paths.startIndices)).toEqual([0, 3]);
    expect(batch.paths.positions[0]).toBeCloseTo(5);
    expect(batch.paths.positions[6]).toBeCloseTo(11);
    expect(batch.paths.entityIndices[0]).toBe(0);

    // UTF-8 Texts
    expect(batch.texts.count).toBe(1);
    expect(batch.texts.startIndices[0]).toBe(0);
    expect(new TextDecoder().decode(batch.texts.textBytes)).toBe("车辆-veh-1");
    expect(batch.texts.entityIndices[0]).toBe(0);

    // Transferables are non-empty owned ArrayBuffers and incoming message was never mutated
    const transferables = collectBatchTransferables([batch]);
    expect(transferables.length).toBeGreaterThan(10);
    expect(JSON.stringify(update)).toBe(frozenSnapshot);
  });

  it("applies TF transforms at message time, normalizes leading slashes, and reports missing transforms", () => {
    const engine = new DeckGeometryEngine();
    engine.applyTransformUpdate({
      schemaName: "foxglove.FrameTransforms",
      receiveTimeNs: "10000000000",
      message: {
        transforms: [
          {
            timestamp: { sec: 10, nsec: 0 },
            parent_frame_id: "/base_link",
            child_frame_id: "/lidar_front",
            translation: { x: 2, y: 0, z: 1 },
            rotation: { x: 0, y: 0, z: 0, w: 1 },
          },
        ],
      },
    });

    engine.applySceneUpdate({
      topic: "/perception/mixed",
      receiveTimeNs: "10000000000",
      sceneUpdateMode: "snapshot",
      message: {
        deletions: [],
        entities: [
          ...makeVehicleSceneUpdate("known", "lidar_front", 3).entities,
          ...makeVehicleSceneUpdate("orphan", "unknown_sensor", 1).entities,
        ],
      },
    });

    const batch = engine.buildTopicBatch({
      topic: "/perception/mixed",
      renderFrameId: "base_link",
      currentTimeNs: 10_000_000_000n,
      generation: 1,
      coalescedCount: 0,
    });

    // Only the transformed entity is emitted (x = 3 + 2 = 5, z = 1 + 1 = 2)
    expect(batch.cubes.count).toBe(1);
    expect(batch.cubes.positions[0]).toBeCloseTo(5);
    expect(batch.cubes.positions[2]).toBeCloseTo(2);
    expect(batch.entities.map((e) => e.id)).toEqual(["known"]);
    expect(batch.missingTransformFrames).toEqual(["unknown_sensor"]);
    expect(engine.getFrameOptions().map((f) => f.value)).toEqual([
      "base_link",
      "lidar_front",
      "unknown_sensor",
    ]);
  });

  it("clears old primitives on empty snapshot and handles incremental deletions in order", () => {
    const engine = new DeckGeometryEngine();

    // Snapshot with 1 entity -> then empty snapshot clears all primitives
    engine.applySceneUpdate({
      topic: "/snap",
      receiveTimeNs: "1000000000",
      sceneUpdateMode: "snapshot",
      message: makeVehicleSceneUpdate("s1", "base_link", 1),
    });
    engine.applySceneUpdate({
      topic: "/snap",
      receiveTimeNs: "2000000000",
      sceneUpdateMode: "snapshot",
      message: { deletions: [], entities: [] },
    });
    const emptyBatch = engine.buildTopicBatch({
      topic: "/snap",
      renderFrameId: "base_link",
      currentTimeNs: 2_000_000_000n,
      generation: 1,
      coalescedCount: 0,
    });
    expect(emptyBatch.cubes.count).toBe(0);
    expect(emptyBatch.paths.pathCount).toBe(0);
    expect(emptyBatch.texts.count).toBe(0);

    // Incremental add A, add B, delete A -> only B remains
    engine.applySceneUpdate({
      topic: "/inc",
      receiveTimeNs: "1000000000",
      sceneUpdateMode: "incremental",
      message: {
        deletions: [],
        entities: [
          ...makeVehicleSceneUpdate("A", "base_link", 1).entities,
          ...makeVehicleSceneUpdate("B", "base_link", 10).entities,
        ],
      },
    });
    engine.applySceneUpdate({
      topic: "/inc",
      receiveTimeNs: "2000000000",
      sceneUpdateMode: "incremental",
      message: {
        deletions: [
          {
            timestamp: { sec: 2, nsec: 0 },
            type: SceneEntityDeletionType.MATCHING_ID,
            id: "A",
          },
        ],
        entities: [],
      },
    });
    const incBatch = engine.buildTopicBatch({
      topic: "/inc",
      renderFrameId: "base_link",
      currentTimeNs: 2_000_000_000n,
      generation: 1,
      coalescedCount: 0,
    });
    expect(incBatch.entities.map((e) => e.id)).toEqual(["B"]);
    expect(incBatch.cubes.count).toBe(1);
    expect(incBatch.cubes.positions[0]).toBeCloseTo(10);
  });
});
