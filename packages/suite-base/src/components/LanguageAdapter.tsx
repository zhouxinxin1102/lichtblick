// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { useEffect } from "react";
import { useTranslation } from "react-i18next";

import { AppSetting } from "@lichtblick/suite-base/AppSetting";
import { useAppConfiguration } from "@lichtblick/suite-base/context/AppConfigurationContext";
import { resolveLanguage } from "@lichtblick/suite-base/i18n";
import { reportError } from "@lichtblick/suite-base/reportError";

/** Apply saved settings without remounting the workspace or resetting its state. */
export default function LanguageAdapter(): React.JSX.Element {
  const configuration = useAppConfiguration();
  const { i18n } = useTranslation();
  useEffect(() => {
    const apply = () => {
      const saved = configuration.get(AppSetting.LANGUAGE);
      if (typeof saved === "string" && saved !== "") {
        void i18n.changeLanguage(resolveLanguage(saved)).catch(reportError);
      }
      document.documentElement.lang = i18n.resolvedLanguage ?? "en";
    };
    const updateDocumentLanguage = () => {
      document.documentElement.lang = i18n.resolvedLanguage ?? "en";
    };
    apply();
    configuration.addChangeListener(AppSetting.LANGUAGE, apply);
    i18n.on("languageChanged", updateDocumentLanguage);
    return () => {
      configuration.removeChangeListener(AppSetting.LANGUAGE, apply);
      i18n.off("languageChanged", updateDocumentLanguage);
    };
  }, [configuration, i18n]);
  return <></>;
}
