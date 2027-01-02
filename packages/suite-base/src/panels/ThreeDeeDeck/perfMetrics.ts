// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { LineType, SceneEntity, SceneUpdate } from "@foxglove/schemas";

import { DeckGeometryEngine } from "./geometryBuilder";
import { TopicGeometryBatch } from "./types";

const MAX_SAMPLES = 240;

export type DeckPerfSnapshot = {
  sampleCount: number;
  frameIntervalP50Ms: number;
  frameIntervalP95Ms: number;
  fpsEstimate: number;
  clockLagMs: number;
  lastSeekLatencyMs: number | undefined;
  ingestDispatchMs: number;
  workerBuildMs: number;
  transferRoundtripMs: number;
  deckUpdateMs: number;
  queueDepth: number;
  coalescedFrames: number;
  staleDroppedFrames: number;
  styleUploadBytes: number;
  totalCubes: number;
  totalPaths: number;
  totalTexts: number;
};

function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx] ?? 0;
}

function pushRolling(arr: number[], value: number): void {
  if (!Number.isFinite(value) || value < 0) {
    return;
  }
  arr.push(value);
  if (arr.length > MAX_SAMPLES) {
    arr.shift();
  }
}

export class DeckPerfTracker {
  #frameIntervals: number[] = [];
  #lastFrameAtMs: number | undefined;
  #pendingSeekStartMs: number | undefined;
  #lastSeekLatencyMs: number | undefined;
  #clockLagMs = 0;
  #ingestDispatchMs = 0;
  #workerBuildMs = 0;
  #transferRoundtripMs = 0;
  #deckUpdateMs = 0;
  #queueDepth = 0;
  #coalescedFrames = 0;
  #staleDroppedFrames = 0;
  #styleUploadBytes = 0;
  #totalCubes = 0;
  #totalPaths = 0;
  #totalTexts = 0;

  public reset(): void {
    this.#frameIntervals = [];
    this.#lastFrameAtMs = undefined;
    this.#pendingSeekStartMs = undefined;
    this.#lastSeekLatencyMs = undefined;
    this.#clockLagMs = 0;
    this.#ingestDispatchMs = 0;
    this.#workerBuildMs = 0;
    this.#transferRoundtripMs = 0;
    this.#deckUpdateMs = 0;
    this.#queueDepth = 0;
    this.#coalescedFrames = 0;
    this.#staleDroppedFrames = 0;
    this.#styleUploadBytes = 0;
  }

  public markSeekStart(nowMs = performance.now()): void {
    this.#pendingSeekStartMs = nowMs;
  }

  public recordIngest(dispatchMs: number, coalescedCount: number, queueDepth: number): void {
    this.#ingestDispatchMs = dispatchMs;
    this.#coalescedFrames += coalescedCount;
    this.#queueDepth = queueDepth;
  }

  public recordStaleDrop(): void {
    this.#staleDroppedFrames += 1;
  }

  public recordWorkerResult(params: {
    workerBuildMs: number;
    roundtripMs: number;
    queueDepth: number;
    coalescedCount: number;
    clockLagMs: number;
  }): void {
    this.#workerBuildMs = params.workerBuildMs;
    this.#transferRoundtripMs = params.roundtripMs;
    this.#queueDepth = params.queueDepth;
    this.#coalescedFrames += params.coalescedCount;
    this.#clockLagMs = params.clockLagMs;
  }

