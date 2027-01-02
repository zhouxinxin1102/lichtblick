// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { Deck, OrbitView, PickingInfo } from "@deck.gl/core";
import { Button } from "@mui/material";
import * as _ from "lodash-es";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLatest } from "react-use";
import { DeepPartial } from "ts-essentials";
import { useDebouncedCallback } from "use-debounce";

import { Time, toNanoSec } from "@lichtblick/rostime";
import {
  Immutable,
  MessageEvent,
  SettingsTreeAction,
  SettingsTreeChildren,
  SettingsTreeNodes,
  Subscription,
  Topic,
} from "@lichtblick/suite";
import { AppSetting } from "@lichtblick/suite-base/AppSetting";
import type {
  BuiltinPanelExtensionContext,
  BuiltinRenderState,
} from "@lichtblick/suite-base/components/PanelExtensionAdapter/types";
import { SELECTED_ID_VARIABLE } from "@lichtblick/suite-base/panels/ThreeDeeRender/Renderable";
import {
  FRAME_TRANSFORM_DATATYPES,
  FRAME_TRANSFORMS_DATATYPES,
  SCENE_UPDATE_DATATYPES,
} from "@lichtblick/suite-base/panels/ThreeDeeRender/foxglove";
import {
  TF_DATATYPES,
  TRANSFORM_STAMPED_DATATYPES,
} from "@lichtblick/suite-base/panels/ThreeDeeRender/ros";
import { projectLayers } from "@lichtblick/suite-base/panels/ThreeDeeRender/semanticLayers";
import { topicIsConvertibleToSchema } from "@lichtblick/suite-base/panels/ThreeDeeRender/topicIsConvertibleToSchema";
import ThemeProvider from "@lichtblick/suite-base/theme/ThemeProvider";

import { DeckWorkerClient } from "./DeckWorkerClient";
import { EntityInspectorOverlay } from "./EntityInspectorOverlay";
import { useStyles } from "./ThreeDeeDeck.style";
import { StyleColorCache, buildDeckLayers, resolvePickedEntity } from "./deckLayers";
import {
  DeckPerfSnapshot,
  DeckPerfTracker,
  STATIC_BENCHMARK_TOPIC,
  createStaticBenchmarkBatch,
} from "./perfMetrics";
import {
  DEFAULT_DECK_PANEL_CONFIG,
  DeckOrbitViewState,
  DeckPanelConfig,
  FrameOption,
  SelectedEntityInfo,
  TopicGeometryBatch,
  TopicSourceRecord,
  WorkerSceneUpdateItem,
  WorkerTransformUpdate,
} from "./types";
import {
  applyGroupVisibilityToggle,
  applyTopicColorOverride,
  applyTopicOutlinesToggle,
  applyTopicSelectedIdVariable,
  applyTopicsVisibility,
} from "./visibilityState";

const TRANSFORM_TOPIC_SCHEMAS = new Set<string>([
  ...FRAME_TRANSFORM_DATATYPES,
  ...FRAME_TRANSFORMS_DATATYPES,
  ...TF_DATATYPES,
  ...TRANSFORM_STAMPED_DATATYPES,
]);

export type ThreeDeeDeckProps = {
  context: BuiltinPanelExtensionContext;
};

function mergeInitialConfig(raw: unknown): DeckPanelConfig {
  const partial = raw as DeepPartial<DeckPanelConfig> | undefined;
  return {
    viewState: {
      ...DEFAULT_DECK_PANEL_CONFIG.viewState,
      ...(partial?.viewState as Partial<DeckOrbitViewState> | undefined),
      target:
        Array.isArray(partial?.viewState?.target) && partial.viewState.target.length === 3
          ? [
              Number(partial.viewState.target[0] ?? 0),
              Number(partial.viewState.target[1] ?? 0),
              Number(partial.viewState.target[2] ?? 0),
            ]
          : [...DEFAULT_DECK_PANEL_CONFIG.viewState.target],
    },
    renderFrameId: partial?.renderFrameId,
    scene: {
      ...DEFAULT_DECK_PANEL_CONFIG.scene,
      ...partial?.scene,
    },
    topics: { ...partial?.topics },
    groupSavedVisibility: {
      ...(partial?.groupSavedVisibility as DeckPanelConfig["groupSavedVisibility"] | undefined),
    },
  };
}

