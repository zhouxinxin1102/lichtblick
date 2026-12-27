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
  expect(tree.nodes.semanticLayers?.actions).toBeUndefined();
  const groups = tree.nodes.semanticLayers!.children!;
  for (const group of Object.values(groups)) {
    expect(group?.renamable).toBeUndefined();
    expect(group?.fields).toBeUndefined();
    expect(group?.actions).toBeUndefined();
    for (const leaf of Object.values(group?.children ?? {})) {
      expect(leaf?.fields?.layerGroup).toBeUndefined();
    }
  }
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

it("combines plugin outputs in nested groups and follows updated declarations", () => {
  const parent = { id: "perception", displayName: { en: "Perception" } };
  const child = { id: "objects", displayName: { en: "Objects" } };
  const topics: Topic[] = ["/geometry", "/labels"].map((name) => ({
    name,
    schemaName: "foxglove.SceneUpdate",
    derivedOrigin: { sourceTopic: "/input", sourceSchema: "example", extensionId: "demo" },
    semanticLayer: { id: name.slice(1), displayName: { en: name }, groupPath: [parent, child] },
  }));
  const nodes = { topics: { children: {
    "/geometry": { visible: true }, "/labels": { visible: false },
  } } };
  const apply = jest.fn();
  const project = (descriptors: Topic[]) =>
    projectLayers(nodes, descriptors, ["topics", "/geometry"], jest.fn(), apply);
  const tree = project(topics);
  expect(tree.focusedPath).toHaveLength(4);
  tree.actionHandler({
    action: "update",
    payload: { path: [...tree.focusedPath!.slice(0, -1), "visible"], input: "boolean", value: true },
  });
  expect(apply).toHaveBeenCalledWith(["/geometry", "/labels"], { visible: true });
  const updated = project(topics.map((topic) => ({
    ...topic, semanticLayer: { ...topic.semanticLayer!, groupPath: [parent] },
  })));
  expect(updated.focusedPath).toHaveLength(3);
});

it("routes Image annotations and projected layers through their own settings", () => {
  const descriptor = (name: string, schemaName: string): Topic => ({
    name,
    schemaName,
    derivedOrigin: { sourceTopic: "/input", sourceSchema: "example", extensionId: "demo" },
    semanticLayer: {
      id: "objects",
      displayName: { en: name },
      groupPath: [{ id: "perception", displayName: { en: "Perception" } }],
    },
  });
  const a = descriptor("/boxes", "foxglove.ImageAnnotations");
  const b = descriptor("/other-boxes", "foxglove.ImageAnnotations");
  const scene = descriptor("/scene", "foxglove.SceneUpdate");
  const nodes = {
    topics: {
      children: { "/scene": { visible: true }, "/native-scene": { visible: false } },
    },
    imageAnnotations: {
      children: {
        "/boxes": { visible: false },
        "/other-boxes": { visible: true },
        "/native-boxes": { visible: false },
      },
    },
  };
  const dispatch = jest.fn();
  const setVisibility = jest.fn();
  const project = (
    { calibrated }: { calibrated: boolean },
    focusedPath = ["imageAnnotations", "/boxes"],
  ) =>
    projectLayers(
      nodes,
      [a, b, scene],
      focusedPath,
      dispatch,
      setVisibility,
      (topic) => {
        if (topic.schemaName === "foxglove.ImageAnnotations") {
          return "imageAnnotations";
        }
        return calibrated ? "topics" : undefined;
      },
    );

  const tree = project({ calibrated: true });
  expect(Object.keys(tree.nodes.imageAnnotations!.children!)).toEqual(["/native-boxes"]);
  expect(Object.keys(tree.nodes.topics!.children!)).toEqual(["/native-scene"]);
  expect(tree.nodes.semanticLayers?.groupVisibility).toBe("mixed");
  tree.actionHandler({
    action: "update",
    payload: { path: [...tree.focusedPath!, "visible"], input: "boolean", value: true },
  });
  expect(dispatch).toHaveBeenLastCalledWith({
    action: "update",
    payload: { path: ["imageAnnotations", "/boxes", "visible"], input: "boolean", value: true },
  });

  const projected = project({ calibrated: true }, ["topics", "/scene"]);
  projected.actionHandler({
    action: "update",
    payload: { path: [...projected.focusedPath!, "visible"], input: "boolean", value: false },
  });
  expect(dispatch).toHaveBeenLastCalledWith({
    action: "update",
    payload: { path: ["topics", "/scene", "visible"], input: "boolean", value: false },
  });

  const uncalibrated = project({ calibrated: false });
  expect(Object.keys(uncalibrated.nodes.topics!.children!)).toEqual(["/native-scene"]);
  uncalibrated.actionHandler({
    action: "update",
    payload: { path: ["semanticLayers", "visible"], input: "boolean", value: true },
  });
  expect(setVisibility).toHaveBeenCalledWith(["/boxes", "/other-boxes"], { visible: true });
});

it("keeps a processor switch in its group when its inputs are missing", () => {
  const name = "/data-processor/local/demo/pair/scene";
  const topic: Topic = {
    name,
    schemaName: "foxglove.SceneUpdate",
    semanticLayer: { id: "pair", displayName: { en: "Pair" }, groupPath: [] },
    processorOrigin: { extensionId: "demo", status: "Missing topic: /right" },
  };
  const makeTree = (status: string) =>
    projectLayers(
      { topics: { children: { [name]: { visible: true } } } },
      [{ ...topic, processorOrigin: { ...topic.processorOrigin!, status } }],
      ["topics", name],
      jest.fn(),
      jest.fn(),
    );
  const missing = makeTree("Missing topic: /right");
  const ready = makeTree("Output available");
  expect(missing.focusedPath).toEqual(ready.focusedPath);
  expect(missing.nodes.semanticLayers?.children?.["t" + name]).toMatchObject({
    label: "Pair",
    visible: true,
    fields: { processorStatus: { value: "Missing topic: /right" } },
  });
});
