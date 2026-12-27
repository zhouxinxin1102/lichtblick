// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { produce } from "immer";
import * as _ from "lodash-es";

import { PanelSettings, VariableValue } from "@lichtblick/suite";
import DemoObjects from "@lichtblick/suite-base/builtinExtensions/DemoObjects";
import { EMPTY_GLOBAL_VARIABLES } from "@lichtblick/suite-base/hooks/useGlobalVariables";
import { RosTime } from "@lichtblick/suite-base/panels/ThreeDeeRender/ros";
import { PlayerPresence } from "@lichtblick/suite-base/players/types";
import { buildContributionPoints } from "@lichtblick/suite-base/providers/helpers/buildContributionPoints";
import ExtensionBuilder from "@lichtblick/suite-base/testing/builders/ExtensionBuilder";
import PlayerBuilder from "@lichtblick/suite-base/testing/builders/PlayerBuilder";
import { BasicBuilder } from "@lichtblick/test-builders";

import { BuilderRenderStateInput, initRenderStateBuilder } from "./renderState";

function makeInitialState(): BuilderRenderStateInput {
  return {
    watchedFields: new Set(["topics", "currentFrame", "allFrames"]),
    playerState: {
      presence: PlayerPresence.INITIALIZING,
      capabilities: [],
      profile: undefined,
      playerId: "test",
      progress: {
        messageCache: {
          startTime: { sec: 0, nsec: 0 },
          blocks: [
            {
              sizeInBytes: 0,
              messagesByTopic: {
                test: [
                  {
                    topic: "test",
                    schemaName: "schema",
                    receiveTime: { sec: 1, nsec: 0 },
                    sizeInBytes: 1,
                    message: { from: "allFrames" },
                  },
                ],
              },
            },
          ],
        },
      },
    },
    appSettings: undefined,
    currentFrame: [
      {
        topic: "test",
        schemaName: "schema",
        receiveTime: { sec: 0, nsec: 0 },
        sizeInBytes: 1,
        message: { from: "currentFrame" },
      },
    ],
    colorScheme: undefined,
    globalVariables: EMPTY_GLOBAL_VARIABLES,
    hoverValue: undefined,
    sharedPanelState: {},
    sortedTopics: [
      { name: "test", schemaName: "schema" },
      { name: "test2", schemaName: "schema2" },
    ],
    sortedServices: ["service1", "service2"],
    subscriptions: [{ topic: "test" }, { topic: "test", convertTo: "otherSchema", preload: true }],
    messageConverters: [
      {
        fromSchemaName: "schema",
        toSchemaName: "otherSchema",
        converter: () => {
          return 1;
        },
      },
      {
        fromSchemaName: "schema",
        toSchemaName: "anotherSchema",
        converter: () => {
          return 2;
        },
      },
    ],
    forceConversion: new Set(),
  };
}
const setup = (inputOverride: Partial<BuilderRenderStateInput> = {}) => {
  const buildRenderState = initRenderStateBuilder();
  const input: BuilderRenderStateInput = {
    appSettings: undefined,
    colorScheme: undefined,
    currentFrame: undefined,
    globalVariables: EMPTY_GLOBAL_VARIABLES,
    hoverValue: undefined,
    playerState: undefined,
    sharedPanelState: {},
    watchedFields: new Set(BasicBuilder.strings()),
    sortedTopics: [],
    subscriptions: [],
    ...inputOverride,
    forceConversion: new Set(),
  };

  return {
    buildRenderState,
    input,
  };
};

