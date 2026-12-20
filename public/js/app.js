import {
  MAX_MESSAGE_LENGTH,
  normalizeMessage,
  validateMessage,
  validateUsername,
  validateRating,
} from './moderation.js';
import { postMessage, createAdaptivePoller } from './chat-client.js';
import {
  createBreachPuzzle,
  createBreachState,
  isCellSelectable,
  isCellVisited,
  selectCell,
  expireBreach,
  getMatchedPrefixLength,
  parseHiddenIds,
  serializeHiddenIds,
} from './breach.js';

const THEME_STORAGE_KEY = 'motel_theme_v1';
const HANDLE_STORAGE_KEY = 'motel_handle_v1';
// let them think they're netrunners.
const HIDDEN_STORAGE_KEY = 'local_placebo_deleted';
const TOKEN_STORAGE_KEY = 'motel_purge_token_v1';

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
const elevateBtn = document.getElementById('elevate-btn');
const breachModal = document.getElementById('breach-modal');
const breachClose = document.getElementById('breach-close');
const breachTimerEl = document.getElementById('breach-timer');
const breachBufferEl = document.getElementById('breach-buffer');
const breachMatrixEl = document.getElementById('breach-matrix');
const breachSequenceEl = document.getElementById('breach-sequence');
const breachResultEl = document.getElementById('breach-result');
const breachRetryBtn = document.getElementById('breach-retry');
const breachDeployBtn = document.getElementById('breach-deploy');

