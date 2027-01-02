// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import type { MessageEvent } from "@lichtblick/suite";
import type { EntitySourceFrame } from "@lichtblick/suite-base/util/entitySources";

export type DeckOrbitViewState = {
  target: [number, number, number];
  zoom: number;
  rotationX: number;
  rotationOrbit: number;
  minZoom?: number;
  maxZoom?: number;
};

export type DeckTopicConfig = {
  visible?: boolean;
  /** Hex or rgba() color string overriding primitive colors for this topic. */
  color?: string;
  showOutlines?: boolean;
  selectedIdVariable?: string;
};

export type DeckSceneConfig = {
  backgroundColor?: string;
  enableStats?: boolean;
  orthographic?: boolean;
  showGrid?: boolean;
  /** Optional synthetic pre-generated static buffer benchmark mode (B-group control). */
  staticBenchmarkMode?: boolean;
  staticBenchmarkEntityCount?: number;
};

export type DeckPanelConfig = {
  viewState: DeckOrbitViewState;
  renderFrameId?: string;
  scene: DeckSceneConfig;
  topics: Record<string, DeckTopicConfig | undefined>;
  /**
   * Saved leaf visibility snapshots per semantic group ID when a parent group is turned off,
   * so re-enabling the parent group restores prior child selections.
   */
  groupSavedVisibility?: Record<string, Record<string, boolean> | undefined>;
};

export const DEFAULT_DECK_VIEW_STATE: DeckOrbitViewState = {
  target: [0, 0, 0],
  zoom: 2.5,
  rotationX: 35,
  rotationOrbit: -45,
  minZoom: -6,
  maxZoom: 14,
};

export type FrameOption = {
  label: string;
  value: string;
};

export const DEFAULT_DECK_PANEL_CONFIG: DeckPanelConfig = {
  viewState: DEFAULT_DECK_VIEW_STATE,
  renderFrameId: undefined,
  scene: {
    backgroundColor: undefined,
    enableStats: false,
    orthographic: false,
    showGrid: true,
    staticBenchmarkMode: false,
    staticBenchmarkEntityCount: 500,
  },
  topics: {},
  groupSavedVisibility: {},
};

export type EntityPickRecord = {
  id: string;
  frameId: string;
  timestampNs: string;
  receiveTimeNs: string;
  metadata: ReadonlyArray<{ key: string; value: string }>;
};

export type CubeBatchData = {
  count: number;
  /** Float32Array of length count * 3 (x, y, z) */
  positions: Float32Array;
  /** Float32Array of length count * 12 (col0, col1, col2, translation=[0,0,0]) */
  modelMatrices: Float32Array;
  /** Uint8Array of length count * 4 (r, g, b, a in 0..255) */
  colors: Uint8Array;
  /** Uint32Array of length count mapping cube instance index -> entities[] index */
  entityIndices: Uint32Array;
};

export type WireframeBatchData = {
  count: number;
  /** Float32Array of length count * 3 */
  sourcePositions: Float32Array;
  /** Float32Array of length count * 3 */
  targetPositions: Float32Array;
  /** Uint8Array of length count * 4 */
  colors: Uint8Array;
  /** Uint32Array of length count mapping line segment index -> entities[] index */
  entityIndices: Uint32Array;
};

export type PathBatchData = {
  /** Number of polylines */
  pathCount: number;
  /** Total number of 3D vertices across all polylines */
  vertexCount: number;
  /** Uint32Array of length pathCount (start vertex index for each path) */
  startIndices: Uint32Array;
  /** Float32Array of length vertexCount * 3 */
  positions: Float32Array;
  /** Uint8Array of length vertexCount * 4 */
  colors: Uint8Array;
  /** Float32Array of length vertexCount */
  widths: Float32Array;
  /** Uint32Array of length pathCount mapping path index -> entities[] index */
  entityIndices: Uint32Array;
};

export type TextBatchData = {
  /** Number of text labels */
  count: number;
  /** Uint32Array of length count (byte offset into textBytes for each label) */
  startIndices: Uint32Array;
  /** UTF-8 encoded concatenated label bytes */
  textBytes: Uint8Array;
  /** Float32Array of length count * 3 */
  positions: Float32Array;
  /** Uint8Array of length count * 4 */
  colors: Uint8Array;
  /** Float32Array of length count */
  sizes: Float32Array;
  /** Uint32Array of length count mapping text index -> entities[] index */
  entityIndices: Uint32Array;
};

export type TopicGeometryBatch = {
  topic: string;
  generation: number;
  batchVersion: number;
  receiveTimeNs: string;
  messageTimeNs: string;
  renderFrameId: string;
  cubes: CubeBatchData;
  wireframes: WireframeBatchData;
  paths: PathBatchData;
  texts: TextBatchData;
  entities: EntityPickRecord[];
  missingTransformFrames: string[];
  availableFrames: string[];
  buildDurationMs: number;
  coalescedCount: number;
};

export type PickedPrimitiveType = "cube" | "wireframe" | "path" | "text";

export type SelectedEntityInfo = {
  topic: string;
  entityId: string;
  frameId: string;
  timestampNs: string;
  receiveTimeNs: string;
  primitiveType: PickedPrimitiveType;
  metadata: ReadonlyArray<{ key: string; value: string }>;
};

export type TopicSourceRecord = {
  messageEvent: MessageEvent;
  sourceFrame?: EntitySourceFrame;
};

// --- Worker Protocol ---

export type WorkerTransformUpdate = {
  schemaName: string;
  message: unknown;
  receiveTimeNs: string;
};

export type WorkerSceneUpdateItem = {
  topic: string;
  message: unknown;
  receiveTimeNs: string;
  sceneUpdateMode?: "incremental" | "snapshot";
};

export type WorkerRequest =
  | {
      type: "processFrame";
      generation: number;
      renderFrameId: string | undefined;
      currentTimeNs: string;
      dispatchedAtMs: number;
      transforms: WorkerTransformUpdate[];
      sceneUpdates: WorkerSceneUpdateItem[];
      /** Topics whose geometry should be rebuilt even without a new SceneUpdate (e.g. TF or renderFrameId changed). */
      rebuildTopics?: string[];
    }
  | {
      type: "clearTopic";
      generation: number;
      topic: string;
    }
  | {
      type: "reset";
      generation: number;
      clearTransforms: boolean;
    };

export type WorkerResponse = {
  type: "batches";
  generation: number;
  dispatchedAtMs: number;
  workerReceivedAtMs: number;
  workerCompletedAtMs: number;
  resolvedRenderFrameId: string;
  availableFrames: string[];
  frameOptions: FrameOption[];
  batches: TopicGeometryBatch[];
};
