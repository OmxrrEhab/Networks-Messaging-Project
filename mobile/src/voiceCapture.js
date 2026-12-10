const RECORDING_LIMIT_SECONDS = 60;
const RECORDING_LIMIT_MS = RECORDING_LIMIT_SECONDS * 1000;
const VOICE_MIME = 'audio/mp4;codecs=mp4a.40.2';

export function createVoiceCapture({
  recorder, requestPermission, voiceSession, openFile, removeFile,
  send, onChange, onError, now = () => performance.now(),
}) {
  let current = null;
  let disposed = false;

  function publish(phase, durationMs = 0) {
    if (!disposed) onChange(phase, durationMs);
  }

  function report(message) {
    if (!disposed) onError(message);
  }

  function elapsed(run = current) {
    if (run?.started == null) return 0;
    if (run.durationMs != null) return run.durationMs;

    let duration = now() - run.started;
    try {
      const status = recorder.getStatus();
      if (status.canRecord && Number.isFinite(status.durationMillis)) duration = status.durationMillis;
    } catch {
      // Native status can disappear when the recorder ends or releases its handle.
    }
    run.lastDurationMs = Math.min(RECORDING_LIMIT_MS, Math.max(run.lastDurationMs, duration));
    return run.lastDurationMs;
  }

  async function restorePlayback(run) {
    try {
      await voiceSession.endRecording(run);
    } catch {
      report('Could not restore audio playback. Tap a voice message to try again.');
    }
  }

  async function clear(run) {
    try {
      if (run.uri) removeFile(openFile(run.uri));
    } catch {
      // The cache can remove files that no longer have a valid handle.
    }
    await restorePlayback(run);
    if (current === run) {
      current = null;
      publish('idle');
    }
  }

  async function begin() {
    if (disposed || current) return;
    const run = { lastDurationMs: 0 };
    current = run;
    publish('starting');
    let started = false;
    try {
      const permission = await requestPermission();
      if (disposed) return;
      if (!permission.granted) throw new Error('Allow microphone access to record a voice message.');
      await voiceSession.beginRecording(run);
      if (disposed) return;
      await recorder.prepareToRecordAsync();
      run.uri = recorder.uri;
      if (disposed) return;
      run.started = now();
      recorder.record({ forDuration: RECORDING_LIMIT_SECONDS });
      started = true;
      if (!run.action && !run.completed) publish('recording');
    } catch (failure) {
      report(failure.message);
    } finally {
      if (!started && !run.action) await clear(run);
    }
  }

  async function finish(action) {
    const run = current;
    if (run?.started == null || run.action) return;
    // Claim the action before native stop emits another completion event.
    run.action = action;
    try {
      if (action === 'send') run.durationMs = elapsed(run);
      publish('finishing', run.durationMs ?? run.lastDurationMs);
      if (!run.completed) {
        const result = await recorder.stop();
        if (result?.canRecord === false && !result.url) {
          run.error ??= 'Could not finalize the recording.';
        }
      }
      if (action === 'cancel' || disposed) return;
      if (run.error) throw new Error(run.error);
      if (!run.uri) throw new Error('No recording file was created.');
      if (run.durationMs < 200) throw new Error('Record at least a moment of audio before sending.');
      const base64 = await openFile(run.uri).base64();
      if (run.error) throw new Error(run.error);
      if (!disposed) await send({ base64, mime: VOICE_MIME, durationMs: Math.round(run.durationMs) });
    } catch (failure) {
      report(run.error ?? failure.message);
    } finally {
      await clear(run);
    }
  }

  function handleStatus(status) {
    const run = current;
    if (disposed || run?.started == null || run.completed) return;
    if (status.url && run.uri && status.url !== run.uri) return;

    if (status.hasError || status.mediaServicesDidReset) {
      run.error = status.error || 'Recording was interrupted.';
      if (!run.action) void finish('error');
      return;
    }
    if (!status.isFinished) return;
    run.uri = status.url || run.uri;
    run.completed = true;
    if (run.action) return;

    run.durationMs = elapsed(run);
    publish('ready', run.durationMs);
    void restorePlayback(run);
  }

  function dispose() {
    disposed = true;
    return finish('cancel');
  }

  return { begin, finish, handleStatus, elapsed, dispose };
}
