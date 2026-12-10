#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const USAGE = `usage: scripts/release/gpui-premain-dylibs.mjs <Ardia.app | Mach-O executable>

Fails when the app's executable makes dyld load a library from outside the OS before main(): every
LC_LOAD_DYLIB, LC_LOAD_WEAK_DYLIB, LC_REEXPORT_DYLIB, LC_LOAD_UPWARD_DYLIB and LC_LAZY_LOAD_DYLIB of every
architecture (otool -l) must name /usr/lib/ or /System/Library/, or match PREMAIN_ALLOWED. A large framework
loaded there is mapped and signature-checked before Ardia's first line runs: 1.9 to 3.1 s on a cold launch
for the 248 MB Chromium Framework (#8222). An allowed entry the executable no longer loads is printed as a
note, never a failure, so dropping one passes and its entry can go in the same or a later change.
Exit: 0 pass, 1 a library outside the OS loads before main(), 2 otool couldn't read it, 64 usage.`;

const LOAD_COMMANDS = new Set(["LC_LOAD_DYLIB", "LC_LOAD_WEAK_DYLIB", "LC_REEXPORT_DYLIB", "LC_LOAD_UPWARD_DYLIB", "LC_LAZY_LOAD_DYLIB"]);
const SYSTEM_PREFIXES = ["/usr/lib/", "/System/Library/"];

export const PREMAIN_ALLOWED = [
  {
    id: "swift-runtime",
    name: /^@rpath\/libswift_[A-Za-z]+\.dylib$/,
    systemRpathOnly: true,
    why: "the Swift runtime of the translation shim, found through LC_RPATH /usr/lib/swift, which is in the OS",
  },
  {
    id: "chromium-framework-weak",
    name: /^@executable_path\/\.\.\/Frameworks\/Chromium Framework\.framework\/Versions\/[^/]+\/Chromium Framework$/,
    commands: ["LC_LOAD_WEAK_DYLIB"],
    why: "#6517's -weak_library; #8221 drops it and this entry goes with it",
  },
];

export function parseLoadCommands(otool) {
  const loads = [];
  const rpaths = [];
  let command = null;
  for (const line of otool.split("\n")) {
    const cmd = line.match(/^\s*cmd (LC_\w+)\s*$/);
    if (cmd) {
      command = cmd[1];
      continue;
    }
    const name = line.match(/^\s*name (.+?) \(offset \d+\)\s*$/);
    if (name && LOAD_COMMANDS.has(command)) loads.push({ command, name: name[1] });
    const path = line.match(/^\s*path (.+?) \(offset \d+\)\s*$/);
    if (path && command === "LC_RPATH") rpaths.push(path[1]);
  }
  return { loads, rpaths };
}

const isSystem = (path) => SYSTEM_PREFIXES.some((prefix) => path.startsWith(prefix));

export function premainVerdict({ loads, rpaths }, allowed = PREMAIN_ALLOWED) {
  const systemRpaths = rpaths.length > 0 && rpaths.every(isSystem);
  const used = new Set();
  const unexpected = [];
  const seen = new Set();
  for (const load of loads) {
    const key = `${load.command} ${load.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (isSystem(load.name)) continue;
    const entry = allowed.find((a) => a.name.test(load.name) && (!a.commands || a.commands.includes(load.command)) && (!a.systemRpathOnly || systemRpaths));
    if (entry) used.add(entry.id);
    else unexpected.push(load);
  }
  return { unexpected, unused: allowed.filter((a) => !used.has(a.id)).map((a) => a.id), loads: seen.size };
}

export function executableOf(target) {
  if (!statSync(target).isDirectory()) return target;
  const plistPath = join(target, "Contents", "Info.plist");
  const plist = readFileSync(plistPath, "utf8");
  const name =
    plist.match(/<key>CFBundleExecutable<\/key>\s*<string>([^<]+)<\/string>/)?.[1] ??
    spawnSync("plutil", ["-extract", "CFBundleExecutable", "raw", plistPath], { encoding: "utf8" }).stdout?.trim();
  if (!name) throw new Error(`${target} has no CFBundleExecutable in its Info.plist`);
  return join(target, "Contents", "MacOS", name);
}

function main(args) {
  if (args.length !== 1 || args[0] === "-h" || args[0] === "--help") {
    console.error(USAGE);
    return args[0] === "-h" || args[0] === "--help" ? 0 : 64;
  }
  if (!existsSync(args[0])) {
    console.error(`gpui-premain-dylibs: ${args[0]} doesn't exist\n${USAGE}`);
    return 64;
  }
  let executable;
  try {
    executable = executableOf(args[0]);
  } catch (error) {
    console.error(`gpui-premain-dylibs: ${error.message}`);
    return 2;
  }
  const otool = spawnSync("otool", ["-arch", "all", "-l", executable], { encoding: "utf8", maxBuffer: 64 << 20 });
  if (otool.status !== 0) {
    console.error(`gpui-premain-dylibs: otool -l couldn't read ${executable}: ${(otool.stderr || otool.error?.message || "").trim()}`);
    return 2;
  }
  const parsed = parseLoadCommands(otool.stdout);
  if (!parsed.loads.length) {
    console.error(`gpui-premain-dylibs: ${executable} has no load commands; it isn't a Mach-O executable otool can read`);
    return 2;
  }
  const verdict = premainVerdict(parsed);
  for (const id of verdict.unused) console.log(`note: ${id} is allowed in PREMAIN_ALLOWED but no longer loaded; remove its entry`);
  if (verdict.unexpected.length) {
    console.error(`gpui-premain-dylibs: ${executable} makes dyld load a library from outside the OS before main(), which a cold launch maps and signature-checks before Ardia runs (#8222):`);
    for (const load of verdict.unexpected) console.error(`  ${load.command} ${load.name}`);
    console.error("Load it after main() with dlopen instead, or add it to PREMAIN_ALLOWED in scripts/release/gpui-premain-dylibs.mjs with the cold-launch cost measured.");
    return 1;
  }
  console.log(`gpui-premain-dylibs: ${verdict.loads} pre-main libraries, none from outside the OS beyond PREMAIN_ALLOWED`);
  return 0;
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2));
}
