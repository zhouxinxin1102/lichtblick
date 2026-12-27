/** @jest-environment jsdom */

// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import "@testing-library/jest-dom";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { AppSetting } from "@lichtblick/suite-base/AppSetting";
import AppConfigurationContext from "@lichtblick/suite-base/context/AppConfigurationContext";
import { initI18n, sharedI18nObject as i18n } from "@lichtblick/suite-base/i18n";
import { makeMockAppConfiguration } from "@lichtblick/suite-base/util/makeMockAppConfiguration";

import { LanguageSettings } from "./AppSettingsDialog/settings";
import LanguageAdapter from "./LanguageAdapter";

function StatefulPanel(): React.JSX.Element {
  const [count, setCount] = useState(0);
  const { t } = useTranslation("panels");
  return (
    <button
      onClick={() => {
        setCount(count + 1);
      }}
    >
      {t("plot")} {count}
    </button>
  );
}

afterEach(async () => {
  await i18n.changeLanguage("en");
});

it("restores a saved language, switches without remounting panel state and restores it on reload", async () => {
  await initI18n({ language: "en" });
  const configuration = makeMockAppConfiguration([[AppSetting.LANGUAGE, "zh-CN"]]);
  const tree = (
    <AppConfigurationContext.Provider value={configuration}>
      <LanguageAdapter />
      <LanguageSettings />
      <StatefulPanel />
    </AppConfigurationContext.Provider>
  );
  const first = render(tree);
  const panel = await screen.findByRole("button", { name: "曲线图 0" });
  fireEvent.click(panel);
  expect(screen.getByRole("combobox")).toHaveTextContent("简体中文");
  fireEvent.mouseDown(screen.getByRole("combobox"));
  fireEvent.click(await screen.findByRole("option", { name: "English" }));
  await screen.findByRole("button", { name: "Plot 1" });
  expect(configuration.get(AppSetting.LANGUAGE)).toBe("en");
  await waitFor(() => {
    expect(document.documentElement.lang).toBe("en");
  });
  first.unmount();
  await initI18n({ language: "zh-CN" });
  render(tree);
  await screen.findByRole("button", { name: "Plot 0" });
  await act(async () => {
    await configuration.set(AppSetting.LANGUAGE, "zh-CN");
  });
  await screen.findByRole("button", { name: "曲线图 0" });
});
