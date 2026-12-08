/**
 * voice.js — PLAYING voice messages in the native app (recording is a web-app feature).
 *
 * A voice message carries its audio as base64 in `text` (see client/js/voice.js).
 * expo-audio plays files, so each message is written once to the cache folder
 * (expo-file-system) and played from there. Only one plays at a time.
 */

import { useEffect, useState } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { createAudioPlayer } from 'expo-audio';
import { File, Paths } from 'expo-file-system';
import { useTheme } from './theme';

let current = null; // the player that is playing now

export function formatDuration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Write the audio to the cache once; returns its file:// uri. */
function cachedFile(msg) {
  const ext = String(msg.mime || '').includes('mp4') ? 'm4a' : 'webm';
  const safeId = String(msg.messageId).replace(/[^\w-]/g, '_');
  const file = new File(Paths.cache, `voice-${safeId}.${ext}`);
  if (!file.exists) {
    file.create({ overwrite: true });
    file.writeSync(msg.text, { encoding: 'base64' });
  }
  return file.uri;
}

export function VoiceBubble({ msg, mine }) {
  const t = useTheme();
  const [player, setPlayer] = useState(null);
  const [status, setStatus] = useState({ playing: false, currentTime: 0, duration: 0 });
  const [error, setError] = useState('');

  // Free the native player when the bubble goes away.
  useEffect(() => () => {
    if (player) {
      if (current === player) current = null;
      player.remove();
    }
  }, [player]);

  if (msg.encrypted) {
    return <Text style={[styles.note, { color: mine ? 'rgba(255,255,255,0.8)' : t.muted }]}>🔒 Encrypted voice message (open it in the web app)</Text>;
  }

  function toggle() {
    try {
      let p = player;
      if (!p) {
        p = createAudioPlayer({ uri: cachedFile(msg) });
        p.addListener('playbackStatusUpdate', (s) => {
          if (s.error) setError("This phone can't play this format");
          setStatus({ playing: s.playing, currentTime: s.currentTime, duration: s.duration });
          if (s.didJustFinish) p.seekTo(0);
        });
        setPlayer(p);
      }
      if (p.playing) return p.pause();
      if (current && current !== p) current.pause();
      current = p;
      p.play();
    } catch (err) {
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

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, minWidth: 200, paddingVertical: 2 },
  play: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  track: { flex: 1, height: 4, borderRadius: 2, overflow: 'hidden' },
  fill: { height: 4 },
  time: { fontSize: 12, minWidth: 34, textAlign: 'right' },
  note: { fontStyle: 'italic', fontSize: 14 },
});
