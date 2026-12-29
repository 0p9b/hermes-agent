"""A goal turn the model answers with nothing is counted, not judged; the third in a row pauses the goal."""
import asyncio
import queue
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from hermes_cli.goals import GoalManager, manager as goals

NOTICE = "\u26a0\ufe0f The model didn't produce a final reply, even after retries."


@pytest.fixture
def judge(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    goals._DB_CACHE.clear()
    judge = MagicMock(return_value=("continue", "more to do", False, None, False))
    monkeypatch.setattr(goals, "judge_goal", judge)
    yield judge
    goals._DB_CACHE.clear()


def test_third_empty_turn_in_a_row_pauses_and_a_real_reply_or_resume_restarts_the_count(judge):
    sid = "empty-streak"
    GoalManager(sid).set("write the file")

    def turn(text):  # a fresh manager per turn, as every surface builds one: the count must be saved
        return GoalManager(sid).evaluate_after_turn(text)

    assert [turn(text)["should_continue"] for text in ("", "", "wrote half", "", "")] == [True] * 5
    assert judge.call_count == 1  # only the real reply
    paused = turn("")
    assert (paused["status"], paused["should_continue"], judge.call_count) == ("paused", False, 1)
    GoalManager(sid).resume()
    assert turn("")["should_continue"] is True
    GoalManager(sid).wait_for_seconds(600)  # a reply the judge never sees still ends the streak
    turn("still waiting on the build")
    assert GoalManager(sid).state.consecutive_empty_turns == 0


@pytest.mark.parametrize("surface", ["gateway", "cli", "tui"])
def test_surfaces_count_an_empty_turn_and_never_judge_its_notice(judge, monkeypatch, surface):
    """An empty turn reaches the count on every surface: the notice after retries, and on the gateway the
    quiet end of the goal's own wake. A failed turn does not, nor does a background notice the model had
    nothing to add to: that one only restarts a loop nothing holds, and says nothing."""
    sid = "empty-" + surface
    GoalManager(sid).set("write the file")
    notices = []

    def finish(reason, text, wake=None, **flags):
        result = {"final_response": text, "completed": True, "turn_exit_reason": reason, **flags}
        if surface == "gateway":
            from gateway.config import Platform
            from gateway.run import GatewayRunner
            from gateway.session_results import execution_result
            runner = GatewayRunner.__new__(GatewayRunner)
            runner.config = {}
            entry = SimpleNamespace(session_id=sid, session_key="k")
            monkeypatch.setattr(GatewayRunner, "async_session_store",
                                SimpleNamespace(get_or_create_session=AsyncMock(return_value=entry)))
            runner._defer_goal_status_notice_after_delivery = AsyncMock(
                side_effect=lambda _source, text, **_: notices.append(text))
            runner._queue_goal_continuation = AsyncMock()
            runner._goal_judge_runtime = MagicMock()

            async def inline(fn, *args):
                return fn(*args)
            runner._run_in_executor_with_context = inline
            token = execution_result.set({"result": result})
            try:
                asyncio.run(runner._run_post_turn_hooks(
                    agent_result=text, source=SimpleNamespace(platform=Platform.TELEGRAM, chat_id="c"), is_internal=False,
                    event=SimpleNamespace(message_id=wake)))
            finally:
                execution_result.reset(token)
            return runner._queue_goal_continuation.await_count
        if surface == "cli":
            from cli import HermesCLI
            cli = HermesCLI.__new__(HermesCLI)
            cli._pending_input, cli.session_id, cli.agent = queue.Queue(), sid, None
            cli._goal_manager = GoalManager(sid)
            cli.conversation_history = [{"role": "assistant", "content": "an earlier reply"}]
            cli._chat_resolve_interrupt(SimpleNamespace(result=result), None, None, text)
            monkeypatch.setattr("cli._cprint", notices.append)
            cli._maybe_continue_goal_after_turn()
            return cli._pending_input.qsize()
        from tui_gateway import server
        monkeypatch.setattr(server, "_emit", lambda *a, **k: notices.append(a))
        status = "interrupted" if flags.get("interrupted") else "error" if flags.get("failed") else "complete"
        return int(bool(server._goal_followup_after_turn("tab", {"session_key": sid}, result, status, text)))

    assert finish("empty_response_exhausted", NOTICE, failed=True) == 0
    assert GoalManager(sid).state.turns_used == 0
    GoalManager(sid).wait_for_seconds(600)
    assert finish("notification_no_reply", "") == 0
    GoalManager(sid).stop_waiting()
    assert [finish("notification_no_reply", "") for _ in range(3)] == [1, 1, 1]
    assert GoalManager(sid).state.turns_used == 0 and not notices
    assert finish("empty_response_exhausted", NOTICE) == 1
    wake = ("notification_no_reply", "", '["goal-continuation", "k", "round:1"]') if surface == "gateway" else ("empty_response_exhausted", NOTICE)
    assert finish(*wake) == 1
    assert finish(*wake) == 0
    assert GoalManager(sid).state.status == "paused"
    judge.assert_not_called()
