import encoding from 'tweetnacl-util';

const { decodeBase64 } = encoding;
const MAX_VOICE_BASE64 = 1500 * 1024;
const DECODE_SAMPLE_RATE = 16000;
const MAX_DECODE_SAMPLES = 122 * DECODE_SAMPLE_RATE;
const MAX_WAVE_BASE64 = 4 * Math.ceil((44 + 2 * MAX_DECODE_SAMPLES) / 3);
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

function isBase64(value, limit) {
  return typeof value === 'string' && value.length <= limit && value.length % 4 === 0 && BASE64.test(value);
}

function headerOf(base64) {
  return String.fromCharCode(...decodeBase64(base64.slice(0, 24)));
}

function hasWaveHeader(header) {
  return header.startsWith('RIFF') && header.slice(8, 12) === 'WAVE';
}

// Older recorders sometimes supplied a generic MIME. Choose the cache suffix
// from the encoded container instead of assuming the MIME also names the codec.
export function voiceFormat(base64, mime) {
  if (!isBase64(base64, MAX_VOICE_BASE64)) throw new Error('This voice message contains invalid audio data.');
  const header = headerOf(base64);
  if (header.startsWith('\u001a\u0045\u00df\u00a3')) return { extension: 'webm', needsWebKit: true };
  if (header.startsWith('OggS')) return { extension: 'ogg', needsWebKit: true };
  if (hasWaveHeader(header)) return { extension: 'wav', needsWebKit: false };
  if (header.slice(4, 8) === 'ftyp') return { extension: 'm4a', needsWebKit: /\bopus\b/i.test(mime ?? '') };
  if (header.charCodeAt(0) === 0xff && (header.charCodeAt(1) & 0xf6) === 0xf0) {
    return { extension: 'aac', needsWebKit: false };
  }
  throw new Error('This voice message has an unsupported audio container.');
}

export function isDecodedWave(base64) {
  return isBase64(base64, MAX_WAVE_BASE64) && hasWaveHeader(headerOf(base64));
}

// The only interpolated message data is validated Base64. The document runs
// locally and has no network, file or credential access. WKWebView decodes the
// original bytes and sends ephemeral PCM to the native speaker playback path.
export function legacyDecoderHtml(base64) {
  if (!isBase64(base64, MAX_VOICE_BASE64)) throw new Error('This voice message contains invalid audio data.');
  return `<!doctype html><html><head>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-lanvoice'; base-uri 'none'; form-action 'none'">
</head><body><script nonce="lanvoice">
(async () => {
  const send = (value) => window.ReactNativeWebView.postMessage(value);
  try {
    const input = Uint8Array.from(atob('${base64}'), (char) => char.charCodeAt(0));
    const sampleRate = ${DECODE_SAMPLE_RATE};
    const context = new OfflineAudioContext(1, 1, sampleRate);
    const audio = await context.decodeAudioData(input.buffer);
    if (audio.length < 1 || audio.length > ${MAX_DECODE_SAMPLES} ||
        audio.sampleRate !== sampleRate || audio.numberOfChannels > 2) throw new Error();

    const wav = new Uint8Array(44 + audio.length * 2);
    const view = new DataView(wav.buffer);
    const tag = (offset, text) => wav.set(Array.from(text, (ch) => ch.charCodeAt(0)), offset);
    tag(0, 'RIFF');
    view.setUint32(4, wav.length - 8, true);
    tag(8, 'WAVE');
    tag(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    tag(36, 'data');
    view.setUint32(40, wav.length - 44, true);
    const left = audio.getChannelData(0);
    const right = audio.numberOfChannels === 2 ? audio.getChannelData(1) : left;
    for (let i = 0; i < audio.length; i++) {
      const sample = Math.max(-1, Math.min(1, (left[i] + right[i]) / 2));
      view.setInt16(44 + i * 2, sample < 0 ? sample * 32768 : sample * 32767, true);
    }
    let bytes = '';
    for (let i = 0; i < wav.length; i += 8192) {
      bytes += String.fromCharCode(...wav.subarray(i, i + 8192));
    }
    send(btoa(bytes));
  } catch {
    send('decode-failed');
  }
})();
</script></body></html>`;
}
