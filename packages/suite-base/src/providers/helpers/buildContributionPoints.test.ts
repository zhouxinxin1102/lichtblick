// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { TopicAliasFunction, ExtensionPanelRegistration, PanelSettings } from "@lichtblick/suite";
import ExtensionBuilder from "@lichtblick/suite-base/testing/builders/ExtensionBuilder";
import { InstalledMessageConverter } from "@lichtblick/suite-base/types/messageConverters";
import { BasicBuilder } from "@lichtblick/test-builders";

import { buildContributionPoints } from "./buildContributionPoints";

describe("buildContributionPoints", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("should initialize contribution objects", () => {
    const consoleErrorMock = jest.spyOn(console, "error").mockImplementation(() => {});
    const extensionInfo = ExtensionBuilder.extensionInfo();

    const result = buildContributionPoints(extensionInfo, "");

    expect(result).toHaveProperty("panels", {});
    expect(result).toHaveProperty("messageConverters", []);
    expect(result).toHaveProperty("topicAliasFunctions", []);
    expect(result).toHaveProperty("panelSettings", {});
    consoleErrorMock.mockRestore();
  });

  it("scopes file loaders to the activating extension and rejects duplicates", () => {
    const info = ExtensionBuilder.extensionInfo();
    const register = `ctx.registerDataLoader({ type: "file", supportedFileType: ".record",
      supportsMultiFile: true, wasmUrl: "data:application/wasm;base64,AGFzbQEAAAA=" });`;
    const activate = (body: string) =>
      buildContributionPoints(info, `module.exports.activate = ctx => { ${body} }`).dataLoaders;
    expect(activate(register)).toMatchObject([
      { extensionId: info.id, supportedFileType: ".record", supportsMultiFile: true },
    ]);
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    expect(activate(register + register)).toBeUndefined();
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it("registers content-only file loaders with stable IDs", () => {
    const info = ExtensionBuilder.extensionInfo();
    const result = buildContributionPoints(
      info,
      `module.exports.activate = ctx => ctx.registerDataLoader({
      type: "file", id: "private-format", probeFile: async reader => (await reader.read(0, 1))[0] === 42,
      wasmUrl: "data:application/wasm;base64,AGFzbQEAAAA=",
    })`,
    );
    expect(result.dataLoaders).toMatchObject([
      { id: "private-format", probeFile: expect.any(Function) },
    ]);
  });

  it("should register a panel", () => {
    const extensionInfo = ExtensionBuilder.extensionInfo();
    const panelName = BasicBuilder.string();
    const panelId = `${extensionInfo.qualifiedName}.${panelName}`;
    const registration: ExtensionPanelRegistration = {
      name: panelName,
      initPanel: jest.fn(),
    };

    (globalThis as any).panel = registration;
    const extensionSource = `
      module.exports = {
        activate: (ctx) => {
          ctx.registerPanel(globalThis.panel);
        }
      };
    `;

    const result = buildContributionPoints(extensionInfo, extensionSource);

    expect(result.panels[panelId]).toBeDefined();
    expect(result.panels[panelId]).toEqual(
      expect.objectContaining({
        extensionId: extensionInfo.id,
        extensionName: extensionInfo.qualifiedName,
        extensionNamespace: extensionInfo.namespace,
        registration: expect.objectContaining({
          name: panelName,
          initPanel: expect.any(Function),
        }),
      }),
    );
    delete (globalThis as any).panel;
  });

  it("should warn when trying to register a duplicate panel", () => {
    const logWarnMock = jest.spyOn(console, "warn").mockImplementation(() => {});
    const extensionInfo = ExtensionBuilder.extensionInfo();
    const panelName = BasicBuilder.string();
    const panelId = `${extensionInfo.qualifiedName}.${panelName}`;
    const registration: ExtensionPanelRegistration = {
      name: panelName,
      initPanel: jest.fn(),
    };

    (globalThis as any).panel = registration;
    const extensionSource = `
      module.exports = {
        activate: (ctx) => {
          ctx.registerPanel(globalThis.panel);
          ctx.registerPanel(globalThis.panel);
        }
      };
    `;

    const result = buildContributionPoints(extensionInfo, extensionSource);

    expect(result.panels[panelId]).toBeDefined();
    expect(logWarnMock).toHaveBeenCalledWith(
      expect.stringContaining(`Panel ${panelId} is already registered`),
    );
    delete (globalThis as any).panel;
    logWarnMock.mockRestore();
  });

  it("should register a message converter", () => {
    const extensionInfo = ExtensionBuilder.extensionInfo();
    const messageConverter: InstalledMessageConverter = {
      fromSchemaName: BasicBuilder.string(),
      toSchemaName: BasicBuilder.string(),
      panelSettings: {},
      extensionId: extensionInfo.id,
      converter: jest.fn(),
    };

    (globalThis as any).messageConverter = messageConverter;
    const extensionSource = `
      module.exports = {
        activate: (ctx) => {
          ctx.registerMessageConverter(globalThis.messageConverter);
        }
      };
    `;

    const result = buildContributionPoints(extensionInfo, extensionSource);

    expect(result.messageConverters).toHaveLength(1);
    expect(result.messageConverters).toHaveLength(1);
    expect(result.messageConverters[0]).toEqual({
      ...messageConverter,
      extensionNamespace: extensionInfo.namespace,
      extensionId: extensionInfo.id,
    });
    delete (globalThis as any).messageConverter;
  });

  it("should register a message converter with panel settings", () => {
    const extensionInfo = ExtensionBuilder.extensionInfo();
    const panelSettingsA: PanelSettings<unknown> = {
      defaultConfig: BasicBuilder.genericDictionary(String),
      handler: jest.fn(),
      settings: jest.fn(),
    };
    const panelSettingsB: PanelSettings<unknown> = {
      defaultConfig: BasicBuilder.genericDictionary(String),
      handler: jest.fn(),
      settings: jest.fn(),
    };
    const messageConverter: InstalledMessageConverter = {
      fromSchemaName: BasicBuilder.string(),
      toSchemaName: BasicBuilder.string(),
      panelSettings: {
        panelSettingsA,
        panelSettingsB,
      },
      converter: jest.fn(),
    };

    (globalThis as any).messageConverter = messageConverter;
    const extensionSource = `
      module.exports = {
        activate: (ctx) => {
          ctx.registerMessageConverter(globalThis.messageConverter);
        }
      };
    `;

    const result = buildContributionPoints(extensionInfo, extensionSource);

    expect(result.panelSettings).toBeDefined();
    expect(Object.keys(result.panelSettings)).toHaveLength(2);
    expect(result.messageConverters).toHaveLength(1);
    expect(result.messageConverters[0]?.extensionId).toEqual(extensionInfo.id);
    expect(result.panelSettings.panelSettingsA).toHaveProperty(messageConverter.fromSchemaName);
    expect(result.panelSettings.panelSettingsA![messageConverter.fromSchemaName]).toEqual(
      panelSettingsA,
    );
    expect(result.panelSettings.panelSettingsB).toHaveProperty(messageConverter.fromSchemaName);
    expect(result.panelSettings.panelSettingsB![messageConverter.fromSchemaName]).toEqual(
      panelSettingsB,
    );
    delete (globalThis as any).messageConverter;
  });

  it("registers topic aliases correctly", () => {
    const extensionInfo = ExtensionBuilder.extensionInfo();
    const aliasFunction: TopicAliasFunction = jest.fn();

    (globalThis as any).topicAliasFunction = aliasFunction;
    const extensionSource = `
      module.exports = {
        activate: (ctx) => {
          ctx.registerTopicAliases(globalThis.topicAliasFunction);
        }
      };
    `;

    const result = buildContributionPoints(extensionInfo, extensionSource);

    expect(result.topicAliasFunctions).toHaveLength(1);
    expect(result.topicAliasFunctions[0]!.extensionId).toBe(extensionInfo.id);
    expect(result.topicAliasFunctions[0]!.aliasFunction).toBe(aliasFunction);
    delete (globalThis as any).topicAliasFunction;
  });
});

it("activates a directly imported built-in module", () => {
  const info = {
    id: "builtin.test",
    name: "test",
    qualifiedName: "builtin.test",
    displayName: "Test",
    description: "",
    homepage: "",
    keywords: [],
    license: "MPL-2.0",
    namespace: "local" as const,
    publisher: "Lichtblick",
    version: "1.0.0",
  };
  const points = buildContributionPoints(info, {
    activate(ctx) {
      ctx.registerPanel({ name: "Hello", initPanel: () => undefined });
    },
  });
  expect(points.panels["builtin.test.Hello"]).toBeDefined();
});

it("rejects duplicate independent outputs during built-in activation", () => {
  const info = ExtensionBuilder.extensionInfo();
  const converter = {
    fromSchemaName: "demo.Objects",
    toSchemaName: "foxglove.SceneUpdate",
    outputTopicSuffix: "viz/geometry",
    converter: () => ({}),
  };
  const points = buildContributionPoints(info, {
    activate(ctx) {
      ctx.registerMessageConverter(converter);
      ctx.registerMessageConverter(converter);
    },
  });
  expect(points.messageConverters).toHaveLength(1);
  expect(console.error).toHaveBeenCalled();
  jest.mocked(console.error).mockClear();
});

it.each([
  { toSchemaName: "foxglove.SceneUpdate" },
  { toSchemaName: "demo.Other", outputTopicSuffix: "geometry" },
])("rejects incompatible snapshot registration %o", (output) => {
  const points = buildContributionPoints(ExtensionBuilder.extensionInfo(), {
    activate(ctx) {
      ctx.registerMessageConverter({
        fromSchemaName: "demo.Objects",
        ...output,
        sceneUpdateMode: "snapshot",
        converter: () => ({}),
      });
    },
  });
  expect(points.messageConverters).toHaveLength(0);
  expect(console.error).toHaveBeenCalled();
  jest.mocked(console.error).mockClear();
});

const group = { id: "demo", displayName: { en: "Demo" } };
const layer = { ...group, groupPath: [group] };
it.each([
  { semanticLayer: null },
  { semanticLayer: { ...layer, id: "bad/id" } },
  { semanticLayer: { ...layer, displayName: { en: " " } } },
  { semanticLayer: { ...layer, groupPath: [] } },
  { semanticLayer: { ...layer, groupPath: [null] } },
  { semanticLayer: { ...layer, displayName: { en: "Demo", zh: 4 } } },
  { semanticLayer: layer, outputTopicSuffix: undefined },
])("rejects malformed semantic registration %o", (overrides) => {
  const points = buildContributionPoints(ExtensionBuilder.extensionInfo(), {
    activate(ctx) {
      ctx.registerMessageConverter({
        fromSchemaName: "demo.Objects",
        toSchemaName: "foxglove.SceneUpdate",
        outputTopicSuffix: "scene",
        converter: () => ({}),
        ...overrides,
      } as InstalledMessageConverter);
    },
  });
  expect(points.messageConverters).toHaveLength(0);
  expect(console.error).toHaveBeenCalled();
  jest.mocked(console.error).mockClear();
});

it("accepts named semantic layers across converter output schemas", () => {
  const points = buildContributionPoints(ExtensionBuilder.extensionInfo(), {
    activate(ctx) {
      for (const [toSchemaName, outputTopicSuffix] of [
        ["foxglove.SceneUpdate", "scene"],
        ["foxglove.PointCloud", "points"],
      ] as const) {
        ctx.registerMessageConverter({
          fromSchemaName: "demo.Objects",
          toSchemaName,
          outputTopicSuffix,
          converter: () => ({}),
          semanticLayer: layer,
        });
      }
    },
  });
  expect(points.messageConverters.map((converter) => converter.semanticLayer)).toEqual([
    layer,
    layer,
  ]);
});
