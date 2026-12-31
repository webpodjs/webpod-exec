# webpod-exec

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/webpodjs/webpod-exec)

The site of `webpodexec.top`, for [webpod](https://github.com/webpodjs/webpod) (a Cloudflare Worker with static
assets and an R2 bucket). Paths in this document that are not in this repository (`docs/`, `packages/`, `scripts/`)
are webpod's.

The shared execution origin of webpod apps (`docs/deploy.md`, "Execution origin"): a pod booted with
`executionOrigin: "https://webpodexec.top/webpod/v<version>/sdk/exec-frame.html"` runs in a hidden, cross-origin
isolated frame of this site, away from the app's origin, its storage and its cookies. The site is a registrable
domain of its own, so it is another site than every app that embeds it.

Per SDK version, under `/webpod/v<version>/`:

| Path | What | Where |
|---|---|---|
| `sdk/` | `@webpodjs/sdk`'s `dist` (`exec-frame.html`, `exec/frame.js`), and `webpod-exec.json` (`{ "hosts": ["*"] }`) | static assets |
| `engine/` | the engine's runtime files (`guest/` and `agent/` are inside `webpod-guest.data`) | static assets |
| `fs-worker/`, `net-worker/`, `host-exec/` | the Workers' `dist`: Workers are same-origin with their page | static assets |
| `images/<name>/` | the built-in images with their boot snapshots (`root.erofs` is 175 MB, over the static assets' 25 MiB) | R2 `webpod-exec`, key = URL path, through the Worker (Range requests); versions outside `R2_VERSIONS` from their GitHub releases ("Images in R2") |

Every response has `Cross-Origin-Embedder-Policy: require-corp` and `Cross-Origin-Resource-Policy: cross-origin`,
and every static file `Document-Isolation-Policy: isolate-and-require-corp` (`headers.mjs`, for every version: the
plugin gives it from 0.5 on), with which Chromium isolates the frame under any page, one isolated by DIP rather than
COOP and COEP too (browsers without DIP ignore it); each version's frame page and Worker scripts get the Content Security Policy that version's `@webpodjs/vite-plugin`
gives an execution origin (`executionHeaders(path, ["*"])`, written into `_headers` by `headers.mjs`): so a
version's CSPs are the ones its SDK was tested with, and a later plugin never changes an older version's. One
exception, as for DIP: every version's frame page has `'wasm-unsafe-eval'` in its `script-src` (`frameCsp`; the plugin's
own from 0.5.0 on), without which Firefox refuses the compiled wasm modules host-exec's Workers share through it.

`hosts: ["*"]` (and `frame-ancestors *`) is safe here because browsers partition an embedded frame's storage by
the top-level site: every app that embeds the frame gets an empty, separate execution origin of its own.

The Worker (`src/worker.js`) only sees the paths that are not a static file: it serves `/webpod/v<version>/images/`
from R2 (single `bytes=` ranges, `ETag`, 304, 416), or from GitHub what R2 does not hold while a version's upload is
under way or for versions R2 does not hold ("Images in R2"), and
answers 404 otherwise, 405 to methods other than GET and HEAD. It also sees every document first (`/webpod/*.html`,
`.htm`, `.svg`, `.xml`, `.xhtml`: `run_worker_first`), which it hands to the static assets (`env.ASSETS`, with their `_headers`) but on
an embedder's host ("An execution origin per embedder").

## An execution origin per embedder

`https://<key>.webpodexec.top/webpod/v<version>/sdk/exec-frame.html` (the SDK's `NAMESPACED_EXECUTION_ORIGIN`, with
`{key}` for the key; webpod's `docs/deploy.md`, "An execution origin per embedder") is an execution origin of one
embedder: `<key>` is the first 16 bytes of SHA-256 over the embedding page's origin, in hex (32 digits, the SDK's
`executionKey`). Browsers key a frame's storage by its own origin and the top-level site, so pages that share a
top-level site (tabs on subdomains of one domain) get storage of their own there, which `hosts: ["*"]` alone does
not give them. The same files are served on every `<key>.webpodexec.top`, the bare host as before; on such a host:

- the frame (`sdk/exec-frame.html`) attaches only to the page whose key the host has (the SDK's own check, before it
  opens any storage);
