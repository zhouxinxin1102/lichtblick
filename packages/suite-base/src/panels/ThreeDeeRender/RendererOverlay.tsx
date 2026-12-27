// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { Home20Regular, PointScan20Regular, PointScan20Filled } from "@fluentui/react-icons";
import {
  Button,
  IconButton,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  Paper,
  Tooltip,
  useTheme,
} from "@mui/material";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLongPress } from "react-use";
import tc from "tinycolor2";
import { makeStyles } from "tss-react/mui";

import { LayoutActions } from "@lichtblick/suite";
import {
  PanelContextMenu,
  PanelContextMenuItem,
} from "@lichtblick/suite-base/components/PanelContextMenu";
import PublishGoalIcon from "@lichtblick/suite-base/components/PublishGoalIcon";
import PublishPointIcon from "@lichtblick/suite-base/components/PublishPointIcon";
import PublishPoseEstimateIcon from "@lichtblick/suite-base/components/PublishPoseEstimateIcon";
import { usePanelMousePresence } from "@lichtblick/suite-base/hooks/usePanelMousePresence";
import { HUD } from "@lichtblick/suite-base/panels/ThreeDeeRender/HUD";
import { customTypography } from "@lichtblick/theme";

import { EntitySearchControl } from "./EntitySearchControl";
import type { SnapshotTrackingStatus } from "./IRenderer";
import { InteractionContextMenu, Interactions, SelectionObject, TabType } from "./Interactions";
import type { PickedRenderable } from "./Picker";
import { Renderable } from "./Renderable";
import { useRenderer, useRendererEvent } from "./RendererContext";
import { Stats } from "./Stats";
import { MouseEventObject } from "./camera";
import { PublishClickType } from "./renderables/PublishClickTool";
import { InterfaceMode } from "./types";

const PublishClickIcons: Record<PublishClickType, React.ReactNode> = {
  pose: <PublishGoalIcon fontSize="small" />,
  point: <PublishPointIcon fontSize="small" />,
  pose_estimate: <PublishPoseEstimateIcon fontSize="small" />,
};

const useStyles = makeStyles()((theme) => ({
  root: {
    position: "absolute",
    top: 10,
    right: 10,
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-end",
    gap: 10,
    pointerEvents: "none",
  },
  iconButton: {
    position: "relative",
    pointerEvents: "auto",
    aspectRatio: "1/1",
  },
  pointScanIcon: {
    transform: "rotate(45deg)",
    display: "flex",
    justifyContent: "center",
    alignItems: "center",
  },
  threeDeeButton: {
    fontFamily: customTypography.fontMonospace,
    fontFeatureSettings: theme.typography.caption.fontFeatureSettings,
    fontSize: theme.typography.caption.fontSize,
    fontWeight: theme.typography.fontWeightBold,
    lineHeight: "1em",
  },
  resetViewButton: {
    position: "absolute",
    bottom: 0,
    right: 0,
    marginBottom: theme.spacing(1),
    marginRight: theme.spacing(1),
  },
  kbd: {
    fontFamily: customTypography.fontMonospace,
    background: tc(theme.palette.common.white).darken(45).toString(),
    padding: theme.spacing(0, 0.5),
    aspectRatio: 1,
    borderRadius: theme.shape.borderRadius,
    marginLeft: theme.spacing(1),
  },
}));

type Props = {
  addPanel: LayoutActions["addPanel"];
  canPublish: boolean;
  canvas: HTMLCanvasElement | ReactNull;
  enableStats: boolean;
  interfaceMode: InterfaceMode;
  measureActive: boolean;
  onChangePublishClickType: (_: PublishClickType) => void;
  onClickMeasure: () => void;
  onClickPublish: () => void;
  onShowTopicSettings: (topic: string) => void;
  onTogglePerspective: () => void;
  perspective: boolean;
  publishActive: boolean;
  publishClickType: PublishClickType;
  timezone: string | undefined;
};

/**
 * Provides DOM overlay elements on top of the 3D scene (e.g. stats, debug GUI).
 * Memoized because the parent panel re-renders on every frame.
 */
