import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const framework = "Chromium Framework.framework";
const requested = "abcdef0123456789abcdef0123456789abcdef01";
const realUname = spawnSync("bash", ["-c", "command -v uname"], { encoding: "utf8" }).stdout.trim();

function writeTool(file, body) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(file, 0o755);
}

function cacheEngine(cache, name, { key = name.slice(0, 12).padEnd(40, "0"), binary = true, age = 0 } = {}) {
  const dir = join(cache, name);
  mkdirSync(join(dir, framework), { recursive: true });
  if (binary) writeTool(join(dir, framework, "Chromium Framework"), "exit 0");
  writeFileSync(join(dir, ".complete"), `${key} engine-${key.slice(0, 12)}\n`);
  const when = new Date(Date.UTC(2026, 11, 1) + age * 60_000);
  utimesSync(join(dir, ".complete"), when, when);
  return join(dir, framework);
}

function fakeTree(t, { published = false } = {}) {
  const work = mkdtempSync(join(tmpdir(), "gpui-engine-fallback-"));
  t.after(() => rmSync(work, { recursive: true, force: true }));
  const repo = join(work, "repo");
  const bin = join(work, "bin");
  const calls = join(work, "calls");
  mkdirSync(join(repo, "scripts/lib"), { recursive: true });
  mkdirSync(join(repo, "packages/ardiacore"), { recursive: true });
  copyFileSync(join(root, "scripts/build-gpui-macos.sh"), join(repo, "scripts/build-gpui-macos.sh"));
  copyFileSync(join(root, "scripts/lib/releases.sh"), join(repo, "scripts/lib/releases.sh"));
  writeFileSync(join(repo, "packages/ardiacore/prebuilt-engines.tsv"), published ? `${requested}\tengine-${requested.slice(0, 12)}\t${"0".repeat(64)}\n` : "");
  assert.equal(spawnSync("git", ["init", "-q", repo]).status, 0);
  writeTool(join(repo, "engine/engine-key.sh"), `[[ " $* " == *" --paths "* ]] && { echo engine; exit 0; }\necho ${requested}`);
  writeTool(join(bin, "curl"), `printf '%s\\n' "$*" >> ${JSON.stringify(calls)}\nexit 22`);
  writeTool(join(bin, "gh"), "exit 1");
  writeTool(join(bin, "uname"), `[[ "\${1:-}" == -s ]] && { echo Darwin; exit 0; }\nexec ${JSON.stringify(realUname)} "$@"`);
  const cache = join(work, "cache");
  mkdirSync(cache, { recursive: true });
  const run = (args = ["--print-framework"], env = {}) => {
    const clean = Object.fromEntries(
      Object.entries(process.env).filter(([name]) => !/^(CI|GITHUB_ACTIONS|ARDIA_|ARDIACORE_)/.test(name)),
    );
    return spawnSync("bash", [join(repo, "scripts/build-gpui-macos.sh"), ...args], {
      cwd: work,
      encoding: "utf8",
      env: { ...clean, PATH: `${bin}:${process.env.PATH}`, ARDIA_ENGINE_CACHE: cache, ...env },
    });
  };
  const curlCalls = () => {
    try {
      return readFileSync(calls, "utf8");
    } catch {
      return "";
    }
  };
  return { work, repo, bin, cache, run, curlCalls };
}

function seedCache(cache) {
  cacheEngine(cache, "111111111111", { age: 1 });
  const newest = cacheEngine(cache, "222222222222", { age: 2 });
  cacheEngine(cache, "333333333333", { age: 3, binary: false });
  cacheEngine(cache, "444444444444-mac-x64", { age: 4 });
  cacheEngine(cache, "555555555555", { age: 5, key: "9".repeat(40) });
  cacheEngine(cache, ".partial-666666666666.abcdef", { age: 6 });
  cacheEngine(cache, "not-an-engine", { age: 7 });
  return newest;
}

