#!/bin/sh
# Removes from the R2 bucket the images of the listed versions R2_VERSIONS leaves out (r2-versions.mjs --out), which
# the Worker serves from their GitHub releases' file assets instead (README "Images in R2"). Their keys are those
# assets' (webpod-image-<name>-<version>--<path, / as -->), from the releases' SHA256SUMS: a version whose releases have
# no file assets yet is left as it is (webpod-images' files.sh adds them), so that nothing stops being served.
# Usage: prune.sh [--yes]   (npm run prune-r2; webpodexec.top: CLOUDFLARE_ENV=production). Without --yes it only says
# what it would delete. Needs `npx wrangler login` (or CLOUDFLARE_API_TOKEN with R2 edit).
set -eu
cd "$(dirname "$0")"
. ./release.sh
yes=
[ "${1:-}" = --yes ] && yes=1
bucket=$(sed -n 's/^bucket_name = "\(.*\)"/\1/p' wrangler.toml | head -n 1)
for v in $(node r2-versions.mjs --out versions); do
  d=$(fetch "$v")
  assets=$(cat "$d"/SHA256SUMS* 2> /dev/null | sed -n "s/.* \(webpod-image-.*-$v--.*\)\$/\1/p" | sort -u)
  if [ -z "$assets" ]; then
    echo "== v$v: no file assets in its releases yet (webpod-images' files.sh $v): its images stay in $bucket"
    continue
  fi
  echo "== v$v: $(echo "$assets" | wc -l | tr -d ' ') objects$([ -n "$yes" ] || echo ' (dry run: --yes deletes them)')"
  echo "$assets" | while read -r a; do
    rest=${a#webpod-image-}
    name=${rest%%-$v--*}
    rel=$(echo "${rest#"$name-$v--"}" | sed 's|--|/|g')
    key="webpod/v$v/images/$name/$rel"
    if [ -n "$yes" ]; then npx wrangler r2 object delete "$bucket/$key" --remote; else echo "   $key"; fi
  done
done
