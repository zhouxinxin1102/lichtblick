// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { MessageEvent } from "@lichtblick/suite";
import {
  collateTopicSchemaConversions,
  convertMessage,
} from "@lichtblick/suite-base/components/PanelExtensionAdapter/messageProcessing";
import { buildContributionPoints } from "@lichtblick/suite-base/providers/helpers/buildContributionPoints";
import ExtensionBuilder from "@lichtblick/suite-base/testing/builders/ExtensionBuilder";

import DemoObjects from "./DemoObjects";

it("registers two real SceneUpdate outputs for a synthetic objects event", () => {
  const registrations = buildContributionPoints(
    ExtensionBuilder.extensionInfo(),
    DemoObjects,
  ).messageConverters;
  expect(registrations.map((converter) => converter.outputTopicSuffix)).toEqual([
    "viz/geometry",
    "viz/labels",
  ]);
  expect(registrations.map((converter) => converter.semanticLayer?.groupPath.map(({ id }) => id))).toEqual([
    ["perception", "objects"],
    ["debug", "labels"],
  ]);
  const event: MessageEvent = {
    topic: "/demo/objects",
    schemaName: "demo.Objects",
    receiveTime: { sec: 1, nsec: 0 },
    sizeInBytes: 0,
    message: {
      objects: [{ id: "one", x: 1, y: 2, z: 0, label: "One", trackId: "007" }],
    },
  };
  const subscriptions = [
    { topic: "/demo/objects/viz/geometry" },
    { topic: "/demo/objects/viz/labels" },
  ];
  const selected = collateTopicSchemaConversions(
    subscriptions,
    [{ name: event.topic, schemaName: event.schemaName }],
    registrations,
  );
  const output: MessageEvent[] = [];
  convertMessage(event, selected.topicSchemaConverters, output);
  expect(output.map((converted) => converted.schemaName)).toEqual([
    "foxglove.SceneUpdate",
    "foxglove.SceneUpdate",
  ]);
  expect(output[0]?.message).toMatchObject({
    entities: [
      {
        id: "one",
        spheres: [expect.any(Object)],
        texts: [],
        metadata: [
          { key: "business_id/target_id", value: "one" },
          { key: "business_id/track_id", value: "007" },
        ],
      },
    ],
  });
  expect(output[1]?.message).toMatchObject({
    entities: [{ id: "one", spheres: [], texts: [{ text: "One" }] }],
  });
  expect(output.map((converted) => converted.originalMessageEvent)).toEqual([event, event]);
  expect(output[0]?.entitySources).toEqual({ one: [{ path: ["objects", 0] }] });
  expect(output[1]?.entitySources).toBeUndefined();
});
