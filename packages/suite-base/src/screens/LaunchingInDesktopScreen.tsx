// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { Link, Typography } from "@mui/material";
import { ReactElement, useEffect } from "react";
import { Trans, useTranslation } from "react-i18next";

import { useSessionStorageValue } from "@lichtblick/hooks";
import { AppSetting } from "@lichtblick/suite-base/AppSetting";
import Stack from "@lichtblick/suite-base/components/Stack";
import { LaunchPreferenceValue } from "@lichtblick/suite-base/types/LaunchPreferenceValue";

export function LaunchingInDesktopScreen(): ReactElement {
  const { t } = useTranslation("general");
  const [, setLaunchPreference] = useSessionStorageValue(AppSetting.LAUNCH_PREFERENCE);

  const cleanWebURL = new URL(window.location.href);
  cleanWebURL.searchParams.delete("openIn");

  function openWeb() {
    setLaunchPreference(LaunchPreferenceValue.WEB);
    window.location.href = cleanWebURL.href;
  }

  useEffect(() => {
    const desktopURL = new URL("lichtblick://open");
    cleanWebURL.searchParams.forEach((v, k) => {
      if (k && v) {
        desktopURL.searchParams.set(k, v);

        // Temporarily send both sets of params until desktop app is updated to
        // use new ds.* parameters.
        switch (k) {
          case "ds":
            desktopURL.searchParams.set("type", v);
            break;
          case "ds.deviceId":
            desktopURL.searchParams.set("deviceId", v);
            break;
          case "ds.importId":
            desktopURL.searchParams.set("importId", v);
            break;
          case "ds.end":
            desktopURL.searchParams.set("end", v);
            break;
          case "ds.start":
            desktopURL.searchParams.set("start", v);
            break;
          case "ds.url":
            desktopURL.searchParams.set("url", v);
            break;
          case "time":
            desktopURL.searchParams.set("seekTo", v);
            break;
        }
      }
    });

    window.location.href = desktopURL.href;
  });

  return (
    <Stack alignItems="center" justifyContent="center" fullHeight>
      <Stack
        alignItems="center"
        justifyContent="center"
        fullHeight
        gap={2.5}
        style={{ maxWidth: 480 }}
      >
        <Typography align="center" variant="h2" fontWeight={600}>
          {t("launching")}
        </Typography>
        <Typography align="center" fontWeight={600}>
          {t("desktopRedirect")}
        </Typography>
        <Stack gap={0.5}>
          <Typography align="center">
            <Trans
              t={t}
              i18nKey="alsoOpenInBrowser"
              components={{
                browserLink: <Link color="primary" underline="hover" onClick={openWeb} />,
              }}
            />
          </Typography>
          <Typography align="center">
            {t("notInstalled")}&nbsp;
            <Link
              color="primary"
              underline="hover"
              href="https://github.com/lichtblick-suite/lichtblick/releases"
              target="_blank"
            >
              {t("downloadApp")}
            </Link>
          </Typography>
        </Stack>
      </Stack>
    </Stack>
  );
}
