/** @jest-environment jsdom */
// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { fireEvent, render, screen } from "@testing-library/react";

import { PanelStateStore } from "@lichtblick/suite-base/context/PanelStateContext";
import { PanelStateContextProvider } from "@lichtblick/suite-base/providers/PanelStateContextProvider";
import PanelSetup from "@lichtblick/suite-base/stories/PanelSetup";

import SemanticLayersSidebar from ".";

jest.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

jest.mock("@lichtblick/suite-base/context/CurrentLayoutContext", () => ({
  __esModule: true,
  ...jest.requireActual("@lichtblick/suite-base/context/CurrentLayoutContext"),
  useSelectedPanels: () => {
    const [selectedPanelIds, setSelectedPanelIds] = jest
      .requireActual<typeof import("react")>("react")
      .useState<string[]>([]);
    return { selectedPanelIds, setSelectedPanelIds };
  },
}));

function setup(settingsTrees: PanelStateStore["settingsTrees"]) {
  return render(
    <PanelSetup>
      <PanelStateContextProvider initialState={{ settingsTrees }}>
        <SemanticLayersSidebar />
      </PanelStateContextProvider>
    </PanelSetup>,
  );
}

function layers(label: string) {
  return {
    actionHandler: jest.fn(),
    nodes: {
      semanticLayers: { label, visible: true },
      topics: { label: "Raw topics" },
    },
  };
}

describe("SemanticLayersSidebar", () => {
  it("ignores unmounted and unsupported panels", () => {
    setup({ "3D!old": undefined, "Plot!1": layers("Plot") });
    expect(screen.getByText("noLayerPanel")).toBeDefined();
  });

  it("distinguishes a panel with no layers", () => {
    setup({ "Image!1": { nodes: {}, actionHandler: jest.fn() } });
    expect(screen.getByText("noSemanticLayers")).toBeDefined();
  });

  it("shows only the semantic subtree of the sole supported panel", () => {
    setup({ "3D!1": layers("Objects"), "Plot!1": layers("Plot") });
    expect(screen.getByText("Objects")).toBeDefined();
    expect(screen.queryByText("Raw topics")).toBeNull();
  });

  it("routes changes only to the chosen panel", () => {
    const scene = layers("Objects");
    const camera = layers("Annotations");
    setup({ "3D!1": scene, "Image!1": camera });
    fireEvent.mouseDown(screen.getByRole("combobox"));
    fireEvent.click(screen.getByRole("option", { name: /Image/ }));
    expect(screen.getByText("Annotations")).toBeDefined();
    fireEvent.click(screen.getByRole("checkbox"));
    expect(camera.actionHandler).toHaveBeenCalledWith({
      action: "update",
      payload: {
        input: "boolean",
        path: ["semanticLayers", "visible"],
        value: false,
      },
    });
    expect(scene.actionHandler).not.toHaveBeenCalled();
  });
});
