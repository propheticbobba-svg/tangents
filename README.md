# Tangents

A local-first chat app for Claude. Conversations are a tree: a **center node** holds the main thread, and **side nodes** are tangents forked off a specific assistant message. A side node can fork further side nodes.

The context sent to the API for any message is only the path from the root to that message. The center node never sees side-node tokens, and a side node never sees messages added to its parent after the fork.

No login, no accounts. The Anthropic API key stays on the server.

## Run

```bash
cd backend
cp .env.example .env   # then add your key
uv run uvicorn app.main:app --reload
```

```bash
cd frontend
npm install
npm run dev
```

The UI is at [http://127.0.0.1:5173](http://127.0.0.1:5173). Vite proxies `/api` to the backend on port 8000.

`get_context` walks `parent_id` back to the root. Three compaction cases in `backend/tests/test_context.py` are skipped, with `expected = ...  # TODO` still to fill in. A failed turn is rolled back, so the user message is not kept.

## Tests

```bash
npm test                      # from the repo root
cd frontend && npm test       # same thing, from the app folder
```

Both run the server's pytest suite (`backend/tests`) and the screen's vitest suite, each verbose so every test shows by name, and fail if either fails. The server tests run through `uv run`, which builds the Python environment from `backend/pyproject.toml` on the fly, so no `backend/.venv` is needed. If uv is missing and no Python with the backend packages is found, the run fails with setup steps (install uv, then `cd backend && uv sync`); it never passes without running the server tests. To run only the screen tests: `cd frontend && npm run test:ui`.

## Sample chats

To try long chats without calling Claude, fill the database with ready-made samples:

```bash
cd backend && uv run python scripts/sample_chats.py
# or, from the repo root: python3 backend/scripts/sample_chats.py
```

It adds two chats named `[Sample] …`. The long one has a 44-message main chat and side chats nested three deep (A › B › C), 24 messages each, forked from assistant replies. Every message is numbered ("Sample reply 18 (Side chat B)"), and some replies hold a formula, a code block or a long paragraph. No API key is needed. Running it again replaces only its own samples (every id starts with `sample-`); other chats are never changed. The long sample's main chat and side chat A each end in a reply with three suggested side chats ("Sample suggestion 1 …"); side chat B's latest reply has none. The app never adds samples at start-up. Set `TANGENTS_DB` to fill a different database file.

## Environment

Copy `backend/.env.example` to `backend/.env`. The file is gitignored.

| Variable | Required | Meaning |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | to call Claude | Read on the server only. Never sent to the browser. The server still starts without it and fails the call with a clear error. |
| `ANTHROPIC_MODEL` | no | Optional fallback. The model menu next to Send chooses the model for each turn and is remembered in the browser. Current choices: Sonnet 5.5, Opus 5.5, Fable 5.1, Haiku 5.5. `claude-haiku-4-5` remains a server fallback only and is not in the menu. |
| `MAX_TOKENS` | no | Optional ceiling on reply length. Unset means each model's maximum: 128000 for the four menu models. `claude-haiku-4-5` as a server fallback still uses 64000. A set value is used only when it is lower than that maximum. Values under 1 refuse to start. |
| `CACHE_TTL` | no | `5m` (default) or `1h`. Anything else refuses to start. |
| `COMPACT_TRIGGER_TOKENS` | no | Input-token trigger for server-side compaction. Defaults to 150000. Values under 50000 refuse to start. |
| `WEB_SEARCH_MAX_USES` | no | Cap on web searches per request. Defaults to 5. Values under 1 refuse to start. |
| `WEB_FETCH_MAX_USES` | no | Cap on page fetches per request. Defaults to 5. Values under 1 refuse to start. |
| `WEB_FETCH_MAX_CONTENT_TOKENS` | no | Approximate token cap for one fetched page. Defaults to 20000. Values under 1 refuse to start. |
| `WEB_SEARCH_BLOCKED_DOMAINS` | no | Optional comma-separated domains that never appear in search results. |
| `EMBED_MODEL` | no | Local embedding model. Defaults to `snowflake/snowflake-arctic-embed-m`. Changing it requires re-uploading documents. |
| `RAG_TOP_K` | no | Passages attached to a Docs turn. Defaults to 5. Values under 1 refuse to start. |
| `MAX_UPLOAD_MB` | no | Largest document upload. Defaults to 25. Values under 1 refuse to start. |
| `PDF_MAX_PAGES` | no | Pages read from one PDF. Defaults to 200. Values under 1 refuse to start. |

The database is `backend/tangents.db`.

## The fork rule

```mermaid
flowchart LR
  U1[U1] --> A1[A1]
  A1 --> U2[U2]
  U2 --> A2[A2]
  A1 -->|fork| S1[S1 side node]
  S1 --> SA1[SA1]
  A1 -->|sibling fork| R1[R1 side node]
  SA1 -->|fork of a fork| T1[T1 side node]
```

Context for a message is the walk of `parent_id` back to the root, reversed. Nothing else is sent.

- S1 sees U1, A1, S1. It does not see U2 or A2, which were added on the center node after the fork.
- R1 sees U1, A1, R1. It does not see S1.
- T1 sees U1, A1, S1, SA1, T1.
- The center node never sees S1, R1, or T1.

A side node's first message has `parent_id` set to the assistant message it was forked from. That is the whole snapshot: later messages on the parent are not on the path.

## Learning map

Each node keeps a short sketch of the kind of work in it. After a successful reply that contains text, Claude Haiku 5.5 (`claude-haiku-5-5`, with thinking off) rewrites that node's sketch from the latest user message and reply. A failed, empty, or cut-off sketch call leaves the previous sketch and still saves the turn.

The next turn in that conversation prepends a map of every node (title, sketch, and `Branched from:`) to the API copy of the new user message. Stored messages stay the parent-id path only. The map header tells the model to answer the last text block of that turn, which is the user's new message. Fork quotes stay on the tree hover. They are not copied into the map.

## Suggested side chats

After a successful reply that contains text, the same Haiku request that rewrites the node's sketch also returns 2 or 3 short questions you might ask as a side chat from that reply. No extra Claude request is made. The answer is the sketch paragraph, then a line `Side questions:`, then one `- ` line per question; only those lines count. Each question is one line, quotes stripped, at most 120 characters; empty and duplicate ones are dropped, and fewer than two usable means none are stored. A missing or malformed questions part still stores the sketch; a failed or cut-off call keeps the old sketch and stores no questions. Either way the turn is saved and no `error` is sent. Send `suggestions: false` with a turn to skip them (the sketch request then goes out exactly as before).

Suggestions are kept in their own table, next to the reply. They are not threads or message content: the tree, `side_chat_count`, search, bookmark snippets, the learning map and later turns' context never include them. Only a thread's latest reply serves its suggestions; `DELETE /api/suggestions/{id}` marks one used. Deleting a side chat or a chat removes its suggestions.

## Dictation

The mic beside Send records in the browser. Click once to listen, click again to stop. The server transcribes the clip locally with Parakeet TDT 0.6B v3 (`mlx-community/parakeet-tdt-0.6b-v3`) and appends the text to the composer. It is not sent until you press Enter or Send. The first transcription downloads the model (about 600 MB) into the Hugging Face cache; later clicks reuse it. Apple Silicon is required. Audio is not stored and is not sent to Anthropic.

## Schema

SQLite, one file, via `sqlite3`. Message `content` is a JSON array of raw Anthropic content blocks, stored as returned and sent back unchanged. User messages are stored as `[{"type": "text", "text": "..."}]`.

```sql
conversations (
  id TEXT PRIMARY KEY,
  goal TEXT,            -- editable pinned goal; NULL until the center node's first user message
  created_at TEXT
)

threads (
  id TEXT PRIMARY KEY,
  conversation_id TEXT REFERENCES conversations(id),
  parent_thread_id TEXT REFERENCES threads(id),  -- NULL for the center node
  fork_message_id TEXT REFERENCES messages(id),  -- NULL for the center node
  title TEXT,
  sketch TEXT,          -- kind of work in this node; NULL until the first successful sketch
  created_at TEXT
)

messages (
  id TEXT PRIMARY KEY,
  parent_id TEXT REFERENCES messages(id),  -- NULL for the first message
  role TEXT,                               -- "user" or "assistant"
  content TEXT,                            -- JSON content blocks
  thread_id TEXT REFERENCES threads(id),
  created_at TEXT,
  is_note INTEGER,                         -- older rows only; nothing new sets this
  usage TEXT                               -- JSON usage object, assistant rows only
)

suggestions (
  id TEXT PRIMARY KEY,
  message_id TEXT REFERENCES messages(id),  -- the assistant reply it was suggested from
  ord INTEGER,                              -- order shown, from 0
  text TEXT,                                -- one line, at most 120 characters
  created_at TEXT
)
```

Within a thread, messages form a line. A new message's `parent_id` is the thread's latest message, or `fork_message_id` when a side node is still empty, or NULL for the first message of the center node.

The pinned goal defaults to the text of the center node's first user message, and only while `goal` is still NULL. Editing it does not change the transcript. Compaction summaries are instructed to restate the current goal.

After a node's first reply succeeds, its title is a 2–6 word topic name from Claude Haiku 5.5 (`claude-haiku-5-5`, with thinking off), taken from the first 400 characters of that node's first user message and the first 400 characters of the reply. The name has to agree with the reply, so it cannot state a fact the reply just contradicted. If that call fails or comes back empty, the title is the first 40 characters of the user message. Later messages do not rename the node.

Stored messages are not edited or deleted, except the user message of a turn that fails before an assistant reply is saved.

## Endpoints

| Method | Path | Body | Result |
| --- | --- | --- | --- |
| `GET` | `/api/conversations` | | Conversations, each with `goal_snippet`, `favorite`, `last_used_at` (newest message in any node at any depth, or the creation time when there are none) and `side_chat_count` (every node except the center). Favourites first, then the rest; each group most recently used first. |
| `POST` | `/api/conversations` | | Creates a conversation and its empty center node. |
| `GET` | `/api/search?q=` | | Messages (user and assistant text only; never thinking, document passages or web results) containing every word of `q`, any order, any case. Returns `{query, results, truncated, chats}`; up to 50 results, newest first, `truncated` true if more were cut. `chats` has one entry for every chat with a match (`conversation_id`, `conversation_name`, `total`, `latest_at`): `total` counts all of that chat's matches across its nodes, past the 50-result cap, and entries are ordered by `total` descending, ties newest match first. Each result: `conversation_id`, `conversation_name`, `thread_id`, `thread_title`, `is_side_node`, `message_id`, `role`, `created_at`, `snippet` (~160 characters around the first word). 400 if `q` is blank. |
| `PATCH` | `/api/conversations/{id}` | `{goal?, favorite?}` | Sets the pinned goal and/or the favourite mark (`true`/`false` only). Each field only changes when sent. 404 for an unknown chat, 422 for an empty body or a bad value. |
| `GET` | `/api/conversations/{id}/tree` | | `goal` plus every thread: `parent_thread_id`, `fork_message_id`, `title`, `fork_snippet` (~120 characters of the fork-point text), `fork_position` (0-based index of the fork message in the parent thread). |
| `GET` | `/api/threads/{id}/messages` | | The thread's own messages, the fork-point message (`forked_from`), and `ancestry` from the center node to this thread. Each message has `bookmarked` (true/false) and `suggestions` (`[{id, text}]` suggested side chats; only the thread's latest assistant reply has any, every other message and `forked_from` get `[]`). |
| `PUT` | `/api/messages/{id}/bookmark` | | Bookmarks a message in any node. Doing it twice keeps one bookmark. Returns `{message_id, bookmarked: true}`; 404 for an unknown message. |
| `DELETE` | `/api/messages/{id}/bookmark` | | Removes the bookmark. 204 even when there was none. Bookmarks also go when their message, node or chat is deleted. |
| `GET` | `/api/conversations/{id}/bookmarks` | | The chat's bookmarks across its center and all side nodes, oldest message first. Each: `message_id`, `thread_id`, `thread_title`, `is_side_node`, `role`, `snippet` (~160 characters of visible text only), `created_at` (the message's time). 404 for an unknown chat. |
| `POST` | `/api/threads` | `{fork_message_id}` | Creates a side node. The fork point must be an assistant message. |
| `POST` | `/api/threads/{id}/messages` | `{content, model?, web?, docs?, charts?, suggestions?, effort?, extended_thinking?}` | SSE stream. Events: `user_message`, `thinking` (`{text}`), `delta` (`{text}`), `compaction` (`{content}`, when the API compacts), `web_activity`, `web_result`, `done` (the saved assistant message, including usage and its `suggestions`), `error`. `web` and `docs` default to false; `suggestions` defaults to true (false stores none for that turn). `effort` is `low`, `medium`, `high`, `xhigh`, or `max`. |
| `DELETE` | `/api/suggestions/{id}` | | Marks a suggested side chat used: it is no longer returned. 204; 404 for an unknown id, and nothing changes. |
| `POST` | `/api/transcribe` | multipart `audio` (WAV) | `{text}`. Local Parakeet. 400 if the file is not a WAV, 413 over 8 MB, 503 if the model fails. |

