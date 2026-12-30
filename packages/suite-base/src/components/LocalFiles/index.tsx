// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import {
  ChevronDown16Regular,
  ChevronRight16Regular,
  Document16Regular,
} from "@fluentui/react-icons";
import { Button, ListItemButton, Typography } from "@mui/material";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import Stack from "@lichtblick/suite-base/components/Stack";
import { DirectoryGrant, MediaEntry, desktopMedia } from "@lichtblick/suite-base/desktopMedia";

let lastGrant: DirectoryGrant | undefined;

function Directory({ id, parts }: { id: string; parts: string[] }): React.JSX.Element {
  const { t } = useTranslation("appBar");
  const [entries, setEntries] = useState<MediaEntry[]>();
  const [expanded, setExpanded] = useState<string[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    void desktopMedia
      ?.list(id, parts)
      .then((rows) => {
        if (active) {
          setEntries(rows);
        }
      })
      .catch(() => {
        if (active) {
          setFailed(true);
        }
      });
    return () => {
      active = false;
    };
  }, [id, parts]);
  return (
    <Stack paddingLeft={1}>
      {failed && (
        <Typography color="error" variant="body2">
          {t("directoryError")}
        </Typography>
      )}
      {entries?.length === 0 && <Typography variant="body2">{t("noMcap")}</Typography>}
      {entries?.map(({ name, directory }) => {
        const open = expanded.includes(name);
        const toggle = () => {
          setExpanded((old) =>
            old.includes(name) ? old.filter((x) => x !== name) : [...old, name],
          );
        };
        const activate = () => {
          void desktopMedia?.open(id, [...parts, name]).catch(() => {
            setFailed(true);
          });
        };
        return (
          <Stack key={name}>
            <ListItemButton
              dense
              disableGutters
              title={name}
              aria-expanded={directory ? open : undefined}
              onClick={directory ? toggle : undefined}
              onDoubleClick={directory ? undefined : activate}
              onKeyDown={(event) => {
                if (!directory && event.key === "Enter") {
                  activate();
                }
              }}
            >
              {directory ? (
                open ? (
                  <ChevronDown16Regular />
                ) : (
                  <ChevronRight16Regular />
                )
              ) : (
                <Document16Regular />
              )}
              <Typography noWrap variant="body2">
                {name}
              </Typography>
            </ListItemButton>
            {directory && open && <Directory id={id} parts={[...parts, name]} />}
          </Stack>
        );
      })}
    </Stack>
  );
}

const root: string[] = [];
export default function LocalFiles(): React.JSX.Element {
  const { t } = useTranslation("appBar");
  const [grant, setGrant] = useState(lastGrant);
  const [failed, setFailed] = useState(false);
  async function choose() {
    try {
      const result = await desktopMedia?.choose();
      if (result) {
        lastGrant = result;
        setGrant(result);
        setFailed(false);
      }
    } catch {
      setFailed(true);
    }
  }
  return (
    <Stack gap={1} padding={1}>
      <Button
        variant="outlined"
        onClick={() => {
          void choose();
        }}
      >
        {t("chooseDirectory")}
      </Button>
      {failed && <Typography color="error">{t("directoryError")}</Typography>}
      {grant && (
        <>
          <Typography variant="subtitle2">{grant.name}</Typography>
          <Directory key={grant.id} id={grant.id} parts={root} />
        </>
      )}
    </Stack>
  );
}