describe("derived SceneUpdate render state", () => {
  it("discards a source event after the last branch unsubscribes, but keeps it for branch switches", () => {
    const initial = makeInitialState();
    const converters = [
      {
        fromSchemaName: "schema",
        toSchemaName: "foxglove.SceneUpdate",
        outputTopicSuffix: "viz/geometry",
        sceneUpdateMode: "snapshot" as const,
        converter: (message: unknown) => ({ branch: "geometry", source: message }),
      },
      {
        fromSchemaName: "schema",
        toSchemaName: "foxglove.SceneUpdate",
        outputTopicSuffix: "viz/labels",
        converter: (message: unknown) => ({ branch: "labels", source: message }),
      },
    ];
    const build = initRenderStateBuilder();
    const geometry = { topic: "test/viz/geometry" };
    const labels = { topic: "test/viz/labels" };
    const e1 = initial.currentFrame![0]!;
    const base = { ...initial, messageConverters: converters };
    const first = build({ ...base, subscriptions: [geometry] });
    expect(first?.currentFrame?.[0]?.sceneUpdateMode).toBe("snapshot");
    expect(first?.currentFrame?.[0]?.originalMessageEvent).toBe(e1);

    // Both branches resolve to the same physical topic, so paused switching may replay E1.
    const switched = build({ ...base, currentFrame: undefined, subscriptions: [labels] });
    expect(switched?.currentFrame?.map((message) => message.topic)).toEqual([labels.topic]);
    expect(switched?.currentFrame?.[0]?.originalMessageEvent).toBe(e1);

    build({ ...base, currentFrame: undefined, subscriptions: [{ topic: "test" }] });
    const fromRaw = build({ ...base, currentFrame: undefined, subscriptions: [geometry] });
    expect(fromRaw?.currentFrame?.[0]?.originalMessageEvent).toBe(e1);

    build({ ...base, currentFrame: undefined, subscriptions: [] });
    // An in-flight old frame after unsubscribe must not repopulate the source cache.
    build({ ...base, currentFrame: [e1], subscriptions: [] });
    const resumed = build({ ...base, currentFrame: undefined, subscriptions: [geometry] });
    expect(resumed?.currentFrame).toEqual([]);

    const e2 = { ...e1, receiveTime: { sec: 2, nsec: 0 }, message: { from: "fresh" } };
    const fresh = build({ ...base, currentFrame: [e2], subscriptions: [geometry] });
    expect(fresh?.currentFrame?.map((message) => message.topic)).toEqual([geometry.topic]);
    expect(fresh?.currentFrame?.[0]?.originalMessageEvent).toBe(e2);
    expect(fresh?.currentFrame?.[0]?.message).toEqual({
      branch: "geometry",
      source: e2.message,
    });
  });
  it("discovers both outputs and keeps preloaded history scoped to the subscribed branch", () => {
    const semanticLayer = {
      id: "geometry",
      displayName: { en: "Geometry" },
      groupPath: [{ id: "demo", displayName: { en: "Demo" } }],
    };
    const geometry = jest.fn(() => ({ entities: ["geometry"] }));
    const labels = jest.fn(() => ({ entities: ["labels"] }));
    const initial = makeInitialState();
    const input = {
      ...initial,
      subscriptions: [{ topic: "test" }, { topic: "test/viz/geometry", preload: true }],
      messageConverters: [
        {
          fromSchemaName: "schema",
          toSchemaName: "foxglove.SceneUpdate",
          outputTopicSuffix: "viz/geometry",
          sceneUpdateMode: "snapshot" as const,
          semanticLayer,
          extensionId: "demo",
          converter: geometry,
        },
        {
          fromSchemaName: "schema",
          toSchemaName: "foxglove.SceneUpdate",
          outputTopicSuffix: "viz/labels",
          converter: labels,
        },
      ],
    };
    const build = initRenderStateBuilder();
    const result = build(input);
    expect(result?.topics?.slice(-2)).toEqual([
      {
        name: "test/viz/geometry",
        derivedOrigin: { sourceTopic: "test", sourceSchema: "schema", extensionId: "demo" },
        semanticLayer,
        snapshotSource: expect.any(String),
        schemaName: "foxglove.SceneUpdate",
      },
      {
        name: "test/viz/labels",
        derivedOrigin: { sourceTopic: "test", sourceSchema: "schema" },
        schemaName: "foxglove.SceneUpdate",
      },
    ]);
    expect(result?.currentFrame?.map((message) => message.topic)).toEqual([
      "test",
      "test/viz/geometry",
    ]);
    expect(result?.allFrames?.map((message) => message.topic)).toEqual(["test/viz/geometry"]);
    expect(result?.currentFrame?.[1]?.sceneUpdateMode).toBe("snapshot");
    expect(result?.currentFrame?.[0]?.sceneUpdateMode).toBeUndefined();
    expect(result?.allFrames?.[0]?.sceneUpdateMode).toBe("snapshot");
    expect(result?.currentFrame?.[1]?.snapshotSource).toBe(result?.topics?.at(-2)?.snapshotSource);
    expect(result?.allFrames?.[0]?.snapshotSource).toBe(result?.topics?.at(-2)?.snapshotSource);
    expect(result?.currentFrame?.[1]?.originalMessageEvent).toBe(initial.currentFrame?.[0]);

    const paused = build({
      ...input,
      currentFrame: undefined,
      subscriptions: [{ topic: "test/viz/labels", preload: true }],
    });
    expect(paused?.currentFrame?.map((message) => message.topic)).toEqual(["test/viz/labels"]);
    expect(paused?.allFrames?.map((message) => message.topic)).toEqual(["test/viz/labels"]);
    expect(paused?.currentFrame?.[0]?.sceneUpdateMode).toBeUndefined();
    expect(paused?.currentFrame?.[0]?.originalMessageEvent).toBe(initial.currentFrame?.[0]);
    const source = paused?.topics?.at(-2)?.snapshotSource;
    const replaced = build({
      ...input,
      currentFrame: undefined,
      playerState: { ...initial.playerState!, playerId: "replacement" },
    });
    expect(replaced?.topics?.at(-2)?.snapshotSource).not.toBe(source);
    expect(replaced?.currentFrame).toEqual([]);
  });

  it("preserves snapshot identity for presentation edits and changes it for a new converter", () => {
    const build = initRenderStateBuilder();
    const converter = {
      fromSchemaName: "schema",
      toSchemaName: "foxglove.SceneUpdate",
      outputTopicSuffix: "geometry",
      sceneUpdateMode: "snapshot" as const,
      converter: () => ({ entities: [] }),
    };
    const initial = makeInitialState();
    const input = {
      ...initial,
      sortedTopics: [{ name: "test", schemaName: "schema", aliasedFromName: "/first" }],
      subscriptions: [{ topic: "test/geometry" }],
      messageConverters: [converter],
    };
    const original = build(input)?.topics?.at(-1)?.snapshotSource;
    const renamed = build({
      ...input,
      messageConverters: [
        {
          ...converter,
          semanticLayer: {
            id: "shape",
            displayName: { en: "Renamed" },
            groupPath: [{ id: "new-group", displayName: { en: "New group" } }],
          },
        },
      ],
    });
    expect(renamed?.topics?.at(-1)?.snapshotSource).toBe(original);
    const remapped = build({
      ...input,
      currentFrame: [...(input.currentFrame ?? [])],
      messageConverters: [{ ...converter, converter: () => ({ entities: [] }) }],
    });
    const remappedSource = remapped?.topics?.at(-1)?.snapshotSource;
    expect(remappedSource).not.toBe(original);
    expect(remapped?.currentFrame?.[0]?.snapshotSource).toBe(
      remapped?.topics?.at(-1)?.snapshotSource,
    );
    const realignedAlias = build({
      ...input,
      currentFrame: undefined,
      messageConverters: [{ ...converter }],
      sortedTopics: [{ name: "test", schemaName: "schema", aliasedFromName: "/second" }],
    });
    expect(realignedAlias?.topics?.at(-1)?.snapshotSource).not.toBe(original);
    expect(realignedAlias?.currentFrame).toEqual([]);
  });

  it("does not preload raw, legacy, or sibling history from a derived source read", () => {
    const initial = makeInitialState();
    const state = initRenderStateBuilder()({
      ...initial,
      subscriptions: [
        { topic: "test" },
        { topic: "test", convertTo: "foxglove.SceneUpdate" },
        { topic: "test/viz/geometry", preload: true },
        { topic: "test/viz/labels" },
      ],
      messageConverters: [
        {
          fromSchemaName: "schema",
          toSchemaName: "foxglove.SceneUpdate",
          converter: () => ({ legacy: true }),
        },
        {
          fromSchemaName: "schema",
          toSchemaName: "foxglove.SceneUpdate",
          outputTopicSuffix: "viz/geometry",
          converter: () => ({ geometry: true }),
        },
        {
          fromSchemaName: "schema",
          toSchemaName: "foxglove.SceneUpdate",
          outputTopicSuffix: "viz/labels",
          converter: () => ({ labels: true }),
        },
      ],
    });
    expect(state?.currentFrame?.map((message) => message.topic)).toEqual([
      "test",
      "test",
      "test/viz/geometry",
      "test/viz/labels",
    ]);
    expect(state?.allFrames?.map((message) => message.topic)).toEqual(["test/viz/geometry"]);
  });
});

