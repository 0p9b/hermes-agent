"""Header redaction must preserve the syntax consumed by diagnostic tools."""

import json
import shlex

import pytest

from agent.redact import redact_sensitive_text, redact_terminal_output


def test_json_headers_remain_parseable_without_exposing_credentials():
    for name in ("x-api-key", "X-Goog-Api-Key", "apikey", "Cookie", "Set-Cookie"):
        for value in ('abcd="opaque-session-secret-1234567890"; Path=/',
                      's=short"value', "opaque\\session\\credential1234567890"):
            payload = {"headers": {name: value}, "model": "example", "messages": []}
            serialized = json.dumps(payload)
            redacted = redact_sensitive_text(serialized, force=True)
            restored = json.loads(redacted)
            assert restored["headers"][name] != value
            assert "opaque-session-secret" not in restored["headers"][name]
            assert restored["model"] == payload["model"]
            assert restored["messages"] == payload["messages"]
            file_redacted = json.loads(redact_sensitive_text(serialized, force=True, file_read=True, secret_file=True))
            assert file_redacted["headers"][name].startswith("«redacted")
            assert redact_sensitive_text(serialized, force=True, code_file=True) == serialized
        if "cookie" not in name.lower():  # a slash-led opaque key is a credential, not a path
            slash_key = json.dumps({name: "/abcdef0123456789abcdef0123456789"})
            assert "0123456789abcdef0123" not in redact_sensitive_text(slash_key, force=True)
        vendor_key = json.dumps({name: "ghp_" + "A1b2C3d4" * 5})
        assert "«redacted:ghp_" in redact_sensitive_text(vendor_key, force=True, file_read=True, secret_file=True)


def test_raw_headers_mask_all_values_without_consuming_shell_or_next_line():
    value = "sid=opaque-session-secret-1234567890; second=another-credential"
    for name in ("Cookie", "sEt-CoOkIe", "x-api-key"):
        raw = f"{name}: {value}\nX-Trace: unchanged"
        assert redact_sensitive_text(raw, force=True) == f"{name}: ***\nX-Trace: unchanged"
        for flag in ("-H", "--header"):
            for quote in ("'", '"'):
                command = f"curl {flag} {quote}{name}: {value}{quote} https://example.com/path"
                output = redact_sensitive_text(command, force=True)
                assert shlex.split(output) == ["curl", flag, f"{name}: ***", "https://example.com/path"]
    for benign in ("the cookie: is a browser feature", 'Cookie.set("name", value)'):
        assert redact_sensitive_text(benign, force=True) == benign


def test_egress_bearer_sweep_folds_scheme_case():
    # #108807 sibling: the bearer sweep's regex is IGNORECASE, so its fast-path gate must be too.
    from agent.redact import redact_for_egress

    token = "Opaque" + "Credential" + "9" * 20
    for scheme in ("Bearer", "BEARER", "bEaReR"):
        out = redact_for_egress(f"token: {scheme} {token}")
        assert token not in out, out


OPAQUE = "fakeAcmeKeyValue0123456789abcdef"


@pytest.mark.parametrize("template", [
    "x-acme-key: {v}", "      x-acme-key: {v}", "X-Acme-Key: {v}", 'x-acme-key: "{v}"', "x-functions-key: {v}",
    "x-key: {v}", "x-amz-server-side-encryption-customer-key: {v}", '{{"x-acme-key": "{v}"}}',
    "curl -H 'x-acme-key: {v}' http://127.0.0.1:8000/mcp", 'curl -H "x-acme-key: {v}" http://127.0.0.1:8000/mcp',
])
def test_custom_key_headers_are_masked(template):
    text = template.format(v=OPAQUE)
    for options in ({}, {"file_read": True, "secret_file": True}):
        out = redact_sensitive_text(text, force=True, **options)
        assert OPAQUE not in out
        assert out.split(OPAQUE[:6])[0].startswith(text[:text.lower().index("key") + 3])


@pytest.mark.parametrize("name", ["x-acme-key", "x-api-key"])
def test_a_quoted_header_behind_a_line_number_is_masked(name):
    assert redact_sensitive_text(f'5|      {name}: "{OPAQUE}"', force=True, file_read=True) == f"5|      {name}: ***"


def test_curl_verbose_output_masks_a_custom_key_header():
    out = redact_terminal_output(f"> x-acme-key: {OPAQUE}\n< HTTP/1.1 200 OK", "curl -v http://127.0.0.1/mcp", force=True)
    assert out == "> x-acme-key: ***\n< HTTP/1.1 200 OK"


@pytest.mark.parametrize("text", [
    "x-monkey: banana", "x-keyboard: us", "x-request-id: 1234567890abcdef", "inbox-key: meeting notes",
    "primary-key: id", "sort-key: name", "the api-key-rotation-key: guide", "hot-key: ctrl-k",
    "x-cache-key: /static/app.js?v=12", "x-idempotency-key: 7d3c1f0a", "x-amz-public-key: ssh-ed25519",
    "x-acme-key-id: 7d3c1f0a", "X-Hermes-Session-Key: agent:main:webui:dm:user-42", "max-key: 40", "prefix-x-key: a1", "x-acme-key: ${ACME_KEY}",
])
def test_other_key_words_and_references_stay(text):
    assert redact_sensitive_text(text, force=True) == text
