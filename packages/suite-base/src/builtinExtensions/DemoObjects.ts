// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { LineType, SceneEntity, SceneUpdate } from "@foxglove/schemas";

import { ExtensionModule } from "@lichtblick/suite";

import DemoImageAnnotations from "./DemoImageAnnotations";
import DemoObjectPairs from "./DemoObjectPairs";

type DemoObject = {
  id: string;
  x: number;
  y: number;
  z: number;
  label: string;
  trackId?: string | number;
};
type DemoObjectsMessage = { objects: DemoObject[] };

function makeEntity(object: DemoObject, timestamp: { sec: number; nsec: number }): SceneEntity {
  return {
    id: object.id,
    timestamp,
    frame_id: "map",
    lifetime: { sec: 0, nsec: 0 },
    frame_locked: true,
    metadata: [
      { key: "business_id/target_id", value: object.id },
      ...(object.trackId == undefined
        ? []
        : [{ key: "business_id/track_id", value: String(object.trackId) }]),
    ],
    arrows: [],
    cubes: [],
    spheres: [],
    cylinders: [],
    triangles: [],
    lines: [],
    texts: [],
    models: [],
  };
}

const DemoObjects: ExtensionModule = {
  activate(context) {
    DemoImageAnnotations.activate(context);
    DemoObjectPairs.activate(context);
    for (const source of ["perception", "prediction"]) {
      context.registerMessageConverter<DemoObjectsMessage>({
        fromTopic: `/${source}/objects`,
        fromSchemaName: "demo.Objects",
        toSchemaName: "foxglove.SceneUpdate",
        outputTopicSuffix: "viz/geometry",
        semanticLayer: {
          id: "demo.objects.geometry",
          displayName: { zh: "几何", en: "Geometry" },
          groupPath: [
            {
              id: source,
              displayName: { en: source, zh: source === "perception" ? "感知源" : "预测源" },
            },
            { id: "perception", displayName: { zh: "感知", en: "Perception" } },
            { id: "objects", displayName: { zh: "目标", en: "Objects" } },
          ],
        },
        sceneUpdateMode: "snapshot",
        converter: (message, event, _variables, converterContext): SceneUpdate => ({
          deletions: [],
          entities: message.objects.map((object, index) => {
            converterContext?.addEntitySource?.(object.id, ["objects", index]);
            return {
              ...makeEntity(object, event.receiveTime),
              lines: object.id === "B" ? [{
                type: LineType.LINE_STRIP,
                pose: { position: { x: object.x, y: object.y, z: object.z }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
                points: [{ x: -0.5, y: 0, z: 0 }, { x: 0, y: 0.4, z: 0 }, { x: 0.5, y: 0, z: 0 }],
                thickness: 0.06, scale_invariant: false,
                color: { r: 0.2, g: 0.6, b: 1, a: 1 }, colors: [], indices: [],
              }] : [],
              cubes: object.id === "C" ? [{
                pose: { position: { x: object.x, y: object.y, z: object.z }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
                size: { x: 0.4, y: 0.4, z: 0.4 },
                color: { r: 0.2, g: 0.6, b: 1, a: 1 },
              }] : [],
              spheres: object.id === "B" || object.id === "C" ? [] : [
                {
                  pose: {
                    position: { x: object.x, y: object.y, z: object.z },
                    orientation: { x: 0, y: 0, z: 0, w: 1 },
                  },
                  size: { x: 0.3, y: 0.3, z: 0.3 },
                  color: { r: 0.2, g: 0.6, b: 1, a: 1 },
                },
              ],
            };
          }),
        }),
      });
      context.registerMessageConverter<DemoObjectsMessage>({
        fromTopic: `/${source}/objects`,
        fromSchemaName: "demo.Objects",
        toSchemaName: "foxglove.SceneUpdate",
        outputTopicSuffix: "viz/labels",
        semanticLayer: {
          id: "demo.objects.labels",
          displayName: { zh: "标签", en: "Labels" },
          groupPath: [
            {
              id: source,
              displayName: { en: source, zh: source === "perception" ? "感知源" : "预测源" },
            },
            { id: "debug", displayName: { zh: "调试", en: "Debug" } },
            { id: "labels", displayName: { zh: "标签", en: "Labels" } },
          ],
        },
        converter: (message, event): SceneUpdate => ({
          deletions: [],
          entities: message.objects.map((object) => ({
            ...makeEntity(object, event.receiveTime),
            texts: [
              {
                pose: {
                  position: { x: object.x, y: object.y, z: object.z + 0.4 },
                  orientation: { x: 0, y: 0, z: 0, w: 1 },
                },
                color: { r: 1, g: 1, b: 1, a: 1 },
                font_size: 0.2,
                text: object.label,
                scale_invariant: false,
                billboard: true,
              },
            ],
          })),
        }),
      });
    }
  },
};

export default DemoObjects;
