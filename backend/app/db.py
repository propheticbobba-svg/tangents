"""SQLite storage. One file, no accounts."""

from __future__ import annotations

import json
import os
import sqlite3
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

BACKEND_DIR = Path(__file__).resolve().parent.parent

SCHEMA = """
CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    goal TEXT,
    created_at TEXT NOT NULL,
    favorite INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS threads (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id),
    parent_thread_id TEXT REFERENCES threads(id),
    fork_message_id TEXT REFERENCES messages(id),
    title TEXT NOT NULL,
    sketch TEXT,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    parent_id TEXT REFERENCES messages(id),
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    thread_id TEXT NOT NULL REFERENCES threads(id),
    created_at TEXT NOT NULL,
    is_note INTEGER NOT NULL DEFAULT 0,
    usage TEXT
);

CREATE INDEX IF NOT EXISTS idx_threads_conversation ON threads(conversation_id);
CREATE INDEX IF NOT EXISTS idx_messages_thread ON messages(thread_id);
CREATE INDEX IF NOT EXISTS idx_messages_parent ON messages(parent_id);

CREATE TABLE IF NOT EXISTS documents (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id),
    filename TEXT NOT NULL,
    title TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chunks (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES documents(id),
    conversation_id TEXT NOT NULL REFERENCES conversations(id),
    ord INTEGER NOT NULL,
    heading TEXT NOT NULL,
    text TEXT NOT NULL,
    embedding BLOB NOT NULL
);

CREATE TABLE IF NOT EXISTS bookmarks (
    message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS suggestions (
    id TEXT PRIMARY KEY,
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    ord INTEGER NOT NULL,
    text TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_suggestions_message ON suggestions(message_id);
CREATE INDEX IF NOT EXISTS idx_documents_conversation ON documents(conversation_id);
CREATE INDEX IF NOT EXISTS idx_chunks_conversation ON chunks(conversation_id);

CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
    text,
    chunk_id UNINDEXED,
    conversation_id UNINDEXED
);
"""


def db_path() -> Path:
    override = os.environ.get("TANGENTS_DB")
    if override:
        return Path(override)
    return BACKEND_DIR / "tangents.db"


def connect() -> sqlite3.Connection:
    conn = sqlite3.connect(db_path())
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def _threads_has_sketch(conn: sqlite3.Connection) -> bool:
    columns = conn.execute("PRAGMA table_info(threads)").fetchall()
    return any(row["name"] == "sketch" for row in columns)


def migrate_threads_sketch(conn: sqlite3.Connection) -> None:
    """Add threads.sketch on databases created before the column existed."""
    if _threads_has_sketch(conn):
        return
    conn.execute("ALTER TABLE threads ADD COLUMN sketch TEXT")
    conn.commit()


def migrate_conversations_favorite(conn: sqlite3.Connection) -> None:
    """Add conversations.favorite on databases created before the column existed."""
    columns = conn.execute("PRAGMA table_info(conversations)").fetchall()
    if any(row["name"] == "favorite" for row in columns):
        return
    conn.execute("ALTER TABLE conversations ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0")
    conn.commit()


def init_db() -> None:
    path = db_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = connect()
    try:
        conn.executescript(SCHEMA)
        migrate_threads_sketch(conn)
        migrate_conversations_favorite(conn)
        conn.commit()
    finally:
        conn.close()


def now() -> str:
    return datetime.now(timezone.utc).isoformat()


def new_id() -> str:
    return uuid.uuid4().hex


def _message_from_row(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "parent_id": row["parent_id"],
        "role": row["role"],
        "content": json.loads(row["content"]),
        "thread_id": row["thread_id"],
        "created_at": row["created_at"],
        "is_note": bool(row["is_note"]),
        "usage": json.loads(row["usage"]) if row["usage"] else None,
    }


def _thread_from_row(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "conversation_id": row["conversation_id"],
        "parent_thread_id": row["parent_thread_id"],
        "fork_message_id": row["fork_message_id"],
        "title": row["title"],
        "sketch": row["sketch"],
        "created_at": row["created_at"],
    }


def _conversation_from_row(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "goal": row["goal"],
        "created_at": row["created_at"],
        "favorite": bool(row["favorite"]),
    }


def text_of(content: list[dict]) -> str:
    parts: list[str] = []
    for block in content:
        if block.get("type") == "text" and block.get("text"):
            parts.append(block["text"])
    return "\n".join(parts)


