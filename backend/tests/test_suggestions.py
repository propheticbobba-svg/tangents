"""Suggested side chat questions on Claude's replies (GHOST-1).

Claude is faked: the chat stream is replaced and the Haiku client used for
titles and sketches is replaced, and every request to either is counted.
"""

from __future__ import annotations

import json

import pytest
from fastapi.testclient import TestClient

from app.db import connect
from app.llm import (
    QUESTION_MAX_CHARS,
    SKETCH_INSTRUCTION,
    SKETCH_MAX_TOKENS,
    TITLE_INSTRUCTION,
)
from tests.test_api import create_conversation, parse_sse, walk

GOOD_NOTES = (
    "Working through how photosynthesis stores energy.\n"
    "Side questions:\n"
    "- What is a chloroplast exactly?\n"
    '- "Why is the light green?"\n'
    "- what is a chloroplast exactly?\n"
    "- " + ("How does the Calvin cycle fit in " * 8) + "\n"
)


class _Block:
    def __init__(self, text: str):
        self.text = text

    def model_dump(self, exclude_none=True):
        return {"type": "text", "text": self.text}


class FakeClaude:
    """Counts every request: the chat stream and each Haiku call."""

    def __init__(self, notes: str = GOOD_NOTES, reply: str = "Plants turn light into sugar."):
        self.notes = notes
        self.reply = reply
        self.stream_calls: list[dict] = []
        self.create_calls: list[dict] = []
        self.messages = self

    @property
    def total(self) -> int:
        return len(self.stream_calls) + len(self.create_calls)

    # Haiku client (titles and sketches)
    def create(self, **kwargs):
        self.create_calls.append(kwargs)
        prompt = kwargs["messages"][0]["content"]
        text = "Photosynthesis basics" if prompt.startswith(TITLE_INSTRUCTION) else self.notes
        return type("Response", (), {"content": [_Block(text)], "stop_reason": "end_turn"})()

    # Chat stream
    def stream_chat(self, path, goal, model=None, web=False, docs=False, effort=None,
                    extended_thinking=False, charts=False, learning_map=None):
        self.stream_calls.append({"path": path, "learning_map": learning_map})
        yield {"type": "delta", "text": self.reply}
        yield {
            "type": "done",
            "content": [{"type": "text", "text": self.reply}],
            "usage": {"input_tokens": 1, "output_tokens": 1},
        }


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("TANGENTS_DB", str(tmp_path / "tangents.db"))
    monkeypatch.setenv("ANTHROPIC_API_KEY", "")
    monkeypatch.setenv("ANTHROPIC_MODEL", "")
    from app.main import app

    with TestClient(app) as test_client:
        yield test_client


@pytest.fixture()
def claude(monkeypatch):
    fake = FakeClaude()
    monkeypatch.setattr("app.main.get_context", walk)
    monkeypatch.setattr("app.main.stream_chat", fake.stream_chat)
    monkeypatch.setattr("app.llm.require_config", lambda: None)
    monkeypatch.setattr("app.llm._client", lambda: fake)
    return fake


def send(client, thread_id, content, **extra):
    response = client.post(f"/api/threads/{thread_id}/messages", json={"content": content, **extra})
    assert response.status_code == 200
    return parse_sse(response.text)


def done_of(events):
    names = [name for name, _ in events]
    assert "error" not in names, events
    return next(data for name, data in events if name == "done")


def messages_of(client, thread_id):
    return client.get(f"/api/threads/{thread_id}/messages").json()["messages"]


def stored_count() -> int:
    conn = connect()
    try:
        return conn.execute("SELECT COUNT(*) FROM suggestions").fetchone()[0]
    finally:
        conn.close()


def test_done_reply_carries_two_or_three_clean_suggestions(client, claude):
    _, center = create_conversation(client)
    done = done_of(send(client, center, "How do plants eat?"))
    suggestions = done["suggestions"]
    assert 2 <= len(suggestions) <= 3
    texts = [s["text"] for s in suggestions]
    for text in texts:
        assert text.strip()
        assert "\n" not in text
        assert len(text) <= QUESTION_MAX_CHARS
        assert not text.startswith('"')
    assert len({t.lower() for t in texts}) == len(texts)
    assert texts[:2] == ["What is a chloroplast exactly?", "Why is the light green?"]
    assert all(s["id"] for s in suggestions)
    # The saved reply carries the same ones.
    latest = messages_of(client, center)[-1]
    assert latest["id"] == done["id"]
    assert latest["suggestions"] == suggestions


