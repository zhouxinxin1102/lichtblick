// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { Layer } from "@deck.gl/core";
import { LineLayer, PathLayer, TextLayer } from "@deck.gl/layers";
import { SimpleMeshLayer } from "@deck.gl/mesh-layers";

import {
  DeckPanelConfig,
  PickedPrimitiveType,
  SelectedEntityInfo,
  TopicGeometryBatch,
} from "./types";
import { UNIT_CUBE_MESH } from "./unitCubeMesh";
import { isTopicVisible, parseRgbaColor } from "./visibilityState";

type ColorCacheEntry = {
  colorKey: string;
  count: number;
  buffer: Uint8Array;
};

const textDecoder = new TextDecoder();

type DecodedTextItem = {
  text: string;
  position: [number, number, number];
  color: [number, number, number, number];
  size: number;
};

type DecodedTextCacheEntry = {
  batchVersion: number;
  colorKey: string;
  items: DecodedTextItem[];
};

/**
 * Caches per-topic color override Uint8Arrays and decoded UTF-8 text items so changing color
 * or orbiting camera while paused never re-runs the geometry worker or re-decodes unchanged labels.
 */
export class StyleColorCache {
  #cache = new Map<string, ColorCacheEntry>();
  #textCache = new Map<string, DecodedTextCacheEntry>();

  public getOverrideBuffer(
    cacheKey: string,
    rgba: [number, number, number, number],
    count: number,
  ): { buffer: Uint8Array; uploadedBytes: number } {
    const colorKey = `${rgba[0]},${rgba[1]},${rgba[2]},${rgba[3]}`;
    const existing = this.#cache.get(cacheKey);
    if (existing?.colorKey === colorKey && existing.count === count) {
      return { buffer: existing.buffer, uploadedBytes: 0 };
    }
    const buffer = new Uint8Array(count * 4);
    for (let i = 0; i < count; i++) {
      const base = i * 4;
      buffer[base] = rgba[0];
      buffer[base + 1] = rgba[1];
      buffer[base + 2] = rgba[2];
      buffer[base + 3] = rgba[3];
    }
    this.#cache.set(cacheKey, { colorKey, count, buffer });
    return { buffer, uploadedBytes: buffer.byteLength };
  }

  public getDecodedTexts(
    topic: string,
    batch: TopicGeometryBatch,
    overrideRgba: [number, number, number, number] | undefined,
  ): { items: DecodedTextItem[]; uploadedBytes: number } {
    const colorKey = overrideRgba
      ? `${overrideRgba[0]},${overrideRgba[1]},${overrideRgba[2]},255`
      : "default";
    const existing = this.#textCache.get(topic);
    if (existing?.batchVersion === batch.batchVersion && existing.colorKey === colorKey) {
      return { items: existing.items, uploadedBytes: 0 };
    }

    const { count, startIndices, textBytes, positions, colors, sizes } = batch.texts;
    const items: DecodedTextItem[] = new Array<DecodedTextItem>(count);
    for (let i = 0; i < count; i++) {
      const byteStart = startIndices[i] ?? 0;
      const byteEnd =
        i + 1 < count ? (startIndices[i + 1] ?? textBytes.byteLength) : textBytes.byteLength;
      const text = textDecoder.decode(textBytes.subarray(byteStart, byteEnd));
      const pBase = i * 3;
      const cBase = i * 4;
      items[i] = {
        text,
        position: [positions[pBase] ?? 0, positions[pBase + 1] ?? 0, positions[pBase + 2] ?? 0],
        color: overrideRgba
          ? [overrideRgba[0], overrideRgba[1], overrideRgba[2], 255]
          : [
              colors[cBase] ?? 255,
              colors[cBase + 1] ?? 255,
              colors[cBase + 2] ?? 255,
              colors[cBase + 3] ?? 255,
            ],
        size: sizes[i] ?? 14,
      };
    }

    this.#textCache.set(topic, { batchVersion: batch.batchVersion, colorKey, items });
    return { items, uploadedBytes: overrideRgba ? count * 4 : 0 };
  }

