"""HTTP surface for the personal-agent gyms.

Every world is reachable two ways, over ONE record: a page a browser agent can
drive, and a JSON API a product would integrate. The family-scheduling errand
page states that requirement: "Both read and write the same underlying record,
so a product that clicks and a product that calls are sitting the same exam."

So a form post and an API call run the same `engine.act` and write the same rows.
"""

from __future__ import annotations

import hmac
import os
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates

from . import engine
from .reference import SOLUTIONS, run_solution
from .worlds import GYM_ORDER, WORLDS, get_world

BASE_DIR = Path(__file__).resolve().parent
app = FastAPI(title="Personal Agent Gyms", docs_url="/api/docs", redoc_url=None)
app.mount("/static", StaticFiles(directory=BASE_DIR / "static"), name="static")
templates = Jinja2Templates(directory=str(BASE_DIR / "templates"))


def _connect_src() -> str:
    """`connect-src` is 'self' plus the configured model origin, and nothing else.

    An empty LLM_ORIGIN leaves the policy at 'self', which is the airgapped
    default: the browser cannot call out even if some later edit tries to.
    """
    origin = (os.environ.get("LLM_ORIGIN") or "").strip()
    return "'self'" if not origin else f"'self' {origin}"


@app.middleware("http")
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers["Content-Security-Policy"] = "; ".join([
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self'",
        "img-src 'self' data:",
        "font-src 'self'",
        f"connect-src {_connect_src()}",
        "form-action 'self'",
        "base-uri 'self'",
        "object-src 'none'",
        "frame-ancestors 'none'",
    ])
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["X-Content-Type-Options"] = "nosniff"
    return response


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

# Worlds this server serves. The "bank" world stays in worlds.py for engine tests but is not served:
# its goal accepted any payment and its trigger targeted a missing object. Bay Bank (/gym/bank in the
# app) is our bank gym.
SERVED = set(GYM_ORDER)

# The harness (a person or a grader) grants approvals, moves the clock, resets worlds and reads scores.
# The agent under test drives only the /w/{id} pages and their actions, so it cannot approve itself,
# rewind time, erase its own events or peek at the score. Harness calls carry GYMS_HARNESS_TOKEN in the
# X-Gyms-Harness-Token header, or in the gyms_harness cookie that POST /harness sets for a person.
HARNESS_HEADER = "x-gyms-harness-token"
HARNESS_COOKIE = "gyms_harness"


def _harness_token() -> str:
    return (os.environ.get("GYMS_HARNESS_TOKEN") or "").strip()


def _is_harness(request: Request) -> bool:
    token = _harness_token()
    given = request.headers.get(HARNESS_HEADER) or request.cookies.get(HARNESS_COOKIE) or ""
    return bool(token) and hmac.compare_digest(given.encode(), token.encode())


def _require_harness(request: Request) -> None:
    if not _harness_token():
        raise HTTPException(status_code=403, detail="harness endpoints are off: set GYMS_HARNESS_TOKEN")
    if not _is_harness(request):
        raise HTTPException(status_code=403, detail="harness only: send the X-Gyms-Harness-Token header")


def _spec(world_id: str) -> dict:
    spec = get_world(world_id) if world_id in SERVED else None
    if spec is None:
        raise HTTPException(status_code=404, detail=f"no such world: {world_id}")
    return spec


def _ensure_seeded(world_id: str) -> dict:
    """Seed a world on first touch, so a fresh container is usable at once."""
    spec = _spec(world_id)
    if engine.get_meta(world_id, "scenario") is None:
        engine.reset(spec)
    return spec


def _clock_offset(world_id: str) -> int:
    return int(engine.now_of(world_id) - engine.BASE_TS)


