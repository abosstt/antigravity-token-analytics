import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';

const MAX_BODY_BYTES = 4 * 1024 * 1024;
const IDE_MODE = process.env.ANTIGRAVITY_IDE_MODE === '1';

function getShimDataDir() {
  return process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR ||
    join(homedir(), '.gemini', 'antigravity', 'sidecar_data', 'token-analytics', 'analytics_pane', 'data');
}

function getPrefsPath() {
  return join(getShimDataDir(), 'ide-ui-prefs.json');
}

function loadPrefs() {
  try {
    const p = getPrefsPath();
    if (!existsSync(p)) return {};
    const parsed = JSON.parse(readFileSync(p, 'utf-8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function savePrefs(prefs) {
  try {
    const dir = getShimDataDir();
    mkdirSync(dir, { recursive: true });
    writeFileSync(getPrefsPath(), JSON.stringify(prefs, null, 2), 'utf-8');
  } catch {
    // Ignore read-only data dir errors gracefully.
  }
}

export class Response {
  constructor(body = '', init = {}) {
    const opts = init && typeof init === 'object' ? init : {};
    this.status = Number.isInteger(opts.status) ? opts.status : 200;
    this.headers = {};
    if (opts.headers && typeof opts.headers === 'object') {
      for (const [k, v] of Object.entries(opts.headers)) {
        if (v !== undefined && v !== null) this.headers[k] = String(v);
      }
    }
    const contentType = opts.contentType || this.headers['Content-Type'] || this.headers['content-type'];
    if (contentType) {
      this.headers['Content-Type'] = String(contentType);
    }
    if (Buffer.isBuffer(body) || body instanceof Uint8Array) {
      this.body = Buffer.from(body);
    } else if (typeof body === 'string') {
      this.body = body;
      if (!this.headers['Content-Type']) this.headers['Content-Type'] = 'text/plain; charset=utf-8';
    } else if (body === undefined || body === null) {
      this.body = '';
    } else {
      this.body = JSON.stringify(body);
      if (!this.headers['Content-Type']) this.headers['Content-Type'] = 'application/json; charset=utf-8';
    }
  }
}

function normalizeMethod(m) {
  return String(m || 'GET').trim().toUpperCase() || 'GET';
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf-8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        resolve(raw);
      }
    });
    req.on('error', reject);
  });
}

function sendResult(res, result, defaultContentType = 'application/json; charset=utf-8') {
  if (result instanceof Response) {
    const headers = { 'Cache-Control': 'no-store', ...result.headers };
    if (!headers['Content-Type']) headers['Content-Type'] = defaultContentType;
    res.writeHead(result.status || 200, headers);
    res.end(result.body);
    return;
  }
  if (typeof result === 'string') {
    res.writeHead(200, {
      'Content-Type': defaultContentType,
      'Cache-Control': 'no-store',
    });
    res.end(result);
    return;
  }
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(result === undefined ? {} : result));
}

function buildPreloadScript(initialPrefs, convId) {
  const safePrefsJson = JSON.stringify(initialPrefs || {}).replace(/</g, '\\u003c');
  const safeConvJson = JSON.stringify(String(convId || '')).replace(/</g, '\\u003c');
  return `(() => {
  const INITIAL_PREFS = ${safePrefsJson};
  const CONV_ID = ${safeConvJson};
  const KEY_PREFIX = 'agy-token-analytics-';
  const mem = new Map(Object.entries(INITIAL_PREFS));
  let flushTimer = null;

  function schedulePersist() {
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = setTimeout(() => {
      flushTimer = null;
      const obj = {};
      for (const [k, v] of mem.entries()) obj[k] = v;
      try {
        fetch('/api/ide/prefs', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(obj),
          keepalive: true,
        }).catch(() => {});
      } catch {}
    }, 120);
  }

  try {
    const origSet = Storage.prototype.setItem;
    const origGet = Storage.prototype.getItem;
    const origRemove = Storage.prototype.removeItem;
    for (const [k, v] of Object.entries(INITIAL_PREFS)) {
      try { origSet.call(window.localStorage, k, String(v)); } catch {}
    }
    Storage.prototype.getItem = function (key) {
      if (this === window.localStorage && typeof key === 'string' && key.startsWith(KEY_PREFIX) && mem.has(key)) {
        return mem.get(key);
      }
      return origGet.call(this, key);
    };
    Storage.prototype.setItem = function (key, val) {
      if (this === window.localStorage && typeof key === 'string' && key.startsWith(KEY_PREFIX)) {
        mem.set(String(key), String(val));
        schedulePersist();
      }
      return origSet.call(this, key, val);
    };
    Storage.prototype.removeItem = function (key) {
      if (this === window.localStorage && typeof key === 'string' && key.startsWith(KEY_PREFIX)) {
        mem.delete(String(key));
        schedulePersist();
      }
      return origRemove.call(this, key);
    };
  } catch {}

  window.sidecar = {
    conversationId: CONV_ID,
    fetch: (input, init) => fetch(input, init),
  };

  function applyHostTheme(payload) {
    if (!payload || typeof payload !== 'object') return;
    const root = document.documentElement;
    if (payload.vars && typeof payload.vars === 'object') {
      for (const [name, value] of Object.entries(payload.vars)) {
        if (typeof name === 'string' && name.startsWith('--') && typeof value === 'string' && value) {
          root.style.setProperty(name, value);
        }
      }
    }
    if (payload.theme === 'dark' || payload.theme === 'light') {
      root.dataset.theme = payload.theme;
      root.style.colorScheme = payload.theme;
    }
  }

  window.addEventListener('message', (event) => {
    const msg = event?.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'sidecar-theme' || msg.type === 'ta-theme') {
      applyHostTheme(msg);
    } else if (msg.type === 'ta-refresh') {
      document.getElementById('btn-refresh')?.click();
    }
  });

  document.addEventListener('click', (event) => {
    const target = event.target?.closest?.('a[href]');
    if (!target) return;
    if (target.hasAttribute('download')) return;
    const href = target.getAttribute('href') || '';
    if (!/^https?:\\/\\//i.test(href)) return;
    try {
      const parsed = new URL(href, location.href);
      if (parsed.origin === location.origin) return;
      if (window.parent && window.parent !== window) {
        event.preventDefault();
        window.parent.postMessage({ type: 'sidecar-open-external', url: parsed.toString() }, '*');
      }
    } catch {}
  }, true);

  if (window.parent && window.parent !== window) {
    try { window.parent.postMessage({ type: 'sidecar-ready' }, '*'); } catch {}
  }
})();
`;
}

