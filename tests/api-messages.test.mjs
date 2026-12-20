import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSqliteD1Adapter } from '../scripts/sqlite-d1-adapter.mjs';
import { onRequest } from '../functions/api/messages.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATION_PATH = path.resolve(__dirname, '../migrations/0001_init.sql');

function createTestEnv(overrides = {}) {
  const db = createSqliteD1Adapter(':memory:', MIGRATION_PATH);
  return {
    db,
    env: {
      DB: db,
      RATE_LIMIT_SALT: 'test-salt-value-123456',
      ...overrides,
    },
  };
}

function makeRequest(url, options = {}) {
  return new Request(url, options);
}

function postJson(body, headers = {}) {
  return makeRequest('https://motel.example/api/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'CF-Connecting-IP': '203.0.113.10',
      ...headers,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

test('GET returns newest 50 chronologically with stats, supports ?after + 204, validates after, omits ip_hash', async () => {
  const { db, env } = createTestEnv();
  try {
    // Empty initial state
    const resZero = await onRequest({
      request: makeRequest('https://motel.example/api/messages'),
      env,
    });
    assert.equal(resZero.status, 200);
    assert.equal(resZero.headers.get('X-Content-Type-Options'), 'nosniff');
    const zeroJson = await resZero.json();
    assert.deepEqual(zeroJson.messages, []);
    assert.deepEqual(zeroJson.stats, { count: 0, average: null });

    // Seed 55 reviews (ratings cycling 1..5 -> average = 3.0)
    for (let i = 1; i <= 55; i++) {
      const rating = ((i - 1) % 5) + 1;
      await db
        .prepare('INSERT INTO messages (username, rating, body, ip_hash, created_at) VALUES (?, ?, ?, ?, ?)')
        .bind(`guest_${i}`, rating, `review ${i}`, `hash_${i}`, 1700000000000 + i * 1000)
        .run();
    }

    const resInit = await onRequest({
      request: makeRequest('https://motel.example/api/messages'),
      env,
    });
    assert.equal(resInit.status, 200);
    assert.equal(resInit.headers.get('Cache-Control'), 'no-store');
    assert.equal(resInit.headers.get('X-Content-Type-Options'), 'nosniff');
    const initJson = await resInit.json();
    assert.equal(initJson.messages.length, 50);
    assert.equal(initJson.messages[0].id, 6);
    assert.equal(initJson.messages[49].id, 55);
    assert.equal(typeof initJson.messages[0].rating, 'number');
    assert.equal('ip_hash' in initJson.messages[0], false);
    assert.deepEqual(initJson.stats, { count: 55, average: 3 });

    // Incremental ?after=53 -> returns 54, 55 + stats
    const resAfter = await onRequest({
      request: makeRequest('https://motel.example/api/messages?after=53'),
      env,
    });
    assert.equal(resAfter.status, 200);
    const afterJson = await resAfter.json();
    assert.deepEqual(
      afterJson.messages.map((m) => m.id),
      [54, 55],
    );
    assert.deepEqual(afterJson.stats, { count: 55, average: 3 });

    // Incremental ?after=55 -> 204 No Content
    const resEmpty = await onRequest({
      request: makeRequest('https://motel.example/api/messages?after=55'),
      env,
    });
    assert.equal(resEmpty.status, 204);
    assert.equal(resEmpty.headers.get('Cache-Control'), 'no-store');
    assert.equal(resEmpty.headers.get('X-Content-Type-Options'), 'nosniff');

    // Invalid ?after -> 400
    for (const bad of ['-1', 'abc', '1.5', '']) {
      const resBad = await onRequest({
        request: makeRequest(`https://motel.example/api/messages?after=${encodeURIComponent(bad)}`),
        env,
      });
      assert.equal(resBad.status, 400, `Expected 400 for after=${JSON.stringify(bad)}`);
    }
  } finally {
    db.close();
  }
});

test('POST validates rating, content-type, payload size, JSON, moderation, method, and updates live stats', async () => {
  const { db, env } = createTestEnv();
  try {
    // 405 on unsupported method
    const resPut = await onRequest({
      request: makeRequest('https://motel.example/api/messages', { method: 'PUT' }),
      env,
    });
    assert.equal(resPut.status, 405);
    assert.equal(resPut.headers.get('Allow'), 'GET, POST');

    // 415 on non-JSON
    const res415 = await onRequest({
      request: makeRequest('https://motel.example/api/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain', 'CF-Connecting-IP': '203.0.113.10' },
        body: '{"username":"Nomad","rating":5,"body":"great"}',
      }),
      env,
    });
    assert.equal(res415.status, 415);

    // 413 on > 2KB body
    const bigBody = JSON.stringify({ username: 'Nomad', rating: 5, body: 'x'.repeat(2500) });
    const res413 = await onRequest({ request: postJson(bigBody), env });
    assert.equal(res413.status, 413);

    // 400 on malformed JSON
    const resBadJson = await onRequest({ request: postJson('{not valid json'), env });
    assert.equal(resBadJson.status, 400);

    // 400 on invalid rating
    for (const badRating of [0, 6, 4.5, '5', null, undefined]) {
      const resBadRating = await onRequest({
        request: postJson({ username: 'Nomad', rating: badRating, body: 'Dusty room' }),
        env,
      });
      assert.equal(resBadRating.status, 400);
      const j = await resBadRating.json();
      assert.equal(j.code, 'INVALID_RATING');
    }

    // 400 on link
    const resLink = await onRequest({
      request: postJson({ username: 'Nomad', rating: 5, body: 'book at example.com' }),
      env,
    });
    assert.equal(resLink.status, 400);
    assert.equal((await resLink.json()).code, 'LINK_BLOCKED');

    // 201 on valid POST #1 (rating 5)
    const resOk1 = await onRequest({
      request: postJson(
        { username: '  Desert_Drifter  ', rating: 5, body: '  Neon sign buzzes   all night.  ' },
        { 'CF-Connecting-IP': '203.0.113.11' },
      ),
      env,
    });
    assert.equal(resOk1.status, 201);
    assert.equal(resOk1.headers.get('X-Content-Type-Options'), 'nosniff');
    const okJson1 = await resOk1.json();
    assert.equal(okJson1.message.username, 'Desert_Drifter');
    assert.equal(okJson1.message.rating, 5);
    assert.equal(okJson1.message.body, 'Neon sign buzzes all night.');
    assert.equal('ip_hash' in okJson1.message, false);
    assert.deepEqual(okJson1.stats, { count: 1, average: 5 });

    // 201 on valid POST #2 (rating 4 from another IP -> average 4.5)
    const resOk2 = await onRequest({
      request: postJson(
        { username: 'Panam_Fan', rating: 4, body: 'Decent coffee in the lobby.' },
        { 'CF-Connecting-IP': '203.0.113.12' },
      ),
      env,
    });
    assert.equal(resOk2.status, 201);
    const okJson2 = await resOk2.json();
    assert.deepEqual(okJson2.stats, { count: 2, average: 4.5 });
  } finally {
    db.close();
  }
});

