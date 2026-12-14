# Pull request 1 — `fix(cli): add the criteria subcommand that the Makefile calls`

Branch: `fix/cli-criteria`, commit `eb6a6a2007a16f80c70b606b6fdf64f9bc5b2da1`. Issue text:
`ISSUE-1-criteria.md`.

## What it fixes

The Makefile targets `criteria` and `status` run `uv run bayline criteria`. The CLI registers only
`build`, `lgate`, `gate`, `ingest` and `lint`, so both targets fail:

```text
bayline: error: argument cmd: invalid choice: 'criteria'
        (choose from 'build', 'lgate', 'gate', 'ingest', 'lint')
```

## What it changes

It adds the `criteria` subcommand. The command reads `status/calibration.json` and prints the table
through the existing `bayline.calibrate.summary` function. Three cases are handled:

- No calibration file: the command prints the `ingest` hint and exits 0.
- A populated calibration file: the command prints the table and exits 0.
- Malformed JSON: the command prints a message on stderr and exits 1, instead of a raw traceback.

The subcommand carries the alias `status`, so `bayline status` matches the Makefile's `status`
target. The file is read with `encoding="utf-8"`.

## How to test

```bash
make criteria                 # exits 0
uv run bayline criteria       # prints the table or the ingest hint
uv run bayline status         # the alias behaves the same way
uv run pytest -q tests/test_cli_criteria.py
```

## Files

- `bayline/cli.py` — the subcommand and the alias.
- `tests/test_cli_criteria.py` — four tests: empty file, populated file, malformed JSON, alias.
