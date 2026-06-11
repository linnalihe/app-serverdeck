'use strict';

const express = require('express');
const { exec } = require('child_process');
const { promisify } = require('util');
const fs = require('fs').promises;
const path = require('path');
const crypto = require('crypto');

const execAsync = promisify(exec);
const app = express();

const PORT = process.env.PORT || 3000;
const SNIPPETS_FILE = path.join(__dirname, 'snippets.json');
const LOGS_FILE = path.join(__dirname, 'logs.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

let AUTH_TOKEN = process.env.AUTH_TOKEN;
if (!AUTH_TOKEN) {
  AUTH_TOKEN = crypto.randomBytes(24).toString('hex');
  console.warn('WARNING: AUTH_TOKEN not set. Using random token (changes on restart):');
  console.warn(`  AUTH_TOKEN=${AUTH_TOKEN}`);
}

app.use(express.json());

function auth(req, res, next) {
  const token = req.headers['x-auth-token'] || req.query.token;
  const expected = Buffer.from(AUTH_TOKEN);
  const received = Buffer.from(token || '');
  const valid = received.length === expected.length && crypto.timingSafeEqual(received, expected);
  if (!valid) return res.status(401).json({ error: 'Unauthorized' });
  next();
}

async function readJSON(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return fallback;
  }
}

async function writeJSON(file, data) {
  await fs.writeFile(file, JSON.stringify(data, null, 2));
}

async function appendLog(entry) {
  const logs = await readJSON(LOGS_FILE, []);
  logs.unshift(entry);
  if (logs.length > 200) logs.splice(200);
  await writeJSON(LOGS_FILE, logs);
}

// --- Snippets ---

app.get('/api/snippets', auth, async (req, res) => {
  res.json(await readJSON(SNIPPETS_FILE, []));
});

app.post('/api/snippets', auth, async (req, res) => {
  const { name, command } = req.body;
  if (!name || !command) return res.status(400).json({ error: 'name and command are required' });
  const snippets = await readJSON(SNIPPETS_FILE, []);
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

app.post('/api/run', auth, async (req, res) => {
  const { snippetId, command: rawCommand, target } = req.body;
  if (!target) return res.status(400).json({ error: 'target is required' });

  let command = rawCommand;
  let snippetName = null;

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
    const containerName = target.slice('container:'.length);
    const { stdout } = await execAsync('docker ps --format "{{.Names}}"', { timeout: 10000 }).catch(() => ({ stdout: '' }));
    const knownContainers = stdout.trim().split('\n').filter(Boolean);
    if (!knownContainers.includes(containerName)) {
      return res.status(400).json({ error: 'Unknown container' });
    }
    const escaped = command.replace(/'/g, "'\\''");
    execCmd = `docker exec ${containerName} sh -c '${escaped}'`;
  }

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

app.get('/api/logs', auth, async (req, res) => {
  const limit = Math.min(parseInt(req.query.limit) || 50, 200);
  const logs = await readJSON(LOGS_FILE, []);
  res.json(logs.slice(0, limit));
});

app.delete('/api/logs', auth, async (req, res) => {
  await writeJSON(LOGS_FILE, []);
  res.json({ ok: true });
});

// --- Containers ---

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

app.get('/', async (req, res) => {
  try {
    let html = await fs.readFile(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
    html = html.replace('__AUTH_TOKEN__', AUTH_TOKEN);
    res.send(html);
  } catch {
    res.status(500).send('Frontend not found');
  }
});

app.use(express.static(PUBLIC_DIR));

app.listen(PORT, () => {
  console.log(`ServerDeck running at http://localhost:${PORT}`);
});
