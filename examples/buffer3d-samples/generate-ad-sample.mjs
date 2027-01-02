#!/usr/bin/env node
// SPDX-FileCopyrightText: Copyright (C) 2023-2027 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

/**
 * Generates an animated Autonomous Driving MCAP sample file covering all Buffer 3D
 * primitives, TF coordinate frames, and semantic-layer topics.
 *
 * Usage:
 *   node examples/buffer3d-samples/generate-ad-sample.mjs
 *   node examples/buffer3d-samples/generate-ad-sample.mjs --out ./my-demo.mcap --duration 15 --fps 10
 */

import { mkdir, open } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import schemas from "@foxglove/schemas/jsonschema.js";
import { McapWriter } from "@mcap/core";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_OUT = path.join(__dirname, "out", "ad-primitives-demo.mcap");

function parseArgs(argv) {
  let outPath = DEFAULT_OUT;
  let durationSec = 10;
  let fps = 10;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--out" && argv[i + 1]) {
      outPath = path.resolve(argv[++i]);
    } else if (arg === "--duration" && argv[i + 1]) {
      durationSec = Math.max(1, Number(argv[++i]) || 10);
    } else if (arg === "--fps" && argv[i + 1]) {
      fps = Math.max(1, Number(argv[++i]) || 10);
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        [
          "Usage: node examples/buffer3d-samples/generate-ad-sample.mjs [options]",
          "",
          "Options:",
          `  --out <path>       Output .mcap file path (default: ${DEFAULT_OUT})`,
          "  --duration <sec>   Recording duration in seconds (default: 10)",
          "  --fps <hz>         Frame rate in Hz (default: 10)",
        ].join("\n"),
      );
      process.exit(0);
    }
  }

  return { outPath, durationSec, fps };
}

function yawToQuat(yaw) {
  return { x: 0, y: 0, z: Math.sin(yaw * 0.5), w: Math.cos(yaw * 0.5) };
}

function toTimestamp(secFloat) {
  const sec = Math.floor(secFloat);
  const nsec = Math.round((secFloat - sec) * 1e9);
  return { sec, nsec };
}

function toLogTimeNs(secFloat) {
  return BigInt(Math.round(secFloat * 1e9));
}

function egoPoseAt(t) {
  const speed = 6.0; // m/s
  const x = t * speed;
  const y = Math.sin(x * 0.045) * 1.4;
  const dyDx = Math.cos(x * 0.045) * 1.4 * 0.045;
  const yaw = Math.atan2(dyDx, 1.0);
  return { x, y, z: 0, yaw, speed };
}

/**
 * 9 autonomous driving lane line styles along a multi-lane avenue in `map` frame.
 */
