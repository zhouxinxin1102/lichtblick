// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import * as _ from "lodash-es";
import ReactDOM from "react-dom";

import { CameraModelsMap } from "@lichtblick/den/image/types";
import Logger from "@lichtblick/log";
import {
  RegisterMessageConverterArgs,
  SemanticLabel,
  ExtensionContext,
  TopicAliasFunction,
  ExtensionModule,
  ExtensionPanelRegistration,
  RegisterCameraModelArgs,
} from "@lichtblick/suite";
import { ExtensionSettings } from "@lichtblick/suite-base/components/PanelSettings/types";
import {
  ContributionPoints,
  RegisteredPanel,
} from "@lichtblick/suite-base/context/ExtensionCatalogContext";
import { ExtensionInfo } from "@lichtblick/suite-base/types/Extensions";
import { InstalledMessageConverter } from "@lichtblick/suite-base/types/messageConverters";

const log = Logger.getLogger(__filename);

function validLabel(label: Partial<SemanticLabel> | undefined): boolean {
  const name = label?.displayName;
  return (
    typeof label?.id === "string" &&
    /^[A-Za-z0-9_-]+(?:[.][A-Za-z0-9_-]+)*$/.test(label.id) &&
    typeof name?.en === "string" &&
    name.en.trim().length > 0 &&
    (typeof name.zh === "undefined" || (typeof name.zh === "string" && name.zh.trim().length > 0))
  );
}