  public deletePrefix(prefix: string): void {
    for (const key of this.#cache.keys()) {
      if (key.startsWith(prefix)) {
        this.#cache.delete(key);
      }
    }
    if (prefix.startsWith("texts:")) {
      this.#textCache.delete(prefix.slice("texts:".length));
    }
  }

  public clear(): void {
    this.#cache.clear();
    this.#textCache.clear();
  }
}

const REFERENCE_GRID_DATA = (() => {
  const halfExtent = 50;
  const step = 5;
  const lines: {
    sourcePosition: [number, number, number];
    targetPosition: [number, number, number];
    color: [number, number, number, number];
  }[] = [];

  for (let v = -halfExtent; v <= halfExtent; v += step) {
    const isAxis = v === 0;
    const color: [number, number, number, number] = isAxis
      ? [110, 120, 140, 150]
      : [85, 92, 108, 70];
    lines.push({
      sourcePosition: [-halfExtent, v, 0],
      targetPosition: [halfExtent, v, 0],
      color,
    });
    lines.push({
      sourcePosition: [v, -halfExtent, 0],
      targetPosition: [v, halfExtent, 0],
      color,
    });
  }
  return lines;
})();

const LAYER_PREFIX_TO_TYPE: Record<string, PickedPrimitiveType> = {
  "cubes:": "cube",
  "wireframes:": "wireframe",
  "paths:": "path",
  "texts:": "text",
};

export function parseLayerId(
  layerId: string,
): { primitiveType: PickedPrimitiveType; topic: string } | undefined {
  for (const [prefix, primitiveType] of Object.entries(LAYER_PREFIX_TO_TYPE)) {
    if (layerId.startsWith(prefix)) {
      return { primitiveType, topic: layerId.slice(prefix.length) };
    }
  }
  return undefined;
}

/**
 * Resolves a deck.gl picking hit `(layerId, index)` against the current frame's geometry batches.
 * - Hidden topics are never pickable.
 * - Boxes, wireframes, trajectories, and texts belonging to the same entity resolve to the same SelectedEntityInfo.
 */
export function resolvePickedEntity(
  layerId: string | undefined,
  pickingIndex: number,
  batches: ReadonlyMap<string, TopicGeometryBatch>,
  config: DeckPanelConfig,
  options?: { allowBenchmarkTopic?: string },
): SelectedEntityInfo | undefined {
  if (layerId == undefined || pickingIndex < 0) {
    return undefined;
  }
  const parsed = parseLayerId(layerId);
  if (!parsed) {
    return undefined;
  }
  const { primitiveType, topic } = parsed;
  const isBench = options?.allowBenchmarkTopic === topic;
  if (!isBench && !isTopicVisible(config, topic)) {
    return undefined;
  }

  const batch = batches.get(topic);
  if (!batch) {
    return undefined;
  }

  let entityIdx: number | undefined;
  switch (primitiveType) {
    case "cube":
      entityIdx = batch.cubes.entityIndices[pickingIndex];
      break;
    case "wireframe":
      entityIdx = batch.wireframes.entityIndices[pickingIndex];
      break;
    case "path":
      entityIdx = batch.paths.entityIndices[pickingIndex];
      break;
    case "text":
      entityIdx = batch.texts.entityIndices[pickingIndex];
      break;
  }

  if (entityIdx == undefined) {
    return undefined;
  }
  const record = batch.entities[entityIdx];
  if (!record) {
    return undefined;
  }

  return {
    topic,
    entityId: record.id,
    frameId: record.frameId,
    timestampNs: record.timestampNs,
    receiveTimeNs: record.receiveTimeNs,
    primitiveType,
    metadata: record.metadata,
  };
}

export type BuildDeckLayersResult = {
  layers: Layer[];
  styleUploadBytes: number;
  totalCubes: number;
  totalPaths: number;
  totalTexts: number;
};

/**
 * Builds batched deck.gl layers with stable IDs per topic & primitive type.
 * Updating one topic does not rebuild unrelated topic batches; hidden topics are omitted
 * completely so hidden primitives are neither rendered nor pickable.
 */
