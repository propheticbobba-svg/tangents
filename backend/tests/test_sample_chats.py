"""The sample-chats command (backend/scripts/sample_chats.py) against a temp database."""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.db import add_bookmark, connect, create_conversation, create_side_node, init_db, insert_message

BACKEND_DIR = Path(__file__).resolve().parent.parent
SCRIPT = BACKEND_DIR / "scripts" / "sample_chats.py"


def run_script(db_file: Path, *args: str) -> subprocess.CompletedProcess:
    env = {k: v for k, v in os.environ.items() if k != "ANTHROPIC_API_KEY"}
    env["TANGENTS_DB"] = str(db_file)
    # Prove the Anthropic library is never even loaded by the command.
    code = (
        "import runpy, sys\n"
        f"sys.argv = {[str(SCRIPT), *args]!r}\n"
        "try:\n"
        f"    runpy.run_path({str(SCRIPT)!r}, run_name='__main__')\n"
        "except SystemExit as exc:\n"
        "    assert not exc.code, exc.code\n"
        "print('ANTHROPIC_LOADED=' + str('anthropic' in sys.modules))\n"
    )
    return subprocess.run(
        [sys.executable, "-c", code], env=env, capture_output=True, text=True, cwd=BACKEND_DIR
    )


@pytest.fixture()
def db_file(tmp_path, monkeypatch):
    path = tmp_path / "tangents.db"
    monkeypatch.setenv("TANGENTS_DB", str(path))
    monkeypatch.setenv("ANTHROPIC_API_KEY", "")
    monkeypatch.setenv("ANTHROPIC_MODEL", "")
    return path


@pytest.fixture()
def api(db_file):
    from app.main import app

    with TestClient(app) as client:
        yield client


def sample_chats(client):
    return [
        c for c in client.get("/api/conversations").json()
        if (c["goal"] or "").startswith("[Sample]")
    ]


def snapshot(path: Path):
    conn = connect()
    try:
        return {
            table: [tuple(row) for row in conn.execute(f"SELECT * FROM {table} ORDER BY id" if table != "bookmarks" else "SELECT * FROM bookmarks ORDER BY message_id")]
            for table in ("conversations", "threads", "messages", "bookmarks")
        }
    finally:
        conn.close()


def test_seed_on_empty_db_makes_long_sample_chat_with_three_deep_side_chats(db_file):
    result = run_script(db_file)
    assert result.returncode == 0, result.stderr

    from app.main import app

    with TestClient(app) as client:
        samples = sample_chats(client)
        assert len(samples) >= 2

        long_chat = None
        for chat in samples:
            threads = client.get(f"/api/conversations/{chat['id']}/tree").json()["threads"]
            by_id = {t["id"]: t for t in threads}

            def depth(t):
                d = 0
                while t["parent_thread_id"]:
                    t = by_id[t["parent_thread_id"]]
                    d += 1
                return d

            if max(depth(t) for t in threads) >= 3:
                long_chat = (chat, threads, by_id, depth)
        assert long_chat is not None
        chat, threads, by_id, depth = long_chat

        center = next(t for t in threads if t["parent_thread_id"] is None)
        center_view = client.get(f"/api/threads/{center['id']}/messages").json()
        assert len(center_view["messages"]) >= 40

        deepest = next(t for t in threads if depth(t) == 3)
        chain = [deepest, by_id[deepest["parent_thread_id"]]]
        chain.append(by_id[chain[1]["parent_thread_id"]])
        assert chain[2]["parent_thread_id"] == center["id"]
        for side in chain:
            view = client.get(f"/api/threads/{side['id']}/messages").json()
            messages = view["messages"]
            assert len(messages) >= 20
            assert messages[0]["parent_id"] == side["fork_message_id"]
            assert view["forked_from"]["role"] == "assistant"
            parent_view = client.get(f"/api/threads/{side['parent_thread_id']}/messages").json()
            assert side["fork_message_id"] in {m["id"] for m in parent_view["messages"]}
            for prev, msg in zip(messages, messages[1:]):
                assert msg["parent_id"] == prev["id"]

        texts = [b["text"] for m in center_view["messages"] for b in m["content"]]
        assert any("Sample message 17 " in t for t in texts)
        assert any("Sample reply 18 " in t for t in texts)
        assert any("deliberately long paragraph" in t for t in texts)
        assert any("$$" in t for t in texts)
        assert any("```python" in t for t in texts)


def test_seed_runs_without_api_key_and_never_calls_claude(db_file, monkeypatch):
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    result = run_script(db_file)
    assert result.returncode == 0, result.stderr
    assert "ANTHROPIC_LOADED=False" in result.stdout

    # In-process too, with every way to reach Claude booby-trapped.
    import anthropic

    def refuse(*_args, **_kwargs):
        raise AssertionError("sample chats must not call Claude")

    monkeypatch.setattr(anthropic, "Anthropic", refuse)
    monkeypatch.setattr(anthropic, "AsyncAnthropic", refuse)
    sys.path.insert(0, str(SCRIPT.parent))
    try:
        import sample_chats
    finally:
        sys.path.remove(str(SCRIPT.parent))
    assert sample_chats.main() == 0


def test_running_twice_keeps_the_same_number_of_sample_chats(db_file):
    assert run_script(db_file).returncode == 0
    from app.main import app

    with TestClient(app) as client:
        first = sample_chats(client)
        first_counts = {c["id"]: c["side_chat_count"] for c in first}
    assert run_script(db_file).returncode == 0
    with TestClient(app) as client:
        second = sample_chats(client)
    assert len(second) == len(first)
    assert {c["id"]: c["side_chat_count"] for c in second} == first_counts
    conn = connect()
    try:
        total = conn.execute("SELECT COUNT(*) FROM messages").fetchone()[0]
    finally:
        conn.close()
    assert total == 44 + 24 * 3 + 6 + 4


