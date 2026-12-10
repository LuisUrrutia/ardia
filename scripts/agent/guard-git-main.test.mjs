import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";
import { shared, guardOf, quietEnv, rustGit, gitResult, rustFixture, launch, guardsOff } from "./guard-git-fixtures.mjs";
const zeroSha = "0".repeat(40);
const mainHint = /git branch --unset-upstream && git push -u origin HEAD:feat\/test/;

function trackingMainFixture() {
  const fixture = rustFixture();
  const side = join(fixture.base, "side");
  rustGit(fixture.tree, "config", "push.default", "upstream");
  rustGit(fixture.tree, "worktree", "add", "-q", "-b", "feat/test", side, "origin/main");
  rustGit(side, "commit", "-q", "--allow-empty", "-m", "agent work");
  return { ...fixture, side };
}

function mainCommandRun(directory, command, extra = {}) {
  const result = spawnSync("python3", [guardOf(shared)], { input: JSON.stringify({ tool_input: { command }, cwd: directory }), encoding: "utf8", env: quietEnv(extra) });
  return { verdict: result.status === 2 ? "blocked" : result.status === 0 ? "allowed" : `status ${result.status}: ${result.stderr}`, message: result.stderr };
}

function mainPrePush(directory, lines, extra = {}) {
  return spawnSync("python3", [guardOf(shared), "--pre-push", "origin", "../origin.git"], { cwd: directory, input: `${lines.join("\n")}\n`, encoding: "utf8", env: quietEnv(extra) });
}

test("a branch made from origin/main tracks it, so a bare push would update main", () => {
  const { side } = trackingMainFixture();
  assert.equal(rustGit(side, "config", "--get", "branch.feat/test.merge"), "refs/heads/main");
  assert.equal(rustGit(side, "rev-parse", "--symbolic-full-name", "@{push}"), "refs/remotes/origin/main");
});

