import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { isDecodedWave, legacyDecoderHtml, voiceFormat } from '../src/voiceMedia.js';
import { createVoiceSession } from '../src/voiceSession.js';

const mp4 = Buffer.from('\x00\x00\x00\x18ftypM4A \x00\x00\x00\x00').toString('base64');
const webm = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4]).toString('base64');

test('native voice uses the actual container, including old Safari notes and MP4 Opus', () => {
  assert.deepEqual(voiceFormat(mp4, 'audio/webm'), { extension: 'm4a', needsWebKit: false });
  assert.deepEqual(voiceFormat(webm, 'audio/mp4'), { extension: 'webm', needsWebKit: true });
  assert.deepEqual(voiceFormat(mp4, 'audio/mp4;codecs="opus"'), { extension: 'm4a', needsWebKit: true });
  assert.deepEqual(voiceFormat(Buffer.from('OggS1234').toString('base64')), { extension: 'ogg', needsWebKit: true });
  assert.throws(() => voiceFormat('bad!</script>'), /invalid audio data/);
  assert.throws(() => voiceFormat(Buffer.from('unsupported').toString('base64')), /unsupported audio container/);
});

test('legacy decoder emits bounded, speaker-playable mono PCM from local bytes', async () => {
  const html = legacyDecoderHtml(webm);
  assert.match(html, /default-src 'none'; script-src 'nonce-lanvoice'/);
  assert.throws(() => legacyDecoderHtml('</script>'), /invalid audio data/);
  assert.throws(() => legacyDecoderHtml('AAAA'.repeat(400000)), /invalid audio data/);

  const script = html.match(/<script nonce="lanvoice">([\s\S]+)<\/script>/)[1];
  async function decode(length) {
    const messages = [];
    await runInNewContext(script, {
      window: { ReactNativeWebView: { postMessage: (value) => messages.push(value) } },
      OfflineAudioContext: class {
        async decodeAudioData(input) {
          assert.equal(Buffer.from(input).toString('base64'), webm);
          return {
            length, sampleRate: 16000, numberOfChannels: 2,
            getChannelData: (channel) => [channel === 0 ? 1 : 0, -1],
          };
        }
      },
      atob, btoa,
    });
    assert.equal(messages.length, 1);
    return messages[0];
  }
  const result = await decode(2);
  assert.ok(isDecodedWave(result));
  assert.deepEqual(voiceFormat(result), { extension: 'wav', needsWebKit: false });
  const wav = Buffer.from(result, 'base64');
  assert.equal(wav.readUInt16LE(20), 1, 'linear PCM');
  assert.equal(wav.readUInt16LE(22), 1, 'mono output');
  assert.equal(wav.readUInt32LE(24), 16000);
  assert.equal(wav.readUInt32LE(40), 4, 'two 16-bit samples');
  assert.equal(wav.readInt16LE(44), 16383, 'both channels contribute to mono output');
  assert.equal(wav.readInt16LE(46), -32768);
  assert.equal(await decode(3_000_000), 'decode-failed');
});

test('native audio mode preserves silent playback and speaker routing across recording', async () => {
  const applied = [];
  const session = createVoiceSession(async (mode) => { applied.push(mode); }, () => applied.push('stop playback'));
  const owner = {};
  const playback = { allowsRecording: false, playsInSilentMode: true, shouldRouteThroughEarpiece: false };
  const recording = { ...playback, allowsRecording: true };

  await session.preparePlayback();
  await session.beginRecording(owner);
  assert.equal(session.isRecording, true);
  assert.throws(() => session.preparePlayback(), /Stop recording/);
  assert.throws(() => session.beginRecording({}), /still active/);
  await session.endRecording({});
  assert.equal(session.isRecording, true, 'stale recording callback cannot change audio mode');
  const ending = session.endRecording(owner);
  assert.equal(session.endRecording(owner), ending, 'unmount and recording completion share one transition');
  await ending;
  assert.equal(session.isRecording, false);
  assert.deepEqual(applied, [playback, 'stop playback', recording, playback]);
  const next = {};
  await session.beginRecording(next);
  await session.endRecording(owner);
  assert.equal(session.isRecording, true, 'cleanup of the old owner leaves the next recording intact');
  await session.endRecording(next);
});
