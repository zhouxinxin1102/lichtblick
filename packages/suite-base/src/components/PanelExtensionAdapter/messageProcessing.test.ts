// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { MessageEvent } from "@lichtblick/suite";
import GlobalVariableBuilder from "@lichtblick/suite-base/testing/builders/GlobalVariableBuilder";
import MessageEventBuilder from "@lichtblick/suite-base/testing/builders/MessageEventBuilder";

import { resolveDerivedTopics } from "./derivedTopics";
import {
  collateTopicSchemaConversions,
  convertMessage,
  forEachSortedArrays,
} from "./messageProcessing";

describe("independent converter outputs", () => {
  const source = { name: "/demo/objects", schemaName: "demo.Objects" };
  const otherSource = { name: "/demo/other", schemaName: "demo.Objects" };
  const geometry = jest.fn(() => ({ entities: ["geometry"] }));
  const labels = jest.fn(() => ({ entities: ["labels"] }));
  const converters = [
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
      converter: labels,
    },
  ];
  const event: MessageEvent = {
    topic: source.name,
    schemaName: source.schemaName,
    receiveTime: { sec: 7, nsec: 4 },
    sizeInBytes: 12,
    message: { objects: [] },
  };

  beforeEach(() => {
    geometry.mockClear();
    labels.mockClear();
  });

  it("emits only successful snapshots, including a real empty frame", () => {
    const converter = jest
      .fn()
      .mockReturnValueOnce(undefined)
      .mockImplementationOnce(() => {
        throw new Error("failed");
      })
      .mockReturnValueOnce({ entities: [] });
    const { topicSchemaConverters } = collateTopicSchemaConversions(
      [{ topic: "/demo/objects/viz/geometry" }],
      [source],
      [{ ...converters[0]!, sceneUpdateMode: "snapshot", converter }],
    );
    const output: MessageEvent[] = [];
    const emitAlert = jest.fn();
    for (let i = 0; i < 3; i++) {
      convertMessage(event, topicSchemaConverters, output, {}, { emitAlert });
    }
    expect(emitAlert).toHaveBeenCalledTimes(1);
    expect(output).toHaveLength(1);
    expect(output[0]).toMatchObject({ sceneUpdateMode: "snapshot", message: { entities: [] } });
    expect(output[0]?.originalMessageEvent).toBe(event);
  });

  it("discovers two stable names without replacing the source", () => {
    expect([...resolveDerivedTopics([source, otherSource], converters).keys()]).toEqual([
      "/demo/objects/viz/geometry",
      "/demo/objects/viz/labels",
      "/demo/other/viz/geometry",
      "/demo/other/viz/labels",
    ]);
  });

  it("delivers only the selected branch and preserves the exact source event", () => {
    const subscription = [{ topic: "/demo/objects/viz/geometry" }, { topic: source.name }];
    const resolved = collateTopicSchemaConversions(subscription, [source], converters);
    const output: MessageEvent[] = [];
    if (resolved.unconvertedSubscriptionTopics.has(event.topic)) {
      output.push(event);
    }
    convertMessage(event, resolved.topicSchemaConverters, output);
    expect(output.map((message) => message.topic)).toEqual([
      source.name,
      "/demo/objects/viz/geometry",
    ]);
    expect(output[0]).toBe(event);
    expect(output[1]?.originalMessageEvent).toBe(event);
    expect(output[1]?.receiveTime).toBe(event.receiveTime);
    expect(geometry).toHaveBeenCalledTimes(1);
    expect(labels).not.toHaveBeenCalled();
  });

  it("keeps independent topics separate across source topics and subscription changes", () => {
    const both = collateTopicSchemaConversions(
      [{ topic: "/demo/objects/viz/geometry" }, { topic: "/demo/other/viz/labels" }],
      [source, otherSource],
      converters,
    );
    const otherEvent = { ...event, topic: otherSource.name };
    const output: MessageEvent[] = [];
    convertMessage(event, both.topicSchemaConverters, output);
    convertMessage(otherEvent, both.topicSchemaConverters, output);
    expect(output.map((message) => message.topic)).toEqual([
      "/demo/objects/viz/geometry",
      "/demo/other/viz/labels",
    ]);
    const labelsOnly = collateTopicSchemaConversions(
      [{ topic: "/demo/objects/viz/labels" }],
      [source, otherSource],
      converters,
    );
    const afterChange: MessageEvent[] = [];
    convertMessage(event, labelsOnly.topicSchemaConverters, afterChange);
    expect(afterChange.map((message) => message.topic)).toEqual(["/demo/objects/viz/labels"]);
  });

  it("rejects collisions with real topics and duplicate derived outputs", () => {
    const real = { name: "/demo/objects/viz/geometry", schemaName: "real.Schema" };
    expect(resolveDerivedTopics([source, real], converters).has(real.name)).toBe(false);
    expect(resolveDerivedTopics([source], [...converters, converters[0]!]).has(real.name)).toBe(
      false,
    );
    expect(console.error).toHaveBeenCalled();
    jest.mocked(console.error).mockClear();
  });

  it.each([
    "derived-first",
    "legacy-first",
  ])("keeps a legacy convertTo result alongside a derived result (%s)", (order) => {
    const legacy = jest.fn(() => ({ entities: ["legacy"] }));
    const legacyConverter = {
      fromSchemaName: source.schemaName,
      toSchemaName: "foxglove.SceneUpdate",
      converter: legacy,
    };
    const derivedSubscription = { topic: "/demo/objects/viz/geometry" };
    const legacySubscription = { topic: source.name, convertTo: "foxglove.SceneUpdate" };
    const subscriptions =
      order === "derived-first"
        ? [derivedSubscription, legacySubscription]
        : [legacySubscription, derivedSubscription];
    const resolved = collateTopicSchemaConversions(
      subscriptions,
      [source],
      [converters[0]!, legacyConverter],
    );
    const output: MessageEvent[] = [];
    convertMessage(event, resolved.topicSchemaConverters, output);
    expect(output.map((message) => message.topic).sort()).toEqual(
      [source.name, "/demo/objects/viz/geometry"].sort(),
    );
    expect(geometry).toHaveBeenCalledTimes(1);
    expect(legacy).toHaveBeenCalledTimes(1);
  });
});

