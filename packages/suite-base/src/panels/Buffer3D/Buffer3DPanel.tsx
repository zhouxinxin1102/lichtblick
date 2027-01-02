// SPDX-FileCopyrightText: Copyright (C) 2023-2027 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { Time } from "@lichtblick/rostime";
import {
  Immutable,
  SettingsTreeAction,
  SettingsTreeChildren,
  SettingsTreeNodes,
  Subscription,
  Topic,
} from "@lichtblick/suite";
import { BuiltinPanelExtensionContext } from "@lichtblick/suite-base/components/PanelExtensionAdapter";
import { BuiltinRenderState } from "@lichtblick/suite-base/components/PanelExtensionAdapter/types";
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

import { useStyles } from "./Buffer3DPanel.style";
import { createAdDemoSceneUpdates } from "./adPrimitives";
import { BUFFER_3D_DEFAULT_CONFIG, PICK_HOVER_THROTTLE_MS } from "./constants";
import { LiveSceneAdapter, RawSceneUpdateMessage } from "./liveSceneAdapter";
import { Buffer3DRenderer } from "./renderer";
import type {
  Buffer3DConfig,
  EntityMetadata,
  FrameOption,
  PickedEntity,
  SlotKey,
  TopicInfoItem,
} from "./types";

type Props = {
  context: BuiltinPanelExtensionContext;
};

interface HudMetrics {
  fps: number;
  drawCalls: number;
  packMs: number;
  copyMs: number;
  pickMs: number;
  activeCounts: Record<SlotKey, number>;
  tfUpdates: number;
  sceneTopicCount: number;
  tfTopicCount: number;
}

function isTransformSchema(schemaName: string | undefined): boolean {
  if (schemaName == undefined) {
    return false;
  }
  return (
    FRAME_TRANSFORM_DATATYPES.has(schemaName) ||
    FRAME_TRANSFORMS_DATATYPES.has(schemaName) ||
    TF_DATATYPES.has(schemaName) ||
    TRANSFORM_STAMPED_DATATYPES.has(schemaName)
  );
}

function isSceneUpdateSchema(schemaName: string | undefined): boolean {
  return schemaName != undefined && SCENE_UPDATE_DATATYPES.has(schemaName);
}

function findConvertibleSchema(
  convertibleTo: readonly string[] | undefined,
  matcher: (schema: string) => boolean,
): string | undefined {
  if (!convertibleTo) {
    return undefined;
  }
  for (const target of convertibleTo) {
    if (matcher(target)) {
      return target;
    }
  }
  return undefined;
}

function mergeConfig(raw: unknown): Buffer3DConfig {
  const partial = (raw ?? {}) as Partial<Buffer3DConfig>;
  return {
    fixedFrame: typeof partial.fixedFrame === "string" ? partial.fixedFrame : undefined,
    showGrid: partial.showGrid ?? BUFFER_3D_DEFAULT_CONFIG.showGrid,
    showHud: partial.showHud ?? true,
    demoMode: partial.demoMode ?? BUFFER_3D_DEFAULT_CONFIG.demoMode,
    topicVisible: partial.topicVisible ?? {},
    topicHighlight: partial.topicHighlight ?? {},
  };
}

