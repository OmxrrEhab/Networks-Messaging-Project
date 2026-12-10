const PLAYBACK_MODE = {
  playsInSilentMode: true,
  allowsRecording: false,
  shouldRouteThroughEarpiece: false,
};
const RECORDING_MODE = { ...PLAYBACK_MODE, allowsRecording: true };

export function createVoiceSession(setMode, stopPlayback) {
  let recorder = null;
  let ending = null;
  let transition = Promise.resolve();

  function applyMode(mode) {
    const next = transition.then(() => setMode(mode));
    transition = next.catch(() => {});
    return next;
  }

  return {
    get isRecording() { return recorder !== null; },

    preparePlayback() {
      if (recorder !== null) throw new Error('Stop recording before playing a voice message.');
      return applyMode(PLAYBACK_MODE);
    },

    beginRecording(owner) {
      if (recorder !== null) throw new Error('Another recording is still active.');
      recorder = owner;
      stopPlayback();
      return applyMode(RECORDING_MODE);
    },

    endRecording(owner) {
      if (recorder !== owner) return;
      ending ??= applyMode(PLAYBACK_MODE).finally(() => {
        if (recorder !== owner) return;
        recorder = null;
        ending = null;
      });
      return ending;
    },
  };
}