describe("forEachSortedArrays", () => {
  it("should not call forEach for empty arrays", () => {
    const forEach = jest.fn();
    const arr: number[] = [];
    forEachSortedArrays([arr, arr], (a, b) => a - b, forEach);
    expect(forEach).not.toHaveBeenCalled();
  });
  it("merges arrays with exclusive ranges", () => {
    const acc: number[] = [];
    const forEach = (item: number) => acc.push(item);
    const arr1 = [1, 2, 3];
    const arr2 = [4, 5, 6];

    forEachSortedArrays([arr1, arr2], (a, b) => a - b, forEach);
    expect(acc).toEqual([1, 2, 3, 4, 5, 6]);
  });
  it("merges two interleaved arrays", () => {
    const acc: number[] = [];
    const forEach = (item: number) => acc.push(item);
    const arr1 = [1, 3, 5];
    const arr2 = [2, 4, 6];

    forEachSortedArrays([arr1, arr2], (a, b) => a - b, forEach);
    expect(acc).toEqual([1, 2, 3, 4, 5, 6]);
  });
  it("merges three interleaved arrays", () => {
    const acc: number[] = [];
    const forEach = (item: number) => acc.push(item);
    const arr1 = [1, 4, 7];
    const arr2 = [2, 5, 8];
    const arr3 = [3, 6, 9];

    forEachSortedArrays([arr1, arr2, arr3], (a, b) => a - b, forEach);
    expect(acc).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });
  it("merges three exclusive arrays", () => {
    const acc: number[] = [];
    const forEach = (item: number) => acc.push(item);
    const arr1 = [4, 5, 6];
    const arr2 = [1, 2, 3];
    const arr3 = [7, 8, 9];

    forEachSortedArrays([arr1, arr2, arr3], (a, b) => a - b, forEach);
    expect(acc).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });
  it("merges three identical arrays", () => {
    const acc: number[] = [];
    const forEach = (item: number) => acc.push(item);
    const arr1 = [1, 2, 3];
    const arr2 = [1, 2, 3];
    const arr3 = [1, 2, 3];

    forEachSortedArrays([arr1, arr2, arr3], (a, b) => a - b, forEach);
    expect(acc).toEqual([1, 1, 1, 2, 2, 2, 3, 3, 3]);
  });
  it("merges two identical arrays and one empty array", () => {
    const acc: number[] = [];
    const forEach = (item: number) => acc.push(item);
    const arr1 = [1, 2, 3];
    const arr2 = [1, 2, 3];
    const arr3: number[] = [];

    forEachSortedArrays([arr1, arr2, arr3], (a, b) => a - b, forEach);
    expect(acc).toEqual([1, 1, 2, 2, 3, 3]);
  });
  it("merge arrays of all the same number and a sequence of numbers", () => {
    const acc: number[] = [];
    const forEach = (item: number) => acc.push(item);
    const arr1 = [3, 3, 3];
    const arr2 = [1, 2, 3, 4];
    const arr3: number[] = [];

    forEachSortedArrays([arr1, arr2, arr3], (a, b) => a - b, forEach);
    expect(acc).toEqual([1, 2, 3, 3, 3, 3, 4]);
  });
});

