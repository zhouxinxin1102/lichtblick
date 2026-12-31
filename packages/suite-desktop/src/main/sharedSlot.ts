// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { randomUUID } from "crypto";
import { openSync, unlinkSync, closeSync } from "fs";

// Each session owns a private, immediately unlinked tmpfs file. Only the helper
// inherits the fd. Renderer IPC gets a snapshot, never a path or descriptor.
export function createSlot(): number | undefined {
  const name = `/dev/shm/lichtblick-${randomUUID()}`;
  let fd;
  try {
    fd = openSync(name, "wx+", 0o600);
    unlinkSync(name);
    return fd;
  } catch {
    if (fd != undefined) {
      closeSync(fd);
    }
    return undefined;
  }
}
