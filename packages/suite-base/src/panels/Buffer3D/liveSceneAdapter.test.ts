// SPDX-FileCopyrightText: Copyright (C) 2023-2027 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { BufferPool } from "./bufferPool";
import { SLOT_LAYOUTS } from "./constants";
import { LiveSceneAdapter } from "./liveSceneAdapter";

describe("LiveSceneAdapter", () => {
  it("transforms live SceneUpdate entities through TransformTree into packed buffers", () => {
    const adapter = new LiveSceneAdapter(new BufferPool(2));
    const t0 = { sec: 10, nsec: 0 };

    // ego is translated +10m along X in world frame
    adapter.addTransformMessage({
      timestamp: t0,
      parent_frame_id: "world",
      child_frame_id: "ego",
      translation: { x: 10, y: 2, z: 0 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
    });

    adapter.addSceneUpdateMessage("/obstacles", {
      entities: [
        {
          id: "car-42",
          frame_id: "ego",
          timestamp: t0,
          metadata: [{ key: "class", value: "vehicle" }],
          cubes: [
            {
              pose: { position: { x: 5, y: 0, z: 1 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
              size: { x: 4, y: 2, z: 1.5 },
              color: { r: 0.2, g: 0.8, b: 0.9, a: 1 },
            },
          ],
          arrows: [
            {
              pose: { position: { x: 5, y: 0, z: 2 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
              shaft_length: 2,
              head_length: 0.5,
            },
          ],
          lines: [
            {
              type: 0,
              thickness: 0.2,
              points: [
                { x: 0, y: 0, z: 0 },
                { x: 10, y: 0, z: 0 },
              ],
            },
          ],
        },
      ],
    });

    expect(adapter.getAvailableFrames()).toEqual(["ego", "world"]);
    expect(adapter.chooseDefaultFixedFrame()).toBe("world");

    const packets = adapter.packFrame("world", t0);
    expect(packets).toHaveLength(6);

    const boxPacket = packets.find((p) => p.slotKey === "boxes")!;
    expect(boxPacket.count).toBe(1);
    const boxView = new Float32Array(boxPacket.buffer);
    expect(boxView[0]).toBeCloseTo(15); // 10 (ego) + 5 (local)
    expect(boxView[1]).toBeCloseTo(2);
    expect(boxView[2]).toBeCloseTo(1);

    const stableId = boxView[13]!;
    expect(boxView[6]).toBeCloseTo(0);
    expect(boxView[7]).toBeCloseTo(0);
    expect(boxView[8]).toBeCloseTo(0);
    expect(boxView[9]).toBeCloseTo(1);
    expect(adapter.inspect(stableId)).toMatchObject({
      topic: "/obstacles",
      entityId: "car-42",
      frameId: "ego",
      cubeCount: 1,
      arrowCount: 1,
      lineCount: 1,
      sphereCount: 0,
      cylinderCount: 0,
      triangleCount: 0,
      metadata: [{ key: "class", value: "vehicle" }],
    });

    const linePacket = packets.find((p) => p.slotKey === "lines")!;
    expect(linePacket.count).toBe(6);
    const lineView = new Float32Array(linePacket.buffer);
    expect(lineView[0]).toBeCloseTo(10); // transformed start X

    const arrPacket = packets.find((p) => p.slotKey === "arrows")!;
    expect(arrPacket.count).toBe(1);
    expect(arrPacket.buffer.byteLength).toBe(
      SLOT_LAYOUTS.arrows.strideBytes * SLOT_LAYOUTS.arrows.capacity,
    );

    for (const p of packets) {
      adapter.recycle(p.slotKey, p.buffer);
    }
  });

  it("interpolates multi-timestamp TF transforms using bigint nanoseconds and normalizes frame slashes", () => {
    const adapter = new LiveSceneAdapter(new BufferPool(2));
    adapter.addTransformMessage({
      timestamp: { sec: 10, nsec: 0 },
      parent_frame_id: "/map",
      child_frame_id: "/base_link",
      translation: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
    });
    adapter.addTransformMessage({
      timestamp: { sec: 12, nsec: 0 },
      parent_frame_id: "/map",
      child_frame_id: "/base_link",
      translation: { x: 20, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
    });

    const tMid = { sec: 11, nsec: 0 };
    adapter.addSceneUpdateMessage(
      "/traj",
      {
        entities: [
          {
            id: "v1",
            frame_id: "base_link",
            timestamp: tMid,
            cubes: [{ pose: { position: { x: 1, y: 0, z: 0 } }, size: { x: 2, y: 1, z: 1 } }],
            lines: [
              {
                type: 0,
                thickness: 0.2,
                color: { r: 0.1, g: 0.9, b: 0.3, a: 1 },
                points: [
                  { x: 0, y: 0, z: 0 },
                  { x: 2, y: 0, z: 0 },
                ],
              },
            ],
          },
        ],
      },
      tMid,
      "snapshot",
    );

    const packets = adapter.packFrame("map", tMid);
    const boxView = new Float32Array(packets.find((p) => p.slotKey === "boxes")!.buffer);
    // Midpoint TF at t=11s is x=10, plus local x=1 -> 11
    expect(boxView[0]).toBeCloseTo(11, 3);

    const lineView = new Float32Array(packets.find((p) => p.slotKey === "lines")!.buffer);
    // Line RGB color stored at offsets 5, 6, 7
    expect(lineView[5]).toBeCloseTo(0.1, 3);
    expect(lineView[6]).toBeCloseTo(0.9, 3);
    expect(lineView[7]).toBeCloseTo(0.3, 3);

    expect(adapter.getFrameOptions().map((f) => f.value)).toEqual(["map", "base_link"]);
    expect(adapter.getResolvedFixedFrame(undefined)).toBe("base_link");
    expect(adapter.getResolvedFixedFrame("/map")).toBe("map");

    for (const p of packets) {
      adapter.recycle(p.slotKey, p.buffer);
    }
  });

  it("handles entity deletions and preserves stableId on updates", () => {
    const adapter = new LiveSceneAdapter(new BufferPool(2));
    const t0 = { sec: 1, nsec: 0 };

    adapter.addSceneUpdateMessage("/lanes", {
      entities: [{ id: "lane-1", frame_id: "ego", timestamp: t0, cubes: [{}] }],
    });
    const packets1 = adapter.packFrame("ego", t0);
    const boxes1 = packets1.find((p) => p.slotKey === "boxes")!;
    const id1 = new Float32Array(boxes1.buffer)[13]!;
    for (const p of packets1) {
      adapter.recycle(p.slotKey, p.buffer);
    }

    adapter.addSceneUpdateMessage("/lanes", {
      entities: [{ id: "lane-1", frame_id: "ego", timestamp: t0, cubes: [{}, {}] }],
    });
    const packets2 = adapter.packFrame("ego", t0);
    const boxes2 = packets2.find((p) => p.slotKey === "boxes")!;
    const id2 = new Float32Array(boxes2.buffer)[13]!;
    expect(boxes2.count).toBe(2);
    expect(id2).toBe(id1);
    for (const p of packets2) {
      adapter.recycle(p.slotKey, p.buffer);
    }

    adapter.addSceneUpdateMessage("/lanes", {
      deletions: [{ type: 0, id: "lane-1" }],
    });
    const packets3 = adapter.packFrame("ego", t0);
    const boxes3 = packets3.find((p) => p.slotKey === "boxes")!;
    expect(boxes3.count).toBe(0);
    expect(adapter.inspect(id1)).toBeUndefined();
    for (const p of packets3) {
      adapter.recycle(p.slotKey, p.buffer);
    }
  });

  it("packs AD lane styles, crosswalk polygons, road guidance arrows, spheres, cylinders, and triangles", () => {
    const adapter = new LiveSceneAdapter(new BufferPool(2));
    const t0 = { sec: 5, nsec: 0 };

    adapter.addSceneUpdateMessage("/ad_map", {
      entities: [
        {
          id: "lane-lsrd",
          frame_id: "base_link",
          timestamp: t0,
          metadata: [{ key: "line_style", value: "left_solid_right_dashed" }],
          lines: [
            {
              type: 0,
              points: [
                { x: 0, y: 0, z: 0 },
                { x: 10, y: 0, z: 0 },
              ],
            },
          ],
        },
        {
          id: "zebra-1",
          frame_id: "base_link",
          timestamp: t0,
          metadata: [{ key: "marking_type", value: "crosswalk" }],
          lines: [
            {
              type: 1,
              points: [
                { x: 0, y: -4, z: 0 },
                { x: 0, y: 4, z: 0 },
                { x: 3, y: 4, z: 0 },
                { x: 3, y: -4, z: 0 },
              ],
            },
          ],
        },
        {
          id: "road-arrow-1",
          frame_id: "base_link",
          timestamp: t0,
          metadata: [{ key: "arrow_type", value: "straight_left" }],
          arrows: [
            {
              pose: { position: { x: 5, y: 0, z: 0 } },
              shaft_length: 3,
              head_length: 1,
              head_diameter: 1.6,
            },
          ],
        },
        {
          id: "cone-and-wp",
          frame_id: "base_link",
          timestamp: t0,
          spheres: [
            { pose: { position: { x: 1, y: 2, z: 0.5 } }, size: { x: 0.4, y: 0.4, z: 0.4 } },
          ],
          cylinders: [
            {
              pose: { position: { x: 2, y: 3, z: 0.35 } },
              size: { x: 0.5, y: 0.5, z: 0.7 },
              bottom_scale: 1.0,
              top_scale: 0.15,
            },
          ],
          triangles: [
            {
              points: [
                { x: 0, y: 0, z: 0 },
                { x: 1, y: 0, z: 0 },
                { x: 0, y: 1, z: 0 },
              ],
            },
          ],
        },
      ],
    });

    const packets = adapter.packFrame("base_link", t0);
    const linePkt = packets.find((p) => p.slotKey === "lines")!;
    const triPkt = packets.find((p) => p.slotKey === "triangles")!;
    const sphPkt = packets.find((p) => p.slotKey === "spheres")!;
    const cylPkt = packets.find((p) => p.slotKey === "cylinders")!;
    const arrPkt = packets.find((p) => p.slotKey === "arrows")!;

    // Only the lane line goes into lines (crosswalk emits purely to triangles)
    expect(linePkt.count).toBe(6);
    const lineView = new Float32Array(linePkt.buffer);
    // packedTopicStyle at offset 8: topicIndex(1) * 16 + style(4) = 20
    expect(lineView[8]).toBe(20);

    // Crosswalk (6 verts) + straight_left road arrow (> 0 verts) + TriangleListPrimitive (3 verts)
    expect(triPkt.count).toBeGreaterThan(9);
    // Road arrow went to triangles, not 3D arrows
    expect(arrPkt.count).toBe(0);
    expect(sphPkt.count).toBe(1);
    expect(cylPkt.count).toBe(1);

    const cylView = new Float32Array(cylPkt.buffer);
    expect(cylView[3]).toBeCloseTo(0.25); // bottomRadius = 0.5 * 0.5 * 1.0
    expect(cylView[4]).toBeCloseTo(0.0375); // topRadius = 0.5 * 0.5 * 0.15
    expect(cylView[5]).toBeCloseTo(0.7); // height

    for (const p of packets) {
      adapter.recycle(p.slotKey, p.buffer);
    }

    adapter.removeTopic("/ad_map");
    expect(adapter.getTopicInfos()).toHaveLength(0);
  });
});
