// Pure ESM isomorphic moderation module (browser + Cloudflare Workers + Node).
// Zero DOM/Node globals, zero top-level await.

export const MAX_MESSAGE_LENGTH = 140;
export const MIN_USERNAME_LENGTH = 2;
export const MAX_USERNAME_LENGTH = 24;
export const MIN_RATING = 1;
export const MAX_RATING = 5;

const INVISIBLE_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u00AD\u034F\u061C\u180E]/g;
// Same as INVISIBLE_RE minus U+200D (ZWJ) so multi-codepoint emoji remain intact in stored messages.
const MESSAGE_INVISIBLE_RE = /[\u200B\u200C\u200E\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u00AD\u034F\u061C\u180E]/g;
const CONTROL_AND_WS_RE = /[\u0000-\u001F\u007F\s]+/g;

const HOMOGLYPH_MAP = new Map([
  // Cyrillic -> Latin
  ['а', 'a'], ['е', 'e'], ['о', 'o'], ['р', 'p'], ['с', 'c'],
  ['у', 'y'], ['х', 'x'], ['і', 'i'], ['ј', 'j'], ['ѕ', 's'],
  ['к', 'k'], ['м', 'm'], ['т', 't'], ['н', 'h'], ['в', 'b'],
  ['ԁ', 'd'], ['ɡ', 'g'], ['п', 'n'], ['г', 'r'], ['ѵ', 'v'],
  ['ԝ', 'w'], ['ӏ', 'l'],
  // Greek -> Latin
  ['α', 'a'], ['β', 'b'], ['ε', 'e'], ['ι', 'i'], ['κ', 'k'],
  ['ν', 'v'], ['ο', 'o'], ['ρ', 'p'], ['τ', 't'], ['υ', 'u'],
  ['χ', 'x'], ['η', 'n'], ['μ', 'm'],
]);

const UNICODE_DOT_RE = /[\u3002\uFF0E\uFF61\u2024\u00B7\u2022\u2219\u22C5\u2043\u2027]/g;
const UNICODE_SLASH_RE = /[\uFF0F\u2044\u2215]/g;

const UNAMBIGUOUS_TLDS = new Set([
  'com', 'org', 'net', 'edu', 'gov', 'mil', 'int',
  'io', 'gg', 'xyz', 'app', 'dev', 'co', 'uk', 'de',
  'fr', 'jp', 'cn', 'ru', 'br', 'ca', 'au', 'nl',
  'se', 'ch', 'es', 'eu', 'info', 'biz', 'site', 'online',
  'store', 'shop', 'tech', 'cloud', 'club', 'live', 'link',
  'click', 'top', 'vip', 'pro', 'page', 'wiki', 'blog',
  'news', 'media', 'agency', 'digital', 'network', 'systems',
  'solutions', 'space', 'fun', 'wtf', 'lol', 'icu', 'cc',
  'tv', 'ly', 'gl', 'gd', 'gy', 'ee', 'sh', 'cx', 'su',
  'tk', 'ml', 'ga', 'cf', 'gq', 'onion', 'bit', 'eth',
  'crypto', 'nft', 'ws', 'pw', 'fm', 'im', 'vc', 'vu',
  'nu', 'ag', 'bz', 'cl', 'cz', 'dk', 'fi', 'gr', 'hk',
  'hu', 'ie', 'il', 'kr', 'kz', 'lt', 'lu', 'lv', 'mx',
  'nz', 'pe', 'ph', 'pk', 'pl', 'pt', 'ro', 'rs', 'sa',
  'sg', 'si', 'sk', 'th', 'tr', 'tw', 'ua', 'vn', 'za',
]);

// Valid ccTLDs that are also common English words; require tighter boundary checks.
const AMBIGUOUS_ENGLISH_TLDS = new Set([
  'me', 'is', 'it', 'us', 'in', 'to', 'be', 'so', 'no',
  'do', 'go', 'am', 'an', 'as', 'at', 'by', 'my', 'of',
  'on', 'or', 'up', 'we', 'he', 'hi', 'id', 'if', 'la',
  'ma', 'pa', 're', 'ad', 'ai',
]);

