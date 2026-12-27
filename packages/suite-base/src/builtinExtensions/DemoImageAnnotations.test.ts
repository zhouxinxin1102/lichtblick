// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { MessageEvent } from "@lichtblick/suite";
import {
  collateTopicSchemaConversions,
  convertMessage,
} from "@lichtblick/suite-base/components/PanelExtensionAdapter/messageProcessing";
import { buildContributionPoints } from "@lichtblick/suite-base/providers/helpers/buildContributionPoints";
import ExtensionBuilder from "@lichtblick/suite-base/testing/builders/ExtensionBuilder";

import DemoImageAnnotations from "./DemoImageAnnotations";

it("maps reversed boxes and labels to exact original detections and clears empty frames", () => {
  const converters = buildContributionPoints(
    ExtensionBuilder.extensionInfo(),
    DemoImageAnnotations,
  ).messageConverters;
  const source = { name: "/perception/objects", schemaName: "demo.Objects" };
  const selected = collateTopicSchemaConversions(
    [{ topic: source.name + "/viz/image" }],
    [source],
    converters,
  );
  const event: MessageEvent = {
    topic: source.name,
    schemaName: source.schemaName,
    receiveTime: { sec: 1, nsec: 0 },
    sizeInBytes: 0,
    message: {
      objects: [
        { id: "A", trackId: "001", bbox: { x: 50, y: 120, width: 90, height: 65 } },
        { id: "skip" },
        { id: "B", trackId: "002", bbox: { x: 175, y: 190, width: 90, height: 65 } },
      ],
    },
  };
  const output: MessageEvent[] = [];
  convertMessage(event, selected.topicSchemaConverters, output);
  expect(output).toHaveLength(1);
  expect(output[0]?.originalMessageEvent).toBe(event);
  expect(output[0]?.annotationSources).toEqual({
    '["points",0]': [{ path: ["objects", 2], label: "B" }],
    '["texts",0]': [{ path: ["objects", 2], label: "B" }],
    '["points",1]': [{ path: ["objects", 0], label: "A" }],
    '["texts",1]': [{ path: ["objects", 0], label: "A" }],
  });
  expect(output[0]?.message).toMatchObject({
    points: [
      { points: [{ x: 175, y: 190 }, {}, {}, {}] },
      { points: [{ x: 50, y: 120 }, {}, {}, {}] },
    ],
    texts: [{ text: "perception B · track 002" }, { text: "perception A · track 001" }],
  });
  const empty: MessageEvent[] = [];
  convertMessage({ ...event, message: { objects: [] } }, selected.topicSchemaConverters, empty);
  expect(empty[0]?.message).toEqual({ circles: [], points: [], texts: [] });
});
