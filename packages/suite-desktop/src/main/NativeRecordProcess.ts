// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { spawn } from "child_process";

// One outstanding reply per process. A history query can share the transport
// with playback but never moves the playback cursor.
export class NativeRecordProcess {
  readonly #child;
  readonly #stream: AsyncIterator<Buffer>;
  #tail: Promise<void> = Promise.resolve();
  #closed = false;
  #remaining: Buffer = Buffer.alloc(0);
  #queued = 0;
  public constructor(executable: string, files: string[]) {
    this.#child = spawn(executable, files, {
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    this.#stream = this.#child.stdout[Symbol.asyncIterator]();
    this.#child.on("error", () => {
      this.close();
    });
    this.#child.stdin.on("error", () => {
      this.close();
    });
  }
  async #read(size: number): Promise<Buffer> {
    const out = Buffer.allocUnsafeSlow(size);
    let offset = 0;
    while (offset < size) {
      if (this.#remaining.length === 0) {
        const chunk = await this.#stream.next();
        if (chunk.done === true) {
          throw new Error("Native Record decoder exited");
        }
        this.#remaining = chunk.value;
      }
      const used = this.#remaining.copy(out, offset);
      this.#remaining = this.#remaining.subarray(used);
      offset += used;
    }
    return out;
  }
  public async request(command?: string): Promise<Uint8Array> {
    if (this.#closed || this.#queued >= 32) {
      throw new Error("Record session closed or overloaded");
    }
    ++this.#queued;
    const task = this.#tail.then(async () => {
      if (this.#closed) {
        throw new Error("Record session closed");
      }
      const timer = setTimeout(() => {
        this.close();
      }, 120000);
      try {
        if (command != undefined) {
          this.#child.stdin.write(command + "\n");
        }
        const size = (await this.#read(4)).readUInt32LE();
        if (size < 4 || size > 128 * 1024 * 1024) {
          throw new Error("Invalid native response");
        }
        return await this.#read(size);
      } finally {
        clearTimeout(timer);
      }
    });
    this.#tail = task.then(
      () => undefined,
      () => {
        this.close();
      },
    );
    try {
      return await task;
    } finally {
      --this.#queued;
    }
  }
  public close(): void {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    this.#child.kill();
    this.#child.stdout.destroy();
  }
}
