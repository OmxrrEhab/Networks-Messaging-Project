import assert from 'node:assert/strict';
import test from 'node:test';
import { createVoiceCapture } from '../src/voiceCapture.js';
import { createVoiceSession } from '../src/voiceSession.js';

function setup(overrides = {}) {
  const phases = [];
  const errors = [];
  const sent = [];
  const deleted = [];
  const opened = [];
  const audioModes = [];
  const voiceSession = createVoiceSession(async (mode) => { audioModes.push(mode); }, () => {});
  let clock = 100;
  let duration = 0;
  let active = false;
  let stops = 0;
  let takes = 0;
  const recorder = {
    async prepareToRecordAsync() { this.uri = `file:///voice-${++takes}.m4a`; },
    record(options) {
      assert.deepEqual(options, { forDuration: 60 });
      duration = 0;
      active = true;
    },
    getStatus() { return { canRecord: active, durationMillis: duration }; },
    async stop() {
      stops++;
      nativeComplete();
    },
  };
  const capture = createVoiceCapture({
    recorder,
    voiceSession,
    requestPermission: async () => ({ granted: true }),
    openFile(uri) {
      opened.push(uri);
      return { uri, async base64() { return 'dm9pY2U='; } };
    },
    removeFile: (file) => deleted.push(file.uri),
    send: async (message) => { sent.push(message); },
    onChange: (phase, durationMs) => phases.push([phase, durationMs]),
    onError: (error) => errors.push(error),
    now: () => clock,
    ...overrides,
  });

  function nativeComplete() {
    duration = 0;
    active = false;
    capture.handleStatus({ isFinished: true, url: recorder.uri });
  }

  return {
    capture, recorder, nativeComplete, phases, errors, sent, deleted, opened, audioModes, voiceSession,
    advance(ms, recordingMs = ms) { clock += ms; duration += recordingMs; },
    get stops() { return stops; },
  };
}

test('explicit voice send finalizes once when native completion and repeated taps race', async () => {
  const h = setup();
  await h.capture.begin();
  h.advance(3000, 1250);
  assert.equal(h.capture.elapsed(), 1250, 'the timer uses native recorded time');

  await Promise.all([h.capture.finish('send'), h.capture.finish('send'), h.capture.finish('cancel')]);

  assert.equal(h.stops, 1);
  assert.deepEqual(h.sent, [{ base64: 'dm9pY2U=', mime: 'audio/mp4;codecs=mp4a.40.2', durationMs: 1250 }]);
  assert.deepEqual(h.deleted, [h.recorder.uri]);
  assert.deepEqual(h.phases, [['starting', 0], ['recording', 0], ['finishing', 1250], ['idle', 0]]);
  assert.equal(h.voiceSession.isRecording, false);
  assert.deepEqual(h.errors, []);
});

test('cancel ignores the resulting completion event and lets the user start a fresh recording', async () => {
  const h = setup();
  await h.capture.begin();
  h.advance(750);
  const canceled = h.recorder.uri;
  await Promise.all([h.capture.finish('cancel'), h.capture.finish('send')]);
  assert.deepEqual(h.sent, []);
  assert.deepEqual(h.opened, [canceled], 'the file was only opened for removal');
  assert.deepEqual(h.deleted, [canceled]);
  assert.equal(h.stops, 1);

  await h.capture.begin();
  h.capture.handleStatus({ isFinished: true, url: canceled });
  assert.deepEqual(h.phases.at(-1), ['recording', 0], 'a previous take cannot finish the current take');
  h.advance(500);
  await h.capture.finish('send');
  assert.equal(h.sent.length, 1);
  assert.notEqual(h.recorder.uri, canceled);
  assert.deepEqual(h.errors, []);
});

test('the native time limit leaves the completed clip available for explicit send or cancel', async () => {
  for (const action of ['send', 'cancel']) {
    const h = setup();
    await h.capture.begin();
    h.advance(60_000);
    h.nativeComplete();
    assert.deepEqual(h.phases.at(-1), ['ready', 60_000]);
    assert.deepEqual(h.sent, []);
    assert.deepEqual(h.deleted, []);
    await h.capture.finish(action);
    assert.equal(h.stops, 0, 'the native recorder has already stopped');
    assert.equal(h.sent.length, action === 'send' ? 1 : 0);
    if (action === 'send') assert.equal(h.sent[0].durationMs, 60_000);
    assert.deepEqual(h.deleted, [h.recorder.uri]);
    assert.deepEqual(h.phases.at(-1), ['idle', 0]);
    assert.equal(h.audioModes.at(-1).playsInSilentMode, true);
    assert.equal(h.voiceSession.isRecording, false);
  }
});

test('leaving the conversation stops a recording and discards the file without sending', async () => {
  const h = setup();
  await h.capture.begin();
  h.advance(2500);
  await h.capture.dispose();
  assert.equal(h.stops, 1);
  assert.deepEqual(h.sent, []);
  assert.deepEqual(h.deleted, [h.recorder.uri]);
  assert.equal(h.voiceSession.isRecording, false);
  assert.deepEqual(h.phases, [['starting', 0], ['recording', 0]], 'unmount does not update the UI');
});

test('leaving during the permission prompt never starts the recording', async () => {
  let grantPermission;
  const requestPermission = () => new Promise((resolve) => { grantPermission = resolve; });
  const h = setup({ requestPermission });
  const starting = h.capture.begin();
  await h.capture.dispose();
  grantPermission({ granted: true });
  await starting;
  assert.deepEqual(h.phases, [['starting', 0]]);
  assert.equal(h.recorder.uri, undefined);
  assert.deepEqual(h.audioModes, []);
});

test('a native recording failure sends nothing and releases recording mode', async () => {
  const h = setup();
  await h.capture.begin();
  h.advance(500);
  h.recorder.stop = async () => { throw new Error('A stopped recorder cannot finish again.'); };
  h.capture.handleStatus({ isFinished: true, hasError: true, error: 'Recording was interrupted.' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(h.errors, ['Recording was interrupted.']);
  assert.deepEqual(h.sent, []);
  assert.deepEqual(h.deleted, [h.recorder.uri]);
  assert.deepEqual(h.phases.at(-1), ['idle', 0]);
  assert.equal(h.voiceSession.isRecording, false);
});

test('explicit send still stops and cleans up if the native duration is unavailable', async () => {
  const h = setup();
  await h.capture.begin();
  h.advance(800);
  h.recorder.getStatus = () => { throw new Error('Native status unavailable'); };
  await h.capture.finish('send');
  assert.equal(h.stops, 1);
  assert.equal(h.sent[0].durationMs, 800);
  assert.deepEqual(h.deleted, [h.recorder.uri]);
});