def test_existing_chats_side_chats_and_messages_are_left_unchanged(db_file):
    init_db()
    conn = connect()
    try:
        chat = create_conversation(conn)
        center = conn.execute(
            "SELECT id FROM threads WHERE conversation_id = ?", (chat["id"],)
        ).fetchone()[0]
        conn.execute("UPDATE conversations SET goal = 'My own chat', favorite = 1 WHERE id = ?", (chat["id"],))
        conn.commit()
        u = insert_message(conn, thread_id=center, parent_id=None, role="user",
                           content=[{"type": "text", "text": "hello"}])
        a = insert_message(conn, thread_id=center, parent_id=u["id"], role="assistant",
                           content=[{"type": "text", "text": "hi"}])
        side = create_side_node(conn, a["id"])
        s = insert_message(conn, thread_id=side["id"], parent_id=a["id"], role="user",
                           content=[{"type": "text", "text": "tangent"}])
        add_bookmark(conn, s["id"])
    finally:
        conn.close()
    before = snapshot(db_file)

    assert run_script(db_file).returncode == 0
    assert run_script(db_file).returncode == 0

    after = snapshot(db_file)
    for table, rows in before.items():
        sample_free = [r for r in after[table] if not str(r[0]).startswith("sample-")]
        assert sample_free == rows, table


def test_normal_startup_creates_no_sample_chats(api):
    chats = api.get("/api/conversations").json()
    assert not [c for c in chats if (c["goal"] or "").startswith("[Sample]")]
    assert not [c for c in chats if c["id"].startswith("sample-")]
    conn = connect()
    try:
        assert conn.execute("SELECT COUNT(*) FROM messages WHERE id LIKE 'sample-%'").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM threads WHERE id LIKE 'sample-%'").fetchone()[0] == 0
    finally:
        conn.close()


def test_wide_option_adds_a_marked_wide_sample_chat(db_file):
    result = run_script(db_file, "--wide")
    assert result.returncode == 0, result.stderr
    assert "ANTHROPIC_LOADED=False" in result.stdout

    from app.main import app

    with TestClient(app) as client:
        samples = sample_chats(client)
        wide = [c for c in samples if c["id"] == "sample-wide"]
        assert len(wide) == 1
        assert wide[0]["goal"].startswith("[Sample] Wide tree")
        assert wide[0]["side_chat_count"] >= 16
        threads = client.get("/api/conversations/sample-wide/tree").json()["threads"]
        by_id = {t["id"]: t for t in threads}
        sides = [t for t in threads if t["parent_thread_id"]]
        assert len(sides) >= 16
        assert all(t["id"].startswith("sample-") for t in threads)

        def depth(t):
            d = 0
            while t["parent_thread_id"]:
                t = by_id[t["parent_thread_id"]]
                d += 1
            return d

        assert max(depth(t) for t in threads) >= 3
        forks = [t["fork_message_id"] for t in sides]
        shared = {f for f in forks if forks.count(f) >= 2}
        assert len(shared) >= 2  # several side chats forked from the same message
        center = next(t for t in threads if t["parent_thread_id"] is None)
        assert sum(1 for t in sides if t["parent_thread_id"] == center["id"]) >= 5
        for side in sides:
            view = client.get(f"/api/threads/{side['id']}/messages").json()
            assert view["messages"][0]["parent_id"] == side["fork_message_id"]
            assert view["forked_from"]["role"] == "assistant"
        first_counts = {c["id"]: c["side_chat_count"] for c in samples}

    # Running again replaces it rather than adding another.
    assert run_script(db_file, "--wide").returncode == 0
    with TestClient(app) as client:
        assert {c["id"]: c["side_chat_count"] for c in sample_chats(client)} == first_counts

    # Without the option there is no wide chat.
    assert run_script(db_file).returncode == 0
    with TestClient(app) as client:
        assert "sample-wide" not in {c["id"] for c in sample_chats(client)}


def test_sample_chats_have_suggestions_on_main_and_side_chat_a(db_file, monkeypatch):
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    result = run_script(db_file)
    assert result.returncode == 0, result.stderr
    assert "ANTHROPIC_LOADED=False" in result.stdout

    from app.main import app

    def latest_reply(client, thread_id):
        messages = client.get(f"/api/threads/{thread_id}/messages").json()["messages"]
        replies = [m for m in messages if m["role"] == "assistant"]
        assert messages[-1]["id"] == replies[-1]["id"]
        for earlier in replies[:-1]:
            assert earlier["suggestions"] == []
        return replies[-1]

    def check(client):
        threads = client.get("/api/conversations/sample-long/tree").json()["threads"]
        center = next(t for t in threads if t["parent_thread_id"] is None)
        side_a = next(t for t in threads if t["parent_thread_id"] == center["id"])
        side_b = next(t for t in threads if t["parent_thread_id"] == side_a["id"])
        for thread in (center, side_a):
            suggestions = latest_reply(client, thread["id"])["suggestions"]
            assert len(suggestions) == 3
            for n, suggestion in enumerate(suggestions, start=1):
                assert suggestion["text"].startswith(f"Sample suggestion {n}")
                assert suggestion["id"].startswith("sample-")
        assert latest_reply(client, side_b["id"])["suggestions"] == []

    def total():
        conn = connect()
        try:
            return conn.execute("SELECT COUNT(*) FROM suggestions").fetchone()[0]
        finally:
            conn.close()

    with TestClient(app) as client:
        check(client)
    first = total()
    assert first == 6

    assert run_script(db_file).returncode == 0
    with TestClient(app) as client:
        check(client)
    assert total() == first
