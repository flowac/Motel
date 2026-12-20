// D1 database helpers, IP privacy/normalization, rating stats, and atomic rate limiting.

export const COOLDOWN_MS = 3000;
export const WINDOW_MS = 60000;
export const WINDOW_MAX = 8;
export const DUPLICATE_MS = 30000;
export const RETENTION_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
export const RETENTION_MAX_ROWS = 1000;
export const INITIAL_LIMIT = 50;
export const AFTER_LIMIT = 100;

export function extractClientIp(request, env) {
  const cfIp = request.headers.get('CF-Connecting-IP');
  if (cfIp && cfIp.trim()) {
    return cfIp.trim();
  }

  // Only trust X-Forwarded-For in explicit local DEV_MODE
  if (env?.DEV_MODE === '1') {
    const xff = request.headers.get('X-Forwarded-For');
    if (xff && xff.trim()) {
      return xff.split(',')[0].trim();
    }
    return '127.0.0.1';
  }

  return 'unknown';
}

function expandIpv6ToPrefix64(ip) {
  const v4Mapped = ip.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i);
  if (v4Mapped) {
    return v4Mapped[1];
  }

  const clean = ip.split('%')[0].toLowerCase();
  const halves = clean.split('::');
  if (halves.length > 2) return clean;

  let groups = [];
  if (halves.length === 2) {
    const left = halves[0] ? halves[0].split(':') : [];
    const right = halves[1] ? halves[1].split(':') : [];
    const missing = 8 - (left.length + right.length);
    if (missing < 0) return clean;
    groups = [...left, ...Array(missing).fill('0'), ...right];
  } else {
    groups = clean.split(':');
  }

  if (groups.length !== 8) return clean;
  const prefix = groups
    .slice(0, 4)
    .map((g) => g.padStart(4, '0'))
    .join(':');
  return `${prefix}::/64`;
}

export function normalizeIp(rawIp) {
  const ip = String(rawIp || 'unknown').trim();
  if (ip.includes(':')) {
    return expandIpv6ToPrefix64(ip);
  }
  return ip;
}

export async function hashIp(normalizedIp, salt) {
  const data = new TextEncoder().encode(`${salt}:${normalizedIp}`);
  const digest = await crypto.subtle.digest('SHA-256', data);
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export async function listMessages(db, afterId) {
  if (afterId === null) {
    const { results } = await db
      .prepare(
        `SELECT id, username, rating, body, created_at
         FROM (
           SELECT id, username, rating, body, created_at
           FROM messages
           ORDER BY id DESC
           LIMIT ?
         )
         ORDER BY id ASC`,
      )
      .bind(INITIAL_LIMIT)
      .all();
    return results || [];
  }

  const { results } = await db
    .prepare(
      `SELECT id, username, rating, body, created_at
       FROM messages
       WHERE id > ?
       ORDER BY id ASC
       LIMIT ?`,
    )
    .bind(afterId, AFTER_LIMIT)
    .all();
  return results || [];
}

export async function getRatingStats(db) {
  const row = await db
    .prepare('SELECT COUNT(*) AS count, AVG(rating) AS average FROM messages')
    .first();

  const count = Number(row?.count || 0);
  if (count <= 0 || row?.average === null || row?.average === undefined) {
    return { count: 0, average: null };
  }

  return {
    count,
    average: Math.round(Number(row.average) * 10) / 10,
  };
}

export async function insertMessageAtomic(db, { username, rating, body, ipHash, now }) {
  const cooldownCutoff = now - COOLDOWN_MS;
  const duplicateCutoff = now - DUPLICATE_MS;
  const windowCutoff = now - WINDOW_MS;

  const inserted = await db
    .prepare(
      `INSERT INTO messages (username, rating, body, ip_hash, created_at)
       SELECT ?, ?, ?, ?, ?
       WHERE NOT EXISTS (
         SELECT 1 FROM messages
         WHERE ip_hash = ?
           AND (created_at > ? OR (body = ? AND created_at > ?))
       )
       AND (
         SELECT COUNT(*) FROM messages
         WHERE ip_hash = ?
           AND created_at > ?
       ) < ?
       RETURNING id, username, rating, body, created_at`,
    )
    .bind(
      username,
      rating,
      body,
      ipHash,
      now,
      ipHash,
      cooldownCutoff,
      body,
      duplicateCutoff,
      ipHash,
      windowCutoff,
      WINDOW_MAX,
    )
    .first();

  if (inserted) {
    if (inserted.id % 50 === 0) {
      const oldestAllowed = now - RETENTION_DAYS_MS;
      await db
        .prepare(
          `DELETE FROM messages
           WHERE created_at < ?
              OR id NOT IN (SELECT id FROM messages ORDER BY id DESC LIMIT ?)`,
        )
        .bind(oldestAllowed, RETENTION_MAX_ROWS)
        .run();
    }
    return { ok: true, message: inserted };
  }

  const { results: recentRows = [] } = await db
    .prepare(
      `SELECT body, created_at
       FROM messages
       WHERE ip_hash = ?
         AND created_at > ?
       ORDER BY created_at DESC`,
    )
    .bind(ipHash, windowCutoff)
    .all();

  let retryMs = COOLDOWN_MS;
  let reason = 'cooldown';

  const duplicateRow = recentRows.find(
    (r) => r.body === body && r.created_at > duplicateCutoff,
  );
  if (duplicateRow) {
    retryMs = Math.max(1000, duplicateRow.created_at + DUPLICATE_MS - now);
    reason = 'duplicate';
  } else if (recentRows.length >= WINDOW_MAX) {
    const oldestInWindow = recentRows[WINDOW_MAX - 1];
    retryMs = Math.max(1000, oldestInWindow.created_at + WINDOW_MS - now);
    reason = 'window';
  } else if (recentRows.length > 0 && recentRows[0].created_at > cooldownCutoff) {
    retryMs = Math.max(1000, recentRows[0].created_at + COOLDOWN_MS - now);
    reason = 'cooldown';
  }

  return {
    ok: false,
    reason,
    retryAfter: Math.max(1, Math.ceil(retryMs / 1000)),
  };
}
