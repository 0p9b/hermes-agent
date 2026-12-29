"""Goal turns that ended with no answer from the model: re-prompt a bounded number of times, then pause.

Such a turn is no evidence for the judge, and whatever text it carries is Hermes' own notice.
Inspired by Codex CLI 0.155 (openai/codex#44320: goals block after three empty continuations).
"""
from __future__ import annotations

from typing import Any

MAX_CONSECUTIVE_EMPTY_TURNS = 3


def no_answer(result: Any, *, goal_wake: bool = False) -> str:
    """``"empty"``: the model owed the goal an answer and gave none. ``"silent"``: it had nothing to add
    to a background notice, which is no goal turn. ``""``: anything else, a failed or stopped turn too.

    An empty reply to a prompt runs the retries first (the final text is then the runtime's "no reply"
    notice). An internal wake ends quietly at once, whether a notice or a goal continuation: only the
    gateway sends continuations that way, so it says which (``goal_wake``)."""
    if not isinstance(result, dict) or result.get("failed") or result.get("interrupted"):
        return ""
    reason = result.get("turn_exit_reason")
    if reason == "notification_no_reply":
        return "empty" if goal_wake else "silent"
    return "empty" if reason == "empty_response_exhausted" else ""


def note_reply(mgr: Any) -> None:
    """A real reply ends the streak of empty turns, judged or not (``GoalManager.note_reply``)."""
    if mgr.state is not None and mgr.state.consecutive_empty_turns:
        mgr.state.consecutive_empty_turns = 0
        mgr._save()


def quiet(mgr: Any, held: dict[str, Any] | None) -> dict[str, Any]:
    """An unanswered turn that costs and says nothing: under a hold it changed nothing, and a silent notice
    only restarts a loop nothing holds (a goal held for subagents has no continuation waiting)."""
    from hermes_cli.goals.manager import _decision
    if held:
        return dict(held, message="")
    return _decision("active", True, mgr.next_continuation_prompt(), "silent", "nothing to add to a notice", "")


def decide(mgr: Any, state: Any) -> dict[str, Any]:
    """The post-turn decision for one more empty turn (already counted in ``turns_used``)."""
    from hermes_cli.goals.manager import _decision
    state.consecutive_empty_turns += 1
    n, cap = state.consecutive_empty_turns, MAX_CONSECUTIVE_EMPTY_TURNS
    reason = f"empty response ({n} in a row)"
    state.last_verdict, state.last_reason = "continue", reason
    if n >= cap:
        return mgr._pause_decision(
            f"agent returned empty responses {n} turns in a row", "continue", reason,
            f"⏸ Goal paused — the model returned an empty response {n} turns in a row. Check the model and "
            "provider (/model), then /goal resume to keep going, or /goal clear to stop.")
    if state.turns_used >= state.max_turns:
        return mgr._budget_pause(state, "continue", reason)
    mgr._save()
    return _decision("active", True, mgr.next_continuation_prompt(), "continue", reason,
                     f"↻ Empty response ({n}/{cap}), asking again ({state.turns_used}/{state.max_turns})")
