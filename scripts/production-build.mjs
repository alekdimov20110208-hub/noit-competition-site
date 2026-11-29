import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  readdirSync,
  readFileSync,
  writeFileSync,
  realpathSync,
  lstatSync,
  rmSync,
  mkdirSync,
  copyFileSync,
} from "node:fs";
import { join, resolve, dirname, sep } from "node:path";

// A build never needs runtime credentials. Vite's implicit .env loading is also
// excluded: release worktrees must have no root .env files or VITE_* variables.
if (
  Object.keys(process.env).some((key) => key.startsWith("VITE_")) ||
  readdirSync(".").some(
    (name) => /^\.env(?:\.|$)/.test(name) && name !== ".env.example",
  )
)
  throw new Error(
    "Release builds require no VITE_* variables or root .env files.",
  );
const environment = {};
for (const [key, value] of Object.entries(process.env))
  if (
    /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|HOME|USERPROFILE|APPDATA|LOCALAPPDATA)$/i.test(
      key,
    )
  )
    environment[key] = value;
environment.NODE_ENV = "production";
// Never ship stale compiled modules from an earlier stage. Resolve and verify
// the two fixed build targets before recursive removal, including on Windows.
const root = realpathSync(".");
for (const relative of ["dist", "server/dist"]) {
  const target = resolve(root, relative);
  if (
    !target.startsWith(root + sep) ||
    realpathSync(dirname(target)) !== dirname(target)
  )
    throw new Error("Build output must remain inside the real workspace.");
  const entry = lstatSync(target, { throwIfNoEntry: false });
  if (entry?.isSymbolicLink())
    throw new Error("Build output must not be a symlink.");
  rmSync(target, { recursive: true, force: true });
}
function run(args) {
  const result = spawnSync(process.execPath, args, {
    env: environment,
    stdio: "inherit",
    windowsHide: true,
  });
  if (result.error || result.status !== 0)
    throw new Error("Production build failed.");
}
run(["node_modules/typescript/bin/tsc", "-b"]);
run(["node_modules/vite/bin/vite.js", "build"]);
// HTML parsers normalize CRLF before CSP script hashing. Keep the built document
// byte representation portable without changing the established header policy.
const compiledHtml = readFileSync("dist/index.html", "utf8");
writeFileSync("dist/index.html", compiledHtml.replace(/\r\n?/g, "\n"));
run(["node_modules/typescript/bin/tsc", "-p", "server/tsconfig.build.json"]);
// Emitted commands and server receive the very same pinned canonical SQL and
// reference bytes; production does not depend on a development materializer.
mkdirSync("server/dist/migrations", { recursive: true });
for (const entry of readdirSync("server/migrations", {withFileTypes:true})) {
  if (entry.isFile() && /\.(?:sql|json)$/.test(entry.name))
    copyFileSync(join("server/migrations",entry.name),join("server/dist/migrations",entry.name));
}
run(["server/dist/scripts/check-production-contract.js"]);

const hash = createHash("sha256");
function fingerprint(path) {
  for (const entry of readdirSync(path, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    const name = join(path, entry.name).replaceAll("\\", "/");
    if (entry.isSymbolicLink())
      throw new Error("Release inputs must not be symlinks.");
    if (entry.isDirectory()) fingerprint(name);
    else {
      hash.update(name);
      hash.update("\0");
      hash.update(readFileSync(name));
      hash.update("\0");
    }
  }
}
for (const path of [
  "src",
  "public",
  "server/src",
  "server/scripts",
  "server/migrations",
  "server/staging",
])
  fingerprint(path);
for (const path of [
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "index.html",
  "vite.config.ts",
  "tsconfig.json",
  "tsconfig.app.json",
  "tsconfig.node.json",
  "server/tsconfig.json",
  "server/tsconfig.build.json",
  "scripts/production-build.mjs",
  "render.yaml",
]) {
  hash.update(path);
  hash.update("\0");
  hash.update(readFileSync(path));
  hash.update("\0");
}
const git = (args) =>
  spawnSync("git", args, { encoding: "utf8", windowsHide: true });
const head = git(["rev-parse", "HEAD"]);
let commit = head.stdout?.trim();
let sourceDistribution;
const top = git(["rev-parse", "--show-toplevel"]);
const ownCheckout = head.status === 0 && top.status === 0 && resolve(top.stdout.trim()) === root;
if (!ownCheckout) {
  const descriptor = JSON.parse(readFileSync("SOURCE_DISTRIBUTION.json", "utf8"));
  if (descriptor.kind !== "unpublished-source-candidate" || !/^[a-f0-9]{40}$/.test(descriptor.baseCommit))
    throw new Error("A source distribution requires an explicit unpublished provenance descriptor.");
  for (const line of readFileSync("SOURCE_FILES.sha256", "utf8").trim().split(/\r?\n/)) {
    const match = /^([a-f0-9]{64})  ([A-Za-z0-9_.\/-]+)$/.exec(line);
    if (!match || match[2].split("/").includes("..")) throw new Error("Invalid source distribution inventory.");
    const input = resolve(root,match[2]);
    if (!input.startsWith(root+sep) || createHash("sha256").update(readFileSync(input)).digest("hex")!==match[1])
      throw new Error("Source distribution file integrity mismatch.");
  }
  commit = descriptor.baseCommit;
  sourceDistribution = descriptor.kind;
}
if (!/^[a-f0-9]{40}$/.test(commit ?? "")) throw new Error("Source provenance is required.");
const state = git(["status", "--porcelain", "--untracked-files=normal"]);
if (ownCheckout && state.status !== 0) throw new Error("Could not inspect release checkout.");
const manifest = {
  baseCommit: commit,
  // Local changes must never be mislabeled as the accepted base commit.
  workingTreeModified: !ownCheckout || Boolean(state.stdout.trim()),
  ...(sourceDistribution ? { sourceDistribution } : {}),
  sourceSha256: hash.digest("hex"),
  node: process.version,
  packageManager: JSON.parse(readFileSync("package.json", "utf8"))
    .packageManager,
};
writeFileSync(
  "server/dist/release.json",
  JSON.stringify(manifest, null, 2) + "\n",
);
console.log(
  "Production frontend/backend built; provenance: server/dist/release.json",
);
