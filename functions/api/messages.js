import {
  validateMessage,
  validateUsername,
  validateRating,
} from '../../public/js/moderation.js';
import {
  extractClientIp,
  normalizeIp,
  hashIp,
  listMessages,
  getRatingStats,
  insertMessageAtomic,
} from '../_lib/db.js';

const MAX_BODY_BYTES = 2048;

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders,
    },
  });
}

async function handleGet(request, env) {
  const url = new URL(request.url);
  const hasAfter = url.searchParams.has('after');
  let afterId = null;

  if (hasAfter) {
    const rawAfter = url.searchParams.get('after');
    if (rawAfter === null || !/^\d+$/.test(rawAfter)) {
      return jsonResponse({ error: 'Invalid after cursor' }, 400);
    }
    afterId = Number(rawAfter);
    if (!Number.isSafeInteger(afterId) || afterId < 0) {
      return jsonResponse({ error: 'Invalid after cursor' }, 400);
    }
  }

  const messages = await listMessages(env.DB, afterId);
  if (afterId !== null && messages.length === 0) {
    return new Response(null, {
      status: 204,
      headers: {
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }

  const stats = await getRatingStats(env.DB);
  return jsonResponse({ messages, stats }, 200);
}

async function handlePost(request, env) {
  const salt = env?.RATE_LIMIT_SALT;
  if (!salt || typeof salt !== 'string' || salt.trim().length === 0) {
    return jsonResponse({ error: 'Server configuration error' }, 500);
  }

  const contentType = request.headers.get('Content-Type') || '';
  if (!contentType.toLowerCase().includes('application/json')) {
    return jsonResponse({ error: 'Content-Type must be application/json' }, 415);
  }

  const contentLengthHeader = request.headers.get('Content-Length');
  if (contentLengthHeader !== null) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
      return jsonResponse({ error: 'Payload too large' }, 413);
    }
  }

  let rawText;
  try {
    const buf = await request.arrayBuffer();
    if (buf.byteLength > MAX_BODY_BYTES) {
      return jsonResponse({ error: 'Payload too large' }, 413);
    }
    rawText = new TextDecoder().decode(buf);
  } catch {
    return jsonResponse({ error: 'Unable to read request body' }, 400);
  }

  let payload;
  try {
    payload = JSON.parse(rawText);
  } catch {
    return jsonResponse({ error: 'Invalid JSON payload' }, 400);
  }

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return jsonResponse({ error: 'Invalid JSON payload' }, 400);
  }

  const userRes = validateUsername(payload.username);
  if (!userRes.ok) {
    return jsonResponse({ error: userRes.error, code: userRes.code }, 400);
  }

  const ratingRes = validateRating(payload.rating);
  if (!ratingRes.ok) {
    return jsonResponse({ error: ratingRes.error, code: ratingRes.code }, 400);
  }

  const msgRes = validateMessage(payload.body);
  if (!msgRes.ok) {
    return jsonResponse({ error: msgRes.error, code: msgRes.code }, 400);
  }

  const rawIp = extractClientIp(request, env);
  const normalizedIp = normalizeIp(rawIp);
  const ipHash = await hashIp(normalizedIp, salt);

  const insertRes = await insertMessageAtomic(env.DB, {
    username: userRes.value,
    rating: ratingRes.value,
    body: msgRes.value,
    ipHash,
    now: Date.now(),
  });

  if (!insertRes.ok) {
    const errMsg =
      insertRes.reason === 'duplicate'
        ? `Duplicate review — wait ${insertRes.retryAfter}s`
        : `Slow down — wait ${insertRes.retryAfter}s`;
    return jsonResponse(
      { error: errMsg, code: 'RATE_LIMITED', retryAfter: insertRes.retryAfter },
      429,
      { 'Retry-After': String(insertRes.retryAfter) },
    );
  }

  const stats = await getRatingStats(env.DB);
  return jsonResponse({ message: insertRes.message, stats }, 201);
}

export async function onRequest(context) {
  const { request, env } = context;

  if (!env?.DB) {
    return jsonResponse({ error: 'Database unavailable' }, 500);
  }

  if (request.method === 'GET') {
    return handleGet(request, env);
  }

  if (request.method === 'POST') {
    return handlePost(request, env);
  }

  return jsonResponse({ error: 'Method not allowed' }, 405, {
    Allow: 'GET, POST',
  });
}