A failed chat turn emits `error` and deletes the user message it had just saved, so the tree does not keep a turn that never got a reply.

## Prompt caching

Each chat request sets two explicit breakpoints, `{"type": "ephemeral", "ttl": "<CACHE_TTL>"}`, on content blocks:

1. The last block of the inherited path that is not a thinking block: the message the new user turn attaches to. For the first message in a side node, that is the fork point, so sibling forks and the parent thread share that prefix. A message made only of thinking blocks gets no breakpoint, because the API rejects `cache_control` on a thinking block.
2. The last block of the new user message that is not a thinking block, so the next turn in the same thread can read it back.

`to_api_messages` deep-copies blocks before adding `cache_control`. Stored rows are not mutated. Consecutive same-role turns (a merge note followed by a user message) are concatenated so the API sees alternating roles.

From the current Anthropic docs:

- The default TTL is 5 minutes, refreshed on each hit. `CACHE_TTL=1h` keeps the entry for an hour. Those writes cost 2× base input tokens. On the default TTL, returning to the center node after more than 5 minutes is usually a cache miss.
- The minimum cacheable prefix is 512 tokens for the 5.x models and 1024–4096 for older ones. Below that, nothing is cached and the API does not return an error. Check `cache_read_input_tokens` and `cache_creation_input_tokens`: both zero means it was not cached.
- The lookback window is 20 blocks. Writes happen only at breakpoints.