const strictModes = [
  ["--release", ["--release"], {}],
  ["--strict-engine", ["--strict-engine"], {}],
  ["--brand release", ["--brand", "release"], {}],
  ["CI", [], { CI: "true" }],
  ["ARDIA_STRICT_ENGINE", [], { ARDIA_STRICT_ENGINE: "1" }],
  ["ARDIA_RELEASE", [], { ARDIA_RELEASE: "1" }],
  ["ARDIA_RELEASE_VERSION", [], { ARDIA_RELEASE_VERSION: "1.2.3" }],
];

test("a dev build whose engine key has no published engine bundles the newest complete cached engine for its CPU and says so", (t) => {
  const { cache, run } = fakeTree(t);
  const newest = seedCache(cache);
  for (const env of [{}, { CI: "false" }, { CI: "0" }]) {
    const result = run(["--print-framework"], env);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), newest);
    assert.match(result.stderr, /no prebuilt engine is published for HEAD's engine key abcdef012345/);
    assert.match(result.stderr, /WARNING: bundling the cached engine 222222222222 \(engine-222222222222\) instead of abcdef012345, the engine key of HEAD/);
    assert.match(result.stderr, /never ship it/);
  }
});

test("a dev build whose published engine can't be downloaded falls back to the cached engine", (t) => {
  const { cache, run } = fakeTree(t, { published: true });
  const newest = seedCache(cache);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), newest);
  assert.match(result.stderr, /couldn't download ArdiaCore-abcdef012345\.tar\.xz/);
  assert.match(result.stderr, /WARNING: bundling the cached engine 222222222222/);
});

test("an Intel dev build falls back only to a cached Intel engine", (t) => {
  const { cache, run } = fakeTree(t);
  seedCache(cache);
  const result = run(["--print-framework", "--arch", "x86_64"]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), join(cache, "444444444444-mac-x64", framework));
});

for (const [mode, args, env] of strictModes) {
  test(`a build in strict mode (${mode}) fails rather than bundle a cached engine of another key`, (t) => {
    const { cache, run } = fakeTree(t);
    seedCache(cache);
    const result = run(["--print-framework", ...args], env);
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /no prebuilt engine is published for HEAD's engine key abcdef012345/);
    assert.match(result.stderr, /bundles only the engine for its own key abcdef012345, never a cached one/);
    assert.doesNotMatch(result.stderr, /WARNING/);
  });
}

test("a strict build whose published engine can't be downloaded fails too", (t) => {
  const { cache, run } = fakeTree(t, { published: true });
  seedCache(cache);
  const result = run(["--print-framework", "--release"]);
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /couldn't download ArdiaCore-abcdef012345\.tar\.xz/);
  assert.doesNotMatch(result.stderr, /WARNING/);
});

test("the engine cached under the exact key is used by every build, strict or not, without a warning", (t) => {
  const { cache, run, curlCalls } = fakeTree(t);
  seedCache(cache);
  const exact = cacheEngine(cache, requested.slice(0, 12), { key: requested, age: 0 });
  for (const args of [[], ["--release"], ["--strict-engine"]]) {
    const result = run(["--print-framework", ...args]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), exact);
    assert.doesNotMatch(result.stderr, /WARNING/);
  }
  assert.equal(curlCalls(), "");
});

test("a packaged dev build on the fallback engine bundles it and records ArdiaEngineMatch nearest", { skip: process.platform !== "darwin" && "packaging needs plutil and PlistBuddy" }, (t) => {
  const { work, repo, bin, cache, run } = fakeTree(t);
  const newest = seedCache(cache);
  writeFileSync(join(repo, "Cargo.toml"), '[workspace.package]\nversion = "9.9.9"\n');
  mkdirSync(join(repo, "crates/ardia-app/resources"), { recursive: true });
  for (const name of ["Info.plist", "Ardia.sdef", "Ardia.entitlements"]) {
    copyFileSync(join(root, "crates/ardia-app/resources", name), join(repo, "crates/ardia-app/resources", name));
  }
  writeTool(join(work, "target/debug/ardia"), "exit 0");
  for (const tool of ["codesign", "install_name_tool", "xcrun"]) writeTool(join(bin, tool), tool === "xcrun" ? "exit 1" : "exit 0");
  writeTool(join(bin, "otool"), 'echo "@executable_path/../Frameworks"');
  const out = join(work, "out");
  const result = run(["--skip-build", "--out", out], { CARGO_TARGET_DIR: join(work, "target") });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /WARNING: bundling the cached engine 222222222222/);
  const app = join(out, "Ardia.app/Contents");
  const plist = spawnSync("/usr/libexec/PlistBuddy", ["-c", "Print :ArdiaEngineMatch", join(app, "Info.plist")], { encoding: "utf8" });
  assert.equal(plist.stdout.trim(), "nearest");
  assert.equal(readFileSync(join(app, "Frameworks", framework, "Chromium Framework"), "utf8"), readFileSync(join(newest, "Chromium Framework"), "utf8"));
});

