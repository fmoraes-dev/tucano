#!/usr/bin/env bash
# Assemble release/<tag>-fmoraes in ./work: the newest official release, every branch listed in
# `topics` (in order), and one CI commit that drops upstream's workflows and records what went in.
# Prints build/version/branch/sha as key=value (to $GITHUB_OUTPUT in Actions). Pushes nothing.
# build=false when the newest v<X.Y.Z>-fmoraes.N tag on the fork already has this exact record.
set -euo pipefail
repo=${GITHUB_REPOSITORY:-fmoraes-dev/tucano}
up=eduwxyz/tucano
out=${GITHUB_OUTPUT:-/dev/stdout}
mapfile -t topics < <(grep -Ev '^\s*(#|$)' "$(dirname "$0")/topics")
fail() { echo "::error::$*" >&2; exit 1; }

tag=$(gh api "repos/$up/releases/latest" --jq .tag_name)  # excludes drafts and pre-releases
[[ $tag =~ ^v([0-9]+\.[0-9]+\.[0-9]+)$ ]] || fail "newest official release is not vX.Y.Z: $tag"
base=${BASH_REMATCH[1]}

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
    echo "v$base-fmoraes.$n already has $tag and the same topics: nothing to build" >&2
    echo "build=false" >>"$out"
    exit 0
  fi
fi
version="$base-fmoraes.$((${n:-0} + 1))"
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

printf '%s\n' "build=true" "version=$version" "branch=$branch" "sha=$(git rev-parse HEAD)" >>"$out"
echo "assembled $branch for $version:" >&2 && git log --oneline "refs/up/tag..HEAD" >&2
