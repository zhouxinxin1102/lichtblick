/** @jest-environment jsdom */
// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import "@testing-library/jest-dom";
import { fireEvent, render, screen } from "@testing-library/react";

import ThemeProvider from "@lichtblick/suite-base/theme/ThemeProvider";

import { EntitySearch, businessIds } from "./EntitySearch";
import { EntitySearchControl } from "./EntitySearchControl";

it("switches between target and track IDs inside the search popper without repeated redraws", () => {
  const entities = [{
    identity: 1,
    topic: "/objects",
    entityId: "A",
    ids: businessIds([
      { key: "business_id/target_id", value: "A" },
      { key: "business_id/track_id", value: "001" },
    ]),
    objects: [],
  }];
  const redraw = jest.fn<void, []>(() => { search.update(entities); });
  const search: EntitySearch = new EntitySearch(redraw);
  render(<ThemeProvider isDark={false}><EntitySearchControl search={search} /></ThemeProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Search scene entities" }));
  const field = screen.getByRole("combobox", { name: "Business ID field" });
  expect(field.tagName).toBe("SELECT");
  expect(screen.getByRole("option", { name: "track_id" })).toBeInTheDocument();
  fireEvent.change(field, { target: { value: "track_id" } });
  fireEvent.change(screen.getByLabelText("IDs, one per line"), { target: { value: "001" } });
  expect(field).toHaveValue("track_id");
  expect(search.getSnapshot().matches).toMatchObject([{ field: "track_id", values: ["001"] }]);
  fireEvent.change(field, { target: { value: "target_id" } });
  expect(search.getSnapshot().matches).toHaveLength(0);
  fireEvent.change(screen.getByLabelText("IDs, one per line"), { target: { value: "A" } });
  expect(search.getSnapshot().matches).toMatchObject([{ field: "target_id", values: ["A"] }]);
  expect(redraw.mock.calls.length).toBeLessThan(12);
});
