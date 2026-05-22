# ServerDeck

A minimal web UI for running shell commands on an Ubuntu server and Docker containers from any browser (laptop or phone). No terminal required.

## Stack

- **Backend**: Node.js + Express (`server.js`)
- **Frontend**: Vanilla HTML/JS (`public/index.html`) — no framework, no build step
- **Storage**: JSON flat files (`snippets.json`, `logs.json`) — no database
- **Auth**: Static bearer token via `AUTH_TOKEN` env var

## File structure

```
serverdeck/
  server.js          ← Express backend (exists, may need updates)
  package.json       ← Dependencies (exists)
  snippets.json      ← Auto-created on first run
  logs.json          ← Auto-created on first run
  public/
    index.html       ← Frontend (needs to be built)
  CLAUDE.md
  PRD.md
```

## Running the project

```bash
npm install
AUTH_TOKEN=yourtoken node server.js
# UI available at http://localhost:3000
```

Dev mode with auto-restart:
```bash
npx nodemon server.js
```

## API overview

All `/api/*` routes require `x-auth-token: <token>` header (or `?token=<token>` query param).

| Method | Route | Description |
|--------|-------|-------------|
| GET | /api/snippets | List snippets |
| POST | /api/snippets | Create snippet `{name, command}` |
| PUT | /api/snippets/:id | Update snippet |
| DELETE | /api/snippets/:id | Delete snippet |
| POST | /api/run | Run command `{snippetId, target}` or `{command, target}` |
| GET | /api/logs | Execution history |
| DELETE | /api/logs | Clear history |
| GET | /api/containers | List running Docker containers |

### Target format

- `"server"` — runs directly in the host shell via `child_process.exec()`
- `"container:name"` — runs via `docker exec <name> sh -c "<command>"`

## Key decisions (do not revisit without good reason)

- **No baked-in target on snippets** — target is chosen at run time in the UI, not stored with the snippet
- **No database** — `snippets.json` and `logs.json` are sufficient; do not introduce SQLite or anything heavier
- **No frontend framework** — vanilla HTML/JS only; do not introduce React, Vue, or a build pipeline
- **`exec()` not `spawn()`** — one-shot command execution only; streaming/interactive sessions are out of scope
- **Token auth only** — no user accounts, no sessions, no bcrypt; a single shared secret is the auth model

## Coding conventions

- Use `async/await` with `util.promisify(exec)` rather than callback-style exec where possible
- Keep `server.js` as a single file — do not split into routers/controllers unless it exceeds ~400 lines
- Keep `public/index.html` as a single file — inline all CSS and JS
- Log errors to `console.error`, not `console.log`
- All API responses are JSON: `{ ok: true, ...data }` on success, `{ error: "message" }` on failure
- HTTP status codes matter: 400 bad request, 401 unauthorized, 404 not found, 500 server error

## What's already built

`server.js` has a working skeleton:
- Auth middleware
- Snippet CRUD endpoints
- `/api/run` with server and container routing
- `/api/logs` read/write
- `/api/containers` via `docker ps`
- Static file serving from `/public`

Review it before adding anything — avoid duplicating logic.

## What needs to be built

1. **`public/index.html`** — the entire frontend (see PRD for full spec)
2. **Review and harden `server.js`** — check error handling, timeouts, and edge cases against the PRD

## Notes for Claude Code

- The `exec()` timeout is set to 30s by default in the skeleton — increase to 60s for long-running commands
- Docker container list (`/api/containers`) can fail gracefully if Docker isn't running — return empty array, not an error
- The frontend must work on mobile browsers — keep tap targets large, avoid hover-only interactions
- Do not add any npm dependencies without a clear reason — the goal is minimal footprint
- If you run into an ambiguity in the PRD, make the simpler choice and add a `// TODO:` comment
