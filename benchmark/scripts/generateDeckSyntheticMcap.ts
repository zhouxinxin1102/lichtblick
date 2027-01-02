// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

/**
 * Generates a reproducible high-load synthetic MCAP recording for comparing
 * ThreeDeeRender ("3D") vs. ThreeDeeDeck ("3D (deck.gl)").
 *
 * Usage:
 *   yarn ts-node packages/suite-base/src/panels/ThreeDeeDeck/benchmark/generateSyntheticMcap.ts \
 *     --out /tmp/deckgl-synthetic-bench.mcap --duration 15 --vehicles 200 --pedestrians 100
 */

import { LineType, SceneEntity, SceneEntityDeletionType, SceneUpdate } from "@foxglove/schemas";
import {
  FrameTransforms as frameTransformsSchema,
  SceneUpdate as sceneUpdateSchema,
} from "@foxglove/schemas/jsonschema";
import { McapWriter } from "@mcap/core";
import * as fs from "fs";
import * as path from "path";

const textEncoder = new TextEncoder();

class FileWritable {
  #fd: number;
  #position = 0n;

  public constructor(filePath: string) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    this.#fd = fs.openSync(filePath, "w");
  }

  public position(): bigint {
    return this.#position;
  }

  public async write(buffer: Uint8Array): Promise<void> {
    fs.writeSync(this.#fd, buffer);
    this.#position += BigInt(buffer.byteLength);
  }

  public close(): void {
    fs.closeSync(this.#fd);
  }
}

function toTimestamp(timeNs: bigint): { sec: number; nsec: number } {
  const sec = Number(timeNs / 1_000_000_000n);
  const nsec = Number(timeNs % 1_000_000_000n);
  return { sec, nsec };
}

function yawToQuat(yaw: number): { x: number; y: number; z: number; w: number } {
  const half = yaw * 0.5;
  return { x: 0, y: 0, z: Math.sin(half), w: Math.cos(half) };
}

function parseArg(name: string, fallback: string): string {
  const idx = process.argv.indexOf(`--${name}`);
  if (idx >= 0 && process.argv[idx + 1] != undefined) {
    return process.argv[idx + 1]!;
  }
  return fallback;
}

async function main(): Promise<void> {
  const outPath = path.resolve(parseArg("out", "/tmp/deckgl-synthetic-bench.mcap"));
  const durationSec = Number(parseArg("duration", "15"));
  const vehicleCount = Number(parseArg("vehicles", "200"));
  const pedestrianCount = Number(parseArg("pedestrians", "100"));

  const writable = new FileWritable(outPath);
  const writer = new McapWriter({
    writable,
    useChunks: true,
    chunkSize: 1024 * 1024,
  });

  await writer.start({ profile: "foxglove", library: "lichtblick-deckgl-benchmark" });

  const tfSchemaId = await writer.registerSchema({
    name: "foxglove.FrameTransforms",
    encoding: "jsonschema",
    data: textEncoder.encode(JSON.stringify(frameTransformsSchema)),
  });
  const sceneSchemaId = await writer.registerSchema({
    name: "foxglove.SceneUpdate",
    encoding: "jsonschema",
    data: textEncoder.encode(JSON.stringify(sceneUpdateSchema)),
  });

  const tfChannelId = await writer.registerChannel({
    schemaId: tfSchemaId,
    topic: "/tf",
    messageEncoding: "json",
    metadata: new Map(),
  });
  const vehicleChannelId = await writer.registerChannel({
    schemaId: sceneSchemaId,
    topic: "/perception/vehicles",
    messageEncoding: "json",
    metadata: new Map(),
  });
  const pedChannelId = await writer.registerChannel({
    schemaId: sceneSchemaId,
    topic: "/perception/pedestrians",
    messageEncoding: "json",
    metadata: new Map(),
  });
  const obstacleChannelId = await writer.registerChannel({
    schemaId: sceneSchemaId,
    topic: "/perception/obstacles",
    messageEncoding: "json",
    metadata: new Map(),
  });

  const baseTimeNs = 1_700_000_000_000_000_000n;
  const totalTicks = Math.max(1, Math.round(durationSec * 50)); // 50 Hz base clock (20ms step)
  let seq = 0;

  for (let tick = 0; tick < totalTicks; tick++) {
    const tSec = tick * 0.02;
    const nowNs = baseTimeNs + BigInt(tick) * 20_000_000n;
    const stamp = toTimestamp(nowNs);

    // 1. 50 Hz TF transforms: map -> base_link -> lidar_front
    const egoX = tSec * 8.0;
    const egoY = Math.sin(tSec * 0.35) * 3.0;
    const egoYaw = Math.cos(tSec * 0.35) * 0.15;
    const tfMsg = {
      transforms: [
        {
          timestamp: stamp,
          parent_frame_id: "map",
          child_frame_id: "base_link",
          translation: { x: egoX, y: egoY, z: 0 },
          rotation: yawToQuat(egoYaw),
        },
        {
          timestamp: stamp,
          parent_frame_id: "base_link",
          child_frame_id: "lidar_front",
          translation: { x: 1.8, y: 0, z: 1.75 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
        },
      ],
    };
    await writer.addMessage({
      channelId: tfChannelId,
      sequence: seq++,
      logTime: nowNs,
      publishTime: nowNs,
      data: textEncoder.encode(JSON.stringify(tfMsg)),
    });

    // 2. 20 Hz vehicles (every 2.5 ticks -> ticks where (tick * 2) % 5 === 0)
    if (tick % 3 === 0) {
      const isEmptyFrame = tick > 0 && tick % 150 === 0;
      const entities: SceneEntity[] = [];
      if (!isEmptyFrame) {
        const activeCount =
          tick % 90 === 0 ? Math.max(10, Math.floor(vehicleCount * 0.6)) : vehicleCount;
        for (let i = 0; i < activeCount; i++) {
          const lane = (i % 6) - 2.5;
          const speed = 4 + (i % 10);
          const x = ((i * 7 + tSec * speed) % 160) - 40;
          const y = lane * 3.8 + Math.sin(tSec + i * 0.2) * 0.4;
          const yaw = Math.cos(tSec + i * 0.2) * 0.1;

          const points = [];
          for (let p = 0; p < 8; p++) {
            points.push({
              x: x + Math.cos(yaw) * p * 1.5,
              y: y + Math.sin(yaw) * p * 1.5,
              z: 0.25,
            });
          }

          entities.push({
            id: `veh-${i}`,
            frame_id: "base_link",
            timestamp: stamp,
            lifetime: { sec: 0, nsec: 0 },
            frame_locked: true,
            metadata: [
              { key: "class", value: "vehicle" },
              { key: "speed_mps", value: speed.toFixed(1) },
            ],
            arrows: [],
            spheres: [],
            cylinders: [],
            triangles: [],
            models: [],
            cubes: [
              {
                pose: { position: { x, y, z: 0.85 }, orientation: yawToQuat(yaw) },
                size: { x: 4.6, y: 1.95, z: 1.55 },
                color: { r: 0.2, g: 0.65, b: 0.95, a: 0.55 },
              },
            ],
            lines: [
              {
                type: LineType.LINE_STRIP,
                pose: { position: { x: 0, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
                thickness: 0.14,
                scale_invariant: false,
                points,
                color: { r: 0.15, g: 0.92, b: 0.48, a: 0.9 },
                colors: [],
                indices: [],
              },
            ],
            texts: [
              {
                pose: { position: { x, y, z: 2.1 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
                billboard: true,
                font_size: 13,
                scale_invariant: true,
                color: { r: 1, g: 1, b: 1, a: 1 },
                text: `V${i} ${speed.toFixed(0)}m/s`,
              },
            ],
          });
        }
      }

      const vehicleUpdate: SceneUpdate = {
        deletions: [{ timestamp: stamp, type: SceneEntityDeletionType.ALL, id: "" }],
        entities,
      };
      await writer.addMessage({
        channelId: vehicleChannelId,
        sequence: seq++,
        logTime: nowNs,
        publishTime: nowNs,
        data: textEncoder.encode(JSON.stringify(vehicleUpdate)),
      });
    }

    // 3. 10 Hz pedestrians in lidar_front frame (every 5 ticks)
    if (tick % 5 === 0) {
      const entities: SceneEntity[] = [];
      for (let i = 0; i < pedestrianCount; i++) {
        const side = i % 2 === 0 ? 1 : -1;
        const x = ((i * 3.5) % 80) - 20;
        const y = side * (13 + (i % 4) * 1.6) + Math.sin(tSec * 1.5 + i) * 0.6;
        entities.push({
          id: `ped-${i}`,
          frame_id: "lidar_front",
          timestamp: stamp,
          lifetime: { sec: 0, nsec: 0 },
          frame_locked: true,
          metadata: [{ key: "class", value: "pedestrian" }],
          arrows: [],
          spheres: [],
          cylinders: [],
          triangles: [],
          models: [],
          cubes: [
            {
              pose: { position: { x, y, z: -0.9 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
              size: { x: 0.65, y: 0.65, z: 1.75 },
              color: { r: 0.98, g: 0.58, b: 0.18, a: 0.7 },
            },
          ],
          lines: [],
          texts: [
            {
              pose: { position: { x, y, z: 0.2 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
              billboard: true,
              font_size: 11,
              scale_invariant: true,
              color: { r: 1, g: 0.92, b: 0.65, a: 1 },
              text: `P${i}`,
            },
          ],
        });
      }
      const pedUpdate: SceneUpdate = {
        deletions: [{ timestamp: stamp, type: SceneEntityDeletionType.ALL, id: "" }],
        entities,
      };
      await writer.addMessage({
        channelId: pedChannelId,
        sequence: seq++,
        logTime: nowNs,
        publishTime: nowNs,
        data: textEncoder.encode(JSON.stringify(pedUpdate)),
      });
    }

    // 4. 5 Hz incremental obstacles with MATCHING_ID deletions (every 10 ticks)
    if (tick % 10 === 0) {
      const stepIdx = Math.floor(tick / 10);
      const removeId = `obs-${Math.max(0, stepIdx - 5)}`;
      const addId = `obs-${stepIdx}`;
      const obsUpdate: SceneUpdate = {
        deletions:
          stepIdx >= 5
            ? [{ timestamp: stamp, type: SceneEntityDeletionType.MATCHING_ID, id: removeId }]
            : [],
        entities: [
          {
            id: addId,
            frame_id: "map",
            timestamp: stamp,
            lifetime: { sec: 0, nsec: 0 },
            frame_locked: false,
            metadata: [{ key: "class", value: "obstacle" }],
            arrows: [],
            spheres: [],
            cylinders: [],
            triangles: [],
            models: [],
            cubes: [
              {
                pose: {
                  position: { x: egoX + 18, y: ((stepIdx % 3) - 1) * 4, z: 0.5 },
                  orientation: { x: 0, y: 0, z: 0, w: 1 },
                },
                size: { x: 1.2, y: 1.2, z: 1.0 },
                color: { r: 0.9, g: 0.25, b: 0.35, a: 0.8 },
              },
            ],
            lines: [],
            texts: [
              {
                pose: {
                  position: { x: egoX + 18, y: ((stepIdx % 3) - 1) * 4, z: 1.4 },
                  orientation: { x: 0, y: 0, z: 0, w: 1 },
                },
                billboard: true,
                font_size: 12,
                scale_invariant: true,
                color: { r: 1, g: 0.75, b: 0.75, a: 1 },
                text: addId,
              },
            ],
          },
        ],
      };
      await writer.addMessage({
        channelId: obstacleChannelId,
        sequence: seq++,
        logTime: nowNs,
        publishTime: nowNs,
        data: textEncoder.encode(JSON.stringify(obsUpdate)),
      });
    }
  }

  await writer.end();
  writable.close();
  console.log(
    `Generated synthetic benchmark MCAP: ${outPath} (${durationSec}s, ${vehicleCount} vehicles, ${pedestrianCount} pedestrians)`,
  );
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