- the Worker serves a document only if it is the frame page of a version in `NAMESPACE_VERSIONS` (`wrangler.toml`:
  the versions whose frame has that check; an older one admits any app, `"*"`; empty or unset: none), to a request whose `Referer` has an
  origin of the host's key (the SDK's iframe sends its page's origin, `referrerPolicy="origin"`), with
  `Cache-Control: no-cache` so that each load is checked; else 404 (another page, another version) or 403 (another
  embedder, no `Referer`). The other pages of the SDK's `dist` (`preview-relay.html` registers a service worker as it
  loads) thus never run in another embedder's partition;
- every other file is a static asset, as on the bare host.

`frame-ancestors *` stays: it checks every ancestor, and an embedder that is itself a frame has the page above it as
an ancestor too. `exec.webpod.top` has no such hosts (`*.exec.webpod.top` is outside Universal SSL).

## Versions served

webpodexec.top serves the latest minor line and the one before it: at 0.9.0, 0.8.0–0.8.2 and 0.9.0. Each minor
release drops the line before the previous one (0.8.0 dropped 0.6.x, 0.9.0 dropped 0.7.x, 0.10.0 drops 0.8.x). A
release candidate is listed only while it is validated, in place of the one before it, and goes once its release is
out. Patch releases of the two lines are added as they come out.

For an app on an SDK of a dropped line, the execution origin its pods use by default stops answering. With
`hostExec.node` and no `executionOrigin`, a pod runs in `https://webpodexec.top/webpod/v<version>/sdk/exec-frame.html`
(`Pod.defaultExecutionOrigin`), so its boot then fails with `ENGINE_UNAVAILABLE` (the frame does not answer). Such an
app needs one of:

- an execution origin of its own, given as `executionOrigin`: this repository deployed with its version listed (the
  Deploy to Cloudflare button above);
- `executionOrigin: false`, which runs the pod in the app's page, for code it trusts;
- an SDK of a line served here.

Apps that give their own `executionOrigin` are not affected.

At a minor release X.Y.0 (webpod's `docs/contributing/release.md`, step 7):

1. `versions` gets X.Y.0, and loses the line X.(Y-2) and every release candidate.
2. `R2_VERSIONS` becomes `>=X.(Y-1).0`, in `[vars]` and in `[env.production.vars]`.
3. Once the deploy serves X.Y.0 (its frame and its images), the dropped versions' images go from R2.
   `CLOUDFLARE_ENV=production sh prune.sh <version>...` lists them, then `sh prune.sh --yes <version>...` deletes them
   ("Images in R2"). `git log -p versions` shows every version the site listed.

## Set up (once)

- **Domain**: the `webpodexec.top` zone in the same Cloudflare account (`wrangler.toml`'s `[env.production]`: a
  custom domain route).
- **R2**: `npx wrangler r2 bucket create webpod-exec` (the Deploy to Cloudflare button makes one).
- **An execution origin per embedder**: a proxied wildcard DNS record `*` in the `webpodexec.top` zone (`AAAA 100::`,
  the Worker answers) for the route `*.webpodexec.top/*` of `[env.production]`; Universal SSL covers
  `*.webpodexec.top`. A deploy of your own does the same on its domain (`<key>.<domain>`: the Worker takes any host
  whose first label is 32 hex digits for a key).
- **Routes**: after a change to `[env.production]`'s `routes`, apply them with
  `CLOUDFLARE_ENV=production npx wrangler triggers deploy`, from an account that can edit the zone's Workers routes:
  the Workers Builds deploy did not apply the `*.webpodexec.top/*` route (the key hosts answered 522 until it was
  applied by hand). It also sets the Worker's preview URLs as `wrangler.toml` says (`preview_urls = true` in
  `[env.production]`, without which they follow `workers_dev = false` and go off); check they are still on.

`wrangler.toml`'s top level deploys anywhere (workers.dev); `[env.production]` is webpodexec.top's. A deploy of your
own (the Deploy to Cloudflare button) serves every listed version on workers.dev, or a domain you add to the Worker;
apps use it with `executionOrigin: "https://<its host>/webpod/v<version>/sdk/exec-frame.html"`. It should be a site
of its own (a registrable domain), not one of the apps that embed it.

### exec.webpod.top

The production Worker also answers on `exec.webpod.top` (a second Custom Domain, in the webpod.top zone): the same
files, for WebCode (on `webpod.top`) to offer as an option, off by default. There the execution origin is on the app's
own site, so a browser that limits the storage of frames of another site (Safari's quota for a third-party frame)
gives the pods the app's storage; the cost is weaker isolation, as the pod's code is then same-site with WebCode
(WebCode warns about it when it is turned on). The headers are the same as on webpodexec.top: static assets answer
every host alike, and `frame-ancestors *` already lets webpod.top embed the frame (narrowing it to webpod.top there
would need the Worker in front of the assets, for no gain: an embedding by another site gets storage of its own).

## Releases

A version's files come from its releases, downloaded from GitHub without a login (`release.sh`; cached in
`~/.cache/webpod/releases/v<version>`, `WEBPOD_RELEASE_CACHE`), each file checked against its release's
`SHA256SUMS`:

