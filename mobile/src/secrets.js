import { CryptoDigestAlgorithm, digestStringAsync, getRandomValues } from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { conversationKey, seal } from './crypto.js';
import { getBaseUrl } from './api.js';
import { state } from './store.js';

function context(conversationId) {
  if (!state.me) throw new Error('Log in to access this chat.');
  return JSON.stringify([getBaseUrl(), state.me.id, conversationId]);
}

async function storageKey(scope) {
  return `chat_secret_${await digestStringAsync(CryptoDigestAlgorithm.SHA256, scope)}`;
}

export async function loadSecret(conversationId) {
  return SecureStore.getItemAsync(await storageKey(context(conversationId)));
}

export async function saveSecret(conversationId, secret) {
  const key = await storageKey(context(conversationId));
  if (secret) await SecureStore.setItemAsync(key, secret);
  else await SecureStore.deleteItemAsync(key);
}

export async function encryptContent(conversationId, text) {
  const secret = await loadSecret(conversationId);
  if (!secret) return { text, nonce: null, encrypted: false };
  return seal(text, conversationKey(conversationId, secret), getRandomValues(new Uint8Array(24)));
}
