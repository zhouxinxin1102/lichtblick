// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import memoizeWeak from "memoize-weak";

import {
  SemanticLabel,
  SettingsTree,
  SettingsTreeAction,
  SettingsTreeNode,
  SettingsTreeNodes,
  Topic,
} from "@lichtblick/suite";

// Keep the mapped path stable for one explicit focus request across settings refreshes.
const mapFocus = memoizeWeak((_request: readonly string[], ...path: string[]) => path);

function label({ displayName: { en, zh } }: SemanticLabel): string {
  return zh == undefined ? en : `${zh} / ${en}`;
}

export function projectLayers(
  nodes: SettingsTreeNodes,
  topics: readonly Topic[],
  focusedPath: readonly string[] | undefined,
  dispatch: (action: SettingsTreeAction) => void,
  setVisibility: (names: readonly string[], options: { visible: boolean }) => void,
): SettingsTree {
  const flat = { ...nodes.topics?.children };
  const root: SettingsTreeNode = {
    label: "Semantic layers",
    enableVisibilityFilter: true,
    defaultExpansionState: "expanded",
  };
  const groups = new Map<string, { node: SettingsTreeNode; names: string[]; on: number }>();
  const paths = new Map<string, string[]>();
  const siblings = new Map<string, SettingsTreeNode[]>();
  // Technical name order breaks ties for conflicting group translations.
  for (const topic of topics
    .filter((t) => t.semanticLayer && flat[t.name])
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const { name, semanticLayer: layer, derivedOrigin: origin } = topic;
    if (!layer || !origin) {
      continue;
    }
    const canonical = flat[name]!;
    delete flat[name];
    let node = root;
    const path = ["semanticLayers"];
    function include(parent: SettingsTreeNode) {
      const key = JSON.stringify(path)!;
      const group = groups.get(key) ?? { node: parent, names: [], on: 0 };
      group.names.push(name);
      if (canonical.visible === true) {
        group.on++;
      }
      group.node.visible = group.on === group.names.length;
      group.node.groupVisibility = group.node.visible ? "all" : group.on === 0 ? "none" : "mixed";
      groups.set(key, group);
    }
    include(node);
    for (const part of layer.groupPath) {
      const key = "g" + JSON.stringify([origin.extensionNamespace, origin.extensionId, part.id])!;
      path.push(key);
      node.children ??= {};
      node = node.children[key] ??= { label: label(part), defaultExpansionState: "expanded" };
      include(node);
    }
    const title = label(layer);
    const key = "t" + name;
    const leaf: SettingsTreeNode = {
      ...canonical,
      label: title,
      fields: {
        ...canonical.fields,
        derivedTopic: {
          input: "string",
          label: "Derived topic",
          value: name,
          help: name,
          disabled: true,
        },
        sourceTopic: {
          input: "string",
          label: "Source topic",
          value: origin.sourceTopic,
          help: origin.sourceTopic,
          disabled: true,
        },
      },
    };
    node.children ??= {};
    node.children[key] = leaf;
    const bucket = JSON.stringify([...path, title])!;
    const matches = siblings.get(bucket) ?? [];
    matches.push(leaf);
    siblings.set(bucket, matches);
    paths.set(name, [...path, key]);
  }
  if (paths.size === 0) {
    return { nodes, focusedPath, actionHandler: dispatch };
  }
  for (const matches of siblings.values()) {
    if (matches.length > 1) {
      for (const leaf of matches) {
        leaf.label = `${leaf.label} (${leaf.fields?.derivedTopic?.value})`;
      }
    }
  }
  const focus = focusedPath?.[0] === "topics" ? paths.get(focusedPath[1]!) : undefined;
  function canonicalPath(path: readonly string[]) {
    if (path[0] !== "semanticLayers") {
      return path;
    }
    const index = path.findIndex((k) => k.startsWith("t"));
    if (index < 0) {
      return path;
    }
    const name = path[index]!.slice(1);
    return ["topics", name, ...path.slice(index + 1)];
  }
  function actionHandler(action: SettingsTreeAction) {
    const path = action.payload.path;
    if (path[0] !== "semanticLayers") {
      dispatch(action);
      return;
    }
    const group = groups.get(JSON.stringify(path.slice(0, -1))!);
    if (
      group &&
      path.at(-1) === "visible" &&
      action.action === "update" &&
      action.payload.input === "boolean"
    ) {
      setVisibility(group.names, { visible: action.payload.value === true });
      return;
    }
    const mapped = canonicalPath(path);
    if (mapped === path) {
      return;
    }
    if (action.action === "reorder-node") {
      dispatch({
        ...action,
        payload: { path: mapped, targetPath: canonicalPath(action.payload.targetPath) },
      });
    } else if (action.action === "update") {
      dispatch({ action: "update", payload: { ...action.payload, path: mapped } });
    } else {
      dispatch({ ...action, payload: { ...action.payload, path: mapped } });
    }
  }
  return {
    nodes: { ...nodes, topics: { ...nodes.topics, children: flat }, semanticLayers: root },
    focusedPath: focus && focusedPath ? mapFocus(focusedPath, ...focus) : focusedPath,
    actionHandler,
  };
}
