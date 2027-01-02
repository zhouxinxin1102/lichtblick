// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { LineType, SceneUpdate } from "@foxglove/schemas";

import { StyleColorCache, buildDeckLayers, resolvePickedEntity } from "./deckLayers";
import { DeckGeometryEngine } from "./geometryBuilder";
import { DEFAULT_DECK_PANEL_CONFIG, DeckPanelConfig } from "./types";

function buildTestBatch(topic: string) {
  const engine = new DeckGeometryEngine();
  const update: SceneUpdate = {
    deletions: [],
    entities: [
      {
        id: "car-42",
        frame_id: "base_link",
        timestamp: { sec: 5, nsec: 0 },
        lifetime: { sec: 0, nsec: 0 },
        frame_locked: true,
        metadata: [{ key: "plate", value: "XYZ" }],
        arrows: [],
        spheres: [],
        cylinders: [],
        triangles: [],
        models: [],
        cubes: [
          {
            pose: { position: { x: 1, y: 2, z: 1 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
            size: { x: 4, y: 2, z: 1.5 },
            color: { r: 0.1, g: 0.4, b: 0.9, a: 0.8 },
          },
        ],
        lines: [
          {
            type: LineType.LINE_STRIP,
            pose: { position: { x: 0, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
            thickness: 0.15,
            scale_invariant: false,
            points: [
              { x: 1, y: 2, z: 0 },
              { x: 5, y: 2, z: 0 },
            ],
            color: { r: 0, g: 1, b: 0, a: 1 },
            colors: [],
            indices: [],
          },
        ],
        texts: [
          {
            pose: { position: { x: 1, y: 2, z: 2.5 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
            billboard: true,
            font_size: 12,
            scale_invariant: true,
            color: { r: 1, g: 1, b: 1, a: 1 },
            text: "car-42",
          },
        ],
      },
    ],
  };

  engine.applySceneUpdate({
    topic,
    message: update,
    receiveTimeNs: "5000000000",
    sceneUpdateMode: "snapshot",
  });

  return engine.buildTopicBatch({
    topic,
    renderFrameId: "base_link",
    currentTimeNs: 5_000_000_000n,
    generation: 1,
    coalescedCount: 0,
  });
}

describe("deckLayers and picking", () => {
  it("resolves box, wireframe, path, and text picks to the same entity and blocks hidden layers", () => {
    const topic = "/perception/vehicles";
    const batch = buildTestBatch(topic);
    const batches = new Map([[topic, batch]]);
    const visibleConfig: DeckPanelConfig = {
      ...DEFAULT_DECK_PANEL_CONFIG,
      topics: { [topic]: { visible: true } },
    };

    const fromCube = resolvePickedEntity(`cubes:${topic}`, 0, batches, visibleConfig);
    const fromWire = resolvePickedEntity(`wireframes:${topic}`, 5, batches, visibleConfig);
    const fromPath = resolvePickedEntity(`paths:${topic}`, 0, batches, visibleConfig);
    const fromText = resolvePickedEntity(`texts:${topic}`, 0, batches, visibleConfig);

    expect(fromCube?.entityId).toBe("car-42");
    expect(fromWire?.entityId).toBe("car-42");
    expect(fromPath?.entityId).toBe("car-42");
    expect(fromText?.entityId).toBe("car-42");
    expect(fromCube?.topic).toBe(topic);

    // When topic is hidden, it is omitted from layers and cannot be picked
    const hiddenConfig: DeckPanelConfig = {
      ...DEFAULT_DECK_PANEL_CONFIG,
      topics: { [topic]: { visible: false } },
    };
    const hiddenPick = resolvePickedEntity(`cubes:${topic}`, 0, batches, hiddenConfig);
    expect(hiddenPick).toBeUndefined();

    const cache = new StyleColorCache();
    const { layers } = buildDeckLayers({
      batches,
      config: hiddenConfig,
      selectedEntity: undefined,
      styleColorCache: cache,
    });
    expect(layers.some((layer) => layer.id.includes(topic))).toBe(false);
  });

  it("applies color override via StyleColorCache and emits highlight layer for selected entity", () => {
    const topic = "/perception/vehicles";
    const batch = buildTestBatch(topic);
    const batches = new Map([[topic, batch]]);
    const cache = new StyleColorCache();

    const config: DeckPanelConfig = {
      ...DEFAULT_DECK_PANEL_CONFIG,
      topics: { [topic]: { visible: true, color: "#00ff88" } },
    };

    const first = buildDeckLayers({
      batches,
      config,
      selectedEntity: {
        topic,
        entityId: "car-42",
        frameId: "base_link",
        timestampNs: "5000000000",
        receiveTimeNs: "5000000000",
        primitiveType: "cube",
        metadata: [],
      },
      styleColorCache: cache,
    });

    expect(first.styleUploadBytes).toBeGreaterThan(0);
    expect(first.layers.some((l) => l.id === `cubes:${topic}`)).toBe(true);
    expect(first.layers.some((l) => l.id === `paths:${topic}`)).toBe(true);
    expect(first.layers.some((l) => l.id === `texts:${topic}`)).toBe(true);
    expect(first.layers.some((l) => l.id === "deck-selected-entity-highlight")).toBe(true);

    // Second build with same color hits cache (0 extra bytes allocated)
    const second = buildDeckLayers({
      batches,
      config,
      selectedEntity: undefined,
      styleColorCache: cache,
    });
    expect(second.styleUploadBytes).toBe(0);
  });
});
