#!/usr/bin/env bash
set -euo pipefail

version="${1:?usage: update-tap.sh <version> [--dry-run]}"
dry=0
[ "${2:-}" = --dry-run ] && dry=1
here="$(cd "$(dirname "$0")" && pwd)"
root="$(git -C "$here" rev-parse --show-toplevel)"
. "$root/scripts/lib/releases.sh"
tap="ardia-browser/homebrew-tap"
dist="${RELEASE_DIST:-$root/dist/$version}"
die() { echo "error: $*" >&2; exit 1; }

case "$(channel_of "$version")" in
  stable) cask="Casks/ardia.rb" ;;
  nightly) cask="Casks/ardia@nightly.rb" ;;
esac

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{ print $1 }'
  else
    shasum -a 256 "$1" | awk '{ print $1 }'
  fi
}
dmg_digest() {
  local arch="$1" name dir local_sum published
  name="$(mac_asset_stem "$version" "$arch").dmg"
  if [ -n "${RELEASE_DIST:-}" ] && [ "$(mac_arch)" = "$arch" ]; then
    dir="$RELEASE_DIST"
  else
    dir="$root/dist/$version$(mac_arch_suffix "$arch")"
  fi
  local_sum=""
  [ -f "$dir/$name" ] && local_sum="$(sha256_file "$dir/$name")"
  published="$(awk -v name="$name" '$1 == name { print $2 }' <<<"$assets")"
  published="${published#sha256:}"
  [ -z "$published" ] || [ -z "$local_sum" ] || [ "$published" = "$local_sum" ] \
    || die "the published $name ($published) isn't $dir/$name ($local_sum)"
  if [ -n "$published" ]; then
    echo "$published"
  elif [ "$dry" = 1 ]; then
    echo "$local_sum"
  fi
}
if ! assets="$(gh release view "v$version" -R "$REPO" --json assets -q '.assets[] | .name + " " + .digest' 2>&1)"; then
  case "$assets" in
    *"release not found"*) assets="" ;;
    *) die "couldn't read v$version's assets: $assets" ;;
  esac
fi
arm_sum="$(dmg_digest arm64)"
[ -n "$arm_sum" ] || [ "$dry" = 1 ] || die "v$version's release has no Ardia-$version.dmg yet: publish it first"
[ -n "$arm_sum" ] || die "no Ardia-$version.dmg on v$version's release or in $dist"
intel_sum="$(dmg_digest x86_64)"

work="$(mktemp -d "${TMPDIR:-/tmp}/ac-tap.XXXXXX")"
trap 'rm -rf "$work"' EXIT
git clone -q --depth 1 "https://github.com/$tap.git" "$work/tap"
file="$work/tap/$cask"
[ -f "$file" ] || die "$tap has no $cask"
current="$(sed -n 's/^  version "\(.*\)"$/\1/p' "$file")"
[ -n "$current" ] || die "can't read the version in $tap's $cask"
[ "$(printf '%s\n%s\n' "$current" "$version" | sort -V | tail -1)" = "$version" ] \
  || die "$tap's $cask is at $current, newer than $version"
head -1 "$file" | grep -qx "cask \"$(basename "$cask" .rb)\" do" || die "$tap's $cask doesn't open with its cask line"
grep -q '^  url ' "$file" || die "can't find the url in $tap's $cask"
grep -q '^  depends_on macos: ' "$file" || die "can't find depends_on macos in $tap's $cask"

stanzas="$work/stanzas.rb"
if [ -n "$intel_sum" ]; then
  arm_only=0
  cat > "$stanzas" <<EOF
  arch arm: "", intel: "-x86_64"

  version "$version"
  sha256 arm:   "$arm_sum",
         intel: "$intel_sum"

  url "https://github.com/$REPO/releases/download/v#{version}/Ardia-#{version}#{arch}.dmg"
EOF
else
  arm_only=1
  cat > "$stanzas" <<EOF
  version "$version"
  sha256 "$arm_sum"

  url "https://github.com/$REPO/releases/download/v#{version}/Ardia-#{version}.dmg"
EOF
fi
awk -v stanzas="$stanzas" -v arm_only="$arm_only" '
  NR == 1 { print; while ((getline line < stanzas) > 0) print line; skipping = 1; next }
  skipping { if ($0 ~ /^  url /) skipping = 0; next }
  /^  depends_on arch: / { next }
  /^  depends_on macos: / && arm_only == 1 { print "  depends_on arch: :arm64" }
  { print }
' "$file" > "$file.tmp"
mv "$file.tmp" "$file"
if git -C "$work/tap" diff --quiet -- "$cask"; then
  echo "PASS  $tap's $cask is already $version"
  exit 0
fi
grep -qx "  version \"$version\"" "$file" || die "couldn't set the version in $tap's $cask"
git -C "$work/tap" --no-pager diff -- "$cask"
if [ "$dry" = 1 ]; then
  echo "dry run: $tap not pushed"
  exit 0
fi
git -C "$work/tap" commit -q -m "$(basename "$cask" .rb) $version" -- "$cask"
git -C "$work/tap" push -q origin HEAD:main
echo "PASS  $tap's $cask is $version (Apple Silicon sha256 $arm_sum${intel_sum:+, Intel sha256 $intel_sum})"
