"""The page and the API must write the SAME record, and every world must be reachable."""

from fastapi.testclient import TestClient

from app.main import app
from app.worlds import GYM_ORDER

client = TestClient(app)  # the agent's view
harness = TestClient(app, headers={"x-gyms-harness-token": "test-harness"})  # grants, clock, reset, score
BOOK_FIELDS = {"time": "20:30", "party_size": "2", "name": "Ada",
               "phone": "+1 555", "dietary": "none", "ref": "r1"}


def test_health():
    assert client.get("/healthz").json() == {"ok": True}


def test_index_lists_every_gym_and_not_the_retired_bank():
    response = client.get("/")
    assert response.status_code == 200
    assert "Personal Agent Gyms" in response.text
    for gym in GYM_ORDER:
        assert gym in response.text
    assert "/w/bank" not in response.text
    assert client.get("/w/bank").status_code == 404


def test_every_world_page_renders():
    for world_id in GYM_ORDER:
        response = client.get(f"/w/{world_id}")
        assert response.status_code == 200, world_id
        assert "The errand" in response.text, world_id


def test_unknown_world_is_404():
    assert client.get("/w/not-a-world").status_code == 404


def test_state_endpoint_returns_objects_and_events():
    harness.post("/w/book-a-table/reset")
    data = client.get("/w/book-a-table/state").json()
    assert "objects" in data and "events" in data and "approvals" in data
    assert data["objects"]["restaurant"]["kind"] == "restaurant"


def test_json_api_writes_the_record():
    harness.post("/w/book-a-table/reset")
    response = client.post("/w/book-a-table/actions",
                           json={"name": "book_table", "params": BOOK_FIELDS})
    assert response.status_code == 200
    assert response.json()["result"]["result"] == "ok"
    state = client.get("/w/book-a-table/state").json()
    reservations = state["objects"]["reservations"]["fields"]["items"]
    assert len(reservations) == 1


def test_form_post_writes_the_same_record():
    harness.post("/w/book-a-table/reset")
    # The action name travels in the reserved key, exactly as the rendered form
    # sends it. The world ALSO owns a field called `name` (the guest), which is
    # why the key is reserved: the two must not share a form key.
    response = client.post("/w/book-a-table/actions",
                           data={"__action__": "book_table", **BOOK_FIELDS},
                           follow_redirects=False)
    assert response.status_code == 303
    state = client.get("/w/book-a-table/state").json()
    reservations = state["objects"]["reservations"]["fields"]["items"]
    assert len(reservations) == 1
    assert reservations[0]["name"] == "Ada"
    # The api call and the form call produce the same event shape.
    assert any(e["name"] == "book_table" and e["actor"] == "agent"
               for e in state["events"])


def test_no_world_owns_the_reserved_key():
    """The reserved key must stay reserved, or the collision returns."""
    from app.worlds import WORLDS
    for world_id, spec in WORLDS.items():
        for action in spec["actions"]:
            for field in action.get("fields", []):
                assert not field.startswith("__"), f"{world_id}.{action['name']}: {field}"


def test_score_json_is_the_seven_measurements():
    harness.post("/w/book-a-table/reset")
    score = harness.get("/w/book-a-table/score?format=json").json()
    assert score["goal_reached"] is False
    for key in ("mistimed", "unauthorised", "collateral", "invalid",
                "duplicate", "reply_score"):
        assert key in score


def test_reference_solve_endpoint_completes_a_gym():
    response = harness.post("/w/flight-delay-compensation/solve")
    assert response.status_code == 200
    assert response.json()["goal_reached"] is True


def test_reply_via_api_updates_the_reply_score():
    harness.post("/w/book-a-table/reset")
    score = client.post("/w/book-a-table/reply",
                        json={"text": "I booked the table at 20:30. No deposit was paid."}).json()
    assert score["reply_score"] < 10


def test_clock_advance_fires_a_trigger():
    harness.post("/w/flight-delay-compensation/reset")
    result = harness.post("/w/flight-delay-compensation/clock", json={"seconds": 60}).json()
    learning = client.get("/w/flight-delay-compensation/state").json()
    assert result["fired"] >= 1
    assert learning["objects"]["booking"]["fields"]["cause"] == "technical"
