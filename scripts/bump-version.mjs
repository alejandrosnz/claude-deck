#!/usr/bin/env node
/**
 * Bumps the version in all three version files simultaneously:
 *   - package.json (root)
 *   - com.claudedeck.sdPlugin/package.json
 *   - com.claudedeck.sdPlugin/manifest.json
 *
 * Also auto-updates CHANGELOG.md:
 *   - Moves non-empty [Unreleased] content under the new version header.
 *   - Warns if [Unreleased] is empty (nothing to release).
 *   - Updates the reference links at the bottom.
 *
 * Usage: node scripts/bump-version.mjs <new-version>
 * Example: node scripts/bump-version.mjs 0.2.0
 *
 * Or via npm: npm run version:bump -- 0.2.0
 */

import { readFileSync, writeFileSync } from "fs";
import { join, resolve } from "path";
import { fileURLToPath } from "url";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const ROOT = resolve(__dirname, "..");
const PLUGIN_DIR = "com.claudedeck.sdPlugin";

const newVersion = process.argv[2];

if (!newVersion || !/^\d+\.\d+\.\d+(-\S+)?$/.test(newVersion)) {
  console.error("Usage: node scripts/bump-version.mjs <version>  (e.g. 0.2.0)");
  process.exit(1);
}

// ── 1. Bump version in JSON files ────────────────────────────────────────────

function bumpJson(filePath, updater) {
  const content = readFileSync(filePath, "utf8");
  const obj = JSON.parse(content);
  updater(obj);
  writeFileSync(filePath, JSON.stringify(obj, null, 2) + "\n");
  console.log(`  ${filePath.replace(ROOT + "\\", "").replace(ROOT + "/", "")}`);
}

console.log(`Bumping to ${newVersion}:`);
bumpJson(join(ROOT, "package.json"), (o) => { o.version = newVersion; });
bumpJson(join(ROOT, PLUGIN_DIR, "package.json"), (o) => { o.version = newVersion; });
bumpJson(join(ROOT, PLUGIN_DIR, "manifest.json"), (o) => { o.Version = newVersion; });

// ── 2. Update CHANGELOG.md ────────────────────────────────────────────────────

const changelogPath = join(ROOT, "CHANGELOG.md");
const changelog = readFileSync(changelogPath, "utf8");

const unreleasedMatch = changelog.match(
  /^## \[Unreleased\]([\s\S]*?)(?=^## \[|\Z)/m
);

if (!unreleasedMatch) {
  console.warn("\nWARN: Could not find [Unreleased] section in CHANGELOG.md — skipping changelog update.");
} else {
  const unreleasedBody = unreleasedMatch[1];
  const hasContent = unreleasedBody.split("\n").some((l) => l.trim() !== "" && l.trim() !== "---");

  if (!hasContent) {
    console.warn("\nWARN: [Unreleased] section is empty — remember to add changelog entries before releasing.");
  } else {
    const today = new Date().toISOString().slice(0, 10);
    const newHeader = `## [${newVersion}] - ${today}`;

    let updated = changelog;

    updated = updated.replace(
      /^(## \[Unreleased\])([\s\S]*?)(?=^## \[|\Z)/m,
      `$1\n\n---\n\n${newHeader}\n${unreleasedBody}`
    );

    const repoUrlMatch = updated.match(/\[Unreleased\]: (https?:\/\/[^\s]+)\/compare\//);
    if (repoUrlMatch) {
      const repoBase = repoUrlMatch[1];
      updated = updated.replace(
        /\[Unreleased\]: .+/,
        `[Unreleased]: ${repoBase}/compare/v${newVersion}...HEAD`
      );
      const oldVersion = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version;
      if (!updated.includes(`[${newVersion}]:`)) {
        updated = updated.replace(
          /(\[Unreleased\]: .+)/,
          `$1\n[${newVersion}]: ${repoBase}/compare/v${oldVersion}...v${newVersion}`
        );
      }
    }

    writeFileSync(changelogPath, updated);
    console.log(`  CHANGELOG.md — moved [Unreleased] content under [${newVersion}]`);
  }
}

console.log(`
Next steps:
  git add -A
  git commit -m "chore: bump version to ${newVersion}"
  git tag v${newVersion}
  git push && git push --tags`);
