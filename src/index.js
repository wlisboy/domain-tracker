import { getKV, getStorage, getDefaultSettings } from './storage.js';
import { REGISTRARS } from './registrars.js';
import { renderApp } from './ui.js';
import { renderKvSetup, renderLogin, renderSetup } from './login.js';
import { BUILD_TIME } from './build-info.js';
import { REPO_API, REPO_URL } from './repo.js';
import {
  SESSION_COOKIE, checkLogin, clearCookie, createSession, getCredentials, readCookie, sessionCookie, verifySession,
} from './auth.js';

const SECURITY_HEADERS = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...SECURITY_HEADERS, ...headers },
  });
}

const html = (body, status = 200) =>
  new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', ...SECURITY_HEADERS } });

const redirect = (to) => new Response(null, { status: 302, headers: { Location: to, ...SECURITY_HEADERS } });

function nowISO() {
  return new Date().toISOString();
}

const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidDate(value) {
  if (!DATE_RE.test(value)) return false;
  const year = Number(value.slice(0, 4));
  if (year < 1900 || year > 9999) return false;
  const date = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

const LOGIN_MAX_FAILURES = 5;
const LOGIN_WINDOW_SECONDS = 15 * 60;

function loginLimitKey(request) {
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  return new Request('https://domain-tracker.internal/login-limit/' + encodeURIComponent(ip));
}

async function readLoginFailures(request) {
  if (typeof caches === 'undefined' || !caches.default) return 0;
  try {
    const res = await caches.default.match(loginLimitKey(request));
    if (!res) return 0;
    const data = await res.json().catch(() => null);
    const n = Number(data && data.failures);
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch (err) {
    return 0;
  }
}

async function writeLoginFailures(request, failures) {
  if (typeof caches === 'undefined' || !caches.default) return;
  try {
    const key = loginLimitKey(request);
    if (failures <= 0) {
      await caches.default.delete(key);
      return;
    }
    await caches.default.put(key, new Response(JSON.stringify({ failures }), {
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'max-age=' + LOGIN_WINDOW_SECONDS,
      },
    }));
  } catch (err) {}
}

const VERSION_CACHE_SECONDS = 30 * 60;

async function fetchLatestRepoVersion() {
  const cacheKey = new Request('https://domain-tracker.internal/github-latest-v2');
  const hasCache = typeof caches !== 'undefined' && caches.default;
  if (hasCache) {
    try {
      const cached = await caches.default.match(cacheKey);
      if (cached) return await cached.json();
    } catch (e) {}
  }
  let latest = null;
  let repoBuildAt = '';
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'domain-tracker' };
  try {
    const [commitReq, fileReq] = await Promise.allSettled([
      fetch(REPO_API + '/commits?per_page=1', { headers }),
      fetch(REPO_API + '/contents/_worker.js', { headers: { ...headers, Accept: 'application/vnd.github.raw+json' } }),
    ]);
    if (commitReq.status === 'fulfilled' && commitReq.value.ok) {
      const commits = await commitReq.value.json();
      const commit = Array.isArray(commits) ? commits[0] : null;
      const info = commit && commit.commit;
      const publishedAt = info && ((info.committer && info.committer.date) || (info.author && info.author.date));
      if (publishedAt) {
        latest = {
          type: 'commit',
          tag: '',
          title: info.message ? String(info.message).split('\n')[0] : '',
          publishedAt,
          url: commit.html_url || REPO_URL,
        };
      }
    }
    if (fileReq.status === 'fulfilled' && fileReq.value.ok) {
      const text = await fileReq.value.text();
      const match = text.match(/^\/\/ build:\s*(\S+)/m);
      if (match) repoBuildAt = match[1];
    }
  } catch (e) {}
  const result = { latest, repoBuildAt };
  if (latest && repoBuildAt && hasCache) {
    try {
      await caches.default.put(cacheKey, new Response(JSON.stringify(result), {
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=' + VERSION_CACHE_SECONDS },
      }));
    } catch (e) {}
  }
  return result;
}