The footer on each assistant message shows `in`, `out`, `cache read`, and `cache write` from that response's usage.

## Compaction

Long center-node (and side-node) turns use the API's server-side threshold compaction, beta header `compact-2026-01-12`:

```json
"context_management": {
  "edits": [{
    "type": "compact_20260112",
    "trigger": {"type": "input_tokens", "value": 150000},
    "instructions": "..."
  }]
}
```

`instructions` replaces the default summarizer prompt. Ours asks for the summary inside `<summary>` tags, tells the model not to call tools, and requires the summary to restate the pinned goal.

The API ignores content before a compaction block. This app still sends the full `get_context` path and never deletes or edits stored messages. The assistant message that contains the compaction block is the checkpoint; the tree stays intact. In the chat, that message shows a **Compacted here** divider above its text. The divider expands to the summary. Older messages stay visible above it. There is no manual compact button.

On startup, if `ANTHROPIC_MODEL` is not on the supported list, the server logs a warning and skips `context_management` (sending it would 400). Supported ids, including a trailing `-YYYYMMDD` snapshot: `claude-fable-5-1`, `claude-mythos-5-1`, `claude-fable-5`, `claude-mythos-5`, `claude-mythos-preview`, `claude-opus-5-5`, `claude-haiku-5-5`, `claude-opus-5`, `claude-opus-4-8`, `claude-opus-4-7`, `claude-opus-4-6`, `claude-sonnet-5-5`, `claude-sonnet-5`, `claude-sonnet-4-6`.

