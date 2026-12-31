// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { execFile } from "child_process";
import path from "path";

import {
  MAX_JPEG_GOP_BYTES,
  MAX_JPEG_GOP_PACKETS,
  MAX_JPEG_OUTPUT_BYTES,
  type JpegCodec,
} from "@lichtblick/suite-base/src/players/IterablePlayer/Record/jpegDecodeTypes";

const MAX_PIXELS = 4096 * 2304;
const MAX_REQUESTS = 2;
const TIMEOUT_MS = 60_000;

function run(
  executable: string,
  args: string[],
  input: Buffer,
  maxBuffer: number,
  signal: AbortSignal,
): Promise<{ stdout: Buffer; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      executable,
      args,
      {
        encoding: "buffer",
        maxBuffer,
        timeout: TIMEOUT_MS,
        signal,
        killSignal: "SIGKILL",
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error) {
          reject(new Error("Native JPEG decode failed or was canceled"));
        } else {
          resolve({ stdout, stderr: stderr.toString("utf8") });
        }
      },
    );
    child.stdin?.on("error", () => {
      /* An early decoder exit is reported by execFile. */
    });
    child.stdin?.end(input);
  });
}

// Multipart JPEG framing from FFmpeg's mpjpeg muxer identifies the exact image byte count,
// unlike searching for SOI/EOI markers inside arbitrary JPEG metadata.
export function parseMultipartJpegs(buffer: Buffer): Uint8Array[] {
  const result: Uint8Array[] = [];
  const boundary = "--ffmpeg\r\n";
  let offset = 0;
  let terminated = false;
  while (offset < buffer.length) {
    if (buffer.toString("ascii", offset, offset + boundary.length) !== boundary) {
      throw new Error("Invalid JPEG response boundary");
    }
    offset += boundary.length;
    if (offset === buffer.length) {
      terminated = true;
      break;
    }
    const headerEnd = buffer.indexOf("\r\n\r\n", offset);
    if (headerEnd < offset || headerEnd - offset > 128) {
      throw new Error("Invalid JPEG response header");
    }
    const match = /^Content-type: image\/jpeg\r\nContent-length: (\d+)$/i.exec(
      buffer.toString("ascii", offset, headerEnd),
    );
    const size = Number(match?.[1]);
    const start = headerEnd + 4;
    const end = start + size;
    if (
      !Number.isSafeInteger(size) ||
      size < 4 ||
      end + 2 > buffer.length ||
      buffer.readUInt16BE(start) !== 0xffd8 ||
      buffer.readUInt16BE(end - 2) !== 0xffd9 ||
      buffer.toString("ascii", end, end + 2) !== "\r\n" ||
      result.length >= MAX_JPEG_GOP_PACKETS
    ) {
      throw new Error("Invalid JPEG response image");
    }
    result.push(new Uint8Array(buffer.subarray(start, end)));
    offset = end + 2;
  }
  if (!terminated || offset !== buffer.length || result.length === 0) {
    throw new Error("Incomplete JPEG response");
  }
  return result;
}

/** Isolated, bounded CPU subprocesses. Each request is an independent closed GOP.
 * FFprobe gives the original packet byte position for each display-order frame.
 * FFmpeg decodes the identical bytes under the same decoder settings; reject ambiguity,
 * decoder errors, missing frames, offsets not at an input packet boundary, or reordering
 * inconsistent with the probe. No state or last-frame fallback survives a request.
 */
export class IterableJpegDecoder {
  readonly #active = new Map<string, AbortController>();

  public constructor(private readonly directory: string) {
    if (!path.isAbsolute(directory)) {
      throw new Error("JPEG decoder directory must be absolute");
    }
  }