describe("renderState", () => {
  function makeBlock(topic: string, receiveTime: RosTime): any {
    return {
      topic,
      schemaName: "schema",
      receiveTime,
      sizeInBytes: 1,
      message: { from: "allFrames" },
    };
  }
  it("should include convertibleTo when there are message converters", () => {
    const { buildRenderState, input } = setup();
    _.merge(input, {
      globalVariables: EMPTY_GLOBAL_VARIABLES,
      messageConverters: [
        {
          fromSchemaName: "schema",
          toSchemaName: "more",
          converter: () => {},
        },
      ],
      sortedTopics: [{ name: "test", schemaName: "schema" }],
      watchedFields: new Set(["topics"]),
    });
    const state = buildRenderState(input);

    expect(state).toEqual({
      topics: [{ name: "test", schemaName: "schema", convertibleTo: ["more"] }],
    });
  });

  it("should not include convertibleTo when there are no message converters", () => {
    const { buildRenderState, input } = setup();
    const playerState = PlayerBuilder.playerState();
    _.merge(input, {
      playerState,
      sortedTopics: [{ name: "test", schemaName: "schema" }],
      subscriptions: [BasicBuilder.genericMap],
      watchedFields: new Set(["topics"]),
    });
    const state = buildRenderState(input);

    expect(state).toEqual({
      topics: [{ name: "test", schemaName: "schema" }],
    });
  });

  it("should provide services", () => {
    const { buildRenderState, input } = setup();
    _.merge(input, {
      sortedServices: ["service1", "/namespace/service2"],
      watchedFields: new Set(["services"]),
    });
    const state = buildRenderState(input);

    expect(state).toEqual({
      services: ["service1", "/namespace/service2"],
    });
  });

  it("should provide stable time values", () => {
    const buildRenderState = initRenderStateBuilder();
    const playerState = PlayerBuilder.playerState({
      activeData: PlayerBuilder.activeData(),
    });

    playerState.activeData!.currentTime = { sec: 33, nsec: 1 };
    playerState.activeData!.startTime = { sec: 1, nsec: 1 };
    playerState.activeData!.endTime = { sec: 100, nsec: 1 };

    const initialState: Parameters<typeof buildRenderState>[0] = {
      watchedFields: new Set(["currentTime", "endTime", "previewTime", "startTime"]),
      appSettings: undefined,
      currentFrame: [],
      playerState,
      colorScheme: undefined,
      globalVariables: EMPTY_GLOBAL_VARIABLES,
      hoverValue: {
        value: 2.5,
        componentId: "test",
        type: "PLAYBACK_SECONDS",
      },
      sharedPanelState: {},
      sortedTopics: [{ name: "test", schemaName: "schema" }],
      subscriptions: [{ topic: "test", convertTo: "schema" }],
      sortedServices: [],
      forceConversion: new Set(),
    };
    const firstRenderState = buildRenderState(initialState);
    expect(firstRenderState).toEqual({
      currentTime: { sec: 33, nsec: 1 },
      endTime: { sec: 100, nsec: 1 },
      previewTime: 3.500000001,
      startTime: { sec: 1, nsec: 1 },
    });

    // need to change something to force a new, defined state
    const secondRenderState = buildRenderState({
      ...initialState,
      watchedFields: new Set(["currentTime", "endTime", "startTime", "topics"]),
    });
    expect(secondRenderState).toEqual({
      currentTime: { sec: 33, nsec: 1 },
      endTime: { sec: 100, nsec: 1 },
      startTime: { sec: 1, nsec: 1 },
      previewTime: 3.500000001,
      topics: [{ name: "test", schemaName: "schema" }],
    });
  });

  it("should avoid conversion if the topic schema is already the desired convertTo schema", () => {
    const buildRenderState = initRenderStateBuilder();
    const state = buildRenderState({
      watchedFields: new Set(["topics", "currentFrame"]),
      playerState: undefined,
      appSettings: undefined,
      currentFrame: [
        {
          topic: "test",
          schemaName: "schema",
          receiveTime: { sec: 0, nsec: 0 },
          sizeInBytes: 0,
          message: {},
        },
      ],
      colorScheme: undefined,
      globalVariables: EMPTY_GLOBAL_VARIABLES,
      hoverValue: undefined,
      sharedPanelState: {},
      sortedTopics: [{ name: "test", schemaName: "schema" }],
      subscriptions: [{ topic: "test", convertTo: "schema" }],
      messageConverters: [],
      forceConversion: new Set(),
    });

    expect(state).toEqual({
      topics: [{ name: "test", schemaName: "schema" }],
      currentFrame: [
        {
          topic: "test",
          schemaName: "schema",
          message: {},
          receiveTime: { sec: 0, nsec: 0 },
          sizeInBytes: 0,
        },
      ],
    });
  });

  it("should subscribe to only the specified topic when using convertTo", () => {
    const buildRenderState = initRenderStateBuilder();
    const state = buildRenderState({
      watchedFields: new Set(["topics", "currentFrame"]),
      playerState: undefined,
      appSettings: undefined,
      currentFrame: [
        {
          topic: "another",
          schemaName: "schema",
          receiveTime: { sec: 0, nsec: 0 },
          sizeInBytes: 0,
          message: {},
        },
        {
          topic: "test",
          schemaName: "schema",
          receiveTime: { sec: 0, nsec: 0 },
          sizeInBytes: 1,
          message: {},
        },
      ],
      colorScheme: undefined,
      globalVariables: EMPTY_GLOBAL_VARIABLES,
      hoverValue: undefined,
      sharedPanelState: {},
      sortedTopics: [
        { name: "another", schemaName: "schema" },
        { name: "test", schemaName: "schema" },
      ],
      subscriptions: [{ topic: "test", convertTo: "schema" }],
      messageConverters: [],
      forceConversion: new Set(),
    });

    expect(state).toEqual({
      topics: [
        { name: "another", schemaName: "schema" },
        { name: "test", schemaName: "schema" },
      ],
      currentFrame: [
        {
          topic: "test",
          schemaName: "schema",
          message: {},
          receiveTime: { sec: 0, nsec: 0 },
          sizeInBytes: 1,
        },
      ],
    });
  });

  it("should make allFrames sorted receive time across sorted messagesInTopic", () => {
    const buildRenderState = initRenderStateBuilder();
    const playerState = PlayerBuilder.playerState();
    playerState.progress = {
      messageCache: {
        startTime: { sec: 0, nsec: 0 },
        blocks: [
          {
            sizeInBytes: 0,
            messagesByTopic: {
              test1: [
                makeBlock("test1", { nsec: 0, sec: 1 }),
                makeBlock("test1", { nsec: 0, sec: 3 }),
                makeBlock("test1", { nsec: 0, sec: 5 }),
                makeBlock("test1", { nsec: 0, sec: 6 }),
              ],
              test2: [
                makeBlock("test2", { nsec: 0, sec: 2 }),
                makeBlock("test2", { nsec: 0, sec: 4 }),
                makeBlock("test2", { nsec: 0, sec: 7 }),
                makeBlock("test2", { nsec: 0, sec: 8 }),
              ],
            },
          },
        ],
      },
    };
    const state = buildRenderState({
      watchedFields: new Set(["topics", "allFrames"]),
      playerState,
      appSettings: undefined,
      currentFrame: [],
      colorScheme: undefined,
      globalVariables: EMPTY_GLOBAL_VARIABLES,
      hoverValue: undefined,
      sharedPanelState: {},
      sortedTopics: [
        { name: "test1", schemaName: "schema" },
        { name: "test2", schemaName: "schema" },
      ],
      subscriptions: [
        { topic: "test1", preload: true },
        { topic: "test2", preload: true },
      ],
      messageConverters: [],
      forceConversion: new Set(),
    });

    expect(state).toEqual({
      topics: [
        { name: "test1", schemaName: "schema" },
        { name: "test2", schemaName: "schema" },
      ],
      allFrames: [
        makeBlock("test1", { nsec: 0, sec: 1 }),
        makeBlock("test2", { nsec: 0, sec: 2 }),
        makeBlock("test1", { nsec: 0, sec: 3 }),
        makeBlock("test2", { nsec: 0, sec: 4 }),
        makeBlock("test1", { nsec: 0, sec: 5 }),
        makeBlock("test1", { nsec: 0, sec: 6 }),
        makeBlock("test2", { nsec: 0, sec: 7 }),
        makeBlock("test2", { nsec: 0, sec: 8 }),
      ],
    });
  });

  it("should support subscribing to original and converted schemas", () => {
    const buildRenderState = initRenderStateBuilder();
    const state = buildRenderState({
      watchedFields: new Set(["topics", "currentFrame", "allFrames"]),
      playerState: {
        presence: PlayerPresence.INITIALIZING,
        capabilities: [],
        profile: undefined,
        playerId: "test",
        progress: {
          messageCache: {
            startTime: { sec: 0, nsec: 0 },
            blocks: [
              {
                sizeInBytes: 0,
                messagesByTopic: {
                  test: [
                    {
                      topic: "test",
                      schemaName: "schema",
                      receiveTime: { sec: 1, nsec: 0 },
                      sizeInBytes: 1,
                      message: { from: "allFrames" },
                    },
                  ],
                },
              },
            ],
          },
        },
      },
      appSettings: undefined,
      currentFrame: [
        {
          topic: "test",
          schemaName: "schema",
          receiveTime: { sec: 0, nsec: 0 },
          sizeInBytes: 1,
          message: { from: "currentFrame" },
        },
      ],
      colorScheme: undefined,
      globalVariables: EMPTY_GLOBAL_VARIABLES,
      hoverValue: undefined,
      sharedPanelState: {},
      sortedTopics: [{ name: "test", schemaName: "schema" }],
      subscriptions: [
        { topic: "test" },
        { topic: "test", convertTo: "otherSchema", preload: true },
      ],
      messageConverters: [
        {
          fromSchemaName: "schema",
          toSchemaName: "otherSchema",
          converter: () => {
            return 1;
          },
        },
      ],
      forceConversion: new Set(),
    });

    expect(state).toEqual({
      topics: [{ name: "test", schemaName: "schema", convertibleTo: ["otherSchema"] }],
      currentFrame: [
        {
          topic: "test",
          schemaName: "schema",
          message: { from: "currentFrame" },
          receiveTime: { sec: 0, nsec: 0 },
          sizeInBytes: 1,
        },
        {
          topic: "test",
          schemaName: "otherSchema",
          message: 1,
          receiveTime: { sec: 0, nsec: 0 },
          sizeInBytes: 1,
          originalMessageEvent: {
            topic: "test",
            schemaName: "schema",
            message: { from: "currentFrame" },
            receiveTime: { sec: 0, nsec: 0 },
            sizeInBytes: 1,
          },
        },
      ],
      allFrames: [
        {
          message: { from: "allFrames" },
          receiveTime: { nsec: 0, sec: 1 },
          schemaName: "schema",
          sizeInBytes: 1,
          topic: "test",
        },
        {
          message: 1,
          originalMessageEvent: {
            message: { from: "allFrames" },
            receiveTime: { nsec: 0, sec: 1 },
            schemaName: "schema",
            sizeInBytes: 1,
            topic: "test",
          },
          receiveTime: { nsec: 0, sec: 1 },
          schemaName: "otherSchema",
          sizeInBytes: 1,
          topic: "test",
        },
      ],
    });
  });

  // Test that the correct converter is run when fromSchema and toSchema produce the same string
  // for two different converters.
  it("should run the correct converter", () => {
    const buildRenderState = initRenderStateBuilder();
    const converter1 = jest.fn().mockImplementation(() => "srcschema-destschema");
    const converter2 = jest.fn().mockImplementation(() => "srcschemade-stschema");
    const state = buildRenderState({
      watchedFields: new Set(["topics", "currentFrame"]),
      playerState: undefined,
      appSettings: undefined,
      currentFrame: [
        {
          topic: "another",
          schemaName: "srcschema",
          receiveTime: { sec: 0, nsec: 0 },
          sizeInBytes: 1,
          message: "raw-message",
        },
      ],
      colorScheme: undefined,
      globalVariables: EMPTY_GLOBAL_VARIABLES,
      hoverValue: undefined,
      sharedPanelState: {},
      sortedTopics: [
        { name: "another", schemaName: "srcschema" },
        { name: "test", schemaName: "srcschemade" },
      ],
      subscriptions: [{ topic: "another", convertTo: "destschema" }],
      messageConverters: [
        {
          fromSchemaName: "srcschema",
          toSchemaName: "destschema",
          converter: converter1,
        },
        {
          fromSchemaName: "srcschemade",
          toSchemaName: "stschema",
          converter: converter2,
        },
      ],
      forceConversion: new Set(),
    });

    expect(state).toMatchObject({
      topics: [
        {
          name: "another",
          schemaName: "srcschema",
          convertibleTo: ["destschema"],
        },
        {
          name: "test",
          schemaName: "srcschemade",
          convertibleTo: ["stschema"],
        },
      ],
      currentFrame: [
        {
          topic: "another",
          schemaName: "destschema",
          message: "srcschema-destschema",
          originalMessageEvent: {
            topic: "another",
            schemaName: "srcschema",
          },
        },
      ],
    });

    expect(converter1).toHaveBeenCalledWith(
      "raw-message",
      expect.objectContaining({
        message: "raw-message",
        schemaName: "srcschema",
        topic: "another",
      }),
      {},
      expect.objectContaining({
        emitAlert: expect.any(Function),
      }),
    );
    expect(converter2).not.toHaveBeenCalled();
  });

  // It is valid to register multiple converters all sharing the same _from_ schema and having
  // different _to_ schemas.
  it("should support multiple _from_ converters with different _to_", () => {
    const buildRenderState = initRenderStateBuilder();
    const state = buildRenderState({
      watchedFields: new Set(["topics", "currentFrame", "allFrames"]),
      playerState: {
        presence: PlayerPresence.INITIALIZING,
        capabilities: [],
        profile: undefined,
        playerId: "test",
        progress: {
          messageCache: {
            startTime: { sec: 0, nsec: 0 },
            blocks: [
              {
                sizeInBytes: 0,
                messagesByTopic: {
                  test: [
                    {
                      topic: "test",
                      schemaName: "schema",
                      receiveTime: { sec: 1, nsec: 0 },
                      sizeInBytes: 1,
                      message: { from: "allFrames" },
                    },
                  ],
                },
              },
            ],
          },
        },
      },
      appSettings: undefined,
      currentFrame: [
        {
          topic: "test",
          schemaName: "schema",
          receiveTime: { sec: 0, nsec: 0 },
          sizeInBytes: 1,
          message: { from: "currentFrame" },
        },
      ],
      colorScheme: undefined,
      globalVariables: EMPTY_GLOBAL_VARIABLES,
      hoverValue: undefined,
      sharedPanelState: {},
      sortedTopics: [{ name: "test", schemaName: "schema" }],
      subscriptions: [
        { topic: "test" },
        { topic: "test", convertTo: "otherSchema", preload: true },
        { topic: "test", convertTo: "anotherSchema", preload: true },
      ],
      messageConverters: [
        {
          fromSchemaName: "schema",
          toSchemaName: "otherSchema",
          converter: () => {
            return 1;
          },
        },
        {
          fromSchemaName: "schema",
          toSchemaName: "anotherSchema",
          converter: () => {
            return 2;
          },
        },
      ],
      forceConversion: new Set(),
    });

    expect(state).toEqual({
      topics: [
        {
          name: "test",
          schemaName: "schema",
          convertibleTo: ["otherSchema", "anotherSchema"],
        },
      ],
      currentFrame: [
        {
          topic: "test",
          schemaName: "schema",
          message: { from: "currentFrame" },
          receiveTime: { sec: 0, nsec: 0 },
          sizeInBytes: 1,
        },
        {
          topic: "test",
          schemaName: "otherSchema",
          message: 1,
          receiveTime: { sec: 0, nsec: 0 },
          sizeInBytes: 1,
          originalMessageEvent: {
            topic: "test",
            schemaName: "schema",
            message: { from: "currentFrame" },
            receiveTime: { sec: 0, nsec: 0 },
            sizeInBytes: 1,
          },
        },
        {
          topic: "test",
          schemaName: "anotherSchema",
          message: 2,
          receiveTime: { sec: 0, nsec: 0 },
          sizeInBytes: 1,
          originalMessageEvent: {
            topic: "test",
            schemaName: "schema",
            message: { from: "currentFrame" },
            receiveTime: { sec: 0, nsec: 0 },
            sizeInBytes: 1,
          },
        },
      ],
      allFrames: [
        {
          message: { from: "allFrames" },
          receiveTime: { nsec: 0, sec: 1 },
          schemaName: "schema",
          sizeInBytes: 1,
          topic: "test",
        },
        {
          message: 1,
          originalMessageEvent: {
            message: { from: "allFrames" },
            receiveTime: { nsec: 0, sec: 1 },
            schemaName: "schema",
            sizeInBytes: 1,
            topic: "test",
          },
          receiveTime: { nsec: 0, sec: 1 },
          schemaName: "otherSchema",
          sizeInBytes: 1,
          topic: "test",
        },
        {
          message: 2,
          originalMessageEvent: {
            message: { from: "allFrames" },
            receiveTime: { nsec: 0, sec: 1 },
            schemaName: "schema",
            sizeInBytes: 1,
            topic: "test",
          },
          receiveTime: { nsec: 0, sec: 1 },
          schemaName: "anotherSchema",
          sizeInBytes: 1,
          topic: "test",
        },
      ],
    });
  });

  it("should ignore messages if a convert returns undefined or null", () => {
    const buildRenderState = initRenderStateBuilder();
    const state = buildRenderState({
      watchedFields: new Set(["topics", "currentFrame", "allFrames"]),
      playerState: {
        presence: PlayerPresence.INITIALIZING,
        capabilities: [],
        profile: undefined,
        playerId: "test",
        progress: {
          messageCache: {
            startTime: { sec: 0, nsec: 0 },
            blocks: [
              {
                sizeInBytes: 0,
                messagesByTopic: {
                  test: [
                    {
                      topic: "test",
                      schemaName: "schema",
                      receiveTime: { sec: 1, nsec: 0 },
                      sizeInBytes: 1,
                      message: { from: "allFrames" },
                    },
                  ],
                },
              },
            ],
          },
        },
      },
      appSettings: undefined,
      currentFrame: [
        {
          topic: "test",
          schemaName: "schema",
          receiveTime: { sec: 0, nsec: 0 },
          sizeInBytes: 1,
          message: { from: "currentFrame" },
        },
      ],
      colorScheme: undefined,
      globalVariables: EMPTY_GLOBAL_VARIABLES,
      hoverValue: undefined,
      sharedPanelState: {},
      sortedTopics: [{ name: "test", schemaName: "schema" }],
      subscriptions: [
        { topic: "test" },
        { topic: "test", convertTo: "otherSchema", preload: true },
      ],
      messageConverters: [
        {
          fromSchemaName: "schema",
          toSchemaName: "otherSchema",
          converter: () => undefined,
        },
      ],
      forceConversion: new Set(),
    });

    expect(state).toEqual({
      topics: [{ name: "test", schemaName: "schema", convertibleTo: ["otherSchema"] }],
      currentFrame: [
        {
          topic: "test",
          schemaName: "schema",
          message: { from: "currentFrame" },
          receiveTime: { sec: 0, nsec: 0 },
          sizeInBytes: 1,
        },
      ],
      allFrames: [
        {
          message: { from: "allFrames" },
          receiveTime: { nsec: 0, sec: 1 },
          schemaName: "schema",
          sizeInBytes: 1,
          topic: "test",
        },
      ],
    });
  });

  it("should force conversion of the latest message when requested", () => {
    const buildRenderState = initRenderStateBuilder();
    const converter = jest.fn((msg, event) => ({
      converted: event.topicConfig?.flag ?? "default",
      original: msg,
    }));

    const baseInput: BuilderRenderStateInput = {
      watchedFields: new Set(["currentFrame"]),
      playerState: undefined,
      appSettings: undefined,
      currentFrame: [
        {
          topic: "test",
          schemaName: "schema",
          receiveTime: { sec: 0, nsec: 0 },
          sizeInBytes: 1,
          message: { from: "currentFrame" },
        },
      ],
      colorScheme: undefined,
      globalVariables: {},
      hoverValue: undefined,
      sharedPanelState: {},
      sortedTopics: [{ name: "test", schemaName: "schema" }],
      subscriptions: [{ topic: "test", convertTo: "converted", preload: true }],
      messageConverters: [
        {
          fromSchemaName: "schema",
          toSchemaName: "converted",
          converter,
        },
      ],
      forceConversion: new Set(),
      config: { topics: { test: { flag: "initial" } } },
    };

    const state1 = buildRenderState(baseInput);
    expect(converter).toHaveBeenCalledTimes(1);
    expect(state1).toMatchObject({
      currentFrame: [
        {
          topic: "test",
          schemaName: "converted",
          message: { converted: "initial" },
        },
      ],
    });

    converter.mockClear();

    const state2 = buildRenderState({
      ...baseInput,
      currentFrame: undefined,
      forceConversion: new Set(["test"]),
      config: { topics: { test: { flag: "forced" } } },
    });

    expect(converter).toHaveBeenCalledTimes(1);
    expect(state2).toMatchObject({
      currentFrame: [
        {
          topic: "test",
          schemaName: "converted",
          message: { converted: "forced" },
        },
      ],
    });
  });

  it("should deliver new message when a second converter from the same topic is enabled", () => {
    const buildRenderState = initRenderStateBuilder();
    const initialState = makeInitialState();
    const state1 = buildRenderState(initialState);

    expect(state1).toMatchObject({
      currentFrame: [
        { topic: "test", schemaName: "schema" },
        { topic: "test", schemaName: "otherSchema" },
      ],
      allFrames: [
        { topic: "test", schemaName: "schema" },
        { topic: "test", schemaName: "otherSchema" },
      ],
    });

    // emit another state with different messages but same converters
    buildRenderState({
      ...initialState,
      currentFrame: [
        {
          topic: "test2",
          schemaName: "schema2",
          message: { from: "currentFrame" },
          receiveTime: { sec: 0, nsec: 0 },
          sizeInBytes: 1,
        },
      ],
    });

    // and a third state with no new messages but an added converter
    const state3 = buildRenderState({
      ...initialState,
      currentFrame: undefined,
      subscriptions: [
        ...initialState.subscriptions,
        { topic: "test", convertTo: "anotherSchema", preload: true },
      ],
    });

    expect(state3).toMatchObject({
      currentFrame: [{ topic: "test", schemaName: "anotherSchema" }],
      allFrames: [
        { topic: "test", schemaName: "schema" },
        { topic: "test", schemaName: "otherSchema" },
        { topic: "test", schemaName: "anotherSchema" },
      ],
    });
  });

  it("should run converter when globalvariables changed", () => {
    const buildRenderState = initRenderStateBuilder();
    const converter = jest.fn().mockImplementation(() => 1);
    const initialState: BuilderRenderStateInput = {
      watchedFields: new Set(["topics", "currentFrame"]),
      playerState: undefined,
      appSettings: undefined,
      currentFrame: [
        {
          topic: "test",
          schemaName: "schema",
          receiveTime: { sec: 0, nsec: 0 },
          sizeInBytes: 1,
          message: { from: "currentFrame" },
        },
      ],
      colorScheme: undefined,
      globalVariables: { var1: "value1" },
      hoverValue: undefined,
      sharedPanelState: {},
      sortedTopics: [{ name: "test", schemaName: "schema" }],
      subscriptions: [{ topic: "test", convertTo: "otherSchema" }],
      messageConverters: [
        {
          fromSchemaName: "schema",
          toSchemaName: "otherSchema",
          converter,
        },
      ],
      forceConversion: new Set(),
    };

    const state1 = buildRenderState(initialState);

    expect(state1).toMatchObject({
      currentFrame: [
        {
          topic: "test",
          schemaName: "otherSchema",
          message: 1,
        },
      ],
    });
    expect(converter).toHaveBeenCalledTimes(1);
    expect(converter).toHaveBeenCalledWith(
      { from: "currentFrame" },
      expect.objectContaining({ topic: "test" }),
      { var1: "value1" },
      expect.objectContaining({
        emitAlert: expect.any(Function),
      }),
    );

    converter.mockClear();

    // Same currentFrame, but different globalVariables - should re-run converter
    const state2 = buildRenderState({
      ...initialState,
      globalVariables: { var1: "value2" },
    });

    expect(state2).toMatchObject({
      currentFrame: [
        {
          topic: "test",
          schemaName: "otherSchema",
          message: 1,
        },
      ],
    });
    expect(converter).toHaveBeenCalledTimes(1);
    expect(converter).toHaveBeenCalledWith(
      { from: "currentFrame" },
      expect.objectContaining({ topic: "test" }),
      { var1: "value2" },
      expect.objectContaining({
        emitAlert: expect.any(Function),
      }),
    );
  });

  it("should pass undefined to converter when no global variables are set", () => {
    const buildRenderState = initRenderStateBuilder();
    const converter = jest.fn().mockImplementation(() => 1);

    buildRenderState({
      watchedFields: new Set(["currentFrame"]),
      playerState: undefined,
      appSettings: undefined,
      currentFrame: [
        {
          topic: "test",
          schemaName: "schema",
          receiveTime: { sec: 0, nsec: 0 },
          sizeInBytes: 1,
          message: {},
        },
      ],
      colorScheme: undefined,
      globalVariables: {},
      hoverValue: undefined,
      sharedPanelState: {},
      sortedTopics: [{ name: "test", schemaName: "schema" }],
      subscriptions: [{ topic: "test", convertTo: "otherSchema" }],
      messageConverters: [
        {
          fromSchemaName: "schema",
          toSchemaName: "otherSchema",
          converter,
        },
      ],
      forceConversion: new Set(),
    });

    expect(converter).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ topic: "test" }),
      {},
      expect.objectContaining({
        emitAlert: expect.any(Function),
      }),
    );
  });

  it("should update renderState.variables when variables watch field is set", () => {
    const buildRenderState = initRenderStateBuilder();
    const state = buildRenderState({
      watchedFields: new Set(["variables"]),
      playerState: undefined,
      appSettings: undefined,
      currentFrame: undefined,
      colorScheme: undefined,
      globalVariables: { var1: "value1", var2: 42 },
      hoverValue: undefined,
      sharedPanelState: {},
      sortedTopics: [],
      subscriptions: [],
      messageConverters: [],
      forceConversion: new Set(),
    });

    expect(state).toEqual({
      variables: new Map<string, VariableValue>([
        ["var1", "value1"],
        ["var2", 42],
      ]),
    });
  });

  it("should deliver new allframes when a second converter from the same topic is enabled", () => {
    const buildRenderState = initRenderStateBuilder();
    const initialState = makeInitialState();
    const state1 = buildRenderState(initialState);

    const expectedState1 = {
      topics: [
        {
          name: "test",
          schemaName: "schema",
          convertibleTo: ["otherSchema", "anotherSchema"],
        },
        {
          name: "test2",
          schemaName: "schema2",
        },
      ],
      currentFrame: expect.any(Array),
      allFrames: [
        {
          message: { from: "allFrames" },
          receiveTime: { nsec: 0, sec: 1 },
          schemaName: "schema",
          sizeInBytes: 1,
          topic: "test",
        },
        {
          message: 1,
          originalMessageEvent: {
            message: { from: "allFrames" },
            receiveTime: { nsec: 0, sec: 1 },
            schemaName: "schema",
            sizeInBytes: 1,
            topic: "test",
          },
          receiveTime: { nsec: 0, sec: 1 },
          schemaName: "otherSchema",
          sizeInBytes: 1,
          topic: "test",
        },
      ],
    };

    expect(state1).toEqual(expectedState1);

    // snapshot first state current frame
    const state1CurrentFrame = state1?.currentFrame;

    const state2 = buildRenderState(
      produce(initialState, (draft) => {
        draft.currentFrame = undefined;
        draft.playerState!.progress.messageCache = undefined;
        draft.subscriptions.push({ topic: "test", convertTo: "anotherSchema", preload: true });
      }),
    );

    expect(state2?.currentFrame).not.toEqual(state1CurrentFrame);

    expect(state2).toEqual({
      topics: expectedState1.topics,
      currentFrame: expect.any(Array),
      allFrames: [
        ...expectedState1.allFrames,
        {
          message: 2,
          originalMessageEvent: {
            message: { from: "allFrames" },
            receiveTime: { nsec: 0, sec: 1 },
            schemaName: "schema",
            sizeInBytes: 1,
            topic: "test",
          },
          receiveTime: { nsec: 0, sec: 1 },
          schemaName: "anotherSchema",
          sizeInBytes: 1,
          topic: "test",
        },
      ],
    });
  });

  it("should correctly avoid rendering when current frame stops changing", () => {
    const buildRenderState = initRenderStateBuilder();

    const stableConversionInputs = {
      sortedTopics: [],
      subscriptions: [{ topic: "test" }],
      messageConverters: [],
    };

    // The first render with a current frame produces a state with the current frame
    {
      const state = buildRenderState({
        watchedFields: new Set(["currentFrame"]),
        playerState: undefined,
        appSettings: undefined,
        currentFrame: [
          {
            topic: "test",
            schemaName: "schema",
            receiveTime: { sec: 0, nsec: 0 },
            sizeInBytes: 0,
            message: {},
          },
        ],
        colorScheme: undefined,
        globalVariables: EMPTY_GLOBAL_VARIABLES,
        hoverValue: undefined,
        sharedPanelState: {},
        ...stableConversionInputs,
        forceConversion: new Set(),
      });

      expect(state).toEqual({
        currentFrame: [
          {
            topic: "test",
            schemaName: "schema",
            message: {},
            receiveTime: { sec: 0, nsec: 0 },
            sizeInBytes: 0,
          },
        ],
      });
    }

    // The next render has no current frame for our subscription so we get an undefined current frame
    {
      const state = buildRenderState({
        watchedFields: new Set(["currentFrame"]),
        playerState: undefined,
        appSettings: undefined,
        currentFrame: undefined,
        colorScheme: undefined,
        globalVariables: EMPTY_GLOBAL_VARIABLES,
        hoverValue: undefined,
        sharedPanelState: {},
        ...stableConversionInputs,
        forceConversion: new Set(),
      });

      expect(state).toEqual({
        currentFrame: undefined,
      });
    }

    // Rendering again with no current frame should return no render state to indicate no render should happen
    {
      const state = buildRenderState({
        watchedFields: new Set(["currentFrame"]),
        playerState: undefined,
        appSettings: undefined,
        currentFrame: undefined,
        colorScheme: undefined,
        globalVariables: EMPTY_GLOBAL_VARIABLES,
        hoverValue: undefined,
        sharedPanelState: {},
        ...stableConversionInputs,
        forceConversion: new Set(),
      });

      expect(state).toEqual(undefined);
    }
  });

  it("should add extension settings to converter method", async () => {
    const generatePanelSettings = <T>(obj: PanelSettings<T>) => obj as PanelSettings<unknown>;
    const checkRenderedConfig = jest.fn();
    const buildRenderState = initRenderStateBuilder();
    buildRenderState({
      appSettings: undefined,
      playerState: undefined,
      currentFrame: [
        {
          schemaName: "from.Schema",
          topic: "myTopic",
          receiveTime: { sec: 0, nsec: 0 },
          message: {},
          sizeInBytes: 0,
        },
      ],
      colorScheme: undefined,
      globalVariables: EMPTY_GLOBAL_VARIABLES,
      hoverValue: undefined,
      sharedPanelState: undefined,
      sortedTopics: [{ name: "myTopic", schemaName: "from.Schema" }],
      subscriptions: [{ topic: "myTopic", convertTo: "to.Schema", preload: true }],
      watchedFields: new Set(["topics", "currentFrame"]),
      messageConverters: [
        {
          fromSchemaName: "from.Schema",
          toSchemaName: "to.Schema",
          converter: (msg, event) => {
            checkRenderedConfig(event.topicConfig);
            return msg;
          },
          panelSettings: {
            Dummy: generatePanelSettings({
              settings: (config) => ({
                fields: {
                  test: {
                    input: "boolean",
                    value: config?.test,
                    label: "Nope",
                  },
                },
              }),
              handler: () => {},
              defaultConfig: {
                test: true,
              },
            }),
          },
        },
      ],
      config: { topics: { myTopic: { test: false } } },
      forceConversion: new Set(),
    });

    expect(checkRenderedConfig).toHaveBeenCalled();
    expect(checkRenderedConfig.mock.calls.at(-1)).toEqual([{ test: false }]);
  });

  it("should update renderStateField when watchedFields contains parameters", async () => {
    const { buildRenderState, input } = setup();
    _.merge(input, {
      subscriptions: [BasicBuilder.genericMap],
      watchedFields: new Set(["parameters"]),
    });
    const state = buildRenderState(input);
    expect(state).toEqual({
      parameters: new Map(),
    });
  });

  it("should renderStateField when activeData contains parameters", async () => {
    const { buildRenderState, input } = setup();
    const activeData = PlayerBuilder.activeData({
      parameters: BasicBuilder.genericMap<string>(BasicBuilder.string),
    });
    const playerState = PlayerBuilder.playerState({ activeData });
    _.merge(input, {
      playerState,
      subscriptions: [BasicBuilder.genericMap],
      watchedFields: new Set(["parameters"]),
    });
    const state = buildRenderState(input);

    expect(state).toEqual({
      parameters: activeData.parameters,
    });
  });

  it("should update renderStateField when watchedFields contains sharedPanelState", async () => {
    const { buildRenderState, input } = setup();
    _.merge(input, {
      subscriptions: [BasicBuilder.genericMap],
      watchedFields: new Set(["sharedPanelState"]),
    });
    const state = buildRenderState(input);

    expect(state).toEqual({
      sharedPanelState: {},
    });
  });

  it("should update renderStateField when watchedFields contains colorscheme", async () => {
    const { buildRenderState, input } = setup();
    _.merge(input, {
      colorScheme: "dark",
      subscriptions: [BasicBuilder.genericMap],
      watchedFields: new Set(["colorScheme"]),
    });
    const state = buildRenderState(input);

    expect(state).toEqual({
      colorScheme: "dark",
    });
  });
  it("should update renderStateField when watchedFields contains appSettings", async () => {
    const { buildRenderState, input } = setup();
    _.merge(input, {
      appSettings: new Map(),
      subscriptions: [BasicBuilder.genericMap],
      watchedFields: new Set(["appSettings"]),
    });
    const state = buildRenderState(input);

    expect(state).toEqual({
      appSettings: new Map(),
    });
  });
});

