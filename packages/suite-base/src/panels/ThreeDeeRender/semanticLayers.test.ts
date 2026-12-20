// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { Topic } from "@lichtblick/suite";

import { projectLayers } from "./semanticLayers";

it("scopes stable group IDs by owner and resolves conflicting labels by topic name", () => {
  const descriptor = (name: string, extensionId: string, en: string): Topic => ({
    name,
    schemaName: "foxglove.SceneUpdate",
    derivedOrigin: { sourceTopic: "/input", sourceSchema: "example", extensionId },
    semanticLayer: {
      id: "shape",
      displayName: { en: "Shape" },
      groupPath: [{ id: "objects", displayName: { en } }],
    },
  });
  const a = descriptor("/a", "first", "Objects");
  const b = descriptor("/b", "first", "Conflict");
  const c = descriptor("/c", "second", "Objects");
  const plain = { ...a, name: "/plain/derived", semanticLayer: undefined };
  const nodes = {
    topics: {
      children: {
        "/a": { visible: true },
        "/b": { visible: false },
        "/c": { visible: false },
        "/plain/derived": { visible: false },
      },
    },
  };
  const apply = jest.fn();
  const project = (topics: Topic[]) =>
    projectLayers(nodes, topics, ["topics", "/a"], jest.fn(), apply);
  expect(project([plain]).nodes).toBe(nodes);
  const tree = project([c, b, a, plain]);
  expect(Object.keys(tree.nodes.topics!.children!)).toEqual(["/plain/derived"]);
  const groups = tree.nodes.semanticLayers!.children!;
  expect(Object.values(groups).map((group) => group?.label)).toEqual(["Objects", "Objects"]);
  const renamed = project([descriptor("/a", "first", "Updated"), b, c]);
  expect(renamed.focusedPath).toEqual(tree.focusedPath);
  tree.actionHandler({
    action: "update",
    payload: {
      path: [...tree.focusedPath!.slice(0, -1), "visible"],
      input: "boolean",
      value: true,
    },
  });
  expect(apply).toHaveBeenCalledWith(["/a", "/b"], { visible: true });
});
