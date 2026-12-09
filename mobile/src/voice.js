/**
 * Recording and playing voice messages on the native client.
 *
 * A voice message carries its audio as base64 in `text` (see client/js/voice.js).
 * Audio is played from a temporary cache file. Only one player plays at a time.
 */

import { useEffect, useRef, useState } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { createAudioPlayer, RecordingPresets, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder } from 'expo-audio';
import { randomUUID } from 'expo-crypto';
import { File, Paths } from 'expo-file-system';
import { useTheme } from './theme';

let current = null; // the player that is playing now

export function formatDuration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function removeFile(file) {
  try { if (file?.exists) file.delete(); } catch { /* system cache cleanup can retry */ }
}

export function VoiceBubble({ msg, mine }) {
  const t = useTheme();
  const playback = useRef(null);
  const [status, setStatus] = useState({ playing: false, currentTime: 0, duration: 0 });
  const [error, setError] = useState('');

  useEffect(() => () => {
    const saved = playback.current;
    if (!saved) return;
    playback.current = null;
    if (current === saved.player) current = null;
    saved.player?.remove();
    removeFile(saved.file);
  }, [msg.text]);

  async function toggle() {
    if (playback.current && !playback.current.player) return;
    try {
      let p = playback.current?.player;
      if (!p) {
        const ext = msg.mime?.includes('mp4') ? 'm4a' : msg.mime?.includes('ogg') ? 'ogg' : 'webm';
        const file = new File(Paths.cache, `voice-${randomUUID()}.${ext}`);
        const handle = { file, player: null };
        playback.current = handle;
        file.create();
        await file.write(msg.text, { encoding: 'base64' });
        if (playback.current !== handle) return removeFile(file);
        p = createAudioPlayer({ uri: file.uri });
        handle.player = p;
        p.addListener('playbackStatusUpdate', (s) => {
          if (s.error) setError("This phone can't play this format");
          setStatus({ playing: s.playing, currentTime: s.currentTime, duration: s.duration });
          if (s.didJustFinish) void p.seekTo(0).catch(() => {});
        });
      }
      if (p.playing) return p.pause();
      if (current && current !== p) current.pause();
      current = p;
      p.play();
    } catch (err) {
      if (!playback.current?.player) {
        removeFile(playback.current?.file);
        playback.current = null;
      }
      setError(`Can't play: ${err.message}`);
    }
  }

  const totalMs = status.duration > 0 ? status.duration * 1000 : msg.durationMs || 0;
  const posMs = status.currentTime * 1000;
  const progress = totalMs ? Math.min(1, posMs / totalMs) : 0;
  const fg = mine ? '#fff' : t.brand;

  return (
    <View style={styles.row}>
      <Pressable onPress={toggle} accessibilityLabel={status.playing ? 'Pause voice message' : 'Play voice message'}
        accessibilityHint={error || undefined}
        style={[styles.play, { backgroundColor: mine ? 'rgba(255,255,255,0.22)' : t.brand }]}>
        <Text style={{ color: '#fff', fontSize: 14 }}>{status.playing ? '⏸' : '▶'}</Text>
      </Pressable>
      <View style={[styles.track, { backgroundColor: mine ? 'rgba(255,255,255,0.3)' : t.border }]}>
        <View style={[styles.fill, { width: `${progress * 100}%`, backgroundColor: fg }]} />
      </View>
      <Text style={[styles.time, { color: mine ? 'rgba(255,255,255,0.85)' : t.muted }]}>
        {error ? '⚠️' : formatDuration(status.playing || posMs > 0 ? posMs : totalMs)}
      </Text>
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
      if (!capture.current) return;
      capture.current = null;
      setRecording(false);
      setBusy(false);
      onError(status.error || 'Recording was interrupted.');
      void setAudioModeAsync({ allowsRecording: false }).catch(() => {});
    } else if (status.isFinished) {
      void finish(status.url);
    }
  });

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (capture.current == null) return;
      capture.current = null;
      void setAudioModeAsync({ allowsRecording: false }).catch(() => {});
    };
  }, []);

  async function begin() {
    setBusy(true);
    try {
      const permission = await requestRecordingPermissionsAsync();
      if (!mounted.current) return;
      if (!permission.granted) throw new Error('Allow microphone access to record a voice message.');
      current?.pause();
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      if (!mounted.current) return;
      await recorder.prepareToRecordAsync();
      if (!mounted.current) return;
      capture.current = performance.now();
      recorder.record({ forDuration: RECORDING_LIMIT_SECONDS });
      setRecording(true);
    } catch (error) {
      capture.current = null;
      if (mounted.current) onError(error.message);
    } finally {
      if (capture.current == null) await setAudioModeAsync({ allowsRecording: false }).catch(() => {});
      if (mounted.current) setBusy(false);
    }
  }

  async function finish(autoUri = null) {
    if (capture.current == null) return;
    const elapsed = performance.now() - capture.current;
    capture.current = null;
    setBusy(true);
    setRecording(false);
    let file;
    try {
      const durationMs = recorder.getStatus().durationMillis || elapsed;
      if (!autoUri) await recorder.stop();
      const uri = autoUri || recorder.uri;
      if (!uri) throw new Error('No recording file was created.');
      file = new File(uri);
      if (durationMs < 200) throw new Error('Record at least a moment of audio before sending.');
      const base64 = await file.base64();
      if (mounted.current) await onSend({ base64, mime: 'audio/mp4', durationMs: Math.round(durationMs) });
    } catch (error) {
      if (mounted.current) onError(error.message);
    } finally {
      removeFile(file);
      await setAudioModeAsync({ allowsRecording: false }).catch(() => {});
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
});
