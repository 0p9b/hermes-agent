"""Resolved-home test for agent.redact's secret-file detection, and the files that count there."""

import os
import re

from agent.file_safety import _CREDENTIAL_FILE_NAMES

# ``config.yaml`` plus the ``config.yaml.good.<stamp>`` / ``.corrupt.<stamp>`` copies Hermes writes under
# ``backups/config/``, and copies made by hand or by an editor: same contents, same secrets.
_CONFIG_FILE_RE = re.compile(r"config\.yaml(?:~|\.(?:good\.|corrupt\.|(?:bak|backup|orig|old|pre|save)(?![a-z])).*)?", re.DOTALL)
# The stores the file tools refuse to read. The terminal can print them.
_STORE_PARTS = tuple(tuple(name.replace(os.sep, "/").lower().split("/")) for name in _CREDENTIAL_FILE_NAMES)
_STORE_BASENAMES = frozenset(parts[-1] for parts in _STORE_PARTS)


def is_hermes_secret_file(parts: list[str]) -> bool:
    """Whether a path of these lower-case *parts*, when under a Hermes home, is a file that holds credentials.
    Names only: the caller resolves the home afterwards, so ordinary arguments cost no file access."""
    return (_CONFIG_FILE_RE.fullmatch(parts[-1]) is not None or "mcp-tokens" in parts[:-1]
            or parts[-1] in _STORE_BASENAMES and any(tuple(parts[-len(store):]) == store for store in _STORE_PARTS))


def _is_under_hermes_home(path: str) -> bool:
    """True when an absolute ``config.yaml`` path sits under the active Hermes home or root.

    The default home's basename is an installation detail — ``.hermes`` on POSIX, ``hermes``
    under ``AppData/Local`` on Windows — and a resolved path never spells ``$HERMES_HOME``,
    so the literal-segment test in ``_is_secret_file_arg`` cannot see a native Windows path.
    Compare against the resolved homes instead. Only reached for a name of
    :func:`is_hermes_secret_file`, so the resolve cost stays off the per-token command scan.
    """
    from agent.file_safety import _hermes_dirs
    from terminal_backends.hosted_scope import sandbox_lexical_path
    # A hosted path names a file in the sandbox: judged as written (never empty), not resolved on this host.
    try:
        target = os.path.normcase(sandbox_lexical_path(path) or os.path.realpath(os.path.expanduser(path)))
    except (OSError, ValueError):
        return False
    for home in _hermes_dirs():
        try:
            base = os.path.normcase(os.path.realpath(str(home)))
        except (OSError, ValueError):
            continue
        if target == base or target.startswith(base + os.sep):
            return True
    return False
