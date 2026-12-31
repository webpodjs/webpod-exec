import assert from "node:assert/strict";
import { test } from "node:test";
import worker, { R2_PATH, cacheControl, compareVersions, versionRange } from "../src/worker.js";
import { frameCsp, headersFile } from "../headers.mjs";
import { gzipCopy } from "../gzip.mjs";
import { gunzipSync } from "node:zlib";

test("gzipCopy: gzip with the file's size in the header's WP subfield", () => {
  const data = Buffer.from(Array.from({ length: 100_000 }, (_, i) => i % 97));
  const gz = gzipCopy(data);
  assert.deepEqual(gunzipSync(gz), data);
  assert.deepEqual([...gz.subarray(0, 4)], [0x1f, 0x8b, 8, 4]);
  assert.equal(gz.readUInt16LE(10), 12);
  assert.equal(gz.subarray(12, 14).toString(), "WP");
  assert.equal(gz.readUInt16LE(14), 8);
  assert.equal(gz.readBigUInt64LE(16), BigInt(data.length));
  assert.ok(gz.length < data.length / 10);
});

test("R2_PATH: a version's images only", () => {
  assert.ok(R2_PATH.test("/webpod/v0.1.4/images/node/root.erofs.wpz"));
  assert.ok(R2_PATH.test("/webpod/v0.2.0-rc.1/images/base/boot/boot.json"));
  for (const p of ["/webpod/v0.1.4/engine/engine-worker.js", "/webpod/v0.1.4/sdk/exec-frame.html", "/images/node/x", "/webpod/latest/images/node/x"]) assert.equal(R2_PATH.test(p), false, p);
});

test("cacheControl: versioned files for a year", () => {
  assert.match(cacheControl("/webpod/v0.1.4/images/node/root.erofs.wpz"), /immutable/);
  assert.equal(cacheControl("/"), "no-cache");
});

function bucket(key, bytes) {
  const meta = { size: bytes.length, httpEtag: '"e1"', uploaded: new Date(0) };
  return {
    async head(k) {
      return k === key ? meta : null;
    },
    async get(k, { range } = {}) {
      if (k !== key) return null;
      let start = 0;
      let end = bytes.length;
      if (range) {
        start = "suffix" in range ? bytes.length - range.suffix : range.offset;
        end = range.length === undefined ? bytes.length : Math.min(bytes.length, start + range.length);
      }
      return { ...meta, body: new Blob([bytes.slice(start, end)]).stream() };
    },
  };
}

const img = "/webpod/v0.1.4/images/node/root.erofs.wpz";
const env = { BUCKET: bucket(img.slice(1), new Uint8Array(100).map((_, i) => i)) };
const get = (path, headers = {}, method = "GET") => worker.fetch(new Request("https://webpodexec.top" + path, { method, headers }), env);

