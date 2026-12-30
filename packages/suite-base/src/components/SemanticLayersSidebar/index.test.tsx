/** @jest-environment jsdom */
// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { fireEvent, render, screen } from "@testing-library/react";

import { SettingsTreeAction, Topic } from "@lichtblick/suite";
import { PanelStateStore } from "@lichtblick/suite-base/context/PanelStateContext";
import { projectLayers } from "@lichtblick/suite-base/panels/ThreeDeeRender/semanticLayers";
import MockCurrentLayoutProvider from "@lichtblick/suite-base/providers/CurrentLayoutProvider/MockCurrentLayoutProvider";
import { PanelStateContextProvider } from "@lichtblick/suite-base/providers/PanelStateContextProvider";
import PanelSetup from "@lichtblick/suite-base/stories/PanelSetup";

import SemanticLayersSidebar, { SemanticLayerSync } from ".";
import { mergedLayers, panelLayers, withLayoutVisibility } from "./bindings";

jest.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

function projection(
  name: string,
  {
    visible = false,
    extensionId = "demo",
    group = "objects",
    category = "topics",
    id = "car",
  } = {},
) {
  const topic: Topic = {
    name,
    schemaName: "foxglove.SceneUpdate",
    derivedOrigin: { sourceTopic: "/input", sourceSchema: "example", extensionId },
    semanticLayer: {
      id,
      displayName: { en: "Car" },
      groupPath: [{ id: group, displayName: { en: "Objects" } }],
    },
  };
  const apply = jest.fn();
  const local = jest.fn();
  const tree = projectLayers(
    { [category]: { children: { [name]: { visible } } } },
    [topic],
    ["topics", name],
    local,
    apply,
    () => (category === "topics" ? "topics" : "imageAnnotations"),
  );
  const panel = panelLayers(tree)!;
  return { tree, apply, local, panel, key: panel.bindings[0]!.key };
}

function setup(
  settingsTrees: PanelStateStore["settingsTrees"],
  visibility?: Record<string, boolean>,
) {
  const onAction = jest.fn();
  render(
    <PanelSetup>
      <MockCurrentLayoutProvider
        initialState={{ semanticLayerVisibility: visibility }}
        onAction={onAction}
      >
        <PanelStateContextProvider initialState={{ settingsTrees }}>
          <SemanticLayerSync />
          <SemanticLayersSidebar />
        </PanelStateContextProvider>
      </MockCurrentLayoutProvider>
    </PanelSetup>,
  );
  return onAction;
}

const toggle = (path: readonly string[]): SettingsTreeAction => ({
  action: "update",
  payload: { path: [...path, "visible"], input: "boolean", value: true },
});

describe("SemanticLayersSidebar", () => {
  it("ignores unmounted and unsupported panels", () => {
    setup({ "3D!old": undefined, "Plot!1": { nodes: {}, actionHandler: jest.fn() } });
    expect(screen.getByText("noLayerPanel")).toBeDefined();
  });

  it("distinguishes a panel with no layers", () => {
    setup({ "Image!1": { nodes: {}, actionHandler: jest.fn() } });
    expect(screen.getByText("noSemanticLayers")).toBeDefined();
  });

  it("deduplicates across 3D and Image and applies one layout action to both", () => {
    const scene = projection("/scene");
    const image = projection("/annotations", { category: "imageAnnotations" });
    const save = setup({ "3D!1": scene.tree, "Image!1": image.tree });
    expect(screen.queryByRole("combobox", { name: "selectLayerPanel" })).toBeNull();
    expect(screen.getAllByText("Car")).toHaveLength(1);
    fireEvent.click(screen.getAllByRole("checkbox").at(-1)!);
    expect(save).toHaveBeenCalledWith({
      type: "SET_SEMANTIC_LAYER_VISIBILITY",
      payload: { [scene.key]: true },
    });
    expect(scene.apply).toHaveBeenCalledWith(["/scene"], { visible: true });
    expect(image.apply).toHaveBeenCalledWith(["/annotations"], { visible: true });
  });

  it("preserves conflicting legacy values until a toggle and isolates same-name groups and plugins", () => {
    const a = projection("/a");
    const b = projection("/b", { visible: true });
    const c = projection("/c", { extensionId: "other" });
    const d = projection("/d", { group: "prediction" });
    const e = projection("/e", { id: "truck" });
    const save = jest.fn();
    const tree = mergedLayers(
      [a.panel, b.panel, c.panel, d.panel, e.panel],
      undefined,
      save,
      "Layers",
    );
    expect(tree.nodes.semanticLayers?.groupVisibility).toBe("mixed");
    expect(save).not.toHaveBeenCalled();
    tree.actionHandler(toggle(a.tree.focusedPath!.slice(0, -1)));
    expect(save).toHaveBeenCalledWith({ [a.key]: true, [e.key]: true });
    tree.actionHandler(toggle(["semanticLayers"]));
    expect(save).toHaveBeenLastCalledWith({
      [a.key]: true,
      [c.key]: true,
      [d.key]: true,
      [e.key]: true,
    });
  });

  it("shares panel visibility edits but keeps style edits local", () => {
    const a = projection("/a");
    const save = jest.fn();
    const settings = withLayoutVisibility(a.tree, save)!;
    settings.actionHandler(toggle(a.tree.focusedPath!));
    expect(save).toHaveBeenCalledWith({ [a.key]: true });
    settings.actionHandler({
      action: "update",
      payload: { path: [...a.tree.focusedPath!, "color"], input: "string", value: "red" },
    });
    expect(a.local).toHaveBeenCalledWith({
      action: "update",
      payload: { path: ["topics", "/a", "color"], input: "string", value: "red" },
    });
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("restores saved visibility when a supported panel mounts without an open sidebar", () => {
    const a = projection("/new");
    const saved = JSON.parse(JSON.stringify({ [a.key]: true })!) as Record<string, boolean>;
    render(
      <MockCurrentLayoutProvider initialState={{ semanticLayerVisibility: saved }}>
        <PanelStateContextProvider initialState={{ settingsTrees: { "Image!2": a.tree } }}>
          <SemanticLayerSync />
        </PanelStateContextProvider>
      </MockCurrentLayoutProvider>,
    );
    expect(a.apply).toHaveBeenCalledWith(["/new"], { visible: true });
  });
});
