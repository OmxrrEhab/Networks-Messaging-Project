/**
 * Voice messages stay in their original format in history. The native player
 * reads temporary local files, including PCM decoded locally for legacy notes.
 */
import { useEffect, useRef, useState } from 'react';
import { Platform, View, Text, Pressable, StyleSheet } from 'react-native';
import { createAudioPlayer, RecordingPresets, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder } from 'expo-audio';
import { randomUUID } from 'expo-crypto';
import { File, Paths } from 'expo-file-system';
import { WebView } from 'react-native-webview';
import { useTheme } from './theme';
import { isDecodedWave, legacyDecoderHtml, voiceFormat } from './voiceMedia';
import { createVoiceSession } from './voiceSession';

const INACTIVE_STATUS = { playing: false, currentTime: 0, duration: 0 };
const PLAYBACK_TIMEOUT_MS = 8000;
const DECODE_TIMEOUT_MS = 20000;
let activePlayback = null;
const voiceSession = createVoiceSession(setAudioModeAsync, () => activePlayback?.cancel());

export function formatDuration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function removeFile(file) {
  try { if (file?.exists) file.delete(); } catch { /* system cache cleanup can retry */ }
}

function releasePlayer(handle) {
  clearTimeout(handle.timeout);
  handle.subscription?.remove();
  handle.player?.remove();
  removeFile(handle.file);
  handle.subscription = handle.player = handle.file = null;
}

