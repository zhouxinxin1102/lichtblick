/** @jest-environment jsdom */
// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import { desktopMedia } from "@lichtblick/suite-base/desktopMedia";

import LocalFiles from ".";

jest.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock("@lichtblick/suite-base/desktopMedia", () => ({
  desktopMedia: { choose: jest.fn(), list: jest.fn(), open: jest.fn() },
}));

it("expands folders on demand and keeps the selected source on cancellation or access errors", async () => {
  const media = jest.mocked(desktopMedia!);
  media.choose
    .mockResolvedValueOnce({ id: "grant", name: "Recordings" })
    .mockResolvedValueOnce(undefined);
  media.list
    .mockResolvedValueOnce([{ name: "session", directory: true }])
    .mockResolvedValueOnce([{ name: "demo.mcap", directory: false }]);
  media.open.mockRejectedValueOnce(new Error("file removed"));
  render(<LocalFiles />);
  const choose = screen.getByText("chooseDirectory");
  fireEvent.click(choose);
  const folder = await screen.findByText("session");
  expect(media.list).toHaveBeenCalledTimes(1);
  fireEvent.click(folder);
  const file = await screen.findByText("demo.mcap");
  expect(media.list).toHaveBeenLastCalledWith("grant", ["session"]);
  fireEvent.click(choose);
  await waitFor(() => {
    expect(media.choose).toHaveBeenCalledTimes(2);
  });
  expect(media.open).not.toHaveBeenCalled();
  fireEvent.doubleClick(file);
  expect(await screen.findByText("directoryError")).toBeDefined();
  expect(media.open).toHaveBeenCalledWith("grant", ["session", "demo.mcap"]);
});
