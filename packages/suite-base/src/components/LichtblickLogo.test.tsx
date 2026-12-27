/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import "@testing-library/jest-dom";

import { fireEvent, render, screen } from "@testing-library/react";

import { LichtblickLogo } from "./LichtblickLogo";
import LichtblickLogoText from "./LichtblickLogoText";

jest.mock("@lichtblick/suite-base/constants/branding", () => ({
  APP_BRANDING: {
    name: "Private Suite",
    logoUrl: "brand/logo.svg",
    wordmarkUrl: "brand/wordmark.svg",
  },
}));

it("renders a deployment logo and falls back when the resource fails", () => {
  const { container } = render(<LichtblickLogo />);
  const image = container.querySelector("image[href]")!;
  expect(image.getAttribute("href")).toBe("brand/logo.svg");
  fireEvent.error(image);
  expect(container.querySelector("image[href]")).toBeNull();
  expect(screen.getByTitle("Private Suite")).toBeInTheDocument();
});

it("falls back to the configured brand name when the wordmark fails", () => {
  const { container } = render(<LichtblickLogoText />);
  fireEvent.error(container.querySelector("image[href]")!);
  expect(container.querySelector("text")).toHaveTextContent("Private Suite");
});