test("images from R2 with ranges, embeddable by any isolated app; the rest 404 / 405", async (t) => {
  // (no GitHub release has the missing image file below)
  github(t);
  const r = await get(img, { Range: "bytes=10-19" });
  assert.equal(r.status, 206);
  assert.equal(r.headers.get("Content-Range"), "bytes 10-19/100");
  assert.equal(r.headers.get("Cross-Origin-Embedder-Policy"), "require-corp");
  assert.equal(r.headers.get("Cross-Origin-Resource-Policy"), "cross-origin");
  assert.deepEqual([...new Uint8Array(await r.arrayBuffer())], [10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
  // Only image paths reach R2: a missing static file is a 404, not an R2 lookup.
  assert.equal((await get("/webpod/v0.1.4/sdk/missing.js")).status, 404);
  assert.equal((await get("/webpod/v0.1.4/images/node/missing")).status, 404);
  assert.equal((await get(img, {}, "POST")).status, 405);
});

test("_headers: one CSP per path, from each version's plugin", () => {
  // A fake plugin: the CSPs differ by version, so the blocks show whose they are.
  const headersOf = (v) => (path, hosts) => {
    const h = { "Cross-Origin-Embedder-Policy": "require-corp", "Cross-Origin-Resource-Policy": "cross-origin" };
    if (path.endsWith("/exec-frame.html")) h["Content-Security-Policy"] = `frame-ancestors ${hosts.join(" ")}; v${v}`;
    else if (path.endsWith(".js")) h["Content-Security-Policy"] = /\/host-exec\//.test(path) ? `connect-src 'none'; v${v}` : `script-src 'self'; v${v}`;
    return h;
  };
  const text = headersFile(["0.1.4", "0.1.5"], headersOf);
  const rules = {};
  let rule;
  for (const line of text.split("\n")) {
    if (!line || line.startsWith("#")) continue;
    if (!line.startsWith(" ")) rules[(rule = line)] = {};
    else {
      const [name, ...value] = line.trim().split(":");
      rules[rule][name] = value.join(":").trim();
    }
  }
  // (Document-Isolation-Policy for every version, the ones whose plugin did not give it too)
  assert.deepEqual(rules["/*"], { "Cross-Origin-Embedder-Policy": "require-corp", "Cross-Origin-Resource-Policy": "cross-origin", "Document-Isolation-Policy": "isolate-and-require-corp" });
  assert.equal(rules["/webpod/v0.1.4/sdk/exec-frame.html"]["Content-Security-Policy"], "frame-ancestors *; v0.1.4");
  assert.equal(rules["/webpod/v0.1.5/host-exec/*"]["Content-Security-Policy"], "connect-src 'none'; v0.1.5");
  assert.equal(rules["/webpod/v0.1.5/engine/*"]["Content-Security-Policy"], "script-src 'self'; v0.1.5");
  assert.deepEqual(rules["/webpod/*"], { "Cache-Control": "public, max-age=31536000, immutable" });
  // No other block carries COEP, CORP, DIP or Cache-Control: a path matching two blocks would get them twice.
  for (const [r, h] of Object.entries(rules)) if (r !== "/*" && r !== "/webpod/*") assert.deepEqual(Object.keys(h), ["Content-Security-Policy"], r);
});

test("_headers: every version's frame may take compiled wasm modules (Firefox: host-exec's, shared through it)", () => {
  const f044 = "frame-ancestors *; default-src 'self'; script-src 'self'; worker-src 'self'; connect-src 'self' https:";
  assert.equal(frameCsp(f044), "frame-ancestors *; default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self' https:");
  // 0.5.0 on: the plugin's own already
  const f050 = "frame-ancestors *; default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self' https:";
  assert.equal(frameCsp(f050), f050);
  // a default-src only: a script-src of its sources
  assert.equal(frameCsp("frame-ancestors *; default-src 'self'"), "frame-ancestors *; default-src 'self'; script-src 'self' 'wasm-unsafe-eval'");
  // nothing that limits scripts: as it is
  assert.equal(frameCsp("frame-ancestors *"), "frame-ancestors *");
  const headersOf = () => (path, hosts) => (path.endsWith("/exec-frame.html") ? { "Content-Security-Policy": f044.replace("*", hosts.join(" ")) } : {});
  assert.match(headersFile(["0.4.4"], headersOf), /\/webpod\/v0\.4\.4\/sdk\/exec-frame\.html\n {2}Content-Security-Policy: [^\n]*script-src 'self' 'wasm-unsafe-eval';/);
});

// GitHub's side, stubbed: release downloads answer 302 to release-assets.githubusercontent.com (or what a test says),
// assets their bytes with the Range asked for.
function github(t, { releases = { "webpod-images": {}, webpod: {} }, location = "https://release-assets.githubusercontent.com/x", status = 302 } = {}) {
  const real = globalThis.fetch, calls = [];
  t.after(() => (globalThis.fetch = real));
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method ?? "GET", range: new Headers(init.headers).get("Range"), ifNoneMatch: new Headers(init.headers).get("If-None-Match") });
    const m = /^https:\/\/github\.com\/webpodjs\/([^/]+)\/releases\/download\/v([^/]+)\/(.+)$/.exec(String(url));
    if (m) {
      const bytes = releases[m[1]]?.[m[3]];
      if (!bytes) return new Response("", { status: 404 });
      return new Response(null, { status, headers: status >= 300 && status < 400 ? { Location: location + "?asset=" + m[3] + "&repo=" + m[1] } : {} });
    }
    const u = new URL(String(url));
    const bytes = releases[u.searchParams.get("repo")]?.[u.searchParams.get("asset")];
    if (new Headers(init.headers).get("If-None-Match") === '"gh"') return new Response(null, { status: 304, headers: { ETag: '"gh"' } });
    const range = /bytes=(\d+)-(\d+)/.exec(new Headers(init.headers).get("Range") ?? "");
    if (range) return new Response(bytes.slice(Number(range[1]), Number(range[2]) + 1), { status: 206, headers: { "Content-Range": `bytes ${range[1]}-${range[2]}/${bytes.length}`, "Content-Length": String(Number(range[2]) - Number(range[1]) + 1), ETag: '"gh"', "Access-Control-Allow-Origin": "nope" } });
    return new Response(bytes, { status: 200, headers: { "Content-Length": String(bytes.length), ETag: '"gh"' } });
  };
  return calls;
}

