// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { SceneUpdate } from "@foxglove/schemas";

import { DeckWorkerClient } from "./DeckWorkerClient";
import { WorkerRequest, WorkerResponse } from "./types";

function makeMinimalUpdate(id: string): SceneUpdate {
  return {
    deletions: [],
    entities: [
      {
        id,
        frame_id: "base_link",
        timestamp: { sec: 1, nsec: 0 },
        lifetime: { sec: 0, nsec: 0 },
        frame_locked: true,
        metadata: [],
        arrows: [],
        spheres: [],
        cylinders: [],
        triangles: [],
        models: [],
        cubes: [
          {
            pose: { position: { x: 0, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
            size: { x: 1, y: 1, z: 1 },
            color: { r: 1, g: 0, b: 0, a: 1 },
          },
        ],
        lines: [],
        texts: [],
      },
    ],
  };
}

describe("DeckWorkerClient", () => {
  it("discards stale worker results arriving after a seek generation bump", () => {
    const originalWorker = globalThis.Worker;
    const posted: WorkerRequest[] = [];
    const instances: { onmessage?: (event: MessageEvent<WorkerResponse>) => void }[] = [];

    class MockWorker {
      public onmessage?: (event: MessageEvent<WorkerResponse>) => void;
      public constructor() {
        instances.push(this);
      }
      public postMessage(msg: WorkerRequest) {
        posted.push(msg);
      }
      public terminate() {
        // no-op
      }
    }

    globalThis.Worker = MockWorker as unknown as typeof Worker;

    try {
      const received: WorkerResponse[] = [];
      let staleDrops = 0;

      const client = new DeckWorkerClient({
        onBatches: (res) => {
          received.push(res);
        },
        onStaleDrop: () => {
          staleDrops += 1;
        },
      });

      const gen1 = client.getGeneration();
      client.enqueueFrame({
        renderFrameId: "base_link",
        currentTimeNs: "1000000000",
        transforms: [],
        sceneUpdates: [
          {
            topic: "/vehicles",
            message: makeMinimalUpdate("old-frame"),
            receiveTimeNs: "1000000000",
            sceneUpdateMode: "snapshot",
          },
        ],
      });

      // Seek bumps generation while gen1 is still in flight
      const gen2 = client.bumpGeneration({ clearTransforms: false });
      expect(gen2).toBeGreaterThan(gen1);

      // Late gen1 response arrives from worker -> must be discarded
      instances[0]?.onmessage?.({
        data: {
          type: "batches",
          generation: gen1,
          dispatchedAtMs: 0,
          workerReceivedAtMs: 1,
          workerCompletedAtMs: 2,
          resolvedRenderFrameId: "base_link",
          availableFrames: ["base_link"],
          frameOptions: [{ label: "base_link", value: "base_link" }],
          batches: [],
        },
      } as MessageEvent<WorkerResponse>);

      expect(received).toHaveLength(0);
      expect(staleDrops).toBe(1);

      // Newer gen2 response arrives -> accepted
      instances[0]?.onmessage?.({
        data: {
          type: "batches",
          generation: gen2,
          dispatchedAtMs: 3,
          workerReceivedAtMs: 4,
          workerCompletedAtMs: 5,
          resolvedRenderFrameId: "base_link",
          availableFrames: ["base_link"],
          frameOptions: [{ label: "base_link", value: "base_link" }],
          batches: [],
        },
      } as MessageEvent<WorkerResponse>);

      expect(received).toHaveLength(1);
      expect(received[0]?.generation).toBe(gen2);

      client.dispose();
    } finally {
      globalThis.Worker = originalWorker;
    }
  });

  it("coalesces pending snapshots per topic when worker is busy while preserving incremental order", () => {
    const originalWorker = globalThis.Worker;
    const posted: WorkerRequest[] = [];
    const instances: { onmessage?: (event: MessageEvent<WorkerResponse>) => void }[] = [];

    class MockWorker {
      public onmessage?: (event: MessageEvent<WorkerResponse>) => void;
      public constructor() {
        instances.push(this);
      }
      public postMessage(msg: WorkerRequest) {
        posted.push(msg);
      }
      public terminate() {
        // no-op
      }
    }

    globalThis.Worker = MockWorker as unknown as typeof Worker;

    try {
      const client = new DeckWorkerClient({
        onBatches: () => {},
      });

      // Frame 1 starts in-flight
      client.enqueueFrame({
        renderFrameId: "base_link",
        currentTimeNs: "1000",
        transforms: [],
        sceneUpdates: [
          {
            topic: "/snap",
            message: makeMinimalUpdate("s1"),
            receiveTimeNs: "1000",
            sceneUpdateMode: "snapshot",
          },
        ],
      });

      // While busy, enqueue two snapshots on /snap (should coalesce to latest) and two incremental updates on /inc (should stay ordered)
      client.enqueueFrame({
        renderFrameId: "base_link",
        currentTimeNs: "2000",
        transforms: [],
        sceneUpdates: [
          {
            topic: "/snap",
            message: makeMinimalUpdate("s2-stale"),
            receiveTimeNs: "2000",
            sceneUpdateMode: "snapshot",
          },
          {
            topic: "/inc",
            message: makeMinimalUpdate("i1"),
            receiveTimeNs: "2000",
            sceneUpdateMode: "incremental",
          },
        ],
      });

      const res = client.enqueueFrame({
        renderFrameId: "base_link",
        currentTimeNs: "3000",
        transforms: [],
        sceneUpdates: [
          {
            topic: "/snap",
            message: makeMinimalUpdate("s3-latest"),
            receiveTimeNs: "3000",
            sceneUpdateMode: "snapshot",
          },
          {
            topic: "/inc",
            message: makeMinimalUpdate("i2"),
            receiveTimeNs: "3000",
            sceneUpdateMode: "incremental",
          },
        ],
      });
      expect(res.coalescedCount).toBe(1);

      // Complete frame 1 -> client flushes coalesced batch
      instances[0]?.onmessage?.({
        data: {
          type: "batches",
          generation: client.getGeneration(),
          dispatchedAtMs: 0,
          workerReceivedAtMs: 1,
          workerCompletedAtMs: 2,
          resolvedRenderFrameId: "base_link",
          availableFrames: ["base_link"],
          frameOptions: [{ label: "base_link", value: "base_link" }],
          batches: [],
        },
      } as MessageEvent<WorkerResponse>);

      const secondReq = posted[1];
      expect(secondReq?.type).toBe("processFrame");
      const frameReq = secondReq as Extract<WorkerRequest, { type: "processFrame" }>;
      expect(frameReq.sceneUpdates.map((u) => u.topic)).toEqual(["/inc", "/inc", "/snap"]);
      expect((frameReq.sceneUpdates[2]?.message as SceneUpdate).entities[0]?.id).toBe("s3-latest");

      client.dispose();
    } finally {
      globalThis.Worker = originalWorker;
    }
  });
});
