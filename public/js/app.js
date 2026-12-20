import {
  MAX_MESSAGE_LENGTH,
  normalizeMessage,
  validateMessage,
  validateUsername,
  validateRating,
} from './moderation.js';
import { postMessage, createAdaptivePoller } from './chat-client.js';

const THEME_STORAGE_KEY = 'motel_theme_v1';
const HANDLE_STORAGE_KEY = 'motel_handle_v1';

const portraitBtn = document.getElementById('portrait-btn');
const lightboxModal = document.getElementById('lightbox-modal');
const lightboxClose = document.getElementById('lightbox-close');
const themeToggle = document.getElementById('theme-toggle');
const ratingSummary = document.getElementById('rating-summary');
const statusChip = document.getElementById('status-chip');
const chatFeed = document.getElementById('chat-feed');
const chatEmpty = document.getElementById('chat-empty');
const newMessagesBtn = document.getElementById('new-messages-btn');
const chatAnnouncer = document.getElementById('chat-announcer');
const chatForm = document.getElementById('chat-form');
const handleInput = document.getElementById('handle-input');
const rerollHandleBtn = document.getElementById('reroll-handle-btn');
const ratingPicker = document.getElementById('rating-picker');
const starButtons = Array.from(ratingPicker.querySelectorAll('.star-btn'));
const ratingReadout = document.getElementById('rating-readout');
const messageInput = document.getElementById('message-input');
const charCounter = document.getElementById('char-counter');
const sendBtn = document.getElementById('send-btn');
const composerStatus = document.getElementById('composer-status');

const seenIds = new Set();
let lastMessageId = null;
let selectedRating = 5;
let isSending = false;
let cooldownRemaining = 0;
let cooldownTimer = null;

function safeStorageGet(key) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeStorageSet(key, val) {
  try {
    window.localStorage.setItem(key, val);
  } catch {
    // Ignore storage failures
  }
}

/* --- Theme Toggle --- */
function applyTheme(theme) {
  const isLight = theme === 'light';
  if (isLight) {
    document.documentElement.dataset.theme = 'light';
    document.body.dataset.theme = 'light';
  } else {
    delete document.documentElement.dataset.theme;
    delete document.body.dataset.theme;
  }
  themeToggle.textContent = isLight ? 'DARK' : 'LIGHT';
  themeToggle.setAttribute('aria-pressed', String(isLight));
  safeStorageSet(THEME_STORAGE_KEY, isLight ? 'light' : 'dark');
}

applyTheme(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
themeToggle.addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  applyTheme(next);
});

/* --- Media Inspector Lightbox --- */
function openLightbox() {
  lightboxModal.hidden = false;
  lightboxClose.focus();
}

function closeLightbox() {
  if (lightboxModal.hidden) return;
  lightboxModal.hidden = true;
  portraitBtn.focus();
}

portraitBtn.addEventListener('click', openLightbox);
lightboxClose.addEventListener('click', closeLightbox);
lightboxModal.addEventListener('click', (e) => {
  if (e.target === lightboxModal) closeLightbox();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !lightboxModal.hidden) {
    closeLightbox();
  }
});

/* --- Handle Persistence (NO reroll on reload) --- */
const NETRUNNER_HANDLES = [
  'zero_kelvin',
  'proxyghost',
  'nulltrace',
  'chrome_moth',
  'rainwire',
  'deadsector',
  'solderburn',
  'glass_daemon',
  'packetrat',
  'static_echo',
  'hex_drift',
  'coldboot',
  'arc_fault',
  'copperhead',
  'bitrot',
  'signal_loss',
  'neon_rust',
  'burnt_ram',
  'blackout_v',
  'grid_wraith',
  'data_leach',
  'night_relay',
  'cinder_line',
  'echo_shard',
  'wiretap',
  'kestrel_x',
  'ice_shard',
  'sub_level',
  'glitch_fox',
  'rust_jack',
  'b1ackra1n',
  'zearle',
  'netscape',
  'limewire',
  'soulseeker',
  'redsn0w',
  'cydia',
  'winamp',
  'napster',
  'kazaa',
  'emule',
  'winmx',
  'bearshare',
  'mirc',
  'icq',
  'trillian',
  'aim_buddy',
  'geocities',
  'angelfire',
  'altavista',
  'newgrounds',
  'winrar',
  'phrack',
  'slashdot',
  'flash_mx',
  'xanga',
];

const PLAIN_PREFIXES = [
  'anonymous',
  'anon',
  'runner',
  'guest',
  'user',
  'lurker',
  'visitor',
  'citizen',
  'choom',
  'stranger',
  'nobody',
  'nc_local',
];

function generateDefaultHandle() {
  if (Math.random() < 0.5) {
    const prefix = PLAIN_PREFIXES[Math.floor(Math.random() * PLAIN_PREFIXES.length)];
    if (prefix === 'anonymous' || prefix === 'nobody') {
      return Math.random() < 0.5 ? prefix : `${prefix}_${Math.floor(10 + Math.random() * 90)}`;
    }
    return `${prefix}_${Math.floor(10 + Math.random() * 90)}`;
  }

  const base = NETRUNNER_HANDLES[Math.floor(Math.random() * NETRUNNER_HANDLES.length)];
  if (Math.random() < 0.45) {
    const num = Math.floor(2 + Math.random() * 98);
    return `${base}_${num}`;
  }
  return base;
}

