/** @jest-environment jsdom */
// SPDX-FileCopyrightText: Copyright (C) 2023-2026 Bayerische Motoren Werke Aktiengesellschaft (BMW AG)<lichtblick@bmwgroup.com>
// SPDX-License-Identifier: MPL-2.0

import { renderHook } from "@testing-library/react";
import { enqueueSnackbar } from "notistack";

import {
  IDataSourceFactory,
  usePlayerSelection,
} from "@lichtblick/suite-base/context/PlayerSelectionContext";
import { FILE_ACCEPT_TYPE } from "@lichtblick/suite-base/context/Workspace/constants";
import showOpenFilePicker from "@lichtblick/suite-base/util/showOpenFilePicker";
import { BasicBuilder } from "@lichtblick/test-builders";

import { useOpenFile } from "./useOpenFile";

jest.mock("@lichtblick/suite-base/context/PlayerSelectionContext", () => ({
  usePlayerSelection: jest.fn(),
}));

jest.mock("@lichtblick/suite-base/util/showOpenFilePicker", () => jest.fn());

jest.mock("notistack", () => ({
  enqueueSnackbar: jest.fn(),
}));

const SUPPORTED_FILE_TYPES = [".mcap"];

type Setup = {
  sourcesOverride?: IDataSourceFactory[];
  filesOverride?: File[];
};

describe("useOpenFile", () => {
  let selectSource: jest.Mock;

  beforeEach(() => {
    selectSource = jest.fn();
    (usePlayerSelection as jest.Mock).mockReturnValue({ selectSource });
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  function buildFile(extension: string, type: string): File {
    return new File([BasicBuilder.string()], `${BasicBuilder.string()}.${extension}`, {
      type,
    });
  }

  function setup({ filesOverride, sourcesOverride }: Setup = {}) {
    const sources: IDataSourceFactory[] = sourcesOverride ?? [
      {
        id: BasicBuilder.string(),
        type: "file",
        supportedFileTypes: SUPPORTED_FILE_TYPES,
      } as IDataSourceFactory,
    ];

    const fsHandles: FileSystemFileHandle[] = [];
    const files = filesOverride ?? [buildFile("mcap", FILE_ACCEPT_TYPE)];
    files.forEach((file) => {
      fsHandles.push({
        getFile: jest.fn().mockResolvedValue(file),
      } as unknown as FileSystemFileHandle);
    });

    (showOpenFilePicker as jest.Mock).mockResolvedValue(fsHandles);

    return {
      ...renderHook(() => useOpenFile(sources)),
      sources,
      files,
      fsHandles,
    };
  }

  it("routes numbered Apollo Record segments to the same player", async () => {
    const { result, fsHandles } = setup({
      filesOverride: [
        buildFile("record.00000", FILE_ACCEPT_TYPE),
        buildFile("record.00001", FILE_ACCEPT_TYPE),
      ],
      sourcesOverride: [
        {
          id: "apollo-record",
          type: "file",
          supportedFileTypes: [".record"],
          supportsMultiFile: true,
        } as IDataSourceFactory,
      ],
    });
    await result.current();
    expect(selectSource).toHaveBeenCalledWith("apollo-record", {
      type: "file",
      handles: fsHandles,
    });
  });

  it("allows all file names and selects a content-aware loader for mixed suffixes", async () => {
    const source: IDataSourceFactory = {
      id: "record-content",
      displayName: "Record",
      type: "file",
      supportedFileTypes: [".record"],
      supportsMultiFile: true,
      probeFile: jest.fn().mockResolvedValue(true),
      initialize: jest.fn(),
    };
    const { result, fsHandles } = setup({
      sourcesOverride: [source],
      filesOverride: [buildFile("dat", FILE_ACCEPT_TYPE), buildFile("unknown", FILE_ACCEPT_TYPE)],
    });
    await result.current();
    expect(showOpenFilePicker).toHaveBeenCalledWith({ multiple: true, types: undefined });
    expect(selectSource).toHaveBeenCalledWith(source.id, { type: "file", handles: fsHandles });
  });

  it("should select a valid file source", async () => {
    const { result, sources, fsHandles } = setup();

    await result.current();

    expect(selectSource).toHaveBeenCalledWith(sources[0]?.id, {
      type: "file",
      handles: fsHandles,
    });
  });

  it("passes all handles to a multi-file extension", async () => {
    const { result, fsHandles } = setup({
      sourcesOverride: [
        {
          id: "apollo",
          displayName: "Apollo",
          type: "file",
          supportedFileTypes: [".record"],
          supportsMultiFile: true,
          initialize: jest.fn(),
        },
      ],
      filesOverride: [buildFile("record", FILE_ACCEPT_TYPE), buildFile("record", FILE_ACCEPT_TYPE)],
    });
    await result.current();
    expect(selectSource).toHaveBeenCalledWith("apollo", { type: "file", handles: fsHandles });
  });

  it("should show error if multiple file extensions are selected", async () => {
    const { result } = setup({
      filesOverride: [buildFile("mcap", FILE_ACCEPT_TYPE), buildFile("txt", "text/plain")],
    });

    await expect(result.current()).rejects.toThrow(
      "Multiple file extensions detected: .mcap, .txt. No common data source recognized all selected files.",
    );
    expect(enqueueSnackbar).toHaveBeenCalledWith(
      expect.stringContaining("Multiple file extensions detected"),
      { variant: "error" },
    );
  });

  it("should show error if no matching source is found", async () => {
    const { result } = setup({
      sourcesOverride: [
        {
          id: BasicBuilder.string(),
          type: "file",
          supportedFileTypes: [".json"],
        } as IDataSourceFactory,
      ],
    });

    await expect(result.current()).rejects.toThrow(
      "Cannot find a source to handle files with extension .mcap",
    );
    expect(enqueueSnackbar).toHaveBeenCalledWith(
      expect.stringContaining("Cannot find a source to handle files"),
      { variant: "error" },
    );
  });

  it("should show error if multiple files are selected but not supported", async () => {
    const { result } = setup({
      sourcesOverride: [
        {
          id: BasicBuilder.string(),
          type: "file",
          supportedFileTypes: [".json"],
        } as IDataSourceFactory,
      ],
      filesOverride: [buildFile("json", "application/json"), buildFile("json", "application/json")],
    });

    await expect(result.current()).rejects.toThrow(
      "The selected source does not support multiple files.",
    );
    expect(enqueueSnackbar).toHaveBeenCalledWith(
      expect.stringContaining("The selected source does not support multiple files"),
      { variant: "error" },
    );
  });
});
