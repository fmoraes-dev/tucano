#!/usr/bin/env bash
# Assemble release/<tag>-fmoraes in ./work: the newest official release, every branch listed in
# `topics` (in order), and one CI commit that drops upstream's workflows and records what went in.
# Outputs (key=value, to $GITHUB_OUTPUT in Actions); pushes nothing:
#   build=true    a new version: gate it, then push branch + tag (version, branch, sha)
#   publish=true  publish the image of version/sha (after the gate, or for a tag left without one)
#   both false    the newest v<X.Y.Z>-fmoraes.N tag already has this exact record and its image
set -euo pipefail
repo=${GITHUB_REPOSITORY:-fmoraes-dev/tucano}
up=eduwxyz/tucano
out=${GITHUB_OUTPUT:-/dev/stdout}
mapfile -t topics < <(grep -Ev '^\s*(#|$)' "$(dirname "$0")/topics")
fail() { echo "::error::$*" >&2; exit 1; }

# 200: the image exists, 404: it does not; anything else stops the run rather than guess.
published() {
  local token code
  token=$(curl -fsS "https://ghcr.io/token?scope=repository:$repo:pull" | jq -er .token) || fail "no ghcr token to check $1"
  code=$(curl -sS -o /dev/null -w '%{http_code}' -I -H "Authorization: Bearer $token" \
    -H 'Accept: application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json' \
    "https://ghcr.io/v2/$repo/manifests/$1") || true
  case $code in 200) return 0 ;; 404) return 1 ;; *) fail "ghcr answered '$code' for $repo:$1" ;; esac
}

tag=$(gh api "repos/$up/releases/latest" --jq .tag_name)  # excludes drafts and pre-releases
[[ $tag =~ ^v([0-9]+\.[0-9]+\.[0-9]+)$ ]] || fail "newest official release is not vX.Y.Z: $tag"
base=${BASH_REMATCH[1]}
for t in "${topics[@]}"; do
  [[ $t =~ ^[A-Za-z0-9._/-]+$ && $t != *..* ]] || fail "not a branch name in topics: $t"
done

rm -rf work && git init -q work && cd work
git remote add origin "https://github.com/$repo.git"
git remote add upstream "https://github.com/$up.git"
# Upstream refs go under refs/up/, never refs/tags/: an upstream v* tag must never reach the fork.
git fetch -q --no-tags --filter=blob:none upstream "refs/tags/$tag:refs/up/tag" "refs/heads/main:refs/up/main"
refs=()
for t in "${topics[@]}"; do refs+=("refs/heads/$t:refs/topic/$t"); done
git fetch -q --no-tags --filter=blob:none origin "${refs[@]}"

record="base $tag $(git rev-parse 'refs/up/tag^{commit}')"
for t in "${topics[@]}"; do record+=$'\n'"$t $(git rev-parse "refs/topic/$t")"; done

n=$(git ls-remote --tags origin "refs/tags/v$base-fmoraes.*" | sed -nE 's#.*-fmoraes\.([0-9]+)$#\1#p' | sort -n | tail -1)
if [[ -n $n ]]; then
  git fetch -q --no-tags --filter=blob:none origin "refs/tags/v$base-fmoraes.$n:refs/last"
  if [[ "$(git show refs/last:.fmoraes-release | sed 1d)" == "$record" ]]; then
    last="$base-fmoraes.$n"
    if published "$last"; then
      echo "$last already has $tag, the same topics and its image: nothing to do" >&2
      printf '%s\n' "build=false" "publish=false" >>"$out"
    else  # the tag went on after a green gate, but the image push did not finish
      echo "$last was gated and tagged but has no image: publishing it" >&2
      printf '%s\n' "build=false" "publish=true" "version=$last" "sha=$(git rev-parse 'refs/last^{commit}')" >>"$out"
    fi
    exit 0
  fi
fi
version="$base-fmoraes.$((${n:-0} + 1))"
! published "$version" || fail "$repo:$version exists without its git tag: tag its revision label by hand"
branch="release/$tag-fmoraes"

git -c advice.detachedHead=false checkout -q -B "$branch" refs/up/tag
for t in "${topics[@]}"; do
  # shortcut: assumes each topic sits on upstream main (not stacked on another topic); list stacked ones by their tip only.
  before=$(git rev-parse HEAD)
  git cherry-pick "refs/up/main..refs/topic/$t" >/dev/null ||
    fail "$t does not apply cleanly to $tag (or is already upstream): rebase or retire it"
  want=$(git diff "$(git merge-base refs/up/main "refs/topic/$t")" "refs/topic/$t" | git patch-id --stable | cut -d' ' -f1)
  got=$(git diff "$before" HEAD | git patch-id --stable | cut -d' ' -f1)
  [[ $want == "$got" ]] || fail "$t changed while applying to $tag (patch-id $got, topic $want): rebase it"
done
git rm -r -q --ignore-unmatch .github/workflows  # upstream's release, Discord and mobile jobs never run here
printf 'version %s\n%s\n' "$version" "$record" >.fmoraes-release
git add .fmoraes-release
git commit -q -m "Build $version: drop upstream workflows, record the release"

printf '%s\n' "build=true" "publish=true" "version=$version" "branch=$branch" "sha=$(git rev-parse HEAD)" >>"$out"
echo "assembled $branch for $version:" >&2 && git log --oneline "refs/up/tag..HEAD" >&2
