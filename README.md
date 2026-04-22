# ChatLine

Terminal-first AI chat with local thread storage, resumable sessions, history compaction, image attachments, and multiple API providers.

## What It Does

- Runs entirely in the terminal.
- Stores chats locally under `.chatline/threads`.
- Supports `openai-responses`, `openai-chat`, and `anthropic`.
- Resumes old chats with `list` and `resume`.
- Compacts older history into a summary when the thread grows too large.
- Accepts image attachments from file paths.
- Accepts pasted clipboard images on Windows with `/paste-image`.

## Setup

1. Copy `.env.example` to `.env`.
2. Set at least one provider key such as `OPENAI_API_KEY` or `ANTHROPIC_API_KEY`.
3. Set `CHATLINE_PROVIDER` to `openai-responses`, `openai-chat`, or `anthropic`.
4. Optionally change the provider-specific base URL, model, or the compaction settings.

## Usage

```bash
chatline
chatline list
chatline resume 20260423-abcdef12
```

From this project directory on Windows, you can also run `.\chatline.cmd`.

## Interactive Commands

```text
/help
/threads
/resume [thread-id]
/new [title]
/title <title>
/provider [name]
/model [name]
/status
/attach <path-to-image>
/paste-image
/compact
/exit
```

## Notes

- Attached images are copied into `.chatline/assets`, so a resumed thread can still replay them later.
- Press `Alt+V` to queue a clipboard image inline on Windows, then press Enter to send it with or without text.
- `/paste-image` also queues a clipboard image explicitly. File attachments work cross-platform.
- Compaction is local to the app: it summarizes older turns and keeps the newest messages verbatim.
- `/provider` changes the active provider for the current thread and resets that thread's model to the provider default.
- `/status` shows whether the thread currently contains a stored summary and when compaction last ran.
- The default provider comes from `CHATLINE_PROVIDER` in `.env`.
- Bare launch starts a fresh chat. Use `/resume` with no argument to list resumable threads from inside the session.
- `/resume` now opens an arrow-key picker in a real terminal. You can still type a number or thread id directly.
- Resumed chats print recent message history immediately so the thread opens with context visible.
