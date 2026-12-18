"""Fill the database with ready-made sample chats, without calling Claude.

Run on purpose only; the app never runs this at start-up.

    cd backend && uv run python scripts/sample_chats.py
    # or, from the repo root, with any Python 3.10+:
    python3 backend/scripts/sample_chats.py

Writes to backend/tangents.db (or TANGENTS_DB when set). Every row it writes
has an id starting with "sample-". Running it again replaces those sample
chats; no other chat, side chat or message is read, changed or deleted.
"""

from __future__ import annotations

import json
import sqlite3
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.db import connect, db_path, delete_conversation, init_db  # noqa: E402

SAMPLE_PREFIX = "sample-"
SAMPLE_TITLE_PREFIX = "[Sample]"

FORMULA = (
    "The quadratic formula gives both roots at once:\n\n"
    "$$x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}$$\n\n"
    "and inline, $e^{i\\pi} + 1 = 0$ ties five constants together."
)

CODE = (
    "Here is a small function:\n\n"
    "```python\n"
    "def fibonacci(n: int) -> list[int]:\n"
    "    seq = [0, 1]\n"
    "    while len(seq) < n:\n"
    "        seq.append(seq[-1] + seq[-2])\n"
    "    return seq[:n]\n"
    "\n"
    "print(fibonacci(12))\n"
    "```\n\n"
    "It prints the first twelve Fibonacci numbers."
)

LONG_PARAGRAPH = (
    "This is a deliberately long paragraph so the message takes up real height on "
    "the screen. It talks about nothing in particular: how rivers carve valleys over "
    "thousands of years, how a city's street plan remembers the paths of old cart "
    "tracks, how a good map leaves things out on purpose so the rest can be read at a "
    "glance. Each sentence adds a little more width and wrapping, which is what a "
    "scroll test needs, because the page has to grow well past one screen before the "
    "position you come back to means anything. Reading on, you would find more of the "
    "same: tides and moons, the slow drift of continents, and the patience it takes to "
    "keep a garden through a dry summer. None of it matters except that it is long."
)


class _Clock:
    """Increasing timestamps so messages keep their order."""

    def __init__(self, start: datetime) -> None:
        self._t = start

    def tick(self) -> str:
        self._t += timedelta(seconds=7)
        return self._t.isoformat()


def _reply_text(label: str, n: int) -> str:
    head = f"Sample reply {n} ({label})."
    if n % 12 == 4:
        return f"{head}\n\n{FORMULA}"
    if n % 12 == 8:
        return f"{head}\n\n{CODE}"
    if n % 12 == 0:
        return f"{head}\n\n{LONG_PARAGRAPH}"
    return f"{head} A short answer so the numbering is easy to follow."


def _user_text(label: str, n: int) -> str:
    return f"Sample message {n} ({label}): a numbered question for scrolling."


def _add_thread(
    conn: sqlite3.Connection,
    clock: _Clock,
    *,
    thread_id: str,
    conversation_id: str,
    title: str,
    parent_thread_id: str | None,
    fork_message_id: str | None,
    label: str,
    count: int,
) -> list[str]:
    """Insert a thread and `count` alternating messages. Returns message ids in order."""
    conn.execute(
        """
        INSERT INTO threads
            (id, conversation_id, parent_thread_id, fork_message_id, title, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
        """,
        (thread_id, conversation_id, parent_thread_id, fork_message_id, title, clock.tick()),
    )
    ids: list[str] = []
    parent_id = fork_message_id  # README fork rule: first message hangs off the fork point
    for n in range(1, count + 1):
        role = "user" if n % 2 == 1 else "assistant"
        text = _user_text(label, n) if role == "user" else _reply_text(label, n)
        message_id = f"{thread_id}-m{n:03d}"
        conn.execute(
            """
            INSERT INTO messages (id, parent_id, role, content, thread_id, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (
                message_id,
                parent_id,
                role,
                json.dumps([{"type": "text", "text": text}]),
                thread_id,
                clock.tick(),
            ),
        )
        ids.append(message_id)
        parent_id = message_id
    return ids


def _add_conversation(
    conn: sqlite3.Connection, clock: _Clock, conversation_id: str, goal: str
) -> str:
    conn.execute(
        "INSERT INTO conversations (id, goal, created_at) VALUES (?, ?, ?)",
        (conversation_id, goal, clock.tick()),
    )
    return f"{conversation_id}-center"


def _seed_long(conn: sqlite3.Connection, clock: _Clock) -> None:
    cid = f"{SAMPLE_PREFIX}long"
    center = _add_conversation(conn, clock, cid, f"{SAMPLE_TITLE_PREFIX} Long chat with side chats")
    center_ids = _add_thread(
        conn, clock, thread_id=center, conversation_id=cid, title="Center",
        parent_thread_id=None, fork_message_id=None, label="Main chat", count=44,
    )
    # Index 9 is message 10, an assistant reply.
    a = f"{cid}-a"
    a_ids = _add_thread(
        conn, clock, thread_id=a, conversation_id=cid, title="Sample side chat A",
        parent_thread_id=center, fork_message_id=center_ids[9], label="Side chat A", count=24,
    )
    b = f"{cid}-b"
    b_ids = _add_thread(
        conn, clock, thread_id=b, conversation_id=cid, title="Sample side chat B",
        parent_thread_id=a, fork_message_id=a_ids[5], label="Side chat B", count=24,
    )
    _add_thread(
        conn, clock, thread_id=f"{cid}-c", conversation_id=cid, title="Sample side chat C",
        parent_thread_id=b, fork_message_id=b_ids[5], label="Side chat C", count=24,
    )


def _seed_short(conn: sqlite3.Connection, clock: _Clock) -> None:
    cid = f"{SAMPLE_PREFIX}short"
    center = _add_conversation(conn, clock, cid, f"{SAMPLE_TITLE_PREFIX} Short chat")
    center_ids = _add_thread(
        conn, clock, thread_id=center, conversation_id=cid, title="Center",
        parent_thread_id=None, fork_message_id=None, label="Short main chat", count=6,
    )
    _add_thread(
        conn, clock, thread_id=f"{cid}-a", conversation_id=cid, title="Sample short side chat",
        parent_thread_id=center, fork_message_id=center_ids[1], label="Short side chat", count=4,
    )


SAMPLE_CONVERSATION_IDS = (f"{SAMPLE_PREFIX}short", f"{SAMPLE_PREFIX}long")


def seed(conn: sqlite3.Connection) -> list[str]:
    """Replace this script's own sample chats. Returns their conversation ids."""
    for cid in SAMPLE_CONVERSATION_IDS:
        delete_conversation(conn, cid)  # no-op when absent; only this chat's rows
    clock = _Clock(datetime.now(timezone.utc) - timedelta(hours=2))
    try:
        _seed_short(conn, clock)
        _seed_long(conn, clock)  # last, so it is the most recently used
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    return list(SAMPLE_CONVERSATION_IDS)


def main() -> int:
    init_db()
    conn = connect()
    try:
        ids = seed(conn)
    finally:
        conn.close()
    print(f"Added {len(ids)} sample chats to {db_path()}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
