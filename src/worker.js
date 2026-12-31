// webpodexec.top: the shared execution origin of webpod apps (README.md). Its files are static assets (build.sh,
// _headers), answered before this Worker runs; the Worker only serves what static assets cannot hold, the pod
// images with their boot snapshots (root.erofs is 175 MB), with Range requests, and 404 otherwise: from R2 for the
// versions R2_VERSIONS names (README "Images in R2"), else (and for an object R2 has not got while a version's
// upload is under way) from their GitHub releases' file assets, through here. Documents (pages, SVG) come here first: on an embedder's host
// (<key>.webpodexec.top, README "An execution origin per embedder") only that embedder's frame, else the static assets.
// Every response is embeddable by cross-origin isolated apps of any site.
const ISOLATION = {
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "cross-origin",
};

/** The object whose presence means a version's images are all in R2 (deploy.sh's sentinel: its last upload). */
export const SENTINEL = "node-fast/boot/boot.json";

/** Paths served from R2: a version's images. */
export const R2_PATH = /^\/webpod\/v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?\/images\//;
/** An image file's path: its version, image and path in the image. */
const IMAGE_PATH = /^\/webpod\/v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\/images\/([a-z0-9][a-z0-9-]*)\/((?:[A-Za-z0-9_][A-Za-z0-9._-]*\/)*[A-Za-z0-9_][A-Za-z0-9._-]*)$/;

/** a.b.c(-pre) compared: numbers, then a pre-release before its release (pre-releases between them by their text). */
export function compareVersions(a, b) {
  const [ac, ap = ""] = a.split(/-(.*)/), [bc, bp = ""] = b.split(/-(.*)/);
  const x = ac.split(".").map(Number), y = bc.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  if (ap === bp) return 0;
  if (!ap || !bp) return ap ? -1 : 1;
  return ap < bp ? -1 : 1;
}

/**
 * R2_VERSIONS: comparators separated by spaces, all of which a version meets (`>=0.3.0`, `>=0.3.0 <1.0.0`; ops >=, >,
 * <=, <, =); empty or unset: every version. A predicate on versions; throws on what it cannot read.
 */
export function versionRange(spec = "") {
  const tests = spec.trim().split(/\s+/).filter(Boolean).map((c) => {
    const m = /^(>=|<=|>|<|=)?v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(c);
    if (!m) throw new Error(`R2_VERSIONS: cannot read ${JSON.stringify(c)}`);
    const [, op = "=", v] = m;
    return (x) => {
      const c = compareVersions(x, v);
      return op === ">=" ? c >= 0 : op === ">" ? c > 0 : op === "<=" ? c <= 0 : op === "<" ? c < 0 : c === 0;
    };
  });
  return (v) => tests.every((t) => t(v));
}

/** An image file's asset name on its GitHub release (webpod-images' release.sh, files.sh): its path's slashes as --. */
export function assetName(name, version, rel) {
  return `webpod-image-${name}-${version}--${rel.replaceAll("/", "--")}`;
}

/** The releases an image file is looked for in, in order: webpod-images', then webpod's (images up to 0.3.2). */
const RELEASES = ["https://github.com/webpodjs/webpod-images/releases/download", "https://github.com/webpodjs/webpod/releases/download"];
/** The hosts GitHub sends a release asset's download to: no other is followed. */
const ASSET_HOSTS = new Set(["release-assets.githubusercontent.com", "objects.githubusercontent.com", "github-releases.githubusercontent.com"]);
const PASSED_ON = ["Content-Length", "Content-Range", "ETag", "Last-Modified"];

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".map": "application/json",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
};

const YEAR = "public, max-age=31536000, immutable";

/** Cache-Control for a path: hashed Vite assets and versioned webpod assets never change. */
export function cacheControl(path) {
  return /^\/webpod\/v[^/]+\//.test(path) ? YEAR : "no-cache";
}

export function contentType(path) {
  const dot = path.lastIndexOf(".");
  return (dot > path.lastIndexOf("/") && TYPES[path.slice(dot)]) || "application/octet-stream";
}

/** A single `bytes=` range as an R2 range, "bad", or null (none). */
export function parseRange(header) {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === "" && m[2] === "")) return "bad";
  if (m[1] === "") return Number(m[2]) > 0 ? { suffix: Number(m[2]) } : "bad";
  const offset = Number(m[1]);
  if (m[2] === "") return { offset };
  const end = Number(m[2]);
  return end < offset ? "bad" : { offset, length: end - offset + 1 };
}

