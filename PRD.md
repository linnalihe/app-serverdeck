# ServerDeck — Product Requirements Document

## Overview

ServerDeck is a lightweight, self-hosted web UI that lets you run pre-saved shell commands on an Ubuntu server or specific Docker containers by clicking a button. It is accessible from any browser including mobile, requires no terminal knowledge to use, and is secured by a shared auth token.

## Problem

Managing a server from a phone or non-technical device means opening a terminal, SSH-ing in, and typing commands. This friction makes routine tasks (restarting a container, checking disk space, killing a port) unnecessarily tedious. ServerDeck removes the typing.

## Users

Single user or small team managing a personal or homelab Ubuntu server. Technical enough to set up the app once, but wants a no-typing interface for day-to-day use.

## Goals

- Run any saved command on the server or a Docker container in one tap
- View the output of that command immediately in the UI
- Add, edit, and delete saved commands without touching a config file
- Access the UI from laptop or phone, locally or over the internet
- Keep the setup minimal — no database, no framework, no cloud dependency

## Out of scope

- Interactive terminal sessions (no PTY, no streaming, no SSH)
- Multiple users or role-based access
- Command scheduling or automation
- File management
- Any CI/CD integration

---

## Features

### F1 — Command snippets

Each snippet has:
- `name` — short human-readable label (e.g. "Kill port 3000")
- `command` — the shell command to run (e.g. `lsof -ti :3000 | xargs kill`)

Snippets do **not** have a stored target. The target is chosen at run time.

Snippets are persisted in `snippets.json` on the server. Order is preserved.

### F2 — Snippet list (main UI)

The main view is a vertical list of snippet cards. Each card shows:
- The snippet name (bold)
- The command in a monospace code block with a `$` prefix, truncated if long
- Three action buttons: **Run**, **Edit**, **Delete**

### F3 — Run with target selection

Clicking **Run** on a card expands an inline target picker row beneath the command. The picker shows:
- A **Server** button
- One button per running Docker container, labelled with the container name
- A small "Run on:" label preceding the buttons

Clicking a target immediately closes the picker and starts execution. Only one picker can be open at a time — opening another closes the previous one.

The target picker fetches the container list from `/api/containers` on page load and caches it for the session. A manual refresh button is not required but the list must update on page reload.

### F4 — Execution and output

When a target is selected:
- The card border changes to indicate running state
- The Run button is replaced with a spinner and disabled
- An output area appears below the command, showing "Running on `<target>`..."
- On completion, the output area shows the full `stdout` (and `stderr` if present)
- Output text is green on success (exit code 0), red on failure
- The Run button is restored

Output area is scrollable with a max height of ~120px. It uses monospace font.

Execution timeout is 60 seconds. On timeout, treat as failure.

### F5 — Add and edit snippets

Clicking **+ Add command** opens a modal with:
- Name field (text input)
- Command field (textarea, monospace, resizable)
- Save and Cancel buttons

The **Edit** button on a card opens the same modal pre-filled with that snippet's values.

Saving calls the API and re-renders the list. The modal closes on save or cancel, and also on clicking the backdrop.

There is no target field in the modal — target is always chosen at run time.

### F6 — Delete snippet

Clicking **Delete** on a card opens a small confirmation modal ("Delete command? This cannot be undone.") with Confirm and Cancel buttons. Confirming calls the API and removes the card.

### F7 — Execution history

A **History** toggle button in the header shows/hides a history section below the snippet list.

Each history entry shows:
- Success/failure icon
- Snippet name
- Target (e.g. "server" or "container: sudocat-agent-1")
- Timestamp (time only, e.g. 14:32:05)
- Output in a scrollable monospace block (max ~70px height)

History is ordered newest first. It is stored in `logs.json`, capped at 200 entries. History persists across page reloads.

### F8 — Auth

Every API request must include the auth token either as:
- Header: `x-auth-token: <token>`
- Query param: `?token=<token>`

The frontend stores the token in a JS variable loaded from a `<meta>` tag injected by the server at page load. This avoids hardcoding in the HTML file and means the server controls token distribution.

If the token is missing or wrong, the API returns `401`. The frontend shows a simple "Unauthorized" message.

### F9 — Mobile friendliness

- All tap targets minimum 44px height
- The layout is a single column — no horizontal scrolling
- The target picker buttons wrap to multiple lines on narrow screens
- The modal is full-width on small screens with `max-width: 440px` on larger screens
- Font sizes no smaller than 12px

