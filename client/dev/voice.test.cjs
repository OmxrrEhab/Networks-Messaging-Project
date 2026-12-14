const assert = require('node:assert/strict');
const { test } = require('node:test');
const { chromium } = require('playwright-core');
const { start } = require('../../server/src/server.js');

const AAC = 'audio/mp4;codecs=mp4a.40.2';
const WEBM = 'audio/webm;codecs=opus';

test('browser voice recordings retain a playable container and codec label', { timeout: 20_000 }, async (t) => {
  Object.assign(process.env, { HOST: '127.0.0.1', PORT: '0', HTTPS_PORT: 'off', QUIET: '1', DB_FILE: ':memory:' });
  const server = await start();
  t.after(() => server.stop());
  const browser = await chromium.launch({
    executablePath: process.env.BROWSER_EXECUTABLE || undefined,
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  });
  t.after(() => browser.close());
  const origin = 'http://127.0.0.1:' + server.address.port;

  const page = await browser.newPage();
  await page.goto(origin);
  const fakeCapture = (options) => page.evaluate(async ({ supported, reported, chunkType, rejectFirst }) => {
    const { startRecording } = await import('/js/voice.js');
    const attempted = [];
    let released = 0;
    navigator.mediaDevices.getUserMedia = async () => ({ getTracks: () => [{ stop: () => released++ }] });
    window.MediaRecorder = class {
      static isTypeSupported(type) { return supported.includes(type); }
      constructor(_stream, { mimeType }) {
        attempted.push(mimeType);
        this.mimeType = reported || mimeType;
        this.state = 'inactive';
      }
      start() {
        if (rejectFirst && attempted.length === 1) throw new DOMException('Encoder unavailable', 'NotSupportedError');
        this.state = 'recording';
      }
      stop() {
        this.state = 'inactive';
        this.ondataavailable({ data: new Blob(['recorded bytes'], { type: chunkType || this.mimeType }) });
        this.onstop();
      }
    };
    const recording = await startRecording();
    const voice = await recording.stop();
    return { attempted, released, ...voice };
  }, options);

  await t.test('prefers AAC when the browser offers both AAC and WebM, and normalizes the reported MIME', async () => {
    const result = await fakeCapture({ supported: [WEBM, AAC], reported: 'audio/mp4; codecs="mp4a.40.2"' });
    assert.deepEqual(result.attempted, [AAC]);
    assert.equal(result.mime, AAC);
    assert.equal(result.released, 1);
    assert.equal(Buffer.from(result.base64, 'base64').toString(), 'recorded bytes');
  });

  await t.test('keeps the original Opus fallback if the claimed AAC encoder rejects the start', async () => {
    const result = await fakeCapture({ supported: [WEBM, AAC], rejectFirst: true });
    assert.deepEqual(result.attempted, [AAC, WEBM]);
    assert.equal(result.mime, WEBM);
    assert.equal(result.released, 1);
  });

  await t.test('preserves the actual Opus codec when an MP4 recorder reports the codec on its output', async () => {
    const result = await fakeCapture({ supported: ['audio/mp4'], chunkType: 'audio/mp4; codecs="opus"' });
    assert.deepEqual(result.attempted, ['audio/mp4']);
    assert.equal(result.mime, 'audio/mp4;codecs=opus');
  });

  await t.test('preserves Base64 audio even when the MIME codec list contains a comma', async () => {
    const result = await fakeCapture({ supported: ['audio/mp4'], reported: 'audio/mp4;codecs="mp4a.40.2,opus"' });
    assert.equal(result.mime, 'audio/mp4;codecs=mp4a.40.2,opus');
    assert.equal(Buffer.from(result.base64, 'base64').toString(), 'recorded bytes');
  });

  await t.test('the real recorder output has the declared MP4, WebM or Ogg container', async () => {
    const real = await browser.newPage({ permissions: ['microphone'] });
    await real.goto(origin);
    const result = await real.evaluate(async () => {
      const { startRecording } = await import('/js/voice.js');
      const recording = await startRecording();
      await new Promise((resolve) => setTimeout(resolve, 650));
      return recording.stop();
    });
    const bytes = Buffer.from(result.base64, 'base64');
    assert.ok(bytes.length > 12);
    const container = result.mime.split(';')[0];
    const signature = { 'audio/mp4': '66747970', 'audio/webm': '1a45dfa3', 'audio/ogg': '4f676753' }[container];
    assert.ok(signature, result.mime);
    assert.equal(container === 'audio/mp4' ? bytes.toString('hex', 4, 8) : bytes.toString('hex', 0, 4), signature);
    t.diagnostic(`Test microphone recorded as ${result.mime}`);
  });
});
