// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { extname } from "path";

// Cyber Recorder appends the segment number and optionally the recording time.
export function localFileExtension(name: string): string {
  return /\.record(?:\.\d+(?:\.\d{14})?)?$/i.test(name) ? ".record" : extname(name);
}
