#!/bin/sh
# Builds dist/, the files of webpodexec.top: the shared execution origin of webpod apps (webpod's docs/deploy.md,
# "Execution origin"), one directory per SDK version:
#   dist/public/webpod/v<version>/sdk/          @webpodjs/sdk's dist (exec-frame.html), and webpod-exec.json
#   dist/public/webpod/v<version>/engine/       the engine (its runtime files: guest/ and agent/ are in webpod-guest.data)
#   dist/public/webpod/v<version>/fs-worker/, net-worker/, host-exec/   the Workers (same-origin with the frame);
#                                               host-exec/tree.bin: npm's read-only tree (webpod-npm-tree-<version>.bin),
#                                               and tree.bin.gz, its gzip copy (gzip.mjs), where that version's SDK reads it
#   dist/r2/webpod/v<version>/images/<name>/    with <version> <assets dir>: that version's images with their boot
#                                               snapshots, R2 objects (root.erofs is 175 MB) that deploy.sh uploads
#   dist/public/_headers                        each version's headers, from its @webpodjs/vite-plugin (headers.mjs)
# Every version in `versions` is rebuilt from its releases (a deploy replaces the whole set of static assets; images go
# to R2, deploy.sh); with <version> <release assets dir>, also that one from the directory (a version not released yet).
# Usage: build.sh [<version> <release assets dir>]   (npm run build: the versions listed)
#   <release assets dir>: webpod's scripts/release/build-assets.sh output and webpod-images' release.sh output together
#   (the engine, the npm packages, the images and npm's tree, with their SHA256SUMS), or both releases downloaded there.
# Releases: release.sh (downloaded from GitHub, cached in ${WEBPOD_RELEASE_CACHE:-~/.cache/webpod/releases}). A listed
# version's two releases must have every asset above and its images; a version not released yet fails the build,
# after waiting WEBPOD_RELEASE_WAIT seconds for its releases (default 0; CI waits, so that a pull request opened at
# the release goes green once its releases are out).
set -eu
here=$(cd "$(dirname "$0")" && pwd)
. "$here/release.sh"
new=${1:-}
new=${new#v}
newdir=${2:-}
out=$here/dist
rm -rf "$out"
mkdir -p "$out/public" "$out/r2" "$out/plugins"
assets() { # assets <version>: the release assets this site needs, but the images
  echo "webpod-engine-qemu-wasm-$1.tar.zst webpodjs-sdk-$1.tgz webpodjs-fs-worker-$1.tgz webpodjs-net-worker-$1.tgz" \
    "webpodjs-host-exec-$1.tgz webpodjs-vite-plugin-$1.tgz webpod-npm-tree-$1.bin"
}
unpack() { # unpack <tgz> <dir>: the npm package's dist
  t=$(mktemp -d)
  tar -xzf "$1" -C "$t"
  mkdir -p "$2"
  cp -R "$t/package/dist/." "$2/"
  rm -rf "$t"
}
put() { # put <version> <assets dir> <images: 0|1>
  v=$1; d=$2; b=$out/public/webpod/v$v
  [ -f "$d/webpodjs-sdk-$v.tgz" ] || { echo "no webpodjs-sdk-$v.tgz in $d" >&2; exit 1; }
  [ -f "$d/webpodjs-host-exec-$v.tgz" ] || echo "warning: no webpodjs-host-exec-$v.tgz in $d (releases from 0.2.0 have it): pods there cannot run host processes" >&2
  mkdir -p "$b/engine"
  unzstd "$d/webpod-engine-qemu-wasm-$v.tar.zst" | tar -x -C "$b/engine"
  rm -rf "$b/engine/guest" "$b/engine/agent"
  unpack "$d/webpodjs-sdk-$v.tgz" "$b/sdk"
  [ -f "$b/sdk/exec-frame.html" ] || { echo "@webpodjs/sdk $v has no exec-frame.html (execution origins need 0.2.0 or later)" >&2; exit 1; }
  for p in fs-worker net-worker host-exec; do
    if [ -f "$d/webpodjs-$p-$v.tgz" ]; then unpack "$d/webpodjs-$p-$v.tgz" "$b/$p"; fi
  done
  # npm's tree for host processes (hostExec.tree's default in the frame: ../host-exec/tree.bin).
  if [ -f "$d/webpod-npm-tree-$v.bin" ] && [ -d "$b/host-exec" ]; then
    cp "$d/webpod-npm-tree-$v.bin" "$b/host-exec/tree.bin"
    # Its gzip copy, which the SDK fetches first from 0.5 on (a quarter of its size: CDNs do not compress octet-stream).
    if [ -f "$b/sdk/host-exec/gzip.js" ]; then node "$here/gzip.mjs" "$b/host-exec/tree.bin"; fi
  elif [ -d "$b/host-exec" ]; then echo "warning: no webpod-npm-tree-$v.bin in $d: host processes there have no npm" >&2; fi
  unpack "$d/webpodjs-vite-plugin-$v.tgz" "$out/plugins/v$v"
  # Any app may embed it: browsers partition the frame's storage by the embedding site (docs/deploy.md).
  printf '{ "hosts": ["*"] }\n' > "$b/sdk/webpod-exec.json"
  find "$b" \( -name '*.map' -o -name '*.d.ts' \) -delete
  [ "$3" = 1 ] || return 0
  for img in "$d"/webpod-image-*-"$v".tar.zst; do
    [ -e "$img" ] || continue
    name=$(basename "$img" | sed "s/^webpod-image-//; s/-$v\.tar\.zst$//")
    mkdir -p "$out/r2/webpod/v$v/images/$name"
    unzstd "$img" | tar -x -C "$out/r2/webpod/v$v/images/$name"
    # The raw boot memory and data disk: the packed .wpz is what pods read.
    for raw in ram.img data.img; do
      if [ -f "$out/r2/webpod/v$v/images/$name/boot/$raw.wpz" ]; then rm -f "$out/r2/webpod/v$v/images/$name/boot/$raw"; fi
    done
  done
}
released() { # released <version>: waits for (WEBPOD_RELEASE_WAIT), or fails without, every asset and image of its releases
  v=$1
  deadline=$(($(date +%s) + ${WEBPOD_RELEASE_WAIT:-0}))
  while :; do
    # (each release's SHA256SUMS, asked again while it is not there)
    fetch "$v" > /dev/null
    lacks=""
    for a in $(assets "$v"); do grep -qs " $a\$" "$cache/v$v"/SHA256SUMS.* || lacks="$lacks $a"; done
    [ -n "$(images "$v")" ] || lacks="$lacks webpod-image-<name>-$v.tar.zst"
    [ -z "$lacks" ] && return 0
    [ "$(date +%s)" -lt "$deadline" ] || break
    echo "== v$v: waiting for its releases, which lack$lacks" >&2
    sleep 60
  done
  echo "v$v: its releases (webpodjs/webpod's and webpodjs/webpod-images' v$v) lack$lacks: a version is listed once both are out (README \"Deploy a version\")" >&2
  exit 1
}
versions=""
for v in $(grep -v '^#' "$here/versions"); do
  is_version "$v" || { echo "versions: not a version: $v" >&2; exit 1; }
  [ "$v" = "$new" ] && continue
  released "$v"
  # shellcheck disable=SC2046
  put "$v" "$(fetch "$v" $(assets "$v"))" 0
  versions="$versions $v"
done
if [ -n "$new" ]; then
  is_version "$new" || { echo "not a version: $new" >&2; exit 1; }
  [ -d "$newdir" ] || { echo "usage: build.sh [<version> <release assets dir>]" >&2; exit 1; }
  newdir=$(cd "$newdir" && pwd)
  for s in "$newdir"/SHA256SUMS*; do [ -f "$s" ] && sha_check "$newdir" "$(basename "$s")"; done
  put "$new" "$newdir" 1
  versions="$versions $new"
  echo "$new" > "$out/new-version"
fi
# shellcheck disable=SC2086
node "$here/headers.mjs" "$out" $versions > "$out/public/_headers"
echo "== dist/public: $(find "$out/public" -type f | wc -l | tr -d ' ') files, $(du -sh "$out/public" | cut -f1); dist/r2: $(find "$out/r2" -type f | wc -l | tr -d ' ') objects; versions$versions"
