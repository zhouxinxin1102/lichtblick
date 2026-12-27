/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import applyFavicon from "./applyFavicon";

let image: HTMLImageElement;
const icons = () =>
  Array.from(document.head.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]'));

beforeEach(() => {
  document.head.innerHTML = `
    <link rel="icon" type="image/png" sizes="32x32" href="default-32.png">
    <link rel="icon" type="image/png" sizes="16x16" href="default-16.png">
    <link rel="apple-touch-icon" href="apple.png">
  `;
  image = document.createElement("img");
  jest.spyOn(window, "Image").mockImplementation(() => image);
});

it("uses the SVG as the only favicon after decoding, and restores defaults on cleanup", () => {
  const cleanup = applyFavicon("brand/company.svg?v=2");
  expect(icons()).toHaveLength(2);
  image.dispatchEvent(new Event("load"));
  expect(icons()).toHaveLength(1);
  expect(icons()[0]?.getAttribute("href")).toBe("brand/company.svg?v=2");
  expect(icons()[0]?.type).toBe("image/svg+xml");
  expect(icons()[0]?.getAttribute("sizes")).toBe("any");
  expect(document.head.querySelector('[rel="apple-touch-icon"]')).not.toBeNull();
  cleanup();
  expect(icons().map((icon) => icon.getAttribute("href"))).toEqual([
    "default-32.png",
    "default-16.png",
  ]);
});

it("keeps defaults when the custom image cannot be loaded", () => {
  const cleanup = applyFavicon("brand/missing.svg");
  image.dispatchEvent(new Event("error"));
  expect(icons()).toHaveLength(2);
  cleanup();
});

it("restores defaults if the favicon link fails after loading the image", () => {
  const cleanup = applyFavicon("brand/company.svg");
  image.dispatchEvent(new Event("load"));
  icons()[0]!.dispatchEvent(new Event("error"));
  expect(icons()).toHaveLength(2);
  cleanup();
  expect(icons()).toHaveLength(2);
});

it("ignores a load event after unmounting and leaves default branding untouched", () => {
  const cleanup = applyFavicon("brand/company.svg");
  cleanup();
  image.dispatchEvent(new Event("load"));
  expect(icons()).toHaveLength(2);
  applyFavicon("")();
  expect(icons()).toHaveLength(2);
});