test("a dev build with nothing cached still fails and says how to proceed", (t) => {
  const { run } = fakeTree(t);
  const result = run();
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /no engine is cached in \S+ to fall back to; pass --framework <path> or --local-engine/);
});

test("the engine download gives up on a stalled connection instead of hanging", (t) => {
  const { run, curlCalls } = fakeTree(t, { published: true });
  run();
  const download = curlCalls().split("\n").find((line) => line.includes("releases/download/"));
  assert.ok(download, curlCalls());
  assert.match(download, /--connect-timeout \d+/);
  assert.match(download, /--speed-limit \d+ --speed-time \d+/);
});

for (const [script, vendorVar, lockVar] of [
  ["ubol-webkit.sh", "UBOL_VENDOR_DIR", "UBOL_LOCKED"],
  ["ubo.sh", "UBO_VENDOR_DIR", "UBO_LOCKED"],
  ["hsts-preload.sh", "HSTS_VENDOR_DIR", "HSTS_LOCKED"],
]) {
  test(`${script} downloads with a connect timeout, a total time cap and stall detection, so a dead network fails the step`, (t) => {
    const work = mkdtempSync(join(tmpdir(), "resource-curl-"));
    t.after(() => rmSync(work, { recursive: true, force: true }));
    const calls = join(work, "calls");
    writeTool(join(work, "bin/curl"), `printf '%s\\n' "$*" >> ${JSON.stringify(calls)}\nexit 28`);
    const result = spawnSync("bash", [join(root, "crates/ardia-app/resources", script)], {
      cwd: work,
      encoding: "utf8",
      env: { ...process.env, PATH: `${join(work, "bin")}:${process.env.PATH}`, [vendorVar]: join(work, "vendor"), [lockVar]: "1" },
    });
    assert.notEqual(result.status, 0, result.stdout);
    const recorded = readFileSync(calls, "utf8").trim().split("\n");
    assert.ok(recorded.length > 0);
    for (const line of recorded) {
      assert.match(line, /--connect-timeout \d+/);
      assert.match(line, /--max-time \d+/);
      assert.match(line, /--speed-limit \d+ --speed-time \d+/);
      assert.match(line, /--retry \d+/);
    }
  });
}

test("every release path that lets the bundler pick the engine runs it strict, so a release never bundles a cached engine", () => {
  const callers = [
    ["scripts/release.sh", /ARDIA_STRICT_ENGINE=1 "\$gpui_tree\/scripts\/build-gpui-macos\.sh" --release --print-framework/],
    [".github/workflows/release.yml", /build-gpui-macos\.sh" --release (?:--arch x86_64 --engine-commit "\$PORT_SHA" )?--print-framework/],
    ["scripts/release/gpui-archive.sh", /build_args=\(--release --brand release --framework "\$framework"/],
  ];
  for (const [file, strict] of callers) {
    const source = readFileSync(join(root, file), "utf8");
    const calls = source.split("\n").filter((line) => /build-gpui-macos\.sh"? .*--print-framework|build_args=\(/.test(line));
    assert.ok(calls.length > 0, `${file} no longer calls the bundler where this test looks`);
    for (const line of calls) assert.match(line, strict, `${file}: ${line.trim()}`);
  }
});