async function fromR2(req, env, path) {
  const key = path.slice(1);
  const base = { "Content-Type": contentType(path), "Accept-Ranges": "bytes", "Cache-Control": cacheControl(path), ...ISOLATION };
  const range = parseRange(req.headers.get("Range"));
  const unsatisfiable = async () => {
    const head = await env.BUCKET.head(key);
    if (!head) return null;
    return new Response(null, { status: 416, headers: { ...base, "Content-Range": `bytes */${head.size}` } });
  };
  if (range === "bad") return unsatisfiable();
  let obj;
  try {
    obj = req.method === "HEAD"
      ? await env.BUCKET.head(key)
      : await env.BUCKET.get(key, { onlyIf: req.headers, ...(range ? { range } : {}) });
  } catch (e) {
    // R2 rejects a range that starts past the end.
    if (range) return unsatisfiable();
    throw e;
  }
  if (!obj) return null;
  const h = new Headers(base);
  h.set("ETag", obj.httpEtag);
  h.set("Last-Modified", obj.uploaded.toUTCString());
  if (req.method === "HEAD") {
    h.set("Content-Length", String(obj.size));
    return new Response(null, { status: 200, headers: h });
  }
  // onlyIf did not match: no body.
  if (!("body" in obj)) return new Response(null, { status: req.headers.has("If-None-Match") || req.headers.has("If-Modified-Since") ? 304 : 412, headers: h });
  if (!range) {
    h.set("Content-Length", String(obj.size));
    return new Response(obj.body, { status: 200, headers: h });
  }
  const offset = "suffix" in range ? Math.max(0, obj.size - range.suffix) : range.offset;
  const length = Math.min(range.length ?? Infinity, obj.size - offset);
  h.set("Content-Range", `bytes ${offset}-${offset + length - 1}/${obj.size}`);
  h.set("Content-Length", String(length));
  return new Response(obj.body, { status: 206, headers: h });
}

/** A 502 that says why (x-webpod-error): GitHub refused, failed or sent the download elsewhere. */
function badGateway(why) {
  return new Response(`bad gateway: ${why}\n`, { status: 502, headers: { "Content-Type": "text/plain", "Cache-Control": "no-store", "x-webpod-error": why, ...ISOLATION } });
}

/**
 * An image file from its GitHub release (a release asset of its own): the first release that has it, its download
 * followed only to GitHub's asset hosts, the client's Range and conditionals passed on, the answer with this site's
 * headers. null: no release has it.
 */
async function fromGitHub(req, path, version, name, rel) {
  const asset = assetName(name, version, rel);
  for (const base of RELEASES) {
    const url = `${base}/v${version}/${asset}`;
    let r;
    try {
      r = await fetch(url, { method: "HEAD", redirect: "manual" });
    } catch (e) {
      return badGateway(`${url}: ${e?.message ?? e}`);
    }
    if (r.status === 404) continue;
    if (![301, 302, 303, 307, 308].includes(r.status)) return badGateway(`${url}: HTTP ${r.status}`);
    let to;
    try {
      to = new URL(r.headers.get("Location") ?? "", url);
    } catch {
      return badGateway(`${url}: a redirect without a location`);
    }
    if (to.protocol !== "https:" || !ASSET_HOSTS.has(to.hostname)) return badGateway(`${url}: redirected to ${to.hostname}`);
    const headers = new Headers();
    for (const k of ["Range", "If-None-Match", "If-Modified-Since"]) if (req.headers.has(k)) headers.set(k, req.headers.get(k));
    let a;
    try {
      a = await fetch(to.href, { method: req.method, headers, redirect: "manual" });
    } catch (e) {
      return badGateway(`${asset}: ${e?.message ?? e}`);
    }
    if (![200, 206, 304, 416].includes(a.status)) return badGateway(`${asset}: HTTP ${a.status} from ${to.hostname}`);
    const h = new Headers({ "Content-Type": contentType(path), "Accept-Ranges": "bytes", "Cache-Control": cacheControl(path), ...ISOLATION });
    for (const k of PASSED_ON) if (a.headers.has(k)) h.set(k, a.headers.get(k));
    return new Response(req.method === "HEAD" || a.status === 304 ? null : a.body, { status: a.status, headers: h });
  }
  return null;
}

