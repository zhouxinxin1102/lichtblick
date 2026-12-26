// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { EntitySourceReference, Immutable, MessageEvent } from "@lichtblick/suite";

/** One shared frame reference for all primitives in an accepted snapshot. */
export type EntitySourceFrame = Pick<
  Immutable<MessageEvent>,
  "originalMessageEvent" | "entitySources"
>;

export type EntitySourceInspection = {
  frame: EntitySourceFrame;
  entityId: string;
  annotationPath?: readonly (string | number)[];
};

export type SourceResolution = { value: unknown; error?: never } | { error: string; value?: never };

/** Own data properties only: never invoke getters, evaluate expressions or walk prototypes. */
export function resolveEntitySource(
  root: unknown,
  path: readonly (string | number)[],
): SourceResolution {
  let value = root;
  for (const key of path) {
    if (
      (typeof key !== "string" && typeof key !== "number") ||
      (typeof key === "number" && (!Number.isSafeInteger(key) || key < 0))
    ) {
      return { error: "Malformed source path" };
    }
    if (value == undefined || typeof value !== "object") {
      return { error: "Source path is unavailable" };
    }
    if (Array.isArray(value) && (typeof key !== "number" || key >= value.length)) {
      return { error: "Source array index is unavailable" };
    }
    if (!Array.isArray(value) && typeof key !== "string") {
      return { error: "Source property requires a string key" };
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !("value" in descriptor)) {
      return { error: "Source own data property is unavailable" };
    }
    value = descriptor.value;
  }
  return { value };
}

/** Copy only declaration paths, never the input payload. Invalid declarations do not reject geometry. */
export function sourceReference(
  root: unknown,
  path: readonly (string | number)[],
  label?: string,
): EntitySourceReference {
  if (
    !Array.isArray(path) ||
    path.some(
      (key) =>
        typeof key !== "string" &&
        (typeof key !== "number" || !Number.isSafeInteger(key) || key < 0),
    ) ||
    (label != undefined && typeof label !== "string")
  ) {
    return { path: [], error: "Malformed source declaration" };
  }
  const result = resolveEntitySource(root, path);
  return { path: [...path], label, ...(result.error ? { error: result.error } : {}) };
}