export default function Buffer3DPanel({ context }: Props): React.JSX.Element {
  const { classes } = useStyles();
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<Buffer3DRenderer | undefined>(undefined);
  const adapterRef = useRef<LiveSceneAdapter | undefined>(undefined);
  const currentTimeRef = useRef<Time>({ sec: 0, nsec: 0 });
  const latestPackMsRef = useRef(0);
  const subscribedKeyRef = useRef<string>("");
  const tfTopicsRef = useRef<Set<string>>(new Set());
  const sceneTopicsRef = useRef<Set<string>>(new Set());
  const demoTopicsRef = useRef<string[]>([]);

  const [config, setConfig] = useState<Buffer3DConfig>(() => mergeConfig(context.initialState));
  const configRef = useRef(config);
  configRef.current = config;

  const updateConfig = useCallback(
    (patch: Partial<Buffer3DConfig>) => {
      setConfig((prev) => {
        const next: Buffer3DConfig = { ...prev, ...patch };
        context.saveState(next);
        return next;
      });
    },
    [context],
  );

  const [webglError, setWebglError] = useState<string | undefined>(undefined);
  const [selected, setSelected] = useState<PickedEntity | undefined>(undefined);
  const [hovered, setHovered] = useState<PickedEntity | undefined>(undefined);
  const [inspectedMeta, setInspectedMeta] = useState<EntityMetadata | undefined>(undefined);
  const [topics, setTopics] = useState<readonly Topic[]>([]);
  const [topicInfos, setTopicInfos] = useState<TopicInfoItem[]>([]);
  const [frameOptions, setFrameOptions] = useState<FrameOption[]>([]);
  const [resolvedFixedFrame, setResolvedFixedFrame] = useState<string | undefined>(undefined);

  const [hud, setHud] = useState<HudMetrics>({
    fps: 0,
    drawCalls: 0,
    packMs: 0,
    copyMs: 0,
    pickMs: 0,
    activeCounts: { lines: 0, boxes: 0, arrows: 0, triangles: 0, spheres: 0, cylinders: 0 },
    tfUpdates: 0,
    sceneTopicCount: 0,
    tfTopicCount: 0,
  });

  const dragRef = useRef<{
    active: boolean;
    moved: boolean;
    mode: "orbit" | "pan";
    lastX: number;
    lastY: number;
  }>({
    active: false,
    moved: false,
    mode: "orbit",
    lastX: 0,
    lastY: 0,
  });
  const lastHoverPickRef = useRef(0);

  // Create adapter + WebGL renderer + render loop
  useEffect(() => {
    const canvas = canvasRef.current;
    const root = rootRef.current;
    if (!canvas || !root) {
      return;
    }

    const adapter = new LiveSceneAdapter();
    adapterRef.current = adapter;

    let renderer: Buffer3DRenderer;
    try {
      renderer = new Buffer3DRenderer(canvas);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setWebglError(`WebGL unavailable: ${msg}`);
      return;
    }
    rendererRef.current = renderer;

    const rect = root.getBoundingClientRect();
    renderer.resize(rect.width, rect.height);
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) {
        return;
      }
      renderer.resize(entry.contentRect.width, entry.contentRect.height);
    });
    ro.observe(root);

    let rafId = 0;
    let lastFrameMs = performance.now();
    let hudAccumMs = 0;
    let hudFrames = 0;

    const tick = (nowMs: number): void => {
      rafId = requestAnimationFrame(tick);
      const frameMs = nowMs - lastFrameMs;
      lastFrameMs = nowMs;
      const stats = renderer.render();
      hudAccumMs += frameMs;
      hudFrames += 1;

      if (hudAccumMs >= 250) {
        setHud({
          fps: (hudFrames * 1000) / hudAccumMs,
          drawCalls: stats.drawCalls,
          packMs: latestPackMsRef.current,
          copyMs: stats.copyDurationMs,
          pickMs: stats.pickLatencyMs,
          activeCounts: stats.activeCounts,
          tfUpdates: adapter.getTfUpdateCount(),
          sceneTopicCount: sceneTopicsRef.current.size,
          tfTopicCount: tfTopicsRef.current.size,
        });
        hudAccumMs = 0;
        hudFrames = 0;
      }
    };
    rafId = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      renderer.dispose();
      rendererRef.current = undefined;
      adapterRef.current = undefined;
    };
  }, []);

  // Wire into Lichtblick MessagePipeline via PanelExtensionContext
  useLayoutEffect(() => {
    context.onRender = (renderState: Immutable<BuiltinRenderState>, done) => {
      const adapter = adapterRef.current;
      const renderer = rendererRef.current;

      if (renderState.currentTime) {
        currentTimeRef.current = renderState.currentTime;
      }

      if (renderState.topics) {
        const nextSceneTopics = new Set<string>();
        const nextTfTopics = new Set<string>();
        const subscriptions: Subscription[] = [];

        for (const topic of renderState.topics) {
          if (isSceneUpdateSchema(topic.schemaName)) {
            nextSceneTopics.add(topic.name);
            subscriptions.push({ topic: topic.name });
            continue;
          }
          const sceneConv = findConvertibleSchema(topic.convertibleTo, isSceneUpdateSchema);
          if (sceneConv != undefined) {
            nextSceneTopics.add(topic.name);
            subscriptions.push({ topic: topic.name, convertTo: sceneConv });
            continue;
          }
          if (isTransformSchema(topic.schemaName)) {
            const isStatic = topic.name === "/tf_static" || topic.name === "tf_static";
            nextTfTopics.add(topic.name);
            subscriptions.push({ topic: topic.name, preload: isStatic ? true : undefined });
            continue;
          }
          const tfConv = findConvertibleSchema(topic.convertibleTo, isTransformSchema);
          if (tfConv != undefined) {
            const isStatic = topic.name === "/tf_static" || topic.name === "tf_static";
            nextTfTopics.add(topic.name);
            subscriptions.push({
              topic: topic.name,
              convertTo: tfConv,
              preload: isStatic ? true : undefined,
            });
          }
        }

        const key = subscriptions
          .map((s) => `${s.topic}=>${s.convertTo ?? ""}`)
          .sort()
          .join("|");
        if (key !== subscribedKeyRef.current) {
          subscribedKeyRef.current = key;
          sceneTopicsRef.current = nextSceneTopics;
          tfTopicsRef.current = nextTfTopics;
          setTopics(renderState.topics);
          context.subscribe(subscriptions);
        }
      }

      if (adapter && renderState.didSeek === true) {
        adapter.reset();
        setSelected(undefined);
        setHovered(undefined);
        setInspectedMeta(undefined);
        if (configRef.current.demoMode === true) {
          const demoUpdates = createAdDemoSceneUpdates();
          demoTopicsRef.current = demoUpdates.map((item) => item.topic);
          for (const item of demoUpdates) {
            adapter.addSceneUpdateMessage(
              item.topic,
              item.message,
              currentTimeRef.current,
              "snapshot",
            );
          }
        }
      }

      let dirty = renderState.didSeek === true;
      if (adapter && renderState.currentFrame) {
        for (const event of renderState.currentFrame) {
          if (tfTopicsRef.current.has(event.topic)) {
            adapter.addTransformMessage(event.message, event.receiveTime);
            dirty = true;
          } else if (sceneTopicsRef.current.has(event.topic)) {
            adapter.addSceneUpdateMessage(
              event.topic,
              event.message as RawSceneUpdateMessage,
              event.receiveTime,
              event.sceneUpdateMode,
            );
            dirty = true;
          }
        }
      }

      if (adapter && renderer && dirty) {
        const t0 = performance.now();
        const packets = adapter.packFrame(configRef.current.fixedFrame, currentTimeRef.current);
        latestPackMsRef.current = performance.now() - t0;
        for (const packet of packets) {
          renderer.applyPacket(packet);
          adapter.recycle(packet.slotKey, packet.buffer);
        }

        const infos = adapter.getTopicInfos();
        for (const info of infos) {
          renderer.setTopicMask(info.topicIndex, {
            visible: configRef.current.topicVisible[info.topic] ?? true,
            highlight: configRef.current.topicHighlight[info.topic] ?? false,
          });
        }
        setTopicInfos(infos);
        setFrameOptions(adapter.getFrameOptions());
        setResolvedFixedFrame(adapter.getResolvedFixedFrame(configRef.current.fixedFrame));
      }

      done();
    };

    context.watch("topics");
    context.watch("currentFrame");
    context.watch("currentTime");
    context.watch("didSeek");
  }, [context]);

  // Sync UI config changes to GPU uniforms & DataTexture masks
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer) {
      return;
    }
    renderer.setGridVisible({ visible: config.showGrid });
    for (const info of topicInfos) {
      renderer.setTopicMask(info.topicIndex, {
        visible: config.topicVisible[info.topic] ?? true,
        highlight: config.topicHighlight[info.topic] ?? false,
      });
    }
  }, [config, topicInfos]);

  // Load or unload built-in AD Primitives showcase when demoMode toggles
  useEffect(() => {
    const adapter = adapterRef.current;
    const renderer = rendererRef.current;
    if (!adapter || !renderer) {
      return;
    }
    if (config.demoMode === true) {
      const demoUpdates = createAdDemoSceneUpdates();
      demoTopicsRef.current = demoUpdates.map((item) => item.topic);
      for (const item of demoUpdates) {
        adapter.addSceneUpdateMessage(item.topic, item.message, currentTimeRef.current, "snapshot");
      }
    } else if (demoTopicsRef.current.length > 0) {
      for (const topic of demoTopicsRef.current) {
        adapter.removeTopic(topic);
      }
      demoTopicsRef.current = [];
    } else {
      return;
    }

    const t0 = performance.now();
    const packets = adapter.packFrame(configRef.current.fixedFrame, currentTimeRef.current);
    latestPackMsRef.current = performance.now() - t0;
    for (const packet of packets) {
      renderer.applyPacket(packet);
      adapter.recycle(packet.slotKey, packet.buffer);
    }
    const infos = adapter.getTopicInfos();
    for (const info of infos) {
      renderer.setTopicMask(info.topicIndex, {
        visible: configRef.current.topicVisible[info.topic] ?? true,
        highlight: configRef.current.topicHighlight[info.topic] ?? false,
      });
    }
    setTopicInfos(infos);
    setFrameOptions(adapter.getFrameOptions());
    setResolvedFixedFrame(adapter.getResolvedFixedFrame(configRef.current.fixedFrame));
  }, [config.demoMode]);

  // Re-pack immediately and focus camera on the new coordinate frame when fixedFrame changes
  useEffect(() => {
    const adapter = adapterRef.current;
    const renderer = rendererRef.current;
    if (!adapter || !renderer) {
      return;
    }
    const packets = adapter.packFrame(config.fixedFrame, currentTimeRef.current);
    for (const packet of packets) {
      renderer.applyPacket(packet);
      adapter.recycle(packet.slotKey, packet.buffer);
    }
    setResolvedFixedFrame(adapter.getResolvedFixedFrame(config.fixedFrame));
    renderer.focusFrame();
  }, [config.fixedFrame]);

  useEffect(() => {
    rendererRef.current?.setSelection(selected, hovered);
  }, [selected, hovered]);

  // Settings tree action handler (frame switching, focus/reset camera, grid/HUD/demo, topic visibility/highlight)
  const settingsActionHandler = useCallback(
    (action: SettingsTreeAction) => {
      if (action.action === "perform-node-action") {
        if (action.payload.id === "focus-frame") {
          rendererRef.current?.focusFrame();
        } else if (action.payload.id === "reset-camera") {
          rendererRef.current?.resetCamera();
        }
        return;
      }
      if (action.action !== "update") {
        return;
      }
      const { path, value } = action.payload;
      if (path[0] === "general") {
        if (path[1] === "fixedFrame") {
          updateConfig({
            fixedFrame: typeof value === "string" && value.length > 0 ? value : undefined,
          });
        } else if (path[1] === "showGrid") {
          updateConfig({ showGrid: value !== false });
        } else if (path[1] === "showHud") {
          updateConfig({ showHud: value !== false });
        } else if (path[1] === "demoMode") {
          updateConfig({ demoMode: value === true });
        }
        return;
      }
      if (path[0] === "topics" && path.length === 3) {
        const topicName = path[1]!;
        const field = path[2]!;
        if (field === "visible") {
          updateConfig({
            topicVisible: { ...configRef.current.topicVisible, [topicName]: value === true },
          });
        } else if (field === "highlight") {
          updateConfig({
            topicHighlight: { ...configRef.current.topicHighlight, [topicName]: value === true },
          });
        }
      }
    },
    [updateConfig],
  );

  // Project semantic layers & publish panel settings tree for Panel Settings + SemanticLayersSidebar sync
  useEffect(() => {
    const topicChildren: SettingsTreeChildren = {};
    const sceneTopicNames = new Set<string>();
    for (const topic of topics) {
      if (
        isSceneUpdateSchema(topic.schemaName) ||
        findConvertibleSchema(topic.convertibleTo, isSceneUpdateSchema) != undefined
      ) {
        sceneTopicNames.add(topic.name);
      }
    }
    for (const info of topicInfos) {
      sceneTopicNames.add(info.topic);
    }

    for (const name of Array.from(sceneTopicNames).sort()) {
      topicChildren[name] = {
        label: name,
        icon: "Shapes",
        order: name.toLocaleLowerCase(),
        visible: config.topicVisible[name] ?? true,
        fields: {
          highlight: {
            label: "Highlight",
            input: "boolean",
            value: config.topicHighlight[name] ?? false,
          },
        },
      };
    }

    const displayFrameOptions = [
      { label: `Auto (${resolvedFixedFrame ?? "none"})`, value: "" },
      ...frameOptions.map((item) => ({ label: item.label, value: item.value })),
    ];

    const baseNodes: SettingsTreeNodes = {
      general: {
        label: "General",
        defaultExpansionState: "expanded",
        actions: [
          { type: "action", id: "focus-frame", label: "Focus followed frame" },
          { type: "action", id: "reset-camera", label: "Reset camera" },
        ],
        fields: {
          fixedFrame: {
            label: "Display / Follow frame",
            input: "select",
            value: config.fixedFrame ?? "",
            options: displayFrameOptions,
          },
          showGrid: {
            label: "Show grid & axes",
            input: "boolean",
            value: config.showGrid,
          },
          showHud: {
            label: "Show HUD overlay",
            input: "boolean",
            value: config.showHud !== false,
          },
          demoMode: {
            label: "AD Primitives Demo",
            input: "boolean",
            value: config.demoMode === true,
          },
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
      topics,
      undefined,
      settingsActionHandler,
      (names, { visible }) => {
        const nextVisible = { ...configRef.current.topicVisible };
        for (const name of names) {
          nextVisible[name] = visible;
        }
        updateConfig({ topicVisible: nextVisible });
      },
      () => "topics",
    );

    context.updatePanelSettingsEditor({
      ...projected,
      enableFilter: true,
    });
  }, [
    config.demoMode,
    config.fixedFrame,
    config.showGrid,
    config.showHud,
    config.topicHighlight,
    config.topicVisible,
    context,
    frameOptions,
    resolvedFixedFrame,
    settingsActionHandler,
    topicInfos,
    topics,
    updateConfig,
  ]);

  const handlePointerDown = useCallback((e: React.PointerEvent<HTMLCanvasElement>) => {
    const mode = e.button === 2 || e.button === 1 || e.shiftKey ? "pan" : "orbit";
    dragRef.current = { active: true, moved: false, mode, lastX: e.clientX, lastY: e.clientY };
    e.currentTarget.setPointerCapture(e.pointerId);
  }, []);

  const handlePointerMove = useCallback((e: React.PointerEvent<HTMLCanvasElement>) => {
    const renderer = rendererRef.current;
    const canvas = canvasRef.current;
    if (!renderer || !canvas) {
      return;
    }
    if (dragRef.current.active) {
      const dx = e.clientX - dragRef.current.lastX;
      const dy = e.clientY - dragRef.current.lastY;
      if (Math.abs(dx) + Math.abs(dy) > 2) {
        dragRef.current.moved = true;
      }
      dragRef.current.lastX = e.clientX;
      dragRef.current.lastY = e.clientY;
      if (dragRef.current.mode === "pan") {
        renderer.pan(dx, dy);
      } else {
        renderer.orbit(dx, dy);
      }
      return;
    }
    const now = performance.now();
    if (now - lastHoverPickRef.current < PICK_HOVER_THROTTLE_MS) {
      return;
    }
    lastHoverPickRef.current = now;
    setHovered(renderer.pick(e.clientX, e.clientY, canvas.getBoundingClientRect()));
  }, []);

  const handlePointerUp = useCallback((e: React.PointerEvent<HTMLCanvasElement>) => {
    const wasMoved = dragRef.current.moved;
    dragRef.current.active = false;
    e.currentTarget.releasePointerCapture(e.pointerId);
    if (wasMoved) {
      return;
    }
    const renderer = rendererRef.current;
    const canvas = canvasRef.current;
    const adapter = adapterRef.current;
    if (!renderer || !canvas || !adapter) {
      return;
    }
    const picked = renderer.pick(e.clientX, e.clientY, canvas.getBoundingClientRect());
    setSelected(picked);
    setInspectedMeta(picked ? adapter.inspect(picked.stableId) : undefined);
  }, []);

  const handleWheel = useCallback((e: React.WheelEvent<HTMLCanvasElement>) => {
    rendererRef.current?.zoom(e.deltaY);
  }, []);

  const handleContextMenu = useCallback((e: React.MouseEvent<HTMLCanvasElement>) => {
    e.preventDefault();
  }, []);

  const hasAnyGeometry =
    hud.activeCounts.lines > 0 ||
    hud.activeCounts.boxes > 0 ||
    hud.activeCounts.arrows > 0 ||
    hud.activeCounts.triangles > 0 ||
    hud.activeCounts.spheres > 0 ||
    hud.activeCounts.cylinders > 0;

  return (
    <div ref={rootRef} className={classes.root}>
      <canvas
        ref={canvasRef}
        className={classes.canvas}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onWheel={handleWheel}
        onContextMenu={handleContextMenu}
      />

      {webglError && (
        <div className={classes.errorBox}>
          <div>
            <strong>Buffer 3D</strong>
            <div>{webglError}</div>
          </div>
        </div>
      )}

      {!webglError && (
        <>
          {config.showHud !== false && (
            <div className={classes.hud}>
              <div className={classes.hudTitle}>Buffer 3D (Live SceneUpdate + TF)</div>
              <div>
                FPS: {hud.fps.toFixed(1)} | Draws: {hud.drawCalls}
              </div>
              <div>
                Topics: {hud.sceneTopicCount} scene / {hud.tfTopicCount} tf ({hud.tfUpdates})
              </div>
              <div>
                Pack: {hud.packMs.toFixed(2)}ms | Copy: {hud.copyMs.toFixed(2)}ms
              </div>
              <div>Pick: {hud.pickMs.toFixed(2)}ms</div>
              <div>
                Lines: {hud.activeCounts.lines}v | Tris: {hud.activeCounts.triangles}v
              </div>
              <div>
                Boxes: {hud.activeCounts.boxes} | Arrows: {hud.activeCounts.arrows} | Sph:{" "}
                {hud.activeCounts.spheres} | Cyl: {hud.activeCounts.cylinders}
              </div>
            </div>
          )}

          <div className={classes.controls}>
            <div className={classes.controlRow}>
              <label className={classes.checkboxLabel}>
                <input
                  type="checkbox"
                  checked={config.showGrid}
                  onChange={(e) => {
                    updateConfig({ showGrid: e.target.checked });
                  }}
                />
                Grid
              </label>
              <label
                className={classes.checkboxLabel}
                title="Preview all autonomous driving primitives"
              >
                <input
                  type="checkbox"
                  checked={config.demoMode === true}
                  onChange={(e) => {
                    updateConfig({ demoMode: e.target.checked });
                  }}
                />
                AD Demo
              </label>
              <button
                type="button"
                className={classes.button}
                title="Focus followed coordinate frame origin"
                onClick={() => {
                  rendererRef.current?.focusFrame();
                }}
              >
                Focus
              </button>
              <button
                type="button"
                className={classes.button}
                title="Reset camera angle and distance"
                onClick={() => {
                  rendererRef.current?.resetCamera();
                }}
              >
                Reset
              </button>
            </div>

            <div className={classes.sectionLabel}>Display / Follow Frame</div>
            <select
              className={classes.select}
              value={config.fixedFrame ?? ""}
              onChange={(e) => {
                updateConfig({
                  fixedFrame: e.target.value.length > 0 ? e.target.value : undefined,
                });
              }}
            >
              <option value="">Auto ({resolvedFixedFrame ?? "none"})</option>
              {frameOptions.map((frame) => (
                <option key={frame.value} value={frame.value}>
                  {frame.label}
                </option>
              ))}
            </select>

            <div className={classes.sectionLabel}>SceneUpdate Topics ({topicInfos.length})</div>
            {topicInfos.length === 0 && (
              <div className={classes.emptyHint}>Waiting for SceneUpdate messages...</div>
            )}
            {topicInfos.map((info) => (
              <div key={info.topic} className={classes.nsRow}>
                <label className={classes.checkboxLabel} title={info.topic}>
                  <input
                    type="checkbox"
                    checked={config.topicVisible[info.topic] ?? true}
                    onChange={(e) => {
                      updateConfig({
                        topicVisible: { ...config.topicVisible, [info.topic]: e.target.checked },
                      });
                    }}
                  />
                  <span className={classes.topicName}>
                    {info.topic} ({info.entityCount})
                  </span>
                </label>
                <label className={classes.checkboxLabel}>
                  <input
                    type="checkbox"
                    checked={config.topicHighlight[info.topic] ?? false}
                    onChange={(e) => {
                      updateConfig({
                        topicHighlight: {
                          ...config.topicHighlight,
                          [info.topic]: e.target.checked,
                        },
                      });
                    }}
                  />
                  Hi
                </label>
              </div>
            ))}
          </div>

          {!hasAnyGeometry && (
            <div className={classes.emptyOverlay}>
              {hud.sceneTopicCount === 0
                ? "No SceneUpdate (or convertible) topics in current data source. Enable AD Demo to preview primitives."
                : "Subscribed to live topics — play or seek to render SceneUpdate entities."}
            </div>
          )}

          {selected && inspectedMeta && (
            <div className={classes.inspector}>
              <div className={classes.hudTitle}>Selected Entity</div>
              <div>Topic: {inspectedMeta.topic}</div>
              <div>ID: {inspectedMeta.entityId || "(empty)"}</div>
              <div>Frame: {inspectedMeta.frameId || "(none)"}</div>
              <div>
                Cubes: {inspectedMeta.cubeCount} | Arrows: {inspectedMeta.arrowCount} | Lines:{" "}
                {inspectedMeta.lineCount}
              </div>
              {(inspectedMeta.sphereCount > 0 ||
                inspectedMeta.cylinderCount > 0 ||
                inspectedMeta.triangleCount > 0) && (
                <div>
                  Spheres: {inspectedMeta.sphereCount} | Cyls: {inspectedMeta.cylinderCount} | Tris:{" "}
                  {inspectedMeta.triangleCount}
                </div>
              )}
              {inspectedMeta.metadata.slice(0, 6).map((m) => (
                <div key={`${m.key}=${m.value}`}>
                  {m.key}: {m.value}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
