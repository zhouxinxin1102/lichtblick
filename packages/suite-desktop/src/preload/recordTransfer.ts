// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { ipcRenderer } from "electron";

import { readSlot, type RecordSlot } from "../common/recordSlot";

type Packet = { packet: Uint8Array; token?: string };
type Lease = { slot: RecordSlot; size: number; token: string };

// A port is announced without credentials. Only the requesting page knows
// the second nonce. Never expose a filesystem path or mapping name to it.
async function transfer(
  bytes: Uint8Array<ArrayBuffer>,
  channel: string,
  secret: string,
): Promise<boolean> {
  const { port1, port2 } = new MessageChannel();
  try {
    return await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        resolve(false);
      }, 2000);
      port1.onmessage = (event) => {
        if (event.data !== secret) {
          return;
        }
        clearTimeout(timer);
        port1.postMessage(bytes, [bytes.buffer]);
        resolve(bytes.buffer.byteLength === 0);
      };
      window.postMessage({ recordChannel: channel }, "*", [port2]);
    });
  } finally {
    port1.close();
  }
}

export async function requestPacket(
  id: string,
  command: string,
  mode: "range" | "playback",
  channel?: string,
  secret?: string,
): Promise<Packet> {
  const reply: Lease | Packet | Uint8Array = await ipcRenderer.invoke(
    "record:request",
    id,
    command,
    mode,
  );
  if (!("slot" in reply)) {
    return "packet" in reply ? reply : { packet: reply };
  }
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = await readSlot(reply.slot, reply.size);
  } catch {
    const packet: Uint8Array = await ipcRenderer.invoke(
      "record:release",
      id,
      reply.token,
      "fallback",
    );
    return { packet };
  }
  await ipcRenderer.invoke("record:release", id, reply.token, "read");
  if (channel && secret && (await transfer(bytes, channel, secret))) {
    // An empty packet is the transfer acknowledgement, never a valid Record response.
    return { packet: new Uint8Array() };
  }
  return { packet: bytes };
}
