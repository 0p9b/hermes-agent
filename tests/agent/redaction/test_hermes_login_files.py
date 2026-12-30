"""Reading Hermes' own login files in the terminal shows no stored token, whatever its format."""

import json

import pytest

from agent.redact import redact_terminal_output

TOKEN = "q7Rk2LmZ9xWc4VbN8sTd3HfJ6gPy1AeU"
STORE = json.dumps({
    "version": 1,
    "providers": {"nous": {"access_token": TOKEN, "refresh_token": TOKEN, "expires_at": "2026-12-30T10:00:00Z"}},
    "credential_pool": {"nvidia": [{"label": "primary", "access_token": TOKEN, "request_count": 7}]},
}, indent=2)


@pytest.mark.parametrize("command", [
    "cat ~/.hermes/auth.json",
    "head -50 $HERMES_HOME/auth.json",
    "cat /home/me/.hermes/profiles/work/auth.json",
    "cat ~/.hermes/auth.json.corrupt",
    "cat ~/.hermes/.anthropic_oauth.json",
    "cat ~/.hermes/auth/google_oauth.json",
    "cat ~/.hermes/google_token.json",
    "cat ~/.hermes/mcp-tokens/linear.json",
])
def test_stored_tokens_are_masked(command):
    out = redact_terminal_output(STORE, command, force=True)
    assert TOKEN not in out
    shown = json.loads(out)
    assert shown["credential_pool"]["nvidia"][0]["label"] == "primary"
    assert shown["credential_pool"]["nvidia"][0]["request_count"] == 7
    assert shown["providers"]["nous"]["expires_at"] == "2026-12-30T10:00:00Z"


def test_the_resolved_home_is_recognised(tmp_path, monkeypatch):
    monkeypatch.setenv("HERMES_HOME", str(tmp_path / "data"))
    assert TOKEN not in redact_terminal_output(STORE, f"cat {tmp_path}/data/auth.json", force=True)


@pytest.mark.parametrize("name", [
    "config.yaml.bak", "config.yaml.bak-2026-07-24", "config.yaml.bak.20260901", "config.yaml.backup",
    "config.yaml.pre-upgrade", "config.yaml.orig", "config.yaml.old", "config.yaml.save", "config.yaml~",
])
def test_copies_of_the_config_are_masked_like_the_config(name):
    text = f"model:\n  default: gpt-5\n  api_key: {TOKEN}\n"
    out = redact_terminal_output(text, f"cat ~/.hermes/{name}", force=True)
    assert TOKEN not in out
    assert "default: gpt-5" in out
    assert redact_terminal_output(text, f"cat /srv/project/{name}", force=True) == text


def test_read_file_masks_a_copy_of_the_config(tmp_path, monkeypatch):
    from tools.builtin.files import tool

    home = tmp_path / ".hermes"
    home.mkdir()
    monkeypatch.setenv("HERMES_HOME", str(home))
    monkeypatch.setenv("TERMINAL_ENV", "local")
    copy = home / "config.yaml.bak"
    copy.write_text(f"model:\n  default: gpt-5\n  api_key: {TOKEN}\n", encoding="utf-8")
    out = tool.registry.dispatch("read_file", {"path": str(copy)}, task_id="config-copy")
    assert "default: gpt-5" in out
    assert TOKEN not in out


@pytest.mark.parametrize("command", [
    "cat tests/fixtures/auth.json", "cat ~/.hermes/skills/x/README.md", "cat ~/.hermes/config.yaml.pdf", "cat ~/.hermes/config.yaml.preview",
    "cat ~/.hermes/skills/x/google_oauth.json", "cat /srv/project/mcp-tokens/x.json",
])
def test_other_files_keep_their_text(command):
    text = '{"access_token": "test", "token": "example-value"}'
    assert redact_terminal_output(text, command, force=True) == text