  public async decode(id: string, codec: JpegCodec, packets: Uint8Array[]): Promise<Uint8Array[]> {
    if (
      typeof id !== "string" ||
      !/^[a-f0-9-]{36}$/i.test(id) ||
      this.#active.has(id) ||
      this.#active.size >= MAX_REQUESTS ||
      (codec !== "h264" && codec !== "hevc") ||
      !Array.isArray(packets) ||
      packets.length === 0 ||
      packets.length > MAX_JPEG_GOP_PACKETS
    ) {
      throw new Error("Invalid or busy JPEG decoder request");
    }
    const offsets = new Map<number, number>();
    let bytes = 0;
    for (const [index, packet] of packets.entries()) {
      if (!(packet instanceof Uint8Array) || packet.length === 0) {
        throw new Error("Invalid JPEG decoder packet");
      }
      offsets.set(bytes, index);
      bytes += packet.length;
      if (bytes > MAX_JPEG_GOP_BYTES) {
        throw new Error("JPEG decoder input exceeds limit");
      }
    }
    const input = Buffer.concat(packets, bytes);
    const controller = new AbortController();
    this.#active.set(id, controller);
    const ext = process.platform === "win32" ? ".exe" : "";
    const executable = (name: string) => path.join(this.directory, name + ext);
    const options = [
      "-threads",
      "1",
      "-err_detect",
      "explode",
      "-max_pixels",
      String(MAX_PIXELS),
      "-f",
      codec,
    ];
    try {
      const probe = await run(
        executable("ffprobe"),
        [
          "-v",
          "error",
          ...options,
          "-show_frames",
          "-show_entries",
          "frame=pkt_pos,pict_type,width,height,key_frame",
          "-of",
          "json",
          "-i",
          "pipe:0",
        ],
        input,
        1024 * 1024,
        controller.signal,
      );
      if (probe.stderr.trim()) {
        throw new Error("Video probe reported corrupt data");
      }
      const parsed = JSON.parse(probe.stdout.toString("utf8")) as {
        frames?: {
          pkt_pos?: string;
          pict_type?: string;
          width?: number;
          height?: number;
          key_frame?: number;
        }[];
      };
      if (!Array.isArray(parsed.frames) || parsed.frames.length !== packets.length) {
        throw new Error("Video packet/frame count mismatch");
      }
      const indices = parsed.frames.map((frame) => {
        const index = offsets.get(Number(frame.pkt_pos));
        if (
          !/^\d+$/.test(frame.pkt_pos ?? "") ||
          !Number.isSafeInteger(Number(frame.pkt_pos)) ||
          index == undefined ||
          !frame.width ||
          !frame.height ||
          frame.width < 1 ||
          frame.height < 1 ||
          frame.width > 4096 ||
          frame.height > 2304 ||
          !/^[IPB]$/.test(frame.pict_type ?? "")
        ) {
          throw new Error("Cannot identify a decoded video frame");
        }
        return index;
      });
      if (
        new Set(indices).size !== packets.length ||
        indices[0] !== 0 ||
        parsed.frames[0]?.key_frame !== 1
      ) {
        throw new Error("Ambiguous decoded video frame identity");
      }
      const decoded = await run(
        executable("ffmpeg"),
        [
          "-hide_banner",
          "-nostats",
          "-loglevel",
          "info",
          "-xerror",
          ...options,
          "-i",
          "pipe:0",
          "-map",
          "0:v:0",
          "-vf",
          "showinfo=checksum=0",
          "-fps_mode",
          "passthrough",
          "-c:v",
          "mjpeg",
          "-threads",
          "1",
          "-q:v",
          "3",
          "-f",
          "mpjpeg",
          "pipe:1",
        ],
        input,
        MAX_JPEG_OUTPUT_BYTES,
        controller.signal,
      );
      const types = [...decoded.stderr.matchAll(/\btype:([IPB])\s/g)].map((match) => match[1]);
      const images = parseMultipartJpegs(decoded.stdout);
      if (
        images.length !== indices.length ||
        types.length !== indices.length ||
        types.some((type, i) => type !== parsed.frames![i]!.pict_type)
      ) {
        throw new Error("Video probe and JPEG decoder disagree");
      }
      if (controller.signal.aborted) {
        throw new Error("JPEG decoder canceled");
      }
      const result: Uint8Array[] = [];
      indices.forEach((index, i) => {
        result[index] = images[i]!;
      });
      return result;
    } finally {
      this.#active.delete(id);
    }
  }

  public cancel(id: string): void {
    this.#active.get(id)?.abort();
  }

  public close(): void {
    for (const controller of this.#active.values()) {
      controller.abort();
    }
  }
}