function initHandle() {
  const saved = safeStorageGet(HANDLE_STORAGE_KEY);
  if (saved && saved.trim()) {
    handleInput.value = saved;
    return;
  }
  const generated = generateDefaultHandle();
  handleInput.value = generated;
  safeStorageSet(HANDLE_STORAGE_KEY, generated);
}

initHandle();
handleInput.addEventListener('change', () => {
  safeStorageSet(HANDLE_STORAGE_KEY, handleInput.value.trim());
});
rerollHandleBtn.addEventListener('click', () => {
  const prev = handleInput.value.trim();
  let next = generateDefaultHandle();
  for (let i = 0; i < 5 && next === prev; i += 1) {
    next = generateDefaultHandle();
  }
  handleInput.value = next;
  safeStorageSet(HANDLE_STORAGE_KEY, next);
});

/* --- 1-5 Star Rating Picker --- */
function setSelectedRating(val) {
  const clamped = Math.max(1, Math.min(5, Math.round(Number(val) || 5)));
  selectedRating = clamped;
  for (const btn of starButtons) {
    const starVal = Number(btn.dataset.rating);
    const filled = starVal <= clamped;
    btn.classList.toggle('is-filled', filled);
    btn.textContent = filled ? '★' : '☆';
    btn.setAttribute('aria-checked', String(starVal === clamped));
    btn.tabIndex = starVal === clamped ? 0 : -1;
  }
  ratingReadout.textContent = `${clamped}/5`;
}

for (const btn of starButtons) {
  btn.addEventListener('click', () => {
    setSelectedRating(Number(btn.dataset.rating));
  });
  btn.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = Math.min(5, selectedRating + 1);
      setSelectedRating(next);
      starButtons[next - 1].focus();
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      e.preventDefault();
      const prev = Math.max(1, selectedRating - 1);
      setSelectedRating(prev);
      starButtons[prev - 1].focus();
    }
  });
}

setSelectedRating(5);

function updateRatingSummary(stats) {
  if (!stats || typeof stats.count !== 'number' || stats.count <= 0 || stats.average === null) {
    ratingSummary.textContent = '★ -- (0)';
    ratingSummary.setAttribute('aria-label', 'Average rating: no reviews yet');
    return;
  }
  const avgStr = Number(stats.average).toFixed(1);
  ratingSummary.textContent = `★ ${avgStr} (${stats.count})`;
  ratingSummary.setAttribute(
    'aria-label',
    `Average rating ${avgStr} out of 5 from ${stats.count} ${stats.count === 1 ? 'review' : 'reviews'}`,
  );
}

/* --- Composer Status & Counter --- */
function setComposerStatus(text, tone = '') {
  composerStatus.textContent = text;
  composerStatus.classList.remove('is-error', 'is-ok');
  if (tone === 'error') composerStatus.classList.add('is-error');
  if (tone === 'ok') composerStatus.classList.add('is-ok');
}

function updateSendButtonState() {
  if (isSending) {
    sendBtn.disabled = true;
    sendBtn.textContent = '[ SENDING ]';
    return;
  }
  if (cooldownRemaining > 0) {
    sendBtn.disabled = true;
    sendBtn.textContent = `[ WAIT ${cooldownRemaining}s ]`;
    return;
  }
  sendBtn.disabled = false;
  sendBtn.textContent = '[ SEND ]';
}

function startCooldown(seconds) {
  if (cooldownTimer !== null) {
    window.clearInterval(cooldownTimer);
    cooldownTimer = null;
  }
  cooldownRemaining = Math.max(1, Math.ceil(seconds));
  updateSendButtonState();

  cooldownTimer = window.setInterval(() => {
    cooldownRemaining -= 1;
    if (cooldownRemaining <= 0) {
      cooldownRemaining = 0;
      window.clearInterval(cooldownTimer);
      cooldownTimer = null;
    }
    updateSendButtonState();
  }, 1000);
}

function updateCharCounter() {
  const normalized = normalizeMessage(messageInput.value);
  const len = Array.from(normalized).length;
  charCounter.textContent = `${len}/${MAX_MESSAGE_LENGTH}`;
  charCounter.classList.toggle('is-over', len > MAX_MESSAGE_LENGTH);
}

messageInput.addEventListener('input', updateCharCounter);
updateCharCounter();

/* --- Review Rendering --- */
function formatTime(epochMs) {
  const d = new Date(epochMs);
  if (Number.isNaN(d.getTime())) return '[--:--]';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `[${hh}:${mm}]`;
}

function formatStars(rating) {
  const n = Math.max(1, Math.min(5, Math.round(Number(rating) || 5)));
  return '★'.repeat(n) + '☆'.repeat(5 - n);
}

function isNearBottom() {
  const distance = chatFeed.scrollHeight - chatFeed.scrollTop - chatFeed.clientHeight;
  return distance <= 48;
}

