'use strict';

// --- Dependencies ---
// Express handles HTTP routing. child_process.exec runs shell commands.
// crypto provides timing-safe token comparison and fallback token generation.
const express = require('express');
const { exec } = require('child_process');
const { promisify } = require('util');
const fs = require('fs').promises;
const path = require('path');
const crypto = require('crypto');

const execAsync = promisify(exec);
const app = express();

// --- Config ---
// PORT defaults to 3000. SNIPPETS_FILE and LOGS_FILE are flat JSON files —
// no database. DATA_DIR keeps them next to server.js so they survive restarts.
const PORT = process.env.PORT || 3000;
const SNIPPETS_FILE = path.join(__dirname, 'snippets.json');
const LOGS_FILE = path.join(__dirname, 'logs.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

// --- Auth token ---
// If AUTH_TOKEN is not set in the environment, a random token is generated.
// The random token changes every restart, so saved bookmarks/clients break —
// always set AUTH_TOKEN explicitly in production.
let AUTH_TOKEN = process.env.AUTH_TOKEN;
if (!AUTH_TOKEN) {
  AUTH_TOKEN = crypto.randomBytes(24).toString('hex');
  console.warn('WARNING: AUTH_TOKEN not set. Using random token (changes on restart):');
  console.warn(`  AUTH_TOKEN=${AUTH_TOKEN}`);
}

app.use(express.json());

// --- Auth middleware ---
// All /api/* routes require this. The token is read from the x-auth-token header
// (set by the frontend) or a ?token= query param (useful for quick browser testing).
// timingSafeEqual prevents timing attacks — do not replace with ===.
function auth(req, res, next) {
  const token = req.headers['x-auth-token'] || req.query.token;
  const expected = Buffer.from(AUTH_TOKEN);
  const received = Buffer.from(token || '');
  const valid = received.length === expected.length && crypto.timingSafeEqual(received, expected);
  if (!valid) return res.status(401).json({ error: 'Unauthorized' });
  next();
}

// --- JSON file helpers ---
// readJSON returns the parsed contents of a file, or `fallback` if the file
// doesn't exist yet (first run) or can't be parsed.
async function readJSON(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return fallback;
  }
}

// writeJSON pretty-prints so the files are human-readable and git-diffable.
async function writeJSON(file, data) {
  await fs.writeFile(file, JSON.stringify(data, null, 2));
}

// --- Log helper ---
// Prepends a new entry to the log (newest first), then trims to 200 entries
// so the file doesn't grow unbounded.
async function appendLog(entry) {
  const logs = await readJSON(LOGS_FILE, []);
  logs.unshift(entry);
  if (logs.length > 200) logs.splice(200);
  await writeJSON(LOGS_FILE, logs);
}

// --- Snippets CRUD ---
// Snippets are named shell commands stored in snippets.json.
// The target (server vs. container) is NOT stored — it's chosen at run time.

app.get('/api/snippets', auth, async (req, res) => {
  res.json(await readJSON(SNIPPETS_FILE, []));
});

app.post('/api/snippets', auth, async (req, res) => {
  const { name, command } = req.body;
  if (!name || !command) return res.status(400).json({ error: 'name and command are required' });
  const snippets = await readJSON(SNIPPETS_FILE, []);
  // Use Date.now() as the ID — simple, unique enough for a single-user tool.
  const snippet = { id: Date.now(), name, command, createdAt: new Date().toISOString() };
  snippets.push(snippet);
  await writeJSON(SNIPPETS_FILE, snippets);
  res.json(snippet);
});