def test_suggestions_add_no_claude_requests(client, claude):
    _, on_center = create_conversation(client)
    _, off_center = create_conversation(client)
    # First turns (title + sketch) and second turns (sketch only), on vs off.
    for content in ("How do plants eat?", "And at night?"):
        before = claude.total
        done_of(send(client, on_center, content))
        with_suggestions = claude.total - before

        before = claude.total
        done_of(send(client, off_center, content, suggestions=False))
        without_suggestions = claude.total - before

        assert with_suggestions == without_suggestions
    assert messages_of(client, on_center)[-1]["suggestions"]
    assert messages_of(client, off_center)[-1]["suggestions"] == []


def test_turn_with_suggestions_off_stores_none_and_updates_sketch(client, claude):
    claude.notes = "Looking at how plants make food."
    _, center = create_conversation(client)
    done = done_of(send(client, center, "How do plants eat?", suggestions=False))
    assert done["suggestions"] == []
    view = client.get(f"/api/threads/{center}/messages").json()
    assert view["thread"]["sketch"] == "Looking at how plants make food."
    assert view["messages"][-1]["suggestions"] == []
    assert stored_count() == 0
    sketch_call = claude.create_calls[-1]
    # The sketch request goes out exactly as it did before suggestions existed.
    assert sketch_call["messages"][0]["content"].startswith(f"{SKETCH_INSTRUCTION}\n\n")
    assert sketch_call["max_tokens"] == SKETCH_MAX_TOKENS
    assert "Side questions" not in sketch_call["messages"][0]["content"]


@pytest.mark.parametrize(
    "notes",
    [
        "Looking at how plants make food.",
        "Looking at how plants make food.\nSide questions:\n1. not a dash line\n* nor this\n-no space",
        "Looking at how plants make food.\nSide questions:\n- Only one usable?\n- \n- \"\"\n- only one usable?",
    ],
    ids=["missing", "malformed", "fewer-than-two"],
)
def test_missing_malformed_or_too_few_suggestions_keep_the_turn(client, claude, notes):
    claude.notes = notes
    _, center = create_conversation(client)
    events = send(client, center, "How do plants eat?")
    done = done_of(events)  # also asserts no error event
    assert done["suggestions"] == []
    assert done["role"] == "assistant"
    view = client.get(f"/api/threads/{center}/messages").json()
    assert [m["role"] for m in view["messages"]] == ["user", "assistant"]
    assert view["messages"][-1]["id"] == done["id"]
    assert view["messages"][-1]["suggestions"] == []
    assert view["thread"]["sketch"] == "Looking at how plants make food."
    assert stored_count() == 0


def test_only_the_latest_reply_serves_suggestions(client, claude):
    _, center = create_conversation(client)
    first = done_of(send(client, center, "How do plants eat?"))
    assert first["suggestions"]
    second = done_of(send(client, center, "And at night?"))
    assert second["suggestions"]
    messages = messages_of(client, center)
    for message in messages:
        if message["id"] == second["id"]:
            assert message["suggestions"] == second["suggestions"]
        else:
            assert message["suggestions"] == []
    earlier = next(m for m in messages if m["id"] == first["id"])
    assert earlier["suggestions"] == []

    # A failed turn rolls back: the previous reply is latest again and serves its suggestions.
    def broken_stream(*_args, **_kwargs):
        from app.llm import LLMError

        raise LLMError("down")
        yield  # pragma: no cover

    import app.main as main

    original = main.stream_chat
    main.stream_chat = broken_stream
    try:
        events = send(client, center, "This one fails")
    finally:
        main.stream_chat = original
    assert "error" in [name for name, _ in events]
    messages = messages_of(client, center)
    assert messages[-1]["id"] == second["id"]
    assert messages[-1]["suggestions"] == second["suggestions"]

    # A side chat's messages: its forked_from carries none.
    side = client.post("/api/threads", json={"fork_message_id": second["id"]}).json()
    view = client.get(f"/api/threads/{side['id']}/messages").json()
    assert view["forked_from"]["suggestions"] == []


