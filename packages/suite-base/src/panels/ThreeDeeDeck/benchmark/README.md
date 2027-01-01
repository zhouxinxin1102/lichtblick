# 3D (deck.gl) Experimental Panel — Benchmark & Verification Guide

This directory contains the reproducible synthetic dataset generator and A/B/C comparison protocol for Issue #95.

## 1. Input Boundary Summary

In Lichtblick's `PanelExtensionAdapter`, panels receive decoded JS `MessageEvent` objects in `renderState.currentFrame` (after player decoding and optional main-thread message converters / data processors).

- **Safety**: `ThreeDeeDeck` never mutates or transfers `ArrayBuffer`s belonging to incoming `MessageEvent`s (which may be shared across panels or player caches).
- **Off-main-thread geometry**: `DeckWorkerClient` forwards frame batches to `deckGeometry.worker.ts`, which maintains `TransformTree`, resolves TF at message time, packs deck.gl binary `TypedArray` attributes (`Float32Array`, `Uint8Array`, `Uint32Array`), and transfers freshly allocated owned `ArrayBuffer`s back to the main thread via transfer lists.
- **Bounded queue & generation guard**: Snapshot topics coalesce stale pending updates; incremental/deletion updates remain ordered up to a bounded queue cap. Seek and data-source switches bump a monotonic `generation` counter so late worker results never overwrite newer frames.

## 2. Generate Synthetic High-Load Data

```sh
yarn ts-node --compiler-options '{"module":"commonjs","types":["node"]}' \
  benchmark/scripts/generateDeckSyntheticMcap.ts \
  --out /tmp/deckgl-synthetic-bench.mcap \
  --duration 15 \
  --vehicles 200 \
  --pedestrians 100
```

Topics generated:
- `/tf` (`foxglove.FrameTransforms`, 50 Hz): `map -> base_link -> lidar_front`
- `/perception/vehicles` (`foxglove.SceneUpdate`, ~17 Hz): 200 oriented boxes + 8-point trajectories + dynamic ID text, with periodic entity count changes and empty frames
- `/perception/pedestrians` (`foxglove.SceneUpdate`, 10 Hz): 100 boxes + dynamic ID text in `lidar_front` frame
- `/perception/obstacles` (`foxglove.SceneUpdate`, 5 Hz): incremental additions + `MATCHING_ID` deletions in `map` frame

## 3. A / B / C Comparison Protocol

Fix the following across all runs: same machine, browser, production web build (`yarn web:build:prod`), window size, DPR, camera viewpoint, playback window, playback speed (1x), visible topics, and primitive counts.

| Group | Configuration | What it measures |
| --- | --- | --- |
| **A (Baseline)** | Existing `3D` (`ThreeDeeRender`) panel playing synthetic MCAP | Current Three.js end-to-end baseline |
| **B (Static Control)** | `3D (deck.gl)` panel with **Static buffer benchmark (B-group)** enabled (matching entity count) | Pure deck.gl WebGL draw ceiling without message ingest or Worker conversion |
| **C (Live Worker)** | `3D (deck.gl)` panel playing the same synthetic MCAP | Full end-to-end pipeline: message ingest → Worker TF & binary packing → transferable handoff → deck.gl layers |

Enable **Show performance stats** in `3D (deck.gl)` panel settings and click **Copy JSON** after each scenario:
1. Continuous playback (1x)
2. Paused camera orbit / zoom / pan
3. Scrubbing / seeking during playback
4. Toggling visibility & color override while paused

## 4. Metrics & Decision Threshold

Record from the HUD JSON + Chrome DevTools Performance trace:
- Frame interval P50 / P95 (ms)
- Rendered message time vs. playback clock lag (ms)
- Seek-to-render latency (ms)
- Stage breakdown: `ingestDispatchMs`, `workerBuildMs`, `transferRoundtripMs`, `deckUpdateMs`
- `queueDepth`, `coalescedFrames`, `staleDroppedFrames`, `styleUploadBytes`
- Chrome DevTools: Long Tasks (>50ms), GC pause time, JS heap trend

**Reference adoption bar**: Under identical load, Group C achieves **≥ 30% lower P95 frame interval** than Group A without worsening clock lag. If not met, inspect the stage breakdown to identify whether the remaining bottleneck is upstream message decoding/converters, structured clone cost, or deck.gl TextLayer/PathLayer CPU overhead.
