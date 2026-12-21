// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { Button, MenuItem, Select, Stack, Typography } from "@mui/material";
import { useMemo, useState } from "react";
import Tree from "react-json-tree";

import { useDataSourceInfo } from "@lichtblick/suite-base/PanelAPI";
import { messagePathStructures } from "@lichtblick/suite-base/components/MessagePathSyntax/messagePathsForDatatype";
import { copyMessageReplacer } from "@lichtblick/suite-base/panels/RawMessagesCommon/copyMessageReplacer";
import { enumLabel } from "@lichtblick/suite-base/panels/RawMessagesCommon/enumLabel";
import { getValueLabels } from "@lichtblick/suite-base/panels/RawMessagesCommon/utils";
import clipboard from "@lichtblick/suite-base/util/clipboard";
import {
  EntitySourceInspection,
  resolveEntitySource,
} from "@lichtblick/suite-base/util/entitySources";
import { enumValuesByDatatypeAndField } from "@lichtblick/suite-base/util/enums";
import { getItemString } from "@lichtblick/suite-base/util/getItemString";
import { useJsonTreeTheme } from "@lichtblick/suite-base/util/globalConstants";
import { formatTimeRaw } from "@lichtblick/suite-base/util/time";

export default function SourceDetails({
  inspection,
  timezone,
}: {
  inspection: EntitySourceInspection;
  timezone: string | undefined;
}): React.JSX.Element {
  const { datatypes } = useDataSourceInfo();
  const theme = useJsonTreeTheme();
  const [referenceIndex, setReferenceIndex] = useState(0);
  const [fullMessage, setFullMessage] = useState(false);
  const [copyStatus, setCopyStatus] = useState("");
  const { frame, entityId } = inspection;
  const event = frame.originalMessageEvent;
  const references = frame.entitySources?.[entityId];
  const reference = references?.[referenceIndex] ?? references?.[0];
  const schema = useMemo(() => {
    try {
      return messagePathStructures(datatypes);
    } catch {
      return {};
    }
  }, [datatypes]);
  const mapping = useMemo(() => enumValuesByDatatypeAndField(datatypes), [datatypes]);
  const prefix = fullMessage ? [] : (reference?.path ?? []);
  const resolved = !event
    ? { error: "Original source event unavailable" }
    : !reference
      ? { error: "No source reference declared" }
      : reference.error
        ? { error: reference.error }
        : resolveEntitySource(event.message, prefix);
  const copy = (value: unknown) => {
    void clipboard.copy(JSON.stringify(value, copyMessageReplacer, 2) ?? "undefined").then(
      () => {
        setCopyStatus("Copied");
      },
      () => {
        setCopyStatus("Copy failed");
      },
    );
  };
  return (
    <Stack spacing={1}>
      <Typography variant="subtitle2">Original source — entity {entityId}</Typography>
      {event && (
        <Typography variant="caption">
          Topic: {event.topic}
          <br />
          Schema: {event.schemaName}
          <br />
          Receive/log time: {formatTimeRaw(event.receiveTime)}
          <br />
          {event.publishTime && (
            <>
              Publish time: {formatTimeRaw(event.publishTime)}
              <br />
            </>
          )}
        </Typography>
      )}
      {references && references.length > 1 && (
        <Select
          size="small"
          value={referenceIndex < references.length ? referenceIndex : 0}
          onChange={(e) => {
            setReferenceIndex(Number(e.target.value));
          }}
        >
          {references.map((item, index) => (
            <MenuItem key={index} value={index}>
              {item.label ?? `Reference ${index + 1}`}
            </MenuItem>
          ))}
        </Select>
      )}
      <Typography variant="caption">
        Source path: {JSON.stringify(reference?.path ?? [])}
      </Typography>
      <Stack direction="row" spacing={1}>
        <Button
          size="small"
          onClick={() => {
            setFullMessage((full) => !full);
          }}
        >
          {fullMessage ? "Show source object" : "Show exact full message"}
        </Button>
        {!resolved.error && (
          <Button
            size="small"
            onClick={() => {
              copy(resolved.value);
            }}
          >
            Copy source data
          </Button>
        )}
      </Stack>
      <Typography variant="caption" role="status">
        {copyStatus}
      </Typography>
      {resolved.error ? (
        <Typography role="status">Source unavailable: {resolved.error}</Typography>
      ) : (
        <Tree
          data={resolved.value}
          hideRoot
          invertTheme={false}
          theme={{ ...theme, tree: { margin: 0 } }}
          shouldExpandNode={() => false}
          getItemString={(type, data, itemType, itemString, keyPath) =>
            getItemString(type, data, itemType, itemString, keyPath, timezone)
          }
          labelRenderer={(keyPath) => (
            <span
              onContextMenu={(e) => {
                e.preventDefault();
                const result = resolveEntitySource(resolved.value, [...keyPath].reverse());
                if (!result.error) {
                  copy(result.value);
                }
              }}
              title="Right-click to copy this subtree"
            >
              {keyPath[0]}
            </span>
          )}
          valueRenderer={(label, value, ...keyPath) => {
            const path = [...prefix, ...keyPath.slice().reverse()];
            const constantName = enumLabel(
              event ? schema[event.schemaName] : undefined,
              mapping,
              path,
              value,
            );
            const { arrLabel, itemLabel } = getValueLabels({
              constantName,
              label,
              itemValue: value,
              keyPath,
            });
            return (
              <span
                onContextMenu={(e) => {
                  e.preventDefault();
                  copy(value);
                }}
                title="Right-click to copy value"
              >
                {arrLabel}
                {itemLabel}
              </span>
            );
          }}
        />
      )}
      <Typography variant="subtitle2">Converted SceneEntity / instance details</Typography>
    </Stack>
  );
}
