// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { spawn } from "child_process";
import { randomUUID } from "crypto";
import { openSync, unlinkSync, closeSync, read } from "fs";

// Each session owns a private, immediately unlinked tmpfs file. Only the helper
// inherits the fd. Renderer IPC gets a snapshot, never a path or descriptor.
function createSlot(): number | undefined {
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

type Frame = {
  width: number;
  height: number;
  pixels: Uint8Array;
  format?: "I420" | "NV12";
  bt709?: boolean;
};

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
  #slot?: number;
  #reading = false;
  #meta?: Omit<Frame, "pixels">;

  public constructor(executable: string) {
    const mode = process.env.LICHTBLICK_HEVC_TRANSPORT;
    if (mode === "shm" && process.platform === "linux") {
      this.#slot = createSlot();
    }
    const args =
      this.#slot != undefined ? ["--yuv-shm"] : mode === "yuv" || mode === "shm" ? ["--yuv"] : [];
    try {
      this.#child = spawn(executable, args, {
        stdio: ["pipe", "pipe", "ignore", this.#slot ?? "ignore"],
        windowsHide: true,
      });
    } catch (error) {
      this.#releaseSlot();
      throw error;
    }
    this.#child.on("error", (err) => {
      this.close(err);
    });
    this.#child.stdin!.on("error", (err) => {
      this.close(err);
    });
    this.#child.on("exit", (code) => {
      this.close(new Error(`FFmpeg decoder exited (${code})`));
    });
    this.#child.stdout!.on("data", (bytes: Buffer) => {
      let chunk = bytes;
      const pending = this.#pending;
      if (!pending || this.#reading) {
        this.close();
        return;
      }
      if (!this.#pixels) {
        const copied = chunk.copy(this.#header, this.#offset);
        this.#offset += copied;
        if (this.#offset < 8) {
          return;
        }
        const width = this.#header.readUInt16LE();
        const tag = this.#header.readUInt16LE(2);
        const format = (tag & 3) === 1 ? "I420" : (tag & 3) === 2 ? "NV12" : undefined;
        const shared = (tag & 8) !== 0;
        if (tag > 15 || (tag !== 0 && !format) || (shared && this.#slot == undefined)) {
          this.close(new Error("Invalid FFmpeg output format"));
          return;
        }
        const height = this.#header.readUInt32LE(4);
        if (
          (format && (width % 2 !== 0 || height % 2 !== 0)) ||
          width === 0 ||
          height === 0 ||
          width > 4096 ||
          height > 2304
        ) {
          this.close(new Error("Invalid FFmpeg output dimensions"));
          return;
        }
        this.#meta = {
          width,
          height,
          ...(format ? { format, bt709: (tag & 4) !== 0 } : {}),
        };
        this.#pixels = Buffer.allocUnsafeSlow(width * height * (format ? 1.5 : 4));
        this.#offset = 0;
        chunk = chunk.subarray(copied);
        if (shared && this.#slot != undefined) {
          this.#reading = true;
          const pixels = this.#pixels;
          read(this.#slot, pixels, 0, pixels.length, 0, (error, count) => {
            this.#reading = false;
            if (this.#closed) {
              this.#releaseSlot();
            } else if (error || count !== pixels.length) {
              this.close(error ?? new Error("Short HEVC slot read"));
            } else {
              this.#finish(pixels);
            }
          });
          return;
        }
      }
      this.#offset += chunk.copy(this.#pixels, this.#offset);
      if (this.#offset === this.#pixels.length) {
        this.#finish(this.#pixels);
      }
    });
  }

  #finish(pixels: Buffer): void {
    const pending = this.#pending!;
    clearTimeout(pending.timer);
    pending.resolve({ ...this.#meta!, pixels });
    this.#pending = undefined;
    this.#pixels = undefined;
    this.#offset = 0;
  }

  #releaseSlot(): void {
    if (this.#slot != undefined && !this.#reading) {
      closeSync(this.#slot);
      this.#slot = undefined;
    }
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
      this.#child.stdin!.write(size);
      this.#child.stdin!.write(data);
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
    this.#releaseSlot();
  }
}