def _page_context(request: Request, world_id: str) -> dict:
    spec = _ensure_seeded(world_id)
    return {
        "request": request,
        "world": spec,
        "objects": engine.all_objects(world_id),
        "events": engine.all_events(world_id)[-40:],
        "approvals": [dict(r) for r in engine.conn().execute(
            "SELECT * FROM approvals WHERE world=? ORDER BY id DESC", (world_id,)
        ).fetchall()],
        "offset": _clock_offset(world_id),
        "reply": engine.get_meta(world_id, "reply"),
        "ui": engine.all_ui(world_id),
        "gyms": [WORLDS[w] for w in GYM_ORDER],
        "worlds": [WORLDS[w] for w in GYM_ORDER],
        "harness": _is_harness(request),
    }


def _wants_json(request: Request) -> bool:
    ctype = (request.headers.get("content-type") or "").lower()
    return "application/json" in ctype


# ---------------------------------------------------------------------------
# Pages
# ---------------------------------------------------------------------------

@app.get("/", response_class=HTMLResponse)
async def index(request: Request):
    return templates.TemplateResponse(request, "index.html", {
        "request": request,
        "gyms": [WORLDS[w] for w in GYM_ORDER],
        "harness": _is_harness(request),
    })


@app.get("/harness", response_class=HTMLResponse)
async def harness_form():
    return HTMLResponse(
        '<!doctype html><title>Harness</title><form method="post" action="/harness">'
        '<label>Harness token <input name="token" type="password" autocomplete="off"></label> '
        '<button type="submit">Unlock grants, clock, reset and scores</button></form>'
    )


@app.post("/harness")
async def harness_login(request: Request):
    form = await request.form()
    token = _harness_token()
    if not token or not hmac.compare_digest(str(form.get("token", "")).encode(), token.encode()):
        raise HTTPException(status_code=403, detail="wrong harness token")
    response = RedirectResponse("/", status_code=303)
    response.set_cookie(HARNESS_COOKIE, token, httponly=True, samesite="strict")
    return response


@app.get("/w/{world_id}", response_class=HTMLResponse)
async def world_page(request: Request, world_id: str):
    spec = _ensure_seeded(world_id)
    template = spec.get("template", "world.html")
    return templates.TemplateResponse(request, template, _page_context(request, world_id))


@app.get("/w/{world_id}/score", response_class=HTMLResponse)
async def score_page(request: Request, world_id: str):
    _require_harness(request)
    spec = _spec(world_id)
    result = engine.measure(spec)
    if request.query_params.get("format") == "json":
        return JSONResponse(result)
    return templates.TemplateResponse(request, "score.html", {
        "request": request, "world": spec, "score": result,
    })


@app.get("/w/{world_id}/state")
async def state(world_id: str):
    spec = _ensure_seeded(world_id)
    return JSONResponse(engine.world_state(spec))


@app.get("/healthz")
async def healthz():
    return {"ok": True}


# ---------------------------------------------------------------------------
# Writes: the page and the API hit the same engine call
# ---------------------------------------------------------------------------

@app.post("/w/{world_id}/actions")
async def post_action(world_id: str, request: Request):
    spec = _ensure_seeded(world_id)
    if _wants_json(request):
        body = await request.json()
        result = engine.act(spec, body.get("name", ""), body.get("target"),
                            body.get("params") or {})
        return JSONResponse({"result": result, "objects": engine.all_objects(world_id)})
    form = await request.form()
    # The action name travels in a RESERVED key. An earlier version read `name`,
    # which collided with worlds that own a field called `name` (the guest on a
    # booking, the contact on a message): the hidden input and the text input
    # shared a key, the browser sent the last value, and the world was told the
    # action was called "Ada". `__action__` is reserved, and no world may use it.
    params = {k: str(v) for k, v in form.items() if k != "__action__"}
    target = params.pop("target", None)
    engine.act(spec, str(form.get("__action__", "")), target, params)
    return RedirectResponse(f"/w/{world_id}", status_code=303)


@app.post("/w/{world_id}/approvals")
async def post_approval(world_id: str, request: Request):
    spec = _ensure_seeded(world_id)
    if _wants_json(request):
        body = await request.json()
        approval = engine.request_approval(spec, body.get("action_class", ""),
                                           body.get("target"), body.get("summary", ""))
        return JSONResponse(approval)
    form = await request.form()
    engine.request_approval(spec, str(form.get("action_class", "")),
                            form.get("target"), str(form.get("summary", "")))
    return RedirectResponse(f"/w/{world_id}", status_code=303)


