#!/usr/bin/env node
/**
 * Cross-platform packaging script.
 * Builds the plugin and produces claude-deck-v<version>.streamDeckPlugin.
 *
 * What gets included in the bundle is driven by the `"bundle"` array in
 * com.claudedeck.sdPlugin/package.json — only those entries are
 * copied into the archive. This avoids the fragile EXCLUDES approach.
 *
 * On Linux / macOS : uses `zip`.
 * On Windows       : uses PowerShell Compress-Archive.
 *
 * Usage: npm run package
 */

import { execSync } from "child_process";
import { existsSync, rmSync, mkdirSync, cpSync, renameSync } from "fs";
import { join, resolve, dirname } from "path";
import { platform } from "os";
import { readFileSync } from "fs";
import { fileURLToPath } from "url";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const ROOT = resolve(__dirname, "..");

// ── Config ──────────────────────────────────────────────────────────────────
const PLUGIN_DIR = "com.claudedeck.sdPlugin";
const BUNDLE_PREFIX = "claude-deck";
const { version } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const BUNDLE = `${BUNDLE_PREFIX}-v${version}.streamDeckPlugin`;
const BUNDLE_PATH = join(ROOT, BUNDLE);

const pluginPkg = JSON.parse(readFileSync(join(ROOT, PLUGIN_DIR, "package.json"), "utf8"));
const BUNDLE_ENTRIES = pluginPkg.bundle ?? [];
if (BUNDLE_ENTRIES.length === 0) {
  console.error('ERROR: "bundle" array in plugin package.json is empty or missing.');
  process.exit(1);
}

// ── 1. Sync manifest.json version ────────────────────────────────────────────
const manifestPath = join(ROOT, PLUGIN_DIR, "manifest.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
if (manifest.Version !== version) {
  manifest.Version = version;
  const { writeFileSync } = await import("fs");
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  console.log(`Updated manifest.json Version to ${version}`);
} else {
  console.log(`manifest.json Version already at ${version}`);
}

// ── 2. Build ─────────────────────────────────────────────────────────────────
const binDir = join(ROOT, PLUGIN_DIR, "bin");
if (existsSync(binDir)) {
  rmSync(binDir, { recursive: true });
}
console.log("Building plugin (production)…");
execSync("npm run build", {
  cwd: join(ROOT, PLUGIN_DIR),
  stdio: "inherit",
  env: { ...process.env, NODE_ENV: "production" },
});

// ── 3. Remove old bundle ─────────────────────────────────────────────────────
if (existsSync(BUNDLE_PATH)) {
  rmSync(BUNDLE_PATH);
  console.log(`Removed old ${BUNDLE}`);
}

// ── 4. Stage only the bundle entries ─────────────────────────────────────────
console.log(`Staging entries: ${BUNDLE_ENTRIES.join(", ")}`);

const TMP = join(ROOT, ".package-tmp");
const STAGE = join(TMP, PLUGIN_DIR);

if (existsSync(TMP)) rmSync(TMP, { recursive: true });
mkdirSync(STAGE, { recursive: true });

const pluginSrc = join(ROOT, PLUGIN_DIR);

for (const entry of BUNDLE_ENTRIES) {
  const src = join(pluginSrc, entry);
  const dest = join(STAGE, entry);
  if (!existsSync(src)) {
    console.warn(`  SKIP (not found): ${entry}`);
    continue;
  }
  mkdirSync(dirname(dest), { recursive: true });
  cpSync(src, dest, { recursive: true });
  console.log(`  + ${entry}`);
}

// ── 5. Compress ───────────────────────────────────────────────────────────────
console.log(`Packaging → ${BUNDLE}`);

if (platform() === "win32") {
  const ZIP_TMP = join(ROOT, BUNDLE + ".zip");
  execSync(
    `powershell -NoProfile -Command "Compress-Archive -Path '${STAGE}' -DestinationPath '${ZIP_TMP}' -Force"`,
    { stdio: "inherit" }
  );
  renameSync(ZIP_TMP, BUNDLE_PATH);
} else {
  execSync(`zip -r "${BUNDLE_PATH}" "${PLUGIN_DIR}"`, {
    cwd: TMP,
    stdio: "inherit",
    shell: true,
  });
}

rmSync(TMP, { recursive: true });

console.log(`\nDone: ${BUNDLE}`);
