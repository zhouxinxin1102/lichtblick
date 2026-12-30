// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { spawn } from "child_process";

type Frame = { width: number; height: number; pixels: Uint8Array };

export class HevcDecoder {
  readonly #child;
  #pending?: {
    resolve: (frame: Frame) => void;
    reject: (error: Error) => void;
    timer: NodeJS.Timeout;
  };
  #closed = false;
  #header = Buffer.alloc(8);
  #pixels?: Buffer;
  #offset = 0;

  public constructor(executable: string) {
    this.#child = spawn(executable, [], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
    this.#child.on("error", (err) => {
      this.close(err);
    });
    this.#child.stdin.on("error", (err) => {
      this.close(err);
    });
    this.#child.on("exit", (code) => {
      this.close(new Error(`FFmpeg decoder exited (${code})`));
    });
    this.#child.stdout.on("data", (bytes: Buffer) => {
      let chunk = bytes;
      const pending = this.#pending;
      if (!pending) {
        this.close();
        return;
      }
      if (!this.#pixels) {
        const copied = chunk.copy(this.#header, this.#offset);
        this.#offset += copied;
        if (this.#offset < 8) {
          return;
        }
        const width = this.#header.readUInt32LE();
        const height = this.#header.readUInt32LE(4);
        if (width === 0 || height === 0 || width > 4096 || height > 2304) {
          this.close(new Error("Invalid FFmpeg output dimensions"));
          return;
        }
        this.#pixels = Buffer.allocUnsafe(width * height * 4);
        this.#offset = 0;
        chunk = chunk.subarray(copied);
      }
      this.#offset += chunk.copy(this.#pixels, this.#offset);
      if (this.#offset === this.#pixels.length) {
        clearTimeout(pending.timer);
        pending.resolve({
          width: this.#header.readUInt32LE(),
          height: this.#header.readUInt32LE(4),
          pixels: this.#pixels,
        });
        this.#pending = undefined;
        this.#pixels = undefined;
        this.#offset = 0;
      }
    });
  }

  public async decode(data: Uint8Array): Promise<Frame> {
    if (
      this.#closed ||
      this.#pending ||
      !(data instanceof Uint8Array) ||
      data.length === 0 ||
      data.length > 16 * 1024 * 1024
    ) {
      throw new Error("Invalid or concurrent FFmpeg request");
    }
    return await new Promise<Frame>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.close(new Error("FFmpeg timeout"));
      }, 5000);
      this.#pending = { resolve, reject, timer };
      const size = Buffer.alloc(4);
      size.writeUInt32LE(data.length);
      this.#child.stdin.write(size);
      this.#child.stdin.write(data);
    });
  }

  public close(error = new Error("FFmpeg decoder closed")): void {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    if (this.#pending) {
      clearTimeout(this.#pending.timer);
      this.#pending.reject(error);
      this.#pending = undefined;
    }
    this.#child.kill();
  }
}
