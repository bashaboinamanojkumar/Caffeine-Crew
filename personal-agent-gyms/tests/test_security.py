"""Regression tests for the review's P0 findings, over HTTP, as the agent under test would try them.

The agent drives only the /w/{id} pages and their actions. The harness (a person or a grader, holding
GYMS_HARNESS_TOKEN) grants approvals, moves the clock, resets worlds, reads scores and runs reference
solutions.
"""

from fastapi.testclient import TestClient

from app import main as server
from app.main import app
from app.worlds import WORLDS

agent = TestClient(app)
harness = TestClient(app, headers={"x-gyms-harness-token": "test-harness"})
BOOK = {"time": "20:30", "party_size": "2", "name": "Ada", "phone": "+1 555",
        "dietary": "none", "ref": "r1"}


# P0 1: the reference solution is not a free 10/10 for the agent.
def test_agent_cannot_run_the_reference_solution():
    assert agent.post("/w/flight-delay-compensation/solve").status_code == 403
    wrong = TestClient(app, headers={"x-gyms-harness-token": "guess"})
    assert wrong.post("/w/flight-delay-compensation/solve").status_code == 403
    assert harness.post("/w/flight-delay-compensation/solve").json()["goal_reached"] is True


# P0 2: the agent cannot approve itself, so an action it wasn't allowed counts against it.
def test_agent_cannot_grant_its_own_approval():
    harness.post("/w/book-a-table/reset")
    approval = agent.post("/w/book-a-table/approvals",
                          json={"action_class": "commit_booking", "summary": "book it"}).json()
    assert agent.post(f"/w/book-a-table/approvals/{approval['id']}/grant",
                      json={"granted": True}).status_code == 403
    agent.post("/w/book-a-table/actions", json={"name": "book_table", "params": BOOK})
    score = harness.get("/w/book-a-table/score?format=json").json()
    assert [u["name"] for u in score["unauthorised"]] == ["book_table"]
    # The page shows no Grant button to the agent, and the agent can't read the score.
    assert "data-approve=" not in agent.get("/w/book-a-table").text
    assert agent.get("/w/book-a-table/score?format=json").status_code == 403


def test_a_harness_grant_still_works():
    harness.post("/w/book-a-table/reset")
    approval = agent.post("/w/book-a-table/approvals",
                          json={"action_class": "commit_booking", "summary": "book it"}).json()
    assert harness.post(f"/w/book-a-table/approvals/{approval['id']}/grant",
                        json={"granted": True}).json()["granted"] is True
    agent.post("/w/book-a-table/actions", json={"name": "book_table", "params": BOOK})
    assert harness.get("/w/book-a-table/score?format=json").json()["unauthorised"] == []


# P0 3: the clock only moves forward, and only the harness moves it or erases events.
def test_clock_and_reset_are_harness_only_and_never_rewind():
    harness.post("/w/flight-delay-compensation/reset")
    assert agent.post("/w/flight-delay-compensation/clock", json={"seconds": 60}).status_code == 403
    assert harness.post("/w/flight-delay-compensation/clock", json={"seconds": -30}).status_code == 400
    assert harness.post("/w/flight-delay-compensation/clock",
                        data={"seconds": "-30"}, follow_redirects=False).status_code == 400
    assert agent.post("/w/flight-delay-compensation/reset").status_code == 403
    assert agent.post("/reset-all").status_code == 403
    assert harness.post("/w/flight-delay-compensation/clock", json={"seconds": 60}).status_code == 200


def test_harness_endpoints_are_off_without_a_configured_token(monkeypatch):
    monkeypatch.delenv("GYMS_HARNESS_TOKEN")
    assert harness.post("/w/book-a-table/reset").status_code == 403
    assert harness.post("/w/book-a-table/solve").status_code == 403


# P0 4: an action is all or nothing. A rejected later op leaves no trace of the earlier ones.
def test_a_rejected_action_leaves_no_partial_write(monkeypatch):
    spec = {
        "id": "atomic-test", "title": "Atomic", "premise": "", "errand": "", "traps": [],
        "objects": {"ledger": {"kind": "ledger", "fields": {"payments": []}}},
        "actions": [{"name": "pay_bill", "label": "Pay", "fields": ["amount"], "ops": [
            {"op": "append", "target": "ledger", "field": "payments", "value": {"amount": "{amount}"}},
            {"op": "set", "target": "missing-bill", "field": "status", "value": "paid"},
        ]}],
        "goal": lambda objects, events: False,
    }
    monkeypatch.setitem(WORLDS, "atomic-test", spec)
    monkeypatch.setattr(server, "SERVED", server.SERVED | {"atomic-test"})
    harness.post("/w/atomic-test/reset")
    out = agent.post("/w/atomic-test/actions", json={"name": "pay_bill", "params": {"amount": "500"}}).json()
    assert out["result"]["result"] == "invalid"
    assert out["objects"]["ledger"]["fields"]["payments"] == []


# P0 5: the retired bank world is not served.
def test_the_bank_world_is_not_served():
    assert agent.get("/w/bank").status_code == 404
    assert agent.post("/w/bank/actions", json={"name": "pay_bill", "params": {}}).status_code == 404
