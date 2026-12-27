/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import "@testing-library/jest-dom";

import { act, fireEvent, render, screen } from "@testing-library/react";

import ThemeProvider from "@lichtblick/suite-base/theme/ThemeProvider";

import { RendererOverlay } from "./RendererOverlay";

let mockHoverTooltipRenderCount = 0;

jest.mock("./Interactions/HoverTooltip", () => {
  return {
    __esModule: true,
    HoverTooltip: () => {
      mockHoverTooltipRenderCount++;
      return undefined;
    },
  };
});

let mockSelectedObject: import("./Interactions/Interactions").SelectionObject | undefined;

let mockMenu: { selectObject: (selection: unknown) => void; clickedObjects: unknown[] } | undefined;

jest.mock("./Interactions", () => {
  return {
    __esModule: true,
    InteractionContextMenu: (props: NonNullable<typeof mockMenu>) => {
      mockMenu = props;
      return <div data-testid="candidate-menu" />;
    },
    Interactions: (props: {
      selectedObject?: import("./Interactions/Interactions").SelectionObject;
    }) => {
      mockSelectedObject = props.selectedObject;
      return undefined;
    },
  };
});

jest.mock("@lichtblick/suite-base/hooks/usePanelMousePresence", () => {
  return {
    __esModule: true,
    usePanelMousePresence: () => true,
  };
});

jest.mock("react-use", () => {
  return {
    __esModule: true,
    useLongPress: () => ({}),
  };
});

jest.mock("@lichtblick/suite-base/panels/ThreeDeeRender/HUD", () => {
  return {
    __esModule: true,
    HUD: () => undefined,
  };
});

jest.mock("./Stats", () => {
  return {
    __esModule: true,
    Stats: () => undefined,
  };
});

const mockRendererEventCallbacks = new Map<string, (...args: any[]) => void>();
type MockRenderer = { fixedFrameId: string | undefined } & Record<string, unknown>;
function createMockRenderer(fixedFrameId?: string): MockRenderer {
  return {
    config: {},
    returnToOrigin: jest.fn(),
    setPickingEnabled: jest.fn(),
    setSelectedRenderable: jest.fn(),
    canResetView: jest.fn(() => false),
    getContextMenuItems: jest.fn(() => []),
    fixedFrameId,
  };
}
const mockRenderer = createMockRenderer();
let mockCurrentRenderer: MockRenderer | undefined = mockRenderer;

jest.mock("./RendererContext", () => {
  return {
    __esModule: true,
    useRenderer: () => mockCurrentRenderer,
    useRendererEvent: (eventName: string, cb: (...args: any[]) => void) => {
      mockRendererEventCallbacks.set(eventName, cb);
    },
  };
});

describe("<RendererOverlay /> selection", () => {
  beforeEach(() => { mockRendererEventCallbacks.clear(); jest.clearAllMocks(); });
  function renderOverlay(canvas: HTMLCanvasElement | ReactNull) {
    return render(
      <ThemeProvider isDark={false}>
        <RendererOverlay
          addPanel={jest.fn() as any}
          canPublish={false}
          canvas={canvas}
          enableStats={false}
          interfaceMode="3d"
          measureActive={false}
          onChangePublishClickType={jest.fn()}
          onClickMeasure={jest.fn()}
          onClickPublish={jest.fn()}
          onShowTopicSettings={jest.fn()}
          onTogglePerspective={jest.fn()}
          perspective={false}
          publishActive={false}
          publishClickType="point"
          timezone={undefined}
        />
      </ThemeProvider>,
    );
  }

  it("invokes return to origin from the toolbar", () => {
    renderOverlay(document.createElement("canvas"));
    fireEvent.click(screen.getByRole("button", { name: "Return to origin" }));
    expect(mockRenderer.returnToOrigin).toHaveBeenCalledTimes(1);
  });

  it("refreshes the selected inspector at endFrame only when committed source changes", () => {
    renderOverlay(document.createElement("canvas"));
    let sourceFrame = {
      originalMessageEvent: {
        topic: "/objects",
        schemaName: "Objects",
        receiveTime: { sec: 1, nsec: 0 },
        sizeInBytes: 0,
        message: { note: "first" },
      },
    };
    let details = { id: "A", note: "first" };
    const renderable = {
      topic: "/objects/geometry",
      pose: {},
      details: () => details,
      sourceInspection: jest.fn(() => ({ entityId: "A", frame: sourceFrame })),
    };
    act(() => {
      mockRendererEventCallbacks.get("selectedRenderable")?.({ renderable });
    });
    expect(
      mockSelectedObject?.object.interactionData?.sourceInspection?.frame.originalMessageEvent
        ?.message,
    ).toEqual({ note: "first" });
    act(() => {
      mockRendererEventCallbacks.get("endFrame")?.();
    });
    const unchanged = mockSelectedObject;
    act(() => {
      mockRendererEventCallbacks.get("endFrame")?.();
    });
    expect(mockSelectedObject).toBe(unchanged);
    sourceFrame = {
      originalMessageEvent: { ...sourceFrame.originalMessageEvent, message: { note: "second" } },
    };
    details = { id: "A", note: "second" };
    act(() => {
      mockRendererEventCallbacks.get("endFrame")?.();
    });
    expect(mockSelectedObject?.object.interactionData?.originalMessage).toEqual(details);
    expect(
      mockSelectedObject?.object.interactionData?.sourceInspection?.frame.originalMessageEvent
        ?.message,
    ).toEqual({ note: "second" });
    const pendingEndFrame = mockRendererEventCallbacks.get("endFrame");
    act(() => {
      mockRendererEventCallbacks.get("selectedRenderable")?.(undefined);
    });
    renderable.sourceInspection.mockClear();
    act(() => {
      pendingEndFrame?.();
    });
    expect(renderable.sourceInspection).not.toHaveBeenCalled();
    expect(mockSelectedObject).toBeUndefined();
  });

  it("closes a pending candidate menu and rejects a click on a recycled object", () => {
    const { queryByTestId } = renderOverlay(document.createElement("canvas"));
    const a = { name: "A" };
    const b = { name: "B" };
    act(() => {
      mockRendererEventCallbacks.get("renderablesClicked")?.(
        [{ renderable: a }, { renderable: b }],
        { x: 0, y: 0 },
        mockRenderer,
      );
    });
    expect(queryByTestId("candidate-menu")).toBeInTheDocument();
    const menu = mockMenu!;
    jest.mocked(mockRenderer.setSelectedRenderable as jest.Mock).mockClear();
    act(() => {
      mockRendererEventCallbacks.get("renderableRemoved")?.(a);
      a.name = "D";
      menu.selectObject(menu.clickedObjects[0]);
    });
    expect(queryByTestId("candidate-menu")).not.toBeInTheDocument();
    expect(mockRenderer.setSelectedRenderable).not.toHaveBeenCalled();
  });

});