const ALL_TLDS = new Set([...UNAMBIGUOUS_TLDS, ...AMBIGUOUS_ENGLISH_TLDS]);

const SLURS = [
  'nigger', 'nigga', 'faggot', 'fagot', 'kike', 'chink',
  'spic', 'wetback', 'tranny', 'retard', 'retarded',
];

const PROFANITY = new Set([
  'fuck', 'fucker', 'fucking', 'fucked', 'fucks', 'motherfucker', 'motherfucking',
  'shit', 'shitty', 'shitting', 'bullshit', 'dipshit', 'shithead',
  'bitch', 'bitches', 'bitching', 'bitchy',
  'asshole', 'assholes', 'dumbass', 'jackass', 'badass',
  'bastard', 'bastards', 'cunt', 'cunts',
  'dick', 'dicks', 'dickhead', 'cock', 'cocks', 'cocksucker',
  'pussy', 'pussies', 'whore', 'whores', 'slut', 'sluts',
  'wanker', 'twat', 'bollocks', 'prick', 'pricks',
]);

function foldHomoglyphs(str) {
  let out = '';
  for (const ch of str) {
    out += HOMOGLYPH_MAP.get(ch) ?? ch;
  }
  return out;
}

function canonicalizeBase(raw) {
  let s = raw.normalize('NFKC');
  s = s.replace(INVISIBLE_RE, '');
  s = s.normalize('NFD').replace(/\p{Mn}+/gu, '').normalize('NFKC');
  s = s.toLowerCase();
  s = foldHomoglyphs(s);
  s = s.replace(UNICODE_DOT_RE, '.');
  s = s.replace(UNICODE_SLASH_RE, '/');
  return s;
}

function foldLeetspeak(str) {
  return str
    .replace(/0/g, 'o')
    .replace(/1/g, 'i')
    .replace(/3/g, 'e')
    .replace(/4/g, 'a')
    .replace(/5/g, 's')
    .replace(/7/g, 't')
    .replace(/8/g, 'b')
    .replace(/@/g, 'a')
    .replace(/\$/g, 's')
    .replace(/!/g, 'i')
    .replace(/\+/g, 't');
}

function collapseRepeats(str, maxRepeat = 1) {
  const re = maxRepeat === 1 ? /([a-z])\1+/g : /([a-z])\1{2,}/g;
  return str.replace(re, maxRepeat === 1 ? '$1' : '$1$1');
}

