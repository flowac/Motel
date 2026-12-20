import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_MESSAGE_LENGTH,
  normalizeMessage,
  validateMessage,
  normalizeUsername,
  validateUsername,
  validateRating,
} from '../public/js/moderation.js';

test('normalizeMessage collapses whitespace/control chars, strips non-ZWJ invisibles, preserves original text', () => {
  assert.equal(normalizeMessage('  Sunset   Motel\n\tBadlands !  '), 'Sunset Motel Badlands !');
  assert.equal(normalizeMessage('Café\r\nRed   Peaks'), 'Café Red Peaks');
  assert.equal(normalizeMessage('hello\u200Bworld'), 'helloworld');
  assert.equal(normalizeMessage('   \n\t  '), '');
});

test('140-char Unicode code-point parity', () => {
  const exactly140 = '⭐'.repeat(140);
  const resOk = validateMessage(exactly140);
  assert.equal(resOk.ok, true);
  assert.equal(Array.from(resOk.value).length, MAX_MESSAGE_LENGTH);

  const over140 = '⭐'.repeat(141);
  const resFail = validateMessage(over140);
  assert.equal(resFail.ok, false);
  assert.equal(resFail.code, 'TOO_LONG');

  const empty = validateMessage('   \u200B\u200C  ');
  assert.equal(empty.ok, false);
  assert.equal(empty.code, 'EMPTY');
});

test('validateRating strictly accepts integers 1..5 and rejects invalid values', () => {
  for (const valid of [1, 2, 3, 4, 5]) {
    const res = validateRating(valid);
    assert.equal(res.ok, true);
    assert.equal(res.value, valid);
  }

  for (const bad of [0, 6, -1, 4.5, '5', null, undefined, NaN, Infinity, true, {}]) {
    const res = validateRating(bad);
    assert.equal(res.ok, false, `Expected rating to fail: ${JSON.stringify(bad)}`);
    assert.equal(res.code, 'INVALID_RATING');
  }
});

test('Link blocking catches URLs, bare/spaced domains, workarounds, Unicode, IPs, ports, commas', () => {
  const blockedSamples = [
    'https://example.com',
    'http://example.com/path?x=1',
    'www.example.com',
    'example.com',
    'example . com',
    'e x a m p l e . c o m',
    'd-i-s-c-o-r-d . g-g',
    'example (dot) com',
    'example [dot] com',
    'example [ dot ] com',
    'example (d o t) com',
    'example d.o.t com',
    'example dawt com',
    'example(.)com',
    'example dot c o m',
    'example dot com',
    'hxxp://evil.org',
    'http[:]//evil.org',
    'ｅｘａｍｐｌｅ．ｃｏｍ',
    'ex\u200Bample.com',
    'еxample.com',
    'example。com',
    'xn--bcher-kva.example',
    'site:8080',
    'foo.bar/xyz',
    '192.168.1.1',
    '192 (dot) 168 (dot) 1 (dot) 1',
    '//2130706433',
    'example,com',
    'discord,gg',
    't,me/abc',
    'bit.ly/motel',
    'mailto:desk@sunsetmotel.net',
  ];

  for (const sample of blockedSamples) {
    const res = validateMessage(sample);
    assert.equal(res.ok, false, `Expected link to be blocked: ${JSON.stringify(sample)}`);
    assert.equal(res.code, 'LINK_BLOCKED', `Expected LINK_BLOCKED for: ${JSON.stringify(sample)}`);
    assert.equal(res.error, "Links aren't allowed");
  }
});

test('Link filter allows normal review prose and avoids false positives', () => {
  const allowedSamples = [
    'Sunset Motel has the best neon sign in the Badlands.',
    "I'm tired. Me too.",
    'Wait... is the vending machine working?',
    'AC tried. It hurt.',
    '3.5/5',
    'polka dot curtains',
    '@Nomad',
    'ok,so',
    'yes,no',
    'hi,me',
    'fine,it',
    'go,us',
    'me,too',
    '>be me, hiding from Militech in room 104',
  ];

  for (const sample of allowedSamples) {
    const res = validateMessage(sample);
    assert.equal(res.ok, true, `Expected message to pass: ${JSON.stringify(sample)} (got ${res.code}: ${res.error})`);
  }
});

test('Profanity filter blocks direct/leetspeak/repeated/spaced profanity and slurs while avoiding false positives', () => {
  for (const bad of ['what the fuck', 'f u c k this', 'fuuuuck', 'sh1t room', 'b!tch', 'a$$hole', 'f4ggot', 'n1gger']) {
    const res = validateMessage(bad);
    assert.equal(res.ok, false);
    assert.equal(res.code, 'PROFANITY_BLOCKED');
  }

  for (const good of ['i m so tired', 'u r a legend', 'plan b', 'classic', 'pass', 'assassin', 'scrap']) {
    const res = validateMessage(good);
    assert.equal(res.ok, true, `Expected to pass: ${JSON.stringify(good)}`);
  }
});

test('Username normalization and validation enforces charset, length, link, and profanity rules', () => {
  assert.equal(normalizeUsername('  Nomad_77 \u200B '), 'Nomad_77');
  assert.equal(validateUsername('V_77').ok, true);
  assert.equal(validateUsername('Badlands Guest').ok, true);

  assert.equal(validateUsername('a').ok, false);
  assert.equal(validateUsername('a'.repeat(25)).ok, false);
  assert.equal(validateUsername('bad@name!').ok, false);
  assert.equal(validateUsername('example.com').code, 'LINK_BLOCKED');
  assert.equal(validateUsername('fuck_you').code, 'PROFANITY_BLOCKED');
});
