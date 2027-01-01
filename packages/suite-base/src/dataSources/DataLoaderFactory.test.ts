// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import type { RegisteredDataLoader } from "../context/ExtensionCatalogContext";
import type { IDataSourceFactory } from "../context/PlayerSelectionContext";
import { withDataLoaders } from "./DataLoaderFactory";

const common = {
  type: "file" as const,
  extensionId: "example.loader",
  wasmUrl: "data:application/wasm;base64,AGFzbQEAAAA=",
};

it("keeps suffix-only registration IDs and skips legacy loaders shadowed by built-ins", () => {
  const builtIn: IDataSourceFactory = {
    id: "record", displayName: "Record", type: "file", supportedFileTypes: [".record"], initialize: jest.fn(),
  };
  const result = withDataLoaders([builtIn], [
    { ...common, supportedFileType: ".record" },
    { ...common, supportedFileType: ".custom" },
  ]);
  expect(result.map((source) => source.id)).toEqual(["record", "data-loader:local:example.loader:.custom"]);
});

it("passes content probes through the host factory, including suffix-free loaders", () => {
  const probeFile = jest.fn().mockResolvedValue(true);
  const registrations: RegisteredDataLoader[] = [
    { ...common, id: "binary", probeFile },
    { ...common, supportedFileType: ".dat", probeFile },
  ];
  const result = withDataLoaders([], registrations);
  expect(result.map((source) => source.id)).toEqual([
    "data-loader:local:example.loader:content:binary",
    "data-loader:local:example.loader:.dat",
  ]);
  expect(result.every((source) => source.probeFile === probeFile)).toBe(true);
  expect(result[0]?.supportedFileTypes).toBeUndefined();
});
