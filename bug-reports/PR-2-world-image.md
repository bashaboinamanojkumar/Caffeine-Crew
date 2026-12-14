# Pull request 2 — `fix(cli): default the world image to the tag the Makefile builds`

Branch: `fix/cli-world-image`, commit `74445221b60fd7aa9a21cd252cc269172fd83f86`. Issue text:
`ISSUE-2-world-image.md`.

## What it fixes

`make image` tags the world image `bayline-world:1.0`, and the committed task folders reference
`bayline-world:1.0`. The default of the `bayline build` command was `bayline-world:dev`, so a bare
`uv run bayline build` rewrote all 14 task Dockerfiles to an image that was never built. The command
exits 0, so the failure was silent, and the trial stopped before the agent started.

The breakage reaches the developer who regenerates one scenario with
`uv run bayline build --only pay-rent`.

That command is the natural way to regenerate a single task. `make build` does not expose the
`--only` selector.

## What it changes

It aligns the CLI default with the Makefile and with the committed tasks.

## How to test

```bash
uv run bayline build
git status --short tasks        # no output
uv run pytest -q tests/test_cli_world_image.py
```

## Files

- `bayline/cli.py` — the default value.
- `tests/test_cli_world_image.py` — one test that reads `WORLD_IMAGE` from the Makefile and asserts
  the CLI default equals it, so the two values cannot drift again.

## Follow-up

One source for the tag would remove the two defaults. The Makefile and the CLI would read one value.
This pull request keeps the change small on purpose.
