export const KV_KEY = 'domains:index';

export function getKV(env) {
  return env.DOMAINS_KV ?? env.KV ?? null;
}

export class KVStorage {
  constructor(kv) {
    this.kv = kv;
  }

  async readAll() {
    const raw = await this.kv.get(KV_KEY, 'json');
    if (raw === null || raw === undefined) return [];
    if (!Array.isArray(raw)) throw new Error('KV 数据格式异常：domains:index 不是数组');
    return raw;
  }

  async writeAll(records) {
    records.sort((a, b) => a.expiresAt.localeCompare(b.expiresAt) || a.domain.localeCompare(b.domain));
    await this.kv.put(KV_KEY, JSON.stringify(records));
  }

  async list() {
    const records = await this.readAll();
    return records.sort((a, b) => a.expiresAt.localeCompare(b.expiresAt) || a.domain.localeCompare(b.domain));
  }

  async create(input, id, now) {
    const records = await this.readAll();
    if (records.some((r) => String(r.domain ?? '').toLowerCase() === input.domain.toLowerCase())) {
      const err = new Error('该域名已存在');
      err.code = 'DOMAIN_EXISTS';
      throw err;
    }
    const record = { id, ...input, createdAt: now, updatedAt: now };
    records.push(record);
    await this.writeAll(records);
    return record;
  }

  async update(id, input, now) {
    const records = await this.readAll();
    const idx = records.findIndex((r) => r.id === id);
    if (idx === -1) return null;
    if (records.some((r) => r.id !== id && String(r.domain ?? '').toLowerCase() === input.domain.toLowerCase())) {
      const err = new Error('该域名已存在');
      err.code = 'DOMAIN_EXISTS';
      throw err;
    }
    const record = {
      ...records[idx],
      ...input,
      id,
      createdAt: records[idx].createdAt,
      updatedAt: now,
    };
    records[idx] = record;
    await this.writeAll(records);
    return record;
  }

  async remove(id) {
    const records = await this.readAll();
    const next = records.filter((r) => r.id !== id);
    if (next.length === records.length) return false;
    await this.writeAll(next);
    return true;
  }

  async importMany(inputs, now) {
    if (!inputs.length) return { created: 0, updated: 0, total: 0 };
    const records = await this.readAll();
    const indexByDomain = new Map();
    records.forEach((r, i) => indexByDomain.set(String(r.domain ?? '').toLowerCase(), i));
    let created = 0;
    let updated = 0;
    for (const input of inputs) {
      const key = input.domain.toLowerCase();
      const idx = indexByDomain.get(key);
      if (idx === undefined) {
        records.push({ id: crypto.randomUUID(), ...input, createdAt: now, updatedAt: now });
        indexByDomain.set(key, records.length - 1);
        created++;
      } else {
        const existing = records[idx];
        records[idx] = { ...existing, ...input, id: existing.id, createdAt: existing.createdAt, updatedAt: now };
        updated++;
      }
    }
    await this.writeAll(records);
    return { created, updated, total: inputs.length };
  }
}

export function getStorage(env) {
  return new KVStorage(getKV(env));
}

export function isValidTimezone(tz) {
  if (typeof tz !== 'string' || !tz.trim()) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch (e) {
    return false;
  }
}

export function getDefaultSettings(env) {
  const timezone = env.TIMEZONE && isValidTimezone(env.TIMEZONE) ? env.TIMEZONE : 'Asia/Shanghai';
  const n = parseInt(env.EXPIRE_WARN_DAYS ?? '90', 10);
  const warnDays = Number.isFinite(n) && n >= 1 && n <= 3650 ? n : 90;
  return { warnDays, timezone };
}
