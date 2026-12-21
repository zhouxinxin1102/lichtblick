// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { MessagePathStructureItem } from "@lichtblick/message-path";
import { enumValuesByDatatypeAndField } from "@lichtblick/suite-base/util/enums";

import { getStructureItemForPath } from "./getValueActionForValue";

/** Field-aware lookup shared with Raw Messages; path is relative to the original schema. */
export function enumLabel(
  root: MessagePathStructureItem | undefined,
  mapping: ReturnType<typeof enumValuesByDatatypeAndField>,
  path: (string | number)[],
  value: unknown,
  fallback?: string,
): string | undefined {
  try {
    const child = getStructureItemForPath(root, path);
    const field = path
      .slice()
      .reverse()
      .find((key) => typeof key === "string");
    return child && typeof field === "string"
      ? mapping[child.datatype]?.[field]?.[String(value)]
      : fallback;
  } catch {
    // Missing/incompatible metadata cannot justify a label.
    return fallback;
  }
}
