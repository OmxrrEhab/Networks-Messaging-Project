'use strict';

const MAX_REQUEST_BYTES = 64 * 1024;
const PAGE_SIZE = 100;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const BASE64 = /^[A-Za-z0-9+/_-]+={0,2}$/;

class ProtocolError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function invalid(message) {
  return new ProtocolError(400, 'invalid_request', message);
}

function validateId(value, label) {
  if (typeof value !== 'string' || !ID.test(value)) {
    throw invalid(`${label} must be a valid identifier`);
  }
  return value;
}

function objectWithKeys(value, required, optional = []) {
  if (value === null || typeof value !== 'object' || Array.isArray(value) ||
      required.some((key) => !Object.hasOwn(value, key)) ||
      Object.keys(value).some((key) => !required.includes(key) && !optional.includes(key))) {
    throw invalid(`Expected fields: ${required.concat(optional).join(', ') || 'none'}`);
  }
  return value;
}

function validatePayload(payload) {
  if (payload?.kind === 'text') {
    const { text } = objectWithKeys(payload, ['kind', 'text']);
    if (typeof text !== 'string' || !text.trim() || Buffer.byteLength(text) > 8192) {
      throw invalid('text must contain between 1 and 8192 UTF-8 bytes');
    }
    return { kind: 'text', text };
  }

  if (payload?.kind === 'encrypted') {
    const { algorithm, keyId, nonce, ciphertext } = objectWithKeys(
      payload, ['kind', 'algorithm', 'keyId', 'nonce', 'ciphertext'],
    );
    validateId(algorithm, 'algorithm');
    validateId(keyId, 'keyId');
    if (typeof nonce !== 'string' || nonce.length > 256 || !BASE64.test(nonce) ||
        typeof ciphertext !== 'string' || ciphertext.length > 48_000 || !BASE64.test(ciphertext)) {
      throw invalid('nonce and ciphertext must be bounded base64 or base64url strings');
    }
    return { kind: 'encrypted', algorithm, keyId, nonce, ciphertext };
  }

  throw invalid('payload.kind must be text or encrypted');
}

function validateSend(value) {
  const { clientMessageId, to, payload } = objectWithKeys(value, ['clientMessageId', 'to', 'payload']);
  const { kind, id } = objectWithKeys(to, ['kind', 'id']);
  if (kind !== 'user' && kind !== 'group') {
    throw invalid('to.kind must be user or group');
  }
  return {
    clientMessageId: validateId(clientMessageId, 'clientMessageId'),
    to: { kind, id: validateId(id, 'to.id') },
    payload: validatePayload(payload),
  };
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw invalid('Malformed JSON');
  }
}

async function readJson(request) {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new ProtocolError(415, 'unsupported_media_type', 'Use application/json');
  }
  if (Number(request.headers['content-length']) > MAX_REQUEST_BYTES) {
    throw new ProtocolError(413, 'request_too_large', 'Request exceeds 64 KiB');
  }
  let bytes = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > MAX_REQUEST_BYTES) {
      throw new ProtocolError(413, 'request_too_large', 'Request exceeds 64 KiB');
    }
    chunks.push(chunk);
  }
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
  } catch {
    throw invalid('Use valid UTF-8');
  }
  return parseJson(text);
}

function validatePage(after = 0, limit = PAGE_SIZE) {
  if (!Number.isSafeInteger(after) || after < 0) {
    throw invalid('after must be a nonnegative safe integer');
  }
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > PAGE_SIZE) {
    throw invalid(`limit must be between 1 and ${PAGE_SIZE}`);
  }
  return { after, limit };
}

function getPage(query) {
  function integerParam(name) {
    const values = query.getAll(name);
    if (values.length === 0) return undefined;
    if (values.length !== 1 || !/^\d+$/.test(values[0])) {
      throw invalid(`${name} must be a single integer`);
    }
    return Number(values[0]);
  }
  return validatePage(integerParam('after'), integerParam('limit'));
}

function socketOperation(value) {
  if (value?.v !== 1) throw invalid('WebSocket protocol version must be 1');
  const { requestId, op } = value;
  validateId(requestId, 'requestId');
  const commandFields = ['v', 'op', 'requestId'];
  switch (op) {
    case 'send': {
      const { clientMessageId, to, payload } = objectWithKeys(value,
        [...commandFields, 'clientMessageId', 'to', 'payload']);
      return validateSend({ clientMessageId, to, payload });
    }
    case 'ack': {
      const { messageId } = objectWithKeys(value, [...commandFields, 'messageId']);
      return validateId(messageId, 'messageId');
    }
    case 'history': {
      const { after, limit } = objectWithKeys(value, commandFields, ['after', 'limit']);
      return validatePage(after, limit);
    }
    case 'ping':
      objectWithKeys(value, commandFields);
      return null;
    default:
      throw new ProtocolError(400, 'unsupported_operation', 'Unknown WebSocket operation');
  }
}

module.exports = {
  MAX_REQUEST_BYTES, PAGE_SIZE, ProtocolError, invalid, validateId, objectWithKeys,
  validateSend, parseJson, readJson, getPage, socketOperation,
};
