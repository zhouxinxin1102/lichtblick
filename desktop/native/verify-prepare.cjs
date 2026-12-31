// SPDX-License-Identifier: MPL-2.0
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { prepare, filesFor } = require("./prepare.cjs");

function fixture(t, target, exclude) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "native test "));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bundle = path.join(root, "bundle");
  for (const name of filesFor(target)) {
    if (name === exclude) {
      continue;
    }
    const file = path.join(bundle, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, target + name);
  }
  const asset = target + ".tar.gz";
  execFileSync("tar", ["-czf", asset, "-C", "bundle", "."], { cwd: root });
  const archive = path.join(root, asset);
  const hash = createHash("sha256").update(fs.readFileSync(archive)).digest("hex");
  return {
    root,
    cache: path.join(root, "cache"),
    offline: root,
    source: false,
    lock: { tag: "native-v1.0.0", sha256: { [target]: hash } },
  };
}

for (const target of ["win32-x64", "linux-arm64", "darwin-x64"]) {
  test("offline preparation and verified cache repair: " + target, (t) => {
    const opts = fixture(t, target);
    prepare(target, opts);
    const file = path.join(opts.root, "native", "dist", target, "LICENSE");
    fs.writeFileSync(file, "changed");
    fs.unlinkSync(path.join(opts.root, target + ".tar.gz"));
    prepare(target, opts);
    assert.equal(fs.readFileSync(file, "utf8"), target + "native/LICENSE");
    prepare(target, { ...opts, source: true });
  });
}
test("a corrupt download never reaches the install directory", (t) => {
  const opts = fixture(t, "win32-x64");
  opts.offline = "";
  opts.fetchArchive = (_url, file) => fs.writeFileSync(file, "corrupt");
  assert.throws(() => prepare("win32-x64", opts), /SHA-256 mismatch/);
  assert.ok(!fs.existsSync(path.join(opts.root, "native")));
});
test("reject missing Windows mapping reader before replacing files", (t) => {
  const opts = fixture(t, "win32-x64", "native/record_slot.node");
  assert.throws(() => prepare("win32-x64", opts), /record_slot.node/);
  assert.ok(!fs.existsSync(path.join(opts.root, "native")));
});

test("builds download only once and reject an unpinned architecture", (t) => {
  const target = "win32-x64";
  const opts = fixture(t, target);
  opts.offline = "";
  let calls = 0;
  opts.fetchArchive = (url, file) => {
    calls++;
    assert.match(url, /\/native-v1\.0\.0\/win32-x64\.tar\.gz$/);
    fs.copyFileSync(path.join(opts.root, "win32-x64.tar.gz"), file);
  };
  prepare(target, opts);
  prepare(target, opts);
  assert.throws(() => prepare("win32-ia32", opts), /No pinned/);
  assert.equal(calls, 1);
});

test("source mode never downloads binaries or runs a compiler", (t) => {
  const opts = fixture(t, "win32-x64");
  opts.source = true;
  opts.offline = "";
  opts.fetchArchive = () => assert.fail("Unexpected download");
  assert.throws(() => prepare("win32-x64", opts), /Missing local native build/);
});

test("reject a native archive missing the required JPEG executable", (t) => {
  const opts = fixture(t, "win32-x64", "jpeg/ffprobe.exe");
  assert.throws(() => prepare("win32-x64", opts), /jpeg[\\/]ffprobe.exe/);
  assert.ok(!fs.existsSync(path.join(opts.root, "native")));
});

test("install the JPEG binaries for Linux with executable permissions", (t) => {
  const opts = fixture(t, "linux-x64");
  prepare("linux-x64", opts);
  for (const name of ["ffmpeg", "ffprobe"]) {
    const file = path.join(opts.root, "jpeg", "dist", "linux-x64", name);
    assert.equal(fs.readFileSync(file, "utf8"), "linux-x64jpeg/" + name);
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(file).mode & 0o777, 0o755);
    }
  }
});
