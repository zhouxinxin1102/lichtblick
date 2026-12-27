/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { resolveBranding } from "./branding";

it("merges deployment settings field by field over build settings", () => {
  expect(
    resolveBranding(
      { name: "Build", logoUrl: "brand/logo.svg" },
      { name: "Deployed", faviconUrl: "/icons/favicon.ico" },
    ),
  ).toMatchObject({
    name: "Deployed",
    logoUrl: "brand/logo.svg",
    faviconUrl: "/icons/favicon.ico",
  });
});

it("ignores malformed fields and unsafe image schemes", () => {
  expect(
    resolveBranding(
      { name: "Example", logoUrl: "brand/logo.svg" },
      { name: "  ", logoUrl: "javascript:alert(1)", faviconUrl: 3 },
      undefined,
      "bad",
      null,
    ),
  ).toMatchObject({ name: "Example", logoUrl: "brand/logo.svg", faviconUrl: "brand/logo.svg" });
});

it("allows explicit asset resets and trims names", () => {
  expect(
    resolveBranding({ logoUrl: "/old.svg" }, { name: " Example ", logoUrl: "" }),
  ).toMatchObject({ name: "Example", logoUrl: "" });
});

it("loads browser deployment configuration before application startup", async () => {
  window.LICHTBLICK_BRANDING = { name: "Private Suite" };
  try {
    jest.resetModules();
    const { APP_BRANDING } = await import("./branding");
    expect(APP_BRANDING.name).toBe("Private Suite");
    expect(Object.isFrozen(APP_BRANDING)).toBe(true);
  } finally {
    delete window.LICHTBLICK_BRANDING;
    jest.resetModules();
  }
});

it("uses the AppBar SVG as favicon when no separate favicon is provided", () => {
  expect(resolveBranding({ logoUrl: "brand/company.svg" })).toMatchObject({
    logoUrl: "brand/company.svg",
    faviconUrl: "brand/company.svg",
  });
  expect(
    resolveBranding({ logoUrl: "brand/company.svg", faviconUrl: "brand/tab.svg" }).faviconUrl,
  ).toBe("brand/tab.svg");
});
