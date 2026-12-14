import nacl from 'tweetnacl';
import encoding from 'tweetnacl-util';

const { decodeUTF8, encodeUTF8, decodeBase64, encodeBase64 } = encoding;

// Keep the derivation and byte encoding compatible with client/js/e2e.js.
export function conversationKey(conversationId, secret) {
  return nacl.hash(decodeUTF8(`e2e|${conversationId}|${secret}`)).slice(0, nacl.secretbox.keyLength);
}

export function seal(text, key, nonce) {
  const box = nacl.secretbox(decodeUTF8(text), nonce, key);
  return { text: encodeBase64(box), nonce: encodeBase64(nonce), encrypted: true };
}

export function open(message, key) {
  if (!message.encrypted) return { ok: true, text: message.text };
  if (!key) return { ok: false, error: 'Enter the shared secret to unlock this message.' };
  try {
    const text = nacl.secretbox.open(decodeBase64(message.text), decodeBase64(message.nonce), key);
    if (text) return { ok: true, text: encodeUTF8(text) };
  } catch {
    return { ok: false, error: 'Invalid encrypted message.' };
  }
  return { ok: false, error: 'Could not unlock this message with the current secret.' };
}