/** Files a browser renders as a document that runs script: the only ones the Worker sees first (run_worker_first). */
const DOCUMENT = /\.(html?|svg|xml|xhtml)$/i;
/** The frame page of a version. */
const FRAME_PATH = /^\/webpod\/v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\/sdk\/exec-frame\.html$/;

/**
 * The embedder a host name is namespaced for (`<key>.<domain>`, README "An execution origin per embedder"): its first
 * label, 32 hex digits, or null for a host of every embedder (webpodexec.top, exec.webpod.top, workers.dev).
 */
export function namespaceKeyOf(hostname) {
  const name = hostname.toLowerCase();
  const first = name.split(".")[0];
  return name.includes(".") && /^[0-9a-f]{32}$/.test(first) ? first : null;
}

/** The SDK's executionKey: the first 16 bytes of SHA-256 over a serialized origin, in hex; null for none. */
export async function originKey(url) {
  let origin;
  try {
    origin = new URL(url).origin;
  } catch {
    return null;
  }
  if (origin === "null") return null;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(origin)));
  return Array.from(digest.subarray(0, 16), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * A document on the host of embedder `key`, or why not: only the frame page of a version whose frame checks its
 * embedder (NAMESPACE_VERSIONS; an older one admits any app, "*"), asked for by a page of that embedder (its Referer,
 * which the SDK's iframe sends as its page's origin). The frame's own check is the authority; this keeps the other
 * pages of the SDK's dist (the preview relay registers a service worker as it loads) and older frames out of another
 * embedder's storage partition.
 */
async function namespaceRefusal(req, env, key, path) {
  const frame = FRAME_PATH.exec(path);
  if (!frame || !env.NAMESPACE_VERSIONS?.trim() || !versionRange(env.NAMESPACE_VERSIONS)(frame[1])) {
    return new Response("not found\n", { status: 404, headers: { "Content-Type": "text/plain", "Cache-Control": "no-cache", ...ISOLATION } });
  }
  if ((await originKey(req.headers.get("Referer") ?? "")) !== key) {
    return new Response(`forbidden: this execution origin is the one of the embedder whose key is ${key}\n`, { status: 403, headers: { "Content-Type": "text/plain", "Cache-Control": "no-store", ...ISOLATION } });
  }
  return null;
}

/** A static asset, with its _headers; on an embedder's host revalidated each time (its check is per request). */
async function asset(req, env, key) {
  const r = await env.ASSETS.fetch(req);
  if (r.status === 404 || key === null) return r.status === 404 ? null : r;
  const h = new Headers(r.headers);
  h.set("Cache-Control", "no-cache");
  h.append("Vary", "Referer");
  return new Response(r.body, { status: r.status, statusText: r.statusText, headers: h });
}

export default {
  async fetch(req, env) {
    if (req.method !== "GET" && req.method !== "HEAD") {
      return new Response("method not allowed\n", { status: 405, headers: { Allow: "GET, HEAD", ...ISOLATION } });
    }
    let path, hostname;
    try {
      const u = new URL(req.url);
      path = decodeURIComponent(u.pathname);
      hostname = u.hostname;
    } catch {
      return new Response("bad request\n", { status: 400, headers: { "Content-Type": "text/plain", ...ISOLATION } });
    }
    // Documents come here first (run_worker_first): on an embedder's host, for that embedder only.
    if (DOCUMENT.test(path) && env.ASSETS) {
      const key = namespaceKeyOf(hostname);
      const refused = key === null ? null : await namespaceRefusal(req, env, key, path);
      if (refused) return refused;
      const a = await asset(req, env, key);
      if (a) return a;
    }
    const image = IMAGE_PATH.exec(path);
    if (image) {
      const [, version, name, rel] = image;
      // In R2 (R2_VERSIONS); what it has not got from GitHub, unless the version's upload is complete (its sentinel
      // is there): then R2 lacks only what does not exist, a 404 without spending a (rate-limited) GitHub request.
      const inR2 = versionRange(env.R2_VERSIONS)(version);
      const r2 = inR2 ? await fromR2(req, env, path) : null;
      if (r2) return r2;
      const complete = inR2 && (await env.BUCKET.head(`webpod/v${version}/images/${SENTINEL}`));
      const gh = complete ? null : await fromGitHub(req, path, version, name, rel);
      if (gh) return gh;
    }
    return new Response("not found\n", { status: 404, headers: { "Content-Type": "text/plain", "Cache-Control": "no-cache", ...ISOLATION } });
  },
};
