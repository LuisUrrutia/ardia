import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const PATCH = "chromium-pip-close-hidden-window.patch";
const CONTROLLER = "content/browser/picture_in_picture/video_picture_in_picture_window_controller_impl.cc";
const UNITTEST = "content/browser/picture_in_picture/picture_in_picture_service_impl_unittest.cc";

const repoPath = (rel) => fileURLToPath(new URL(`../../${rel}`, import.meta.url));
const repoFile = (rel) => readFileSync(repoPath(rel), "utf8");
const patchFiles = () => {
  assert.ok(existsSync(repoPath(`engine/patches/${PATCH}`)), `engine/patches/${PATCH} exists`);
  const files = new Map();
  for (const part of repoFile(`engine/patches/${PATCH}`).split(/^diff --git /m).slice(1)) {
    const name = part.match(/^a\/(\S+) b\//)?.[1];
    assert.ok(name, "each diff names its file");
    const hunks = part
      .split(/^(?=@@ )/m)
      .filter((chunk) => chunk.startsWith("@@ "))
      .map((chunk) => {
        const [header, ...rest] = chunk.replace(/\n$/, "").split("\n");
        const m = header.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
        assert.ok(m, `bad hunk header ${header}`);
        return {
          header,
          oldStart: Number(m[1]),
          oldCount: Number(m[2] ?? 1),
          newStart: Number(m[3]),
          newCount: Number(m[4] ?? 1),
          lines: rest,
        };
      });
    files.set(name, hunks);
  }
  return files;
};

const hunkWith = (hunks, pattern) => {
  const hunk = hunks.find((h) => h.lines.some((l) => pattern.test(l)));
  assert.ok(hunk, `a hunk matches ${pattern}`);
  return hunk;
};
const added = (hunk) => hunk.lines.filter((l) => l.startsWith("+")).map((l) => l.slice(1));
const removed = (hunk) => hunk.lines.filter((l) => l.startsWith("-")).map((l) => l.slice(1));
const body = (hunk) => hunk.lines.map((l) => l.slice(1)).join("\n");

test("every platform's series applies the patch, and Windows accepts it", () => {
  const series = repoFile("engine/patches/series")
    .split("\n")
    .map((l) => l.trim().split(/\s+/));
  const line = series.find((f) => f[0] === "chromium" && f[1] === PATCH);
  assert.ok(line, `engine/patches/series lists ${PATCH}`);
  assert.equal(line.length, 2, "no platform filter: Close() is shared content code");
  assert.ok(
    repoFile("scripts/windows/engine/accepted-patches.txt").split("\n").includes(PATCH),
    "Windows accepts the shared patch",
  );
});

test("the patch changes the controller and its unit test, nothing else", () => {
  assert.deepEqual([...patchFiles().keys()].sort(), [CONTROLLER, UNITTEST].sort());
});

test("Close() acts on a window that believes it is hidden while the tab is still in PiP", () => {
  const hunk = hunkWith(patchFiles().get(CONTROLLER), /VideoPictureInPictureWindowControllerImpl::Close\(/);
  assert.ok(
    removed(hunk).some((l) => /if \(!window_ \|\| !window_->IsVisible\(\)\)/.test(l)),
    "the guard that returned for every hidden window is replaced",
  );
  const text = body(hunk);
  assert.match(text, /if \(!window_\) \{\n\s+return;\n\s+\}/);
  assert.match(text, /if \(!web_contents\(\) \|\| web_contents\(\)->IsBeingDestroyed\(\)\) \{\n\s+return;\n\s+\}/);
  assert.match(
    text,
    /if \(!window_->IsVisible\(\) &&\n\s+!GetWebContentsImpl\(\)->HasPictureInPictureVideo\(\)\) \{\n\s+return;\n\s+\}/,
  );
  assert.match(text, /\n\s+window_->Hide\(\);/, "the window is still hidden and the session ended after the guards");
  assert.doesNotMatch(
    added(hunk).join("\n"),
    /if \(!window_ \|\| !window_->IsVisible\(\)\)/,
    "no guard returns on visibility alone",
  );
});

test("a deleted service leaves no stale HasPictureInPictureVideo on a live WebContents", () => {
  const hunk = hunkWith(patchFiles().get(CONTROLLER), /SetHasPictureInPictureVideo\(false\)/);
  assert.match(hunk.header, /OnServiceDeleted\(/);
  assert.match(
    body(hunk),
    /if \(web_contents\(\) && !web_contents\(\)->IsBeingDestroyed\(\)\) \{\n\s+GetWebContentsImpl\(\)->SetHasPictureInPictureVideo\(false\);\n\s+\}/,
  );
});

test("the content unit tests of the upstream commit ride along", () => {
  const text = added(
    hunkWith(patchFiles().get(UNITTEST), /CloseWhenWindowHiddenClearsPictureInPictureState/),
  ).join("\n");
  for (const name of [
    "CloseWhenWindowHiddenClearsPictureInPictureState",
    "ServiceDeletedClearsPictureInPictureState",
    "CloseDuringWebContentsDestructionDoesNotCrash",
  ]) {
    assert.match(text, new RegExp(`TEST_F\\(PictureInPictureServiceImplTest,\\n\\s+${name}\\)`));
  }
  assert.match(text, /ASSERT_FALSE\(controller->GetWindowForTesting\(\)->IsVisible\(\)\);/);
  assert.match(text, /EXPECT_FALSE\(contents\(\)->HasPictureInPictureVideo\(\)\);/);
});

test("hunk headers match their bodies and account for earlier additions", () => {
  for (const [file, hunks] of patchFiles()) {
    let shift = 0;
    for (const h of hunks) {
      const oldCount = h.lines.filter((l) => !l.startsWith("+")).length;
      const newCount = h.lines.filter((l) => !l.startsWith("-")).length;
      assert.equal(h.oldCount, oldCount, `${file} ${h.header}: old line count`);
      assert.equal(h.newCount, newCount, `${file} ${h.header}: new line count`);
      assert.equal(h.newStart, h.oldStart + shift, `${file} ${h.header}: new start follows the earlier hunks`);
      shift += newCount - oldCount;
    }
    const starts = hunks.map((h) => h.oldStart);
    assert.deepEqual(starts, [...starts].sort((a, b) => a - b), `${file}: hunks are in file order`);
  }
});

test("the engine docs describe the patch", () => {
  assert.match(repoFile("spec/engine/build.md"), /\| `chromium-pip-close-hidden-window\.patch` \|[^\n]*#7764/);
  assert.match(repoFile("spec/engine/build-windows.md"), /\| `chromium-pip-close-hidden-window\.patch` \| applies \|/);
});
