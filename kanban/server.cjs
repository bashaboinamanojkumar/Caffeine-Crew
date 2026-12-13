// Zero-dependency static + sync server for the team kanban board.
// Serves ONLY ./public (never the repo root, so .env files stay private) and
// keeps a shared copy of every doc so all three teammates see one board.
// Clients store everything in IndexedDB and push/pull here (last write wins).
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 8787;
const HOST = process.env.HOST || '127.0.0.1';
const PUB = path.join(__dirname, 'public');
const DATA_DIR = path.join(__dirname, 'data');
const DATA = path.join(DATA_DIR, 'board.json');
const MAX_BODY = 1024 * 1024;
const MAX_DOCS = 3000;

let state = { epoch: '', rev: 0, docs: {} };

function load() {
  try {
    state = JSON.parse(fs.readFileSync(DATA, 'utf8'));
  } catch {
    state = { epoch: crypto.randomBytes(4).toString('hex'), rev: 0, docs: {} };
    save();
  }
}

let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(DATA + '.tmp', JSON.stringify(state));
    fs.renameSync(DATA + '.tmp', DATA);
  }, 150);
}

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon',
};

function send(res, code, body, type = 'text/plain; charset=utf-8') {
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(body);
}
const json = (res, obj, code = 200) => send(res, code, JSON.stringify(obj), 'application/json');

function changedSince(since) {
  return Object.values(state.docs).filter((d) => d.rev > since);
}

function validDoc(d) {
  return d && typeof d === 'object' && typeof d.id === 'string' &&
    /^[\w.-]{1,64}$/.test(d.id) && JSON.stringify(d).length <= 60000;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/api/state' && req.method === 'GET') {
      const since = Number(url.searchParams.get('since')) || 0;
      return json(res, { epoch: state.epoch, rev: state.rev, docs: changedSince(since) });
    }
    if (url.pathname === '/api/sync' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req));
      const since = Number(body.since) || 0;
      for (const d of Array.isArray(body.docs) ? body.docs : []) {
        if (!validDoc(d)) continue;
        if (!state.docs[d.id] && Object.keys(state.docs).length >= MAX_DOCS) continue;
        d.rev = ++state.rev;
        d.serverAt = Date.now();
        state.docs[d.id] = d;
      }
      save();
      return json(res, { epoch: state.epoch, rev: state.rev, docs: changedSince(since) });
    }
    if (url.pathname.startsWith('/api/')) return json(res, { error: 'not found' }, 404);
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'method not allowed');

    let p = decodeURIComponent(url.pathname);
    if (p.endsWith('/')) p += 'index.html';
    const file = path.normalize(path.join(PUB, p));
    if (!file.startsWith(PUB + path.sep)) return send(res, 403, 'forbidden');
    fs.readFile(file, (err, buf) => {
      if (err) return send(res, 404, 'not found');
      send(res, 200, buf, TYPES[path.extname(file)] || 'application/octet-stream');
    });
  } catch (e) {
    json(res, { error: String(e.message || e) }, 400);
  }
});

load();
server.listen(PORT, HOST, () => console.log(`board on http://${HOST}:${PORT} (rev ${state.rev})`));