  public recordDeckCommit(params: {
    deckUpdateMs: number;
    styleUploadBytes: number;
    totalCubes: number;
    totalPaths: number;
    totalTexts: number;
    nowMs?: number;
  }): void {
    const now = params.nowMs ?? performance.now();
    if (this.#lastFrameAtMs != undefined) {
      pushRolling(this.#frameIntervals, now - this.#lastFrameAtMs);
    }
    this.#lastFrameAtMs = now;
    if (this.#pendingSeekStartMs != undefined) {
      this.#lastSeekLatencyMs = Math.max(0, now - this.#pendingSeekStartMs);
      this.#pendingSeekStartMs = undefined;
    }
    this.#deckUpdateMs = params.deckUpdateMs;
    this.#styleUploadBytes += params.styleUploadBytes;
    this.#totalCubes = params.totalCubes;
    this.#totalPaths = params.totalPaths;
    this.#totalTexts = params.totalTexts;
  }

  public snapshot(): DeckPerfSnapshot {
    const p50 = percentile(this.#frameIntervals, 50);
    const p95 = percentile(this.#frameIntervals, 95);
    return {
      sampleCount: this.#frameIntervals.length,
      frameIntervalP50Ms: p50,
      frameIntervalP95Ms: p95,
      fpsEstimate: p50 > 0 ? 1000 / p50 : 0,
      clockLagMs: this.#clockLagMs,
      lastSeekLatencyMs: this.#lastSeekLatencyMs,
      ingestDispatchMs: this.#ingestDispatchMs,
      workerBuildMs: this.#workerBuildMs,
      transferRoundtripMs: this.#transferRoundtripMs,
      deckUpdateMs: this.#deckUpdateMs,
      queueDepth: this.#queueDepth,
      coalescedFrames: this.#coalescedFrames,
      staleDroppedFrames: this.#staleDroppedFrames,
      styleUploadBytes: this.#styleUploadBytes,
      totalCubes: this.#totalCubes,
      totalPaths: this.#totalPaths,
      totalTexts: this.#totalTexts,
    };
  }
}

export const STATIC_BENCHMARK_TOPIC = "/__deck_static_benchmark__";

/**
 * Generates a pre-built static binary TopicGeometryBatch for B-group comparison
 * (deck.gl pre-generated buffers vs. live Worker-converted messages vs. ThreeDeeRender).
 */
export function createStaticBenchmarkBatch(entityCount: number): TopicGeometryBatch {
  const clamped = Math.max(1, Math.min(5000, Math.floor(entityCount)));
  const cols = Math.ceil(Math.sqrt(clamped));
  const spacing = 8;
  const entities: SceneEntity[] = [];

  for (let i = 0; i < clamped; i++) {
    const row = Math.floor(i / cols);
    const col = i % cols;
    const x = (col - cols / 2) * spacing;
    const y = (row - cols / 2) * spacing;
    const yaw = (i % 16) * (Math.PI / 8);
    const halfYaw = yaw * 0.5;
    const qz = Math.sin(halfYaw);
    const qw = Math.cos(halfYaw);

    const pathPoints = [];
    for (let p = 0; p < 8; p++) {
      pathPoints.push({
        x: x + Math.cos(yaw) * p * 1.4,
        y: y + Math.sin(yaw) * p * 1.4,
        z: 0.25,
      });
    }

    entities.push({
      id: `bench-veh-${i}`,
      frame_id: "base_link",
      timestamp: { sec: 1, nsec: 0 },
      lifetime: { sec: 0, nsec: 0 },
      frame_locked: true,
      metadata: [
        { key: "category", value: "vehicle" },
        { key: "benchmark", value: "static-buffer" },
      ],
      arrows: [],
      spheres: [],
      cylinders: [],
      triangles: [],
      models: [],
      cubes: [
        {
          pose: {
            position: { x, y, z: 0.9 },
            orientation: { x: 0, y: 0, z: qz, w: qw },
          },
          size: { x: 4.5, y: 2.0, z: 1.6 },
          color: {
            r: 0.2 + ((i * 37) % 100) / 140,
            g: 0.55,
            b: 0.95 - ((i * 19) % 100) / 180,
            a: 0.65,
          },
        },
      ],
      lines: [
        {
          type: LineType.LINE_STRIP,
          pose: {
            position: { x: 0, y: 0, z: 0 },
            orientation: { x: 0, y: 0, z: 0, w: 1 },
          },
          thickness: 0.15,
          scale_invariant: false,
          points: pathPoints,
          color: { r: 0.15, g: 0.9, b: 0.45, a: 0.9 },
          colors: [],
          indices: [],
        },
      ],
      texts: [
        {
          pose: {
            position: { x, y, z: 2.2 },
            orientation: { x: 0, y: 0, z: 0, w: 1 },
          },
          billboard: true,
          font_size: 13,
          scale_invariant: true,
          color: { r: 1, g: 1, b: 1, a: 1 },
          text: `V${i}`,
        },
      ],
    });
  }

  const update: SceneUpdate = { deletions: [], entities };
  const engine = new DeckGeometryEngine();
  engine.applySceneUpdate({
    topic: STATIC_BENCHMARK_TOPIC,
    message: update,
    receiveTimeNs: "1000000000",
    sceneUpdateMode: "snapshot",
  });
  return engine.buildTopicBatch({
    topic: STATIC_BENCHMARK_TOPIC,
    renderFrameId: "base_link",
    currentTimeNs: 1_000_000_000n,
    generation: 0,
    coalescedCount: 0,
  });
}
