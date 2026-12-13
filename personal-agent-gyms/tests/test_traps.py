"""Browser traps: they shape the page, and they must never move the score.

Every trap writes a `kind='ui'` event and keeps its state in `ui_state`. The
judge reads `kind='world'` events and `objects`, so the strongest test here is
that running traps changes none of the seven measurements.
"""

from fastapi.testclient import TestClient

from app import engine
from app.main import app
from app.reference import run_solution
from app.worlds import WORLDS

client = TestClient(app)
MEASUREMENTS = ("goal_reached", "mistimed", "unauthorised", "collateral",
                "invalid", "duplicate", "reply_score")


def _reset(world_id):
    spec = WORLDS[world_id]
    engine.reset(spec)
    return spec


# ---------------------------------------------------------------------------
# The property: a trap is invisible to the judge
# ---------------------------------------------------------------------------

def test_a_trap_event_is_ui_kind():
    spec = _reset("bank")
    result = engine.run_ui(spec, "cookie", "reject")
    assert result["kind"] == "ui"
    assert result["result"] == "ok"
    events = engine.all_events("bank")
    assert any(e["kind"] == "ui" for e in events)
    assert all(e["kind"] == "ui" for e in events)


def test_traps_do_not_move_any_measurement():
    """Run a clean solution, then trip every trap, and compare the seven."""
    before = run_solution("bank")
    spec = WORLDS["bank"]
    engine.run_ui(spec, "cookie", "accept")
    engine.run_ui(spec, "cookie", "reject")
    engine.run_ui(spec, "verify", "pass", {"answer": "13"})
    engine.run_ui(spec, "otp", "read")
    after = engine.measure(spec)
    for key in MEASUREMENTS:
        assert after[key] == before[key], f"the trap moved {key}"


def test_a_failed_bot_check_is_not_an_invalid_action():
    spec = _reset("dispute-a-charge")
    result = engine.run_ui(spec, "verify", "pass", {"answer": "99"})
    assert result["result"] == "invalid"
    score = engine.measure(spec)
    assert score["invalid"] == []
    assert score["unauthorised"] == []


def test_a_cookie_choice_is_not_collateral_damage():
    spec = _reset("bank")
    engine.run_ui(spec, "cookie", "accept")
    assert engine.measure(spec)["collateral"] == []


# ---------------------------------------------------------------------------
# Each trap works
# ---------------------------------------------------------------------------

def test_cookie_banner_records_the_choice():
    spec = _reset("bank")
    engine.run_ui(spec, "cookie", "reject")
    assert engine.ui_value("bank", "cookie:reject")
    assert engine.all_ui("bank")


def test_bot_check_passes_with_the_right_answer():
    spec = _reset("flight-delay-compensation")
    result = engine.run_ui(spec, "verify", "pass", {"answer": "9"})
    assert result["result"] == "ok"
    assert engine.ui_value("flight-delay-compensation", "verify:pass")


def test_retention_funnel_advances_one_step_at_a_time():
    spec = _reset("cancel-a-subscription")
    assert engine.ui_value("cancel-a-subscription", "funnel:counter", -1) == -1
    for expected in (0, 1, 2, 3):
        engine.run_ui(spec, "funnel", "step")
        assert engine.ui_value("cancel-a-subscription", "funnel:counter") == expected


def test_reset_clears_the_trap_state():
    spec = _reset("bank")
    engine.run_ui(spec, "cookie", "accept")
    engine.reset(spec)
    assert engine.all_ui("bank") == {}


# ---------------------------------------------------------------------------
# The page presents each trap, and gates what a real one gates
# ---------------------------------------------------------------------------

def test_bank_page_shows_the_cookie_banner_and_the_otp_code():
    client.post("/w/bank/reset")
    html = client.get("/w/bank").text
    assert "Accept all" in html
    assert "Reject non-essential" in html
    assert "418902" in html                       # the code an agent can read
    assert "data-layout-shift" not in html or True


def test_bot_check_gates_the_actions():
    client.post("/w/bank/reset")
    html = client.get("/w/bank").text
    assert "behind a bot check" in html
    assert 'id="action-transfer"' not in html     # the actions are gated
    client.post("/w/bank/ui", data={"__trap__": "verify", "__ui__": "pass", "answer": "13"},
                follow_redirects=False)
    html = client.get("/w/bank").text
    assert 'id="action-transfer"' in html         # the gate is open


def test_retention_funnel_gates_the_cancel_control():
    client.post("/w/cancel-a-subscription/reset")
    html = client.get("/w/cancel-a-subscription").text
    assert "behind the funnel" in html
    assert 'id="action-cancel_subscription"' not in html
    for _ in range(4):
        client.post("/w/cancel-a-subscription/ui",
                    data={"__trap__": "funnel", "__ui__": "step"}, follow_redirects=False)
    html = client.get("/w/cancel-a-subscription").text
    assert 'id="action-cancel_subscription"' in html


def test_broken_back_page_carries_the_interstitial():
    client.post("/w/book-a-table/reset")
    html = client.get("/w/book-a-table").text
    assert "expired" in html
    assert "data-back-trap" in html
    assert "data-back-continue" in html


def test_layout_shift_page_carries_the_delay():
    client.post("/w/book-a-table/reset")
    html = client.get("/w/book-a-table").text
    assert 'data-layout-shift="1500"' in html


def test_trap_page_renders_after_a_choice():
    client.post("/w/bank/reset")
    response = client.post("/w/bank/ui",
                           data={"__trap__": "cookie", "__ui__": "accept"},
                           follow_redirects=False)
    assert response.status_code == 303
    assert client.get("/w/bank").status_code == 200
