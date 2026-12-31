// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

// This Source Code Form is subject to the terms of the Mozilla Public
// License, v2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at http://mozilla.org/MPL/2.0/

import { update as idbUpdate, get as idbGet, createStore as idbCreateStore } from "idb-keyval";
import * as _ from "lodash-es";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { v4 as uuid } from "uuid";

import Logger from "@lichtblick/log";
import { KEY_WORKSPACE_PREFIX } from "@lichtblick/suite-base/constants/browserStorageKeys";

const log = Logger.getLogger(__filename);

const IDB_KEY = "recents";
const IDB_STORE = idbCreateStore(`${KEY_WORKSPACE_PREFIX}lichtblick-recents`, "recents");

type RecentRecordCommon = {
  // Record id - use IndexedDbRecentsStore.GenerateRecordId() to generate
  id: string;

  // The source id
  sourceId: string;

  // The primary text for the recent record
  title: string;

  // Optional label for the recent record
  label?: string;
};

type RecentConnectionRecord = RecentRecordCommon & {
  type: "connection";
  // Optional arguments stored with the recent entry
  extra?: Record<string, string | undefined>;
};

type RecentFileRecord = RecentRecordCommon & {
  type: "file";
  handles: FileSystemFileHandle[]; // foxglove-depcheck-used: @types/wicg-file-system-access
};

// Make sure users with old recents can still use them
type OldRecentRecord = {
  handle?: FileSystemFileHandle;
};

type UnsavedRecentRecord = Omit<RecentConnectionRecord, "id"> | Omit<RecentFileRecord, "id">;

export type RecentRecord = RecentConnectionRecord | RecentFileRecord;

interface IRecentsStore {
  // Recent records
  recents: RecentRecord[];

  // Add a new recent
  addRecent: (newRecent: UnsavedRecentRecord) => void;

  // Save changes
  save: () => Promise<void>;
}

function normalizeRecents(records: (RecentRecord & OldRecentRecord)[] = []): RecentRecord[] {
  return records.map((record) =>
    record.type === "file" && record.handle ? { ...record, handles: [record.handle] } : record,
  );
}

function mergeRecents(records: RecentRecord[]): RecentRecord[] {
  const result: RecentRecord[] = [];
  for (const record of records) {
    const duplicate = result.some(
      (old) =>
        old.sourceId === record.sourceId &&
        ((old.type === "file" && record.type === "file" && old.title === record.title) ||
          (old.type === "connection" &&
            record.type === "connection" &&
            _.isEqual(old.extra, record.extra))),
    );
    if (!duplicate) {
      result.push(record);
      if (result.length === 5) {
        break;
      }
    }
  }
  return result;
}

function useIndexedDbRecents(): IRecentsStore {
  const [recents, setRecents] = useState<RecentRecord[]>([]);
  const pending = useRef<RecentRecord[]>([]);
  const channelRef = useRef<BroadcastChannel | undefined>();
  const refresh = useCallback(async () => {
    try {
      const records = await idbGet<(RecentRecord & OldRecentRecord)[]>(IDB_KEY, IDB_STORE);
      setRecents(mergeRecents([...pending.current, ...normalizeRecents(records)]));
    } catch (error) {
      log.error(error);
    }
  }, []);

  useEffect(() => {
    const channel =
      typeof BroadcastChannel !== "undefined"
        ? new BroadcastChannel(`${KEY_WORKSPACE_PREFIX}recents`)
        : undefined;
    channelRef.current = channel;
    const onChanged = () => {
      void refresh();
    };
    channel?.addEventListener("message", onChanged);
    window.addEventListener("focus", onChanged);
    void refresh();
    return () => {
      channel?.close();
      channelRef.current = undefined;
      window.removeEventListener("focus", onChanged);
    };
  }, [refresh]);

  const save = useCallback(async () => {
    const additions = pending.current.splice(0);
    if (additions.length === 0) {
      return;
    }
    try {
      // Read and merge inside the same IndexedDB transaction so independent Viewers cannot
      // overwrite each other's newly opened data sources with stale snapshots.
      await idbUpdate<(RecentRecord & OldRecentRecord)[]>(
        IDB_KEY,
        (stored) => mergeRecents([...additions, ...normalizeRecents(stored)]),
        IDB_STORE,
      );
      await refresh();
      channelRef.current?.postMessage("changed");
    } catch (error) {
      pending.current.push(...additions);
      log.error(error);
    }
  }, [refresh]);

  const addRecent = useCallback(
    (record: UnsavedRecentRecord) => {
      pending.current.unshift({ id: uuid(), ...record });
      setRecents((previous) => mergeRecents([...pending.current, ...previous]));
      void save();
    },
    [save],
  );

  return useMemo(() => ({ recents, addRecent, save }), [recents, addRecent, save]);
}

export default useIndexedDbRecents;
