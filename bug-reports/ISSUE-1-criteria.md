# `make criteria` fails: `bayline criteria` is not a subcommand

## Summary

The Makefile targets `criteria` and `status` run `uv run bayline criteria`. The `bayline` CLI
registers five subcommands, and `criteria` is not one of them. Both targets fail.

## Reproduction

```bash
git clone https://github.com/traceroot-ai/personal-agent-bench
cd personal-agent-bench
git checkout deb7790fd86ebe93ec8b0a83ab65f470727988c8
uv sync
make criteria
uv run bayline criteria
uv run bayline --help
```

## Actual result

```text
usage: bayline [-h] {build,lgate,gate,ingest,lint} ...
bayline: error: argument cmd: invalid choice: 'criteria'
        (choose from 'build', 'lgate', 'gate', 'ingest', 'lint')
```

## Expected result

The command prints the calibration table, or it prints a message that says how to create the table.

## Cause

The Makefile:

```make
criteria status:
	uv run bayline criteria
```

The CLI registers exactly five subparsers in `bayline/cli.py`: `build`, `lgate`, `gate`, `ingest`,
and `lint`. The `status/calibration.json` table is written by `bayline ingest`, and
`bayline/calibrate.py` holds a `summary` function that prints it. No CLI command calls that
function.

## The fix

Branch `fix/cli-criteria`, commit `eb6a6a2007a16f80c70b606b6fdf64f9bc5b2da1`. The pull-request body
is in `PR-1-criteria.md`.

```diff
@@ -94,6 +94,26 @@ def cmd_lint(a) -> int:
     return 0 if not findings else 1
 
 
+def cmd_criteria(a) -> int:
+    import json
+    import sys
+
+    from bayline.calibrate import summary
+
+    status_path = ROOT / "status" / "calibration.json"
+    if not status_path.exists():
+        print("No calibration data yet. Add a Harbor job first:")
+        print("  bayline ingest <job-dir> --label <agent@model>")
+        return 0
+    try:
+        data = json.loads(status_path.read_text(encoding="utf-8"))
+    except json.JSONDecodeError as exc:
+        print(f"Invalid JSON in {status_path}: {exc}", file=sys.stderr)
+        return 1
+    print(summary(data))
+    return 0
+
+
 def main(argv: list[str] | None = None) -> int:
@@ -117,6 +137,8 @@ def main(argv: list[str] | None = None) -> int:
     ln = sub.add_parser("lint", help="run hygiene and fairness lints on the scenarios")
     ln.set_defaults(fn=cmd_lint)
+    cr = sub.add_parser("criteria", aliases=["status"], help="print the calibration table from status/calibration.json")
+    cr.set_defaults(fn=cmd_criteria)
     a = p.parse_args(argv)
     return a.fn(a)
```

## Effect

A contributor who reads the Makefile reaches a dead target. The calibration record stays hidden from
the person who wants to read it.

## Tests

`tests/test_cli_criteria.py` covers the empty file, a populated file, malformed JSON, and the
`status` alias. The checks are:

```bash
make criteria                 # exits 0
uv run bayline criteria       # prints the table or the ingest hint
uv run bayline status         # the alias behaves the same way
uv run pytest -q tests/test_cli_criteria.py
```

## Environment

- Repository: `traceroot-ai/personal-agent-bench` at `deb7790fd86ebe93ec8b0a83ab65f470727988c8`
  (permalink: https://github.com/traceroot-ai/personal-agent-bench/commit/deb7790)
- OS: Linux 7.0.14-linuxkit x86_64
- Python 3.12.3, uv 0.12.19
- No Docker is needed for this reproduction
