/**
 * api.js — REST calls to the SAME server the web app uses (server/, see client/API-CONTRACT.md).
 * React Native has fetch() built in, exactly like the browser.
 */

let baseUrl = '';
let token = null;

export function configure({ server, authToken }) {
  if (server !== undefined) baseUrl = normalizeServer(server);
  if (authToken !== undefined) token = authToken;
}

export const getBaseUrl = () => baseUrl;
export const getToken = () => token;

/** "192.168.1.5:3000" → "http://192.168.1.5:3000" */
export function normalizeServer(input) {
  let s = String(input || '').trim().replace(/\/+$/, '');
  if (s && !/^https?:\/\//.test(s)) s = `http://${s}`;
  return s;
}

async function http(method, path, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(`${baseUrl}/api${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const err = new Error(data?.error || `Server error ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return data;
  } catch (err) {
    if (err.name === 'AbortError') throw new Error('Server did not answer. Same Wi-Fi? Right address?');
    if (err instanceof TypeError) throw new Error(`Cannot reach ${baseUrl}. Same Wi-Fi? Right address?`);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export const api = {
  register: (username, password, displayName) => http('POST', '/register', { username, password, displayName }),
  login: (username, password) => http('POST', '/login', { username, password }),
  logout: () => http('POST', '/logout').catch(() => {}),
  me: () => http('GET', '/me'),
  users: () => http('GET', '/users'),
  conversations: () => http('GET', '/conversations'),
  messages: (conversationId) => http('GET', `/conversations/${encodeURIComponent(conversationId)}/messages`),
  missed: (since) => http('GET', `/messages/missed?since=${since || 0}`),
  setPinned: (conversationId, pinned) => http('PUT', `/conversations/${encodeURIComponent(conversationId)}/pin`, { pinned }),
  createPrivate: (userId) => http('POST', '/conversations/private', { userId }),
};