test("a push that would land another branch on main is refused with how to push it under its own name", () => {
  const { side } = trackingMainFixture();
  for (const command of [
    "git push",
    "git push origin",
    "git push origin feat/test",
    "git push origin HEAD:main",
    "git push origin HEAD:refs/heads/main",
    "git push origin +HEAD:main",
    "git push --force-with-lease origin HEAD:main",
    `git -C ${side} push`,
    "git push origin feat/test:main",
  ]) {
    const { verdict, message } = mainCommandRun(side, command);
    assert.equal(verdict, "blocked", command);
    assert.match(message, /Blocked: this push would update (origin|the remote)'s main from branch feat\/test, not from a local main branch/, command);
    assert.match(message, mainHint, command);
    assert.match(message, /ARDIA_ALLOW_PUSH_TO_MAIN=1/, command);
  }
  const detached = mainCommandRun(side, `git push origin ${rustGit(side, "rev-parse", "HEAD")}:main`);
  assert.equal(detached.verdict, "blocked");
  assert.match(detached.message, /not a branch/);
  for (const command of ["git push origin :main", "git push origin --delete main", "git push -d origin refs/heads/main", "git push --delete origin feat/x main"]) {
    const { verdict, message } = mainCommandRun(side, command);
    assert.equal(verdict, "blocked", command);
    assert.match(message, /main from a delete/, command);
  }
  rustGit(side, "branch", "feat/other");
  const other = mainCommandRun(side, "git push origin feat/other:main");
  assert.equal(other.verdict, "blocked");
  assert.match(other.message, /from branch feat\/other/);
  assert.match(other.message, /git branch --unset-upstream && git push -u origin feat\/other:feat\/other/);
  for (const command of ["git push origin --delete feat/test", "git push --dry-run origin --delete main"]) {
    assert.equal(mainCommandRun(side, command).verdict, "allowed", command);
  }
  assert.equal(mainCommandRun(side, "git push origin --delete main", { ARDIA_ALLOW_PUSH_TO_MAIN: "1" }).verdict, "allowed");
});

test("a push under the branch's own name, or from main, is not held by the main rule", () => {
  const { tree, side } = trackingMainFixture();
  for (const command of ["git push -u origin HEAD:feat/test", "git push origin HEAD", "git push origin HEAD:refs/heads/feat/test", "git push origin main", "git push --all origin", "git push origin --branches", "git push --mirror origin"]) {
    assert.equal(mainCommandRun(side, command).verdict, "allowed", command);
  }
  rustGit(tree, "switch", "-q", "main");
  rustGit(tree, "commit", "-q", "--allow-empty", "-m", "owner work");
  for (const command of ["git push", "git push origin HEAD:main", "git push origin main"]) {
    assert.equal(mainCommandRun(tree, command).verdict, "allowed", command);
  }
  rustGit(side, "branch", "--unset-upstream");
  assert.equal(mainCommandRun(side, "git push").verdict, "allowed");
});

test("the pre-push hook refuses any local ref but main going to main", () => {
  const { tree, side } = trackingMainFixture();
  const head = rustGit(side, "rev-parse", "HEAD");
  const remoteMain = rustGit(side, "rev-parse", "origin/main");
  for (const line of [`refs/heads/feat/test ${head} refs/heads/main ${remoteMain}`, `HEAD ${head} refs/heads/main ${remoteMain}`]) {
    const result = mainPrePush(side, [line]);
    assert.equal(result.status, 1, line);
    assert.match(result.stderr, /Blocked: this push would update origin's main from branch feat\/test/, line);
    assert.match(result.stderr, mainHint, line);
  }
  rustGit(side, "branch", "feat/other");
  const other = mainPrePush(side, [`refs/heads/feat/other ${head} refs/heads/main ${remoteMain}`]);
  assert.equal(other.status, 1);
  assert.match(other.stderr, /git push -u origin feat\/other:feat\/other/);
  const bySha = mainPrePush(side, [`${head} ${head} refs/heads/main ${remoteMain}`]);
  assert.equal(bySha.status, 1);
  assert.match(bySha.stderr, new RegExp(`from commit ${head.slice(0, 10)}`));
  const deleted = mainPrePush(side, [`(delete) ${zeroSha} refs/heads/main ${remoteMain}`]);
  assert.equal(deleted.status, 1);
  assert.match(deleted.stderr, /from a delete/);
  rustGit(side, "checkout", "-q", "--detach");
  const detached = mainPrePush(side, [`HEAD ${head} refs/heads/main ${remoteMain}`]);
  assert.equal(detached.status, 1);
  assert.match(detached.stderr, /from a detached HEAD/);

  assert.equal(mainPrePush(side, [`refs/heads/feat/test ${head} refs/heads/feat/test ${zeroSha}`]).status, 0);
  rustGit(tree, "switch", "-q", "main");
  rustGit(tree, "commit", "-q", "--allow-empty", "-m", "owner work");
  const mainHead = rustGit(tree, "rev-parse", "HEAD");
  assert.equal(mainPrePush(tree, [`refs/heads/main ${mainHead} refs/heads/main ${remoteMain}`]).status, 0);
  assert.equal(mainPrePush(tree, [`HEAD ${mainHead} refs/heads/main ${remoteMain}`]).status, 0);
});

test("only the owner's ARDIA_ALLOW_PUSH_TO_MAIN=1 lets another branch push to main", () => {
  const { side } = trackingMainFixture();
  const head = rustGit(side, "rev-parse", "HEAD");
  const remoteMain = rustGit(side, "rev-parse", "origin/main");
  const owner = { ARDIA_ALLOW_PUSH_TO_MAIN: "1" };
  assert.equal(mainCommandRun(side, "git push", owner).verdict, "allowed");
  assert.equal(mainCommandRun(side, "git push origin HEAD:main", owner).verdict, "allowed");
  assert.equal(mainPrePush(side, [`refs/heads/feat/test ${head} refs/heads/main ${remoteMain}`], owner).status, 0);
  assert.equal(mainCommandRun(side, "git push", { ARDIA_ALLOW_PUSH_TO_MAIN: "yes" }).verdict, "blocked");
});

test("with the hook installed, a real bare git push from a branch tracking main leaves origin's main alone", () => {
  const { tree, side, origin } = trackingMainFixture();
  const enabled = launch(tree, ["--enable"], { extra: guardsOff });
  assert.equal(enabled.status, 0, enabled.stderr);
  const before = execFileSync("git", ["--git-dir", origin, "rev-parse", "main"], { encoding: "utf8", env: quietEnv() }).trim();
  const pushed = gitResult(side, ["push"], guardsOff);
  assert.notEqual(pushed.status, 0);
  assert.match(pushed.stderr, /Blocked: this push would update origin's main from branch feat\/test/);
  assert.match(pushed.stderr, mainHint);
  assert.equal(execFileSync("git", ["--git-dir", origin, "rev-parse", "main"], { encoding: "utf8", env: quietEnv() }).trim(), before);
  rustGit(side, "branch", "--unset-upstream");
  const own = gitResult(side, ["push", "-q", "-u", "origin", "HEAD:feat/test"], guardsOff);
  assert.equal(own.status, 0, own.stderr);
  assert.equal(execFileSync("git", ["--git-dir", origin, "rev-parse", "main"], { encoding: "utf8", env: quietEnv() }).trim(), before);
});
