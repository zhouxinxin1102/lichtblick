// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { MessageEvent } from "@lichtblick/suite";
import {
  createDataProcessorRuntime,
  resolveProcessorOutputs,
} from "@lichtblick/suite-base/components/PanelExtensionAdapter/dataProcessors";
import { buildContributionPoints } from "@lichtblick/suite-base/providers/helpers/buildContributionPoints";
import ExtensionBuilder from "@lichtblick/suite-base/testing/builders/ExtensionBuilder";
import PlayerBuilder from "@lichtblick/suite-base/testing/builders/PlayerBuilder";

import DemoObjectPairs from "./DemoObjectPairs";

it("joins two latest inputs by ID and clears stale pairs on empty frames and seeks", () => {
  const { dataProcessors } = buildContributionPoints(
    ExtensionBuilder.extensionInfo(),
    DemoObjectPairs,
  );
  const topics = ["/perception/objects", "/prediction/objects"].map((name) => ({
    name,
    schemaName: "demo.Objects",
  }));
  const outputs = resolveProcessorOutputs(topics, dataProcessors, new Map());
  const name = [...outputs.keys()][0]!;
  const runtime = createDataProcessorRuntime();
  const state = (seek = 1) =>
    PlayerBuilder.playerState({
      playerId: "demo",
      activeData: PlayerBuilder.activeData({
        currentTime: { sec: 2, nsec: 0 },
        lastSeekTime: seek,
      }),
    });
  const frame = (
    topic: string,
    objects: { id: string; x: number; y: number; z: number }[],
  ): MessageEvent => ({
    topic,
    schemaName: "demo.Objects",
    receiveTime: { sec: 2, nsec: 0 },
    sizeInBytes: 0,
    message: { objects },
  });
  const step = (messages: MessageEvent[], seek = 1) =>
    runtime(outputs, topics, [{ topic: name }], messages, state(seek));
  const a = { id: "A", x: 1, y: 0, z: 0 };
  const b = { id: "B", x: 2, y: 1, z: 0 };
  const first = step([frame(topics[0]!.name, [a, b])]);
  expect(first.topics[0]?.processorOrigin?.status).toContain("Waiting");
  const joined = step([
    frame(topics[1]!.name, [
      { ...b, y: 6 },
      { ...a, y: 5 },
    ]),
  ]);
  expect(joined.events[0]?.message).toMatchObject({
    entities: [
      { id: "A", lines: [{ points: [a, { ...a, y: 5 }].map(({ x, y, z }) => ({ x, y, z })) }] },
      { id: "B", lines: [{ points: [b, { ...b, y: 6 }].map(({ x, y, z }) => ({ x, y, z })) }] },
    ],
  });
  const update = step([frame(topics[0]!.name, [{ ...a, x: 3 }])]);
  expect(update.events[0]?.message).toMatchObject({
    entities: [
      {
        id: "A",
        lines: [
          {
            points: [
              { x: 3, y: 0, z: 0 },
              { x: 1, y: 5, z: 0 },
            ],
          },
        ],
      },
    ],
  });
  expect(step([frame(topics[1]!.name, [])]).events[0]?.message).toEqual({
    entities: [],
    deletions: [],
  });
  const afterSeek = step([frame(topics[0]!.name, [a])], 2);
  expect(afterSeek.topics[0]?.processorOrigin?.status).toContain("Waiting");
  expect(
    afterSeek.events.every(
      (event) => (event.message as { entities: unknown[] }).entities.length === 0,
    ),
  ).toBe(true);
});
