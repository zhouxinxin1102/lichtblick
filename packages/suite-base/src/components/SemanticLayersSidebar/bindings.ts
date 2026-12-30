// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { Immutable, SettingsTree, SettingsTreeAction, SettingsTreeNode } from "@lichtblick/suite";

export type LayerBinding = {
  key: string;
  name: string;
  panelPath: string[];
  label: string;
  visible: boolean;
  groups: { id: string; label: string }[];
};

export type PanelLayers = {
  bindings: LayerBinding[];
  setVisibility: (names: readonly string[], options: { visible: boolean }) => void;
};

type Visibility = Record<string, boolean>;
type SaveVisibility = (changes: Visibility) => void;

// The adapter wraps the handler but preserves the root node. Keep renderer callbacks
// scoped to that snapshot without serializing them or extending the plugin API.
const projections = new WeakMap<Immutable<SettingsTreeNode>, PanelLayers>();

export function registerLayers(root: SettingsTreeNode, panel: PanelLayers): void {
  projections.set(root, panel);
}

export function panelLayers(tree?: Immutable<SettingsTree>): PanelLayers | undefined {
  const root = tree?.nodes.semanticLayers;
  return root && projections.get(root);
}

export function applyVisibility(panel: PanelLayers, visibility: Visibility): void {
  const show: string[] = [];
  const hide: string[] = [];
  for (const layer of panel.bindings) {
    const value = visibility[layer.key];
    if (typeof value === "boolean" && value !== layer.visible) {
      (value ? show : hide).push(layer.name);
    }
  }
  if (show.length > 0) {
    panel.setVisibility(show, { visible: true });
  }
  if (hide.length > 0) {
    panel.setVisibility(hide, { visible: false });
  }
}

function updateVisibility(
  action: SettingsTreeAction,
  bindings: LayerBinding[],
  save: SaveVisibility,
): boolean {
  if (action.action !== "update" || action.payload.input !== "boolean") {
    return false;
  }
  const { path, value } = action.payload;
  if (path[0] !== "semanticLayers" || path.at(-1) !== "visible" || typeof value !== "boolean") {
    return false;
  }
  const prefix = path.slice(0, -1);
  const changes: Visibility = {};
  for (const layer of bindings) {
    if (prefix.every((part, index) => layer.panelPath[index] === part)) {
      changes[layer.key] = value;
    }
  }
  if (Object.keys(changes).length === 0) {
    return false;
  }
  save(changes);
  return true;
}

export function withLayoutVisibility(
  tree: Immutable<SettingsTree> | undefined,
  save: SaveVisibility,
): Immutable<SettingsTree> | undefined {
  const panel = panelLayers(tree);
  if (!tree || !panel) {
    return tree;
  }
  return {
    ...tree,
    actionHandler(action) {
      if (!updateVisibility(action, panel.bindings, save)) {
        tree.actionHandler(action);
      }
    },
  };
}

export function mergedLayers(
  panels: PanelLayers[],
  visibility: Visibility | undefined,
  save: SaveVisibility,
  label: string,
): SettingsTree {
  const root: SettingsTreeNode = {
    label,
    enableVisibilityFilter: true,
    defaultExpansionState: "expanded",
  };
  const bindings: LayerBinding[] = [];
  const totals = new Map<SettingsTreeNode, { on: number; count: number }>();
  for (const panel of panels) {
    for (const layer of panel.bindings) {
      const path = ["semanticLayers"];
      let parent = root;
      const ancestors = [root];
      for (const group of layer.groups) {
        parent.children ??= {};
        parent = parent.children[group.id] ??= {
          label: group.label,
          defaultExpansionState: "expanded",
        };
        path.push(group.id);
        ancestors.push(parent);
      }
      parent.children ??= {};
      let leaf = parent.children[layer.key];
      if (!leaf) {
        leaf = parent.children[layer.key] = { label: layer.label };
        bindings.push({ ...layer, panelPath: [...path, layer.key] });
      }
      // Preserve conflicting legacy states until the first explicit toggle.
      for (const node of [...ancestors, leaf]) {
        const total = totals.get(node) ?? { on: 0, count: 0 };
        total.count++;
        if (visibility?.[layer.key] ?? layer.visible) {
          total.on++;
        }
        totals.set(node, total);
        node.visible = total.on === total.count;
        if (node !== leaf || (total.on > 0 && !node.visible)) {
          node.groupVisibility = node.visible ? "all" : total.on === 0 ? "none" : "mixed";
        }
      }
    }
  }
  return {
    nodes: { semanticLayers: root },
    enableFilter: true,
    actionHandler(action) {
      updateVisibility(action, bindings, save);
    },
  };
}
