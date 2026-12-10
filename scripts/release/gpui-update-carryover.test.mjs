import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const scripts = join(root, ".agents/skills/release/scripts");
const { PHASES, SEED_PAGES, MARKS, carried, cookieWrite, seedSession, sessionMissing } = await import(join(scripts, "gpui-update-carryover.mjs"));

test("the previous build starts on a session of two tabs, each build but the last adds its own mark, and the last only reads them back", () => {
  assert.deepEqual(PHASES, ["create", "read", "back"]);
  assert.deepEqual(SEED_PAGES, ["page1", "page2"]);
  assert.deepEqual(MARKS, { create: "c", read: "n" });
  const seeded = seedSession("http://127.0.0.1:9");
  assert.deepEqual(seeded.tabs.map((tab) => tab.url), ["http://127.0.0.1:9/page1.html", "http://127.0.0.1:9/page2.html"]);
  assert.deepEqual(seeded.windows[0].tabIds, ["carry-1", "carry-2"]);
  assert.equal(seeded.windows[0].activeTabIds.default, "carry-1");
  assert.match(cookieWrite("n"), /document\.cookie = "n_persist=yes; max-age=31536000; path=\/"; document\.cookie = "n_session=yes; path=\/"; localStorage\.setItem\("n_ls", "yes"\)/);
});

test("carried names every mark whose persistent cookie or localStorage item is gone", () => {
  const both = `c_persist=yes; c_session=yes; n_persist=yes; localStorage {"c":"yes","n":"yes"}`;
  assert.deepEqual(carried(both, ["c", "n"]), []);
  assert.deepEqual(carried(`c_persist=yes; localStorage {"c":"yes","n":null}`, ["c", "n"]), ["n"]);
  assert.deepEqual(carried(`n_persist=yes; localStorage {"c":"yes","n":"yes"}`, ["c", "n"]), ["c"]);
  assert.deepEqual(carried(`xc_persist=yes; localStorage {"c":"yes"}`, ["c"]), ["c"]);
  assert.deepEqual(carried(null, ["c"]), ["c"]);
  assert.deepEqual(carried("c_persist=yes; localStorage not json", ["c"]), ["c"]);
});

test("sessionMissing lists the tabs a session.json doesn't hold", () => {
  const session = JSON.stringify({ tabs: { a: { url: "http://127.0.0.1:1/page1.html" }, b: { url: "http://127.0.0.1:1/page3.html" } } });
  assert.deepEqual(sessionMissing(session, ["http://127.0.0.1:1/page1.html", "http://127.0.0.1:1/page2.html", "http://127.0.0.1:1/page3.html"]), ["http://127.0.0.1:1/page2.html"]);
  assert.deepEqual(sessionMissing("", ["x"]), ["x"]);
});

test("the driver refuses an unknown phase before it starts anything", () => {
  const run = spawnSync(process.execPath, [join(scripts, "gpui-update-carryover.mjs"), "rollback", "/nonexistent.app", "/tmp", "1", "http://127.0.0.1:1", "-", "/tmp/out.json"], { encoding: "utf8", timeout: 30_000 });
  assert.equal(run.status, 64, run.stderr);
  assert.match(run.stderr, /usage: node gpui-update-carryover\.mjs <create\|read\|back>/);
});

test("carryover.sh --gpui-update runs create on the previous build, read on the new one, back on the previous one", () => {
  const text = readFileSync(join(scripts, "carryover.sh"), "utf8");
  assert.match(text, /--gpui-update\) back=1 gpui_update=1 ;;/);
  assert.match(text, /gpui_step create old - "\$work\/created\.json"/);
  assert.match(text, /gpui_step read new "\$work\/created\.json" "\$work\/used\.json"/);
  assert.match(text, /gpui_step back old "\$work\/used\.json" "\$work\/back\.json"/);
  const usage = spawnSync("bash", [join(scripts, "carryover.sh"), "/a.app", "/b.app", "--sideways"], { encoding: "utf8" });
  assert.equal(usage.status, 64);
  assert.match(usage.stderr, /--back \| --gpui \| --gpui-update/);
});
