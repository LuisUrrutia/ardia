import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const configMatrix = join(dirname(fileURLToPath(import.meta.url)), "config-matrix");
const scratch = mkdtempSync(join(tmpdir(), "config-matrix-test-"));
test.after(() => rmSync(scratch, { recursive: true, force: true }));

const PART = "tests::config_matrix::the_fast_matrix_matches_its_baseline_for_folds_in_the_sidebar";
const OTHER = "tests::config_matrix::the_fast_matrix_matches_its_baseline_for_keys_in_the_top_strip";

const nocapturePassing = [
  "running 2 tests",
  `test ${PART} ... MATRIX fast Folds sidebar: 18 cases, 2 finding(s)`,
  "MATRIX\tfold outer group, active tab inside\trows rebuilt\tlayout=sidebar sidebar=docked\t40 rows",
  "ok",
  `test ${OTHER} ... MATRIX fast Keys top: 9 cases, 0 finding(s)`,
  "ok",
  "",
  "test result: ok. 2 passed; 0 failed; 0 ignored; 0 measured; 3101 filtered out; finished in 41.20s",
].join("\n");

function fakeCargo(name, output, exitCode) {
  const log = join(scratch, `${name}.out`);
  writeFileSync(log, `${output}\n`);
  const cargo = join(scratch, `${name}-cargo`);
  writeFileSync(cargo, `#!/bin/sh\ncat '${log}'\nexit ${exitCode}\n`);
  chmodSync(cargo, 0o755);
  return cargo;
}

function runFast(name, output, exitCode) {
  return spawnSync(configMatrix, ["--out", join(scratch, name)], {
    encoding: "utf8",
    env: { ...process.env, CARGO: fakeCargo(name, output, exitCode) },
  });
}

test("a passing fast run passes even though --nocapture prints ok on its own line", () => {
  const run = runFast("passing", nocapturePassing, 0);
  assert.equal(run.status, 0, run.stderr);
});

test("a fast run whose cargo test fails fails, even when an earlier part printed ok", () => {
  const failing = [
    "running 2 tests",
    `test ${PART} ... MATRIX fast Folds sidebar: 18 cases, 1 finding(s)`,
    "ok",
    `test ${OTHER} ... MATRIX fast Keys top: 9 cases, 1 finding(s)`,
    "FAILED",
    "",
    "test result: FAILED. 1 passed; 1 failed; 0 ignored; 0 measured; 3101 filtered out; finished in 41.20s",
  ].join("\n");
  const run = runFast("failing", failing, 101);
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /the fast matrix failed with exit 101/);
});

test("a fast run where no fast part ran fails", () => {
  const nothing = [
    "running 1 test",
    "test tests::config_matrix::the_axes_are_the_settings_both_apps_declare ... ok",
    "",
    "test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 3102 filtered out; finished in 0.01s",
  ].join("\n");
  const run = runFast("none", nothing, 0);
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /no fast matrix part ran/);
});

test("an ignored fast part beside a passing helper test fails", () => {
  const ignored = [
    "running 2 tests",
    `test ${PART} ... ignored`,
    "test tests::config_matrix::the_axes_are_the_settings_both_apps_declare ... ok",
    "",
    "test result: ok. 1 passed; 0 failed; 1 ignored; 0 measured; 3101 filtered out; finished in 0.02s",
  ].join("\n");
  const run = runFast("ignored", ignored, 0);
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /no fast matrix part ran/);
});

test("a fast run on a Mac without a Metal compiler builds ardia-ui with runtime_shaders, which is issue 8131", () => {
  const bin = join(scratch, "no-metal-bin");
  mkdirSync(bin, { recursive: true });
  const tool = (name, body) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  const metadata = join(scratch, "metadata.json");
  const dependency = (name) => ({ name, rename: null, kind: null, target: null, optional: false });
  writeFileSync(metadata, JSON.stringify({
    packages: [
      { name: "ardia-ui", features: {}, dependencies: [dependency("gpui"), dependency("gpui_macos"), dependency("gpui_platform")] },
      { name: "gpui", features: { default: [] }, dependencies: [] },
      { name: "gpui_macos", features: { default: [], runtime_shaders: [] }, dependencies: [] },
      { name: "gpui_platform", features: { default: [], runtime_shaders: [] }, dependencies: [] },
    ],
  }));
  const output = join(scratch, "no-metal.out");
  writeFileSync(output, `${nocapturePassing}\n`);
  tool("cargo", [
    'echo "cargo $*" >> "$FAKE_LOG"',
    `if [ "$1" = metadata ]; then cat '${metadata}'; exit 0; fi`,
    'case "$*" in *runtime_shaders*) ;; *) if ! xcrun -sdk macosx metal -c shaders.metal; then echo "error: failed to run custom build command for \\`gpui_apple v0.2.2\\`"; exit 101; fi ;; esac',
    `cat '${output}'`,
  ].join("\n"));
  tool("uname", 'if [ "$1" = -s ]; then echo Darwin; else exec /usr/bin/uname "$@"; fi');
  tool("xcrun", "echo 'xcrun: error: unable to find utility \"metal\", not a developer tool or in PATH' >&2\nexit 72");
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, CARGO: join(bin, "cargo") };
  for (const name of ["CI", "GPUI_CHECKS_RUNTIME_SHADERS", "SDKROOT"]) delete env[name];
  const fast = (name, extra) => {
    const log = join(scratch, `${name}.log`);
    writeFileSync(log, "");
    const run = spawnSync(configMatrix, ["--out", join(scratch, name)], { encoding: "utf8", env: { ...env, FAKE_LOG: log, ...extra } });
    return { ...run, tests: readFileSync(log, "utf8").split("\n").filter((line) => line.startsWith("cargo test")) };
  };
  const without = fast("no-metal-forced-off", { GPUI_CHECKS_RUNTIME_SHADERS: "0" });
  assert.notEqual(without.status, 0);
  assert.deepEqual(without.tests, ["cargo test -p ardia-ui --lib config_matrix -- --test-threads 1 --nocapture"]);
  const run = fast("no-metal", {});
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  assert.deepEqual(run.tests, ["cargo test -p ardia-ui --lib --features gpui_macos/runtime_shaders,gpui_platform/runtime_shaders config_matrix -- --test-threads 1 --nocapture"]);
  assert.match(run.stderr, /no Metal compiler \(xcrun metal fails\)/);
});
