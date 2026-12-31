/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { fireEvent, render } from "@testing-library/react";

import MockMessagePipelineProvider from "@lichtblick/suite-base/components/MessagePipeline/MockMessagePipelineProvider";
import MultiProvider from "@lichtblick/suite-base/components/MultiProvider";
import StudioToastProvider from "@lichtblick/suite-base/components/StudioToastProvider";
import AppConfigurationContext from "@lichtblick/suite-base/context/AppConfigurationContext";
import { SESSION_STORAGE_LICHTBLICK_WORKSPACE } from "@lichtblick/suite-base/constants/browserStorageKeys";
import { useWorkspaceStore } from "@lichtblick/suite-base/context/Workspace/WorkspaceContext";
import LayoutManagerContext from "@lichtblick/suite-base/context/LayoutManagerContext";
import MockCurrentLayoutProvider from "@lichtblick/suite-base/providers/CurrentLayoutProvider/MockCurrentLayoutProvider";
import TimelineInteractionStateProvider from "@lichtblick/suite-base/providers/TimelineInteractionStateProvider";
import WorkspaceContextProvider from "@lichtblick/suite-base/providers/WorkspaceContextProvider";
import MockLayoutManager from "@lichtblick/suite-base/services/LayoutManager/MockLayoutManager";
import ThemeProvider from "@lichtblick/suite-base/theme/ThemeProvider";
import { makeMockAppConfiguration } from "@lichtblick/suite-base/util/makeMockAppConfiguration";

import { DesktopTabBar } from "@lichtblick/suite-base/workbench/DesktopTabBar";

import { AppBar } from ".";

function Wrapper({ children }: React.PropsWithChildren): React.JSX.Element {
  const appConfiguration = makeMockAppConfiguration();
  const providers = [
    /* eslint-disable react/jsx-key */
    <WorkspaceContextProvider />,
    <AppConfigurationContext.Provider value={appConfiguration} />,
    <StudioToastProvider />,
    <TimelineInteractionStateProvider />,
    <MockMessagePipelineProvider />,
    <MockCurrentLayoutProvider />,
    <ThemeProvider isDark />,
    <LayoutManagerContext.Provider value={new MockLayoutManager()} />,
    /* eslint-enable react/jsx-key */
  ];
  return <MultiProvider providers={providers}>{children}</MultiProvider>;
}

describe("<AppBar />", () => {
  it("opens semantic layers directly, closes them and reopens them", () => {
    const root = render(
      <Wrapper>
        <AppBar />
      </Wrapper>,
    );
    const button = root.getByRole("button", { name: /semanticLayers|Semantic layers/i });
    for (const pressed of ["true", "false", "true"]) {
      fireEvent.click(button);
      expect(button.getAttribute("aria-pressed")).toBe(pressed);
    }
  });
  it("restores a valid sidebar when an older Viewer persisted its local-files selection", () => {
    localStorage.setItem(
      SESSION_STORAGE_LICHTBLICK_WORKSPACE,
      JSON.stringify({
        version: 1,
        state: { sidebars: { left: { item: "local-files", open: false } } },
      })!,
    );
    function SidebarState(): React.JSX.Element {
      const left = useWorkspaceStore((state) => state.sidebars.left);
      return (
        <span>
          {left.item}:{String(left.open)}
        </span>
      );
    }
    try {
      const root = render(
        <Wrapper>
          <SidebarState />
        </Wrapper>,
      );
      expect(root.getByText("panel-settings:false")).toBeDefined();
    } finally {
      localStorage.removeItem(SESSION_STORAGE_LICHTBLICK_WORKSPACE);
    }
  });

  it("hides the per-viewer profile when the desktop host owns it", () => {
    const root = render(
      <Wrapper>
        <AppBar hideProfile />
      </Wrapper>,
    );
    expect(root.queryByTestId("user-button")).toBeNull();
    root.rerender(
      <Wrapper>
        <AppBar />
      </Wrapper>,
    );
    expect(root.getByTestId("user-button")).toBeDefined();
  });

  it("provides one persistent desktop profile and keeps the full title accessible", async () => {
    const title = "a".repeat(200) + ".mcap";
    const bridge = {
      getTabs: async () => ({ activeId: 7, tabs: [{ id: 7, title }] }),
      activateTab: jest.fn().mockResolvedValue(undefined),
      closeTab: jest.fn().mockResolvedValue(undefined),
      onTabsChanged: jest.fn(() => () => {}),
    };
    const root = render(
      <Wrapper>
        <DesktopTabBar bridge={bridge} onDoubleClick={() => {}} />
      </Wrapper>,
    );
    const tab = await root.findByRole("button", { name: title });
    expect(tab.getAttribute("title")).toBe(title);
    expect(root.getAllByTestId("user-button")).toHaveLength(1);
    fireEvent.click(root.getByTestId("user-button"));
    expect(bridge.activateTab).toHaveBeenCalledWith(0);
    await root.findByRole("menu");
  });

  it("calls functions for custom window controls", async () => {
    const mockMinimize = jest.fn();
    const mockMaximize = jest.fn();
    const mockUnmaximize = jest.fn();
    const mockClose = jest.fn();

    const root = render(
      <Wrapper>
        <AppBar
          showCustomWindowControls
          onMinimizeWindow={mockMinimize}
          onMaximizeWindow={mockMaximize}
          onUnmaximizeWindow={mockUnmaximize}
          onCloseWindow={mockClose}
        />
      </Wrapper>,
    );

    const minButton = await root.findByTestId("win-minimize");
    minButton.click();
    expect(mockMinimize).toHaveBeenCalled();

    const maxButton = await root.findByTestId("win-maximize");
    maxButton.click();
    expect(mockMaximize).toHaveBeenCalled();
    expect(mockUnmaximize).not.toHaveBeenCalled();

    root.rerender(
      <Wrapper>
        <AppBar
          showCustomWindowControls
          onMinimizeWindow={mockMinimize}
          onMaximizeWindow={mockMaximize}
          onUnmaximizeWindow={mockUnmaximize}
          onCloseWindow={mockClose}
          isMaximized
          initialZoomFactor={1}
        />
      </Wrapper>,
    );
    maxButton.click();
    expect(mockUnmaximize).toHaveBeenCalled();

    const closeButton = await root.findByTestId("win-close");
    closeButton.click();
    expect(mockClose).toHaveBeenCalled();

    root.unmount();
  });
});
