// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import tinycolor from "tinycolor2";

import { DeckPanelConfig, DeckTopicConfig } from "./types";

export function parseRgbaColor(
  color: string | undefined,
): [number, number, number, number] | undefined {
  if (color == undefined || color.trim().length === 0) {
    return undefined;
  }
  const parsed = tinycolor(color);
  if (!parsed.isValid()) {
    return undefined;
  }
  const rgba = parsed.toRgb();
  return [
    Math.max(0, Math.min(255, Math.round(rgba.r))),
    Math.max(0, Math.min(255, Math.round(rgba.g))),
    Math.max(0, Math.min(255, Math.round(rgba.b))),
    Math.max(0, Math.min(255, Math.round(rgba.a * 255))),
  ];
}

export function isTopicVisible(config: DeckPanelConfig, topicName: string): boolean {
  return config.topics[topicName]?.visible === true;
}

/**
 * Toggles a parent semantic group:
 * - Turning OFF saves each child topic's prior visibility and hides all children.
 * - Turning ON restores the saved child visibility if at least one child was previously visible;
 *   otherwise enables all children in the group.
 */
export function applyGroupVisibilityToggle(
  config: DeckPanelConfig,
  groupId: string,
  leafTopicNames: readonly string[],
  options: { visible: boolean },
): DeckPanelConfig {
  const { visible } = options;
  const nextTopics: Record<string, DeckTopicConfig | undefined> = { ...config.topics };
  const nextSaved: Record<string, Record<string, boolean> | undefined> = {
    ...config.groupSavedVisibility,
  };

  if (!visible) {
    const snapshot: Record<string, boolean> = {};
    for (const name of leafTopicNames) {
      snapshot[name] = config.topics[name]?.visible === true;
      nextTopics[name] = {
        ...nextTopics[name],
        visible: false,
      };
    }
    nextSaved[groupId] = snapshot;
  } else {
    const saved = nextSaved[groupId];
    const hasSavedVisible =
      saved != undefined && leafTopicNames.some((name) => saved[name] === true);

    for (const name of leafTopicNames) {
      const restoredVisible = hasSavedVisible ? saved[name] === true : true;
      nextTopics[name] = {
        ...nextTopics[name],
        visible: restoredVisible,
      };
    }
    delete nextSaved[groupId];
  }

  return {
    ...config,
    topics: nextTopics,
    groupSavedVisibility: nextSaved,
  };
}

/**
 * Sets visibility for an explicit list of topics (e.g. from SemanticLayersSidebar sync or single-leaf toggle).
 * When called with a single leaf topic, updates only that topic cleanly without colliding with other topics.
 */
export function applyTopicsVisibility(
  config: DeckPanelConfig,
  topicNames: readonly string[],
  options: { visible: boolean },
): DeckPanelConfig {
  const { visible } = options;
  const nextTopics: Record<string, DeckTopicConfig | undefined> = { ...config.topics };
  for (const name of topicNames) {
    nextTopics[name] = {
      ...nextTopics[name],
      visible,
    };
  }
  return {
    ...config,
    topics: nextTopics,
  };
}

/**
 * Sets or resets (`undefined` / empty string) the color override for a specific topic.
 * Strictly keyed by full topic name so same-named layers on different topics never collide.
 */
export function applyTopicColorOverride(
  config: DeckPanelConfig,
  topicName: string,
  color: string | undefined,
): DeckPanelConfig {
  const normalizedColor = color != undefined && color.trim().length > 0 ? color : undefined;
  return {
    ...config,
    topics: {
      ...config.topics,
      [topicName]: {
        ...config.topics[topicName],
        color: normalizedColor,
      },
    },
  };
}

export function applyTopicOutlinesToggle(
  config: DeckPanelConfig,
  topicName: string,
  options: { showOutlines: boolean },
): DeckPanelConfig {
  return {
    ...config,
    topics: {
      ...config.topics,
      [topicName]: {
        ...config.topics[topicName],
        showOutlines: options.showOutlines,
      },
    },
  };
}

export function applyTopicSelectedIdVariable(
  config: DeckPanelConfig,
  topicName: string,
  selectedIdVariable: string | undefined,
): DeckPanelConfig {
  const trimmed = selectedIdVariable?.trim();
  return {
    ...config,
    topics: {
      ...config.topics,
      [topicName]: {
        ...config.topics[topicName],
        selectedIdVariable: trimmed && trimmed.length > 0 ? trimmed : undefined,
      },
    },
  };
}