| Assets | Release |
|---|---|
| `webpod-engine-qemu-wasm-<v>.tar.zst`, `webpodjs-{sdk,fs-worker,net-worker,host-exec,vite-plugin}-<v>.tgz` | [webpodjs/webpod](https://github.com/webpodjs/webpod/releases) `v<v>` |
| `webpod-image-<name>-<v>.tar.zst`, `webpod-npm-tree-<v>.bin` | [webpodjs/webpod-images](https://github.com/webpodjs/webpod-images/releases) `v<v>` (up to 0.3.2: webpodjs/webpod's) |

The release needs `webpodjs-host-exec-<version>.tgz` for pods to run host processes there, and
`webpod-npm-tree-<version>.bin` for npm (served as `host-exec/tree.bin`, the frame's default `hostExec.tree`);
releases from 0.2.0 have both. Where the version's SDK reads one (0.5 on), the tree's gzip copy goes next to it as
`host-exec/tree.bin.gz` (`gzip.mjs`: gzip with the tree's size in its header; 4 MB of 17), which the SDK fetches
first, and so does the engine's guest package's, `engine/webpod-guest.data.gz` (in the engine's release from 0.5): CDNs
do not compress `application/octet-stream`. Both are served as they are: check that a deploy sends no
`Content-Encoding` for them (`curl -sI .../host-exec/tree.bin.gz`), or the SDK fetches the files themselves again. Unpacking uses `zstd`, or node's zlib (22.15 on) where there is none.

## Images in R2

R2 holds the images of the versions `R2_VERSIONS` names (`wrangler.toml`'s `[vars]`, `[env.production.vars]`:
comparators such as `>=0.3.0` or `>=0.3.0 <1.0.0`; unset, every version). The Worker serves the other versions'
images from their GitHub releases, and also any image file R2 has not got while a version's upload is still under way
(its sentinel, `webpod/v<version>/images/node-fast/boot/boot.json`, not in R2 yet: "Cloudflare Workers Builds"). Once
the sentinel is there, a file R2 has not got does not exist: the answer is 404, without asking GitHub, so the optional
files pods probe (`root.erofs.prefetch.json`, a missing variant's `boot-<ram>m/boot.json`) do not spend GitHub's
rate limit or get a 502 from it.

- **Assets**: each file of an image is a release asset of its own, `webpod-image-<name>-<version>--<path>` with the
  path's slashes as `--` (`webpod-image-node-fast-0.2.7--root.erofs`, `...--boot--ram.img.wpz`), listed in the
  release's `SHA256SUMS`. webpod-images' `release.sh` uploads them with each release, and its `files.sh` adds them
  to a release that has only the images' `.tar.zst`. Releases from 0.3.3 on are webpodjs/webpod-images', older ones
  webpodjs/webpod's; the Worker looks in that order, as `release.sh` here does.
- **Proxy**: the Worker asks the release for the asset, and follows its redirect only to GitHub's asset hosts
  (`release-assets.githubusercontent.com`, `objects.githubusercontent.com`). It passes the client's `Range`,
  `If-None-Match` and `If-Modified-Since` on (206, 304 and 416 pass through), and answers with this site's
  headers: COEP and CORP (GitHub sends no CORS or CORP headers, and the FS Worker reads the images from this origin),
  the content type, and a year's `Cache-Control`. It proxies nothing but these asset names of these two releases.
  When GitHub fails (rate limits, 5xx) or redirects elsewhere, the answer is 502, with `x-webpod-error` saying why
  (so only for versions out of `R2_VERSIONS`, or one whose upload is under way).
- **Deploying**: `deploy.sh` uploads only the versions `R2_VERSIONS` takes (`r2-versions.mjs` lists them).
  `npm run prune-r2` (`prune.sh`) lists the R2 objects of the versions it leaves out, from their releases' file
  assets, and `npm run prune-r2 -- --yes` deletes them. A version whose releases have no file assets yet keeps
  its images in R2, so it does not stop being served.
- **Pruning versions no longer served** ("Versions served"): `prune.sh <version>...` does the same for the versions
  given, which `versions` no longer lists (a dropped line, release candidates). Their keys come from their releases'
  file assets. Where there are none (0.3.x), they come from their images' archives, listed as they stream by (about
  300 MB a version) and the listing kept in the release cache. It refuses a version whose images the site still serves
  from R2.

webpodexec.top keeps the images of the versions it serves in R2 (`R2_VERSIONS = ">=0.8.0"`: its oldest line on).

## Cloudflare Workers Builds

The repository deploys itself on Cloudflare (Workers & Pages, the Worker, Settings, Build), connected to
`webpodjs/webpod-exec`:

| Setting | Value |
|---|---|
| Build command | `npm run build` (`build.sh`: every version in `versions`, from its releases) |
| Deploy command | `npm run deploy` (`deploy.sh`: `check-versions.mjs`, the images of versions not in R2 yet, then `wrangler deploy`) |
| Root directory | `/` |
| Build variables | `CLOUDFLARE_ENV=production` (webpodexec.top's; not for a deploy of your own) |
| Production branch | `main` |

The build's API token must be able to write to R2 (Workers R2 Storage: Edit) for `deploy.sh`'s uploads. The Deploy to
Cloudflare button takes the same commands from `package.json`, and makes the bucket.

`deploy.sh` uploads a version's images (`root.erofs` is 175 MB) once: it checks for each listed version's
`webpod/v<version>/images/node-fast/boot/boot.json` in the bucket (the last object of a version it uploads, so an
upload cut short is done again), and uploads the images of a version without it from its webpod-images release.

## Deploy a version

Once the version's releases are out (webpodjs/webpod's `v<version>` and webpodjs/webpod-images' `v<version>`): add it
to `versions` and push to `main`; Workers Builds rebuilds the site and deploys it, the new version's images first. A
deploy replaces the whole set of static assets, so every version of the lines served stays listed ("Versions
served"). `deploy.sh` refuses a `versions` that lacks a published version (`check-versions.mjs`: every SDK version on
npm from the oldest one listed on), so a line can only go from the start of the list.

`build.sh` fails when a listed version's releases lack any of its assets: the engine, the npm packages, npm's tree or
the images. So a build cannot deploy a version whose webpod-images release is not out yet, which would leave it
without npm or images. The pull request's CI build waits up to 45 minutes for the releases (`WEBPOD_RELEASE_WAIT`, in
seconds), so a pull request opened at the release goes green once they are out. Workers Builds' check does not wait.
It builds every push to a branch, not only to a pull request, and a commit keeps that check. So push a version's
branch only once its releases are out, or push again to rerun the check. CI also runs `check-versions.mjs` on the list.

**Deploy the execution origin before publishing the SDK** whose default it is: until its files are live, a pod that
boots there fails with `ENGINE_UNAVAILABLE` (the frame does not answer), which is safe, but every app on that SDK
fails (`docs/release.md`; the same goes for `webpodsandbox.top`'s relay, webpodjs/webpod-sandbox).

By hand, from a directory with the version's assets (webpod's `scripts/release/build-assets.sh` output and
webpod-images' `release.sh` output together; rename one of the two `SHA256SUMS`, e.g. `SHA256SUMS.images`: every
`SHA256SUMS*` there is checked):

```sh
npm install
npx wrangler login # or CLOUDFLARE_API_TOKEN
sh build.sh 0.3.3 /path/to/release-assets   # every listed version from its releases, 0.3.3 (images too) from the directory
CLOUDFLARE_ENV=production sh deploy.sh       # 0.3.3's images to R2, wrangler deploy; then adds 0.3.3 to versions: commit it
```

## Local check

```sh
npm test # R2 paths, ranges, headers, _headers (headers.mjs)
sh build.sh <version> /path/to/release-assets && sh deploy.sh --local # dist/, and the images into wrangler dev's local R2
npx wrangler dev --port 8790
```

then an app on another site (`http://127.0.0.1:<port>`, cross-origin isolated) booting
`Pod.boot({ executionOrigin: "http://localhost:8790/webpod/v<version>/sdk/exec-frame.html", engine: { manifestUrl:
"/webpod/v<version>/engine/engine-manifest.json", fs: { url: "/webpod/v<version>/fs-worker/worker.js", init: {
imageUrl: "/webpod/v<version>/images/base/root.erofs", manifestUrl: "/webpod/v<version>/images/base/root.erofs.wpim",
… } } } })`. Checked that way with develop's SDK, the 0.1.3 engine and base image (as `0.0.0-t92`): the pod boots in
the frame and runs `sh` in Chromium, Firefox and WebKit.
