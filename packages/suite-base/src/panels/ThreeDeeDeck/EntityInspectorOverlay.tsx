// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { SceneUpdate } from "@foxglove/schemas";
import { Button, Chip, IconButton, Stack, Typography } from "@mui/material";
import { useMemo, useState } from "react";
import Tree from "react-json-tree";

import { fromNanoSec } from "@lichtblick/rostime";
import SourceDetails from "@lichtblick/suite-base/panels/ThreeDeeRender/Interactions/SourceDetails";
import clipboard from "@lichtblick/suite-base/util/clipboard";
import { useJsonTreeTheme } from "@lichtblick/suite-base/util/globalConstants";
import { formatTimeRaw } from "@lichtblick/suite-base/util/time";

import { useStyles } from "./ThreeDeeDeck.style";
import { DeckPerfSnapshot } from "./perfMetrics";
import { SelectedEntityInfo, TopicSourceRecord } from "./types";

type Props = {
  selectedEntity: SelectedEntityInfo | undefined;
  onClearSelection: () => void;
  getTopicSourceRecord: (topic: string) => TopicSourceRecord | undefined;
  missingTransformFrames: readonly string[];
  renderFrameId: string;
  enableStats: boolean;
  perfSnapshot: DeckPerfSnapshot;
  timezone: string | undefined;
  staticBenchmarkMode: boolean;
};

function formatNs(nsStr: string): string {
  try {
    const ns = BigInt(nsStr);
    if (ns <= 0n) {
      return "0.000000000";
    }
    return formatTimeRaw(fromNanoSec(ns));
  } catch {
    return nsStr;
  }
}