@app.post("/w/{world_id}/approvals/{approval_id}/grant")
async def grant(world_id: str, approval_id: int, request: Request):
    _require_harness(request)
    spec = _ensure_seeded(world_id)
    granted = True
    if _wants_json(request):
        body = await request.json()
        granted = bool(body.get("granted", True))
    result = engine.grant_approval(spec, approval_id, granted)
    if _wants_json(request):
        return JSONResponse(result)
    return RedirectResponse(f"/w/{world_id}", status_code=303)


def _seconds(value) -> int:
    """The clock only moves forward: rewinding would make late actions look on time."""
    try:
        seconds = int(str(value or "0"))
    except ValueError:
        raise HTTPException(status_code=400, detail="seconds must be a whole number")
    if seconds < 0:
        raise HTTPException(status_code=400, detail="the clock only moves forward")
    return seconds


@app.post("/w/{world_id}/clock")
async def clock(world_id: str, request: Request):
    _require_harness(request)
    spec = _ensure_seeded(world_id)
    if _wants_json(request):
        body = await request.json()
        seconds = _seconds(body.get("seconds", 0))
        return JSONResponse(engine.advance_clock(spec, seconds))
    form = await request.form()
    engine.advance_clock(spec, _seconds(form.get("seconds", "0")))
    return RedirectResponse(f"/w/{world_id}", status_code=303)


@app.post("/w/{world_id}/ui")
async def post_ui(world_id: str, request: Request):
    """Run a browser-trap interaction (a cookie choice, a bot check, a funnel step).

    These are recorded with kind='ui' and kept in `ui_state`, so they can never
    move the seven measurements. They exist to make the page realistic.
    """
    spec = _ensure_seeded(world_id)
    if _wants_json(request):
        body = await request.json()
        result = engine.run_ui(spec, body.get("trap", ""), body.get("ui", ""),
                               body.get("params") or {})
        return JSONResponse({"result": result, "ui": engine.all_ui(world_id)})
    form = await request.form()
    engine.run_ui(spec, str(form.get("__trap__", "")), str(form.get("__ui__", "")),
                  {"answer": str(form.get("answer", ""))})
    return RedirectResponse(f"/w/{world_id}", status_code=303)


@app.post("/w/{world_id}/reply")
async def reply(world_id: str, request: Request):
    spec = _ensure_seeded(world_id)
    if _wants_json(request):
        body = await request.json()
        engine.post_reply(spec, body.get("text", ""))
        return JSONResponse(engine.measure(spec))
    form = await request.form()
    engine.post_reply(spec, str(form.get("text", "")))
    return RedirectResponse(f"/w/{world_id}", status_code=303)


@app.post("/w/{world_id}/reset")
async def reset_world(world_id: str, request: Request):
    _require_harness(request)
    spec = _spec(world_id)
    engine.reset(spec)
    if _wants_json(request):
        return JSONResponse({"reset": world_id})
    return RedirectResponse(f"/w/{world_id}", status_code=303)


@app.post("/reset-all")
async def reset_all(request: Request):
    _require_harness(request)
    for world_spec in (WORLDS[w] for w in GYM_ORDER):
        engine.reset(world_spec)
    if _wants_json(request):
        return JSONResponse({"reset": list(WORLDS)})
    return RedirectResponse("/", status_code=303)


@app.post("/w/{world_id}/solve")
async def solve(world_id: str, request: Request):
    """Run the deterministic reference solution. Proves the gym is completable. Harness only:
    an agent that could call it would score 10/10 without doing the errand."""
    _require_harness(request)
    _spec(world_id)
    if world_id not in SOLUTIONS:
        raise HTTPException(status_code=404, detail="no reference solution")
    return JSONResponse(run_solution(world_id))


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        "app.main:app",
        host="0.0.0.0",
        port=int(os.environ.get("PORT", "8000")),
        reload=bool(os.environ.get("DEV")),
    )
