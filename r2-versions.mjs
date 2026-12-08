#!/usr/bin/env node
// r2-versions.mjs [--out] [<versions file>]: the versions the file lists (default: versions) that R2_VERSIONS takes into
// R2, one a line, or with --out the others (which the Worker serves from their GitHub releases: README "Images in
// R2"). R2_VERSIONS is wrangler.toml's, in [vars], or in [env.<name>.vars] with CLOUDFLARE_ENV=<name>, as the Worker
// gets it; none: every version.
import { readFileSync } from "node:fs";
import { versionRange } from "./src/worker.js";

const args = process.argv.slice(2), out = args.includes("--out");
const file = args.find((a) => a !== "--out") ?? new URL("versions", import.meta.url).pathname;

/** wrangler.toml's R2_VERSIONS for the environment (a plain reading of its [vars] tables: one key a line). */
export function r2Versions(toml, env = "") {
  const want = env ? `env.${env}.vars` : "vars";
  let section = "";
  for (const line of toml.split("\n")) {
    const head = /^\s*\[([^\]]+)\]\s*$/.exec(line);
    if (head) section = head[1].trim();
    const m = /^\s*R2_VERSIONS\s*=\s*"([^"]*)"/.exec(line);
    if (m && section === want) return m[1];
  }
  return "";
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const spec = r2Versions(readFileSync(new URL("wrangler.toml", import.meta.url), "utf8"), process.env.CLOUDFLARE_ENV ?? "");
  const inR2 = versionRange(spec);
  const listed = readFileSync(file, "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  for (const v of listed) if (inR2(v) !== out) console.log(v);
}
