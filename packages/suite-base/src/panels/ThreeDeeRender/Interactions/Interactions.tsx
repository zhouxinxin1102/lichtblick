// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/
//
// This file incorporates work covered by the following copyright and
// permission notice:
//
//   Copyright 2018-2021 Cruise LLC
//
//   This source code is licensed under the Apache License, Version 2.0,
//   found at http://www.apache.org/licenses/LICENSE-2.0
//   You may not use this file except in compliance with the License.

import { Cursor20Regular } from "@fluentui/react-icons";
import { Button, Typography } from "@mui/material";

import type { LayoutActions } from "@lichtblick/suite";
import ExpandingToolbar, {
  ToolGroup,
  ToolGroupFixedSizePane,
} from "@lichtblick/suite-base/components/ExpandingToolbar";

import ObjectDetails from "./ObjectDetails";
import SourceDetails from "./SourceDetails";
import TopicLink from "./TopicLink";
import { InteractionData } from "./types";
import type { SnapshotTrackingStatus } from "../IRenderer";
import { Pose } from "../transforms";

export const OBJECT_TAB_TYPE = "Selected object";
export type TabType = typeof OBJECT_TAB_TYPE;

export type SelectionObject = {
  object: {
    pose: Pose;
    interactionData?: InteractionData;
  };
  instanceIndex: number | undefined;
};

type Props = {
  addPanel: LayoutActions["addPanel"];
  interactionsTabType?: TabType;
  onShowTopicSettings?: (topic: string) => void;
  selectedObject?: SelectionObject;
  setInteractionsTabType: (arg0?: TabType) => void;
  timezone: string | undefined;
  trackingStatus?: SnapshotTrackingStatus;
  onCancelTracking?: () => void;
};

// eslint-disable-next-line @typescript-eslint/no-shadow
const InteractionsBaseComponent = React.memo<Props>(function InteractionsBaseComponent({
  addPanel,
  selectedObject,
  interactionsTabType,
  onShowTopicSettings,
  setInteractionsTabType,
  timezone,
  trackingStatus,
  onCancelTracking,
}: Props) {
  const selectedInteractionData = selectedObject?.object.interactionData;
  const originalMessage = selectedInteractionData?.originalMessage;
  const instanceDetails = selectedInteractionData?.instanceDetails;

  return (
    <ExpandingToolbar
      tooltip="Inspect objects"
      icon={<Cursor20Regular />}
      selectedTab={interactionsTabType}
      onSelectTab={(newSelectedTab) => {
        setInteractionsTabType(newSelectedTab);
      }}
    >
      <ToolGroup name={OBJECT_TAB_TYPE}>
        <ToolGroupFixedSizePane>
          {trackingStatus != undefined && (
            <Button size="small" onClick={onCancelTracking}>
              Stop tracking
            </Button>
          )}
          {originalMessage ? (
            <>
              {selectedInteractionData.topic && (
                <TopicLink
                  addPanel={addPanel}
                  onShowTopicSettings={onShowTopicSettings}
                  topic={selectedInteractionData.topic}
                />
              )}
              {selectedInteractionData.sourceInspection && (
                <SourceDetails
                  derivedTopic={selectedInteractionData.topic}
                  inspection={selectedInteractionData.sourceInspection}
                  timezone={timezone}
                />
              )}
              {instanceDetails ? (
                <ObjectDetails selectedObject={instanceDetails} timezone={timezone} />
              ) : (
                <></>
              )}
              <ObjectDetails
                selectedObject={originalMessage}
                interactionData={selectedInteractionData}
                timezone={timezone}
              />
            </>
          ) : (
            <Typography
              variant="body2"
              color="text.disabled"
              gutterBottom
              role={trackingStatus ? "status" : undefined}
            >
              {trackingStatus === "absent"
                ? "Object not present in the current frame."
                : trackingStatus === "waiting"
                  ? "Waiting for the tracked object."
                  : trackingStatus === "unavailable"
                    ? "The tracked object cannot be displayed in the current frame."
                    : "Click an object in the 3D view to select it."}
            </Typography>
          )}
        </ToolGroupFixedSizePane>
      </ToolGroup>
    </ExpandingToolbar>
  );
});

// Wrap the Interactions so that we don't rerender every time any part of the PanelContext config changes, but just the
// one value that we care about.
export default function Interactions(props: Props): React.JSX.Element {
  return <InteractionsBaseComponent {...props} />;
}
