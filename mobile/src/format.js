/** Small text helpers shared by the screens. */

const pad = (n) => String(n).padStart(2, '0');

export function clockTime(ms) {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Chat list time: "14:32" today, "Mon" this week, else "12/03". */
export function shortTime(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return clockTime(ms);
  if (now - d < 6 * 86400000) return DAYS[d.getDay()].slice(0, 3);
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}`;
}

/** "online" · "last seen today at 14:32" · "last seen yesterday at …" · "last seen Monday at …" · "last seen 12 Mar 2026" */
export function lastSeenText(user) {
  if (!user) return '';
  if (user.online) return 'online';
  if (!user.lastSeen) return '';
  const d = new Date(user.lastSeen);
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const at = `at ${clockTime(user.lastSeen)}`;
  if (d.toDateString() === today.toDateString()) return `last seen today ${at}`;
  if (d.toDateString() === yesterday.toDateString()) return `last seen yesterday ${at}`;
  if (today - d < 6 * 86400000) return `last seen ${DAYS[d.getDay()]} ${at}`;
  return `last seen ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

export function initials(name = '?') {
  return name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
}

export function avatarColor(seed = '') {
  let hash = 0;
  for (const ch of seed) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return `hsl(${hash % 360}, 55%, 45%)`;
}