def test_suggestions_do_not_change_tree_or_side_chat_count(client, claude):
    conversation_id, center = create_conversation(client)
    done_of(send(client, center, "How do plants eat?", suggestions=False))
    reply = messages_of(client, center)[-1]
    client.post("/api/threads", json={"fork_message_id": reply["id"]})

    def side_chat_count():
        return next(
            c for c in client.get("/api/conversations").json() if c["id"] == conversation_id
        )["side_chat_count"]

    tree_before = client.get(f"/api/conversations/{conversation_id}/tree").json()
    count_before = side_chat_count()

    done = done_of(send(client, center, "And at night?"))
    assert len(done["suggestions"]) >= 2
    assert stored_count() >= 2

    tree_after = client.get(f"/api/conversations/{conversation_id}/tree").json()
    assert [t["id"] for t in tree_after["threads"]] == [t["id"] for t in tree_before["threads"]]
    assert [
        (t["parent_thread_id"], t["fork_message_id"]) for t in tree_after["threads"]
    ] == [(t["parent_thread_id"], t["fork_message_id"]) for t in tree_before["threads"]]
    assert side_chat_count() == count_before == 1


def test_marking_a_suggestion_used_removes_only_it(client, claude):
    _, center = create_conversation(client)
    done = done_of(send(client, center, "How do plants eat?"))
    suggestions = done["suggestions"]
    used, rest = suggestions[0], suggestions[1:]

    response = client.delete(f"/api/suggestions/{used['id']}")
    assert response.status_code == 204
    assert messages_of(client, center)[-1]["suggestions"] == rest

    before = stored_count()
    for missing in (used["id"], "no-such-suggestion"):
        response = client.delete(f"/api/suggestions/{missing}")
        assert response.status_code == 404
    assert stored_count() == before
    assert messages_of(client, center)[-1]["suggestions"] == rest


def test_suggestions_stay_out_of_search_and_later_context(client, claude):
    claude.notes = (
        "Looking at plants.\nSide questions:\n"
        "- What is zebracorn chlorophyll?\n- Why does quokkafern matter?\n"
    )
    conversation_id, center = create_conversation(client)
    done = done_of(send(client, center, "How do plants eat?"))
    texts = [s["text"] for s in done["suggestions"]]
    assert texts == ["What is zebracorn chlorophyll?", "Why does quokkafern matter?"]

    for word in ("zebracorn", "quokkafern", "zebracorn chlorophyll"):
        assert client.get("/api/search", params={"q": word}).json()["results"] == []

    # A later turn in the same thread and in a side chat from that reply.
    send(client, center, "And at night?")
    side = client.post("/api/threads", json={"fork_message_id": done["id"]}).json()
    send(client, side["id"], "Tell me more")
    for call in claude.stream_calls[1:]:
        sent = json.dumps(call["path"]) + (call["learning_map"] or "")
        for text in texts:
            assert text not in sent
        assert "zebracorn" not in sent and "quokkafern" not in sent

    for bookmark_target in (done["id"],):
        client.put(f"/api/messages/{bookmark_target}/bookmark")
    snippets = json.dumps(client.get(f"/api/conversations/{conversation_id}/bookmarks").json())
    assert "zebracorn" not in snippets


def test_deleting_side_chat_or_chat_removes_its_suggestions(client, claude):
    conversation_id, center = create_conversation(client)
    center_reply = done_of(send(client, center, "How do plants eat?"))
    side = client.post("/api/threads", json={"fork_message_id": center_reply["id"]}).json()
    side_reply = done_of(send(client, side["id"], "Side question"))
    nested = client.post("/api/threads", json={"fork_message_id": side_reply["id"]}).json()
    nested_reply = done_of(send(client, nested["id"], "Nested question"))

    def count_for(message_ids):
        conn = connect()
        try:
            marks = ", ".join("?" for _ in message_ids)
            return conn.execute(
                f"SELECT COUNT(*) FROM suggestions WHERE message_id IN ({marks})", message_ids
            ).fetchone()[0]
        finally:
            conn.close()

    side_ids = [side_reply["id"], nested_reply["id"]]
    assert count_for(side_ids) >= 4
    assert count_for([center_reply["id"]]) >= 2

    assert client.delete(f"/api/threads/{side['id']}").status_code == 204
    assert count_for(side_ids) == 0
    assert count_for([center_reply["id"]]) >= 2

    # A whole chat, with a side chat and a nested one again.
    side2 = client.post("/api/threads", json={"fork_message_id": center_reply["id"]}).json()
    side2_reply = done_of(send(client, side2["id"], "Another side"))
    nested2 = client.post("/api/threads", json={"fork_message_id": side2_reply["id"]}).json()
    done_of(send(client, nested2["id"], "Another nested"))
    _, other_center = create_conversation(client)
    other = done_of(send(client, other_center, "Keep me"))

    assert client.delete(f"/api/conversations/{conversation_id}").status_code == 204
    assert stored_count() == len(other["suggestions"]) >= 2
