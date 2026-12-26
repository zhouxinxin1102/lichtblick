// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import memoizeWeak from "memoize-weak";
import { v4 as uuid } from "uuid";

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

export type SemanticLayerOrganization = {
  groups?: Record<string, { label?: string; parent?: string } | undefined>;
  topicGroups?: Record<string, string | undefined>;
};

const ROOT = "root";
const DEFAULT_GROUP = "default";
const ADD_GROUP = { type: "action", id: "add-group", label: "Add group" } as const;

export type SemanticLayerCategory = "topics" | "imageAnnotations";

export function projectLayers(
  nodes: SettingsTreeNodes,
  topics: readonly Topic[],
  focusedPath: readonly string[] | undefined,
  dispatch: (action: SettingsTreeAction) => void,
  setVisibility: (names: readonly string[], options: { visible: boolean }) => void,
  organization?: SemanticLayerOrganization,
  updateOrganization?: (update: (draft: SemanticLayerOrganization) => void) => void,
  categoryForTopic: (topic: Topic) => SemanticLayerCategory | undefined = () => "topics",
): SettingsTree {
  const childrenByCategory = {
    topics: { ...nodes.topics?.children },
    imageAnnotations: { ...nodes.imageAnnotations?.children },
  };
  const categories = new Map<string, SemanticLayerCategory>();
  const suppressed: string[] = [];
  const root: SettingsTreeNode = {
    label: "Semantic layers",
    enableVisibilityFilter: true,
    defaultExpansionState: "expanded",
    actions: updateOrganization ? [ADD_GROUP] : undefined,
  };
  const groups = new Map([[ROOT, { node: root, names: [] as string[], on: 0, parent: ROOT }]]);
  const paths = new Map<string, string[]>();
  const siblings = new Map<string, SettingsTreeNode[]>();
  const topicKeys = new Map<string, string>();
  const defaultGroups = new Map<string, string>();
  // Technical name order breaks ties for conflicting group translations.
  const layerTopics = topics
    .filter((topic) => {
      if (
        topic.semanticLayer == undefined ||
        (topic.derivedOrigin == undefined && topic.processorOrigin == undefined)
      ) {
        return false;
      }
      const category = categoryForTopic(topic);
      if (category == undefined) {
        if (Object.hasOwn(childrenByCategory.topics, topic.name)) {
          delete childrenByCategory.topics[topic.name];
          suppressed.push(topic.name);
        }
        return false;
      }
      const children = childrenByCategory[category];
      if (!Object.hasOwn(children, topic.name) || children[topic.name] == undefined) {
        return false;
      }
      categories.set(topic.name, category);
      return true;
    })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const { name, semanticLayer: layer, derivedOrigin, processorOrigin } of layerTopics) {
    const origin = derivedOrigin ?? processorOrigin;
    if (!layer || !origin) {
      continue;
    }
    const ids = [];
    let parent = ROOT;
    for (const part of layer.groupPath) {
      ids.push(part.id);
      const id = "g" + JSON.stringify([origin.extensionNamespace, origin.extensionId, ...ids])!;
      if (!groups.has(id)) {
        groups.set(id, {
          node: { label: label(part), defaultExpansionState: "expanded" },
          names: [],
          on: 0,
          parent,
        });
      }
      parent = id;
    }
    defaultGroups.set(name, parent);
  }
  for (const [id, override] of Object.entries(organization?.groups ?? {})) {
    if (id.startsWith("u") && !groups.has(id)) {
      groups.set(id, {
        node: { label: "New group", defaultExpansionState: "expanded" },
        names: [],
        on: 0,
        parent: ROOT,
      });
    }
    const group = groups.get(id);
    if (group && id !== ROOT) {
      group.node.label = override?.label ?? group.node.label;
    }
  }

  for (const [id, group] of groups) {
    const parent = organization?.groups?.[id]?.parent;
    if (id !== ROOT && parent != undefined && groups.has(parent)) {
      group.parent = parent;
    }
  }

  function ancestors(id: string): string[] {
    const chain = [];
    const visited = new Set<string>();
    for (let cursor = id; cursor !== ROOT; cursor = groups.get(cursor)!.parent) {
      if (visited.has(cursor)) {
        return [];
      }
      visited.add(cursor);
      chain.push(cursor);
    }
    return chain.reverse();
  }
  // Recover layouts containing invalid parent cycles before projecting or editing them.
  const cyclic = [...groups.keys()].filter((id) => id !== ROOT && ancestors(id).length === 0);
  for (const id of cyclic) {
    groups.get(id)!.parent = ROOT;
  }
  const groupPaths = new Map([...groups.keys()].map((id) => [id, ancestors(id)]));
  const options = [...groups].map(([value]) => ({
    value,
    label:
      value === ROOT
        ? "Top level"
        : groupPaths
            .get(value)!
            .map((id) => {
              const title = groups.get(id)!.node.label?.trim() ?? "";
              return title.length === 0 ? "Unnamed group" : title;
            })
            .join(" / "),
  }));
  function parentOptions(id: string) {
    return options.filter(({ value }) => !groupPaths.get(value)!.includes(id));
  }
  for (const [id, group] of groups) {
    if (id === ROOT) {
      continue;
    }
    const parent = groups.get(group.parent)!.node;
    parent.children ??= {};
    parent.children[id] = group.node;
    if (updateOrganization) {
      group.node.renamable = true;
      group.node.actions = [ADD_GROUP];
      group.node.fields = {
        groupParent: {
          input: "select",
          label: "Parent group",
          options: parentOptions(id),
          value: group.parent,
        },
      };
    }
  }
  for (const { name, semanticLayer: layer, derivedOrigin, processorOrigin } of layerTopics) {
    const origin = derivedOrigin ?? processorOrigin;
    if (!layer || !origin) {
      continue;
    }
    const children = childrenByCategory[categories.get(name)!];
    const canonical = children[name]!;
    delete children[name];
    const topicKey = JSON.stringify([
      origin.extensionNamespace,
      origin.extensionId,
      layer.id,
      name,
    ])!;
    topicKeys.set(name, topicKey);
    const override = organization?.topicGroups?.[topicKey];
    const id = override != undefined && groups.has(override) ? override : defaultGroups.get(name)!;
    const parents = groupPaths.get(id)!;
    const node = groups.get(id)!.node;
    const path = ["semanticLayers", ...parents];
    for (const groupId of [ROOT, ...parents]) {
      const group = groups.get(groupId)!;
      group.names.push(name);
      if (canonical.visible === true) {
        group.on++;
      }
      group.node.visible = group.on === group.names.length;
      group.node.groupVisibility = group.node.visible ? "all" : group.on === 0 ? "none" : "mixed";
    }
    const title = label(layer);
    const key = "t" + name;
    const leaf: SettingsTreeNode = {
      ...canonical,
      error:
        canonical.error ?? (processorOrigin?.failed === true ? processorOrigin.status : undefined),
      label: title,
      fields: {
        ...canonical.fields,
        ...(updateOrganization && {
          layerGroup: {
            input: "select" as const,
            label: "Group",
            value: override != undefined && groups.has(override) ? override : DEFAULT_GROUP,
            options: [{ label: "Plugin default", value: DEFAULT_GROUP }, ...options],
          },
        }),
        derivedTopic: {
          input: "string",
          label: "Derived topic",
          value: name,
          help: name,
          disabled: true,
        },
        ...(derivedOrigin && {
          sourceTopic: {
            input: "string",
            label: "Source topic",
            value: derivedOrigin.sourceTopic,
            help: derivedOrigin.sourceTopic,
            disabled: true,
          },
        }),
        ...(processorOrigin && {
          processorStatus: {
            input: "string",
            label: "Status",
            value: processorOrigin.status,
            disabled: true,
          },
        }),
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
  if (suppressed.length === 0 && !updateOrganization && paths.size === 0) {
    return { nodes, focusedPath, actionHandler: dispatch };
  }
  for (const matches of siblings.values()) {
    if (matches.length > 1) {
      for (const leaf of matches) {
        leaf.label = `${leaf.label} (${leaf.fields?.derivedTopic?.value})`;
      }
    }
  }
  const focus =
    focusedPath?.[0] === "topics" || focusedPath?.[0] === "imageAnnotations"
      ? paths.get(focusedPath[1]!)
      : undefined;
  function canonicalPath(path: readonly string[]) {
    if (path[0] !== "semanticLayers") {
      return path;
    }
    const index = path.findIndex((k, i) => i > 0 && k.startsWith("t"));
    if (index < 0) {
      return path;
    }
    const name = path[index]!.slice(1);
    const category = categories.get(name);
    return category == undefined ? path : [category, name, ...path.slice(index + 1)];
  }
  function actionHandler(action: SettingsTreeAction) {
    const path = action.payload.path;
    if (path[0] !== "semanticLayers") {
      dispatch(action);
      return;
    }
    const nodePath = action.action === "update" ? path.slice(0, -1) : path;
    const nodeId = nodePath.length === 1 ? ROOT : nodePath.at(-1)!;
    const group = groups.get(nodeId);
    if (updateOrganization) {
      if (group && action.action === "perform-node-action" && action.payload.id === ADD_GROUP.id) {
        updateOrganization((draft) => {
          (draft.groups ??= {})["u" + uuid()] = { parent: nodeId };
        });
        return;
      }
      if (action.action === "update") {
        const { value } = action.payload;
        const field = path.at(-1);
        if (group && nodeId !== ROOT && field === "label" && typeof value === "string") {
          updateOrganization((draft) => {
            const overrides = (draft.groups ??= {});
            (overrides[nodeId] ??= {}).label = value;
          });
          return;
        }
        if (group && nodeId !== ROOT && field === "groupParent" && typeof value === "string") {
          if (parentOptions(nodeId).some((option) => option.value === value)) {
            updateOrganization((draft) => {
              const overrides = (draft.groups ??= {});
              (overrides[nodeId] ??= {}).parent = value;
            });
          }
          return;
        }
        if (nodeId.startsWith("t") && field === "layerGroup" && typeof value === "string") {
          const key = topicKeys.get(nodeId.slice(1));
          if (key && (value === DEFAULT_GROUP || groups.has(value))) {
            updateOrganization((draft) => {
              const topicGroups = (draft.topicGroups ??= {});
              if (value === DEFAULT_GROUP) {
                delete topicGroups[key];
              } else {
                topicGroups[key] = value;
              }
            });
          }
          return;
        }
      }
    }
    if (
      group &&
      group.names.length > 0 &&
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
    nodes: {
      ...nodes,
      ...(nodes.topics && { topics: { ...nodes.topics, children: childrenByCategory.topics } }),
      ...(nodes.imageAnnotations && {
        imageAnnotations: {
          ...nodes.imageAnnotations,
          children: childrenByCategory.imageAnnotations,
        },
      }),
      semanticLayers: root,
    },
    focusedPath: focus && focusedPath ? mapFocus(focusedPath, ...focus) : focusedPath,
    actionHandler,
  };
}
