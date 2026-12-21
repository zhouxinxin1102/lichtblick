/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import "@testing-library/jest-dom";
import { fireEvent, render, screen } from "@testing-library/react";
import { SnackbarProvider } from "notistack";
import { useState } from "react";

import PanelSetup from "@lichtblick/suite-base/stories/PanelSetup";
import ThemeProvider from "@lichtblick/suite-base/theme/ThemeProvider";
import { RosDatatypes } from "@lichtblick/suite-base/types/RosDatatypes";

import Interactions, { OBJECT_TAB_TYPE, SelectionObject } from "./Interactions/Interactions";
import ThreeDeePanel from "./index";
import { makePose } from "./transforms/geometry";

// Simulate a renderer pick in jsdom while mounting the inspector in the actual extension root.
function MockRenderer() {
  const [selected, setSelected] = useState(false);
  const selection: SelectionObject = {
    instanceIndex: undefined,
    object: {
      pose: makePose(),
      interactionData: {
        topic: undefined,
        instanceDetails: undefined,
        originalMessage: { id: "converted-A" },
        sourceInspection: {
          entityId: "A",
          frame: {
            originalMessageEvent: {
              topic: "/objects",
              schemaName: "Objects",
              receiveTime: { sec: 1, nsec: 0 },
              sizeInBytes: 0,
              message: { objects: [{ attributes: { state: 2 } }] },
            },
            entitySources: { A: [{ path: ["objects", 0] }] },
          },
        },
      },
    },
  };
  return (
    <ThemeProvider isDark={false}>
      <button
        onClick={() => {
          setSelected(true);
        }}
      >
        Select entity
      </button>
      <Interactions
        addPanel={jest.fn()}
        interactionsTabType={selected ? OBJECT_TAB_TYPE : undefined}
        selectedObject={selected ? selection : undefined}
        setInteractionsTabType={jest.fn()}
        timezone={undefined}
      />
    </ThemeProvider>
  );
}

jest.mock("./ThreeDeeRender", () => ({
  ThreeDeeRender: () => <MockRenderer />,
}));

function sourceDatatypes(label: string): RosDatatypes {
  return new Map([
    [
      "Objects",
      { definitions: [{ name: "objects", type: "Object", isArray: true, isComplex: true }] },
    ],
    ["Object", { definitions: [{ name: "attributes", type: "Attributes", isComplex: true }] }],
    [
      "Attributes",
      {
        definitions: [
          { name: label, type: "int32", isConstant: true, value: 2 },
          { name: "state", type: "int32" },
        ],
      },
    ],
  ]);
}

it("reads live source schemas when opening details in the separate 3D panel root", async () => {
  const panel = (datatypes: RosDatatypes) => (
    <SnackbarProvider>
      <PanelSetup fixture={{ datatypes }}>
        <ThreeDeePanel />
      </PanelSetup>
    </SnackbarProvider>
  );
  const { rerender } = render(panel(sourceDatatypes("ACTIVE")));
  fireEvent.click(await screen.findByRole("button", { name: "Select entity" }));
  expect(await screen.findByText("Original source — entity A")).toBeInTheDocument();
  expect(screen.getByText("Converted SceneEntity / instance details")).toBeInTheDocument();
  fireEvent.click(screen.getByText("attributes"));
  expect(screen.getByText("2 (ACTIVE)")).toBeInTheDocument();

  rerender(panel(sourceDatatypes("REPLACED")));
  expect(await screen.findByText("2 (REPLACED)")).toBeInTheDocument();

  rerender(panel(new Map()));
  expect(await screen.findByText("2")).toBeInTheDocument();
  expect(screen.queryByText("2 (REPLACED)")).not.toBeInTheDocument();

  // react-json-tree 0.x uses defaultProps on a function component.
  const errors = jest.mocked(console.error);
  expect(
    errors.mock.calls.every(([message]) => String(message).includes("Support for defaultProps")),
  ).toBe(true);
  errors.mockClear();
});
