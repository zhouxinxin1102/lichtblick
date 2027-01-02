// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { DeckGeometryEngine } from "./geometryBuilder";
import {
  TopicGeometryBatch,
  WorkerRequest,
  WorkerResponse,
  WorkerSceneUpdateItem,
  WorkerTransformUpdate,
} from "./types";

const MAX_PENDING_INCREMENTAL = 128;

export type WorkerBatchCallback = (
  response: WorkerResponse,
  meta: {
    roundtripMs: number;
    queueDepth: number;
    coalescedInClient: number;
  },
) => void;

export type DeckWorkerClientOptions = {
  onBatches: WorkerBatchCallback;
  onStaleDrop?: () => void;
  onError?: (message: string) => void;
  /** Disable Web Worker creation (useful for deterministic unit tests). */
  forceSync?: boolean;
};

/**
 * Manages the geometry Web Worker with:
 * - Monotonic generation guard (discards stale responses after seek / data source switch)
 * - Bounded pending queue with per-topic snapshot coalescing and ordered incremental queueing
 * - Safe read-only handoff (never transfers or mutates incoming player ArrayBuffers)
 * - Synchronous fallback when Worker is unavailable (e.g. Jest jsdom)
 */
export class DeckWorkerClient {
  #worker: Worker | undefined;
  #syncEngine: DeckGeometryEngine | undefined;
  #onBatches: WorkerBatchCallback;
  #onStaleDrop?: () => void;
  #onError?: (message: string) => void;
  #generation = 1;
  #inFlight = false;
  #disposed = false;

  // Bounded pending queue when worker is busy
  #pendingTransforms: WorkerTransformUpdate[] = [];
  #pendingSnapshots = new Map<string, WorkerSceneUpdateItem>();
  #pendingIncremental: WorkerSceneUpdateItem[] = [];
  #pendingRebuildTopics = new Set<string>();
  #pendingRenderFrameId: string | undefined;
  #pendingCurrentTimeNs = "0";
  #coalescedInClient = 0;

