# Sourced by build.sh and deploy.sh: a version's release assets, downloaded from GitHub (no login: the repositories
# are public) and cached in ${WEBPOD_RELEASE_CACHE:-~/.cache/webpod/releases}/v<version>. A version's engine and npm
# packages are webpodjs/webpod's release v<version>; its images (webpod-image-<name>-<version>.tar.zst) and npm's
# tree for host processes (webpod-npm-tree-<version>.bin) webpodjs/webpod-images' release v<version>, or, up to
# 0.3.2, webpodjs/webpod's. Every file is checked against the SHA256SUMS of the release it comes from.
# WEBPOD_RELEASES: other base URLs to take the releases from (space-separated, each with /v<version>/<asset> under it).
cache=${WEBPOD_RELEASE_CACHE:-$HOME/.cache/webpod/releases}
releases=${WEBPOD_RELEASES:-https://github.com/webpodjs/webpod/releases/download https://github.com/webpodjs/webpod-images/releases/download}
is_version() { echo "$1" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$'; }
# unzstd <file>: its content, by zstd or by node's zlib (22.15 on) where there is no zstd.
unzstd() {
  if command -v zstd > /dev/null; then zstd -q -dc "$1"; return; fi
  node -e 'const z = require("node:zlib"); if (!z.createZstdDecompress) { console.error("needs zstd, or node 22.15 or later"); process.exit(1); }
    require("node:fs").createReadStream(process.argv[1]).pipe(z.createZstdDecompress()).pipe(process.stdout)' "$1"
}
sha_check() { # sha_check <dir> <sums file>: the files of <dir> that <sums file> lists
  (cd "$1" && { shasum -a 256 -c --ignore-missing "$2" 2> /dev/null || sha256sum -c --ignore-missing "$2"; } > /dev/null) || { echo "$1: $2 does not match" >&2; exit 1; }
}
# fetch <version> <asset>...: downloads each asset into the version's cache directory (unless there already), from the
# first release that has it, and checks it; an asset no release has is left out. Prints the directory.
fetch() {
  v=$1; shift
  d=$cache/v$v
  mkdir -p "$d"
  # Each release's SHA256SUMS, once: SHA256SUMS.1 (webpodjs/webpod), SHA256SUMS.2 (webpodjs/webpod-images), ...
  n=0
  for base in $releases; do
    n=$((n + 1))
    [ -s "$d/SHA256SUMS.$n" ] || curl -fsSL "$base/v$v/SHA256SUMS" -o "$d/SHA256SUMS.$n" 2> /dev/null || rm -f "$d/SHA256SUMS.$n"
  done
  for a in "$@"; do
    [ -f "$d/$a" ] && continue
    n=0
    for base in $releases; do
      n=$((n + 1))
      grep -qs " $a\$" "$d/SHA256SUMS.$n" || continue
      echo "== $base/v$v/$a" >&2
      curl -fsSL --retry 3 "$base/v$v/$a" -o "$d/$a.part" && mv "$d/$a.part" "$d/$a"
      grep " $a\$" "$d/SHA256SUMS.$n" > "$d/.sum"
      sha_check "$d" .sum
      rm -f "$d/.sum"
      break
    done
  done
  echo "$d"
}
# images <version>: the names of the version's images (from its releases' SHA256SUMS; fetch first)
images() { cat "$cache/v$1"/SHA256SUMS* 2> /dev/null | sed -n "s/.* webpod-image-\(.*\)-$1\.tar\.zst\$/\1/p" | sort -u; }
