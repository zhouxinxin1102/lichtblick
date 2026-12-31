// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { Next20Regular, Previous20Regular } from "@fluentui/react-icons";
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  Tooltip,
  MenuItem,
  TextField,
} from "@mui/material";
import { useSnackbar } from "notistack";
import { useState } from "react";

import {
  MessagePipelineContext,
  useMessagePipeline,
} from "@lichtblick/suite-base/components/MessagePipeline";
import Stack from "@lichtblick/suite-base/components/Stack";
import {
  TimelineSettings,
  usePlayerSelection,
} from "@lichtblick/suite-base/context/PlayerSelectionContext";
import { PlayerPresence } from "@lichtblick/suite-base/players/types";

const selectTopics = (ctx: MessagePipelineContext) => ctx.sortedTopics;
const selectPresence = (ctx: MessagePipelineContext) => ctx.playerState.presence;
const labels = {
  recorded: "Recording time",
  measured: "Measurement time",
  published: "Publication time",
};

function validateTimestampRules(rules: string): boolean {
  const keys = new Set<string>();
  const validPath = (path: string) =>
    path
      .split(".")
      .every((part) => /^\d+$/.test(part) && Number(part) > 0 && Number(part) < 2 ** 29);
  return rules
    .split("\n")
    .filter((line) => line.trim())
    .every((line) => {
      const [scope, name, axis, field, encoding, unit, ...extra] = line.trim().split(/\s+/);
      if (
        !scope ||
        !name ||
        !axis ||
        !field ||
        !encoding ||
        !unit ||
        extra.length > 0 ||
        !["topic", "type"].includes(scope) ||
        !["measured", "published"].includes(axis) ||
        !validPath(field)
      ) {
        return false;
      }
      const key = [scope, name, axis].join(" ");
      if (keys.has(key)) {
        return false;
      }
      keys.add(key);
      if (encoding === "seconds-nanos") {
        return validPath(unit);
      }
      if (encoding === "float32" || encoding === "float64") {
        return unit === "s";
      }
      return (
        ["varint", "fixed32", "fixed64"].includes(encoding) &&
        ["ns", "us", "ms", "s"].includes(unit)
      );
    });
}

export default function TimelineControls(): React.JSX.Element | null {
  const { timeline } = usePlayerSelection();
  const topics = useMessagePipeline(selectTopics);
  const presence = useMessagePipeline(selectPresence);
  const { enqueueSnackbar } = useSnackbar();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<TimelineSettings>({
    axis: "recorded",
    rules: "",
  });
  const [topic, setTopic] = useState("");
  const [busy, setBusy] = useState(false);
  if (!timeline) {
    return null;
  }
  const selectedTopic = topics.some((item) => item.name === topic) ? topic : "";
  const valid =
    validateTimestampRules(draft.rules) &&
    (draft.axis === "recorded" || draft.rules.trim().length > 0);
  const step = async (direction: "previous" | "next") => {
    setBusy(true);
    try {
      if (!(await timeline.seekByTopic(selectedTopic, direction))) {
        enqueueSnackbar("No adjacent message on this topic", {
          variant: "info",
        });
      }
    } catch (error) {
      enqueueSnackbar(String(error), { variant: "error" });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button
        size="small"
        onClick={() => {
          setDraft(timeline.settings);
          setOpen(true);
        }}
      >
        {labels[timeline.settings.axis]}
      </Button>
      {selectedTopic && (
        <Stack direction="row" gap={0}>
          <Tooltip title={`Previous message: ${selectedTopic}`}>
            <span>
              <IconButton
                size="small"
                aria-label="Previous topic message"
                disabled={busy || presence !== PlayerPresence.PRESENT}
                onClick={() => void step("previous")}
              >
                <Previous20Regular />
              </IconButton>
            </span>
          </Tooltip>
          <Tooltip title={`Next message: ${selectedTopic}`}>
            <span>
              <IconButton
                size="small"
                aria-label="Next topic message"
                disabled={busy || presence !== PlayerPresence.PRESENT}
                onClick={() => void step("next")}
              >
                <Next20Regular />
              </IconButton>
            </span>
          </Tooltip>
        </Stack>
      )}
      <Dialog open={open} onClose={() => setOpen(false)} fullWidth maxWidth="sm">
        <DialogTitle>Playback timeline</DialogTitle>
        <DialogContent>
          <Stack gap={2} paddingTop={1}>
            <TextField
              select
              size="small"
              label="Time axis"
              value={draft.axis}
              onChange={(event) =>
                setDraft({
                  ...draft,
                  axis: event.target.value as TimelineSettings["axis"],
                })
              }
            >
              {Object.entries(labels).map(([axis, label]) => (
                <MenuItem key={axis} value={axis}>
                  {label}
                </MenuItem>
              ))}
            </TextField>
            <TextField
              multiline
              minRows={3}
              label="Protobuf timestamp rules"
              value={draft.rules}
              onChange={(event) => setDraft({ ...draft, rules: event.target.value })}
              error={!valid}
              helperText="One rule per line: topic /name measured 1.2 varint ns (or type MessageName). Use protobuf field numbers. Missing timestamps use recording time. Alternative axes scan the file and restart playback; native JPEG topics are only available on recording time."
            />
            <TextField
              select
              size="small"
              label="Step by topic (adds playback bar buttons)"
              value={selectedTopic}
              onChange={(event) => setTopic(event.target.value)}
            >
              <MenuItem value="">Select a topic</MenuItem>
              {topics.map((item) => (
                <MenuItem key={item.name} value={item.name}>
                  {item.name}
                </MenuItem>
              ))}
            </TextField>
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setOpen(false)}>Close</Button>
          <Button
            disabled={
              !valid ||
              busy ||
              (draft.axis === timeline.settings.axis && draft.rules === timeline.settings.rules)
            }
            onClick={() => {
              setOpen(false);
              timeline.apply(draft);
            }}
          >
            Apply timeline
          </Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