A compaction block streams as one `compaction_delta` with the full summary, not token by token. Top-level `input_tokens` / `output_tokens` exclude the compaction iteration, so the footer adds `compaction in / out` from `usage.iterations` when a compaction entry is present.

## Web search

The header has a **Web** toggle. It is off by default and remembered in the browser. The model and effort menu sits next to Send. Turning it on does not search every message. Claude is told to look up facts that can change, and to skip the web when the conversation itself is enough.

The tools are Anthropic's server-side `web_search` and `web_fetch`. A search still saves one assistant message. `web_fetch` may only open a URL you pasted, or a URL that came back from `web_search`. It cannot fetch a URL it made up.

While a reply streams, the chat shows what is being searched or read. The finished message has a **Searched the web** row that expands to the source links. The footer adds `searches` and `fetches` when either is non-zero.

`encrypted_content` and fetched page text stay in the database, because the API needs them back unchanged, and are left out of responses to the browser.

If a thread has already searched, later turns still declare the tools so those stored blocks stay valid. With the toggle off, `tool_choice` is `none`, so no new search or fetch runs.

Turning the toggle on or off changes the cached prefix, so the next turn in that thread is usually a cache miss. Turning it back restores the previous prefix.

## Documents

Each conversation has its own documents, listed in the sidebar above the tree. Upload accepts `.txt`, `.md`, `.markdown`, `.docx`, `.pdf`, `.pptx`, `.xlsx`, `.html`, `.htm`, and `.epub`.

