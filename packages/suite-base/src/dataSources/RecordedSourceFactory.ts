// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { RegisteredRecordedSource } from "../context/ExtensionCatalogContext";
import { IDataSourceFactory } from "../context/PlayerSelectionContext";
import { IterablePlayer } from "../players/IterablePlayer";
import { RecordedSession } from "../players/IterablePlayer/RecordedSource/RecordedSession";

const factories = new WeakMap<RegisteredRecordedSource, IDataSourceFactory>();

function publicOrigin(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (
      (url.protocol === "https:" || url.protocol === "http:") &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.pathname === "/"
    ) {
      return url.origin;
    }
  } catch {
    // Invalid origins remain private. The source can report its own validation errors.
  }
  return undefined;
}

function factory(registration: RegisteredRecordedSource): IDataSourceFactory {
  const existing = factories.get(registration);
  if (existing) {
    return existing;
  }
  const { namespace, extensionId, id, displayName, description, fields, workerSource } =
    registration;
  const sourceId = ["recorded", namespace ?? "local", extensionId, id]
    .map(encodeURIComponent)
    .join(":");
  const publicFields = fields.filter(
    (field) =>
      field.secret !== true &&
      field.id !== "urls" &&
      field.id !== "eventId" &&
      (field.urlPersistence === "origin" || typeof field.urlPersistence?.validate === "function"),
  );

  const source: IDataSourceFactory = {
    id: sourceId,
    type: "connection",
    ephemeral: true,
    displayName,
    description,
    iconName: "FileASPX",
    formConfig: {
      fields: fields.map(
        ({ id: fieldId, label, description: help, placeholder, secret, multiline }) => ({
          id: fieldId,
          label,
          description: help,
          placeholder,
          secret,
          multiline,
        }),
      ),
    },
    initialize({ params, metricsCollector, fromUrl }) {
      const publicParams: Record<string, string> = {};
      for (const field of publicFields) {
        const value = params?.[field.id];
        if (typeof value !== "string" || value.trim() === "") {
          continue;
        }
        try {
          const policy = field.urlPersistence;
          const serialized =
            policy === "origin"
              ? publicOrigin(value)
              : policy?.validate(value) === true
                ? value
                : undefined;
          if (serialized != undefined) {
            publicParams[field.id] = serialized;
          }
        } catch {
          // A failing extension validator must not expose the field or prevent manual opening.
        }
      }
      const options =
        fromUrl === true && publicFields.length > 0
          ? publicParams
          : Object.fromEntries(
              fields
                .filter((field) => fromUrl !== true || field.secret !== true)
                .map((field) => [field.id, params?.[field.id]]),
            );
      const session = new RecordedSession(
        workerSource,
        options,
        () =>
          new Worker(
            new URL(
              "@lichtblick/suite-base/players/IterablePlayer/RecordedSource/RecordedSource.worker",
              import.meta.url,
            ),
          ),
      );
      // Interrupt pending requests even if the player state machine is awaiting them.
      class RecordedPlayer extends IterablePlayer {
        public override close(): void {
          super.close();
          void session.terminate();
        }
      }
      return new RecordedPlayer({
        sourceId,
        source: session,
        name: displayName,
        metricsCollector,
        urlParams:
          publicFields.length > 0 && Object.keys(publicParams).length === publicFields.length
            ? publicParams
            : undefined,
      });
    },
  };
  factories.set(registration, source);
  return source;
}

export function withRecordedSources(
  builtins: readonly IDataSourceFactory[],
  registrations: readonly RegisteredRecordedSource[],
): readonly IDataSourceFactory[] {
  if (registrations.length === 0) {
    return builtins;
  }
  const candidates = registrations.map(factory);
  return [
    ...builtins,
    ...candidates.filter(
      (candidate) =>
        !builtins.some(
          (source) =>
            source.id === candidate.id || source.legacyIds?.includes(candidate.id) === true,
        ) && candidates.filter((source) => source.id === candidate.id).length === 1,
    ),
  ];
}