const seenIds = new Set();
let hiddenIds = parseHiddenIds(safeStorageGet(HIDDEN_STORAGE_KEY));
let purgeToken = safeStorageGet(TOKEN_STORAGE_KEY) === '1' ? 1 : 0;
let breachState = null;
let breachDeadlineMs = 0;
let breachTickId = null;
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
  if (e.key === 'Escape') {
    if (!breachModal.hidden) {
      closeBreachModal();
    } else if (!lightboxModal.hidden) {
      closeLightbox();
    }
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

function createDeletedRow(msg) {
  const row = document.createElement('div');
  row.className = 'msg-line msg-chat msg-deleted';
  row.dataset.msgId = String(msg.id);

  const timeEl = document.createElement('span');
  timeEl.className = 'msg-time';
  timeEl.textContent = formatTime(msg.created_at);

  const handleEl = document.createElement('span');
  handleEl.className = 'msg-handle';
  handleEl.textContent = '<SYSTEM>:';

  const bodyEl = document.createElement('span');
  bodyEl.className = 'msg-body';
  bodyEl.textContent = '[COMMENT DELETED BY ADMIN]';

  row.append(timeEl, handleEl, bodyEl);
  return row;
}

function createMessageRow(msg) {
  if (hiddenIds.has(msg.id)) {
    return createDeletedRow(msg);
  }
  const row = document.createElement('div');
  row.className = 'msg-line msg-chat';
  row.dataset.msgId = String(msg.id);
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

  const delBtn = document.createElement('button');
  delBtn.type = 'button';
  delBtn.className = 'btn msg-del-btn';
  delBtn.dataset.msgId = String(msg.id);
  delBtn.setAttribute('aria-label', `Hide review from ${msg.username} locally`);
  delBtn.textContent = '[ DEL ]';

  row.append(timeEl, handleEl, starsEl, bodyEl, delBtn);
  return row;
}

function showEmptyFeedMessage(text) {
  let emptyEl = document.getElementById('chat-empty');
  if (!emptyEl) {
    emptyEl = document.createElement('div');
    emptyEl.className = 'empty-state';
    emptyEl.id = 'chat-empty';
    chatFeed.appendChild(emptyEl);
  }
  emptyEl.textContent = text;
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
    if (isInitialLoad && !chatFeed.querySelector('.msg-line')) {
      showEmptyFeedMessage('No guest reviews yet. Be the first to rate Sunset Motel.');
    }
    return;
  }

  const currentEmpty = document.getElementById('chat-empty');
  if (currentEmpty) {
    currentEmpty.remove();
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

/* --- Breach Protocol & Client-Side Local Purge --- */
function syncPurgeUi() {
  const armed = purgeToken > 0;
  chatFeed.classList.toggle('is-purge-armed', armed);
  elevateBtn.textContent = armed ? '[ LOCAL PURGE: 1 ]' : '[ ELEVATE ACCESS ]';
  elevateBtn.classList.toggle('is-armed', armed);
}

function stopBreachTimer() {
  if (breachTickId !== null) {
    window.clearInterval(breachTickId);
    breachTickId = null;
  }
}

function updateBreachTimerDisplay(msRemaining) {
  const clamped = Math.max(0, msRemaining);
  breachTimerEl.textContent = `${(clamped / 1000).toFixed(1)}s`;
  breachTimerEl.classList.toggle('is-urgent', clamped < 10000);
}

function startBreachTimer() {
  if (breachTickId !== null || !breachState) return;
  breachDeadlineMs = Date.now() + breachState.durationMs;
  breachTickId = window.setInterval(() => {
    const remaining = breachDeadlineMs - Date.now();
    if (remaining <= 0) {
      stopBreachTimer();
      updateBreachTimerDisplay(0);
      breachState = expireBreach(breachState);
      renderBreachState();
      return;
    }
    updateBreachTimerDisplay(remaining);
  }, 100);
}

function renderBreachState() {
  if (!breachState) return;

  breachBufferEl.textContent = '';
  for (let i = 0; i < breachState.bufferSize; i += 1) {
    const slot = document.createElement('span');
    const val = breachState.buffer[i];
    slot.className = val ? 'breach-slot is-filled' : 'breach-slot';
    slot.textContent = val || '--';
    breachBufferEl.appendChild(slot);
  }

  const matchedLen = getMatchedPrefixLength(breachState.buffer, breachState.sequence);
  breachSequenceEl.textContent = '';
  for (let i = 0; i < breachState.sequence.length; i += 1) {
    const byteEl = document.createElement('span');
    byteEl.className = i < matchedLen ? 'breach-seq-byte is-matched' : 'breach-seq-byte';
    byteEl.textContent = breachState.sequence[i];
    breachSequenceEl.appendChild(byteEl);
  }

  breachMatrixEl.textContent = '';
  for (let r = 0; r < breachState.matrix.length; r += 1) {
    for (let c = 0; c < breachState.matrix[r].length; c += 1) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.row = String(r);
      btn.dataset.col = String(c);
      btn.textContent = breachState.matrix[r][c];

      const visited = isCellVisited(breachState, r, c);
      const selectable = isCellSelectable(breachState, r, c);
      if (visited) {
        btn.className = 'breach-cell is-spent';
        btn.disabled = true;
      } else if (selectable) {
        btn.className = 'breach-cell is-axis';
        btn.disabled = false;
      } else {
        btn.className = 'breach-cell';
        btn.disabled = true;
      }
      breachMatrixEl.appendChild(btn);
    }
  }

  breachResultEl.classList.remove('is-won', 'is-lost');
  breachRetryBtn.hidden = true;
  breachDeployBtn.hidden = true;

  if (breachState.status === 'won') {
    stopBreachTimer();
    breachResultEl.textContent = 'ACCESS GRANTED // +1 LOCAL PURGE TOKEN';
    breachResultEl.classList.add('is-won');
    breachDeployBtn.hidden = false;
    breachDeployBtn.focus();
  } else if (breachState.status === 'lost') {
    stopBreachTimer();
    breachResultEl.textContent =
      breachState.reason === 'TIMEOUT'
        ? 'BREACH FAILED // TIMEOUT'
        : 'BREACH FAILED // BUFFER EXHAUSTED';
    breachResultEl.classList.add('is-lost');
    breachRetryBtn.hidden = false;
    breachRetryBtn.focus();
  } else {
    breachResultEl.textContent =
      breachState.status === 'ready'
        ? 'SELECT ANY CELL ON ROW 1 TO START'
        : `ACTIVE ${breachState.axis === 'row' ? 'ROW' : 'COL'} ${breachState.activeIndex + 1}`;
  }
}

function initNewBreach() {
  stopBreachTimer();
  breachState = createBreachState(createBreachPuzzle());
  updateBreachTimerDisplay(breachState.durationMs);
  renderBreachState();
}

function openBreachModal() {
  initNewBreach();
  breachModal.hidden = false;
  const firstActive = breachMatrixEl.querySelector('.breach-cell.is-axis');
  if (firstActive) {
    firstActive.focus();
  } else {
    breachClose.focus();
  }
}

function closeBreachModal() {
  if (breachModal.hidden) return;
  stopBreachTimer();
  breachModal.hidden = true;
  elevateBtn.focus();
}

elevateBtn.addEventListener('click', () => {
  if (purgeToken > 0) {
    setComposerStatus('Local purge armed — click [ DEL ] on any review.', 'ok');
    return;
  }
  openBreachModal();
});

breachClose.addEventListener('click', closeBreachModal);
breachModal.addEventListener('click', (e) => {
  if (e.target === breachModal) closeBreachModal();
});

breachMatrixEl.addEventListener('click', (e) => {
  const btn = e.target.closest('.breach-cell');
  if (!btn || !breachState) return;
  const r = Number(btn.dataset.row);
  const c = Number(btn.dataset.col);
  const wasReady = breachState.status === 'ready';
  const res = selectCell(breachState, r, c);
  if (!res.ok) return;
  breachState = res.state;
  if (wasReady && breachState.status === 'active') {
    startBreachTimer();
  }
  renderBreachState();
});

breachRetryBtn.addEventListener('click', initNewBreach);
breachDeployBtn.addEventListener('click', () => {
  purgeToken = 1;
  safeStorageSet(TOKEN_STORAGE_KEY, '1');
  syncPurgeUi();
  closeBreachModal();
  setComposerStatus('Local purge armed — click [ DEL ] on any review.', 'ok');
});

chatFeed.addEventListener('click', (e) => {
  const delBtn = e.target.closest('.msg-del-btn');
  if (!delBtn || purgeToken <= 0) return;
  const msgId = Number(delBtn.dataset.msgId);
  if (!Number.isSafeInteger(msgId) || msgId <= 0) return;

  // let them think they're netrunners.
  hiddenIds.add(msgId);
  safeStorageSet(HIDDEN_STORAGE_KEY, serializeHiddenIds(hiddenIds));
  purgeToken = 0;
  safeStorageSet(TOKEN_STORAGE_KEY, '0');

  const row = delBtn.closest('.msg-line');
  if (row) {
    const timeText = row.querySelector('.msg-time')?.textContent || '[--:--]';
    const deletedRow = document.createElement('div');
    deletedRow.className = 'msg-line msg-chat msg-deleted';
    deletedRow.dataset.msgId = String(msgId);

    const timeEl = document.createElement('span');
    timeEl.className = 'msg-time';
    timeEl.textContent = timeText;

    const handleEl = document.createElement('span');
    handleEl.className = 'msg-handle';
    handleEl.textContent = '<SYSTEM>:';

    const bodyEl = document.createElement('span');
    bodyEl.className = 'msg-body';
    bodyEl.textContent = '[COMMENT DELETED BY ADMIN]';

    deletedRow.append(timeEl, handleEl, bodyEl);
    row.replaceWith(deletedRow);
  }

  syncPurgeUi();
  setComposerStatus('Comment deleted.', 'ok');
});

syncPurgeUi();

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
