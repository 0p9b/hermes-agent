"""Goal turns that ended with no answer from the model: re-prompt a bounded number of times, then pause.

Such a turn is no evidence for the judge, and whatever text it carries is Hermes' own notice.
Inspired by Codex CLI 0.155 (openai/codex#44320: goals block after three empty continuations).
"""
from __future__ import annotations

from typing import Any

MAX_CONSECUTIVE_EMPTY_TURNS = 3
# ``turn_exit_reason`` of a turn the model answered with nothing: retries spent on a person's message
# (the final text is then the runtime's "no reply" notice), or an empty reply to an automatic prompt.
_EMPTY_EXITS = frozenset({"empty_response_exhausted", "notification_no_reply"})


def ended_empty(result: Any) -> bool:
    """Whether a turn that ran to its end got no answer. A failed or stopped turn never counts."""
    return (isinstance(result, dict) and result.get("turn_exit_reason") in _EMPTY_EXITS
            and not result.get("failed") and not result.get("interrupted"))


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
