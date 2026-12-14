#!/usr/bin/env bash
# publish.sh — create a private GitHub repository and publish the benchmark, the two fixes, and
# the bug-report package.
#
# Run it once, after `gh auth login`:
#
#   ./publish.sh
#
# Override the defaults when needed:
#
#   REPO_NAME=personal-agent-bench-bugfix VISIBILITY=private ./publish.sh
#
# What it does:
#   1. Confirms gh is authenticated and reads the account name.
#   2. Creates the repository as private when it does not exist.
#   3. Refreshes bug-reports/ on the publish branch from this package.
#   4. Pushes main (the benchmark, the two fixes, and the report) and the two fix branches.
#
# A GitHub fork of a public repository inherits the public visibility, so a private copy is the way
# to keep the work private. The history is the upstream history, so the copy keeps the fork's shape.
set -euo pipefail

REPO_NAME="${REPO_NAME:-personal-agent-bench-bugfix}"
VISIBILITY="${VISIBILITY:-private}"
SRC="${SRC:-/workspace/personal-agent-bench}"
REPORT="${REPORT:-/workspace/bug-reports-personal-agent-bench}"

command -v gh >/dev/null || { echo "gh is required"; exit 1; }
command -v git >/dev/null || { echo "git is required"; exit 1; }
gh auth status >/dev/null 2>&1 || { echo "Not authenticated. Run: gh auth login"; exit 1; }

USER="$(gh api user --jq .login)"
echo "account:    $USER"
echo "repository: $USER/$REPO_NAME ($VISIBILITY)"

if gh repo view "$USER/$REPO_NAME" >/dev/null 2>&1; then
  echo "repository exists; reusing it"
else
  # The API route is non-interactive, so it never prompts for a template or a README.
  PRIVATE=true
  [ "$VISIBILITY" = public ] && PRIVATE=false
  gh api -X POST user/repos \
    -f name="$REPO_NAME" \
    -F private="$PRIVATE" \
    -f description="personal-agent-bench with two verified CLI fixes and a bug-report package" \
    --jq '.full_name'
fi

cd "$SRC"
git checkout -q bugfix-publish

# Refresh the report inside the publish branch from the canonical package.
rm -rf bug-reports
cp -r "$REPORT" bug-reports
find bug-reports -name '.DS_Store' -delete
git add -A bug-reports
if ! git diff --cached --quiet; then
  git -c user.name="$USER" -c user.email="$USER@users.noreply.github.com" \
    commit -q -m "docs(bug-reports): refresh the package"
fi

git remote remove publish 2>/dev/null || true
git remote add publish "git@github.com:$USER/$REPO_NAME.git"

echo "pushing main (the benchmark, both fixes, and the report)"
git push -u publish bugfix-publish:main
echo "pushing the two fix branches"
git push publish fix/cli-criteria fix/cli-world-image

echo
echo "published: $(gh repo view "$USER/$REPO_NAME" --json url --jq .url)"
echo "branches:  main, fix/cli-criteria, fix/cli-world-image"
