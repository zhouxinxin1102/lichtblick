// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { LineType, SceneEntity } from "@foxglove/schemas";

import { ExtensionModule, Immutable } from "@lichtblick/suite";

type ObjectPosition = { id: string; x: number; y: number; z: number };
type ObjectsMessage = { objects: ObjectPosition[] };

const DemoObjectPairs: ExtensionModule = {
  activate(context) {
    context.registerDataProcessor({
      id: "object-pairs",
      inputs: {
        perception: { topic: "/perception/objects" },
        prediction: { topic: "/prediction/objects" },
      },
      outputs: {
        connections: {
          semanticLayer: {
            id: "demo.object-pairs",
            displayName: { en: "Matched object connections", zh: "同 ID 目标连线" },
            groupPath: [
              { id: "combined", displayName: { en: "Multi-input demo", zh: "多消息组合" } },
            ],
          },
          requiredInputs: ["perception", "prediction"],
          process: ({ inputs, currentTime }) => {
            const perception = inputs.perception?.message as Immutable<ObjectsMessage> | undefined;
            const prediction = inputs.prediction?.message as Immutable<ObjectsMessage> | undefined;
            const predictions = new Map(prediction?.objects.map((object) => [object.id, object]));
            const entities: SceneEntity[] = [];
            for (const object of perception?.objects ?? []) {
              const predicted = predictions.get(object.id);
              if (!predicted) {
                continue;
              }
              entities.push({
                id: object.id,
                timestamp: currentTime,
                frame_id: "map",
                lifetime: { sec: 0, nsec: 0 },
                frame_locked: true,
                metadata: [{ key: "business_id/target_id", value: object.id }],
                arrows: [],
                cubes: [],
                spheres: [],
                cylinders: [],
                triangles: [],
                texts: [],
                models: [],
                lines: [
                  {
                    type: LineType.LINE_STRIP,
                    pose: {
                      position: { x: 0, y: 0, z: 0 },
                      orientation: { x: 0, y: 0, z: 0, w: 1 },
                    },
                    points: [
                      { x: object.x, y: object.y, z: object.z },
                      { x: predicted.x, y: predicted.y, z: predicted.z },
                    ],
                    thickness: 0.04,
                    scale_invariant: false,
                    color: { r: 0.8, g: 0.2, b: 1, a: 1 },
                    colors: [],
                    indices: [],
                  },
                ],
              });
            }
            return { entities, deletions: [] };
          },
        },
      },
    });
  },
};

export default DemoObjectPairs;