describe("convertMessage", () => {
  const mockMessageEvent = MessageEventBuilder.messageEvent();

  const createMockConverter = (overrides?: {
    fromSchemaName?: string;
    toSchemaName?: string;
    converter?: jest.Mock;
  }) => ({
    fromSchemaName: overrides?.fromSchemaName ?? "TestSchema",
    toSchemaName: overrides?.toSchemaName ?? "ConvertedSchema",
    converter: overrides?.converter ?? jest.fn((_msg: unknown) => ({ converted: 42 })),
  });

  it("should not convert when no converters match", () => {
    const converters = new Map();
    const convertedMessages: MessageEvent[] = [];

    convertMessage(mockMessageEvent, converters, convertedMessages);

    expect(convertedMessages).toHaveLength(0);
  });

  it("should convert message using matching converter", () => {
    const converter = createMockConverter();

    const converters = new Map([
      [`${mockMessageEvent.topic}\n${mockMessageEvent.schemaName}` as any, [converter]],
    ]);
    const convertedMessages: MessageEvent[] = [];

    convertMessage(mockMessageEvent, converters, convertedMessages);

    expect(convertedMessages).toHaveLength(1);
    expect(convertedMessages[0]).toMatchObject({
      topic: mockMessageEvent.topic,
      schemaName: converter.toSchemaName,
      message: { converted: 42 },
      receiveTime: mockMessageEvent.receiveTime,
      sizeInBytes: mockMessageEvent.sizeInBytes,
    });
    expect(converter.converter).toHaveBeenCalledWith(
      mockMessageEvent.message,
      mockMessageEvent,
      undefined,
      expect.objectContaining({
        emitAlert: expect.any(Function),
      }),
    );
  });

  it("should pass globalVariables to converter", () => {
    const globalVariables = GlobalVariableBuilder.globalVariables();
    const converter = createMockConverter({
      converter: jest.fn((_msg: unknown, _event: unknown, vars: unknown) => ({
        value: 42,
        vars,
      })),
    });
    const converters = new Map([
      [`${mockMessageEvent.topic}\n${mockMessageEvent.schemaName}` as any, [converter]],
    ]);
    const convertedMessages: MessageEvent[] = [];

    convertMessage(mockMessageEvent, converters, convertedMessages, globalVariables);

    expect(converter.converter).toHaveBeenCalledWith(
      mockMessageEvent.message,
      mockMessageEvent,
      globalVariables,
      expect.objectContaining({
        emitAlert: expect.any(Function),
      }),
    );
    expect((convertedMessages[0]?.message as any).vars).toEqual(globalVariables);
  });

  it("should apply multiple converters to same message", () => {
    const converter1 = createMockConverter({
      toSchemaName: "Schema1",
      converter: jest.fn(() => ({ output: 1 })),
    });
    const converter2 = createMockConverter({
      toSchemaName: "Schema2",
      converter: jest.fn(() => ({ output: 2 })),
    });

    const converters = new Map([
      [
        `${mockMessageEvent.topic}\n${mockMessageEvent.schemaName}` as any,
        [converter1, converter2],
      ],
    ]);
    const convertedMessages: MessageEvent[] = [];

    convertMessage(mockMessageEvent, converters, convertedMessages);

    expect(convertedMessages).toHaveLength(2);
    expect(convertedMessages[0]?.schemaName).toBe("Schema1");
    expect(convertedMessages[1]?.schemaName).toBe("Schema2");
  });

  it("should skip conversion when converter returns undefined", () => {
    const converter = createMockConverter({
      converter: jest.fn(() => undefined),
    });

    const converters = new Map([
      [`${mockMessageEvent.topic}\n${mockMessageEvent.schemaName}` as any, [converter]],
    ]);
    const convertedMessages: MessageEvent[] = [];

    convertMessage(mockMessageEvent, converters, convertedMessages);

    expect(convertedMessages).toHaveLength(0);
    expect(converter.converter).toHaveBeenCalled();
  });

  it("should skip conversion when converter returns null", () => {
    const converter = createMockConverter({
      converter: jest.fn(() => undefined),
    });

    const converters = new Map([
      [`${mockMessageEvent.topic}\n${mockMessageEvent.schemaName}` as any, [converter]],
    ]);
    const convertedMessages: MessageEvent[] = [];

    convertMessage(mockMessageEvent, converters, convertedMessages);

    expect(convertedMessages).toHaveLength(0);
  });

  it("should preserve originalMessageEvent in converted message", () => {
    const converter = createMockConverter({
      converter: jest.fn(() => ({ converted: true })),
    });

    const converters = new Map([
      [`${mockMessageEvent.topic}\n${mockMessageEvent.schemaName}` as any, [converter]],
    ]);
    const convertedMessages: MessageEvent[] = [];

    convertMessage(mockMessageEvent, converters, convertedMessages);

    expect(convertedMessages[0]?.originalMessageEvent).toBe(mockMessageEvent);
  });

  it("should preserve topicConfig in converted message", () => {
    const messageWithConfig = {
      ...mockMessageEvent,
      topicConfig: { someConfig: "value" },
    };

    const converter = createMockConverter({
      converter: jest.fn(() => ({ converted: true })),
    });

    const converters = new Map([
      [`${mockMessageEvent.topic}\n${mockMessageEvent.schemaName}` as any, [converter]],
    ]);
    const convertedMessages: MessageEvent[] = [];

    convertMessage(messageWithConfig, converters, convertedMessages);

    expect(convertedMessages[0]?.topicConfig).toEqual({ someConfig: "value" });
  });
});

