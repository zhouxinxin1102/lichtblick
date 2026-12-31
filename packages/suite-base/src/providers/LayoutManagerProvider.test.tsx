/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { render, waitFor } from "@testing-library/react";
import { useNetworkState } from "react-use";

import { useVisibilityState } from "@lichtblick/hooks";
import { useLayoutStorage } from "@lichtblick/suite-base/context/LayoutStorageContext";
import { RemoteLayoutFavoritesStorageContext } from "@lichtblick/suite-base/context/RemoteLayoutFavoritesStorageContext";
import { useRemoteLayoutStorage } from "@lichtblick/suite-base/context/RemoteLayoutStorageContext";
import { UserProfileStorageContext } from "@lichtblick/suite-base/context/UserProfileStorageContext";
import LayoutManagerProvider from "@lichtblick/suite-base/providers/LayoutManagerProvider";
import type { LayoutManagerChangeEvent } from "@lichtblick/suite-base/services/ILayoutManager";
import LayoutManager from "@lichtblick/suite-base/services/LayoutManager/LayoutManager";
import MockLayoutManager from "@lichtblick/suite-base/services/LayoutManager/MockLayoutManager";

// Mock dependencies
jest.mock("react-use");
jest.mock("@lichtblick/hooks");
jest.mock("@lichtblick/suite-base/context/LayoutStorageContext");
jest.mock("@lichtblick/suite-base/context/RemoteLayoutStorageContext");

const mockLayoutManager = Object.assign(new MockLayoutManager(), {
  refreshFromStorage: jest.fn().mockResolvedValue(undefined),
});

jest.mock("@lichtblick/suite-base/services/LayoutManager/LayoutManager", () =>
  jest.fn(() => mockLayoutManager),
);

describe("LayoutManagerProvider", () => {
  // Mock necessary hooks to render <LayoutManagerProvider /> component, otherwise it will fail
  (useNetworkState as jest.Mock).mockReturnValue({ online: true });
  (useVisibilityState as jest.Mock).mockReturnValue("visible");
  (useLayoutStorage as jest.Mock).mockReturnValue({});
  (useRemoteLayoutStorage as jest.Mock).mockReturnValue({});

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("broadcasts saved layout changes and refreshes on receipt without echoing external events", () => {
    const channel = {
      postMessage: jest.fn(),
      close: jest.fn(),
      onmessage: undefined as (() => void) | undefined,
    };
    const previous = Object.getOwnPropertyDescriptor(window, "BroadcastChannel");
    Object.defineProperty(window, "BroadcastChannel", {
      configurable: true,
      value: jest.fn(() => channel),
    });
    try {
      const root = render(<LayoutManagerProvider />);
      const listener = mockLayoutManager.on.mock.calls.find(([event]) => event === "change")?.[1] as
        | ((event: LayoutManagerChangeEvent) => void)
        | undefined;
      if (!listener) {
        throw new Error("Missing layout change listener");
      }
      listener({ type: "change", updatedLayout: undefined });
      expect(channel.postMessage).toHaveBeenCalledWith("changed");
      channel.onmessage?.();
      expect(mockLayoutManager.refreshFromStorage).toHaveBeenCalledTimes(1);
      listener({ type: "change", updatedLayout: undefined, external: true });
      expect(channel.postMessage).toHaveBeenCalledTimes(1);
      root.unmount();
      expect(channel.close).toHaveBeenCalledTimes(1);
    } finally {
      if (previous) {
        Object.defineProperty(window, "BroadcastChannel", previous);
      } else {
        Reflect.deleteProperty(window, "BroadcastChannel");
      }
    }
  });

  it("should call layoutManager.setOnline accordingly with useNetworkState", async () => {
    (useNetworkState as jest.Mock).mockResolvedValueOnce({ online: false });

    // 1 render with true and another with false.
    render(<LayoutManagerProvider />);
    render(<LayoutManagerProvider />);

    await waitFor(() => {
      expect(mockLayoutManager.setOnline).toHaveBeenCalledTimes(2);
      expect(mockLayoutManager.setOnline).toHaveBeenCalledWith({ online: true });
      expect(mockLayoutManager.setOnline).toHaveBeenCalledWith({ online: false });
    });
  });

  it("should call layoutManager.syncWithRemote", async () => {
    render(<LayoutManagerProvider />);

    await waitFor(() => {
      expect(mockLayoutManager.syncWithRemote).toHaveBeenCalledTimes(1);
    });
  });

  it("should not call layoutManager.syncWithRemote if offline", async () => {
    (useNetworkState as jest.Mock).mockReturnValueOnce({ online: false });

    render(<LayoutManagerProvider />);

    await waitFor(() => {
      expect(mockLayoutManager.syncWithRemote).toHaveBeenCalledTimes(0);
    });
  });

  it("should not call layoutManager.syncWithRemote if not visible", async () => {
    (useVisibilityState as jest.Mock).mockReturnValueOnce("invisible");

    render(<LayoutManagerProvider />);

    await waitFor(() => {
      expect(mockLayoutManager.syncWithRemote).toHaveBeenCalledTimes(0);
    });
  });

  it("should not call layoutManager.syncWithRemote if there is not remote storage", async () => {
    (useRemoteLayoutStorage as jest.Mock).mockReturnValueOnce(undefined);

    render(<LayoutManagerProvider />);

    await waitFor(() => {
      expect(mockLayoutManager.syncWithRemote).toHaveBeenCalledTimes(0);
    });
  });

  it("should give the favorites storages to the layout manager and load favorites", () => {
    // Given
    const userProfile = { getUserProfile: jest.fn(), setUserProfile: jest.fn() };
    const remoteFavorites = {
      getFavoriteLayoutIds: jest.fn(),
      addFavoriteLayout: jest.fn(),
      removeFavoriteLayout: jest.fn(),
    };

    // When
    render(
      <UserProfileStorageContext.Provider value={userProfile}>
        <RemoteLayoutFavoritesStorageContext.Provider value={remoteFavorites}>
          <LayoutManagerProvider />
        </RemoteLayoutFavoritesStorageContext.Provider>
      </UserProfileStorageContext.Provider>,
    );

    // Then
    expect(jest.mocked(LayoutManager)).toHaveBeenCalledWith(
      expect.objectContaining({ userProfile, remoteFavorites }),
    );
    expect(mockLayoutManager.loadFavorites).toHaveBeenCalled();
  });
});