describe("<RendererOverlay /> per-frame re-renders", () => {
  const baseProps = {
    addPanel: jest.fn() as any,
    canPublish: true,
    canvas: ReactNull,
    enableStats: false,
    interfaceMode: "3d" as const,
    measureActive: false,
    onChangePublishClickType: jest.fn(),
    onClickMeasure: jest.fn(),
    onClickPublish: jest.fn(),
    onShowTopicSettings: jest.fn(),
    onTogglePerspective: jest.fn(),
    perspective: false,
    publishActive: false,
    publishClickType: "point" as const,
    timezone: undefined,
  };

  beforeEach(() => {
    mockRendererEventCallbacks.clear();
    mockHoverTooltipRenderCount = 0;
    mockRenderer.fixedFrameId = undefined;
    mockCurrentRenderer = mockRenderer;
  });

  it.each(["3d", "image"] as const)("does not mount hover popups in %s mode", (interfaceMode) => {
    render(<ThemeProvider isDark={false}><RendererOverlay {...baseProps} interfaceMode={interfaceMode} /></ThemeProvider>);
    expect(mockHoverTooltipRenderCount).toBe(0);
    expect(mockRendererEventCallbacks.has("renderableHovered")).toBe(false);
    expect(mockRendererEventCallbacks.has("hoverMoved")).toBe(false);
  });

  it("should show the publish control once a frame reports a fixed frame", () => {
    // Given
    const view = render(
      <ThemeProvider isDark={false}>
        <RendererOverlay {...baseProps} />
      </ThemeProvider>,
    );
    expect(view.queryByLabelText("Click to publish")).toBeNull();

    // When
    mockRenderer.fixedFrameId = "map";
    act(() => {
      mockRendererEventCallbacks.get("startFrame")?.(0n, mockRenderer);
    });

    // Then
    expect(view.getByLabelText("Click to publish")).toBeInTheDocument();
  });

  it.each([
    ["a renderer with a fixed frame", undefined, createMockRenderer("map"), true],
    ["a renderer without a fixed frame", "map", createMockRenderer(), false],
    ["no renderer", "map", undefined, false],
  ])("should update the publish control right away when the renderer is replaced by %s", (_, initialFixedFrame, replacement, expectShown) => {
    // Given
    mockRenderer.fixedFrameId = initialFixedFrame;
    const view = render(
      <ThemeProvider isDark={false}>
        <RendererOverlay {...baseProps} />
      </ThemeProvider>,
    );
    expect(view.queryByLabelText("Click to publish") != undefined).toBe(!expectShown);

    // When: no startFrame from the replacement yet
    mockCurrentRenderer = replacement;
    view.rerender(
      <ThemeProvider isDark={false}>
        <RendererOverlay {...baseProps} perspective />
      </ThemeProvider>,
    );

    // Then
    expect(view.queryByLabelText("Click to publish") != undefined).toBe(expectShown);
  });

  it("should keep following startFrame after the renderer is replaced", () => {
    // Given
    const view = render(
      <ThemeProvider isDark={false}>
        <RendererOverlay {...baseProps} />
      </ThemeProvider>,
    );
    const replacement = createMockRenderer();
    mockCurrentRenderer = replacement;
    view.rerender(
      <ThemeProvider isDark={false}>
        <RendererOverlay {...baseProps} perspective />
      </ThemeProvider>,
    );

    // When
    replacement.fixedFrameId = "map";
    act(() => {
      mockRendererEventCallbacks.get("startFrame")?.(0n, replacement);
    });

    // Then
    expect(view.getByLabelText("Click to publish")).toBeInTheDocument();
  });
});
