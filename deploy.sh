#!/bin/sh
# Deploys dist/ (build.sh): the images to the R2 bucket, then the Worker with dist/public as its static assets.
# Versions add up: older ones stay, for apps still on them. Images: dist/r2 (a version build.sh took from a
# directory), and every listed version R2_VERSIONS takes (r2-versions.mjs) whose images are not in the bucket yet (no
# $SENTINEL there), from its releases (release.sh); a version's sentinel is its last object uploaded, so an upload cut
# short is done again. The other versions' images the Worker serves from their GitHub releases (README "Images in R2").
# A version build.sh added (dist/new-version) goes into versions once it is deployed: commit that file.
# Usage: deploy.sh [--local] [<wrangler deploy options>...]   (npm run deploy; webpodexec.top: CLOUDFLARE_ENV=production)
#   --local: dist/r2 into the local R2 of `wrangler dev`, without deploying.
# Needs `npx wrangler login` (or CLOUDFLARE_API_TOKEN, which Workers Builds provides: its token needs R2 edit too).
set -eu
cd "$(dirname "$0")"
. ./release.sh
where=--remote
if [ "${1:-}" = --local ]; then where=--local; shift; fi
[ -f dist/public/_headers ] || { echo "run build.sh first (npm run build)" >&2; exit 1; }
new=$(cat dist/new-version 2> /dev/null || true)
# A deploy replaces the site with dist/public: every SDK version published from the oldest one listed on must be in it.
[ "$where" = --local ] || node check-versions.mjs versions $new
bucket=$(sed -n 's/^bucket_name = "\(.*\)"/\1/p' wrangler.toml | head -n 1)
# The object whose presence means a version's images are all in the bucket. The Worker reads it too (src/worker.js,
# SENTINEL): with it there, a file the bucket lacks is a 404, not asked of GitHub.
sentinel() { echo "webpod/v$1/images/${SENTINEL:-node-fast/boot/boot.json}"; }
ctype() {
  case "$1" in
    *.json) echo application/json ;;
    *) echo application/octet-stream ;;
  esac
}
upload() { # upload <dir> <version>: the objects under <dir> (keyed by their path there), the version's sentinel last
  s=$(sentinel "$2")
  (cd "$1" && find . -type f | sed 's|^\./||' | sort) | { grep -vx "$s" || true; [ -f "$1/$s" ] && echo "$s"; } | while read -r key; do
    echo "== r2 $bucket/$key ($(du -h "$1/$key" | cut -f1))"
    npx wrangler r2 object put "$bucket/$key" --file "$1/$key" --content-type "$(ctype "$key")" $where
  done
}
present() { npx wrangler r2 object get "$bucket/$(sentinel "$1")" --pipe $where > /dev/null 2>&1; }
[ -n "$new" ] && upload dist/r2 "$new"
[ "$where" = --local ] && exit 0
for v in $(node r2-versions.mjs versions); do
  [ "$v" = "$new" ] && continue
  present "$v" && continue
  echo "== v$v: images not in $bucket, from its releases"
  fetch "$v" > /dev/null
  # shellcheck disable=SC2046
  d=$(fetch "$v" $(images "$v" | sed "s/.*/webpod-image-&-$v.tar.zst/"))
  t=$(mktemp -d)
  for name in $(images "$v"); do
    mkdir -p "$t/webpod/v$v/images/$name"
    unzstd "$d/webpod-image-$name-$v.tar.zst" | tar -x -C "$t/webpod/v$v/images/$name"
    for raw in ram.img data.img; do [ -f "$t/webpod/v$v/images/$name/boot/$raw.wpz" ] && rm -f "$t/webpod/v$v/images/$name/boot/$raw"; done
  done
  upload "$t" "$v"
  rm -rf "$t"
done
npx wrangler deploy "$@"
if [ -n "$new" ] && ! grep -qx "$new" versions; then
  echo "$new" >> versions && echo "== added $new to versions: commit it"
fi
