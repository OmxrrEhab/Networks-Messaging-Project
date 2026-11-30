/**
 * theme.js — light ("Ocean calm") / dark ("Midnight") mode.
 *
 * The colours live in css/styles.css; we only set <html data-theme="light|dark">.
 * The choice is saved on this phone. Until the user picks one, we follow
 * the phone's own setting. (A tiny script in index.html applies the saved
 * theme before the page draws, so it never flashes the wrong colours.)
 */

const KEY = 'chat_theme';
const THEME_COLOR = { light: '#2563eb', dark: '#16191f' }; // phone's top bar colour

export function getTheme() {
  const saved = localStorage.getItem(KEY);
  if (saved === 'light' || saved === 'dark') return saved;
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function setTheme(theme) {
  localStorage.setItem(KEY, theme);
  applyTheme(theme);
}

export function applyTheme(theme = getTheme()) {
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLOR[theme]);
}