export function ThreeDeeDeck(props: Readonly<ThreeDeeDeckProps>): React.JSX.Element {
  const { context } = props;
  const { initialState, saveState } = context;
  const { classes } = useStyles();

  const [config, setConfig] = useState<DeckPanelConfig>(() => mergeInitialConfig(initialState));
  const configRef = useLatest(config);

  const [colorScheme, setColorScheme] = useState<"dark" | "light" | undefined>();
  const [timezone, setTimezone] = useState<string | undefined>();
  const [topics, setTopics] = useState<ReadonlyArray<Topic> | undefined>();
  const [currentTime, setCurrentTime] = useState<Time | undefined>();
  const currentTimeRef = useLatest(currentTime);
  const [currentFrameMessages, setCurrentFrameMessages] = useState<
    ReadonlyArray<MessageEvent> | undefined
  >();
  const [didSeek, setDidSeek] = useState(false);
  const [seekPending, setSeekPending] = useState(false);
  const [dataSourceId, setDataSourceId] = useState<string | undefined>();
  const [renderDone, setRenderDone] = useState<(() => void) | undefined>();

  const [frameOptions, setFrameOptions] = useState<FrameOption[]>([]);
  const [resolvedRenderFrameId, setResolvedRenderFrameId] = useState<string>("");
  const [missingTransformFrames, setMissingTransformFrames] = useState<string[]>([]);
  const [selectedEntity, setSelectedEntity] = useState<SelectedEntityInfo | undefined>();
  const [batchesVersion, setBatchesVersion] = useState(0);
  const [webglError, setWebglError] = useState<string | undefined>();

  const canvasRef = useRef<HTMLCanvasElement | ReactNull>(ReactNull);
  const deckRef = useRef<Deck<OrbitView> | undefined>(undefined);
  const batchesRef = useRef<Map<string, TopicGeometryBatch>>(new Map());
  const sourceRecordsRef = useRef<Map<string, TopicSourceRecord>>(new Map());
  const styleColorCacheRef = useRef<StyleColorCache>(new StyleColorCache());
  const perfTrackerRef = useRef<DeckPerfTracker>(new DeckPerfTracker());
  const [perfSnapshot, setPerfSnapshot] = useState<DeckPerfSnapshot>(() =>
    perfTrackerRef.current.snapshot(),
  );

  // Persist config changes (debounced so rapid camera orbiting doesn't thrash layout state)
  const throttledSave = useDebouncedCallback(
    (nextConfig: DeckPanelConfig) => {
      saveState(nextConfig);
    },
    120,
    { leading: false, trailing: true, maxWait: 1000 },
  );

  useEffect(() => {
    throttledSave(config);
  }, [config, throttledSave]);

  // Worker client lifecycle
  const workerClientRef = useRef<DeckWorkerClient | undefined>(undefined);
  useEffect(() => {
    const client = new DeckWorkerClient({
      onStaleDrop: () => {
        perfTrackerRef.current.recordStaleDrop();
      },
      onError: (msg) => {
        setWebglError(`Worker error: ${msg}`);
      },
      onBatches: (response, meta) => {
        const nowTimeNs = currentTimeRef.current ? toNanoSec(currentTimeRef.current) : 0n;
        let maxClockLagMs = 0;
        let totalCoalesced = meta.coalescedInClient;

        for (const batch of response.batches) {
          batchesRef.current.set(batch.topic, batch);
          totalCoalesced += batch.coalescedCount;
          if (nowTimeNs > 0n) {
            const msgNs = BigInt(batch.messageTimeNs);
            if (msgNs > 0n) {
              const lagMs = Number(nowTimeNs - msgNs) / 1_000_000;
              if (Number.isFinite(lagMs) && lagMs > maxClockLagMs) {
                maxClockLagMs = lagMs;
              }
            }
          }
        }

        const missingSet = new Set<string>();
        for (const batch of batchesRef.current.values()) {
          if (configRef.current.topics[batch.topic]?.visible === true) {
            for (const f of batch.missingTransformFrames) {
              missingSet.add(f);
            }
          }
        }

        setFrameOptions(response.frameOptions);
        setResolvedRenderFrameId(response.resolvedRenderFrameId);
        setMissingTransformFrames(Array.from(missingSet).sort());
        perfTrackerRef.current.recordWorkerResult({
          workerBuildMs: Math.max(0, response.workerCompletedAtMs - response.workerReceivedAtMs),
          roundtripMs: meta.roundtripMs,
          queueDepth: meta.queueDepth,
          coalescedCount: totalCoalesced,
          clockLagMs: maxClockLagMs,
        });
        setBatchesVersion((v) => v + 1);
      },
    });
    workerClientRef.current = client;

    return () => {
      client.dispose();
      workerClientRef.current = undefined;
    };
  }, [configRef, currentTimeRef]);

  // Connect to PanelExtensionAdapter render pipeline
  useLayoutEffect(() => {
    context.onRender = (renderState: Immutable<BuiltinRenderState>, done) => {
      if (renderState.currentTime) {
        setCurrentTime(renderState.currentTime);
      }
      setSeekPending(renderState.seekPending === true);
      setDataSourceId(renderState.dataSourceId);
      if (renderState.didSeek === true) {
        setDidSeek(true);
      }
      setColorScheme(renderState.colorScheme);
      if (renderState.appSettings) {
        const tz = renderState.appSettings.get(AppSetting.TIMEZONE);
        setTimezone(typeof tz === "string" ? tz : undefined);
      }
      setTopics(renderState.topics);
      setCurrentFrameMessages(renderState.currentFrame);
      setRenderDone(() => done);
    };

    context.watch("colorScheme");
    context.watch("currentFrame");
    context.watch("currentTime");
    context.watch("didSeek");
    context.watch("seekPending");
    context.watch("dataSourceId");
    context.watch("topics");
    context.watch("appSettings");
    context.subscribeAppSettings([AppSetting.TIMEZONE]);
  }, [context]);

  // Always invoke done() promptly so slow frames never block other panels
  useEffect(() => {
    if (renderDone) {
      renderDone();
    }
  }, [renderDone]);

  // Reset state cleanly on dataSourceId change
  const prevDataSourceIdRef = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (prevDataSourceIdRef.current !== dataSourceId) {
      prevDataSourceIdRef.current = dataSourceId;
      batchesRef.current.clear();
      sourceRecordsRef.current.clear();
      styleColorCacheRef.current.clear();
      perfTrackerRef.current.reset();
      setSelectedEntity(undefined);
      setMissingTransformFrames([]);
      setFrameOptions([]);
      workerClientRef.current?.bumpGeneration({ clearTransforms: true });
      setBatchesVersion((v) => v + 1);
    }
  }, [dataSourceId]);

  // Handle seek / scrub / backward seek: bump generation so any in-flight stale worker result is discarded
  useEffect(() => {
    if (seekPending) {
      perfTrackerRef.current.markSeekStart();
      workerClientRef.current?.bumpGeneration({ clearTransforms: false });
      return;
    }
    if (didSeek) {
      perfTrackerRef.current.markSeekStart();
      batchesRef.current.clear();
      sourceRecordsRef.current.clear();
      workerClientRef.current?.bumpGeneration({ clearTransforms: false });
      setDidSeek(false);
      setBatchesVersion((v) => v + 1);
    }
  }, [didSeek, seekPending]);

  // Rebuild geometry when renderFrameId changes while paused
  const prevRenderFrameIdRef = useRef<string | undefined>(config.renderFrameId);
  useEffect(() => {
    if (prevRenderFrameIdRef.current === config.renderFrameId) {
      return;
    }
    prevRenderFrameIdRef.current = config.renderFrameId;
    const activeTopics = Array.from(batchesRef.current.keys()).filter(
      (t) => t !== STATIC_BENCHMARK_TOPIC,
    );
    if (activeTopics.length > 0 && workerClientRef.current) {
      const timeNs = currentTimeRef.current ? toNanoSec(currentTimeRef.current).toString() : "0";
      workerClientRef.current.enqueueFrame({
        renderFrameId: config.renderFrameId,
        currentTimeNs: timeNs,
        transforms: [],
        sceneUpdates: [],
        rebuildTopics: activeTopics,
      });
    }
  }, [config.renderFrameId, currentTimeRef]);

  // Subscriptions: subscribe to all native + convertible TF topics and visible SceneUpdate topics
  const prevSubscriptionsRef = useRef<Subscription[]>([]);
  const subscriptions = useMemo<Subscription[]>(() => {
    if (!topics) {
      return [];
    }
    const next: Subscription[] = [];
    for (const topic of topics) {
      if (topicIsConvertibleToSchema(topic, TRANSFORM_TOPIC_SCHEMAS)) {
        const isStatic = topic.name === "/tf_static" || topic.name === "tf_static";
        if (TRANSFORM_TOPIC_SCHEMAS.has(topic.schemaName)) {
          next.push({ topic: topic.name, preload: isStatic ? true : undefined });
        } else {
          const convertTarget = topic.convertibleTo?.find((schema) =>
            TRANSFORM_TOPIC_SCHEMAS.has(schema),
          );
          next.push({
            topic: topic.name,
            preload: isStatic ? true : undefined,
            convertTo: convertTarget ?? "foxglove.FrameTransforms",
          });
        }
        continue;
      }
      if (!topicIsConvertibleToSchema(topic, SCENE_UPDATE_DATATYPES)) {
        continue;
      }
      if (config.topics[topic.name]?.visible !== true) {
        continue;
      }
      if (SCENE_UPDATE_DATATYPES.has(topic.schemaName)) {
        next.push({ topic: topic.name });
      } else {
        const convertTarget = topic.convertibleTo?.find((schema) =>
          SCENE_UPDATE_DATATYPES.has(schema),
        );
        next.push({ topic: topic.name, convertTo: convertTarget ?? "foxglove.SceneUpdate" });
      }
    }
    if (_.isEqual(prevSubscriptionsRef.current, next)) {
      return prevSubscriptionsRef.current;
    }
    prevSubscriptionsRef.current = next;
    return next;
  }, [topics, config.topics]);

  useEffect(() => {
    context.subscribe(subscriptions);
  }, [context, subscriptions]);

  // Forward incoming frame messages to the Worker without mutating shared buffers
  useEffect(() => {
    if (!currentFrameMessages || currentFrameMessages.length === 0 || !workerClientRef.current) {
      return;
    }

    const transforms: WorkerTransformUpdate[] = [];
    const sceneUpdates: WorkerSceneUpdateItem[] = [];

    for (const msg of currentFrameMessages) {
      const receiveTimeNs = toNanoSec(msg.receiveTime).toString();
      if (TRANSFORM_TOPIC_SCHEMAS.has(msg.schemaName)) {
        transforms.push({
          schemaName: msg.schemaName,
          message: msg.message,
          receiveTimeNs,
        });
      } else if (SCENE_UPDATE_DATATYPES.has(msg.schemaName)) {
        sourceRecordsRef.current.set(msg.topic, {
          messageEvent: msg,
          sourceFrame:
            msg.originalMessageEvent || msg.entitySources
              ? {
                  originalMessageEvent: msg.originalMessageEvent,
                  entitySources: msg.entitySources,
                }
              : undefined,
        });
        sceneUpdates.push({
          topic: msg.topic,
          message: msg.message,
          receiveTimeNs,
          sceneUpdateMode: msg.sceneUpdateMode,
        });
      }
    }

    if (transforms.length === 0 && sceneUpdates.length === 0) {
      return;
    }

    const currentTimeNs = currentTimeRef.current
      ? toNanoSec(currentTimeRef.current).toString()
      : (sceneUpdates.at(-1)?.receiveTimeNs ?? transforms.at(-1)?.receiveTimeNs ?? "0");

    const { dispatchCostMs, coalescedCount } = workerClientRef.current.enqueueFrame({
      renderFrameId: configRef.current.renderFrameId,
      currentTimeNs,
      transforms,
      sceneUpdates,
    });

    perfTrackerRef.current.recordIngest(
      dispatchCostMs,
      coalescedCount,
      workerClientRef.current.getQueueDepth(),
    );
  }, [currentFrameMessages, configRef, currentTimeRef]);

  // Static Benchmark Mode (B-group control)
  const staticBenchmarkBatch = useMemo(() => {
    if (config.scene.staticBenchmarkMode !== true) {
      return undefined;
    }
    return createStaticBenchmarkBatch(config.scene.staticBenchmarkEntityCount ?? 500);
  }, [config.scene.staticBenchmarkMode, config.scene.staticBenchmarkEntityCount]);

  // Picking handler
  const handleDeckClick = useCallback(
    (info: PickingInfo) => {
      const effectiveBatches = staticBenchmarkBatch
        ? new Map([[STATIC_BENCHMARK_TOPIC, staticBenchmarkBatch]])
        : batchesRef.current;

      const picked = resolvePickedEntity(
        info.layer?.id,
        info.index,
        effectiveBatches,
        configRef.current,
        {
          allowBenchmarkTopic: staticBenchmarkBatch ? STATIC_BENCHMARK_TOPIC : undefined,
        },
      );

      setSelectedEntity(picked);
      if (picked) {
        const customVar = configRef.current.topics[picked.topic]?.selectedIdVariable;
        if (customVar) {
          context.setVariable(customVar, picked.entityId);
        }
        context.setVariable(SELECTED_ID_VARIABLE, picked.entityId);
      } else {
        context.setVariable(SELECTED_ID_VARIABLE, undefined);
      }
    },
    [configRef, context, staticBenchmarkBatch],
  );

  const orbitView = useMemo(
    () =>
      new OrbitView({
        id: "orbit",
        orbitAxis: "Z",
        orthographic: config.scene.orthographic === true,
        near: 0.1,
        far: 10000,
      }),
    [config.scene.orthographic],
  );
  const orbitViewRef = useLatest(orbitView);

  // Initialize deck.gl Deck instance
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }

    let deck: Deck<OrbitView> | undefined;
    try {
      deck = new Deck<OrbitView>({
        canvas,
        views: orbitViewRef.current,
        viewState: configRef.current.viewState,
        controller: true,
        useDevicePixels: true,
        onError: (error, layer) => {
          const layerInfo = layer ? ` [${layer.id}]` : "";
          setWebglError(`deck.gl error${layerInfo}: ${error.message}`);
        },
        onViewStateChange: ({ viewState }) => {
          const next = viewState as DeckOrbitViewState;
          deck?.setProps({ viewState: next });
          setConfig((prev) => ({
            ...prev,
            viewState: {
              target: next.target,
              zoom: next.zoom,
              rotationX: next.rotationX,
              rotationOrbit: next.rotationOrbit,
              minZoom: prev.viewState.minZoom,
              maxZoom: prev.viewState.maxZoom,
            },
          }));
        },
        onClick: (info) => {
          handleDeckClick(info);
        },
        layers: [],
      });
      deckRef.current = deck;
      setWebglError(undefined);
    } catch (error) {
      setWebglError(error instanceof Error ? error.message : String(error));
    }

    return () => {
      deck?.finalize();
      deckRef.current = undefined;
    };
  }, [configRef, handleDeckClick, orbitViewRef]);

  // Synchronize deck.gl layers, view projection, and camera immediately on any state or batch change
  useEffect(() => {
    const deck = deckRef.current;
    if (!deck) {
      return;
    }

    const startMs = performance.now();
    const effectiveBatches = staticBenchmarkBatch
      ? new Map([[STATIC_BENCHMARK_TOPIC, staticBenchmarkBatch]])
      : batchesRef.current;

    const { layers, styleUploadBytes, totalCubes, totalPaths, totalTexts } = buildDeckLayers({
      batches: effectiveBatches,
      config,
      selectedEntity,
      styleColorCache: styleColorCacheRef.current,
      benchmarkTopic: staticBenchmarkBatch ? STATIC_BENCHMARK_TOPIC : undefined,
    });

    deck.setProps({
      views: orbitView,
      viewState: config.viewState,
      onClick: handleDeckClick,
      layers,
    });

    const deckUpdateMs = performance.now() - startMs;
    perfTrackerRef.current.recordDeckCommit({
      deckUpdateMs,
      styleUploadBytes,
      totalCubes,
      totalPaths,
      totalTexts,
    });

    if (config.scene.enableStats === true) {
      setPerfSnapshot(perfTrackerRef.current.snapshot());
    }
  }, [config, selectedEntity, batchesVersion, staticBenchmarkBatch, handleDeckClick, orbitView]);

  // Keep missing transform warnings accurate when topics are toggled while paused
  useEffect(() => {
    const missing = new Set<string>();
    for (const batch of batchesRef.current.values()) {
      if (config.topics[batch.topic]?.visible === true) {
        for (const f of batch.missingTransformFrames) {
          missing.add(f);
        }
      }
    }
    setMissingTransformFrames(Array.from(missing).sort());
  }, [config.topics, batchesVersion]);

  // Build Settings Tree + project Semantic Layers (with parent-group mute/restore & #59 multi-panel sync)
  const settingsActionHandler = useCallback((action: SettingsTreeAction) => {
    if (action.action !== "update") {
      return;
    }
    const { path, value } = action.payload;

    if (path[0] === "general") {
      const field = path[1];
      if (field === "renderFrameId") {
        setConfig((prev) => ({
          ...prev,
          renderFrameId: typeof value === "string" && value.length > 0 ? value : undefined,
        }));
      } else if (field === "backgroundColor") {
        setConfig((prev) => ({
          ...prev,
          scene: {
            ...prev.scene,
            backgroundColor: typeof value === "string" && value.length > 0 ? value : undefined,
          },
        }));
      } else if (field === "orthographic") {
        setConfig((prev) => ({
          ...prev,
          scene: { ...prev.scene, orthographic: value === true },
        }));
      } else if (field === "showGrid") {
        setConfig((prev) => ({
          ...prev,
          scene: { ...prev.scene, showGrid: value !== false },
        }));
      } else if (field === "enableStats") {
        setConfig((prev) => ({
          ...prev,
          scene: { ...prev.scene, enableStats: value === true },
        }));
      } else if (field === "staticBenchmarkMode") {
        setConfig((prev) => ({
          ...prev,
          scene: { ...prev.scene, staticBenchmarkMode: value === true },
        }));
      } else if (field === "staticBenchmarkEntityCount") {
        setConfig((prev) => ({
          ...prev,
          scene: {
            ...prev.scene,
            staticBenchmarkEntityCount: typeof value === "number" ? value : 500,
          },
        }));
      }
      return;
    }

    if (path[0] === "topics" && path.length === 3) {
      const topicName = path[1]!;
      const field = path[2]!;
      if (field === "visible") {
        setConfig((prev) => applyTopicsVisibility(prev, [topicName], { visible: value === true }));
      } else if (field === "color") {
        styleColorCacheRef.current.deletePrefix(`cubes:${topicName}`);
        styleColorCacheRef.current.deletePrefix(`wireframes:${topicName}`);
        styleColorCacheRef.current.deletePrefix(`paths:${topicName}`);
        styleColorCacheRef.current.deletePrefix(`texts:${topicName}`);
        setConfig((prev) =>
          applyTopicColorOverride(prev, topicName, typeof value === "string" ? value : undefined),
        );
      } else if (field === "showOutlines") {
        setConfig((prev) =>
          applyTopicOutlinesToggle(prev, topicName, { showOutlines: value !== false }),
        );
      } else if (field === "selectedIdVariable") {
        setConfig((prev) =>
          applyTopicSelectedIdVariable(
            prev,
            topicName,
            typeof value === "string" ? value : undefined,
          ),
        );
      }
    }
  }, []);

  useEffect(() => {
    const topicChildren: SettingsTreeChildren = {};
    for (const topic of topics ?? []) {
      if (!topicIsConvertibleToSchema(topic, SCENE_UPDATE_DATATYPES)) {
        continue;
      }
      const topicCfg = config.topics[topic.name];
      topicChildren[topic.name] = {
        label: topic.name,
        icon: "Shapes",
        order: topic.name.toLocaleLowerCase(),
        visible: topicCfg?.visible === true,
        fields: {
          color: {
            label: "Color override",
            input: "rgba",
            value: topicCfg?.color,
            help: "Override primitive color for this topic. Clear to restore default colors.",
          },
          showOutlines: {
            label: "Show outlines",
            input: "boolean",
            value: topicCfg?.showOutlines ?? true,
          },
          selectedIdVariable: {
            label: "Selection Variable",
            input: "string",
            value: topicCfg?.selectedIdVariable,
            placeholder: SELECTED_ID_VARIABLE,
          },
        },
      };
    }

    const displayFrameOptions = [
      { label: `Auto (${resolvedRenderFrameId || "none"})`, value: "" },
      ...frameOptions,
    ];

    const baseNodes: SettingsTreeNodes = {
      general: {
        label: "General",
        defaultExpansionState: "expanded",
        fields: {
          renderFrameId: {
            label: "Display frame",
            input: "select",
            value: config.renderFrameId ?? "",
            options: displayFrameOptions,
          },
          backgroundColor: {
            label: "Background color",
            input: "rgb",
            value: config.scene.backgroundColor,
          },
          orthographic: {
            label: "Orthographic camera",
            input: "boolean",
            value: config.scene.orthographic === true,
          },
          showGrid: {
            label: "Show grid",
            input: "boolean",
            value: config.scene.showGrid !== false,
          },
          enableStats: {
            label: "Show performance stats",
            input: "boolean",
            value: config.scene.enableStats === true,
          },
          staticBenchmarkMode: {
            label: "Static buffer benchmark (B-group)",
            input: "boolean",
            value: config.scene.staticBenchmarkMode === true,
          },
          ...(config.scene.staticBenchmarkMode === true && {
            staticBenchmarkEntityCount: {
              label: "Benchmark entities",
              input: "number",
              min: 10,
              max: 5000,
              step: 50,
              value: config.scene.staticBenchmarkEntityCount ?? 500,
            },
          }),
        },
      },
      topics: {
        label: "Topics",
        enableVisibilityFilter: true,
        defaultExpansionState: "expanded",
        children: topicChildren,
      },
    };

    const projected = projectLayers(
      baseNodes,
      topics ?? [],
      undefined,
      settingsActionHandler,
      (names, options) => {
        if (names.length > 1) {
          const groupKey = [...names].sort().join("|");
          setConfig((prev) => applyGroupVisibilityToggle(prev, groupKey, names, options));
        } else {
          setConfig((prev) => applyTopicsVisibility(prev, names, options));
        }
      },
      () => "topics",
    );

    context.updatePanelSettingsEditor({
      ...projected,
      enableFilter: true,
    });
  }, [
    frameOptions,
    config.renderFrameId,
    config.scene.backgroundColor,
    config.scene.enableStats,
    config.scene.orthographic,
    config.scene.showGrid,
    config.scene.staticBenchmarkEntityCount,
    config.scene.staticBenchmarkMode,
    config.topics,
    context,
    resolvedRenderFrameId,
    settingsActionHandler,
    topics,
  ]);

  const getTopicSourceRecord = useCallback((topic: string) => {
    return sourceRecordsRef.current.get(topic);
  }, []);

  const handleResetCamera = useCallback(() => {
    setConfig((prev) => ({
      ...prev,
      viewState: { ...DEFAULT_DECK_PANEL_CONFIG.viewState },
    }));
  }, []);

  const handleToggleOrthographic = useCallback(() => {
    setConfig((prev) => ({
      ...prev,
      scene: {
        ...prev.scene,
        orthographic: prev.scene.orthographic !== true,
      },
    }));
  }, []);

  return (
    <ThemeProvider isDark={colorScheme === "dark"}>
      <div
        className={classes.root}
        style={
          config.scene.backgroundColor != undefined
            ? { backgroundColor: config.scene.backgroundColor }
            : undefined
        }
      >
        <canvas ref={canvasRef} className={classes.canvas} data-testid="deck-gl-canvas" />

        {webglError != undefined && (
          <div className={classes.topLeftOverlay}>
            <div className={classes.warningCard}>
              WebGL initialization unavailable: {webglError}
            </div>
          </div>
        )}

        <EntityInspectorOverlay
          selectedEntity={selectedEntity}
          onClearSelection={() => {
            setSelectedEntity(undefined);
            context.setVariable(SELECTED_ID_VARIABLE, undefined);
          }}
          getTopicSourceRecord={getTopicSourceRecord}
          missingTransformFrames={missingTransformFrames}
          renderFrameId={resolvedRenderFrameId}
          enableStats={config.scene.enableStats === true}
          perfSnapshot={perfSnapshot}
          timezone={timezone}
          staticBenchmarkMode={config.scene.staticBenchmarkMode === true}
        />

        <div className={classes.cameraControls}>
          <Button
            size="small"
            variant="contained"
            color="inherit"
            onClick={handleToggleOrthographic}
          >
            {config.scene.orthographic === true ? "2D" : "3D"}
          </Button>
          <Button size="small" variant="contained" color="inherit" onClick={handleResetCamera}>
            Reset
          </Button>
        </div>
      </div>
    </ThemeProvider>
  );
}
