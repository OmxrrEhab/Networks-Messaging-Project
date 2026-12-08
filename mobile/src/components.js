/** Small building blocks used by several screens (native components, not HTML). */

import { View, Text, Pressable, StyleSheet } from 'react-native';
import { useTheme } from './theme';
import { avatarColor, initials } from './format';

export function Avatar({ name, group = false, size = 44 }) {
  return (
    <View style={[styles.avatar, { width: size, height: size, borderRadius: size / 2, backgroundColor: avatarColor(name) }]}>
      <Text style={{ color: '#fff', fontWeight: '700', fontSize: size * 0.38 }}>{group ? '👥' : initials(name)}</Text>
    </View>
  );
}

/** WhatsApp ticks: 🕓 pending · ✓ sent · ✓✓ delivered · blue ✓✓ read · ⚠️ failed */
export function Tick({ status, onBubble = false }) {
  const t = useTheme();
  if (status === 'failed') return <Text style={styles.tick}>⚠️</Text>;
  if (status === 'pending') return <Text style={[styles.tick, { color: onBubble ? 'rgba(255,255,255,0.75)' : t.muted }]}>🕓</Text>;
  const color = status === 'read' ? (onBubble ? t.tickReadMine : t.tickRead) : onBubble ? 'rgba(255,255,255,0.75)' : t.muted;
  return <Text style={[styles.tick, { color, letterSpacing: -4, paddingRight: 4 }]}>{status === 'sent' ? '✓' : '✓✓'}</Text>;
}

/** Top bar: back button, title block, optional right-hand buttons. */
export function Header({ title, subtitle, subtitleColor, onBack, left, right }) {
  const t = useTheme();
  return (
    <View style={[styles.header, { backgroundColor: t.panel, borderBottomColor: t.border }]}>
      {onBack ? (
        <Pressable onPress={onBack} hitSlop={12} style={styles.headerBtn} accessibilityLabel="Back">
          <Text style={{ fontSize: 22, color: t.text }}>←</Text>
        </Pressable>
      ) : null}
      {left}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ fontSize: 19, fontWeight: '700', color: t.text }}>{title}</Text>
        {subtitle ? <Text numberOfLines={1} style={{ fontSize: 13, color: subtitleColor || t.muted }}>{subtitle}</Text> : null}
      </View>
      {right}
    </View>
  );
}

export function HeaderButton({ label, onPress, accessibilityLabel }) {
  return (
    <Pressable onPress={onPress} hitSlop={10} style={styles.headerBtn} accessibilityLabel={accessibilityLabel}>
      <Text style={{ fontSize: 20 }}>{label}</Text>
    </Pressable>
  );
}

/** Green / yellow / red connection bar, like the web app's status bar. */
export function ConnectionBar({ status, waiting }) {
  const t = useTheme();
  const look = {
    online: { bg: t.ok, fg: '#042f2e', text: 'Online · WebSocket (native)' },
    connecting: { bg: t.warn, fg: '#fff', text: 'Connecting…' },
    offline: { bg: t.danger, fg: '#fff', text: 'Offline' },
  }[status];
  return (
    <View style={{ backgroundColor: look.bg, paddingVertical: 3, paddingHorizontal: 12 }}>
      <Text style={{ color: look.fg, fontSize: 12, fontWeight: '600' }}>
        {look.text}{waiting ? ` — ${waiting} waiting to send` : ''}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  avatar: { alignItems: 'center', justifyContent: 'center' },
  tick: { fontSize: 12, fontWeight: '700' },
  header: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, minHeight: 60 },
  headerBtn: { padding: 4 },
});