def short_title(text: str) -> str:
    collapsed = " ".join(text.split())
    if len(collapsed) <= 40:
        return collapsed
    return collapsed[:40].rstrip() + "…"


def snippet(text: str | None, limit: int = 120) -> str | None:
    if not text:
        return None
    collapsed = " ".join(text.split())
    if len(collapsed) <= limit:
        return collapsed
    return collapsed[:limit].rstrip() + "…"


def create_conversation(conn: sqlite3.Connection) -> dict[str, Any]:
    conversation_id = new_id()
    thread_id = new_id()
    created_at = now()
    conn.execute(
        "INSERT INTO conversations (id, goal, created_at) VALUES (?, NULL, ?)",
        (conversation_id, created_at),
    )
    conn.execute(
        """
        INSERT INTO threads
            (id, conversation_id, parent_thread_id, fork_message_id, title, created_at)
        VALUES (?, ?, NULL, NULL, 'Center', ?)
        """,
        (thread_id, conversation_id, created_at),
    )
    conn.commit()
    return get_conversation(conn, conversation_id)


def list_conversations(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    rows = conn.execute(
        """
        SELECT c.*,
               MAX(
                   c.created_at,
                   COALESCE((SELECT MAX(m.created_at) FROM messages m
                             JOIN threads t ON t.id = m.thread_id
                             WHERE t.conversation_id = c.id), c.created_at),
                   COALESCE((SELECT MAX(t.created_at) FROM threads t
                             WHERE t.conversation_id = c.id), c.created_at)
               ) AS last_used_at,
               (SELECT COUNT(*) FROM threads t
                WHERE t.conversation_id = c.id AND t.parent_thread_id IS NOT NULL
               ) AS side_chat_count
        FROM conversations c
        ORDER BY c.favorite DESC, last_used_at DESC, c.created_at DESC, c.id DESC
        """
    ).fetchall()
    conversations = []
    for row in rows:
        conversation = _conversation_from_row(row)
        conversation["goal_snippet"] = snippet(conversation["goal"], 80)
        conversation["last_used_at"] = row["last_used_at"]
        conversation["side_chat_count"] = row["side_chat_count"]
        conversations.append(conversation)
    return conversations


def get_conversation(conn: sqlite3.Connection, conversation_id: str) -> dict[str, Any] | None:
    row = conn.execute(
        "SELECT * FROM conversations WHERE id = ?", (conversation_id,)
    ).fetchone()
    if row is None:
        return None
    conversation = _conversation_from_row(row)
    conversation["goal_snippet"] = snippet(conversation["goal"], 80)
    return conversation


def update_goal(conn: sqlite3.Connection, conversation_id: str, goal: str) -> dict[str, Any] | None:
    if get_conversation(conn, conversation_id) is None:
        return None
    conn.execute(
        "UPDATE conversations SET goal = ? WHERE id = ?",
        (goal, conversation_id),
    )
    conn.commit()
    return get_conversation(conn, conversation_id)


def set_favorite(
    conn: sqlite3.Connection, conversation_id: str, favorite: bool
) -> dict[str, Any] | None:
    if get_conversation(conn, conversation_id) is None:
        return None
    conn.execute(
        "UPDATE conversations SET favorite = ? WHERE id = ?",
        (1 if favorite else 0, conversation_id),
    )
    conn.commit()
    return get_conversation(conn, conversation_id)


def delete_conversation(conn: sqlite3.Connection, conversation_id: str) -> bool:
    """Remove a conversation and every thread, message, and document that belongs to it.

    Threads point at messages and messages point at threads, so the foreign
    keys have to be cleared before either table can be deleted.
    """
    if get_conversation(conn, conversation_id) is None:
        return False
    conn.execute(
        """
        UPDATE threads
        SET fork_message_id = NULL, parent_thread_id = NULL
        WHERE conversation_id = ?
        """,
        (conversation_id,),
    )
    conn.execute(
        """
        UPDATE messages
        SET parent_id = NULL
        WHERE thread_id IN (SELECT id FROM threads WHERE conversation_id = ?)
        """,
        (conversation_id,),
    )
    conn.execute(
        """
        DELETE FROM bookmarks
        WHERE message_id IN (
            SELECT m.id FROM messages m
            JOIN threads t ON t.id = m.thread_id
            WHERE t.conversation_id = ?
        )
        """,
        (conversation_id,),
    )
    conn.execute(
        """
        DELETE FROM suggestions
        WHERE message_id IN (
            SELECT m.id FROM messages m
            JOIN threads t ON t.id = m.thread_id
            WHERE t.conversation_id = ?
        )
        """,
        (conversation_id,),
    )
    conn.execute(
        """
        DELETE FROM messages
        WHERE thread_id IN (SELECT id FROM threads WHERE conversation_id = ?)
        """,
        (conversation_id,),
    )
    conn.execute("DELETE FROM threads WHERE conversation_id = ?", (conversation_id,))
    conn.execute("DELETE FROM chunks_fts WHERE conversation_id = ?", (conversation_id,))
    conn.execute("DELETE FROM chunks WHERE conversation_id = ?", (conversation_id,))
    conn.execute("DELETE FROM documents WHERE conversation_id = ?", (conversation_id,))
    conn.execute("DELETE FROM conversations WHERE id = ?", (conversation_id,))
    conn.commit()
    return True


def delete_thread(conn: sqlite3.Connection, thread_id: str) -> bool | None:
    """Remove a side node and every node forked under it.

    A child cannot outlive its parent: its fork message and context path live
    in the parent. Threads point at messages and messages point at threads, so
    the foreign keys inside the subtree have to be cleared before either table
    can be deleted. Returns False when the thread does not exist, and None when
    it is the center node.
    """
    thread = get_thread(conn, thread_id)
    if thread is None:
        return False
    if thread["parent_thread_id"] is None:
        return None

    subtree = {thread_id}
    growing = True
    while growing:
        growing = False
        for item in list_threads(conn, thread["conversation_id"]):
            parent_id = item["parent_thread_id"]
            if parent_id in subtree and item["id"] not in subtree:
                subtree.add(item["id"])
                growing = True
    ids = tuple(subtree)
    placeholders = ", ".join("?" for _ in ids)
    conn.execute(
        f"""
        UPDATE threads
        SET fork_message_id = NULL, parent_thread_id = NULL
        WHERE id IN ({placeholders})
        """,
        ids,
    )
    conn.execute(
        f"""
        UPDATE messages
        SET parent_id = NULL
        WHERE thread_id IN ({placeholders})
        """,
        ids,
    )
    conn.execute(
        f"""
        DELETE FROM bookmarks
        WHERE message_id IN (SELECT id FROM messages WHERE thread_id IN ({placeholders}))
        """,
        ids,
    )
    conn.execute(
        f"""
        DELETE FROM suggestions
        WHERE message_id IN (SELECT id FROM messages WHERE thread_id IN ({placeholders}))
        """,
        ids,
    )
    conn.execute(f"DELETE FROM messages WHERE thread_id IN ({placeholders})", ids)
    conn.execute(f"DELETE FROM threads WHERE id IN ({placeholders})", ids)
    conn.commit()
    return True


def get_thread(conn: sqlite3.Connection, thread_id: str) -> dict[str, Any] | None:
    row = conn.execute("SELECT * FROM threads WHERE id = ?", (thread_id,)).fetchone()
    if row is None:
        return None
    return _thread_from_row(row)


def list_threads(conn: sqlite3.Connection, conversation_id: str) -> list[dict[str, Any]]:
    rows = conn.execute(
        "SELECT * FROM threads WHERE conversation_id = ? ORDER BY created_at ASC, id ASC",
        (conversation_id,),
    ).fetchall()
    return [_thread_from_row(row) for row in rows]


def center_thread(conn: sqlite3.Connection, conversation_id: str) -> dict[str, Any] | None:
    row = conn.execute(
        """
        SELECT * FROM threads
        WHERE conversation_id = ? AND parent_thread_id IS NULL
        """,
        (conversation_id,),
    ).fetchone()
    if row is None:
        return None
    return _thread_from_row(row)


def create_side_node(conn: sqlite3.Connection, fork_message_id: str) -> dict[str, Any] | None:
    message = get_message(conn, fork_message_id)
    if message is None:
        return None
    if message["role"] != "assistant":
        raise ValueError("Side nodes can only be forked from an assistant message")
    parent = get_thread(conn, message["thread_id"])
    if parent is None:
        return None
    thread_id = new_id()
    created_at = now()
    conn.execute(
        """
        INSERT INTO threads
            (id, conversation_id, parent_thread_id, fork_message_id, title, created_at)
        VALUES (?, ?, ?, ?, 'Side node', ?)
        """,
        (thread_id, parent["conversation_id"], parent["id"], fork_message_id, created_at),
    )
    conn.commit()
    return get_thread(conn, thread_id)


def get_message(conn: sqlite3.Connection, message_id: str) -> dict[str, Any] | None:
    row = conn.execute("SELECT * FROM messages WHERE id = ?", (message_id,)).fetchone()
    if row is None:
        return None
    return _message_from_row(row)


def messages_in_thread(conn: sqlite3.Connection, thread_id: str) -> list[dict[str, Any]]:
    rows = conn.execute(
        """
        SELECT * FROM messages
        WHERE thread_id = ?
        ORDER BY created_at ASC, id ASC
        """,
        (thread_id,),
    ).fetchall()
    return [_message_from_row(row) for row in rows]


def messages_in_conversation(conn: sqlite3.Connection, conversation_id: str) -> list[dict[str, Any]]:
    rows = conn.execute(
        """
        SELECT m.* FROM messages m
        JOIN threads t ON t.id = m.thread_id
        WHERE t.conversation_id = ?
        ORDER BY m.created_at ASC, m.id ASC
        """,
        (conversation_id,),
    ).fetchall()
    return [_message_from_row(row) for row in rows]


def latest_in_thread(conn: sqlite3.Connection, thread_id: str) -> dict[str, Any] | None:
    messages = messages_in_thread(conn, thread_id)
    if not messages:
        return None
    return messages[-1]


def next_parent_id(conn: sqlite3.Connection, thread: dict[str, Any]) -> str | None:
    latest = latest_in_thread(conn, thread["id"])
    if latest is not None:
        return latest["id"]
    return thread["fork_message_id"]


def insert_message(
    conn: sqlite3.Connection,
    *,
    thread_id: str,
    parent_id: str | None,
    role: str,
    content: list[dict],
    is_note: bool = False,
    usage: dict | None = None,
) -> dict[str, Any]:
    message_id = new_id()
    created_at = now()
    conn.execute(
        """
        INSERT INTO messages
            (id, parent_id, role, content, thread_id, created_at, is_note, usage)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            message_id,
            parent_id,
            role,
            json.dumps(content),
            thread_id,
            created_at,
            1 if is_note else 0,
            json.dumps(usage) if usage is not None else None,
        ),
    )
    conn.commit()
    message = get_message(conn, message_id)
    assert message is not None
    return message


def delete_message(conn: sqlite3.Connection, message_id: str) -> None:
    conn.execute("DELETE FROM bookmarks WHERE message_id = ?", (message_id,))
    conn.execute("DELETE FROM suggestions WHERE message_id = ?", (message_id,))
    conn.execute("DELETE FROM messages WHERE id = ?", (message_id,))
    conn.commit()


def add_suggestions(conn: sqlite3.Connection, message_id: str, texts: list[str]) -> None:
    """Store suggested side chat questions for a reply. They are not message content."""
    created_at = now()
    for ord_, text in enumerate(texts):
        conn.execute(
            """
            INSERT INTO suggestions (id, message_id, ord, text, created_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (new_id(), message_id, ord_, text, created_at),
        )
    conn.commit()


def suggestions_for(conn: sqlite3.Connection, message_id: str) -> list[dict[str, str]]:
    rows = conn.execute(
        "SELECT id, text FROM suggestions WHERE message_id = ? ORDER BY ord ASC, id ASC",
        (message_id,),
    ).fetchall()
    return [{"id": row["id"], "text": row["text"]} for row in rows]


def delete_suggestion(conn: sqlite3.Connection, suggestion_id: str) -> bool:
    """Mark a suggestion used by removing it. False if there is no such suggestion."""
    cursor = conn.execute("DELETE FROM suggestions WHERE id = ?", (suggestion_id,))
    conn.commit()
    return cursor.rowcount > 0


def add_bookmark(conn: sqlite3.Connection, message_id: str) -> bool:
    """Bookmark a message. Doing it twice keeps one bookmark. False if no such message."""
    if get_message(conn, message_id) is None:
        return False
    conn.execute(
        "INSERT OR IGNORE INTO bookmarks (message_id, created_at) VALUES (?, ?)",
        (message_id, now()),
    )
    conn.commit()
    return True


def remove_bookmark(conn: sqlite3.Connection, message_id: str) -> None:
    conn.execute("DELETE FROM bookmarks WHERE message_id = ?", (message_id,))
    conn.commit()


def bookmarked_ids(conn: sqlite3.Connection, thread_id: str) -> set[str]:
    rows = conn.execute(
        """
        SELECT b.message_id FROM bookmarks b
        JOIN messages m ON m.id = b.message_id
        WHERE m.thread_id = ?
        """,
        (thread_id,),
    ).fetchall()
    return {row["message_id"] for row in rows}


def list_bookmarks(conn: sqlite3.Connection, conversation_id: str) -> list[dict[str, Any]] | None:
    """One chat's bookmarks across its center and side nodes, oldest message first."""
    if get_conversation(conn, conversation_id) is None:
        return None
    rows = conn.execute(
        """
        SELECT m.id AS message_id, m.role, m.content, m.created_at,
               t.id AS thread_id, t.title, t.parent_thread_id
        FROM bookmarks b
        JOIN messages m ON m.id = b.message_id
        JOIN threads t ON t.id = m.thread_id
        WHERE t.conversation_id = ?
        ORDER BY m.created_at ASC, m.id ASC
        """,
        (conversation_id,),
    ).fetchall()
    return [
        {
            "message_id": row["message_id"],
            "thread_id": row["thread_id"],
            "thread_title": row["title"],
            "is_side_node": row["parent_thread_id"] is not None,
            "role": row["role"],
            "snippet": snippet(text_of(json.loads(row["content"])), 160) or "",
            "created_at": row["created_at"],
        }
        for row in rows
    ]


def rename_thread(conn: sqlite3.Connection, thread_id: str, title: str) -> None:
    conn.execute("UPDATE threads SET title = ? WHERE id = ?", (title, thread_id))
    conn.commit()


def set_thread_sketch(conn: sqlite3.Connection, thread_id: str, sketch: str) -> None:
    conn.execute("UPDATE threads SET sketch = ? WHERE id = ?", (sketch, thread_id))
    conn.commit()


def fork_position(conn: sqlite3.Connection, thread: dict[str, Any]) -> int | None:
    if thread["fork_message_id"] is None or thread["parent_thread_id"] is None:
        return None
    parent_messages = messages_in_thread(conn, thread["parent_thread_id"])
    for index, message in enumerate(parent_messages):
        if message["id"] == thread["fork_message_id"]:
            return index
    return None


def ancestry(conn: sqlite3.Connection, thread: dict[str, Any]) -> list[dict[str, str]]:
    chain: list[dict[str, str]] = []
    seen: set[str] = set()
    current: dict[str, Any] | None = thread
    while current is not None and current["id"] not in seen:
        seen.add(current["id"])
        chain.append({"id": current["id"], "title": current["title"]})
        parent_id = current["parent_thread_id"]
        current = get_thread(conn, parent_id) if parent_id else None
    chain.reverse()
    return chain


def thread_view(conn: sqlite3.Connection, thread: dict[str, Any]) -> dict[str, Any]:
    forked_from = None
    fork_snippet = None
    if thread["fork_message_id"]:
        forked_from = get_message(conn, thread["fork_message_id"])
        if forked_from is not None:
            fork_snippet = snippet(text_of(forked_from["content"]))
    view = dict(thread)
    view["fork_snippet"] = fork_snippet
    view["fork_position"] = fork_position(conn, thread)
    marked = bookmarked_ids(conn, thread["id"])
    messages = [
        {**m, "bookmarked": m["id"] in marked, "suggestions": []}
        for m in messages_in_thread(conn, thread["id"])
    ]
    # Suggested side chats are served on the thread's latest reply only.
    for message in reversed(messages):
        if message["role"] == "assistant":
            message["suggestions"] = suggestions_for(conn, message["id"])
            break
    if forked_from is not None:
        forked_from = {
            **forked_from,
            "bookmarked": forked_from["id"] in bookmarked_ids(conn, forked_from["thread_id"]),
            "suggestions": [],
        }
    return {
        "thread": view,
        "messages": messages,
        "forked_from": forked_from,
        "ancestry": ancestry(conn, thread),
    }


def tree(conn: sqlite3.Connection, conversation_id: str) -> dict[str, Any] | None:
    conversation = get_conversation(conn, conversation_id)
    if conversation is None:
        return None
    threads = []
    for thread in list_threads(conn, conversation_id):
        item = dict(thread)
        item["fork_position"] = fork_position(conn, thread)
        item["fork_snippet"] = None
        if thread["fork_message_id"]:
            message = get_message(conn, thread["fork_message_id"])
            if message is not None:
                item["fork_snippet"] = snippet(text_of(message["content"]))
        threads.append(item)
    return {
        "conversation_id": conversation_id,
        "goal": conversation["goal"],
        "threads": threads,
    }


SEARCH_LIMIT = 50


def _match_snippet(text: str, words: list[str], width: int = 160) -> str:
    collapsed = " ".join(text.split())
    if len(collapsed) <= width:
        return collapsed
    pos = collapsed.lower().find(words[0])
    if pos < 0:
        pos = 0
    start = max(0, pos - width // 4)
    end = min(len(collapsed), start + width)
    start = max(0, end - width)
    piece = collapsed[start:end].strip()
    return ("…" if start > 0 else "") + piece + ("…" if end < len(collapsed) else "")


def search_messages(
    conn: sqlite3.Connection, query: str, limit: int = SEARCH_LIMIT
) -> dict[str, Any]:
    """Messages whose visible text holds every word of the query, newest first.

    Only text blocks count (text_of), so thinking, document passages, web
    results and encrypted content never match.
    """
    words = query.lower().split()
    clauses = ["m.role IN ('user', 'assistant')"]
    params: list[Any] = []
    for word in words:
        if json.dumps(word)[1:-1] == word:
            escaped = word.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
            clauses.append("LOWER(m.content) LIKE ? ESCAPE '\\'")
            params.append(f"%{escaped}%")
    rows = conn.execute(
        f"""
        SELECT m.id AS message_id, m.role, m.content, m.created_at,
               t.id AS thread_id, t.title, t.parent_thread_id,
               c.id AS conversation_id, c.goal
        FROM messages m
        JOIN threads t ON t.id = m.thread_id
        JOIN conversations c ON c.id = t.conversation_id
        WHERE {" AND ".join(clauses)}
        ORDER BY m.created_at DESC, m.id DESC
        """,
        params,
    )
    results: list[dict[str, Any]] = []
    truncated = False
    # Per-chat totals count every match, including those past the row cap.
    # Rows arrive newest first, so a chat's first match is its newest.
    totals: dict[str, dict[str, Any]] = {}
    for row in rows:
        text = text_of(json.loads(row["content"]))
        lowered = text.lower()
        if not words or not all(word in lowered for word in words):
            continue
        chat = totals.get(row["conversation_id"])
        if chat is None:
            chat = totals[row["conversation_id"]] = {
                "conversation_id": row["conversation_id"],
                "conversation_name": snippet(row["goal"], 80) or "Untitled",
                "total": 0,
                "latest_at": row["created_at"],
            }
        chat["total"] += 1
        if len(results) >= limit:
            truncated = True
            continue
        results.append(
            {
                "conversation_id": row["conversation_id"],
                "conversation_name": snippet(row["goal"], 80) or "Untitled",
                "thread_id": row["thread_id"],
                "thread_title": row["title"],
                "is_side_node": row["parent_thread_id"] is not None,
                "message_id": row["message_id"],
                "role": row["role"],
                "created_at": row["created_at"],
                "snippet": _match_snippet(text, words),
            }
        )
    chats = sorted(totals.values(), key=lambda chat: chat["latest_at"], reverse=True)
    chats.sort(key=lambda chat: chat["total"], reverse=True)
    return {"query": query, "results": results, "truncated": truncated, "chats": chats}


def note_user_message(conn: sqlite3.Connection, thread: dict[str, Any], text: str) -> dict[str, Any]:
    """Seed the goal from the center node's first user message.

    A first turn is marked so the caller can name the node after a successful
    reply. Returns undo info so a failed turn can clear that goal. The title
    stays the placeholder until that reply is saved.
    """
    undo: dict[str, Any] = {}
    count = conn.execute(
        "SELECT COUNT(*) AS n FROM messages WHERE thread_id = ?",
        (thread["id"],),
    ).fetchone()["n"]
    if count != 1:
        return undo
    undo["first_turn"] = True
    if thread["parent_thread_id"] is None:
        conversation = get_conversation(conn, thread["conversation_id"])
        if conversation is not None and conversation["goal"] is None:
            undo["clear_goal"] = conversation["id"]
            conn.execute(
                "UPDATE conversations SET goal = ? WHERE id = ?",
                (text, conversation["id"]),
            )
            conn.commit()
    return undo


def undo_user_message(conn: sqlite3.Connection, thread_id: str, undo: dict[str, Any]) -> None:
    if "title" in undo:
        rename_thread(conn, thread_id, undo["title"])
    if "clear_goal" in undo:
        conn.execute(
            "UPDATE conversations SET goal = NULL WHERE id = ?",
            (undo["clear_goal"],),
        )
        conn.commit()
