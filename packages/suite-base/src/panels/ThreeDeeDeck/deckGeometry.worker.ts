// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { DeckGeometryEngine, collectBatchTransferables } from "./geometryBuilder";
import { TopicGeometryBatch, WorkerRequest, WorkerResponse } from "./types";

const engine = new DeckGeometryEngine();
let latestGeneration = 0;

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const req = event.data;

  if (req.type === "reset") {
    latestGeneration = Math.max(latestGeneration, req.generation);
    engine.reset({ clearTransforms: req.clearTransforms });
    return;
  }

  if (req.type === "clearTopic") {
    if (req.generation < latestGeneration) {
      return;
    }
    engine.clearTopic(req.topic);
    return;
  }

  if (req.generation < latestGeneration) {
    // Discard stale generation work immediately.
    return;
  }
  latestGeneration = req.generation;

  const workerReceivedAtMs = performance.now();
  let transformsChanged = false;
  for (const tf of req.transforms) {
    if (engine.applyTransformUpdate(tf)) {
      transformsChanged = true;
    }
  }

  // Coalesce snapshot updates per topic within the same frame batch while preserving strict
  // ordering for incremental / deletion messages.
  const dirtyTopics = new Set<string>(req.rebuildTopics ?? []);
  const coalescedByTopic = new Map<string, number>();

  // First identify the last snapshot index for any snapshot-only topic in this batch.
  const lastSnapshotIndexByTopic = new Map<string, number>();
  const hasIncrementalByTopic = new Set<string>();
  for (let i = 0; i < req.sceneUpdates.length; i++) {
    const item = req.sceneUpdates[i]!;
    if (item.sceneUpdateMode === "snapshot") {
      lastSnapshotIndexByTopic.set(item.topic, i);
    } else {
      hasIncrementalByTopic.add(item.topic);
    }
  }

  for (let i = 0; i < req.sceneUpdates.length; i++) {
    const item = req.sceneUpdates[i]!;
    if (
      item.sceneUpdateMode === "snapshot" &&
      !hasIncrementalByTopic.has(item.topic) &&
      lastSnapshotIndexByTopic.get(item.topic) !== i
    ) {
      coalescedByTopic.set(item.topic, (coalescedByTopic.get(item.topic) ?? 0) + 1);
      continue;
    }
    engine.applySceneUpdate(item);
    dirtyTopics.add(item.topic);
  }

  if (transformsChanged) {
    for (const topic of engine.getTopics()) {
      dirtyTopics.add(topic);
    }
  }

  const resolvedRenderFrameId = engine.resolveRenderFrameId(req.renderFrameId);
  const currentTimeNs = BigInt(req.currentTimeNs);
  const batches: TopicGeometryBatch[] = [];

  for (const topic of dirtyTopics) {
    batches.push(
      engine.buildTopicBatch({
        topic,
        renderFrameId: resolvedRenderFrameId,
        currentTimeNs,
        generation: req.generation,
        coalescedCount: coalescedByTopic.get(topic) ?? 0,
      }),
    );
  }

  const workerCompletedAtMs = performance.now();
  const response: WorkerResponse = {
    type: "batches",
    generation: req.generation,
    dispatchedAtMs: req.dispatchedAtMs,
    workerReceivedAtMs,
    workerCompletedAtMs,
    resolvedRenderFrameId,
    availableFrames: engine.getAvailableFrames(),
    frameOptions: engine.getFrameOptions(),
    batches,
  };

  const transferables = collectBatchTransferables(batches);
  self.postMessage(response, transferables);
};
