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
    expect(packets).toHaveLength(3);

    const boxPacket = packets.find((p) => p.slotKey === "boxes")!;
    expect(boxPacket.count).toBe(1);
    const boxView = new Float32Array(boxPacket.buffer);
    expect(boxView[0]).toBeCloseTo(15); // 10 (ego) + 5 (local)
    expect(boxView[1]).toBeCloseTo(2);
    expect(boxView[2]).toBeCloseTo(1);

    const stableId = boxView[10]!;
    expect(adapter.inspect(stableId)).toMatchObject({
      topic: "/obstacles",
      entityId: "car-42",
      frameId: "ego",
      cubeCount: 1,
      arrowCount: 1,
      lineCount: 1,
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

  it("handles entity deletions and preserves stableId on updates", () => {
    const adapter = new LiveSceneAdapter(new BufferPool(2));
    const t0 = { sec: 1, nsec: 0 };

    adapter.addSceneUpdateMessage("/lanes", {
      entities: [{ id: "lane-1", frame_id: "ego", timestamp: t0, cubes: [{}] }],
    });
    const [lines1, boxes1, arrows1] = adapter.packFrame("ego", t0);
    const id1 = new Float32Array(boxes1!.buffer)[10]!;
    adapter.recycle(lines1!.slotKey, lines1!.buffer);
    adapter.recycle(boxes1!.slotKey, boxes1!.buffer);
    adapter.recycle(arrows1!.slotKey, arrows1!.buffer);

    adapter.addSceneUpdateMessage("/lanes", {
      entities: [{ id: "lane-1", frame_id: "ego", timestamp: t0, cubes: [{}, {}] }],
    });
    const [lines2, boxes2, arrows2] = adapter.packFrame("ego", t0);
    const id2 = new Float32Array(boxes2!.buffer)[10]!;
    expect(boxes2!.count).toBe(2);
    expect(id2).toBe(id1);
    adapter.recycle(lines2!.slotKey, lines2!.buffer);
    adapter.recycle(boxes2!.slotKey, boxes2!.buffer);
    adapter.recycle(arrows2!.slotKey, arrows2!.buffer);

    adapter.addSceneUpdateMessage("/lanes", {
      deletions: [{ type: 0, id: "lane-1" }],
    });
    const [lines3, boxes3, arrows3] = adapter.packFrame("ego", t0);
    expect(boxes3!.count).toBe(0);
    expect(adapter.inspect(id1)).toBeUndefined();
    adapter.recycle(lines3!.slotKey, lines3!.buffer);
    adapter.recycle(boxes3!.slotKey, boxes3!.buffer);
    adapter.recycle(arrows3!.slotKey, arrows3!.buffer);
  });
});
