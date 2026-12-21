// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { parseJsonSchema } from "@lichtblick/mcap-support";
import demoSchema from "@lichtblick/suite-base/builtinExtensions/demoObjects.schema.json";
import { messagePathStructures } from "@lichtblick/suite-base/components/MessagePathSyntax/messagePathsForDatatype";
import { copyMessageReplacer } from "@lichtblick/suite-base/panels/RawMessagesCommon/copyMessageReplacer";
import { RosDatatypes } from "@lichtblick/suite-base/types/RosDatatypes";
import { enumValuesByDatatypeAndField } from "@lichtblick/suite-base/util/enums";

import { enumLabel } from "./enumLabel";
import { getValueLabels } from "./utils";

function definitions(active: string): RosDatatypes {
  return new Map([
    [
      "Objects",
      { definitions: [{ name: "objects", type: "Object", isComplex: true, isArray: true }] },
    ],
    [
      "Object",
      {
        definitions: [
          { name: "left", type: "Left", isComplex: true },
          { name: "right", type: "Right", isComplex: true },
          { name: "regular", type: "int32" },
        ],
      },
    ],
    [
      "Left",
      {
        definitions: [
          { name: active, type: "int32", isConstant: true, value: 2 },
          { name: "state", type: "int32" },
        ],
      },
    ],
    [
      "Right",
      {
        definitions: [
          { name: "MOVING", type: "int32", isConstant: true, value: 2 },
          { name: "state", type: "int32" },
        ],
      },
    ],
  ]);
}

it("uses the complete field path equally for a subtree and a full message, with Raw Messages labels", () => {
  const types = definitions("ACTIVE");
  const root = messagePathStructures(types).Objects;
  const mapping = enumValuesByDatatypeAndField(types);
  for (const index of [0, 2, 1]) {
    const prefix = ["objects", index];
    const subtree = enumLabel(root, mapping, [...prefix, "left", "state"], 2n);
    expect(subtree).toBe("ACTIVE");
    expect(enumLabel(root, mapping, ["objects", index, "right", "state"], 2)).toBe("MOVING");
    expect(enumLabel(root, mapping, [...prefix, "regular"], 2)).toBeUndefined();
    expect(enumLabel(root, mapping, [...prefix, "left", "state"], 99)).toBeUndefined();
    expect(
      getValueLabels({ constantName: subtree, itemValue: 2n, label: "2", keyPath: ["state"] })
        .itemLabel,
    ).toBe("2 (ACTIVE)");
  }
  expect(JSON.stringify({ state: 2, precise: 1234567890123456789n }, copyMessageReplacer)).toBe(
    '{"state":2,"precise":"1234567890123456789"}',
  );
  expect(enumLabel(undefined, mapping, ["state"], 2)).toBeUndefined();
  expect(enumLabel(root, {}, ["objects", 0, "left", "state"], 2)).toBeUndefined();
  const replacement = definitions("REPLACED");
  expect(
    enumLabel(
      messagePathStructures(replacement).Objects,
      enumValuesByDatatypeAndField(replacement),
      ["objects", 1, "left", "state"],
      2,
    ),
  ).toBe("REPLACED");
});

it("preserves Raw Messages ambiguity rather than choosing an arbitrary constant", () => {
  const types = definitions("ACTIVE");
  types
    .get("Left")!
    .definitions.unshift({ name: "OTHER", type: "int32", isConstant: true, value: 2 });
  expect(
    enumLabel(
      messagePathStructures(types).Objects,
      enumValuesByDatatypeAndField(types),
      ["objects", 0, "left", "state"],
      2,
    ),
  ).toBe("<multiple constants match>");
});

it.each([
  "foxglove",
  "webviz",
])("reuses %s enum annotations and retains root constant fallback", (annotation) => {
  const types: RosDatatypes = new Map([
    ["Enum", { definitions: [{ name: "ENABLED", type: "int32", isConstant: true, value: 2 }] }],
    [
      "Object",
      {
        definitions: [
          { name: `state__${annotation}_enum`, type: "Enum", isComplex: true },
          { name: "state", type: "int32" },
          { name: "regular", type: "int32" },
        ],
      },
    ],
  ]);
  const mapping = enumValuesByDatatypeAndField(types);
  const root = messagePathStructures(types).Object;
  expect(enumLabel(root, mapping, ["state"], 2)).toBe("ENABLED");
  expect(enumLabel(root, mapping, ["regular"], 2)).toBeUndefined();
  expect(enumLabel(root, mapping, [], 2, "EXPLICIT_CONSTANT")).toBe("EXPLICIT_CONSTANT");
});

it("labels nested repeated fields from the actual public MCAP demo's supported JSON schema parser", () => {
  const { datatypes } = parseJsonSchema(demoSchema, "demo.Objects");
  const root = messagePathStructures(datatypes)["demo.Objects"];
  const mapping = enumValuesByDatatypeAndField(datatypes);
  for (const index of [0, 1]) {
    expect(enumLabel(root, mapping, ["objects", index, "attributes", "state"], 2)).toBe("ACTIVE");
    expect(enumLabel(root, mapping, ["objects", index, "attributes", "motion", "state"], 2)).toBe(
      "MOVING",
    );
    expect(enumLabel(root, mapping, ["objects", index, "attributes", "score"], 2)).toBeUndefined();
    expect(enumLabel(root, mapping, ["objects", index, "attributes", "state"], 99)).toBeUndefined();
  }
});
