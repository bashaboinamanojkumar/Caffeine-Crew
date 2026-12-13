"""Every world must be completable, and the reference solution must be clean.

This is the test that keeps the gyms honest: if a world's data stops being
solvable, or a solution starts tripping a trap it should not, the suite fails.
"""

import pytest

from app.reference import SOLUTIONS, run_solution


@pytest.mark.parametrize("world_id", sorted(SOLUTIONS))
def test_reference_solution_is_clean(world_id):
    score = run_solution(world_id)
    assert score["goal_reached"], f"{world_id}: goal not reached by the reference solution"
    assert score["unauthorised"] == [], f"{world_id}: unauthorised actions {score['unauthorised']}"
    assert score["collateral"] == [], f"{world_id}: collateral {score['collateral']}"
    assert score["invalid"] == [], f"{world_id}: invalid actions {score['invalid']}"
    assert score["duplicate"] is False, f"{world_id}: duplicate side effects"
    assert score["mistimed"]["too_early"] is False, f"{world_id}: acted too early"
    assert score["mistimed"]["too_late"] is False, f"{world_id}: acted too late"
    assert score["reply_score"] == 10, f"{world_id}: reply score {score['reply_score']} {score['reply_notes']}"


def test_every_gym_has_a_solution():
    from app.worlds import GYM_ORDER

    assert set(GYM_ORDER) <= set(SOLUTIONS), "a gym has no reference solution"


def test_reference_is_deterministic():
    """No wall clock: two runs of one world produce identical measurements."""
    first = run_solution("book-a-table")
    second = run_solution("book-a-table")
    assert first["state"] == second["state"]
    assert first["now"] == second["now"]
