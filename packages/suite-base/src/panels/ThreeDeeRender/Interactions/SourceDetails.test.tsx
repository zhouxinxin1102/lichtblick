/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import "@testing-library/jest-dom";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { RosDatatypes } from "@lichtblick/suite-base/types/RosDatatypes";
import { EntitySourceInspection } from "@lichtblick/suite-base/util/entitySources";

import SourceDetails from "./SourceDetails";

const mockCopy = jest.fn().mockResolvedValue(undefined);
let mockDatatypes: RosDatatypes;
jest.mock("@lichtblick/suite-base/PanelAPI", () => ({
  useDataSourceInfo: () => ({ datatypes: mockDatatypes }),
}));
jest.mock("@lichtblick/suite-base/util/clipboard", () => ({
  __esModule: true,
  default: { copy: (...args: unknown[]) => mockCopy(...args) },
}));
jest.mock("@lichtblick/suite-base/util/globalConstants", () => ({ useJsonTreeTheme: () => ({}) }));

const source = {
  objects: [
    {
      left: { state: 2, unused: "all nested fields" },
      right: { state: 2 },
      regular: 2,
      precise: 1234567890123456789n,
    },
  ],
};
function inspection(message = source, index = 0): EntitySourceInspection {
  return {
    entityId: "A",
    frame: {
      originalMessageEvent: {
        topic: "/objects",
        schemaName: "Objects",
        receiveTime: { sec: 1, nsec: 123 },
        sizeInBytes: 0,
        message,
      },
      entitySources: { A: [{ path: ["objects", index] }] },
    },
  };
}
function types(active = "ACTIVE"): RosDatatypes {
  return new Map([
    [
      "Objects",
      { definitions: [{ name: "objects", type: "Object", isArray: true, isComplex: true }] },
    ],
    [
      "Object",
      {
        definitions: [
          { name: "left", type: "Left", isComplex: true },
          { name: "right", type: "Right", isComplex: true },
          { name: "regular", type: "int32" },
          { name: "precise", type: "int64" },
        ],
      },
    ],
    [
      "Left",
      {
        definitions: [
          { name: active, type: "int32", isConstant: true, value: 2 },
          { name: "state", type: "int32" },
          { name: "unused", type: "string" },
        ],
      },
    ],
    [
      "Right",
      {
        definitions: [
          { name: "MOVING", type: "int32", isConstant: true, value: 2 },
          { name: "state", type: "int32" },
        ],
      },
    ],
  ]);
}
beforeEach(() => {
  mockDatatypes = types();
  jest.clearAllMocks();
});

it("renders field-specific labels in subtree and exact full-message modes; copies untouched values", async () => {
  render(<SourceDetails inspection={inspection()} timezone={undefined} />);
  fireEvent.click(screen.getByText("left"));
  fireEvent.click(screen.getByText("right"));
  expect(screen.getByText("2 (ACTIVE)")).toBeInTheDocument();
  expect(screen.getByText("2 (MOVING)")).toBeInTheDocument();
  expect(screen.getByText("1234567890123456789")).toBeInTheDocument();
  fireEvent.click(screen.getByText("Copy source data"));
  await waitFor(() => {
    expect(mockCopy).toHaveBeenCalledWith(
      JSON.stringify(
        source.objects[0],
        (_k, value: unknown) => (typeof value === "bigint" ? value.toString() : value),
        2,
      ),
    );
  });
  fireEvent.contextMenu(screen.getByText("left"));
  expect(mockCopy).toHaveBeenLastCalledWith(JSON.stringify(source.objects[0]?.left, undefined, 2));
  fireEvent.click(screen.getByText("Show exact full message"));
  fireEvent.click(screen.getByText("objects"));
  fireEvent.click(screen.getByText("0"));
  // Expansion state may be retained by react-json-tree across a data switch.
  if (!screen.queryByText("2 (ACTIVE)")) {
    fireEvent.click(screen.getByText("left"));
  }
  if (!screen.queryByText("2 (MOVING)")) {
    fireEvent.click(screen.getByText("right"));
  }
  expect(screen.getByText("2 (ACTIVE)")).toBeInTheDocument();
  expect(screen.getByText("2 (MOVING)")).toBeInTheDocument();
  fireEvent.click(screen.getByText("Copy source data"));
  expect(mockCopy).toHaveBeenLastCalledWith(
    JSON.stringify(
      source,
      (_k, value: unknown) => (typeof value === "bigint" ? value.toString() : value),
      2,
    ),
  );
  await screen.findByText("Copied");
  clearKnownTreeWarning();
});

it("updates the selected frame/index and same-named source definitions, and fails closed", () => {
  const { rerender } = render(<SourceDetails inspection={inspection()} timezone={undefined} />);
  fireEvent.click(screen.getByText("left"));
  expect(screen.getByText("2 (ACTIVE)")).toBeInTheDocument();
  mockDatatypes = types("REPLACED");
  const next = { objects: [source.objects[0]!, { ...source.objects[0]!, regular: 99 }] };
  rerender(<SourceDetails inspection={inspection(next, 1)} timezone={undefined} />);
  expect(screen.getByText("2 (REPLACED)")).toBeInTheDocument();
  expect(screen.getByText("99")).toBeInTheDocument();
  mockDatatypes = new Map();
  rerender(<SourceDetails inspection={inspection(next, 1)} timezone={undefined} />);
  expect(screen.queryByText("2 (REPLACED)")).not.toBeInTheDocument();
  rerender(<SourceDetails inspection={inspection(next, 5)} timezone={undefined} />);
  expect(screen.getByText(/Source unavailable/)).toBeInTheDocument();
  expect(screen.queryByText("Copy source data")).not.toBeInTheDocument();
  rerender(<SourceDetails inspection={{ entityId: "A", frame: {} }} timezone={undefined} />);
  expect(screen.getByText(/Original source event unavailable/)).toBeInTheDocument();
  clearKnownTreeWarning();
});