---

## API specification

### Authentication

All `/api/*` routes require one of:
- `x-auth-token: <token>` header
- `?token=<token>` query param

Returns `401 { error: "Unauthorized" }` on failure.

### GET /api/snippets

Returns all snippets as an array.

```json
[
  { "id": 1700000000000, "name": "Kill port 3000", "command": "lsof -ti :3000 | xargs kill", "createdAt": "2024-01-01T00:00:00.000Z" }
]
```

### POST /api/snippets

Body: `{ "name": "string", "command": "string" }`

Returns the created snippet with `id` and `createdAt`.

### PUT /api/snippets/:id

Body: `{ "name": "string", "command": "string" }`

Returns the updated snippet. Returns `404` if not found.

### DELETE /api/snippets/:id

Returns `{ "ok": true }`. Returns `404` if not found.

### POST /api/run

Body (either form):
```json
{ "snippetId": 1700000000000, "target": "server" }
{ "command": "docker ps", "target": "container:nginx-proxy" }
```

Target values:
- `"server"` — runs in host shell
- `"container:<name>"` — runs via `docker exec <name> sh -c "<command>"`

Returns:
```json
{
  "ok": true,
  "output": "CONTAINER ID   IMAGE ...\n",
  "exitCode": 0,
  "durationMs": 312
}
```

On failure (non-zero exit or timeout):
```json
{
  "ok": false,
  "output": "lsof: ...\n",
  "exitCode": 1,
  "durationMs": 150
}
```

The `ok` field is false only on non-zero exit or timeout. Network/auth errors use standard HTTP error codes.

### GET /api/logs

Query params: `?limit=50` (default 50, max 200)

Returns array of log entries, newest first:
```json
[
  {
    "id": 1700000001000,
    "time": "2024-01-01T14:32:05.000Z",
    "snippetId": 1700000000000,
    "command": "lsof -ti :3000 | xargs kill",
    "target": "server",
    "output": "Killed 23847\n",
    "ok": true,
    "exitCode": 0,
    "durationMs": 210
  }
]
```

### DELETE /api/logs

Clears all logs. Returns `{ "ok": true }`.

### GET /api/containers

Returns currently running Docker containers:
```json
{ "containers": ["sudocat-agent-1", "nginx-proxy", "postgres-db"] }
```

If Docker is not running or `docker ps` fails, returns `{ "containers": [], "error": "..." }` — do not return a 500.

---

## Data models

### Snippet (`snippets.json`)

```json
{
  "id": 1700000000000,
  "name": "Kill port 3000",
  "command": "lsof -ti :3000 | xargs kill",
  "createdAt": "2024-01-01T00:00:00.000Z"
}
```

### Log entry (`logs.json`)

```json
{
  "id": 1700000001000,
  "time": "2024-01-01T14:32:05.000Z",
  "snippetId": 1700000000000,
  "command": "lsof -ti :3000 | xargs kill",
  "target": "server",
  "output": "Killed 23847\n",
  "ok": true,
  "exitCode": 0,
  "durationMs": 210
}
```

---

## Security requirements

- `AUTH_TOKEN` must be set as an environment variable. If not set, generate a random token at startup, print it to the console, and warn that it will change on restart.
- Commands run as the user that owns the Node.js process — document this clearly in README. Do not add any command filtering or whitelist; the operator is responsible for what snippets they save.
- Do not log the auth token anywhere.
- Recommended deployment: behind Tailscale or a local network, not exposed directly to the public internet. Document this in README.

---

## Non-functional requirements

- Page load time under 1 second on a local network
- Command execution feedback within 200ms of clicking a target (spinner must appear immediately)
- No external CDN dependencies at runtime — all assets served by the Node.js server
- Works in latest Chrome, Safari, and Firefox on both desktop and mobile
- Single `node server.js` command starts everything — no separate frontend build step

---

## Success criteria

A working build satisfies all of the following:

1. Can add, edit, and delete snippets from the UI without touching any files
2. Clicking Run on a snippet, selecting a target, and seeing real output in the card
3. History panel shows past executions with output after a page reload
4. The container list in the target picker reflects what `docker ps` returns at page load time
5. Works on a mobile browser (Safari iOS or Chrome Android)
6. Returns 401 to unauthenticated requests
7. `node server.js` is the only command needed to run the app after `npm install`
