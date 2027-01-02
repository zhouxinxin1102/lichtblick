// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { DEFAULT_DECK_PANEL_CONFIG, DeckPanelConfig } from "./types";
import {
  applyGroupVisibilityToggle,
  applyTopicColorOverride,
  isTopicVisible,
} from "./visibilityState";

describe("visibilityState", () => {
  it("hides all children when parent group is closed and restores prior selection when reopened", () => {
    const groupLeaves = [
      "/perception/vehicle/bbox",
      "/perception/vehicle/trajectory",
      "/perception/vehicle/text",
    ];
    let config: DeckPanelConfig = {
      ...DEFAULT_DECK_PANEL_CONFIG,
      topics: {
        "/perception/vehicle/bbox": { visible: true },
        "/perception/vehicle/trajectory": { visible: false },
        "/perception/vehicle/text": { visible: true },
      },
    };

    // Turn off parent group -> all children become hidden
    config = applyGroupVisibilityToggle(config, "perception.vehicle", groupLeaves, {
      visible: false,
    });
    expect(isTopicVisible(config, "/perception/vehicle/bbox")).toBe(false);
    expect(isTopicVisible(config, "/perception/vehicle/trajectory")).toBe(false);
    expect(isTopicVisible(config, "/perception/vehicle/text")).toBe(false);

    // Turn parent group back on -> prior child selection is restored
    config = applyGroupVisibilityToggle(config, "perception.vehicle", groupLeaves, {
      visible: true,
    });
    expect(isTopicVisible(config, "/perception/vehicle/bbox")).toBe(true);
    expect(isTopicVisible(config, "/perception/vehicle/trajectory")).toBe(false);
    expect(isTopicVisible(config, "/perception/vehicle/text")).toBe(true);
  });

  it("isolates same-named layers on different topics and supports color override + reset", () => {
    let config: DeckPanelConfig = {
      ...DEFAULT_DECK_PANEL_CONFIG,
      topics: {
        "/front/vehicles": { visible: true },
        "/rear/vehicles": { visible: true },
      },
    };

    config = applyTopicColorOverride(config, "/front/vehicles", "#ff0044");
    expect(config.topics["/front/vehicles"]?.color).toBe("#ff0044");
    expect(config.topics["/rear/vehicles"]?.color).toBeUndefined();

    // Resetting color restores default (undefined)
    config = applyTopicColorOverride(config, "/front/vehicles", undefined);
    expect(config.topics["/front/vehicles"]?.color).toBeUndefined();
  });
});