function scrollToBottom() {
  chatFeed.scrollTop = chatFeed.scrollHeight;
  newMessagesBtn.hidden = true;
}

function createMessageRow(msg) {
  const row = document.createElement('div');
  row.className = 'msg-line msg-chat';
  if (typeof msg.body === 'string' && msg.body.startsWith('>')) {
    row.classList.add('msg-greentext');
  }

  const timeEl = document.createElement('span');
  timeEl.className = 'msg-time';
  timeEl.textContent = formatTime(msg.created_at);

  const handleEl = document.createElement('span');
  handleEl.className = 'msg-handle';
  handleEl.textContent = `<${msg.username}>:`;

  const ratingNum = Math.max(1, Math.min(5, Math.round(Number(msg.rating) || 5)));
  const starsEl = document.createElement('span');
  starsEl.className = 'msg-stars';
  starsEl.setAttribute('aria-label', `${ratingNum} out of 5 stars`);
  starsEl.textContent = formatStars(ratingNum);

  const bodyEl = document.createElement('span');
  bodyEl.className = 'msg-body';
  bodyEl.textContent = msg.body;

  row.append(timeEl, handleEl, starsEl, bodyEl);
  return row;
}

function appendMessages(messages, isInitialLoad) {
  const wasAtBottom = isInitialLoad || isNearBottom();
  const frag = document.createDocumentFragment();
  const newlyAdded = [];

  for (const msg of messages) {
    if (!msg || typeof msg.id !== 'number') continue;
    if (seenIds.has(msg.id)) continue;
    seenIds.add(msg.id);
    if (lastMessageId === null || msg.id > lastMessageId) {
      lastMessageId = msg.id;
    }
    frag.appendChild(createMessageRow(msg));
    newlyAdded.push(msg);
  }

  if (newlyAdded.length === 0) {
    if (isInitialLoad && seenIds.size === 0 && chatEmpty) {
      chatEmpty.textContent = 'No guest reviews yet. Be the first to rate Sunset Motel.';
    }
    return;
  }

  if (chatEmpty && chatEmpty.parentNode) {
    chatEmpty.remove();
  }

  chatFeed.appendChild(frag);

  if (wasAtBottom) {
    scrollToBottom();
  } else {
    newMessagesBtn.hidden = false;
  }

  if (!isInitialLoad) {
    const latest = newlyAdded[newlyAdded.length - 1];
    chatAnnouncer.textContent = `${latest.username} (${latest.rating} stars): ${latest.body}`;
  }
}

chatFeed.addEventListener('scroll', () => {
  if (isNearBottom()) {
    newMessagesBtn.hidden = true;
  }
});

newMessagesBtn.addEventListener('click', scrollToBottom);

/* --- Connection Status & Adaptive Polling --- */
function updateConnectionStatus(state) {
  if (state === 'reconnecting') {
    statusChip.textContent = 'RECONNECTING';
    statusChip.classList.remove('is-live');
    statusChip.classList.add('is-reconnecting');
  } else {
    statusChip.textContent = 'LIVE';
    statusChip.classList.remove('is-reconnecting');
    statusChip.classList.add('is-live');
  }
}

const poller = createAdaptivePoller({
  getLastId: () => lastMessageId,
  onMessages: (messages, isInitialLoad) => {
    appendMessages(messages, isInitialLoad);
  },
  onStats: updateRatingSummary,
  onStatusChange: updateConnectionStatus,
});

poller.start();

/* --- Form Submit --- */
chatForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (isSending || cooldownRemaining > 0) return;

  const userCheck = validateUsername(handleInput.value);
  if (!userCheck.ok) {
    setComposerStatus(userCheck.error, 'error');
    handleInput.focus();
    return;
  }

  const ratingCheck = validateRating(selectedRating);
  if (!ratingCheck.ok) {
    setComposerStatus(ratingCheck.error, 'error');
    return;
  }

  const msgCheck = validateMessage(messageInput.value);
  if (!msgCheck.ok) {
    setComposerStatus(msgCheck.error, 'error');
    messageInput.focus();
    return;
  }

  safeStorageSet(HANDLE_STORAGE_KEY, userCheck.value);
  handleInput.value = userCheck.value;

  isSending = true;
  updateSendButtonState();
  setComposerStatus('');

  try {
    const res = await postMessage({
      username: userCheck.value,
      rating: ratingCheck.value,
      body: messageInput.value,
    });

    if (res.ok && res.status === 201) {
      messageInput.value = '';
      updateCharCounter();
      if (res.stats) updateRatingSummary(res.stats);
      appendMessages([res.message], false);
      scrollToBottom();
      poller.notifyActivity();
      setComposerStatus('Review posted.', 'ok');
    } else {
      setComposerStatus(res.error || 'Could not post review.', 'error');
      if (res.status === 429 && res.retryAfter) {
        startCooldown(res.retryAfter);
      }
    }
  } catch {
    setComposerStatus('Network error — draft preserved. Try again.', 'error');
  } finally {
    isSending = false;
    updateSendButtonState();
  }
});
