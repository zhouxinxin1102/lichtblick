// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { ImageAnnotations, PointsAnnotationType } from "@foxglove/schemas";

import { ExtensionModule } from "@lichtblick/suite";

type Detection = {
  id: string;
  trackId?: string;
  confidence?: number;
  bbox?: { x: number; y: number; width: number; height: number };
};

const DemoImageAnnotations: ExtensionModule = {
  activate(context) {
    for (const source of ["perception", "prediction"]) {
      context.registerMessageConverter<{ objects: Detection[] }>({
        fromTopic: `/${source}/objects`,
        fromSchemaName: "demo.Objects",
        toSchemaName: "foxglove.ImageAnnotations",
        outputTopicSuffix: "viz/image",
        semanticLayer: {
          id: "demo.image.annotations",
          displayName: { en: "Image detections", zh: "图片检测" },
          groupPath: [
            {
              id: source,
              displayName: { en: source, zh: source === "perception" ? "感知源" : "预测源" },
            },
          ],
        },
        converter: (message, event, _variables, converterContext): ImageAnnotations => {
          const output: ImageAnnotations = { circles: [], points: [], texts: [] };
          // Deliberately reverse output order to exercise explicit source associations.
          for (let index = message.objects.length - 1; index >= 0; index--) {
            const object = message.objects[index]!;
            const box = object.bbox;
            if (!box) {
              continue;
            }
            const color =
              source === "perception" ? { r: 0, g: 1, b: 0.3, a: 1 } : { r: 1, g: 0.6, b: 0, a: 1 };
            converterContext?.addAnnotationSource?.(
              ["points", output.points.length],
              ["objects", index],
              object.id,
            );
            converterContext?.addAnnotationSource?.(
              ["texts", output.texts.length],
              ["objects", index],
              object.id,
            );
            output.points.push({
              timestamp: event.receiveTime,
              type: PointsAnnotationType.LINE_LOOP,
              points: [
                { x: box.x, y: box.y },
                { x: box.x + box.width, y: box.y },
                { x: box.x + box.width, y: box.y + box.height },
                { x: box.x, y: box.y + box.height },
              ],
              outline_color: color,
              outline_colors: [],
              fill_color: { ...color, a: 0.08 },
              thickness: 3,
            });
            output.texts.push({
              timestamp: event.receiveTime,
              position: { x: box.x, y: box.y - 5 },
              text: `${source} ${object.id} · track ${object.trackId ?? "?"}`,
              font_size: 16,
              text_color: color,
              background_color: { r: 0, g: 0, b: 0, a: 0.8 },
            });
          }
          return output;
        },
      });
    }
  },
};

export default DemoImageAnnotations;
