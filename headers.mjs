// Prints webpodexec.top's _headers: for every version, the headers its own @webpodjs/vite-plugin gives an execution
// origin's files (executionHeaders(path, hosts), hosts "*"), on the paths of that version's directory. A path that
// several blocks match gets every block's headers, and a second CSP would only narrow the first: so the only block
// on every path is the one without a CSP, and each CSP block is on paths no other CSP block matches.
// Usage: node headers.mjs <dist> <version>...   (<dist>/plugins/v<version>: the plugin's dist, build.sh)
import { pathToFileURL } from "node:url";
import { join } from "node:path";

export const HOSTS = ["*"];

/**
 * Every version's frame isolates itself in Chromium (137 and later), under a page isolated by Document-Isolation-Policy
 * rather than COOP / COEP or under one not isolated at all, as the plugin's executionHeaders give it from 0.5 on: the
 * versions before have it here too. Browsers without DIP ignore it.
 */
export const DIP = { "Document-Isolation-Policy": "isolate-and-require-corp" };

/**
 * Every version's frame page may take compiled wasm modules (`script-src` with 'wasm-unsafe-eval'), as the plugin's
 * executionHeaders give it from 0.5.0 on: host-exec's Workers share theirs through the frame, and Firefox refuses to
 * deserialize a WebAssembly.Module in a page whose CSP does not allow wasm (each process then compiled its own). The
 * versions before get it here: added to the frame CSP's script-src, or to its default-src as a script-src.
 */
export function frameCsp(csp) {
  if (!csp) return csp;
  const dir = (name) => csp.split(";").map((d) => d.trim()).find((d) => d === name || d.startsWith(name + " "));
  const script = dir("script-src"), dflt = dir("default-src");
  const has = (d) => / '(wasm-)?unsafe-eval'( |$)/.test(d + " ");
  if (script) return has(script) ? csp : csp.replace(script, `${script} 'wasm-unsafe-eval'`);
  if (dflt && !has(dflt)) return `${csp}; script-src${dflt.slice("default-src".length)} 'wasm-unsafe-eval'`;
  return csp;
}

/** The _headers text for `versions`, given `headersOf(version)` = that version's executionHeaders. */
export function headersFile(versions, headersOf) {
  const block = (path, h) => `${path}\n${Object.entries(h).map(([k, v]) => `  ${k}: ${v}\n`).join("")}`;
  const blocks = [
    "# Headers of webpodexec.top's static assets (build.sh, from each version's @webpodjs/vite-plugin).\n",
    // Every file, as the plugin's root: cross-origin isolated, embeddable by any app.
    block("/*", { ...headersOf(versions.at(-1))(`/`, HOSTS), ...DIP }),
    // Under /webpod/ only versions' directories, whose files never change.
    block("/webpod/*", { "Cache-Control": "public, max-age=31536000, immutable" }),
  ];
  for (const v of versions) {
    const h = headersOf(v);
    const base = `/webpod/v${v}`;
    const csp = (path) => ({ "Content-Security-Policy": h(path, HOSTS)["Content-Security-Policy"] });
    blocks.push(block(`${base}/sdk/exec-frame.html`, { "Content-Security-Policy": frameCsp(csp(`${base}/sdk/exec-frame.html`)["Content-Security-Policy"]) }));
    for (const dir of ["engine", "fs-worker", "net-worker", "host-exec"]) {
      const c = csp(`${base}/${dir}/x.js`);
      if (c["Content-Security-Policy"]) blocks.push(block(`${base}/${dir}/*`, c));
    }
  }
  return blocks.join("");
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [dist, ...versions] = process.argv.slice(2);
  const plugins = {};
  for (const v of versions) plugins[v] = (await import(pathToFileURL(join(dist, "plugins", `v${v}`, "index.js")).href)).executionHeaders;
  process.stdout.write(headersFile(versions, (v) => plugins[v]));
}
