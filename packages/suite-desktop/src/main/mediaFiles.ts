// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { access, lstat, readdir, realpath } from "fs/promises";
import path from "path";

export async function resolveMediaPath(root: string, parts: readonly string[]): Promise<string> {
  if (!Array.isArray(parts) || parts.length > 128 || (await realpath(root)) !== root) {
    throw new Error("Invalid directory grant");
  }
  let current = root;
  for (const part of parts) {
    if (typeof part !== "string" || !part || part === "." || part === ".." || /[\\/:]/.test(part)) {
      throw new Error("Invalid file name");
    }
    current = path.join(current, part);
    if ((await lstat(current)).isSymbolicLink() || (await realpath(current)) !== current) {
      throw new Error("Links are not supported");
    }
  }
  return current;
}

export async function listMedia(
  root: string,
  parts: readonly string[],
): Promise<{ name: string; directory: boolean }[]> {
  const entries = await readdir(await resolveMediaPath(root, parts), { withFileTypes: true });
  return entries
    .filter(
      (entry) =>
        entry.isDirectory() ||
        (entry.isFile() && /\.(?:mcap|record(?:\.\d+(?:\.\d{14})?)?)$/i.test(entry.name)),
    )
    .map((entry) => ({ name: entry.name, directory: entry.isDirectory() }))
    .sort((a, b) =>
      b.directory !== a.directory
        ? Number(b.directory) - Number(a.directory)
        : a.name.localeCompare(b.name, undefined, { numeric: true }),
    );
}

export async function resolveMediaFile(root: string, parts: readonly string[]): Promise<string> {
  const file = await resolveMediaPath(root, parts);
  if (!/\.(?:mcap|record(?:\.\d+(?:\.\d{14})?)?)$/i.test(file) || !(await lstat(file)).isFile()) {
    throw new Error("Only MCAP or Cyber Record files can be opened");
  }
  await access(file, 4);
  return file;
}
