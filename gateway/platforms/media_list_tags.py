"""One ``MEDIA:`` keyword listing several files becomes one tag per file.

Models write ``MEDIA:"/a b.png" "/c d.png"``, ``MEDIA:/a.png, /b.png`` or ``MEDIA:["/a.png", "/b.png"]``.
The tag scanners in ``gateway/platforms/base.py`` read one path per keyword, so only the first file was sent
(none for an array) and the rest stayed in the message as text. Rewriting the list first lets every file go
through the scanners' normal checks.

A list member is a rooted path that is quoted or, when bare, ends in a file extension. Anything else ends the
list, so prose, a ``/command`` after the tag and a bare path with spaces keep the one-path reading.
"""

from __future__ import annotations

import re
from typing import Callable

_KEYWORD_RE = re.compile(r"MEDIA:[^\S\n]*")
_ROOT = r"(?:~/|/|[A-Za-z]:[/\\])"
_END = r"(?=[\s,.;:!?)\]]|<\||$)"
# A quote inside a name (``it's.png``) does not close it: a closing quote is followed by a separator.
_REF_RE = re.compile(
    rf"""(?P<q>[`"']){_ROOT}(?:(?!MEDIA:)[^\n])+?(?P=q){_END}|{_ROOT}(?:(?!MEDIA:)[^\s,`"'])*?\.[A-Za-z0-9]{{1,10}}{_END}""")
_SEPARATOR_RE = re.compile(r"[^\S\n]*,?[^\S\n]*")
_ARRAY_SEPARATOR_RE = re.compile(r"\s*,?\s*")


def _read_refs(text: str, pos: int, separator: re.Pattern[str]) -> tuple[list[str], int]:
    """The run of references at ``pos`` and the offset just past the last one."""
    refs: list[str] = []
    end = pos
    while ref := _REF_RE.match(text, pos):
        refs.append(ref.group())
        end = ref.end()
        gap = separator.match(text, end)
        pos = gap.end() if gap else end
    return refs, end


def _read_list(text: str, pos: int) -> tuple[list[str], int]:
    """``(references, end)`` of the list at ``pos``; no references when it holds none or only one bare path."""
    if text.startswith("[", pos):
        gap = _ARRAY_SEPARATOR_RE.match(text, pos + 1)
        refs, end = _read_refs(text, gap.end() if gap else pos + 1, _ARRAY_SEPARATOR_RE)
        close = _ARRAY_SEPARATOR_RE.match(text, end)
        end = close.end() if close else end
        return (refs, end + 1) if text.startswith("]", end) else ([], pos)
    refs, end = _read_refs(text, pos, _SEPARATOR_RE)
    return (refs, end) if len(refs) > 1 else ([], pos)


def expand_media_list_tags(text: str, mask: Callable[[str], str]) -> str:
    """``text`` with each listed file under its own ``MEDIA:`` tag. ``mask`` blanks code, quotes and stored
    JSON without moving offsets: a keyword in there is an example and stays as written."""
    if "MEDIA:" not in text:
        return text
    out: list[str] = []
    cursor = 0
    for keyword in _KEYWORD_RE.finditer(mask(text)):
        # The payload is read from ``text``: the mask also blanks a second backtick-quoted path.
        start = _KEYWORD_RE.match(text, keyword.start())
        refs, end = _read_list(text, start.end()) if start else ([], 0)
        if refs:
            out += [text[cursor:keyword.start()], " ".join(f"MEDIA:{ref}" for ref in refs)]
            cursor = end
    return "".join([*out, text[cursor:]]) if out else text
