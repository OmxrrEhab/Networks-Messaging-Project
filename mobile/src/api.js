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
  if (s && !s.includes('://')) s = `http://${s}`;
  // React Native's built-in URL accepts malformed input. Validate this field as a LAN origin.
  const match = /^(https?):\/\/(\[[\da-f:.]+\]|[a-z0-9.-]+)(?::(\d+))?$/i.exec(s);
  if (!match || (match[3] && (+match[3] < 1 || +match[3] > 65535))) {
    throw new Error('Enter a server address such as 192.168.1.5:3000');
  }
  const [, protocol, host, port] = match;
  const scheme = protocol.toLowerCase();
  const defaultPort = scheme === 'https' ? 443 : 80;
  return `${scheme}://${host.toLowerCase()}${port && +port !== defaultPort ? `:${+port}` : ''}`;
}

async function http(method, path, body) {
  const origin = baseUrl;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(`${origin}/api${path}`, {
      method,
      headers: { ...(body && { 'Content-Type': 'application/json' }), ...(token && { Authorization: `Bearer ${token}` }) },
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
    if (err instanceof TypeError) throw new Error(`Cannot reach ${origin}. Same Wi-Fi? Check the server address.`);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export const api = {
  register: (username, password, displayName) => http('POST', '/register', { username, password, displayName, client: 'native' }),
  login: (username, password) => http('POST', '/login', { username, password, client: 'native' }),
  logout: () => http('POST', '/logout'),
  me: () => http('GET', '/me'),
  users: () => http('GET', '/users'),
  conversations: () => http('GET', '/conversations'),
  messages: (conversationId) => http('GET', `/conversations/${encodeURIComponent(conversationId)}/messages`),
  missed: (since) => http('GET', `/messages/missed?since=${since || 0}`),
  setPinned: (conversationId, pinned) => http('PUT', `/conversations/${encodeURIComponent(conversationId)}/pin`, { pinned }),
  createPrivate: (userId) => http('POST', '/conversations/private', { userId }),
  createGroup: (name, memberIds) => http('POST', '/groups', { name, memberIds }),
  stats: () => http('GET', '/stats'),
};
