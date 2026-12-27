/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { createInstance } from "i18next";

import { translations } from "./index";

function flatten(value: unknown, prefix = ""): Record<string, string> {
  if (typeof value === "string") {
    return { [prefix]: value };
  }
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).flatMap(([key, child]) =>
      Object.entries(flatten(child, prefix ? `${prefix}.${key}` : key)),
    ),
  );
}

it("keeps Chinese namespaces, keys, interpolation variables and rich text tags aligned with English", () => {
  const english = flatten(translations.en);
  const chinese = flatten(translations["zh-CN"]);
  expect(Object.keys(chinese).sort()).toEqual(Object.keys(english).sort());
  for (const [key, value] of Object.entries(english)) {
    expect(chinese[key]?.trim()).not.toBe("");
    const tokens = (text: string) => text.match(/\{\{[^}]+\}\}|<\/?[a-zA-Z][^>]*>/g)?.sort() ?? [];
    expect({ key, tokens: tokens(chinese[key]!) }).toEqual({ key, tokens: tokens(value) });
  }
});

it("falls back to English for a missing translated key and handles plural counts", async () => {
  const instance = createInstance();
  await instance.init({
    lng: "zh-CN",
    fallbackLng: "en",
    resources: { en: translations.en, "zh-CN": { appBar: { about: "关于" } } },
    interpolation: { defaultVariables: { brandName: "Private Suite" } },
  });
  expect(instance.t("appBar:about")).toBe("关于");
  expect(instance.t("appBar:fileCount", { count: 1 })).toBe("1 file");
  expect(instance.t("appBar:fileCount", { count: 2 })).toBe("2 files");
  expect(instance.t("openDialog:newToLichtblick")).toBe("New to Private Suite?");
});
