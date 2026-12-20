// External theme initializer (no inline <script> for strict CSP compliance).
(() => {
  try {
    const saved = window.localStorage.getItem('motel_theme_v1');
    if (saved === 'light') {
      document.documentElement.dataset.theme = 'light';
    }
  } catch {
    // Ignore storage access errors in restricted environments.
  }
})();
