// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { MessageEvent } from "@lichtblick/suite";

import { createMessageRangeIterator } from "./messageRangeIterator";

it("routes a derived range through its source and converts only the requested branch", async () => {
  const source: MessageEvent = {
    topic: "/demo/objects",
    schemaName: "demo.Objects",
    message: { objects: [] },
    receiveTime: { sec: 1, nsec: 0 },
    sizeInBytes: 4,
  };
  const geometry = jest.fn(() => ({ entities: ["geometry"] }));
  const labels = jest.fn(() => ({ entities: ["labels"] }));
  async function* raw() {
    yield { type: "message-event" as const, msgEvent: source };
  }
  const { iterable } = createMessageRangeIterator({
    topic: "/demo/objects/viz/labels",
    rawBatchIterator: raw(),
    sortedTopics: [{ name: "/demo/objects", schemaName: "demo.Objects" }],
    messageConverters: [
      {
        fromSchemaName: "demo.Objects",
        toSchemaName: "foxglove.SceneUpdate",
        outputTopicSuffix: "viz/geometry",
        converter: geometry,
      },
      {
        fromSchemaName: "demo.Objects",
        toSchemaName: "foxglove.SceneUpdate",
        outputTopicSuffix: "viz/labels",
        sceneUpdateMode: "snapshot",
        converter: labels,
      },
    ],
  });
  const batches: MessageEvent[][] = [];
  for await (const batch of iterable) {
    batches.push(batch);
  }
  expect(batches.flat().map((event) => event.topic)).toEqual(["/demo/objects/viz/labels"]);
  expect(batches[0]?.[0]?.sceneUpdateMode).toBe("snapshot");
  expect(batches[0]?.[0]?.snapshotSource).toEqual(expect.any(String));
  expect(batches[0]?.[0]?.originalMessageEvent).toBe(source);
  expect(geometry).not.toHaveBeenCalled();
  expect(labels).toHaveBeenCalledTimes(1);
});
