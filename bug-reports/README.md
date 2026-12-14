# Bug reports — `personal-agent-bench`

Two verified defects in `traceroot-ai/personal-agent-bench`. Each one has a reproduction, a cause,
an effect, a fix, and a regression test. The package is the evidence for the YC Personal Agents
Hackathon judging criterion 02, which counts a verified bug report.

## Quick proof

```bash
./verify.sh
```

The script clones the benchmark into a temporary directory, shows both failures, applies the two
patches, runs the tests, and prints `ALL PASS`. It needs `git`, `uv`, and network access.

## The base commit moved

The upstream released the six held-out tasks as the `test` split at `deb7790`, and added three
BayMarket tasks. Both defects still exist at that commit, so the fixes are rebased onto `deb7790`.
The suite now collects 177 tests (176 passed, 1 skipped) with the five fix tests, and `bayline
lgate` passes 23 of 23 scenarios.

## The two defects

| # | Defect | Command that fails | Branch | Commit |
|---|---|---|---|---|
| 1 | The `criteria` subcommand is absent | `make criteria` | `fix/cli-criteria` | `eb6a6a2` |
| 2 | The world image default disagrees with the Makefile | `uv run bayline build` | `fix/cli-world-image` | `7444522` |

Both patches are based on the upstream commit `deb7790fd86ebe93ec8b0a83ab65f470727988c8`, so they
apply to a fresh clone.

## Open the deck

Open `index.html` in a browser. Use the arrow keys to move between the ten slides. Press **All
slides** to read and print the whole deck. The deck uses a light arch-retro theme with 24pt Arial
text. It carries vendored Mermaid diagrams and code blocks that hold the real diffs. No network
access is needed, because `vendor/mermaid.min.js` is committed beside the deck.

## Apply the patches

From a fresh clone of the benchmark:

```bash
PATCH_DIR=/path/to/bug-reports-personal-agent-bench/patches
git clone https://github.com/traceroot-ai/personal-agent-bench
cd personal-agent-bench
git checkout deb7790fd86ebe93ec8b0a83ab65f470727988c8
git am "$PATCH_DIR/0001-fix-criteria-subcommand.patch"
git am "$PATCH_DIR/0002-fix-world-image-default.patch"
uv sync
make criteria                                       # exits 0
uv run bayline build && git status --short tasks     # no output
```

To apply both changes as one diff instead:

```bash
git apply "$PATCH_DIR/combined.diff"
```

## Files

| Path | Purpose |
|---|---|
| `index.html` | The ten-slide deck |
| `PASSES.md` | The five verification passes and their findings |
| `verify.sh` | One command that proves both defects and both fixes |
| `publish.sh` | One command that creates a private repository and pushes the fixes and this package |
| `vendor/mermaid.min.js` | The vendored diagram renderer, so the deck works offline |
| `patches/0001-fix-criteria-subcommand.patch` | Fix 1, as a `git am` patch |
| `patches/0002-fix-world-image-default.patch` | Fix 2, as a `git am` patch |
| `patches/criteria.diff` | Fix 1 as a plain diff |
| `patches/world-image.diff` | Fix 2 as a plain diff |
| `patches/combined.diff` | Both changes as one `git apply` diff |
| `ISSUE-1-criteria.md` | The paste-ready issue body for defect 1 |
| `ISSUE-2-world-image.md` | The paste-ready issue body for defect 2 |
| `PR-1-criteria.md` | The pull-request body for fix 1 |
| `PR-2-world-image.md` | The pull-request body for fix 2 |

## Checks reached

- `make criteria` exits 0 and prints the calibration table or the ingest hint. Before the fix, it
  exited non-zero with `invalid choice: 'criteria'`.
- `uv run bayline criteria` and `uv run bayline status` both exit 0.
- `uv run bayline build` leaves `git status --short tasks` empty. Before the fix, it rewrote 14
  files to `bayline-world:dev`.
- The two new test files pass with 5 tests. The full upstream suite reports 176 passed and 1
  skipped, because the 5 new tests join the 171 existing tests.
- `bayline lgate` passes 23 of 23 public scenarios, and `bayline lint` reports 0 findings.

## Not verified, and not filed

- No Docker daemon is present in the build container, so `make image`, `make gate`, and
  `harbor run` were not run. Neither fix touches those paths.
- The issues and the pull requests are drafts. No issue and no pull request was filed on
  `traceroot-ai/personal-agent-bench`, because the account is to hold one repository.

## Environment

- Repository: `traceroot-ai/personal-agent-bench` at `deb7790fd86ebe93ec8b0a83ab65f470727988c8`
- OS: Linux 7.0.14-linuxkit x86_64
- Python 3.12.3, uv 0.12.19