function clearKnownTreeWarning() {
  // react-json-tree 0.x triggers React 18's known defaultProps deprecation warning.
  const errors = jest.mocked(console.error);
  if (errors.mock.calls.length > 0) {
    expect(
      errors.mock.calls.every((call) => String(call[0]).includes("Support for defaultProps")),
    ).toBe(true);
    errors.mockClear();
  }
}

it("presents independent partial references without substituting a different object", () => {
  const selected = inspection();
  selected.frame = {
    ...selected.frame,
    entitySources: {
      A: [
        { path: ["objects", 99], label: "Missing", error: "Out of bounds" },
        { path: ["objects", 0], label: "Complete" },
      ],
    },
  };
  render(<SourceDetails inspection={selected} timezone={undefined} />);
  expect(screen.getByText(/Out of bounds/)).toBeInTheDocument();
  fireEvent.mouseDown(screen.getByRole("combobox"));
  fireEvent.click(screen.getByRole("option", { name: "Complete" }));
  expect(screen.queryByText(/Source unavailable/)).not.toBeInTheDocument();
  expect(screen.getByText("precise")).toBeInTheDocument();
  clearKnownTreeWarning();
});

it.each([
  "invalid",
  "absent",
])("opens and copies the exact message with an %s reference", async (kind) => {
  const selected = inspection({ objects: [] });
  selected.frame = {
    ...selected.frame,
    entitySources:
      kind === "invalid" ? { A: [{ path: ["objects", 99], error: "Out of bounds" }] } : undefined,
  };
  render(<SourceDetails inspection={selected} timezone={undefined} />);
  expect(screen.getByText(/Source unavailable/)).toBeInTheDocument();
  expect(screen.queryByText("Copy source data")).not.toBeInTheDocument();
  fireEvent.click(screen.getByText("Show exact full message"));
  expect(screen.getByText(/Source unavailable/)).toBeInTheDocument();
  expect(screen.getByText("objects")).toBeInTheDocument();
  fireEvent.click(screen.getByText("Copy source data"));
  await screen.findByText("Copied");
  expect(mockCopy).toHaveBeenLastCalledWith(JSON.stringify({ objects: [] }, undefined, 2));
  fireEvent.click(screen.getByText("Show source object"));
  expect(screen.queryByText("objects")).not.toBeInTheDocument();
  expect(screen.queryByText("Copy source data")).not.toBeInTheDocument();
  expect(screen.queryByText("Copied")).not.toBeInTheDocument();
  clearKnownTreeWarning();
});

it("disables the full message action when the exact event is missing", () => {
  render(<SourceDetails inspection={{ entityId: "A", frame: {} }} timezone={undefined} />);
  expect(screen.getByRole("button", { name: "Show exact full message" })).toBeDisabled();
});

it("preserves the view across frames and resets it for the same ID on another derived topic", async () => {
  const selected = inspection();
  selected.frame = {
    ...selected.frame,
    entitySources: {
      A: [
        { path: ["objects", 0], label: "Object" },
        { path: [], label: "Message" },
      ],
    },
  };
  const details = (topic: string, value: EntitySourceInspection) => (
    <SourceDetails derivedTopic={topic} inspection={value} timezone={undefined} />
  );
  const { rerender } = render(details("/geometry", selected));
  fireEvent.mouseDown(screen.getByRole("combobox"));
  fireEvent.click(screen.getByRole("option", { name: "Message" }));
  fireEvent.click(screen.getByText("Show exact full message"));
  fireEvent.click(screen.getByText("Copy source data"));
  await screen.findByText("Copied");

  let completeCopy: (() => void) | undefined;
  mockCopy.mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => {
      completeCopy = resolve;
    });
  });
  fireEvent.click(screen.getByText("Copy source data"));
  const next = inspection({ objects: [{ ...source.objects[0]!, regular: 99 }] });
  next.frame = { ...next.frame, entitySources: selected.frame.entitySources };
  rerender(details("/geometry", next));
  expect(screen.getByText("Show source object")).toBeInTheDocument();
  expect(screen.getByRole("combobox")).toHaveTextContent("Message");
  await act(async () => {
    completeCopy?.();
  });
  expect(screen.queryByText("Copied")).not.toBeInTheDocument();
  fireEvent.click(screen.getByText("Copy source data"));
  await screen.findByText("Copied");

  rerender(details("/other-geometry", next));
  expect(screen.getByText("Show exact full message")).toBeInTheDocument();
  expect(screen.getByRole("combobox")).toHaveTextContent("Object");
  expect(screen.queryByText("Copied")).not.toBeInTheDocument();
  clearKnownTreeWarning();
});

it("shows the source of the selected annotation without displaying a neighboring object", () => {
  const { frame } = inspection();
  const annotationPath = ["points", 0];
  const key = JSON.stringify(annotationPath)!;
  render(
    <SourceDetails
      timezone={undefined}
      derivedTopic="/boxes"
      inspection={{
        annotationPath,
        entityId: key,
        frame: {
          originalMessageEvent: {
            ...frame.originalMessageEvent!,
            message: { objects: [{ id: "Neighbor" }, { id: "Selected", confidence: 0.9 }] },
          },
          entitySources: { [key]: [{ path: ["objects", 1] }] },
        },
      }}
    />,
  );
  expect(screen.getByText("Original source — annotation points / 0")).toBeInTheDocument();
  expect(screen.getByText('"Selected"')).toBeInTheDocument();
  expect(screen.queryByText('"Neighbor"')).not.toBeInTheDocument();
});