export function hasLink(raw) {
  const base = canonicalizeBase(raw);

  // 1. Direct & defanged schemes
  if (/\b(?:https?|hxxps?|h[x*]tps?|ftp|ftps|ws|wss)\s*(?:\[\s*:\s*\]|\(\s*:\s*\)|:)\s*(?:\/\/|\\\/\\\/)/i.test(base)) {
    return true;
  }
  if (/\b(?:mailto|javascript|data)\s*(?:\[\s*:\s*\]|\(\s*:\s*\)|:)/i.test(base)) {
    return true;
  }

  // Protocol-relative //domain or //decimal-ip or //hex-ip
  if (/(?:^|[\s(<\[])\/\/(?:\d{7,10}|0x[0-9a-f]{6,8}|[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9-]+)+|[a-z0-9-]+\/)/i.test(base)) {
    return true;
  }

  // Markdown / HTML links
  if (/\[[^\]]+\]\(\s*(?:https?:|\/\/|www\.|[^)\s]+\.[a-z]{2,}|[^)\s]+\/)/i.test(base)) {
    return true;
  }
  if (/<a\s+[^>]*href\s*=/i.test(base)) {
    return true;
  }

  // Punycode
  if (/\bxn--[a-z0-9-]{2,}\b/i.test(base)) {
    return true;
  }

  // 2. Link-canonical pass: normalize dot/slash workarounds & spaced letter runs
  let s = base;
  s = s.replace(/(?:\[\s*:\s*\]|\(\s*:\s*\))\s*\/\//g, '://');
  s = s.replace(/[\(\[\{\<]\s*(?:d\s*[o0]\s*t|period|point|fullstop|\.)\s*[\)\]\}\>]/g, '.');
  s = s.replace(/[\(\[\{\<]\s*(?:slash|\/)\s*[\)\]\}\>]/g, '/');
  s = s.replace(/\bd\s*[._]\s*o\s*[._]\s*t\b/g, '.');
  s = s.replace(/\bdawt\b/g, '.');

  // Collapse >= 3 single alphanumerics separated by space, hyphen, or underscore
  s = s.replace(
    /(?<![a-z0-9])[a-z0-9](?:[ _-][a-z0-9]){2,}(?![a-z0-9])/g,
    (match) => match.replace(/[ _-]+/g, ''),
  );

  // Handle 2-letter obfuscated TLDs after a dot: ". g-g", ". g_g", " . g g"
  s = s.replace(/\.\s*([a-z])\s*[-_]\s*([a-z])(?![a-z0-9])/g, '.$1$2');
  s = s.replace(/\s\.\s*([a-z])\s+([a-z])(?![a-z0-9])/g, ' .$1$2');

  // Convert bare word "dot" to "." when adjacent to a valid TLD or IPv4 octets
  s = s.replace(/([a-z0-9-])\s+dot\s+([a-z]{2,24})\b/g, (m, left, right) =>
    ALL_TLDS.has(right) ? `${left}.${right}` : m,
  );
  for (let i = 0; i < 3; i++) {
    s = s.replace(/\b(\d{1,3})\s+dot\s+(\d{1,3})\b/g, '$1.$2');
  }

  // 3. Re-check schemes, www., and punycode after collapsing
  if (/\b(?:https?|hxxps?|ftp|ftps|ws|wss):\/\//.test(s)) return true;
  if (/\bwww\s*\.\s*[a-z0-9-]{2,}/.test(s)) return true;
  if (/\bxn--[a-z0-9-]{2,}\b/.test(s)) return true;

  // 4. IPv4 addresses (dotted or spaced dots)
  if (/\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\s*\.\s*){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/.test(s)) {
    return true;
  }

  // 5. host:port
  const portRe = /\b[a-z][a-z0-9-]{1,62}:([1-9]\d{1,4})\b/g;
  for (const m of s.matchAll(portRe)) {
    const port = Number(m[1]);
    if (port === 80 || port === 443 || (port >= 1000 && port <= 65535)) {
      return true;
    }
  }

  // 6. Unknown-TLD paths like foo.bar/xyz (excludes decimals like 3.5/5)
  if (/\b[a-z0-9-]*[a-z][a-z0-9-]*\.[a-z]{2,24}\/[a-z0-9_~:/?#[\]@!$&'()*+,;=%-]+/.test(s)) {
    return true;
  }

  // 7. Comma bypasses: only unambiguous TLDs or followed by /
  const commaRe = /\b[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\s*,\s*([a-z]{2,24})(\/[a-z0-9])?/g;
  for (const m of s.matchAll(commaRe)) {
    const tld = m[1];
    const hasPath = Boolean(m[2]);
    if (UNAMBIGUOUS_TLDS.has(tld)) return true;
    if (hasPath && ALL_TLDS.has(tld)) return true;
  }

  // 8. Domain + TLD checks (strip ellipses first)
  const noEllipsis = s.replace(/\.{2,}/g, ' ');
  const domainRe = /\b([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(\s*)\.(\s*)([a-z]{2,24})\b/g;
  for (const m of noEllipsis.matchAll(domainRe)) {
    const spaceBefore = m[2];
    const spaceAfter = m[3];
    const tld = m[4];
    if (!ALL_TLDS.has(tld)) continue;

    if (spaceBefore.length === 0 && spaceAfter.length === 0) {
      return true;
    }
    if (spaceBefore.length > 0) {
      return true;
    }
    if (spaceAfter.length > 0 && UNAMBIGUOUS_TLDS.has(tld)) {
      return true;
    }
  }

  return false;
}

export function hasProfanity(raw) {
  const base = canonicalizeBase(raw);

  const tokens = base.split(/[^a-z0-9@$!+]+/).filter(Boolean);
  for (const tok of tokens) {
    const leet = foldLeetspeak(tok);
    const lettersOnly = leet.replace(/[^a-z]/g, '');
    if (!lettersOnly) continue;

    const c2 = collapseRepeats(lettersOnly, 2);
    const c1 = collapseRepeats(lettersOnly, 1);

    if (PROFANITY.has(lettersOnly) || PROFANITY.has(c2) || PROFANITY.has(c1)) {
      return true;
    }

    for (const slur of SLURS) {
      const slurC1 = collapseRepeats(slur, 1);
      if (lettersOnly.includes(slur) || c2.includes(slur) || c1.includes(slurC1)) {
        return true;
      }
    }
  }

  const spacedRe = /(?<![a-z0-9])[a-z0-9@$!+](?:[\s._-]+[a-z0-9@$!+]){2,}(?![a-z0-9])/g;
  for (const m of base.matchAll(spacedRe)) {
    const collapsed = foldLeetspeak(m[0].replace(/[\s._-]+/g, '')).replace(/[^a-z]/g, '');
    if (!collapsed) continue;
    const c2 = collapseRepeats(collapsed, 2);
    const c1 = collapseRepeats(collapsed, 1);
    if (PROFANITY.has(collapsed) || PROFANITY.has(c2) || PROFANITY.has(c1)) {
      return true;
    }
    for (const slur of SLURS) {
      if (collapsed === slur || c2 === slur || c1 === collapseRepeats(slur, 1)) {
        return true;
      }
    }
  }

  return false;
}

export function normalizeMessage(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(MESSAGE_INVISIBLE_RE, '')
    .replace(CONTROL_AND_WS_RE, ' ')
    .trim();
}

export function validateMessage(raw) {
  const normalized = normalizeMessage(raw);
  const visible = normalized.replace(INVISIBLE_RE, '').trim();
  if (visible.length === 0) {
    return { ok: false, code: 'EMPTY', error: 'Review cannot be empty' };
  }

  const length = Array.from(normalized).length;
  if (length > MAX_MESSAGE_LENGTH) {
    return {
      ok: false,
      code: 'TOO_LONG',
      error: `Review must be ${MAX_MESSAGE_LENGTH} characters or fewer`,
    };
  }

  if (hasLink(normalized)) {
    return { ok: false, code: 'LINK_BLOCKED', error: "Links aren't allowed" };
  }

  if (hasProfanity(normalized)) {
    return { ok: false, code: 'PROFANITY_BLOCKED', error: 'Keep the channel clean' };
  }

  return { ok: true, value: normalized };
}

export function normalizeUsername(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(INVISIBLE_RE, '')
    .replace(CONTROL_AND_WS_RE, ' ')
    .trim();
}

export function validateUsername(raw) {
  const normalized = normalizeUsername(raw);
  const length = Array.from(normalized).length;

  if (length < MIN_USERNAME_LENGTH) {
    return {
      ok: false,
      code: 'USERNAME_TOO_SHORT',
      error: `Handle must be at least ${MIN_USERNAME_LENGTH} characters`,
    };
  }

  if (length > MAX_USERNAME_LENGTH) {
    return {
      ok: false,
      code: 'USERNAME_TOO_LONG',
      error: `Handle must be ${MAX_USERNAME_LENGTH} characters or fewer`,
    };
  }

  if (hasLink(normalized)) {
    return { ok: false, code: 'LINK_BLOCKED', error: "Links aren't allowed" };
  }

  if (hasProfanity(normalized)) {
    return { ok: false, code: 'PROFANITY_BLOCKED', error: 'Choose a clean handle' };
  }

  if (!/^[A-Za-z0-9 _-]+$/.test(normalized)) {
    return {
      ok: false,
      code: 'INVALID_USERNAME',
      error: 'Handle may only use letters, numbers, spaces, _ and -',
    };
  }

  return { ok: true, value: normalized };
}

export function validateRating(raw) {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < MIN_RATING || raw > MAX_RATING) {
    return {
      ok: false,
      code: 'INVALID_RATING',
      error: `Rating must be a whole number from ${MIN_RATING} to ${MAX_RATING}`,
    };
  }
  return { ok: true, value: raw };
}
