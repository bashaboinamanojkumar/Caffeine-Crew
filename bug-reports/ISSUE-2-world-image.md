# `bayline build` rewrites every task to an image tag that is never built

## Summary

`make image` tags the world image `bayline-world:1.0`, and the committed task folders reference
`bayline-world:1.0`. The default of the `bayline build` command is `bayline-world:dev`. A bare
`uv run bayline build` therefore rewrites all 14 task Dockerfiles to reference an image that was
never built.

## Who this hits

The Makefile passes the tag, so `make build` stays correct. The breakage reaches the developer who
iterates on one scenario with the CLI directly, which is the documented path for a single task:

```bash
uv run bayline build --only pay-rent
```

`make build` does not expose the `--only` selector, so the CLI is the natural way to regenerate one
task. That command exits 0 and silently rewrites `tasks/pay-rent/environment/world/Dockerfile` to
`FROM bayline-world:dev`. The next Harbor trial fails to pull the image, and the failure looks like
an agent problem rather than a tag problem.

## Reproduction

```bash
git clone https://github.com/traceroot-ai/personal-agent-bench
cd personal-agent-bench
git checkout deb7790fd86ebe93ec8b0a83ab65f470727988c8
uv sync
uv run bayline build
git status --short tasks
git diff tasks/pay-rent/environment/world/Dockerfile
git checkout -- tasks
```

## Actual result

The status lists 14 modified files. Each diff changes the first line:

```diff
-FROM bayline-world:1.0
+FROM bayline-world:dev
```

The command exits 0, so the failure is silent.

## Expected result

The status is empty. The generated files match the committed files.

## Cause

The Makefile holds the tag once:

```make
WORLD_IMAGE ?= bayline-world:1.0
```

and `make build` passes it:

```make
build: image
	uv run bayline build --world-image $(WORLD_IMAGE)
```

The CLI holds a second, different default in `bayline/cli.py`. The two defaults disagree, and the
committed task folders follow the Makefile.

## The fix

Branch `fix/cli-world-image`, commit `74445221b60fd7aa9a21cd252cc269172fd83f86`. The pull-request
body is in `PR-2-world-image.md`.

```diff
@@ -99,7 +99,7 @@ def main(argv: list[str] | None = None) -> int:
     sub = p.add_subparsers(dest="cmd", required=True)
     b = sub.add_parser("build", help="scenario YAML -> Harbor task dirs")
     b.add_argument("--only")
-    b.add_argument("--world-image", default=os.environ.get("BAYLINE_WORLD_IMAGE", "bayline-world:dev"))
+    b.add_argument("--world-image", default=os.environ.get("BAYLINE_WORLD_IMAGE", "bayline-world:1.0"))
     b.set_defaults(fn=cmd_build)
```

## Effect

The regenerated task Dockerfile names an image that no build produced, so the trial stops before the
agent starts. A contributor who commits the tree ships a broken benchmark with a large unrelated
diff.

## Tests

`tests/test_cli_world_image.py` reads `WORLD_IMAGE` from the Makefile and asserts that the CLI
default equals it, so the two values cannot drift again. The checks are:

```bash
uv run bayline build
git status --short tasks        # no output
uv run pytest -q tests/test_cli_world_image.py
```

## Follow-up

One source for the tag would remove the two defaults. The Makefile and the CLI would read one value.

## Environment

- Repository: `traceroot-ai/personal-agent-bench` at `deb7790fd86ebe93ec8b0a83ab65f470727988c8`
  (permalink: https://github.com/traceroot-ai/personal-agent-bench/commit/deb7790)
- OS: Linux 7.0.14-linuxkit x86_64
- Python 3.12.3, uv 0.12.19
- Docker is needed only for `make image`; the reproduction above needs no Docker
