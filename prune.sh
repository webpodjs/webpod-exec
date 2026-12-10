#!/bin/sh
# Removes images from the R2 bucket.
# - Without versions: those of the listed versions R2_VERSIONS leaves out (r2-versions.mjs --out), which the Worker
#   serves from their GitHub releases' file assets instead (README "Images in R2"). A version whose releases have no
#   file assets yet is left as it is (webpod-images' files.sh adds them), so that nothing stops being served.
# - With versions: those, which the site no longer serves (README "Versions served": a line a minor release dropped,
#   release candidates once their release is out); one it still serves from R2 (listed, and in R2_VERSIONS) is refused.
#   Their keys come from their releases' file assets, or else from their images' archives (listed as they stream by,
#   not kept: about 300 MB a version for 0.3.x).
# Usage: prune.sh [--yes] [<version>...]   (npm run prune-r2 [-- --yes <version>...]; webpodexec.top:
# CLOUDFLARE_ENV=production). Without --yes it only says what it would delete. Needs `npx wrangler login` (or
# CLOUDFLARE_API_TOKEN with R2 edit).
set -eu
cd "$(dirname "$0")"
. ./release.sh
yes=
if [ "${1:-}" = --yes ]; then yes=1; shift; fi
bucket=$(sed -n 's/^bucket_name = "\(.*\)"/\1/p' wrangler.toml | head -n 1)
wrangler=./node_modules/.bin/wrangler
[ -x "$wrangler" ] || wrangler="npx wrangler"
explicit=$#
if [ "$explicit" -eq 0 ]; then
  # shellcheck disable=SC2046
  set -- $(node r2-versions.mjs --out versions)
else
  for v in "$@"; do
    is_version "$v" || { echo "not a version: $v" >&2; exit 2; }
    if node r2-versions.mjs versions | grep -qx "$v"; then
      echo "v$v: the site still serves its images from $bucket (versions lists it, R2_VERSIONS takes it): not pruned" >&2
      exit 1
    fi
  done
fi
# listing <version> <image>: the files of the image's archive, as they stream by from its release (the list kept in
# the version's cache directory)
listing() {
  a=webpod-image-$2-$1.tar.zst
  l=$cache/v$1/$a.files
  [ -s "$l" ] && { cat "$l"; return; }
  n=0
  for base in $releases; do
    n=$((n + 1))
    grep -qs " $a\$" "$cache/v$1/SHA256SUMS.$n" || continue
    curl -fsSL --retry 3 "$base/v$1/$a" | {
      if command -v zstd > /dev/null; then zstd -q -dc; else node -e 'process.stdin.pipe(require("node:zlib").createZstdDecompress()).pipe(process.stdout)'; fi
    } | tar -tf - | sed 's|^\./||' | grep -v '/$' | grep -v '^$' > "$l.part" && mv "$l.part" "$l" && cat "$l"
    return
  done
}
for v in "$@"; do
  d=$(fetch "$v")
  # Keys from the releases' file assets (webpod-image-<name>-<version>--<path, / as -->)...
  keys=$(cat "$d"/SHA256SUMS* 2> /dev/null | sed -n "s/.* \(webpod-image-.*-$v--.*\)\$/\1/p" | sort -u | while read -r a; do
    rest=${a#webpod-image-}
    name=${rest%%-$v--*}
    echo "webpod/v$v/images/$name/$(echo "${rest#"$name-$v--"}" | sed 's|--|/|g')"
  done)
  if [ -z "$keys" ] && [ "$explicit" -eq 0 ]; then
    echo "== v$v: no file assets in its releases yet (webpod-images' files.sh $v): its images stay in $bucket"
    continue
  fi
  # ...or, for a version the site no longer serves, from its images' archives.
  if [ -z "$keys" ]; then
    keys=$(for name in $(images "$v"); do
      files=$(listing "$v" "$name")
      # (as deploy.sh uploads them: no raw boot/ram.img or data.img next to its .wpz)
      for raw in ram.img data.img; do
        if echo "$files" | grep -qx "boot/$raw.wpz"; then files=$(echo "$files" | grep -vx "boot/$raw" || true); fi
      done
      echo "$files" | sed "s|^|webpod/v$v/images/$name/|"
    done)
  fi
  if [ -z "$keys" ]; then
    echo "== v$v: no images in its releases: nothing to prune"
    continue
  fi
  echo "== v$v: $(echo "$keys" | wc -l | tr -d ' ') objects$([ -n "$yes" ] || echo ' (dry run: --yes deletes them)')"
  if [ -z "$yes" ]; then
    echo "$keys" | sed 's/^/   /'
  else
    # (8 at a time; a key that failed is said, and a run again deletes what is left)
    echo "$keys" | xargs -P 8 -I % sh -c "$wrangler r2 object delete '$bucket/%' --remote > /dev/null 2>&1 || echo '   failed: %' >&2"
  fi
done
