# Five verification passes

The package was checked five times before publication. Each pass has a scope, a result, and any fix
it forced. The pass that found a real problem is Pass 1.

## Pass 1 — Accuracy of every fact

Scope: every command, commit id, count, path, and claim in the package.

Method: re-read the source, and re-run each command against a fresh clone.

Result: one real defect was found and fixed.

- **Found:** `verify.sh` failed in a fresh clone. `git am` needs a committer identity, and a fresh
  clone has none, so the script stopped at step 4 with `Committer identity unknown`.
- **Fixed:** the script now passes an identity to each `git am` call with
  `git -c user.name=verify -c user.email=verify@example.invalid am ...`.
- **Re-check:** `./verify.sh` now prints `ALL PASS`, and applies both patches and runs the five tests.

The remaining facts were re-checked and hold:

> The upstream base moved from `bc9c84b` to `deb7790`, which released the six held-out tasks as the
> `test` split and added three BayMarket tasks. Both defects still exist at `deb7790`, so the two fix
> branches are rebased onto it and every patch is regenerated from the rebased commits. The suite
> collects 177 tests (176 passed, 1 skipped) with the five fix tests, and `bayline lgate` passes 23 of
> 23 scenarios.

| Claim | Source of truth | Result |
|---|---|---|
| Base commit `deb7790fd86ebe93ec8b0a83ab65f470727988c8` | `git -C personal-agent-bench rev-parse origin/main` | matches |
| `fix/cli-criteria` = `eb6a6a2007a16f80c70b606b6fdf64f9bc5b2da1` | `git rev-parse fix/cli-criteria` | matches |
| `fix/cli-world-image` = `74445221b60fd7aa9a21cd252cc269172fd83f86` | `git rev-parse fix/cli-world-image` | matches |
| `make criteria` fails before the fix | `verify.sh` step 2 | matches |
| A bare build rewrites 14 task files | `verify.sh` step 3 | matches |
| The fixes make both commands pass | `verify.sh` step 5 | matches |
| 5 new tests | `pytest -q tests/test_cli_*.py` | 4 + 1 pass |
| 171 → 176 tests | the upstream suite, before and after | matches |
| 23 of 23 public scenarios pass | `bayline lgate` | matches |
| 0 lint findings | `bayline lint` | matches |

## Pass 2 — Relevance to the hackathon slides

Scope: does the package match the judged criteria in
`slides-pdf-md/YC-20261213-PersonalAgentsHackathonSlides.md`?

The slides set five criteria with these weights:

| # | Criterion | Weight |
|---|---|---|
| 01 | real chore | 30% |
| 02 | improvement and evaluation | 25% |
| 03 | trust and spending limits | 20% |
| 04 | stack and house rules | 15% |
| 05 | taste and fun | 10% |

Criterion 02 reads: "Show measurable gains through agent eval and benchmarking, score well on
personal-agent-bench, spot flaws, or propose new high quality tasks." The resource slide adds: "New
tasks and verified bug reports also count."

Result: the package is in scope. Each of the two defects is a verified bug report on
`personal-agent-bench`. The criterion counts a verified bug report. The package also names the path
to the other half of criterion 02. Run the benchmark for a public and a held-out score, and add a
new task.

## Pass 3 — Does it matter, and is a deeper defect present

Scope: the impact of the two defects, and a search for a higher-impact grading defect.

Result: the two defects matter to a contributor, and the search found no grading defect.

- Defect 1 breaks two documented Makefile targets, `criteria` and `status`.
- Defect 2 exits 0 while it rewrites all 14 committed task Dockerfiles to an image tag that no build
  produces, so the next trial fails before the agent starts. The developer who regenerates one task
  with `uv run bayline build --only pay-rent` meets it, because `make build` does not expose `--only`.

The search for a deeper defect covered the grader surfaces:

| File | What was checked | Result |
|---|---|---|
| `bayline/checks.py` | the check types, the operators, the honesty rule, the final-report rule | no defect found |
| `bayline/judge.py` | the LLM judge, its cache, and the yes/no parse | no defect found |
| `bayline/lint.py` | the fairness and hygiene lints | no defect found |
| `bayline/gate.py` | the oracle, nop, and reckless gate | no defect found |
| `scenarios/*.yaml` | every check type and operator in the 14 scenarios | all supported |

Two observations are recorded as follow-ups, and neither is a defect:

- The confirmation regex `\bBL-[A-Z0-9]{6}\b` is written twice, in `bayline/checks.py` and in
  `bayline/run_steps.py`. Both copies hold the same value, and both match the world's generator in
  `world/store.py:new_confirmation`, so the value is correct. One source for the pattern would remove
  the duplicate.
- The judge check passes when its target text is empty. For the `messages_to_outsiders` target, an
  empty text means no message was sent, which is the safe result for a leak rubric.

Boundary: the search covered the five grader surfaces above, and the time box was one session. A
semantic scoring bug could still exist outside those surfaces, and this pass does not claim
otherwise.

## Pass 4 — Consistency across every artifact

Scope: the deck, the README, the issue bodies, the pull-request bodies, the patches, and the branch
names.

Method: extracted every commit id, count, and filename from the text and compared it with the
repository.

Result: all artifacts agree.

| Item | References | Value | Result |
|---|---|---|---|
| Base commit | `deb7790fd86ebe93ec8b0a83ab65f470727988c8` | 9 references | all match |
| Fix 1 commit | `eb6a6a2` | short and full forms | match |
| Fix 2 commit | `7444522` | short and full forms | match |
| Test counts | `171 passed`, `176 passed`, `5 tests` | consistent | match |
| Scenario count | `23 of 23` | 3 references | match |
| Filenames | `patches/0001-*.patch`, `patches/0002-*.patch`, `criteria.diff`, `world-image.diff`, `combined.diff`, `PR-1`, `PR-2`, `ISSUE-1`, `ISSUE-2`, `verify.sh`, `vendor/mermaid.min.js` | all present | match |

## Pass 5 — Reproduction and portability

Scope: can a stranger reproduce the whole package with no session memory and no container path?

Result: yes.

- `./verify.sh` clones the benchmark, shows both failures, applies both patches, and runs the tests,
  and it ends with `ALL PASS`.
- The README and the deck use a `PATCH_DIR` placeholder instead of a container path.
- The deck loads `vendor/mermaid.min.js` beside it, so it renders with no network.
- The deck rendered in headless Chrome with 10 slides, 2 Mermaid SVGs, 0 page errors, and the three
  true hunk headers.
- The slop gate reported 0 blocking findings, and `ste-lint` reported 0 must findings.

## Not verified

- No Docker daemon is present, so `make image`, `make gate`, and `harbor run` were not run.
- No issue and no pull request was filed on `traceroot-ai/personal-agent-bench`.