function LegacyVoiceDecoder({ html, onResult }) {
  useEffect(() => {
    const timer = setTimeout(() => onResult(null), DECODE_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [onResult]);

  return (
    <WebView source={{ html }} style={styles.decoder} pointerEvents="none"
      accessible={false} accessibilityElementsHidden
      originWhitelist={['*']} onShouldStartLoadWithRequest={({ url }) => url === 'about:blank'}
      incognito sharedCookiesEnabled={false} javaScriptCanOpenWindowsAutomatically={false}
      allowFileAccess={false} allowFileAccessFromFileURLs={false} allowUniversalAccessFromFileURLs={false}
      onError={() => onResult(null)} onContentProcessDidTerminate={() => onResult(null)}
      onMessage={({ nativeEvent }) => onResult(nativeEvent.data)} />
  );
}

export function VoiceBubble({ msg, mine }) {
  const t = useTheme();
  const playback = useRef(null);
  const [status, setStatus] = useState(INACTIVE_STATUS);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [decoder, setDecoder] = useState(null);

  useEffect(() => {
    setStatus(INACTIVE_STATUS);
    setError('');
    setLoading(false);
    setDecoder(null);
    return () => {
      const handle = playback.current;
      if (!handle) return;
      playback.current = null;
      if (activePlayback === handle) activePlayback = null;
      releasePlayer(handle);
    };
  }, [msg.text, msg.mime]);

  function clearPlayback(handle) {
    if (playback.current !== handle) return;
    playback.current = null;
    if (activePlayback === handle) activePlayback = null;
    releasePlayer(handle);
    setStatus(INACTIVE_STATUS);
    setLoading(false);
    setDecoder(null);
  }

  function showFailure(handle) {
    clearPlayback(handle);
    setError(Platform.OS === 'ios'
      ? 'Could not play this voice message. Try opening it in Safari.'
      : 'Could not play this voice message on this device.');
  }

  function recoverDecode(handle, extension) {
    if (Platform.OS === 'ios' && !handle.usedWebKit && extension !== 'wav') decodeLegacy(handle);
    else showFailure(handle);
  }

  function decodeLegacy(handle) {
    if (playback.current !== handle) return;
    handle.usedWebKit = true;
    releasePlayer(handle);
    setStatus(INACTIVE_STATUS);
    setLoading(true);
    const request = {
      html: legacyDecoderHtml(msg.text),
      onResult(data) {
        if (playback.current !== handle || handle.decoder !== request) return;
        handle.decoder = null;
        setDecoder(null);
        if (isDecodedWave(data)) void playFile(handle, data, 'wav');
        else showFailure(handle);
      },
    };
    handle.decoder = request;
    setDecoder(request);
  }

  async function playFile(handle, base64, extension) {
    let file;
    let openingPlayer = false;
    try {
      file = new File(Paths.cache, `voice-${randomUUID()}.${extension}`);
      handle.file = file;
      file.create();
      await file.write(base64, { encoding: 'base64' });
      if (playback.current !== handle) return removeFile(file);
      await voiceSession.preparePlayback();
      if (playback.current !== handle) return;
      openingPlayer = true;
      const player = createAudioPlayer({ uri: file.uri });
      handle.player = player;

      const fail = () => {
        if (playback.current !== handle || handle.player !== player) return;
        recoverDecode(handle, extension);
      };
      handle.subscription = player.addListener('playbackStatusUpdate', (next) => {
        if (playback.current !== handle || handle.player !== player) return;
        if (next.error) return fail();
        if (next.playing || next.didJustFinish) {
          clearTimeout(handle.timeout);
          setLoading(false);
        }
        setStatus({ playing: next.playing, currentTime: next.currentTime, duration: next.duration });
        if (next.didJustFinish) void player.seekTo(0).catch(() => {});
      });
      handle.timeout = setTimeout(fail, PLAYBACK_TIMEOUT_MS);
      player.play();
    } catch {
      if (playback.current !== handle) removeFile(file);
      else if (openingPlayer) recoverDecode(handle, extension);
      else showFailure(handle);
    }
  }

  async function toggle() {
    const saved = playback.current;
    if (loading) return;
    if (voiceSession.isRecording) {
      setError('Stop recording before playing a voice message.');
      return;
    }
    setError('');
    if (saved?.player) {
      try {
        if (saved.player.playing) return saved.player.pause();
        await voiceSession.preparePlayback();
        if (playback.current === saved) saved.player.play();
      } catch {
        if (playback.current === saved) showFailure(saved);
      }
      return;
    }

    let format;
    try {
      format = voiceFormat(msg.text, msg.mime);
    } catch (failure) {
      setError(failure.message);
      return;
    }
    activePlayback?.cancel();
    const handle = { cancel: () => clearPlayback(handle) };
    playback.current = activePlayback = handle;
    setLoading(true);
    if (Platform.OS === 'ios' && format.needsWebKit) decodeLegacy(handle);
    else await playFile(handle, msg.text, format.extension);
  }

  const totalMs = status.duration > 0 ? status.duration * 1000 : msg.durationMs || 0;
  const posMs = status.currentTime * 1000;
  const progress = totalMs ? Math.min(1, posMs / totalMs) : 0;
  const time = formatDuration(status.playing || posMs > 0 ? posMs : totalMs);

  return (
    <View>
      <View style={styles.row}>
        <Pressable onPress={toggle} disabled={loading}
          accessibilityLabel={status.playing ? 'Pause voice message' : 'Play voice message'}
          accessibilityState={{ busy: loading, disabled: loading }}
          style={[styles.play, { backgroundColor: mine ? 'rgba(255,255,255,0.22)' : t.brand }]}>
          <Text style={{ color: '#fff', fontSize: 14 }}>{status.playing ? '⏸' : '▶'}</Text>
        </Pressable>
        <View style={[styles.track, { backgroundColor: mine ? 'rgba(255,255,255,0.3)' : t.border }]}>
          <View style={[styles.fill, { width: `${progress * 100}%`, backgroundColor: mine ? '#fff' : t.brand }]} />
        </View>
        <Text style={[styles.time, { color: mine ? 'rgba(255,255,255,0.85)' : t.muted }]}>
          {loading ? '…' : time}
        </Text>
      </View>
      {error ? <Text accessibilityLiveRegion="polite" style={[styles.time, { color: mine ? '#fff' : t.danger }]}>{error}</Text> : null}
      {decoder ? <LegacyVoiceDecoder {...decoder} /> : null}
    </View>
  );
}

const RECORDING_OPTIONS = { ...RecordingPresets.HIGH_QUALITY, bitRate: 64000, numberOfChannels: 1 };
const RECORDING_LIMIT_SECONDS = 60;

export function RecordVoice({ onSend, onError, disabled }) {
  const t = useTheme();
  const [recording, setRecording] = useState(false);
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  const capture = useRef(null);
  const recorder = useAudioRecorder(RECORDING_OPTIONS, (status) => {
    if (status.hasError) {
      void finish(null, status.error || 'Recording was interrupted.');
    } else if (status.isFinished) {
      void finish(status.url);
    }
  });

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const run = capture.current;
      capture.current = null;
      if (run && !run.finishing) void restorePlaybackMode(run);
    };
  }, []);

  async function begin() {
    if (capture.current) return;
    const run = { started: null, finishing: false };
    capture.current = run;
    setBusy(true);
    try {
      const permission = await requestRecordingPermissionsAsync();
      if (capture.current !== run) return;
      if (!permission.granted) throw new Error('Allow microphone access to record a voice message.');
      await voiceSession.beginRecording(run);
      if (capture.current !== run) return;
      await recorder.prepareToRecordAsync();
      if (capture.current !== run) return;
      run.started = performance.now();
      recorder.record({ forDuration: RECORDING_LIMIT_SECONDS });
      if (!run.finishing) setRecording(true);
    } catch (failure) {
      run.started = null;
      if (mounted.current) onError(failure.message);
    } finally {
      if (run.started == null && !run.finishing) await restorePlaybackMode(run);
      if (mounted.current && !run.finishing) setBusy(false);
    }
  }

  async function restorePlaybackMode(run) {
    try {
      await voiceSession.endRecording(run);
    } catch {
      if (mounted.current) onError('Could not restore audio playback. Tap a voice message to try again.');
    } finally {
      if (capture.current === run) capture.current = null;
    }
  }

  async function finish(autoUri = null, recordingError = null) {
    const run = capture.current;
    if (run?.started == null || run.finishing) return;
    run.finishing = true;
    setBusy(true);
    setRecording(false);
    let file;
    try {
      const durationMs = recorder.getStatus().durationMillis || performance.now() - run.started;
      if (!autoUri && !recordingError) await recorder.stop();
      const uri = autoUri || recorder.uri;
      if (uri) file = new File(uri);
      if (recordingError) throw new Error(recordingError);
      if (!file) throw new Error('No recording file was created.');
      if (durationMs < 200) throw new Error('Record at least a moment of audio before sending.');
      const base64 = await file.base64();
      if (mounted.current) await onSend({ base64, mime: 'audio/mp4;codecs=mp4a.40.2', durationMs: Math.round(durationMs) });
    } catch (failure) {
      if (mounted.current) onError(failure.message);
    } finally {
      removeFile(file);
      await restorePlaybackMode(run);
      if (mounted.current) setBusy(false);
    }
  }

  return (
    <Pressable disabled={busy || (disabled && !recording)} onPress={() => recording ? finish() : begin()}
      accessibilityLabel={recording ? 'Stop recording and send' : 'Record voice message'}
      style={[styles.record, { backgroundColor: recording ? t.danger : t.brand, opacity: busy || disabled ? 0.6 : 1 }]}>
      <Text style={{ color: '#fff', fontSize: 18 }}>{recording ? '■' : '🎤'}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, minWidth: 200, paddingVertical: 2 },
  play: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  track: { flex: 1, height: 4, borderRadius: 2, overflow: 'hidden' },
  fill: { height: 4 },
  time: { fontSize: 12, minWidth: 34, textAlign: 'right' },
  record: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  decoder: { position: 'absolute', width: 1, height: 1, flex: 0, opacity: 0 },
});
