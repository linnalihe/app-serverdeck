# ServerDeck

A lightweight, self-hosted web UI for running saved shell commands on your Ubuntu server or Docker containers from any browser — laptop or phone. No terminal required.

## What it does

- Save shell commands as named snippets
- Run any snippet against your server or a running Docker container with one tap
- See the command output immediately in the UI
- Browse execution history across page reloads
- Works on mobile (Safari iOS, Chrome Android)

## Setup

**Requirements:** Node.js 18+

```bash
git clone https://github.com/linnalihe/app-serverdeck.git
cd app-serverdeck
npm install
```

## Auth token

ServerDeck is protected by a shared secret token. Generate a strong one:

```bash
openssl rand -hex 32
```

Set it as an environment variable when starting the server:

```bash
AUTH_TOKEN=your_token_here node server.js
```

If `AUTH_TOKEN` is not set, a random token is generated at startup and printed to the console. It changes on every restart, so set it explicitly for any persistent deployment.

> **Important:** Commands run as the user that owns the Node.js process. Do not save commands you would not be comfortable running manually. There is no command filtering — you are responsible for what snippets you store.

> **Deployment note:** Recommended to run behind [Tailscale](https://tailscale.com/) or on a local network only. Do not expose directly to the public internet.

## Running

```bash
AUTH_TOKEN=your_token_here node server.js
# UI available at http://localhost:3000
```

With auto-restart during development:

```bash
AUTH_TOKEN=your_token_here npx nodemon server.js
```

To use a different port:

```bash
PORT=8080 AUTH_TOKEN=your_token_here node server.js
```

## Running as a service (systemd)

Create `/etc/systemd/system/serverdeck.service`:

```ini
[Unit]
Description=ServerDeck
After=network.target

[Service]
ExecStart=/usr/bin/node /path/to/app-serverdeck/server.js
WorkingDirectory=/path/to/app-serverdeck
Environment=AUTH_TOKEN=your_token_here
Environment=PORT=3000
Restart=on-failure
User=your-username

[Install]
WantedBy=multi-user.target
```

Then enable and start it:

```bash
sudo systemctl daemon-reload
sudo systemctl enable serverdeck
sudo systemctl start serverdeck
```

## API

All `/api/*` routes require the auth token as a header or query param:

- Header: `x-auth-token: your_token`
- Query param: `?token=your_token`

| Method | Route | Description |
|--------|-------|-------------|
| GET | `/api/snippets` | List all snippets |
| POST | `/api/snippets` | Create a snippet `{ name, command }` |
| PUT | `/api/snippets/:id` | Update a snippet |
| DELETE | `/api/snippets/:id` | Delete a snippet |
| POST | `/api/run` | Run a command `{ snippetId, target }` |
| GET | `/api/logs` | Execution history (default 50, max 200) |
| DELETE | `/api/logs` | Clear history |
| GET | `/api/containers` | List running Docker containers |

**Target values for `/api/run`:**
- `"server"` — runs in the host shell
- `"container:name"` — runs via `docker exec <name> sh -c "<command>"`

## Data

Snippets and history are stored as JSON files in the project directory:

- `snippets.json` — saved commands (auto-created on first run)
- `logs.json` — execution history, capped at 200 entries (auto-created on first run)

No database required.
