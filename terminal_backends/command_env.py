"""Variables the profile's config keeps from the commands an agent runs on this host, beyond the
credential lists of ``local_env_policy``: ``terminal.env_passthrough`` may allow each of them again.

Applied to the environment a command starts from (terminal, background jobs, file search,
``execute_code``, ``no_agent`` cron scripts), not in the shared scrub: that also builds the environment
of Hermes' own workers, which need these values to sign in."""

import logging
import re
from collections.abc import Mapping
from pathlib import Path

from agent.secret_scope import current_secret_scope
from hermes_cli import managed_scope
from hermes_cli.config import cfg_get
from hermes_cli.config_backend import ConfigBackendUnavailable
from hermes_cli.config_effective import load_user_config_effective
from hermes_cli.env_loader import source_supplied_names
from hermes_cli.profile_env import is_global_env
from hermes_constants import get_hermes_home, get_routing_process_hermes_home, hermes_home_key
from session_rules.local_create import is_secret_env_name
from terminal_backends.env_passthrough import is_env_passthrough
from terminal_backends.local_env_policy import _is_terminal_first_party_env, _profile_alias_lookups

logger = logging.getLogger(__name__)

# What azure-identity signs in to Azure Foundry with. Withheld only from a profile that signs in this way:
# they are also the standard sign-in of Terraform and Azure SDK scripts. The client and tenant ids are no secrets.
_ENTRA_SIGN_IN_ENV = frozenset({"AZURE_CLIENT_SECRET", "AZURE_CLIENT_CERTIFICATE_PASSWORD",
                                "AZURE_CLIENT_CERTIFICATE_PATH", "AZURE_FEDERATED_TOKEN_FILE"})


def _signs_in_with_entra(config_path: Path | None = None) -> bool:
    """Whether the bound profile's config, or the one at *config_path*, sets ``model.auth_mode: entra_id``."""
    try:
        model = load_user_config_effective(config_path, want_deepcopy=False).get("model")
    except (Exception, ConfigBackendUnavailable) as exc:  # health: allow BLE001 -- an unknown sign-in is withheld
        logger.warning("Cannot read model.auth_mode; commands run without the AZURE_* sign-in variables: %s", exc)
        return True
    return isinstance(model, dict) and str(model.get("auth_mode") or "").strip().lower() == "entra_id"


def _entra_names() -> frozenset[str]:
    if _signs_in_with_entra():
        return _ENTRA_SIGN_IN_ENV
    launch = get_routing_process_hermes_home()
    if hermes_home_key(get_hermes_home()) != hermes_home_key(launch) and _signs_in_with_entra(launch / "config.yaml"):
        # Served by another profile's process, whose sign-in is in the process environment. A value the
        # served profile sets itself is its own.
        return _ENTRA_SIGN_IN_ENV - {name.upper() for name in current_secret_scope() or {}}
    return frozenset()


# Safe-looking prefixes also admit an operator's own names (``USER_PASS``, ``HOME_DB_URL``), so a password suffix
# or a database URL with a password in it still withholds one. A bare "PASS" substring would hit
# COMPASS_DIR (session_rules.local_create); other URL schemes stay, a package index may need its login.
# The password is the login's (clients accept a raw ``@`` in the user name and ``/?#`` or a space in the
# password, so only a port or a list of hosts after the ``:`` rules one out) or a query field's (MySQL
# numbers them for multi-factor logins: ``password1=``). SQL Server
# puts ``;name=value`` settings right after the host, where an ``@`` belongs to a setting and not to a login.
_DB_URL_PASSWORD_RE = re.compile(
    r"[\s\"']*(?:(?:jdbc|r2dbcs?):(?:[\w-]+:)?)?"
    r"(?:postgres(?:ql)?|postgis|cockroachdb|mysql2?|mariadb|mssql|(?P<settings>sqlserver)|oracle|clickhouse|mongodb|rediss?|amqps?)"
    r"(?:[+:][\w.-]+)*://(?:(?(settings)(?![^:;/?#@\s]*(?::\d+)?;[\w\s]+=))"
    r"[^:/?#\[\s]*:(?!\d+(?:,[^/?#@\s]*)?(?:[/?#]|['\"]?[;,]?\s))[^\r\n]+@"
    r"|[^\r\n]*[?&;]\s*\w*(?:password|passwd|pwd)\d*\s*=[ \t]*[^&;\s])", re.IGNORECASE)


def holds_password(name: str, value: str) -> bool:
    return name.upper().endswith("_PASS") or _DB_URL_PASSWORD_RE.match(value) is not None


# Hermes' own settings whose names only look like a credential: a ``hermes`` a command runs reads them.
_HERMES_SETTINGS = frozenset({"HERMES_SESSION_KEY", "HERMES_SHARED_AUTH_DIR"})
_LAST_STRICT: dict[str, bool] = {}  # home key -> the last answer read from a config that could be read


def _strict_filter() -> bool:
    """``terminal.env_filter: strict``. An unknown value is strict too: a misspelling must not switch the
    filter off. While a config file cannot be read, the last answer stays."""
    key = hermes_home_key()
    try:
        config = load_user_config_effective(want_deepcopy=False)
    except (Exception, ConfigBackendUnavailable):  # health: allow BLE001 -- unknown means strict, see above
        logger.warning("Cannot read terminal.env_filter", exc_info=True)
        return _LAST_STRICT.get(key, True)
    try:  # the loader goes on without a managed file it cannot read
        config = managed_scope.apply_managed_overlay(config, strict=True)
    except Exception:  # health: allow BLE001 -- whatever the managed read raises, the last answer stays
        if key in _LAST_STRICT:
            return _LAST_STRICT[key]
    value = cfg_get(config, "terminal", "env_filter")
    text = "default" if value is None or value is False else str(value).strip().lower() or "default"
    if text not in ("default", "strict"):
        logger.warning("terminal.env_filter must be default or strict, not %r: using strict", value)
    _LAST_STRICT[key] = text != "default"
    return _LAST_STRICT[key]


def _credential_like(env: Mapping[str, str]) -> set[str]:
    """The names of *env* that ``execute_code`` would withhold as a credential, plus every name an external
    secret source supplied. Process-wide settings and the Buzz carve-out stay."""
    supplied = {name.upper() for name in source_supplied_names()}
    return {name for name, value in env.items()
            if (is_secret_env_name(name) or holds_password(name, value or "") or name.upper() in supplied)
            and name.upper() not in _HERMES_SETTINGS and not is_global_env(name)
            and not _is_terminal_first_party_env(name)}


def withheld_from_commands(env: Mapping[str, str]) -> frozenset[str]:
    """The names a command must not get, upper-folded: those of *env*, and the fixed ones whether *env*
    holds them or not, because a login profile may export them."""
    names = _credential_like(env) if _strict_filter() else set()
    if entra := _entra_names():
        aliases = _profile_alias_lookups()  # ``<NAME>_<PROFILE>`` is the same credential
        names |= {*entra, *(name for name in env if any(of(name) in entra for of in aliases))}
    return frozenset(name.upper() for name in names if not is_env_passthrough(name))


def drop_withheld_from_commands(env: dict[str, str]) -> dict[str, str]:
    """Drop :func:`withheld_from_commands` from *env* in place; returns *env*."""
    withheld = withheld_from_commands(env)
    for name in [name for name in env if name.upper() in withheld]:
        del env[name]
    return env