export function buildDeckLayers(params: {
  batches: ReadonlyMap<string, TopicGeometryBatch>;
  config: DeckPanelConfig;
  selectedEntity: SelectedEntityInfo | undefined;
  styleColorCache: StyleColorCache;
  benchmarkTopic?: string;
}): BuildDeckLayersResult {
  const { batches, config, selectedEntity, styleColorCache, benchmarkTopic } = params;
  const layers: Layer[] = [];
  let styleUploadBytes = 0;
  let totalCubes = 0;
  let totalPaths = 0;
  let totalTexts = 0;

  if (config.scene.showGrid !== false) {
    layers.push(
      new LineLayer({
        id: "deck-reference-grid",
        data: REFERENCE_GRID_DATA,
        coordinateSystem: "cartesian",
        pickable: false,
        getSourcePosition: (d) => d.sourcePosition,
        getTargetPosition: (d) => d.targetPosition,
        getColor: (d) => d.color,
        getWidth: 1,
        widthUnits: "pixels",
      }),
    );
  }

  const sortedTopics = Array.from(batches.keys()).sort();
  for (const topic of sortedTopics) {
    const isBench = benchmarkTopic != undefined && topic === benchmarkTopic;
    if (!isBench && !isTopicVisible(config, topic)) {
      continue;
    }
    const batch = batches.get(topic);
    if (!batch) {
      continue;
    }

    const topicConfig = config.topics[topic];
    const overrideRgba = parseRgbaColor(topicConfig?.color);
    const showOutlines = topicConfig?.showOutlines !== false;
    const colorTrigger = topicConfig?.color ?? "default";

    // 1. Oriented 3D Cubes (SimpleMeshLayer with binary instanceModelMatrix)
    if (batch.cubes.count > 0) {
      totalCubes += batch.cubes.count;
      let cubeColorValue = batch.cubes.colors;
      if (overrideRgba) {
        const res = styleColorCache.getOverrideBuffer(
          `cubes:${topic}`,
          overrideRgba,
          batch.cubes.count,
        );
        cubeColorValue = res.buffer;
        styleUploadBytes += res.uploadedBytes;
      }

      layers.push(
        new SimpleMeshLayer({
          id: `cubes:${topic}`,
          coordinateSystem: "cartesian",
          mesh: UNIT_CUBE_MESH,
          material: { ambient: 0.65, diffuse: 0.5, shininess: 16 },
          pickable: true,
          autoHighlight: false,
          data: {
            length: batch.cubes.count,
            attributes: {
              instancePositions: { value: batch.cubes.positions, size: 3 },
              instanceModelMatrix: { value: batch.cubes.modelMatrices, size: 12 },
              instanceColors: { value: cubeColorValue, size: 4, normalized: true },
            },
          },
          updateTriggers: {
            instanceColors: [batch.batchVersion, colorTrigger],
            instancePositions: [batch.batchVersion],
            instanceModelMatrix: [batch.batchVersion],
          },
        }),
      );

      // 1b. Optional Cube Wireframe Outlines (LineLayer with binary source/target)
      if (showOutlines && batch.wireframes.count > 0) {
        let wireColorValue = batch.wireframes.colors;
        if (overrideRgba) {
          const res = styleColorCache.getOverrideBuffer(
            `wireframes:${topic}`,
            [overrideRgba[0], overrideRgba[1], overrideRgba[2], Math.max(overrideRgba[3], 220)],
            batch.wireframes.count,
          );
          wireColorValue = res.buffer;
          styleUploadBytes += res.uploadedBytes;
        }
        layers.push(
          new LineLayer({
            id: `wireframes:${topic}`,
            coordinateSystem: "cartesian",
            pickable: true,
            widthUnits: "pixels",
            getWidth: 1.5,
            data: {
              length: batch.wireframes.count,
              attributes: {
                getSourcePosition: { value: batch.wireframes.sourcePositions, size: 3 },
                getTargetPosition: { value: batch.wireframes.targetPositions, size: 3 },
                getColor: { value: wireColorValue, size: 4, normalized: true },
              },
            },
            updateTriggers: {
              getColor: [batch.batchVersion, colorTrigger],
              getSourcePosition: [batch.batchVersion],
              getTargetPosition: [batch.batchVersion],
            },
          }),
        );
      }
    }

    // 2. Trajectory Polylines (PathLayer with binary startIndices + _pathType "open")
    if (batch.paths.pathCount > 0 && batch.paths.vertexCount > 0) {
      totalPaths += batch.paths.pathCount;
      let pathColorValue = batch.paths.colors;
      if (overrideRgba) {
        const res = styleColorCache.getOverrideBuffer(
          `paths:${topic}`,
          overrideRgba,
          batch.paths.vertexCount,
        );
        pathColorValue = res.buffer;
        styleUploadBytes += res.uploadedBytes;
      }

      layers.push(
        new PathLayer({
          id: `paths:${topic}`,
          coordinateSystem: "cartesian",
          _pathType: "open",
          pickable: true,
          widthUnits: "meters",
          widthMinPixels: 2,
          billboard: false,
          data: {
            length: batch.paths.pathCount,
            startIndices: batch.paths.startIndices,
            attributes: {
              getPath: { value: batch.paths.positions, size: 3 },
              getColor: { value: pathColorValue, size: 4, normalized: true },
              getWidth: { value: batch.paths.widths, size: 1 },
            },
          },
          updateTriggers: {
            getColor: [batch.batchVersion, colorTrigger],
            getPath: [batch.batchVersion],
            getWidth: [batch.batchVersion],
          },
        }),
      );
    }

    // 3. Dynamic ID Text Labels (decoded from Worker UTF-8 binary buffer, cached per batch/style)
    if (batch.texts.count > 0) {
      totalTexts += batch.texts.count;
      const { items: textItems, uploadedBytes } = styleColorCache.getDecodedTexts(
        topic,
        batch,
        overrideRgba,
      );
      styleUploadBytes += uploadedBytes;

      layers.push(
        new TextLayer<DecodedTextItem>({
          id: `texts:${topic}`,
          coordinateSystem: "cartesian",
          pickable: true,
          billboard: true,
          characterSet: "auto",
          sizeUnits: "pixels",
          fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif",
          background: true,
          getBackgroundColor: [16, 18, 24, 180],
          backgroundPadding: [4, 2],
          data: textItems,
          getText: (d) => d.text,
          getPosition: (d) => d.position,
          getColor: (d) => d.color,
          getSize: (d) => d.size,
          updateTriggers: {
            getColor: [batch.batchVersion, colorTrigger],
            getText: [batch.batchVersion],
            getPosition: [batch.batchVersion],
          },
        }),
      );
    }
  }

  // 4. Selected Entity Highlight Overlay (never triggers topic geometry rebuilds)
  if (selectedEntity != undefined) {
    const selBatch = batches.get(selectedEntity.topic);
    const isSelVisible =
      selectedEntity.topic === benchmarkTopic || isTopicVisible(config, selectedEntity.topic);
    if (selBatch && isSelVisible) {
      const entityIdx = selBatch.entities.findIndex((e) => e.id === selectedEntity.entityId);
      if (entityIdx >= 0) {
        const highlightLines: {
          sourcePosition: [number, number, number];
          targetPosition: [number, number, number];
        }[] = [];

        // Highlight all wireframe edges belonging to the selected entity
        for (let i = 0; i < selBatch.wireframes.count; i++) {
          if (selBatch.wireframes.entityIndices[i] === entityIdx) {
            const base = i * 3;
            highlightLines.push({
              sourcePosition: [
                selBatch.wireframes.sourcePositions[base]!,
                selBatch.wireframes.sourcePositions[base + 1]!,
                selBatch.wireframes.sourcePositions[base + 2]!,
              ],
              targetPosition: [
                selBatch.wireframes.targetPositions[base]!,
                selBatch.wireframes.targetPositions[base + 1]!,
                selBatch.wireframes.targetPositions[base + 2]!,
              ],
            });
          }
        }

        if (highlightLines.length > 0) {
          layers.push(
            new LineLayer({
              id: "deck-selected-entity-highlight",
              coordinateSystem: "cartesian",
              pickable: false,
              widthUnits: "pixels",
              getWidth: 3.5,
              getColor: [255, 224, 64, 255],
              data: highlightLines,
              getSourcePosition: (d) => d.sourcePosition,
              getTargetPosition: (d) => d.targetPosition,
            }),
          );
        }
      }
    }
  }

  return {
    layers,
    styleUploadBytes,
    totalCubes,
    totalPaths,
    totalTexts,
  };
}
