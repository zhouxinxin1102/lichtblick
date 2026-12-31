// SPDX-License-Identifier: MPL-2.0
// Ordinary desktop builds only consume pinned binaries. Cargo is opt-in.
const { execFileSync } = require("node:child_process");
const { createHash, randomUUID } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

function digest(file) {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function filesFor(target) {
  const files = ["native/NOTICE", "native/LICENSE"];
  if (target.startsWith("win32-")) {
    files.push("native/lichtblick-record.exe", "native/record_slot.node");
  } else {
    files.push("native/lichtblick-record");
  }
  const ext = target.startsWith("win32-") ? ".exe" : "";
  for (const file of [
    "ffmpeg" + ext,
    "ffprobe" + ext,
    "COPYING.LGPLv2.1",
    "LICENSE.md",
    "config.h",
    "config.mak",
    "ffmpeg-7.1.5.tar.xz",
    "build.sh",
  ]) {
    files.push("jpeg/" + file);
  }
  if (target.startsWith("linux-")) {
    for (const file of [
      "decoder",
      "libavcodec.so.61",
      "libavutil.so.59",
      "libswscale.so.8",
      "COPYING.LGPLv2.1",
      "LICENSE.md",
      "config.h",
      "ffmpeg-7.1.5.tar.xz",
      "build.sh",
      "bundle.sh",
      "decoder.c",
    ]) {
      files.push("hevc/" + file);
    }
  }
  return files;
}

function download(url, file) {
  execFileSync(
    process.platform === "win32" ? "curl.exe" : "curl",
    [
      "--disable",
      "--fail",
      "--location",
      "--proto",
      "=https",
      "--retry",
      "3",
      "--connect-timeout",
      "20",
      "--max-time",
      "300",
      "--output",
      file,
      url,
    ],
    { stdio: "inherit" },
  );
}

function prepare(
  target,
  {
    lock = require("./prebuilt.json"),
    root = path.dirname(__dirname),
    cache = path.join(os.homedir(), ".cache", "lichtblick", "native"),
    offline = process.env.LICHTBLICK_NATIVE_ARCHIVE_DIR,
    source = process.env.LICHTBLICK_NATIVE_SOURCE === "1",
    fetchArchive = download,
  } = {},
) {
  const expected = lock.sha256[target];
  if (
    !/^(win32|darwin|linux)-(arm64|x64)$/.test(target) ||
    !/^[0-9a-f]{64}$/.test(expected ?? "")
  ) {
    throw new Error("No pinned native package for " + target);
  }
  const destination = (name) => {
    const [module, file] = name.split("/");
    return path.join(root, module, "dist", target, file);
  };
  if (source) {
    for (const name of filesFor(target)) {
      if (!fs.existsSync(destination(name))) {
        throw new Error("Missing local native build: " + destination(name));
      }
    }
    return;
  }
  const asset = target + ".tar.gz";
  const dir = path.join(cache, lock.tag, expected);
  fs.mkdirSync(dir, { recursive: true });
  const archive = path.join(dir, asset);
  const temp = fs.mkdtempSync(path.join(dir, "stage-"));
  try {
    if (!fs.existsSync(archive) || digest(archive) !== expected) {
      const incoming = path.join(temp, asset);
      if (offline) {
        fs.copyFileSync(path.resolve(offline, asset), incoming);
      } else {
        const url =
          "https://github.com/zhouxinxin1102/lichtblick/releases/download/" +
          lock.tag +
          "/" +
          asset;
        console.log("Downloading", url);
        fetchArchive(url, incoming);
      }
      if (digest(incoming) !== expected) {
        throw new Error("SHA-256 mismatch: " + asset);
      }
      fs.renameSync(incoming, archive);
    }
    // Only extract verified archives. Never unpack directly over a running player.
    const tar =
      process.platform === "win32"
        ? path.join(process.env.SystemRoot, "System32", "tar.exe")
        : "tar";
    execFileSync(tar, ["-xzf", archive, "-C", temp], { stdio: "inherit" });
    const files = filesFor(target);
    for (const name of files) {
      const stat = fs.lstatSync(path.join(temp, name));
      if (!stat.isFile() || !stat.size) {
        throw new Error("Invalid native file: " + name);
      }
    }
    for (const name of files) {
      const src = path.join(temp, name);
      const dest = destination(name);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      if (!fs.existsSync(dest) || digest(dest) !== digest(src)) {
        // Replace rather than truncate an executable that might be running.
        const next = dest + "." + randomUUID();
        try {
          fs.copyFileSync(src, next);
          fs.renameSync(next, dest);
        } finally {
          fs.rmSync(next, { force: true });
        }
      }
      if (
        process.platform !== "win32" &&
        /\/(lichtblick-record|decoder|ffmpeg|ffprobe|lib.*\.so\..*|.*\.sh)$/.test(name)
      ) {
        fs.chmodSync(dest, 0o755);
      }
    }
    console.log("Native modules ready:", lock.tag, target);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

module.exports = { prepare, filesFor };
if (require.main === module) {
  prepare(process.argv[2] ?? process.platform + "-" + process.arch);
}