export function buildContributionPoints(
  extension: ExtensionInfo,
  unwrappedExtensionSource: string | ExtensionModule,
): ContributionPoints {
  // registered panels stored by their fully qualified id
  // the fully qualified id is the extension name + panel name
  const panels: Record<string, RegisteredPanel> = {};
  const messageConverters: InstalledMessageConverter[] = [];
  const panelSettings: ExtensionSettings = {};
  const topicAliasFunctions: ContributionPoints["topicAliasFunctions"] = [];
  const cameraModels: CameraModelsMap = new Map();

  log.debug(`Mounting extension ${extension.qualifiedName}`);

  const module = { exports: {} };
  const require = (name: string) => {
    return { react: React, "react-dom": ReactDOM }[name];
  };

  const extensionMode =
    process.env.NODE_ENV === "production"
      ? "production"
      : process.env.NODE_ENV === "test"
        ? "test"
        : "development";

  const recordedSources: NonNullable<ContributionPoints["recordedSources"]> = [];
  const dataLoaders: NonNullable<ContributionPoints["dataLoaders"]> = [];
  const dataProcessors: NonNullable<ContributionPoints["dataProcessors"]> = [];
  const ctx: ExtensionContext = {
    mode: extensionMode,
    registerRecordedSource(registration) {
      const validId = /^[a-zA-Z][a-zA-Z0-9._-]*$/;
      if (!Object.is(registration.apiVersion, 1)) {
        throw new Error("Unsupported recorded source API version");
      }
      const fields = registration.fields;
      if (
        typeof registration.id !== "string" ||
        !validId.test(registration.id) ||
        !registration.displayName.trim() ||
        !registration.workerSource.trim() ||
        fields.some((field) => typeof field.id !== "string" || !validId.test(field.id)) ||
        new Set(fields.map((field) => field.id)).size !== fields.length ||
        recordedSources.some((entry) => entry.id === registration.id)
      ) {
        throw new Error("Invalid or duplicate recorded source registration");
      }
      recordedSources.push({
        ...registration,
        extensionId: extension.id,
        namespace: extension.namespace,
      });
    },
    registerDataLoader(registration) {
      const suffix = registration.supportedFileType;
      const probe = registration.probeFile;
      const id = suffix ?? ("id" in registration ? registration.id : undefined);
      if (
        String(registration.type) !== "file" ||
        (suffix != undefined && !/^\.[a-zA-Z0-9_-]+$/.test(suffix)) ||
        (probe != undefined && typeof probe !== "function") ||
        (suffix == undefined &&
          (typeof probe !== "function" || !id || !/^[a-zA-Z][a-zA-Z0-9._-]*$/.test(id))) ||
        !registration.wasmUrl.startsWith("data:application/wasm;base64,")
      ) {
        throw new Error(
          "Expected an embedded WASM Data Loader with a suffix or a named content probe",
        );
      }
      if (dataLoaders.some((d) => (d.supportedFileType ?? ("id" in d ? d.id : undefined)) === id)) {
        throw new Error("Duplicate Data Loader for " + id);
      }
      dataLoaders.push({
        ...registration,
        extensionId: extension.id,
        namespace: extension.namespace,
      });
    },

    registerPanel: (registration: ExtensionPanelRegistration) => {
      log.debug(`Extension ${extension.qualifiedName} registering panel: ${registration.name}`);

      const panelId = `${extension.qualifiedName}.${registration.name}`;
      if (panels[panelId]) {
        log.warn(`Panel ${panelId} is already registered`);
        return;
      }

      panels[panelId] = {
        extensionId: extension.id,
        extensionName: extension.qualifiedName,
        extensionNamespace: extension.namespace,
        registration,
      };
    },

    registerDataProcessor(registration) {
      const validId = /^[a-zA-Z][a-zA-Z0-9._-]*$/;
      if (
        typeof registration.id !== "string" ||
        !validId.test(registration.id) ||
        dataProcessors.some((processor) => processor.id === registration.id)
      ) {
        throw new Error("Invalid or duplicate data processor id");
      }
      const inputs = Object.entries(registration.inputs);
      const outputs = Object.entries(registration.outputs);
      if (
        inputs.some(
          ([key, input]) =>
            !validId.test(key) || typeof input.topic !== "string" || input.topic.trim() === "",
        ) ||
        outputs.length === 0 ||
        outputs.some(([key, output]) => {
          const layer = output.semanticLayer;
          const required = output.requiredInputs;
          return (
            !validId.test(key) ||
            typeof output.process !== "function" ||
            !validLabel(layer) ||
            !Array.isArray(layer.groupPath) ||
            !Array.from(layer.groupPath).every(validLabel) ||
            (required != undefined &&
              (!Array.isArray(required) ||
                required.some(
                  (input) =>
                    typeof input !== "string" || !Object.hasOwn(registration.inputs, input),
                )))
          );
        })
      ) {
        throw new Error("Invalid data processor inputs or outputs");
      }
      dataProcessors.push({
        ...registration,
        inputs: Object.fromEntries(inputs.map(([key, input]) => [key, { ...input }])),
        outputs: Object.fromEntries(
          outputs.map(([key, output]) => [
            key,
            {
              ...output,
              requiredInputs: output.requiredInputs && [...output.requiredInputs],
            },
          ]),
        ),
        extensionId: extension.id,
        extensionNamespace: extension.namespace,
      });
    },

    registerMessageConverter: <Src>(messageConverter: RegisterMessageConverterArgs<Src>) => {
      if (
        messageConverter.fromTopic != undefined &&
        (typeof messageConverter.fromTopic !== "string" || messageConverter.fromTopic.length === 0)
      ) {
        throw new Error("Converter fromTopic must be a nonempty topic name");
      }
      const suffix = messageConverter.outputTopicSuffix;
      // Extension modules may be plain JavaScript.
      const layer = messageConverter.semanticLayer;
      if (typeof layer !== "undefined") {
        if (typeof suffix !== "string") {
          throw new Error("Semantic layer requires a named converter output");
        }
        if (
          !validLabel(layer) ||
          !Array.isArray(layer.groupPath) ||
          layer.groupPath.length === 0 ||
          !Array.from(layer.groupPath).every(validLabel)
        ) {
          throw new Error("Invalid semantic layer id, displayName or groupPath");
        }
      }
      const mode: unknown = messageConverter.sceneUpdateMode;
      if (
        mode != undefined &&
        (mode !== "snapshot" ||
          suffix == undefined ||
          messageConverter.toSchemaName !== "foxglove.SceneUpdate")
      ) {
        throw new Error("Snapshot mode requires a named foxglove.SceneUpdate output");
      }
      if (suffix != undefined) {
        if (
          !suffix ||
          suffix.split("/").some((part) => !part || part === "." || part === "..") ||
          suffix.startsWith("/")
        ) {
          throw new Error(`Invalid converter output topic suffix: ${suffix}`);
        }
        if (
          messageConverters.some(
            (existing) =>
              existing.fromSchemaName === messageConverter.fromSchemaName &&
              existing.fromTopic === messageConverter.fromTopic &&
              existing.outputTopicSuffix === suffix,
          )
        ) {
          throw new Error(
            `Duplicate converter output for ${messageConverter.fromSchemaName}/${suffix}`,
          );
        }
      }
      log.debug(
        `Extension ${extension.qualifiedName} registering message converter from: ${messageConverter.fromSchemaName} to: ${messageConverter.toSchemaName}`,
      );

      messageConverters.push({
        ...messageConverter,
        extensionNamespace: extension.namespace,
        extensionId: extension.id,
      } as InstalledMessageConverter);

      const converterSettings = _.mapValues(messageConverter.panelSettings, (settings) => ({
        [messageConverter.fromSchemaName]: settings,
      }));

      _.merge(panelSettings, converterSettings);
    },

    registerTopicAliases: (aliasFunction: TopicAliasFunction) => {
      topicAliasFunctions.push({ aliasFunction, extensionId: extension.id });
    },

    registerCameraModel({ name, modelBuilder }: RegisterCameraModelArgs) {
      log.debug(`Extension ${extension.qualifiedName} registering camera model: ${name}`);

      cameraModels.set(name, { extensionId: extension.id, modelBuilder });
    },
  };

  try {
    if (typeof unwrappedExtensionSource === "string") {
      // eslint-disable-next-line no-new-func, @typescript-eslint/no-implied-eval
      const fn = new Function("module", "require", unwrappedExtensionSource);
      fn(module, require, {});
    }
    const wrappedExtensionModule =
      typeof unwrappedExtensionSource === "string"
        ? (module.exports as ExtensionModule)
        : unwrappedExtensionSource;

    wrappedExtensionModule.activate(ctx);
  } catch (err: unknown) {
    recordedSources.length = 0;
    dataLoaders.length = 0;
    dataProcessors.length = 0;
    log.error(err);
  }

  return {
    panels,
    messageConverters,
    topicAliasFunctions,
    panelSettings,
    ...(recordedSources.length > 0 ? { recordedSources } : {}),
    ...(dataProcessors.length > 0 ? { dataProcessors } : {}),
    ...(dataLoaders.length > 0 ? { dataLoaders } : {}),
    cameraModels,
  };
}