describe("entity source declarations", () => {
  it("isolates invocations and outputs, retaining exact originals with duplicate timestamps", () => {
    const source = { name: "/objects", schemaName: "Objects" };
    const delayed: (() => void)[] = [];
    const converter: import("@lichtblick/suite").RegisterMessageConverterArgs<unknown> = {
      fromSchemaName: "Objects",
      toSchemaName: "foxglove.SceneUpdate",
      outputTopicSuffix: "geometry",
      sceneUpdateMode: "snapshot",
      converter: (input, _event, _variables, context) => {
        const message = input as { objects: { id: string }[] };
        message.objects.forEach((object, index) => {
          context?.addEntitySource?.(object.id, ["objects", index], "object");
          context?.addEntitySource?.(object.id, [], "whole");
        });
        delayed.push(() => context?.addEntitySource?.("A", ["objects", 999]));
        return { entities: message.objects.map(({ id }) => ({ id })) };
      },
    };
    const { topicSchemaConverters } = collateTopicSchemaConversions(
      [{ topic: "/objects/geometry" }, { topic: "/objects/sibling" }],
      [source],
      [converter, { ...converter, outputTopicSuffix: "sibling" }],
    );
    const first = MessageEventBuilder.messageEvent({
      topic: source.name,
      schemaName: source.schemaName,
      message: { objects: [{ id: "A" }, { id: "B" }] },
    });
    const second = { ...first, message: { objects: [{ id: "B" }, { id: "A" }] } };
    const output: MessageEvent[] = [];
    convertMessage(first, topicSchemaConverters, output, {}, { sourceEvent: first });
    convertMessage(second, topicSchemaConverters, output, {}, { sourceEvent: second });
    convertMessage(first, topicSchemaConverters, output);
    delayed.forEach((call) => {
      call();
    });
    expect(output).toHaveLength(6);
    expect(output[0]?.originalMessageEvent).toBe(first);
    expect(output[2]?.originalMessageEvent).toBe(second);
    expect(output[0]?.entitySources?.A).toEqual([
      { path: ["objects", 0], label: "object" },
      { path: [], label: "whole" },
    ]);
    expect(output[2]?.entitySources?.A?.[0]?.path).toEqual(["objects", 1]);
    expect(output[0]?.entitySources).not.toBe(output[1]?.entitySources);
    expect(output[0]?.entitySources).not.toBe(output[4]?.entitySources);
  });

  it("reports malformed/unknown references without emptying a valid converted frame", () => {
    const emitAlert = jest.fn();
    const { topicSchemaConverters } = collateTopicSchemaConversions(
      [{ topic: "/objects/geometry" }],
      [{ name: "/objects", schemaName: "Objects" }],
      [
        {
          fromSchemaName: "Objects",
          toSchemaName: "foxglove.SceneUpdate",
          outputTopicSuffix: "geometry",
          sceneUpdateMode: "snapshot",
          converter: (_message, _event, _variables, context) => {
            context?.addEntitySource?.("A", ["objects", -1]);
            context?.addEntitySource?.("A", []);
            context?.addEntitySource?.("unknown", []);
            return { entities: [{ id: "A" }] };
          },
        },
      ],
    );
    const output: MessageEvent[] = [];
    convertMessage(
      MessageEventBuilder.messageEvent({
        topic: "/objects",
        schemaName: "Objects",
        message: { objects: [] },
      }),
      topicSchemaConverters,
      output,
      {},
      { emitAlert },
    );
    expect(output[0]?.message).toEqual({ entities: [{ id: "A" }] });
    expect(output[0]?.entitySources?.A?.[0]?.error).toBeDefined();
    expect(output[0]?.entitySources?.A?.[1]).toEqual({ path: [] });
    expect(output[0]?.entitySources?.unknown).toBeUndefined();
    expect(emitAlert).toHaveBeenCalledTimes(2);
  });
});

