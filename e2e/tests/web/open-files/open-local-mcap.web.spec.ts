// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { test, expect } from "@playwright/test";

import { loadFiles } from "../../../fixtures/load-files";

test(
  "opens a local MCAP in the current Web tab",
  { tag: "@regression" },
  async ({ page, context }) => {
    await page.goto("/#/console");
    const originalPages = context.pages();

    await loadFiles({ mainWindow: page, filenames: "example.mcap" });

    await expect(page).toHaveURL(/#\/viewer$/);
    await expect(page).toHaveTitle(/example\.mcap/);
    await expect(page.getByRole("button", { name: "Play", exact: true })).toBeEnabled();
    expect(context.pages()).toEqual(originalPages);

    // Replacing a local recording from a Viewer must also stay in the same tab.
    await loadFiles({ mainWindow: page, filenames: "example-2.mcap" });
    await expect(page).toHaveTitle(/example-2\.mcap/);
    await expect(page.getByRole("button", { name: "Play", exact: true })).toBeEnabled();
    expect(context.pages()).toEqual(originalPages);
  },
);
