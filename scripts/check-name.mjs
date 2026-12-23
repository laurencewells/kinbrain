#!/usr/bin/env node
/**
 * Keeps a deployment's own name out of the source. The name an install shows comes
 * from APP_NAME (resolveAppName / kAppName), so a private household name must never
 * be written into the code.
 *
 * The name to look for is read from APP_NAME in the gitignored wrangler*.local.jsonc
 * files, so it is never committed itself. With no local config, or when the local
 * name is the default "Kinbrain", there is nothing private to protect and the check passes.
 * Identifiers that only start with the name (e.g. SmithDO for a name "Smith") are fine.
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";

const PATHS = ["src", "mobile/lib", "mobile/web", "e2e", "evals", "test", "scripts", "README.md"];
const DEFAULT_NAME = "Kinbrain";

function localNames() {
  const names = new Set();
  for (const file of readdirSync(".")) {
    if (!/^wrangler.*\.local\.jsonc?$/.test(file)) continue;
    for (const m of readFileSync(file, "utf8").matchAll(/"APP_NAME"\s*:\s*"([^"]+)"/g)) {
      // "Smith Dev" protects "Smith" too: check the first word of each name.
      const word = m[1].trim().split(/\s+/)[0];
      if (word && word.toLowerCase() !== DEFAULT_NAME.toLowerCase()) names.add(word);
    }
  }
  return [...names];
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const names = localNames();
if (names.length === 0) process.exit(0);

let out = "";
try {
  const pattern = `\\b(?:${names.map(escape).join("|")})\\b(?![A-Za-z0-9_])`;
  out = execFileSync("git", ["grep", "-nIiP", pattern, "--", ...PATHS], { encoding: "utf8" });
} catch (e) {
  if (e.status === 1) process.exit(0); // no matches
  throw e;
}
const hits = out.split("\n").filter((l) => l && !l.startsWith("scripts/check-name.mjs:"));
if (hits.length === 0) process.exit(0);
console.error("Found this deployment's own name in source. Use the configured name (resolveAppName(env) / kAppName) instead:\n");
console.error(hits.join("\n"));
process.exit(1);