test("versionRange and compareVersions: the comparators R2_VERSIONS takes", () => {
  const r = versionRange(">=0.3.0 <1.0.0");
  assert.deepEqual(["0.2.7", "0.3.0-rc.1", "0.3.0", "0.3.4", "0.10.0", "1.0.0"].map(r), [false, false, true, true, true, false]);
  assert.equal(versionRange("")("0.1.0"), true);
  assert.equal(versionRange(undefined)("0.1.0"), true);
  assert.equal(versionRange("=0.3.4")("0.3.4"), true);
  assert.equal(compareVersions("0.3.0-rc.2", "0.3.0-rc.10") < 0, false, "pre-releases by their text");
  assert.throws(() => versionRange(">=latest"), /cannot read/);
});

test("an image out of R2_VERSIONS: from its GitHub release's file asset, Range passed on, this site's headers", async (t) => {
  const bytes = new Uint8Array(100).map((_, i) => i);
  const calls = github(t, { releases: { "webpod-images": {}, webpod: { "webpod-image-node-fast-0.2.7--boot--ram.img.wpz": bytes } } });
  const env = { R2_VERSIONS: ">=0.3.0", BUCKET: { get: () => assert.fail("not R2"), head: () => assert.fail("not R2") } };
  const r = await worker.fetch(new Request("https://webpodexec.top/webpod/v0.2.7/images/node-fast/boot/ram.img.wpz", { headers: { Range: "bytes=10-19" } }), env);
  assert.equal(r.status, 206);
  assert.deepEqual([...new Uint8Array(await r.arrayBuffer())], [10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
  assert.equal(r.headers.get("Content-Range"), "bytes 10-19/100");
  assert.equal(r.headers.get("Cross-Origin-Resource-Policy"), "cross-origin");
  assert.equal(r.headers.get("Cross-Origin-Embedder-Policy"), "require-corp");
  assert.match(r.headers.get("Cache-Control"), /immutable/);
  assert.equal(r.headers.get("Access-Control-Allow-Origin"), null, "GitHub's own headers are not passed on");
  // webpod-images' release first (not there), then webpod's, its download followed
  assert.deepEqual(calls.map((c) => [c.method, c.url.replace(/\?.*/, ""), c.range]), [
    ["HEAD", "https://github.com/webpodjs/webpod-images/releases/download/v0.2.7/webpod-image-node-fast-0.2.7--boot--ram.img.wpz", null],
    ["HEAD", "https://github.com/webpodjs/webpod/releases/download/v0.2.7/webpod-image-node-fast-0.2.7--boot--ram.img.wpz", null],
    ["GET", "https://release-assets.githubusercontent.com/x", "bytes=10-19"],
  ]);
  // a conditional request: 304, no body
  const nm = await worker.fetch(new Request("https://webpodexec.top/webpod/v0.2.7/images/node-fast/boot/ram.img.wpz", { headers: { "If-None-Match": '"gh"' } }), env);
  assert.equal(nm.status, 304);
  assert.equal(nm.headers.get("ETag"), '"gh"');
  // nowhere: 404
  assert.equal((await worker.fetch(new Request("https://webpodexec.top/webpod/v0.2.7/images/node-fast/nope"), env)).status, 404);
});

test("an image in R2_VERSIONS: from R2, and from GitHub what R2 has not got; a path that is no image file goes nowhere", async (t) => {
  const calls = github(t, { releases: { "webpod-images": { "webpod-image-node-0.3.4--root.erofs.wpim": new Uint8Array([7]) }, webpod: {} } });
  const env = { R2_VERSIONS: ">=0.3.0", BUCKET: bucket("webpod/v0.3.4/images/node/build.json", new Uint8Array([1, 2])) };
  const fromR2 = await worker.fetch(new Request("https://webpodexec.top/webpod/v0.3.4/images/node/build.json"), env);
  assert.deepEqual([...new Uint8Array(await fromR2.arrayBuffer())], [1, 2]);
  assert.equal(calls.length, 0);
  const missing = await worker.fetch(new Request("https://webpodexec.top/webpod/v0.3.4/images/node/root.erofs.wpim"), env);
  assert.equal(missing.status, 200);
  assert.deepEqual([...new Uint8Array(await missing.arrayBuffer())], [7]);
  for (const p of ["/webpod/v0.3.4/images/node/../x", "/webpod/v0.3.4/images/Node/x", "/webpod/v0.3.4/images/node/.hidden", "/webpod/v0.3.4/images/node/a//b"]) assert.equal((await worker.fetch(new Request("https://webpodexec.top" + p), env)).status, 404, p);
  assert.equal(calls.length, 2);
});

test("an image in R2_VERSIONS whose upload is complete: what R2 has not got is a 404, GitHub not asked", async (t) => {
  // GitHub rate-limiting: any request to it would be a 502.
  const calls = github(t, { releases: { "webpod-images": { "webpod-image-node-fast-0.8.2--root.erofs.prefetch.json": new Uint8Array([1]) } }, status: 429 });
  const objects = new Map([["webpod/v0.8.2/images/node-fast/boot/boot.json", new Uint8Array([1])], ["webpod/v0.8.2/images/node-fast/build.json", new Uint8Array([2])]]);
  const meta = (b) => ({ size: b.length, httpEtag: '"e"', uploaded: new Date(0) });
  const env = {
    R2_VERSIONS: ">=0.7.0",
    BUCKET: { async head(k) { return objects.has(k) ? meta(objects.get(k)) : null; }, async get(k) { return objects.has(k) ? { ...meta(objects.get(k)), body: new Blob([objects.get(k)]).stream() } : null; } },
  };
  const at = (p, method = "GET", headers = {}) => worker.fetch(new Request("https://webpodexec.top/webpod/v0.8.2/images/" + p, { method, headers }), env);
  assert.equal((await at("node-fast/build.json")).status, 200);
  for (const p of ["node-fast/root.erofs.prefetch.json", "python/boot-384m/boot.json", "node-fast/missing-3.json"]) {
    const r = await at(p);
    assert.equal(r.status, 404, p);
    assert.equal(r.headers.get("Cross-Origin-Resource-Policy"), "cross-origin");
  }
  assert.equal((await at("node-fast/missing.json", "HEAD")).status, 404);
  assert.equal((await at("node-fast/missing.json", "GET", { Range: "bytes=0-9" })).status, 404);
  assert.equal(calls.length, 0);
  // Its upload under way (no sentinel yet): GitHub is asked, and its 429 is still a 502.
  objects.delete("webpod/v0.8.2/images/node-fast/boot/boot.json");
  const r = await at("node-fast/root.erofs.prefetch.json");
  assert.equal(r.status, 502);
  assert.match(r.headers.get("x-webpod-error"), /HTTP 429/);
  assert.equal(calls.length, 1);
});

test("GitHub failing, or sending the download elsewhere: 502 with x-webpod-error", async (t) => {
  const env = { R2_VERSIONS: ">=0.3.0" };
  const path = "https://webpodexec.top/webpod/v0.2.7/images/base/root.erofs";
  github(t, { releases: { "webpod-images": { "webpod-image-base-0.2.7--root.erofs": new Uint8Array([1]) } }, location: "https://evil.example/x" });
  let r = await worker.fetch(new Request(path), env);
  assert.equal(r.status, 502);
  assert.match(r.headers.get("x-webpod-error"), /redirected to evil\.example/);
  github(t, { releases: { "webpod-images": { "webpod-image-base-0.2.7--root.erofs": new Uint8Array([1]) } }, status: 429 });
  r = await worker.fetch(new Request(path), env);
  assert.equal(r.status, 502);
  assert.match(r.headers.get("x-webpod-error"), /HTTP 429/);
});


test("r2-versions.mjs: wrangler.toml's R2_VERSIONS for the environment", async () => {
  const { r2Versions } = await import("../r2-versions.mjs");
  const toml = '[vars]\nR2_VERSIONS = ">=0.3.0"\n[env.production]\nname = "x"\n[env.production.vars]\nR2_VERSIONS = ">=0.3.2"\n';
  assert.equal(r2Versions(toml), ">=0.3.0");
  assert.equal(r2Versions(toml, "production"), ">=0.3.2");
  assert.equal(r2Versions("[vars]\nX = 1\n"), "");
});