export const RendererOverlay = memo(function RendererOverlayComponent(
  props: Readonly<Props>,
): React.JSX.Element {
  const { t } = useTranslation("threeDee");
  const { classes } = useStyles();
  const [clickedPosition, setClickedPosition] = useState<{ clientX: number; clientY: number }>({
    clientX: 0,
    clientY: 0,
  });
  const candidateRef = useRef<PickedRenderable[]>([]);
  const [selectedRenderables, updateCandidates] = useState<PickedRenderable[]>([]);
  const [selectedRenderable, setSelectedRenderable] = useState<PickedRenderable | undefined>(
    undefined,
  );
  const [trackingStatus, setTrackingStatus] = useState<SnapshotTrackingStatus>();
  const [interactionsTabType, setInteractionsTabType] = useState<TabType | undefined>(undefined);
  const renderer = useRenderer();

  const setSelectedRenderables = useCallback((candidates: PickedRenderable[]) => {
    candidateRef.current = candidates;
    updateCandidates(candidates);
  }, []);

  useRendererEvent("snapshotTrackingChanged", setTrackingStatus);

  const onCancelTracking = useCallback(() => {
    setSelectedRenderables([]);
    renderer?.setSelectedRenderable(undefined);
  }, [renderer, setSelectedRenderables]);

  const liveSelectionRef = useRef<PickedRenderable | undefined>(undefined);
  const selectedDetailsRef = useRef<unknown>(undefined);
  useRendererEvent(
    "selectedRenderable",
    useCallback((selection: PickedRenderable | undefined) => {
      liveSelectionRef.current = selection;
      selectedDetailsRef.current = selection?.renderable.sourceInspection()?.frame;
      setSelectedRenderable(selection);
    }, []),
  );
  useRendererEvent(
    "renderableRemoved",
    useCallback(
      (renderable) => {
        if (candidateRef.current.some((candidate) => candidate.renderable === renderable)) {
          setSelectedRenderables([]);
        }
      },
      [setSelectedRenderables],
    ),
  );

  // Toggle object selection mode on/off in the renderer
  useEffect(() => {
    if (renderer) {
      renderer.setPickingEnabled(interactionsTabType != undefined);
    }
  }, [interactionsTabType, renderer]);

  useRendererEvent(
    "renderablesClicked",
    useCallback(
      (selections, cursorCoords, currentRenderer) => {
        const rect = props.canvas?.getBoundingClientRect();
        if (rect) {
          setClickedPosition({
            clientX: rect.left + cursorCoords.x,
            clientY: rect.top + cursorCoords.y,
          });
        }
        setSelectedRenderables(selections.length > 1 ? selections : []);
        currentRenderer.setSelectedRenderable(selections.length === 1 ? selections[0] : undefined);
      },
      [props.canvas, setSelectedRenderables],
    ),
  );

  const [showResetViewButton, setShowResetViewButton] = useState(renderer?.canResetView() ?? false);
  useRendererEvent(
    "resetViewChanged",
    useCallback(() => {
      setShowResetViewButton(renderer?.canResetView() ?? false);
    }, [renderer]),
  );
  const onResetView = useCallback(() => {
    renderer?.resetView();
  }, [renderer]);

  const stats = props.enableStats ? (
    <div id="stats" style={{ position: "absolute", top: "10px", left: "10px" }}>
      <Stats />
    </div>
  ) : undefined;

  // Convert the list of selected renderables (if any) into MouseEventObjects
  // that can be passed to <InteractionContextMenu>, which shows a context menu
  // of candidate objects to select
  const clickedObjects = useMemo<MouseEventObject[]>(
    () =>
      selectedRenderables.map((selection) => ({
        object: {
          pose: selection.renderable.pose,
          scale: selection.renderable.scale,
          color: undefined,
          interactionData: {
            topic: selection.renderable.name,
            highlighted: undefined,
            renderable: selection.renderable,
          },
        },
        instanceIndex: selection.instanceIndex,
      })),
    [selectedRenderables],
  );

  useRendererEvent(
    "endFrame",
    useCallback(() => {
      const details = liveSelectionRef.current?.renderable.sourceInspection()?.frame;
      if (details !== selectedDetailsRef.current) {
        selectedDetailsRef.current = details;
        setSelectedRenderable((selection) => (selection ? { ...selection } : undefined));
      }
    }, []),
  );

  // Once a single renderable is selected, convert it to the SelectionObject
  // format to populate the object inspection dialog (<Interactions>)
  const selectedObject = useMemo<SelectionObject | undefined>(
    () =>
      selectedRenderable
        ? {
            object: {
              pose: selectedRenderable.renderable.pose,
              interactionData: {
                topic: selectedRenderable.renderable.topic,
                highlighted: true,
                originalMessage: selectedRenderable.renderable.details(),
                sourceInspection: selectedRenderable.renderable.sourceInspection(),
                instanceDetails:
                  selectedRenderable.instanceIndex != undefined
                    ? selectedRenderable.renderable.instanceDetails(
                        selectedRenderable.instanceIndex,
                      )
                    : undefined,
              },
            },
            instanceIndex: selectedRenderable.instanceIndex,
          }
        : undefined,
    [selectedRenderable],
  );

  const publishClickButtonRef = useRef<HTMLButtonElement>(ReactNull);
  const [publishMenuExpanded, setPublishMenuExpanded] = useState(false);
  const selectedPublishClickIcon = PublishClickIcons[props.publishClickType];

  const onLongPressPublish = useCallback(() => {
    setPublishMenuExpanded(true);
  }, []);
  const longPressPublishEvent = useLongPress(onLongPressPublish);

  const theme = useTheme();

  const [hasFixedFrame, setHasFixedFrame] = useState(renderer?.fixedFrameId != undefined);
  const [fixedFrameRenderer, setFixedFrameRenderer] = useState(renderer);
  if (fixedFrameRenderer !== renderer) {
    setFixedFrameRenderer(renderer);
    setHasFixedFrame(renderer?.fixedFrameId != undefined);
  }
  useRendererEvent(
    "startFrame",
    useCallback((_currentTime, frameRenderer) => {
      setHasFixedFrame(frameRenderer.fixedFrameId != undefined);
    }, []),
  );

  // Publish control is only available if the canPublish prop is true and we have a fixed frame in the renderer
  const showPublishControl = props.interfaceMode === "3d" && props.canPublish && hasFixedFrame;
  const publishControls = showPublishControl && (
    <>
      <Tooltip
        placement="left"
        title={props.publishActive ? t("clickToCancel") : t("clickToPublish")}
      >
        <IconButton
          {...longPressPublishEvent}
          className={classes.iconButton}
          size="small"
          color={props.publishActive ? "info" : "inherit"}
          ref={publishClickButtonRef}
          onClick={props.onClickPublish}
          data-testid="publish-button"
        >
          {selectedPublishClickIcon}
          <div
            style={{
              borderBottom: "6px solid currentColor",
              borderRight: "6px solid transparent",
              bottom: 0,
              left: 0,
              height: 0,
              width: 0,
              margin: theme.spacing(0.25),
              position: "absolute",
            }}
          />
        </IconButton>
      </Tooltip>
      <Menu
        id="publish-menu"
        anchorEl={publishClickButtonRef.current}
        anchorOrigin={{ vertical: "top", horizontal: "left" }}
        transformOrigin={{ vertical: "top", horizontal: "right" }}
        open={publishMenuExpanded}
        onClose={() => {
          setPublishMenuExpanded(false);
        }}
        slotProps={{ list: { dense: true } }}
      >
        <MenuItem
          selected={props.publishClickType === "pose_estimate"}
          onClick={() => {
            props.onChangePublishClickType("pose_estimate");
            setPublishMenuExpanded(false);
          }}
        >
          <ListItemIcon>{PublishClickIcons.pose_estimate}</ListItemIcon>
          <ListItemText disableTypography>Publish pose estimate</ListItemText>
        </MenuItem>
        <MenuItem
          selected={props.publishClickType === "pose"}
          onClick={() => {
            props.onChangePublishClickType("pose");
            setPublishMenuExpanded(false);
          }}
        >
          <ListItemIcon>{PublishClickIcons.pose}</ListItemIcon>
          <ListItemText disableTypography>Publish pose</ListItemText>
        </MenuItem>
        <MenuItem
          selected={props.publishClickType === "point"}
          onClick={() => {
            props.onChangePublishClickType("point");
            setPublishMenuExpanded(false);
          }}
        >
          <ListItemIcon>{PublishClickIcons.point}</ListItemIcon>
          <ListItemText disableTypography>Publish point</ListItemText>
        </MenuItem>
      </Menu>
    </>
  );

  const resetViewButton = showResetViewButton && (
    <Button
      className={classes.resetViewButton}
      variant="contained"
      color="secondary"
      onClick={onResetView}
      data-testid="reset-view"
    >
      {t("resetView")}
    </Button>
  );

  const getContextMenuItems = useCallback((): PanelContextMenuItem[] => {
    return renderer?.getContextMenuItems() ?? [];
  }, [renderer]);

  const mousePresenceRef = useRef<HTMLDivElement>(ReactNull);
  const mousePresent = usePanelMousePresence(mousePresenceRef);

  return (
    <>
      {props.interfaceMode === "image" && <PanelContextMenu getItems={getContextMenuItems} />}
      <div ref={mousePresenceRef} className={classes.root}>
        {
          // Only show on hover for image panel
          (props.interfaceMode === "3d" || mousePresent) && (
            <Interactions
              addPanel={props.addPanel}
              trackingStatus={trackingStatus}
              onCancelTracking={onCancelTracking}
              interactionsTabType={interactionsTabType}
              onShowTopicSettings={props.onShowTopicSettings}
              selectedObject={selectedObject}
              setInteractionsTabType={setInteractionsTabType}
              timezone={props.timezone}
            />
          )
        }
        {props.interfaceMode === "3d" && (
          <Paper square={false} elevation={4} style={{ display: "flex", flexDirection: "column" }}>
            <Tooltip
              placement="left"
              title={
                <>
                  {t("switchCamera", { dimension: props.perspective ? "2" : "3" })}
                  <kbd className={classes.kbd}>3</kbd>
                </>
              }
            >
              <IconButton
                className={classes.iconButton}
                size="small"
                color={props.perspective ? "info" : "inherit"}
                onClick={props.onTogglePerspective}
              >
                <span className={classes.threeDeeButton}>3D</span>
              </IconButton>
            </Tooltip>
            <Tooltip
              placement="left"
              title={props.measureActive ? t("cancelMeasuring") : t("measureDistance")}
            >
              <IconButton
                data-testid="measure-button"
                className={classes.iconButton}
                size="small"
                color={props.measureActive ? "info" : "inherit"}
                onClick={props.onClickMeasure}
              >
                <div className={classes.pointScanIcon}>
                  {props.measureActive ? <PointScan20Filled /> : <PointScan20Regular />}
                </div>
              </IconButton>
            </Tooltip>

            <Tooltip
              placement="left"
              title={t("returnToOriginTooltip", { frame: renderer?.config.originFrame ?? "ego" })}
            >
              <IconButton
                className={classes.iconButton}
                size="small"
                aria-label={t("returnToOrigin")}
                onClick={() => {
                  renderer?.returnToOrigin();
                }}
              >
                <Home20Regular />
              </IconButton>
            </Tooltip>
            {renderer?.entitySearch && <EntitySearchControl search={renderer.entitySearch} />}
            {publishControls}
          </Paper>
        )}
      </div>
      {clickedObjects.length > 1 && !selectedObject && (
        <InteractionContextMenu
          onClose={() => {
            setSelectedRenderables([]);
          }}
          clickedPosition={clickedPosition}
          clickedObjects={clickedObjects}
          selectObject={(selection) => {
            if (selection && candidateRef.current === selectedRenderables) {
              const renderable = (
                selection.object as unknown as { interactionData: { renderable: Renderable } }
              ).interactionData.renderable;
              const instanceIndex = selection.instanceIndex;
              setSelectedRenderables([]);
              renderer?.setSelectedRenderable({ renderable, instanceIndex });
            }
          }}
        />
      )}
      <HUD renderer={renderer} />
      {stats}
      {resetViewButton}
    </>
  );
});
