#!/usr/bin/env node
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const STABLE = /^v?(\d+)\.(\d+)\.(\d+)$/;

export function stableParts(version) {
  const match = STABLE.exec(version ?? "");
  return match ? match.slice(1, 4).map(Number) : null;
}

export function compareStable(a, b) {
  const x = stableParts(a);
  const y = stableParts(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

export function previousStable(releases, candidate) {
  if (!stableParts(candidate)) throw new Error(`the candidate ${candidate} isn't a stable version`);
  const below = releases
    .filter((release) => release && !release.draft && !release.prerelease && stableParts(release.tag_name))
    .filter((release) => (release.assets ?? []).some((asset) => asset.name === `Ardia-${release.tag_name.replace(/^v/, "")}.dmg`))
    .map((release) => release.tag_name.replace(/^v/, ""))
    .filter((version) => compareStable(version, candidate) < 0)
    .sort(compareStable);
  return below.at(-1) ?? "";
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const candidate = process.argv[2];
  if (!stableParts(candidate)) {
    console.error("usage: <GitHub releases JSON on stdin> | node stable-gate-previous.mjs <candidate stable version>");
    process.exit(64);
  }
  process.stdout.write(previousStable(JSON.parse(readFileSync(0, "utf8")), candidate));
}
