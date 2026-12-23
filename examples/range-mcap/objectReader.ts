// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

// The host displays errors explicitly marked safe. Keep service responses and URLs private.
export class RangeSourceError extends Error {
  public override name = "RecordedSourceError";
}

/** One immutable object snapshot. Implementations must honor cancellation and return exactly length bytes. */
export interface ObjectByteReader {
  readonly size: bigint;
  read(offset: bigint, length: number, signal: AbortSignal): Promise<Uint8Array>;
}

export type OpenObject = (reference: string, signal: AbortSignal) => Promise<ObjectByteReader>;

// Reference implementation for server.cjs only. Replace the factory with one matching the
// production API. Keep credentials in the adapter closure and out of URLs and error messages.
export function mockObjectOpener(endpoint: URL): OpenObject {
  return async (reference, signal) => {
    const url = new URL(endpoint);
    const parts = reference.slice("cos://".length).split("/");
    if (parts.some((part) => part === "." || part === "..")) {
      throw new RangeSourceError("Object reference contains a dot path segment");
    }
    url.pathname = "/api/oss/" + parts.map(encodeURIComponent).join("/");
    const metadata = await fetchRangeService(url, { method: "HEAD" }, signal);
    if (!metadata.ok) {
      throw new RangeSourceError(`Object metadata request failed (HTTP ${metadata.status})`);
    }
    const lengthHeader = metadata.headers.get("Content-Length");
    if (lengthHeader == undefined || !/^\d+$/.test(lengthHeader)) {
      throw new RangeSourceError("Missing or invalid object size");
    }
    const size = BigInt(lengthHeader);
    return {
      size,
      async read(offset, length, readSignal) {
        const last = offset + BigInt(length) - 1n;
        const response = await fetchRangeService(
          url,
          { headers: { Range: `bytes=${offset}-${last}` } },
          readSignal,
        );
        if (
          response.status !== 206 ||
          response.headers.get("Content-Range") !== `bytes ${offset}-${last}/${size}` ||
          !response.body
        ) {
          await response.body?.cancel().catch(() => undefined);
          throw new RangeSourceError(
            `Invalid object range response (HTTP ${response.status}, offset ${offset}, length ${length})`,
          );
        }
        // Never buffer an unchecked response via arrayBuffer(), even if headers look correct.
        const stream = response.body.getReader();
        const bytes = new Uint8Array(length);
        let received = 0;
        try {
          for (let chunk = await stream.read(); !chunk.done; chunk = await stream.read()) {
            if (received + chunk.value.byteLength > length) {
              throw new RangeSourceError(`Oversized object range response at offset ${offset}`);
            }
            bytes.set(chunk.value, received);
            received += chunk.value.byteLength;
          }
          if (received !== length) {
            throw new RangeSourceError(
              `Truncated object range response at offset ${offset}: expected ${length} bytes, got ${received}`,
            );
          }
          return bytes;
        } catch (error) {
          readSignal.throwIfAborted();
          if (error instanceof RangeSourceError) {
            throw error;
          }
          throw new RangeSourceError(
            `Connection lost while reading object range at offset ${offset}`,
            { cause: error },
          );
        } finally {
          await stream.cancel().catch(() => undefined);
          stream.releaseLock();
        }
      },
    };
  };
}

async function fetchRangeService(
  url: URL,
  init: RequestInit,
  signal: AbortSignal,
): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal, redirect: "error" });
  } catch (error) {
    signal.throwIfAborted();
    throw new RangeSourceError("Unable to reach the Range service", { cause: error });
  }
}
