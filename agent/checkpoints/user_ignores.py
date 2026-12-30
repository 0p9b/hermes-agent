"""Files the user's own git settings ignore, which a whole-folder rollback leaves alone.

The checkpoint store runs with the user's git config hidden, so rules kept in ``.git/info/exclude`` or
the global ``core.excludesFile`` do not reach it: such files are in the snapshots, and a rollback put
their old content back over the user's edits. The user's git is asked at rollback time, so snapshots
taken before a rule existed are covered too. The snapshots keep the files: one can still be restored
by name.
"""

import os
import subprocess

from hermes_cli._subprocess_compat import selected_git_env, windows_hide_flags
from hermes_platform.resolver.git import resolve_usable_git

_TIMEOUT_S = 30
_REPO_ENV = ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_NAMESPACE", "GIT_ALTERNATE_OBJECT_DIRECTORIES")


def config_ignored(working_dir: str, paths: list[str]) -> set[str]:
    """The ``paths`` (relative to ``working_dir``) that ``info/exclude`` or ``core.excludesFile`` ignores.

    A file the project tracks is not ignored. ``.gitignore`` matches are left out: the store reads those
    files itself, and a rollback may be undoing a change to one. Empty outside a git repository, and when
    the enclosing one ignores ``working_dir`` itself: that says nothing about the files of the project in it.
    """
    from terminal_backends.local import build_subprocess_env

    env = selected_git_env(build_subprocess_env(scrub_secrets=False, inherit_profile_home=False))
    env = {key: value for key, value in env.items() if key not in _REPO_ENV}
    git = resolve_usable_git(env)
    if git is None or not paths:
        return set()
    try:
        # fsmonitor off: git would run the program a repository's own config names.
        out = subprocess.run(
            [git, "-c", "core.fsmonitor=false", "check-ignore", "-v", "-z", "--stdin"],
            input=b"\0".join(map(os.fsencode, [".", *paths])), capture_output=True, env=env, cwd=working_dir,
            timeout=_TIMEOUT_S, creationflags=windows_hide_flags(), check=False).stdout
    except (OSError, subprocess.TimeoutExpired):
        return set()
    fields = [os.fsdecode(field) for field in out.split(b"\0")]
    # Records are (source, line, pattern, path). A project .gitignore has a relative source; a global
    # excludes file may have that name too, but is named by its full path.
    found = {path for source, pattern, path in zip(fields[0::4], fields[2::4], fields[3::4])
             if not pattern.startswith("!")
             and (os.path.isabs(source) or os.path.basename(source) != ".gitignore")}
    return set() if "." in found else found
