// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { Topic } from "@lichtblick/suite";

import { SemanticLayerOrganization, projectLayers } from "./semanticLayers";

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
  const d = { ...descriptor("/d", "first", "Objects"), schemaName: "foxglove.PointCloud" };
  const plain = { ...a, name: "/plain/derived", semanticLayer: undefined };
  const nodes = {
    topics: {
      children: {
        "/a": { visible: true },
        "/b": { visible: false },
        "/c": { visible: false },
        "/d": { visible: true },
        "/plain/derived": { visible: false },
      },
    },
  };
  const apply = jest.fn();
  const project = (topics: Topic[]) =>
    projectLayers(nodes, topics, ["topics", "/a"], jest.fn(), apply);
  expect(project([plain]).nodes).toBe(nodes);
  const tree = project([c, b, a, d, plain]);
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
  expect(apply).toHaveBeenCalledWith(["/a", "/b", "/d"], { visible: true });
});

it("persists nested business groups and routes same-schema topics independently after moves", () => {
  const topics = ["/lanes", "/curbs"].map(
    (name): Topic => ({
      name,
      schemaName: "foxglove.SceneUpdate",
      derivedOrigin: { sourceTopic: name, sourceSchema: "example", extensionId: "demo" },
      semanticLayer: {
        id: "shape",
        displayName: { en: "Shape" },
        groupPath: [{ id: "objects", displayName: { en: "Objects" } }],
      },
    }),
  );
  const nodes = {
    topics: {
      children: {
        "/lanes": { visible: true },
        "/curbs": { visible: false },
      },
    },
  };
  const dispatch = jest.fn();
  const setVisibility = jest.fn();
  let organization: SemanticLayerOrganization | undefined;
  const root = ["semanticLayers"];
  const project = (topic = "/lanes") =>
    projectLayers(
      nodes,
      topics,
      ["topics", topic],
      dispatch,
      setVisibility,
      organization,
      (update) => {
        update((organization ??= {}));
      },
    );
  const createGroup = (path: string[], label: string) => {
    const before = new Set(Object.keys(organization?.groups ?? {}));
    project().actionHandler({
      action: "perform-node-action",
      payload: { path, id: "add-group" },
    });
    const id = Object.keys(organization?.groups ?? {}).find((key) => !before.has(key))!;
    project().actionHandler({
      action: "update",
      payload: { path: [...path, id, "label"], input: "string", value: label },
    });
    return id;
  };
  const major = createGroup(root, "Perception");
  const middle = createGroup([...root, major], "Road");
  const minor = createGroup([...root, major, middle], "Lanes");
  const other = createGroup(root, "Debug");
  const moveTopic = (name: string, value: string) => {
    const tree = project(name);
    tree.actionHandler({
      action: "update",
      payload: { path: [...tree.focusedPath!, "layerGroup"], input: "select", value },
    });
  };
  moveTopic("/lanes", minor);
  moveTopic("/curbs", middle);

  let tree = project();
  expect(tree.focusedPath).toEqual([...root, major, middle, minor, "t/lanes"]);
  expect(tree.nodes.semanticLayers!.children![major]?.groupVisibility).toBe("mixed");
  expect(
    tree.nodes.semanticLayers!.children![major]?.children?.[middle]?.children?.[minor]?.label,
  ).toBe("Lanes");
  tree.actionHandler({
    action: "update",
    payload: { path: [...root, major, "groupParent"], input: "select", value: minor },
  });
  expect(project().focusedPath).toEqual(tree.focusedPath);
  tree.actionHandler({
    action: "update",
    payload: {
      path: [...root, major, middle, minor, "groupParent"],
      input: "select",
      value: other,
    },
  });

  // Exercise the same JSON round trip used by Layout persistence.
  organization = JSON.parse(JSON.stringify(organization)!) as SemanticLayerOrganization;
  tree = project();
  expect(tree.focusedPath).toEqual([...root, other, minor, "t/lanes"]);
  expect(project("/curbs").focusedPath).toEqual([...root, major, middle, "t/curbs"]);
  expect(tree.nodes.semanticLayers!.children![other]?.groupVisibility).toBe("all");
  tree.actionHandler({
    action: "update",
    payload: { path: [...root, other, "visible"], input: "boolean", value: false },
  });
  expect(setVisibility).toHaveBeenCalledWith(["/lanes"], { visible: false });
  tree.actionHandler({
    action: "update",
    payload: { path: [...tree.focusedPath!, "visible"], input: "boolean", value: false },
  });
  expect(dispatch).toHaveBeenCalledWith({
    action: "update",
    payload: { path: ["topics", "/lanes", "visible"], input: "boolean", value: false },
  });
  moveTopic("/lanes", "default");
  expect(project().focusedPath).toEqual([...root, 'g[null,"demo","objects"]', "t/lanes"]);
});