PDFs are read locally, page by page. A page with a text layer uses that text. A page without one is read with RapidOCR. RapidLayout finds titles, tables, headers, and footers; headers and footers are dropped. Tables stay row by row, and a long table repeats its header in every passage. A table that continues onto the next page stays one table. The layout, OCR, and table models download on first use.

To score extraction on the sample PDF, from `backend/` run `uv run python scripts/bench_pdf.py`. Add `--answer` to also ask Haiku the question set.

The header **Docs** switch sits next to **Web**. It is off by default and remembered in the browser, and it stays disabled until the conversation has a document. With it on, that turn searches the conversation's documents and saves the passages in the user message, ahead of the typed text. A fork from that reply still sees them. The chat shows a **Searched your documents** row on that message.

## Charts

The header **Charts** switch sits next to **Docs**. It is off by default and remembered in the browser. With it on, Claude may include a chart in the reply when one would make the answer clearer. The chart is interactive: you can zoom a 2D plot and rotate a 3D one. Turning the switch on or off changes the cached prefix, so the next turn in that thread is usually a cache miss.

## UI

- Left: the chat for the selected node. The pinned goal stays at the top of every node, truncated to two lines, expandable, and editable. Enter or blur saves; Esc cancels.
- Right: the tree. One node per thread, edges from the parent thread to the side node. Children are ordered by the fork point's position in the parent, then by creation time. Hover a node for the fork-point snippet. Click to switch. The current node is highlighted.
- Side nodes show a breadcrumb (`Center › … › this node`). Click a title there, or a card in the tree, to switch nodes.
- Every assistant message has a **Fork** button. Selecting text in an assistant message also offers **Fork from this** (opens the side node with the selection quoted in the composer) and **Explain this** (opens it and sends the quote plus "Explain this." immediately).
- Replies stream. Markdown and code blocks are rendered. While Claude thinks, the reply shows **Thinking…** with a running timer. Afterwards, **Thought for Ns** expands to a summary of that reasoning. Dark mode follows the system until you toggle it; the choice is stored in `localStorage`.
- The model menu sits next to **Send**. It chooses the model and an effort from Low to Max (each model marks its recommended level **Default**). Sonnet 5.5, Opus 5.5, Fable 5.1, and Haiku 5.5 always think. There is no Extended thinking toggle. The choice is remembered in the browser.
- If a reply hits the length limit, the message says so and offers **Continue**, which asks Claude to finish.
- The header has **Web**, **Docs**, and **Charts** switches. All off by default. See [Web search](#web-search), [Documents](#documents), and [Charts](#charts).
- The header **Suggestions** switch sits after **Charts**. It is on by default and remembered in the browser (on if the browser blocks saved data). Off hides every dashed **Suggested** card in the tree, in every chat and side chat, and messages sent while it is off ask the server for no suggestions for that turn. Real side chats, including ones opened from a suggestion, stay. Turning it back on shows the open branch's latest reply's suggestions again, if it has any (replies sent while it was off have none).
- Below the `md` width (phones), the tree sits under the chat and the page itself scrolls. The chat takes about 70% of the screen height and keeps its own message scroll. Scrolling down past the latest message (wheel or touch) moves the page down to the tree, and the wheel over the tree scrolls the page back up (drag still pans the tree). From `md` up, chat and tree sit side by side as before.