function buildLaneLineEntities(timestamp) {
  const laneSpecs = [
    {
      id: "lane-curb-left",
      y: 12.5,
      style: "curb",
      thickness: 0.3,
      color: { r: 0.94, g: 0.94, b: 0.96, a: 1 },
    },
    {
      id: "lane-solid-outer-left",
      y: 9.0,
      style: "solid",
      thickness: 0.16,
      color: { r: 0.96, g: 0.98, b: 1.0, a: 1 },
    },
    {
      id: "lane-left-solid-right-dashed",
      y: 5.5,
      style: "left_solid_right_dashed",
      thickness: 0.38,
      color: { r: 1.0, g: 0.82, b: 0.18, a: 1 },
    },
    {
      id: "lane-double-solid-center",
      y: 2.0,
      style: "double_solid",
      thickness: 0.38,
      color: { r: 1.0, g: 0.78, b: 0.12, a: 1 },
    },
    {
      id: "lane-dashed-main",
      y: -1.8,
      style: "dashed",
      thickness: 0.16,
      color: { r: 0.96, g: 0.98, b: 1.0, a: 1 },
    },
    {
      id: "lane-left-dashed-right-solid",
      y: -5.5,
      style: "left_dashed_right_solid",
      thickness: 0.38,
      color: { r: 1.0, g: 0.82, b: 0.18, a: 1 },
    },
    {
      id: "lane-double-dashed",
      y: -9.0,
      style: "double_dashed",
      thickness: 0.38,
      color: { r: 0.94, g: 0.96, b: 1.0, a: 1 },
    },
    {
      id: "lane-fishbone",
      y: -12.5,
      style: "fishbone",
      thickness: 0.44,
      color: { r: 0.96, g: 0.98, b: 1.0, a: 1 },
    },
    {
      id: "lane-short-dashed-guide",
      y: -16.0,
      style: "short_dashed",
      thickness: 0.18,
      color: { r: 0.48, g: 0.88, b: 1.0, a: 0.95 },
    },
  ];

  return laneSpecs.map((spec) => {
    const points = [];
    for (let x = -15; x <= 95; x += 5) {
      points.push({ x, y: spec.y, z: 0.03 });
    }
    return {
      timestamp,
      frame_id: "map",
      id: spec.id,
      lifetime: { sec: 0, nsec: 0 },
      frame_locked: false,
      metadata: [{ key: "line_style", value: spec.style }],
      lines: [
        {
          type: 0,
          pose: { position: { x: 0, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
          thickness: spec.thickness,
          scale_invariant: false,
          points,
          color: spec.color,
          colors: [],
          indices: [],
        },
      ],
    };
  });
}

/**
 * Road-surface markings: crosswalk, diversion hatch, yellow no-parking grid,
 * drivable area polygon, and all 7 guidance arrows.
 */
function buildRoadMarkingEntities(timestamp) {
  const zeroPose = {
    position: { x: 0, y: 0, z: 0 },
    orientation: { x: 0, y: 0, z: 0, w: 1 },
  };

  const arrowTypes = [
    "straight",
    "left",
    "right",
    "straight_left",
    "straight_right",
    "u_turn",
    "left_right",
  ];

  return [
    // Zebra crosswalk
    {
      timestamp,
      frame_id: "map",
      id: "crosswalk-main",
      lifetime: { sec: 0, nsec: 0 },
      frame_locked: false,
      metadata: [{ key: "marking_type", value: "crosswalk" }],
      lines: [
        {
          type: 1,
          pose: zeroPose,
          thickness: 0.12,
          scale_invariant: false,
          points: [
            { x: 26, y: -11, z: 0.02 },
            { x: 26, y: 11, z: 0.02 },
            { x: 31, y: 11, z: 0.02 },
            { x: 31, y: -11, z: 0.02 },
          ],
          color: { r: 0.96, g: 0.98, b: 1.0, a: 0.95 },
          colors: [],
          indices: [],
        },
      ],
    },
    // Second crosswalk further down the road
    {
      timestamp,
      frame_id: "map",
      id: "crosswalk-far",
      lifetime: { sec: 0, nsec: 0 },
      frame_locked: false,
      metadata: [{ key: "marking_type", value: "crosswalk" }],
      lines: [
        {
          type: 1,
          pose: zeroPose,
          thickness: 0.12,
          scale_invariant: false,
          points: [
            { x: 66, y: -11, z: 0.02 },
            { x: 66, y: 11, z: 0.02 },
            { x: 71, y: 11, z: 0.02 },
            { x: 71, y: -11, z: 0.02 },
          ],
          color: { r: 0.96, g: 0.98, b: 1.0, a: 0.95 },
          colors: [],
          indices: [],
        },
      ],
    },
    // Hatched diversion / gore zone
    {
      timestamp,
      frame_id: "map",
      id: "diversion-gore-1",
      lifetime: { sec: 0, nsec: 0 },
      frame_locked: false,
      metadata: [{ key: "marking_type", value: "diversion" }],
      lines: [
        {
          type: 1,
          pose: zeroPose,
          thickness: 0.14,
          scale_invariant: false,
          points: [
            { x: 4, y: -14.5, z: 0.02 },
            { x: 18, y: -14.5, z: 0.02 },
            { x: 14, y: -10.0, z: 0.02 },
            { x: 4, y: -11.0, z: 0.02 },
          ],
          color: { r: 1.0, g: 0.85, b: 0.24, a: 0.92 },
          colors: [],
          indices: [],
        },
      ],
    },
    // Yellow no-parking grid
    {
      timestamp,
      frame_id: "map",
      id: "no-parking-grid-1",
      lifetime: { sec: 0, nsec: 0 },
      frame_locked: false,
      metadata: [{ key: "marking_type", value: "no_parking" }],
      lines: [
        {
          type: 1,
          pose: zeroPose,
          thickness: 0.14,
          scale_invariant: false,
          points: [
            { x: 35, y: -6.5, z: 0.02 },
            { x: 44, y: -6.5, z: 0.02 },
            { x: 44, y: 6.5, z: 0.02 },
            { x: 35, y: 6.5, z: 0.02 },
          ],
          color: { r: 1.0, g: 0.78, b: 0.1, a: 0.88 },
          colors: [],
          indices: [],
        },
      ],
    },
    // Semi-transparent drivable area polygon
    {
      timestamp,
      frame_id: "map",
      id: "drivable-corridor",
      lifetime: { sec: 0, nsec: 0 },
      frame_locked: false,
      metadata: [{ key: "marking_type", value: "drivable_area" }],
      lines: [
        {
          type: 1,
          pose: zeroPose,
          thickness: 0.1,
          scale_invariant: false,
          points: [
            { x: -10, y: -5.2, z: 0.01 },
            { x: 25, y: -5.2, z: 0.01 },
            { x: 25, y: 1.8, z: 0.01 },
            { x: -10, y: 1.8, z: 0.01 },
          ],
          color: { r: 0.16, g: 0.76, b: 0.54, a: 0.24 },
          colors: [],
          indices: [],
        },
      ],
    },
    // All 7 road-surface guidance arrows
    ...arrowTypes.map((arrowType, idx) => ({
      timestamp,
      frame_id: "map",
      id: `road-arrow-${arrowType}`,
      lifetime: { sec: 0, nsec: 0 },
      frame_locked: false,
      metadata: [{ key: "arrow_type", value: arrowType }],
      arrows: [
        {
          pose: {
            position: { x: 4 + idx * 6.5, y: 3.7, z: 0.04 },
            orientation: { x: 0, y: 0, z: 0, w: 1 },
          },
          shaft_length: 3.4,
          shaft_diameter: 0.35,
          head_length: 1.0,
          head_diameter: 1.7,
          color: { r: 0.96, g: 0.98, b: 1.0, a: 0.92 },
        },
      ],
    })),
  ];
}

/**
 * Traffic cones (tapered cylinders) and roadside lamp poles (cylinders).
 */
function buildTrafficFurnitureEntities(timestamp) {
  const cones = Array.from({ length: 12 }, (_, idx) => ({
    timestamp,
    frame_id: "map",
    id: `traffic-cone-${idx}`,
    lifetime: { sec: 0, nsec: 0 },
    frame_locked: false,
    metadata: [{ key: "class", value: "traffic_cone" }],
    cylinders: [
      {
        pose: {
          position: { x: 6 + idx * 3.5, y: 10.6, z: 0.35 },
          orientation: { x: 0, y: 0, z: 0, w: 1 },
        },
        size: { x: 0.44, y: 0.44, z: 0.72 },
        bottom_scale: 1.0,
        top_scale: 0.14,
        color: { r: 1.0, g: 0.42, b: 0.08, a: 0.98 },
      },
    ],
  }));

  const poles = Array.from({ length: 5 }, (_, idx) => ({
    timestamp,
    frame_id: "map",
    id: `roadside-pole-${idx}`,
    lifetime: { sec: 0, nsec: 0 },
    frame_locked: false,
    metadata: [{ key: "class", value: "pole" }],
    cylinders: [
      {
        pose: {
          position: { x: 5 + idx * 20, y: 13.5, z: 2.2 },
          orientation: { x: 0, y: 0, z: 0, w: 1 },
        },
        size: { x: 0.28, y: 0.28, z: 4.4 },
        bottom_scale: 1.0,
        top_scale: 0.78,
        color: { r: 0.65, g: 0.72, b: 0.82, a: 0.95 },
      },
    ],
  }));

  return [...cones, ...poles];
}

/**
 * Ego vehicle (in `base_link`) and surrounding moving traffic agents (in `map`)
 * with edged 3D bounding boxes and 3D shaft+head velocity arrows.
 */
function buildVehicleEntities(timestamp, t) {
  return [
    {
      timestamp,
      frame_id: "base_link",
      id: "ego-vehicle",
      lifetime: { sec: 0, nsec: 0 },
      frame_locked: true,
      metadata: [
        { key: "class", value: "ego" },
        { key: "speed_mps", value: "6.0" },
      ],
      cubes: [
        {
          pose: { position: { x: 0, y: 0, z: 0.8 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
          size: { x: 4.8, y: 2.0, z: 1.55 },
          color: { r: 0.16, g: 0.7, b: 1.0, a: 0.72 },
        },
      ],
      arrows: [
        {
          pose: { position: { x: 2.6, y: 0, z: 0.85 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
          shaft_length: 2.6,
          shaft_diameter: 0.22,
          head_length: 0.8,
          head_diameter: 0.54,
          color: { r: 0.24, g: 1.0, b: 0.64, a: 0.95 },
        },
      ],
    },
    {
      timestamp,
      frame_id: "map",
      id: "npc-sedan-lead",
      lifetime: { sec: 0, nsec: 0 },
      frame_locked: false,
      metadata: [
        { key: "class", value: "car" },
        { key: "track_id", value: "101" },
      ],
      cubes: [
        {
          pose: {
            position: { x: 16 + t * 5.2, y: -3.6, z: 0.78 },
            orientation: { x: 0, y: 0, z: 0, w: 1 },
          },
          size: { x: 4.5, y: 1.9, z: 1.5 },
          color: { r: 0.96, g: 0.72, b: 0.2, a: 0.7 },
        },
      ],
      arrows: [
        {
          pose: {
            position: { x: 18.4 + t * 5.2, y: -3.6, z: 0.82 },
            orientation: { x: 0, y: 0, z: 0, w: 1 },
          },
          shaft_length: 2.2,
          shaft_diameter: 0.2,
          head_length: 0.7,
          head_diameter: 0.48,
          color: { r: 1.0, g: 0.86, b: 0.35, a: 0.95 },
        },
      ],
    },
    {
      timestamp,
      frame_id: "map",
      id: "npc-truck-oncoming",
      lifetime: { sec: 0, nsec: 0 },
      frame_locked: false,
      metadata: [
        { key: "class", value: "truck" },
        { key: "track_id", value: "204" },
      ],
      cubes: [
        {
          pose: {
            position: { x: 75 - t * 4.5, y: 7.2, z: 1.45 },
            orientation: yawToQuat(Math.PI),
          },
          size: { x: 7.8, y: 2.55, z: 2.9 },
          color: { r: 0.98, g: 0.44, b: 0.26, a: 0.68 },
        },
      ],
      arrows: [
        {
          pose: {
            position: { x: 70.8 - t * 4.5, y: 7.2, z: 1.5 },
            orientation: yawToQuat(Math.PI),
          },
          shaft_length: 2.4,
          shaft_diameter: 0.24,
          head_length: 0.75,
          head_diameter: 0.56,
          color: { r: 1.0, g: 0.52, b: 0.38, a: 0.95 },
        },
      ],
    },
  ];
}

/**
 * Planned trajectory ribbon + waypoint spheres in `map` frame ahead of ego.
 */
function buildPlanningEntities(timestamp, t) {
  const pathPoints = [];
  const spheres = [];
  for (let step = 0; step <= 14; step++) {
    const p = egoPoseAt(t + step * 0.28);
    pathPoints.push({ x: p.x, y: p.y, z: 0.14 });
    if (step > 0 && step % 2 === 0) {
      spheres.push({
        pose: {
          position: { x: p.x, y: p.y, z: 0.35 },
          orientation: { x: 0, y: 0, z: 0, w: 1 },
        },
        size: { x: 0.42, y: 0.42, z: 0.42 },
        color: { r: 0.25, g: 0.95, b: 1.0, a: 0.9 },
      });
    }
  }

  return [
    {
      timestamp,
      frame_id: "map",
      id: "planned-path",
      lifetime: { sec: 0, nsec: 0 },
      frame_locked: false,
      metadata: [{ key: "line_style", value: "solid" }],
      lines: [
        {
          type: 0,
          pose: { position: { x: 0, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
          thickness: 0.34,
          scale_invariant: false,
          points: pathPoints,
          color: { r: 0.18, g: 0.92, b: 0.68, a: 0.72 },
          colors: [],
          indices: [],
        },
      ],
      spheres,
    },
  ];
}

/**
 * Dynamic TriangleListPrimitive free-space fan in `base_link` frame.
 */
function buildFreeSpaceEntities(timestamp, t) {
  const sectors = 18;
  const points = [{ x: 2.2, y: 0, z: 0.05 }];
  const indices = [];

  for (let i = 0; i <= sectors; i++) {
    const angle = -0.75 + (1.5 * i) / sectors;
    const radius = 11.5 + Math.sin(angle * 3.0 + t * 1.4) * 1.6;
    points.push({
      x: 2.2 + Math.cos(angle) * radius,
      y: Math.sin(angle) * radius,
      z: 0.05,
    });
    if (i > 0) {
      indices.push(0, i, i + 1);
    }
  }

  return [
    {
      timestamp,
      frame_id: "base_link",
      id: "ego-free-space-fan",
      lifetime: { sec: 0, nsec: 0 },
      frame_locked: true,
      metadata: [{ key: "class", value: "free_space" }],
      triangles: [
        {
          pose: { position: { x: 0, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
          points,
          color: { r: 0.22, g: 0.76, b: 1.0, a: 0.2 },
          colors: [],
          indices,
        },
      ],
    },
  ];
}

async function generateMcap({ outPath, durationSec, fps }) {
  await mkdir(path.dirname(outPath), { recursive: true });
  const fh = await open(outPath, "w");
  let bytesWritten = 0n;

  const writer = new McapWriter({
    writable: {
      position() {
        return bytesWritten;
      },
      async write(buffer) {
        const { bytesWritten: written } = await fh.write(buffer, 0, buffer.byteLength);
        bytesWritten += BigInt(written);
      },
    },
    useStatistics: true,
    useSummaryOffsets: true,
    useChunks: true,
    useChunkIndex: true,
  });

  await writer.start({
    profile: "",
    library: "lichtblick-buffer3d-sample-generator",
  });

  const encoder = new TextEncoder();
  const encodeJson = (obj) => encoder.encode(JSON.stringify(obj));

  const tfSchemaId = await writer.registerSchema({
    name: "foxglove.FrameTransforms",
    encoding: "jsonschema",
    data: encodeJson(schemas.FrameTransforms),
  });
  const sceneSchemaId = await writer.registerSchema({
    name: "foxglove.SceneUpdate",
    encoding: "jsonschema",
    data: encodeJson(schemas.SceneUpdate),
  });

  const registerJsonChannel = (topic, schemaId) =>
    writer.registerChannel({
      topic,
      schemaId,
      messageEncoding: "json",
      metadata: new Map(),
    });

  const tfChan = await registerJsonChannel("/tf", tfSchemaId);
  const laneChan = await registerJsonChannel("/map/lane_lines", sceneSchemaId);
  const markingChan = await registerJsonChannel("/map/road_markings", sceneSchemaId);
  const furnitureChan = await registerJsonChannel("/map/traffic_furniture", sceneSchemaId);
  const vehicleChan = await registerJsonChannel("/perception/vehicles", sceneSchemaId);
  const planningChan = await registerJsonChannel("/planning/trajectory", sceneSchemaId);
  const freeSpaceChan = await registerJsonChannel("/perception/free_space", sceneSchemaId);

  const totalFrames = Math.max(1, Math.round(durationSec * fps));
  const baseEpochSec = 1700000000;
  let seq = 0;

  const writeMsg = async (channelId, timeSec, payload) => {
    const logTime = toLogTimeNs(baseEpochSec + timeSec);
    await writer.addMessage({
      channelId,
      sequence: seq++,
      logTime,
      publishTime: logTime,
      data: encodeJson(payload),
    });
  };

  for (let frame = 0; frame < totalFrames; frame++) {
    const t = frame / fps;
    const ts = toTimestamp(baseEpochSec + t);
    const ego = egoPoseAt(t);

    // 1. TF hierarchy: map -> odom -> base_link -> lidar_top
    await writeMsg(tfChan, t, {
      transforms: [
        {
          timestamp: ts,
          parent_frame_id: "map",
          child_frame_id: "odom",
          translation: { x: 0, y: 0, z: 0 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
        },
        {
          timestamp: ts,
          parent_frame_id: "odom",
          child_frame_id: "base_link",
          translation: { x: ego.x, y: ego.y, z: ego.z },
          rotation: yawToQuat(ego.yaw),
        },
        {
          timestamp: ts,
          parent_frame_id: "base_link",
          child_frame_id: "lidar_top",
          translation: { x: 0.4, y: 0, z: 1.9 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
        },
      ],
    });

    // 2. Publish static HD map layers on frame 0 and periodically every 2s for seek resilience
    if (frame === 0 || frame % (fps * 2) === 0) {
      await writeMsg(laneChan, t, { deletions: [], entities: buildLaneLineEntities(ts) });
      await writeMsg(markingChan, t, { deletions: [], entities: buildRoadMarkingEntities(ts) });
      await writeMsg(furnitureChan, t, {
        deletions: [],
        entities: buildTrafficFurnitureEntities(ts),
      });
    }

    // 3. Dynamic perception, planning & free space every frame
    await writeMsg(vehicleChan, t, { deletions: [], entities: buildVehicleEntities(ts, t) });
    await writeMsg(planningChan, t, { deletions: [], entities: buildPlanningEntities(ts, t) });
    await writeMsg(freeSpaceChan, t, { deletions: [], entities: buildFreeSpaceEntities(ts, t) });
  }

  await writer.end();
  await fh.close();

  console.log(
    `Generated ${outPath} (${(Number(bytesWritten) / 1024).toFixed(1)} KiB, ${totalFrames} frames, ${durationSec}s @ ${fps}Hz)`,
  );
}

const args = parseArgs(process.argv.slice(2));
await generateMcap(args);