it("carries registered demo layers and exact origins through discovery", () => {
  const info = ExtensionBuilder.extensionInfo();
  const { messageConverters } = buildContributionPoints(info, DemoObjects);
  const source = "/perception/objects";
  const result = initRenderStateBuilder()({
    ...makeInitialState(),
    sortedTopics: [{ name: source, schemaName: "demo.Objects" }],
    subscriptions: [],
    messageConverters,
  });
  const derivedOrigin = {
    sourceTopic: source,
    sourceSchema: "demo.Objects",
    extensionId: info.id,
    extensionNamespace: info.namespace,
  };
  expect(result?.topics?.filter((topic) => topic.semanticLayer?.id.startsWith("demo.objects.") === true)).toMatchObject([
    {
      derivedOrigin,
      semanticLayer: { id: "demo.objects.geometry" },
      snapshotSource: expect.any(String),
    },
    { derivedOrigin, semanticLayer: { id: "demo.objects.labels" } },
  ]);
});

it("discovers processor outputs before messages and advances independent snapshots through seek and source changes", () => {
  const semanticLayer = {
    id: "demo",
    displayName: { en: "Demo" },
    groupPath: [{ id: "processors", displayName: { en: "Processors" } }],
  };
  const makeScene = (id: string) => ({ entities: [{ id, frame_id: "map" }], deletions: [] });
  const stateless = jest.fn(() => makeScene("reference"));
  const { dataProcessors } = buildContributionPoints(ExtensionBuilder.extensionInfo(), {
    activate(context) {
      context.registerDataProcessor({
        id: "reference",
        inputs: {},
        outputs: { scene: { semanticLayer, process: stateless } },
      });
      context.registerDataProcessor({
        id: "combined",
        inputs: { left: { topic: "/left" }, right: { topic: "/right" } },
        outputs: {
          fallback: {
            semanticLayer,
            process: ({ inputs }) => makeScene(inputs.left ? "measured" : "default"),
          },
          joined: {
            semanticLayer,
            requiredInputs: ["left", "right"],
            process: ({ inputs }) => {
              if (inputs.right?.message === "bad") {
                throw new Error("Cannot combine inputs");
              }
              return makeScene("joined");
            },
          },
        },
      });
    },
  });
  const { buildRenderState, input } = setup({
    watchedFields: new Set(["topics", "currentFrame", "didSeek"]),
    dataProcessors,
  });
  const initial = buildRenderState(input)!;
  const [reference, fallback, joined] = initial.topics!.map((topic) => topic.name);
  expect(initial.topics?.map((topic) => topic.processorOrigin?.status)).toEqual([
    "Off",
    "Off",
    "Off",
  ]);
  const subscriptions = [reference!, fallback!, joined!].map((topic) => ({ topic }));
  const makeFrame = (topic: string, message: string, sec = 2) => ({
    topic,
    receiveTime: { sec, nsec: 0 },
    schemaName: "demo.Input",
    sizeInBytes: 1,
    message,
  });
  const left = { name: "/left", schemaName: "demo.Input" };
  const right = { name: "/right", schemaName: "demo.Input" };
  const playback = (playerId: string, lastSeekTime: number) =>
    PlayerBuilder.playerState({
      playerId,
      presence: PlayerPresence.PRESENT,
      activeData: PlayerBuilder.activeData({ currentTime: { sec: 2, nsec: 0 }, lastSeekTime }),
    });
  const step = (overrides: Partial<BuilderRenderStateInput> = {}) =>
    buildRenderState({ ...input, playerState: playback("first", 1), subscriptions, ...overrides });
  const statuses = (state: ReturnType<typeof step>) =>
    state?.topics
      ?.filter((topic) => topic.processorOrigin)
      .map((topic) => topic.processorOrigin?.status);

  const missing = step();
  expect(statuses(missing)).toEqual([
    "Output available",
    "Output available",
    "Missing topic: /left, /right",
  ]);
  expect(missing?.currentFrame?.map((event) => event.message)).toEqual([
    makeScene("reference"),
    makeScene("default"),
  ]);
  const waiting = step({ sortedTopics: [left, right], currentFrame: [makeFrame("/left", "size")] });
  expect(statuses(waiting)).toEqual([
    "Output available",
    "Output available",
    "Waiting for messages: /right",
  ]);
  expect(waiting?.currentFrame?.map((event) => event.message)).toEqual([makeScene("measured")]);
  expect(stateless).toHaveBeenCalledTimes(1);

  const ready = step({ sortedTopics: [left, right], currentFrame: [makeFrame("/right", "value")] });
  expect(statuses(ready)).toEqual(["Output available", "Output available", "Output available"]);
  expect(ready?.currentFrame?.at(-1)).toMatchObject({
    topic: joined,
    message: makeScene("joined"),
    sceneUpdateMode: "snapshot",
  });
  expect(ready?.currentFrame?.at(-1)?.originalMessageEvent).toBeUndefined();

  const failed = step({ sortedTopics: [left, right], currentFrame: [makeFrame("/right", "bad")] });
  expect(statuses(failed)?.at(-1)).toBe("Cannot combine inputs");
  expect(failed?.currentFrame?.at(-1)?.message).toEqual({ entities: [], deletions: [] });

  const recovered = step({
    sortedTopics: [left, right],
    currentFrame: [makeFrame("/right", "value")],
  });
  expect(statuses(recovered)?.at(-1)).toBe("Output available");

  const afterSeek = step({
    sortedTopics: [left, right],
    playerState: playback("first", 2),
    currentFrame: [makeFrame("/right", "future", 3)],
  });
  expect(statuses(afterSeek)?.at(-1)).toBe("Waiting for messages: /left, /right");
  expect(afterSeek?.currentFrame?.find((event) => event.topic === joined)?.message).toEqual({
    entities: [],
    deletions: [],
  });
  expect(afterSeek?.currentFrame?.find((event) => event.topic === fallback)?.message).toEqual(
    makeScene("default"),
  );

  const switched = step({ playerState: playback("second", 1) });
  expect(statuses(switched)?.at(-1)).toBe("Missing topic: /left, /right");
  expect(
    switched?.topics?.filter((topic) => topic.processorOrigin).map((topic) => topic.name),
  ).toEqual([reference, fallback, joined]);
});
