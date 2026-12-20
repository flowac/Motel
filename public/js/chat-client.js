// Adaptive polling and API client for Sunset Motel /api/messages.

const POLL_BACKOFF_MS = [3000, 6000, 12000, 20000];

export async function fetchMessages(afterId = null) {
  const url =
    afterId === null
      ? '/api/messages'
      : `/api/messages?after=${encodeURIComponent(String(afterId))}`;

  const res = await fetch(url, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    cache: 'no-store',
  });

  if (res.status === 204) {
    return { status: 204, messages: [], stats: null };
  }

  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }

  const data = await res.json();
  return {
    status: res.status,
    messages: Array.isArray(data?.messages) ? data.messages : [],
    stats: data?.stats || null,
  };
}

export async function postMessage({ username, rating, body }) {
  const res = await fetch('/api/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    cache: 'no-store',
    body: JSON.stringify({ username, rating, body }),
  });

  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }

  const retryAfterHeader = res.headers.get('Retry-After');
  const retryAfter =
    data?.retryAfter ?? (retryAfterHeader ? Number(retryAfterHeader) : null);

  if (res.status === 201 && data?.message) {
    return {
      ok: true,
      status: 201,
      message: data.message,
      stats: data.stats || null,
    };
  }

  return {
    ok: false,
    status: res.status,
    error: data?.error || `Request failed (HTTP ${res.status})`,
    code: data?.code || 'REQUEST_FAILED',
    retryAfter: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null,
  };
}

export function createAdaptivePoller({ getLastId, onMessages, onStats, onStatusChange }) {
  let timerId = null;
  let backoffIndex = 0;
  let consecutiveFailures = 0;
  let stopped = false;
  let inFlight = false;

  function clearTimer() {
    if (timerId !== null) {
      window.clearTimeout(timerId);
      timerId = null;
    }
  }

  function nextDelayMs() {
    if (consecutiveFailures > 0) {
      const idx = Math.min(consecutiveFailures, POLL_BACKOFF_MS.length - 1);
      return POLL_BACKOFF_MS[idx];
    }
    return POLL_BACKOFF_MS[Math.min(backoffIndex, POLL_BACKOFF_MS.length - 1)];
  }

  function scheduleNext(delayMs = nextDelayMs()) {
    clearTimer();
    if (stopped || document.hidden) return;
    timerId = window.setTimeout(() => {
      void pollOnce();
    }, delayMs);
  }

  async function pollOnce() {
    if (stopped || document.hidden || inFlight) return;
    inFlight = true;
    try {
      const lastId = getLastId();
      const { messages, stats } = await fetchMessages(lastId);
      if (consecutiveFailures > 0) {
        consecutiveFailures = 0;
        onStatusChange('live');
      }

      if (stats && onStats) {
        onStats(stats);
      }

      if (messages.length > 0) {
        backoffIndex = 0;
        onMessages(messages, lastId === null);
      } else {
        if (lastId === null) {
          onMessages([], true);
        }
        backoffIndex = Math.min(backoffIndex + 1, POLL_BACKOFF_MS.length - 1);
      }
    } catch {
      consecutiveFailures += 1;
      if (consecutiveFailures >= 2) {
        onStatusChange('reconnecting');
      }
    } finally {
      inFlight = false;
      scheduleNext();
    }
  }

  function handleVisibilityChange() {
    if (document.hidden) {
      clearTimer();
      return;
    }
    backoffIndex = 0;
    void pollOnce();
  }

  function handleFocus() {
    if (document.hidden || stopped) return;
    backoffIndex = 0;
    scheduleNext(POLL_BACKOFF_MS[0]);
  }

  return {
    start() {
      stopped = false;
      document.addEventListener('visibilitychange', handleVisibilityChange);
      window.addEventListener('focus', handleFocus);
      void pollOnce();
    },
    notifyActivity() {
      backoffIndex = 0;
      if (!document.hidden && !stopped) {
        scheduleNext(POLL_BACKOFF_MS[0]);
      }
    },
    reload() {
      backoffIndex = 0;
      clearTimer();
      if (!stopped && !document.hidden) {
        if (inFlight) {
          scheduleNext(200);
        } else {
          void pollOnce();
        }
      }
    },
    stop() {
      stopped = true;
      clearTimer();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('focus', handleFocus);
    },
  };
}