  public constructor(options: DeckWorkerClientOptions) {
    this.#onBatches = options.onBatches;
    this.#onStaleDrop = options.onStaleDrop;
    this.#onError = options.onError;

    if (options.forceSync !== true && typeof Worker !== "undefined") {
      try {
        const worker = new Worker(new URL("./deckGeometry.worker", import.meta.url));
        worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
          this.#handleWorkerResponse(event.data);
        };
        worker.onerror = (event: ErrorEvent) => {
          this.#inFlight = false;
          this.#onError?.(event.message || "Geometry worker error");
        };
        this.#worker = worker;
      } catch {
        this.#syncEngine = new DeckGeometryEngine();
      }
    } else {
      this.#syncEngine = new DeckGeometryEngine();
    }
  }

  public getGeneration(): number {
    return this.#generation;
  }

  public getQueueDepth(): number {
    return this.#pendingSnapshots.size + this.#pendingIncremental.length + (this.#inFlight ? 1 : 0);
  }

  public bumpGeneration(options?: { clearTransforms?: boolean }): number {
    this.#generation += 1;
    this.#pendingTransforms = [];
    this.#pendingSnapshots.clear();
    this.#pendingIncremental = [];
    this.#pendingRebuildTopics.clear();
    this.#coalescedInClient = 0;

    const req: WorkerRequest = {
      type: "reset",
      generation: this.#generation,
      clearTransforms: options?.clearTransforms === true,
    };
    if (this.#worker) {
      this.#worker.postMessage(req);
    } else {
      this.#syncEngine?.reset({ clearTransforms: req.clearTransforms });
    }
    return this.#generation;
  }

  public clearTopic(topic: string): void {
    this.#pendingSnapshots.delete(topic);
    this.#pendingIncremental = this.#pendingIncremental.filter((item) => item.topic !== topic);
    this.#pendingRebuildTopics.delete(topic);

    const req: WorkerRequest = {
      type: "clearTopic",
      generation: this.#generation,
      topic,
    };
    if (this.#worker) {
      this.#worker.postMessage(req);
    } else {
      this.#syncEngine?.clearTopic(topic);
    }
  }

  public enqueueFrame(params: {
    renderFrameId: string | undefined;
    currentTimeNs: string;
    transforms: WorkerTransformUpdate[];
    sceneUpdates: WorkerSceneUpdateItem[];
    rebuildTopics?: string[];
  }): { dispatchCostMs: number; coalescedCount: number } {
    if (this.#disposed) {
      return { dispatchCostMs: 0, coalescedCount: 0 };
    }

    const startMs = performance.now();
    this.#pendingRenderFrameId = params.renderFrameId;
    this.#pendingCurrentTimeNs = params.currentTimeNs;

    if (params.transforms.length > 0) {
      this.#pendingTransforms.push(...params.transforms);
    }
    if (params.rebuildTopics) {
      for (const topic of params.rebuildTopics) {
        this.#pendingRebuildTopics.add(topic);
      }
    }

    let coalescedThisCall = 0;
    for (const item of params.sceneUpdates) {
      if (item.sceneUpdateMode === "snapshot") {
        if (this.#pendingSnapshots.has(item.topic)) {
          coalescedThisCall += 1;
          this.#coalescedInClient += 1;
        }
        this.#pendingSnapshots.set(item.topic, item);
      } else {
        // Preserve strict order for incremental / deletion messages up to bounded queue cap.
        if (this.#pendingIncremental.length < MAX_PENDING_INCREMENTAL) {
          this.#pendingIncremental.push(item);
        } else {
          // Drop oldest only when cap exceeded to prevent unbounded memory growth.
          this.#pendingIncremental.shift();
          this.#pendingIncremental.push(item);
          coalescedThisCall += 1;
          this.#coalescedInClient += 1;
        }
      }
    }

    if (!this.#inFlight) {
      this.#flush();
    }

    return {
      dispatchCostMs: performance.now() - startMs,
      coalescedCount: coalescedThisCall,
    };
  }

  public dispose(): void {
    this.#disposed = true;
    this.#pendingTransforms = [];
    this.#pendingSnapshots.clear();
    this.#pendingIncremental = [];
    this.#pendingRebuildTopics.clear();
    if (this.#worker) {
      this.#worker.terminate();
      this.#worker = undefined;
    }
    this.#syncEngine?.reset({ clearTransforms: true });
    this.#syncEngine = undefined;
  }

  #hasPendingWork(): boolean {
    return (
      this.#pendingTransforms.length > 0 ||
      this.#pendingSnapshots.size > 0 ||
      this.#pendingIncremental.length > 0 ||
      this.#pendingRebuildTopics.size > 0
    );
  }

  #flush(): void {
    if (this.#disposed || !this.#hasPendingWork()) {
      return;
    }

    const transforms = this.#pendingTransforms;
    this.#pendingTransforms = [];

    const sceneUpdates: WorkerSceneUpdateItem[] = [
      ...this.#pendingIncremental,
      ...this.#pendingSnapshots.values(),
    ];
    this.#pendingIncremental = [];
    this.#pendingSnapshots.clear();

    const rebuildTopics = Array.from(this.#pendingRebuildTopics);
    this.#pendingRebuildTopics.clear();

    const coalescedInClient = this.#coalescedInClient;
    this.#coalescedInClient = 0;

    const req: WorkerRequest = {
      type: "processFrame",
      generation: this.#generation,
      renderFrameId: this.#pendingRenderFrameId,
      currentTimeNs: this.#pendingCurrentTimeNs,
      dispatchedAtMs: performance.now(),
      transforms,
      sceneUpdates,
      rebuildTopics,
    };

    if (this.#worker) {
      this.#inFlight = true;
      // Do NOT transfer incoming player buffers (they may be shared with other panels or caches).
      // Only the Worker->Main direction transfers freshly allocated geometry buffers.
      this.#worker.postMessage(req);
      return;
    }

    if (this.#syncEngine) {
      const workerReceivedAtMs = performance.now();
      let transformsChanged = false;
      for (const tf of req.transforms) {
        if (this.#syncEngine.applyTransformUpdate(tf)) {
          transformsChanged = true;
        }
      }
      const dirtyTopics = new Set<string>(req.rebuildTopics ?? []);
      for (const item of req.sceneUpdates) {
        this.#syncEngine.applySceneUpdate(item);
        dirtyTopics.add(item.topic);
      }
      if (transformsChanged) {
        for (const topic of this.#syncEngine.getTopics()) {
          dirtyTopics.add(topic);
        }
      }

      const resolvedRenderFrameId = this.#syncEngine.resolveRenderFrameId(req.renderFrameId);
      const currentTimeNs = BigInt(req.currentTimeNs);
      const batches: TopicGeometryBatch[] = [];
      for (const topic of dirtyTopics) {
        batches.push(
          this.#syncEngine.buildTopicBatch({
            topic,
            renderFrameId: resolvedRenderFrameId,
            currentTimeNs,
            generation: req.generation,
            coalescedCount: coalescedInClient,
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
        availableFrames: this.#syncEngine.getAvailableFrames(),
        frameOptions: this.#syncEngine.getFrameOptions(),
        batches,
      };
      this.#handleWorkerResponse(response, coalescedInClient);
    }
  }

  #handleWorkerResponse(response: WorkerResponse, coalescedInClient = 0): void {
    this.#inFlight = false;
    if (this.#disposed) {
      return;
    }

    if (response.generation < this.#generation) {
      this.#onStaleDrop?.();
      if (this.#hasPendingWork()) {
        this.#flush();
      }
      return;
    }

    const roundtripMs = Math.max(0, performance.now() - response.dispatchedAtMs);
    this.#onBatches(response, {
      roundtripMs,
      queueDepth: this.getQueueDepth(),
      coalescedInClient,
    });

    if (this.#hasPendingWork()) {
      this.#flush();
    }
  }
}
