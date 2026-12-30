export const SESSION_COOKIE = 'dt_session';
const SESSION_DAYS = 7;

const encoder = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const sha256 = (text) => crypto.subtle.digest('SHA-256', encoder.encode(text)).then(hex);

export function getCredentials(env) {
  const legacy = String(env.ADMIN ?? '');
  const username = env.AUTH_USERNAME || (legacy ? 'admin' : '');
  const password = env.AUTH_PASSWORD || legacy;
  if (!username || !password) return null;
  const sessionSecret = typeof env.SESSION_SECRET === 'string' ? env.SESSION_SECRET.trim() : '';
  return { username, password, sessionSecret };
}

function same(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function checkLogin(cred, username, password) {
  const [expected, actual] = await Promise.all([
    sha256(cred.username + '\n' + cred.password),
    sha256(String(username ?? '') + '\n' + String(password ?? '')),
  ]);
  return same(expected, actual);
}

async function sign(cred, body) {
  const seedText = cred.sessionSecret
    ? 'domain-tracker:session:' + cred.sessionSecret + '\n' + cred.username + '\n' + cred.password
    : 'domain-tracker:' + cred.username + '\n' + cred.password;
  const seed = await crypto.subtle.digest('SHA-256', encoder.encode(seedText));
  const key = await crypto.subtle.importKey('raw', seed, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, encoder.encode(body)));
}

export async function createSession(cred) {
  const expiresAt = String(Date.now() + SESSION_DAYS * 86400000);
  return expiresAt + '.' + (await sign(cred, expiresAt));
}

export async function verifySession(cred, token) {
  if (!token) return false;
  const dot = token.indexOf('.');
  const expiresAt = token.slice(0, dot);
  if (!/^\d{13}$/.test(expiresAt) || Number(expiresAt) <= Date.now()) return false;
  return same(await sign(cred, expiresAt), token.slice(dot + 1));
}

export function readCookie(request, name) {
  for (const part of (request.headers.get('Cookie') ?? '').split(/;\s*/)) {
    const eq = part.indexOf('=');
    if (part.slice(0, eq) === name) return part.slice(eq + 1);
  }
  return null;
}

function cookieHeader(value, maxAge) {
  return `${SESSION_COOKIE}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}

export function sessionCookie(token) {
  return cookieHeader(token, SESSION_DAYS * 86400);
}

export function clearCookie() {
  return cookieHeader('', 0);
}