function parseInput(body) {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return { ok: false, error: '请求体必须是 JSON 对象' };
  const b = body;
  const domain = String(b.domain ?? '').trim().toLowerCase();
  if (!DOMAIN_RE.test(domain)) return { ok: false, error: '域名格式不正确' };
  const registrar = String(b.registrar ?? '').trim();
  if (registrar.length > 100) return { ok: false, error: '注册商名称不能超过 100 个字符' };
  const registrarUrl = String(b.registrarUrl ?? '').trim();
  if (registrarUrl) {
    if (registrarUrl.length > 2048) return { ok: false, error: '续期地址不能超过 2048 个字符' };
    let parsedUrl = null;
    try {
      parsedUrl = new URL(registrarUrl);
    } catch (e) {
      return { ok: false, error: '续期地址格式不正确' };
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      return { ok: false, error: '续期地址必须以 http(s):// 开头' };
    }
  }
  const registeredAt = String(b.registeredAt ?? '').trim();
  const expiresAt = String(b.expiresAt ?? '').trim();
  if (!isValidDate(registeredAt) || !isValidDate(expiresAt)) {
    return { ok: false, error: '注册时间/到期时间必须是有效日期（YYYY-MM-DD）' };
  }
  if (expiresAt < registeredAt) return { ok: false, error: '到期时间不能早于注册时间' };
  const rawWarn = Number(b.warnDays ?? 0);
  const warnDays = Number.isInteger(rawWarn) && rawWarn >= 0 && rawWarn <= 3650 ? rawWarn : 0;
  return {
    ok: true,
    input: {
      domain,
      registrar,
      registrarUrl,
      registeredAt,
      expiresAt,
      notes: String(b.notes ?? '').trim().slice(0, 500),
      warnDays,
    },
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const isApi = url.pathname.startsWith('/api/');

    const cred = getCredentials(env);
    if (!cred) return isApi ? json({ error: '未配置登录账号' }, 503) : html(renderSetup(), 503);

    if (!getKV(env)) {
      return isApi
        ? json({ error: '未绑定 KV 命名空间,请在 Worker 设置 → 绑定 中添加 KV,变量名填 DOMAINS_KV 或 KV' }, 503)
        : html(renderKvSetup(), 503);
    }

    if (url.pathname === '/api/login' && request.method === 'POST') {
      const failures = await readLoginFailures(request);
      if (failures >= LOGIN_MAX_FAILURES) {
        return json({ error: '尝试次数过多，请稍后再试' }, 429, { 'Retry-After': String(LOGIN_WINDOW_SECONDS) });
      }
      const body = (await request.json().catch(() => ({}))) ?? {};
      if (!(await checkLogin(cred, body.username, body.password))) {
        await writeLoginFailures(request, failures + 1);
        return json({ error: '账号或密码错误' }, 401);
      }
      await writeLoginFailures(request, 0);
      return json({ ok: true }, 200, { 'Set-Cookie': sessionCookie(await createSession(cred)) });
    }
    if (url.pathname === '/api/logout' && request.method === 'POST') {
      return json({ ok: true }, 200, { 'Set-Cookie': clearCookie() });
    }

    const loggedIn = await verifySession(cred, readCookie(request, SESSION_COOKIE));
    if (url.pathname === '/login' && request.method === 'GET') {
      return loggedIn ? redirect('/') : html(renderLogin());
    }

    if (!loggedIn) {
      return isApi ? json({ error: '未登录' }, 401) : redirect('/login');
    }

    if (url.pathname === '/' && request.method === 'GET') {
      const settings = getDefaultSettings(env);
      return html(renderApp({
        username: cred.username,
        registrars: REGISTRARS,
        warnDays: settings.warnDays,
        timezone: settings.timezone,
      }));
    }

    const storage = getStorage(env);
    try {
      if (url.pathname === '/api/domains' && request.method === 'GET') {
        return json({ domains: await storage.list() });
      }
      if (url.pathname === '/api/version' && request.method === 'GET') {
        const buildTimestamp = Date.parse(BUILD_TIME);
        const { latest, repoBuildAt } = await fetchLatestRepoVersion();
        const repoBuildTimestamp = Date.parse(repoBuildAt);
        const updateAvailable = Number.isFinite(buildTimestamp) && Number.isFinite(repoBuildTimestamp) && repoBuildTimestamp > buildTimestamp;
        return json({
          buildAt: BUILD_TIME,
          buildTimestamp: Number.isFinite(buildTimestamp) ? buildTimestamp : null,
          repoBuildAt: repoBuildAt || null,
          latest,
          updateAvailable,
        });
      }
      if (url.pathname === '/api/export' && request.method === 'GET') {
        return json(
          { version: 1, exportedAt: nowISO(), domains: await storage.list() },
          200,
          { 'Content-Disposition': 'attachment; filename="domain-tracker-backup.json"' },
        );
      }
      if (url.pathname === '/api/import' && request.method === 'POST') {
        const body = await request.json().catch(() => null);
        const rawList = Array.isArray(body) ? body : body && Array.isArray(body.domains) ? body.domains : null;
        if (!rawList) return json({ error: '导入内容格式不正确，应为 { domains: [...] } 或数组' }, 400);
        if (rawList.length > 2000) return json({ error: '单次最多导入 2000 条记录' }, 400);
        const inputs = [];
        for (let i = 0; i < rawList.length; i++) {
          const parsed = parseInput(rawList[i]);
          if (!parsed.ok) return json({ error: `第 ${i + 1} 条记录无效：${parsed.error}` }, 400);
          inputs.push(parsed.input);
        }
        const result = await storage.importMany(inputs, nowISO());
        return json({ ok: true, ...result });
      }
      if (url.pathname === '/api/domains' && request.method === 'POST') {
        const parsed = parseInput(await request.json().catch(() => null));
        if (!parsed.ok) return json({ error: parsed.error }, 400);
        const record = await storage.create(parsed.input, crypto.randomUUID(), nowISO());
        return json({ domain: record }, 201);
      }
      const idMatch = url.pathname.match(/^\/api\/domains\/([0-9a-f-]{36})$/i);
      if (idMatch && request.method === 'PUT') {
        const parsed = parseInput(await request.json().catch(() => null));
        if (!parsed.ok) return json({ error: parsed.error }, 400);
        const record = await storage.update(idMatch[1], parsed.input, nowISO());
        return record ? json({ domain: record }) : json({ error: '域名不存在' }, 404);
      }
      if (idMatch && request.method === 'DELETE') {
        const removed = await storage.remove(idMatch[1]);
        return removed ? json({ ok: true }) : json({ error: '域名不存在' }, 404);
      }
      return json({ error: 'Not Found' }, 404);
    } catch (err) {
      if (err && err.code === 'DOMAIN_EXISTS') return json({ error: err.message }, 409);
      console.error(err);
      return json({ error: '服务器内部错误,请检查 KV 绑定 DOMAINS_KV 与变量配置' }, 500);
    }
  },
};