test('Atomic rate limiting: 10 concurrent POSTs from one IP yield exactly 1x 201 and 9x 429', async () => {
  const { db, env } = createTestEnv();
  try {
    const requests = Array.from({ length: 10 }, (_, i) =>
      onRequest({
        request: postJson({ username: 'V_77', rating: 5, body: `Sunset Motel review #${i}` }),
        env,
      }),
    );
    const responses = await Promise.all(requests);
    const statuses = responses.map((r) => r.status);
    assert.equal(statuses.filter((s) => s === 201).length, 1);
    assert.equal(statuses.filter((s) => s === 429).length, 9);

    const first429 = responses.find((r) => r.status === 429);
    const retryAfter = Number(first429.headers.get('Retry-After'));
    assert.ok(Number.isInteger(retryAfter) && retryAfter >= 1);
  } finally {
    db.close();
  }
});

test('Rate limiting enforces 30s duplicate guard, 8/60s rolling window, IPv6 /64 grouping, and ignores XFF in prod', async () => {
  const { db, env } = createTestEnv();
  try {
    // 1. Spoofed X-Forwarded-For ignored in production
    const r1 = await onRequest({
      request: postJson(
        { username: 'Netrunner', rating: 4, body: 'Review one' },
        { 'CF-Connecting-IP': '198.51.100.5', 'X-Forwarded-For': '1.1.1.1' },
      ),
      env,
    });
    assert.equal(r1.status, 201);

    const r2 = await onRequest({
      request: postJson(
        { username: 'Netrunner', rating: 4, body: 'Review two' },
        { 'CF-Connecting-IP': '198.51.100.5', 'X-Forwarded-For': '2.2.2.2' },
      ),
      env,
    });
    assert.equal(r2.status, 429);

    // 2. IPv6 /64 grouping
    const v6a = await onRequest({
      request: postJson(
        { username: 'V6Guest', rating: 3, body: 'Hello from v6 a' },
        { 'CF-Connecting-IP': '2001:db8:85a3:1::1' },
      ),
      env,
    });
    assert.equal(v6a.status, 201);

    const v6b = await onRequest({
      request: postJson(
        { username: 'V6Guest', rating: 3, body: 'Hello from v6 b' },
        { 'CF-Connecting-IP': '2001:0db8:85a3:0001::ffff' },
      ),
      env,
    });
    assert.equal(v6b.status, 429);

    // 3. 30s duplicate guard
    const now = Date.now();
    await db
      .prepare('UPDATE messages SET created_at = ? WHERE body = ?')
      .bind(now - 5000, 'Review one')
      .run();

    const rDup = await onRequest({
      request: postJson(
        { username: 'Netrunner', rating: 4, body: 'Review one' },
        { 'CF-Connecting-IP': '198.51.100.5' },
      ),
      env,
    });
    assert.equal(rDup.status, 429);

    // 4. 8/60s rolling window
    const freshIp = '203.0.113.99';
    const seedRes = await onRequest({
      request: postJson(
        { username: 'FloodGuest', rating: 5, body: 'seed 0' },
        { 'CF-Connecting-IP': freshIp },
      ),
      env,
    });
    assert.equal(seedRes.status, 201);
    const seedRow = await db.prepare('SELECT ip_hash FROM messages WHERE body = ?').bind('seed 0').first();
    await db
      .prepare('UPDATE messages SET created_at = ? WHERE body = ?')
      .bind(now - 45000, 'seed 0')
      .run();

    for (let i = 1; i < 8; i++) {
      await db
        .prepare('INSERT INTO messages (username, rating, body, ip_hash, created_at) VALUES (?, ?, ?, ?, ?)')
        .bind('FloodGuest', 5, `seed ${i}`, seedRow.ip_hash, now - 45000 + i * 4000)
        .run();
    }

    const r9th = await onRequest({
      request: postJson(
        { username: 'FloodGuest', rating: 5, body: 'ninth review' },
        { 'CF-Connecting-IP': freshIp },
      ),
      env,
    });
    assert.equal(r9th.status, 429);
    assert.ok(Number(r9th.headers.get('Retry-After')) >= 1);
  } finally {
    db.close();
  }
});

test('Missing RATE_LIMIT_SALT fails closed with 500', async () => {
  const { db, env } = createTestEnv({ RATE_LIMIT_SALT: '' });
  try {
    const res = await onRequest({
      request: postJson({ username: 'Nomad', rating: 5, body: 'Hello' }),
      env,
    });
    assert.equal(res.status, 500);
  } finally {
    db.close();
  }
});