it.each([
  "skip",
  "throw",
])("does not publish collected source references on converter %s", (mode) => {
  const { topicSchemaConverters } = collateTopicSchemaConversions(
    [{ topic: "/objects/geometry" }],
    [{ name: "/objects", schemaName: "Objects" }],
    [
      {
        fromSchemaName: "Objects",
        toSchemaName: "foxglove.SceneUpdate",
        outputTopicSuffix: "geometry",
        sceneUpdateMode: "snapshot",
        converter: (_message, _event, _variables, context) => {
          context?.addEntitySource?.("A", []);
          if (mode === "throw") {
            throw new Error("synthetic failure");
          }
          return undefined;
        },
      },
    ],
  );
  const output: MessageEvent[] = [];
  convertMessage(
    MessageEventBuilder.messageEvent({ topic: "/objects", schemaName: "Objects", message: {} }),
    topicSchemaConverters,
    output,
  );
  expect(output).toEqual([]);
});

it("associates reordered image annotations with the explicitly named objects", () => {
  const source = { name: "/objects", schemaName: "Objects" };
  const input = MessageEventBuilder.messageEvent({
    topic: source.name,
    schemaName: source.schemaName,
    message: { objects: [{ id: "A" }, { id: "B" }, { id: "C" }] },
  });
  const delayed: (() => void)[] = [];
  const emitAlert = jest.fn();
  const { topicSchemaConverters } = collateTopicSchemaConversions(
    [{ topic: "/objects/boxes" }, { topic: "/objects/legacy" }],
    [source],
    [
      {
        fromSchemaName: source.schemaName,
        toSchemaName: "foxglove.ImageAnnotations",
        outputTopicSuffix: "boxes",
        converter: (_message, _event, _variables, context) => {
          context?.addAnnotationSource?.(["points", 0], ["objects", 1]);
          context?.addAnnotationSource?.(["points", 1], ["objects", 0]);
          context?.addAnnotationSource?.(["texts", 0], ["objects", 0]);
          delayed.push(() => context?.addAnnotationSource?.(["points", 0], ["objects", 2]));
          return { points: [{}, {}] };
        },
      },
      {
        fromSchemaName: source.schemaName,
        toSchemaName: "foxglove.ImageAnnotations",
        outputTopicSuffix: "legacy",
        converter: () => ({ circles: [{}] }),
      },
    ],
  );
  const converted: MessageEvent[] = [];
  convertMessage(input, topicSchemaConverters, converted, {}, { sourceEvent: input, emitAlert });
  delayed.forEach((callback) => {
    callback();
  });
  const boxes = converted.find((event) => event.topic === "/objects/boxes");
  expect(boxes?.originalMessageEvent).toBe(input);
  expect(boxes?.annotationSources).toEqual({
    '["points",0]': [{ path: ["objects", 1] }],
    '["points",1]': [{ path: ["objects", 0] }],
  });
  expect(
    converted.find((event) => event.topic === "/objects/legacy")?.annotationSources,
  ).toBeUndefined();
  expect(emitAlert).toHaveBeenCalledWith(
    expect.anything(),
    { severity: "warn", message: "Source reference for unknown annotation" },
    "annotationSource",
  );
});