app.put('/api/snippets/:id', auth, async (req, res) => {
  const id = Number(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid id' });
  const { name, command } = req.body;
  if (!name || !command) return res.status(400).json({ error: 'name and command are required' });
  const snippets = await readJSON(SNIPPETS_FILE, []);
  const i = snippets.findIndex(s => s.id === id);
  if (i === -1) return res.status(404).json({ error: 'Not found' });
  snippets[i] = { ...snippets[i], name, command };
  await writeJSON(SNIPPETS_FILE, snippets);
  res.json(snippets[i]);
});

app.delete('/api/snippets/:id', auth, async (req, res) => {
  const id = Number(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid id' });
  const snippets = await readJSON(SNIPPETS_FILE, []);
  const i = snippets.findIndex(s => s.id === id);
  if (i === -1) return res.status(404).json({ error: 'Not found' });
  snippets.splice(i, 1);
  await writeJSON(SNIPPETS_FILE, snippets);
  res.json({ ok: true });
});

// --- Run ---
// Executes a snippet (by ID) or an ad-hoc command on a target.
// Target is either "server" (runs directly in the host shell) or
// "container:<name>" (runs via docker exec inside a named container).
app.post('/api/run', auth, async (req, res) => {
  const { snippetId, command: rawCommand, target } = req.body;
  if (!target) return res.status(400).json({ error: 'target is required' });

  let command = rawCommand;
  let snippetName = null;

  // If a snippetId was provided, look up the stored command.
  if (snippetId) {
    const snippets = await readJSON(SNIPPETS_FILE, []);
    const snippet = snippets.find(s => s.id === Number(snippetId));
    if (!snippet) return res.status(404).json({ error: 'Snippet not found' });
    command = snippet.command;
    snippetName = snippet.name;
  }

  if (!command) return res.status(400).json({ error: 'command is required' });

  let execCmd = command;
  if (target.startsWith('container:')) {
    // Validate that the target container is actually running before executing.
    // This prevents running commands in stale or misspelled container names.
    const containerName = target.slice('container:'.length);
    const { stdout } = await execAsync('docker ps --format "{{.Names}}"', { timeout: 10000 }).catch(() => ({ stdout: '' }));
    const knownContainers = stdout.trim().split('\n').filter(Boolean);
    if (!knownContainers.includes(containerName)) {
      return res.status(400).json({ error: 'Unknown container' });
    }
    // Escape single quotes in the command so it survives being wrapped in sh -c '...'.
    const escaped = command.replace(/'/g, "'\\''");
    execCmd = `docker exec ${containerName} sh -c '${escaped}'`;
  }

  // Run the command with a 60-second timeout and 1 MB output cap.
  // stdout and stderr are both captured and merged into a single output string.
  const start = Date.now();
  let output = '';
  let exitCode = 0;
  let ok = true;

  try {
    const { stdout, stderr } = await execAsync(execCmd, { timeout: 60000, maxBuffer: 1024 * 1024 });
    output = (stdout + stderr).trim();
  } catch (err) {
    ok = false;
    exitCode = err.code || 1;
    output = ((err.stdout || '') + (err.stderr || '')).trim() || err.message;
    if (err.killed) output = 'Timeout: command exceeded 60 seconds';
  }

  // Persist the run to the execution log before responding.
  const durationMs = Date.now() - start;
  await appendLog({
    id: Date.now(),
    time: new Date().toISOString(),
    snippetId: snippetId ? Number(snippetId) : null,
    snippetName,
    command,
    target,
    output,
    ok,
    exitCode,
    durationMs,
  });

  res.json({ ok, output, exitCode, durationMs });
});

// --- Logs ---
// Returns the most recent N log entries (default 50, max 200).
app.get('/api/logs', auth, async (req, res) => {
  const limit = Math.min(parseInt(req.query.limit) || 50, 200);
  const logs = await readJSON(LOGS_FILE, []);
  res.json(logs.slice(0, limit));
});

// Wipes the log file entirely.
app.delete('/api/logs', auth, async (req, res) => {
  await writeJSON(LOGS_FILE, []);
  res.json({ ok: true });
});

// --- Containers ---
// Returns the names of all currently running Docker containers.
// Fails gracefully (empty array) if Docker isn't running or not installed.
app.get('/api/containers', auth, async (req, res) => {
  try {
    const { stdout } = await execAsync('docker ps --format "{{.Names}}"', { timeout: 10000 });
    const containers = stdout.trim().split('\n').filter(Boolean);
    res.json({ containers });
  } catch (err) {
    res.json({ containers: [], error: err.message });
  }
});

// --- Frontend (serve with token injection) ---
// The HTML file contains the placeholder __AUTH_TOKEN__ which is replaced at
// request time with the real token. This means the token never lives in a
// static file on disk — it's only embedded in the served response.
app.get('/', async (req, res) => {
  try {
    let html = await fs.readFile(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
    html = html.replace('__AUTH_TOKEN__', AUTH_TOKEN);
    res.send(html);
  } catch {
    res.status(500).send('Frontend not found');
  }
});

// Serve any other static files (images, etc.) from /public directly.
app.use(express.static(PUBLIC_DIR));

app.listen(PORT, () => {
  console.log(`ServerDeck running at http://localhost:${PORT}`);
});
