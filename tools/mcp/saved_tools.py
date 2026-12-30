"""Tools registered from a server's last successful connection, until it answers in this process."""

import logging
import threading
from typing import Callable, Iterable

from tools.mcp.models import get_runtime_store

logger = logging.getLogger("tools.mcp.client")
_store = get_runtime_store()

saved_tools_lock = threading.RLock()  # taken before ``_store.lock``: a stand-in never lands on a live registration
stand_ins: set = set()  # servers whose registered tools are the saved ones: they have not answered in this process
saved_list_changes: dict = {}  # server -> (tools it had beyond its saved list, saved ones it no longer had)


def settle_saved_tools(server_name: str, key, live_names: Iterable[str], deregister: Callable) -> None:
    """*key* is connected and *live_names* are registered: drop what stood in for them, and the tools it no longer
    serves. Chats that started on the saved list keep it (``agent.tool_snapshot``)."""
    live = set(live_names)
    with saved_tools_lock:
        with _store.lock:
            _store.lazy_configs.pop(key, None)
            stale_fingerprint = _store.lazy_fingerprints.pop(key, None)
            cached_names = _store.lazy_tool_names.pop(key, None) or []
            phantom_names = [n for n in cached_names if n not in live]
            if key in stand_ins:
                stand_ins.discard(key)
                saved_list_changes[key] = (live - set(cached_names), set(phantom_names))
        for tool_name in phantom_names:
            deregister(key, tool_name)
    if phantom_names:
        logger.info("MCP server '%s': deregistered %d phantom cached tool(s) not served live (stale schema-cache "
                    "fingerprint %s): %s", server_name, len(phantom_names), stale_fingerprint, ", ".join(phantom_names))