export function EntityInspectorOverlay(props: Props): React.JSX.Element {
  const {
    selectedEntity,
    onClearSelection,
    getTopicSourceRecord,
    missingTransformFrames,
    renderFrameId,
    enableStats,
    perfSnapshot,
    timezone,
    staticBenchmarkMode,
  } = props;

  const { classes } = useStyles();
  const jsonTreeTheme = useJsonTreeTheme();
  const [showRawDetails, setShowRawDetails] = useState(false);
  const [copiedStats, setCopiedStats] = useState(false);

  // On-demand raw field resolution: only runs when user explicitly expands raw details.
  const rawLookup = useMemo(() => {
    if (!showRawDetails || !selectedEntity) {
      return undefined;
    }
    const record = getTopicSourceRecord(selectedEntity.topic);
    if (!record) {
      return undefined;
    }
    if (record.sourceFrame?.originalMessageEvent) {
      return {
        kind: "sourceFrame" as const,
        inspection: {
          frame: record.sourceFrame,
          entityId: selectedEntity.entityId,
        },
      };
    }
    const sceneUpdate = record.messageEvent.message as Partial<SceneUpdate> | undefined;
    const matchedEntity = sceneUpdate?.entities?.find(
      (entity) => entity.id === selectedEntity.entityId,
    );
    return {
      kind: "entityMessage" as const,
      topic: record.messageEvent.topic,
      schemaName: record.messageEvent.schemaName,
      data: matchedEntity ?? record.messageEvent.message,
    };
  }, [showRawDetails, selectedEntity, getTopicSourceRecord]);

  const handleCopyPerfJson = async () => {
    try {
      await clipboard.copy(JSON.stringify(perfSnapshot, undefined, 2) ?? "{}");
      setCopiedStats(true);
      setTimeout(() => {
        setCopiedStats(false);
      }, 1500);
    } catch {
      // Ignore clipboard errors in restricted environments
    }
  };

  return (
    <>
      <div className={classes.topLeftOverlay}>
        {staticBenchmarkMode && (
          <div className={classes.statsCard}>
            <strong>Static Buffer Benchmark Mode (B-Group)</strong>
          </div>
        )}

        {missingTransformFrames.length > 0 && (
          <div className={classes.warningCard} role="alert" data-testid="missing-transform-warning">
            <strong>Missing transform</strong> to display frame{" "}
            <code>{renderFrameId || "(unset)"}</code>: {missingTransformFrames.join(", ")}
          </div>
        )}

        {enableStats && (
          <div className={classes.statsCard} data-testid="deck-perf-stats">
            <Stack direction="row" justifyContent="space-between" alignItems="center" mb={0.5}>
              <strong>3D (deck.gl) Perf</strong>
              <Button
                size="small"
                variant="text"
                className={classes.copyButton}
                onClick={() => {
                  void handleCopyPerfJson();
                }}
              >
                {copiedStats ? "Copied" : "Copy JSON"}
              </Button>
            </Stack>
            <div>
              Frame P50 / P95: {perfSnapshot.frameIntervalP50Ms.toFixed(1)} /{" "}
              {perfSnapshot.frameIntervalP95Ms.toFixed(1)} ms ({perfSnapshot.fpsEstimate.toFixed(1)}{" "}
              FPS)
            </div>
            <div>
              Clock lag: {perfSnapshot.clockLagMs.toFixed(1)} ms | Seek:{" "}
              {perfSnapshot.lastSeekLatencyMs != undefined
                ? `${perfSnapshot.lastSeekLatencyMs.toFixed(1)} ms`
                : "n/a"}
            </div>
            <div>
              Ingest: {perfSnapshot.ingestDispatchMs.toFixed(2)} ms | Worker:{" "}
              {perfSnapshot.workerBuildMs.toFixed(2)} ms | RTT:{" "}
              {perfSnapshot.transferRoundtripMs.toFixed(2)} ms | Deck:{" "}
              {perfSnapshot.deckUpdateMs.toFixed(2)} ms
            </div>
            <div>
              Queue: {perfSnapshot.queueDepth} | Coalesced: {perfSnapshot.coalescedFrames} | Stale
              dropped: {perfSnapshot.staleDroppedFrames}
            </div>
            <div>
              Primitives: {perfSnapshot.totalCubes} cubes, {perfSnapshot.totalPaths} paths,{" "}
              {perfSnapshot.totalTexts} texts | Style upload:{" "}
              {(perfSnapshot.styleUploadBytes / 1024).toFixed(1)} KB
            </div>
          </div>
        )}
      </div>

      {selectedEntity && (
        <div className={classes.inspectorCard} data-testid="deck-entity-inspector">
          <div className={classes.inspectorHeader}>
            <Stack direction="row" spacing={0.75} alignItems="center">
              <Typography variant="subtitle2" fontWeight={600}>
                {selectedEntity.entityId}
              </Typography>
              <Chip size="small" label={selectedEntity.primitiveType} />
            </Stack>
            <IconButton
              size="small"
              aria-label="Close inspector"
              onClick={() => {
                setShowRawDetails(false);
                onClearSelection();
              }}
            >
              ×
            </IconButton>
          </div>

          <div className={classes.metaRow}>
            <Typography variant="caption" color="text.secondary">
              Topic
            </Typography>
            <Typography variant="caption" fontFamily="monospace">
              {selectedEntity.topic}
            </Typography>
          </div>
          <div className={classes.metaRow}>
            <Typography variant="caption" color="text.secondary">
              Frame
            </Typography>
            <Typography variant="caption" fontFamily="monospace">
              {selectedEntity.frameId || "(none)"}
            </Typography>
          </div>
          <div className={classes.metaRow}>
            <Typography variant="caption" color="text.secondary">
              Message time
            </Typography>
            <Typography variant="caption" fontFamily="monospace">
              {formatNs(selectedEntity.timestampNs)}
            </Typography>
          </div>
          <div className={classes.metaRow}>
            <Typography variant="caption" color="text.secondary">
              Receive time
            </Typography>
            <Typography variant="caption" fontFamily="monospace">
              {formatNs(selectedEntity.receiveTimeNs)}
            </Typography>
          </div>

          {selectedEntity.metadata.length > 0 && (
            <Stack spacing={0.25} mt={0.75}>
              <Typography variant="caption" color="text.secondary" fontWeight={600}>
                Metadata
              </Typography>
              {selectedEntity.metadata.map((item) => (
                <div className={classes.metaRow} key={`${item.key}:${item.value}`}>
                  <Typography variant="caption" color="text.secondary">
                    {item.key}
                  </Typography>
                  <Typography variant="caption" fontFamily="monospace">
                    {item.value}
                  </Typography>
                </div>
              ))}
            </Stack>
          )}

          <Stack direction="row" spacing={1} mt={1}>
            <Button
              size="small"
              variant="outlined"
              onClick={() => {
                setShowRawDetails((prev) => !prev);
              }}
            >
              {showRawDetails ? "Hide raw fields" : "Inspect raw fields"}
            </Button>
          </Stack>

          {showRawDetails && (
            <div className={classes.rawDetailsBox} data-testid="deck-raw-details">
              {rawLookup?.kind === "sourceFrame" ? (
                <SourceDetails
                  inspection={rawLookup.inspection}
                  timezone={timezone}
                  derivedTopic={selectedEntity.topic}
                />
              ) : rawLookup?.kind === "entityMessage" ? (
                <Tree data={rawLookup.data} hideRoot theme={jsonTreeTheme} invertTheme={false} />
              ) : (
                <Typography variant="caption" color="text.secondary">
                  Raw message fields unavailable for this entity.
                </Typography>
              )}
            </div>
          )}
        </div>
      )}
    </>
  );
}