export class SidecarApp {
  constructor() {
    this.config = {
      conversationId: String(process.env.ANTIGRAVITY_CONVERSATION_ID || '').trim(),
    };
    this._pages = new Map();
    this._routes = new Map();
  }

  page(route, handler) {
    this._pages.set(String(route || '/'), handler);
  }

  api(route, handler, method = 'GET') {
    const normalizedRoute = String(route || '/');
    const methods = Array.isArray(method) ? method : [method];
    for (const m of methods) {
      this._routes.set(`${normalizeMethod(m)} ${normalizedRoute}`, handler);
    }
  }

  async _handleRequest(req, res) {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = reqUrl.pathname;
    const method = normalizeMethod(req.method);

    if (method === 'GET' && pathname === '/preload.js') {
      const prefs = loadPrefs();
      return sendResult(res, buildPreloadScript(prefs, this.config.conversationId), 'application/javascript; charset=utf-8');
    }

    if (method === 'GET' && pathname === '/api/ide/prefs') {
      return sendResult(res, { ok: true, prefs: loadPrefs() });
    }

    if (method === 'POST' && pathname === '/api/ide/prefs') {
      const body = await readJsonBody(req);
      if (body && typeof body === 'object' && !Array.isArray(body)) {
        const clean = {};
        for (const [k, v] of Object.entries(body)) {
          if (typeof k === 'string' && typeof v === 'string') clean[k] = v;
        }
        savePrefs(clean);
      }
      return sendResult(res, { ok: true });
    }

    if (IDE_MODE && method === 'POST' && (pathname === '/api/update/apply' || pathname === '/api/update/rollback')) {
      return sendResult(
        res,
        new Response(
          JSON.stringify({
            ok: false,
            error: '当前运行在 Antigravity IDE 扩展模式：请从 GitHub Releases 下载新版 .vsix 安装，或运行一键安装脚本（-Target ide / --target ide）更新。',
          }),
          { status: 400, contentType: 'application/json; charset=utf-8' },
        ),
      );
    }

    if (method === 'GET' && this._pages.has(pathname)) {
      const handler = this._pages.get(pathname);
      const query = Object.fromEntries(reqUrl.searchParams.entries());
      const out = await handler(query);
      return sendResult(res, out, 'text/html; charset=utf-8');
    }

    const apiKey = `${method} ${pathname}`;
    if (this._routes.has(apiKey)) {
      const handler = this._routes.get(apiKey);
      const data = method === 'GET'
        ? Object.fromEntries(reqUrl.searchParams.entries())
        : await readJsonBody(req);
      const out = await handler(data);
      return sendResult(res, out, 'application/json; charset=utf-8');
    }

    return sendResult(
      res,
      new Response(JSON.stringify({ ok: false, error: `Not Found: ${method} ${pathname}` }), {
        status: 404,
        contentType: 'application/json; charset=utf-8',
      }),
    );
  }

  run() {
    const server = createServer((req, res) => {
      Promise.resolve(this._handleRequest(req, res)).catch((err) => {
        const msg = String(err?.message || err || 'Internal Server Error');
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        }
        res.end(JSON.stringify({ ok: false, error: msg }));
      });
    });

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        console.log(`[sidecar] listening on 127.0.0.1:${addr.port}`);
      }
    });

    const shutdown = () => {
      try {
        server.close(() => process.exit(0));
        setTimeout(() => process.exit(0), 500).unref();
      } catch {
        process.exit(0);
      }
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    return server;
  }
}
