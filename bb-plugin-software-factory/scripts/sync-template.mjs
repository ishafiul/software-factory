// Copies the factory files from the repository root into template/, which the
// plugin installs into projects. Run after changing ../.claude or ../factory:
//
//   node scripts/sync-template.mjs
//
// The template stores .claude as claude/ so it is never read as live config.
import { cp, mkdir, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoDir = path.resolve(pluginDir, "..");
const templateDir = path.join(pluginDir, "template");

const copies = [
  [".claude/agents", "claude/agents"],
  [".claude/skills/factory", "claude/skills/factory"],
  [".claude/settings.json", "claude/settings.json"],
  ["factory", "factory"],
];
// Local job state and caches never go into the template.
const skip = new Set(["jobs", ".lock", "__pycache__", "architecture.proposed.md"]);

await rm(templateDir, { recursive: true, force: true });
for (const [from, to] of copies) {
  const source = path.join(repoDir, from);
  await stat(source);
  const target = path.join(templateDir, to);
  await mkdir(path.dirname(target), { recursive: true });
  await cp(source, target, {
    recursive: true,
    filter: (file) => !skip.has(path.basename(file)),
  });
}

async function count(dir) {
  let total = 0;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    total += entry.isDirectory() ? await count(path.join(dir, entry.name)) : 1;
  }
  return total;
}
console.log(`template/: ${await count(templateDir)} files`);
