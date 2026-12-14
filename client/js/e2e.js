/**
 * e2e.js — Feature 3: Symmetric end-to-end encryption.
 *
 * The idea in one sentence:
 *   Everyone in a chat knows the same secret word. The phone locks the
 *   message with it BEFORE sending, and only phones that know the word
 *   can unlock it. The server only ever sees scrambled text.
 *
 * "Symmetric" = the SAME key locks and unlocks (unlike public/private keys).
 * "End-to-end" = locked on the sender's phone, unlocked on the receiver's
 *                phone; the server in the middle cannot read it.
 *
 * How:
 *   1. key   = first 32 bytes of SHA-512("e2e|" + conversationId + "|" + secret)
 *              → every member who types the same secret gets the same key,
 *                and the same secret gives a different key in each chat.
 *   2. nonce = 24 random bytes, new for EVERY message (never reuse a nonce).
 *   3. box   = nacl.secretbox(text, nonce, key)
 *              (XSalsa20 stream cipher + Poly1305 tag → it also detects
 *               if anyone changed the message on the way)
 *   4. send  { text: base64(box), nonce: base64(nonce), encrypted: true }
 *
 * Why the TweetNaCl library and not the browser's crypto.subtle (AES)?
 *   crypto.subtle only works on https:// or localhost. Our phones open
 *   http://192.168.x.x:3000, so crypto.subtle would not exist there.
 *   TweetNaCl is plain JavaScript, so it works on any page.
 *
 * Secrets are kept only on this phone (localStorage), never sent anywhere.
 */

import { metrics } from './metrics.js';
import { state } from './store.js';

const nacl = window.nacl; // loaded by <script src="vendor/nacl-fast.min.js">
// Secrets are saved per user AND per chat, so two accounts on one device don't share them.
const secretKey = (conversationId) => `e2e_secret_${state.me?.id}_${conversationId}`;
const keyCache = new Map(); // "userId|conversationId" → Uint8Array(32)
const openedCache = new Map();
const MAX_OPENED_MESSAGES = 500;

/* ----- text ↔ bytes ↔ base64 helpers ----- */
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64(bytes) {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

function fromBase64(text) {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/* ----- key management ----- */

function deriveKey(conversationId, secret) {
  const hash = nacl.hash(encoder.encode(`e2e|${conversationId}|${secret}`)); // 64 bytes
  return hash.slice(0, nacl.secretbox.keyLength); // 32 bytes
}

function getKey(conversationId) {
  const cacheId = `${state.me?.id}|${conversationId}`;
  if (keyCache.has(cacheId)) return keyCache.get(cacheId);
  const secret = localStorage.getItem(secretKey(conversationId));
  if (!secret) return null;
  const key = deriveKey(conversationId, secret);
  keyCache.set(cacheId, key);
  return key;
}

export const e2e = {
  generateSecret() {
    return toBase64(nacl.randomBytes(24));
  },

  clearCache() {
    for (const key of keyCache.values()) key.fill(0);
    keyCache.clear();
    openedCache.clear();
  },

  /** Is encryption turned on for this chat on this phone? */
  isEnabled(conversationId) {
    return Boolean(localStorage.getItem(secretKey(conversationId)));
  },

  setSecret(conversationId, secret) {
    localStorage.setItem(secretKey(conversationId), secret);
    this.clearCache();
  },

  removeSecret(conversationId) {
    localStorage.removeItem(secretKey(conversationId));
    this.clearCache();
  },

  /**
   * Lock a text. Returns the fields to put in the message.
   * If this chat has no secret, the text is sent as it is.
   */
  encrypt(conversationId, text) {
    const key = getKey(conversationId);
    if (!key) return { text, encrypted: false, nonce: null };

    const started = performance.now();
    const nonce = nacl.randomBytes(nacl.secretbox.nonceLength);
    const box = nacl.secretbox(encoder.encode(text), nonce, key);
    const result = { text: toBase64(box), encrypted: true, nonce: toBase64(nonce) };
    metrics.recordCrypto('encrypt', performance.now() - started);
    return result;
  },

  /**
   * Unlock a message for display.
   * Returns { ok: true, text } or { ok: false, reason }.
   */
  decrypt(message) {
    if (!message.encrypted) return { ok: true, text: message.text };
    const key = getKey(message.conversationId);
    if (!key) return { ok: false, reason: 'no-key' };
    const id = `${message.conversationId}|${message.senderId}|${message.messageId}`;
    const cached = openedCache.get(id);
    if (cached?.key === key && cached.text === message.text && cached.nonce === message.nonce) return cached.result;
    const result = this.open(message, key);
    openedCache.set(id, { key, text: message.text, nonce: message.nonce, result });
    if (openedCache.size > MAX_OPENED_MESSAGES) openedCache.delete(openedCache.keys().next().value);
    return result;
  },

  open(message, key) {
    try {
      const started = performance.now();
      const opened = nacl.secretbox.open(fromBase64(message.text), fromBase64(message.nonce), key);
      metrics.recordCrypto('decrypt', performance.now() - started);
      // open() returns null if the key is wrong OR the message was changed on the way
      if (!opened) return { ok: false, reason: 'wrong-key' };
      return { ok: true, text: decoder.decode(opened) };
    } catch {
      return { ok: false, reason: 'broken' };
    }
  },
};
