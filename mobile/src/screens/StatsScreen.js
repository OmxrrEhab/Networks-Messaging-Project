/** Performance numbers for the web-vs-native comparison (docs/web-vs-native.md). */

import { useEffect, useState } from 'react';
import { View, Text, Pressable, ScrollView, Share, StyleSheet } from 'react-native';
import { useTheme } from '../theme';
import { Header } from '../components';
import { table, toCsv, resetMetrics } from '../metrics';
import { api } from '../api';

export default function StatsScreen({ onBack }) {
  const t = useTheme();
  const [, refresh] = useState(0);
  const [stats, setStats] = useState(null);
  const [statsError, setStatsError] = useState('');
  const [shareError, setShareError] = useState('');
  const rows = table();
  const fmt = (n) => (n < 1 ? n.toFixed(3) : n.toFixed(1));

  useEffect(() => {
    let stopped = false;
    let timer;
    async function poll() {
      try {
        const data = await api.stats();
        if (!stopped) { setStats(data); setStatsError(''); }
      } catch (error) {
        if (!stopped) setStatsError(error.message);
      } finally {
        if (!stopped) timer = setTimeout(poll, 3000);
      }
    }
    void poll();
    return () => { stopped = true; clearTimeout(timer); };
  }, []);

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <Header title="Performance" subtitle="This phone · native app" onBack={onBack} />
      <ScrollView contentContainerStyle={{ padding: 14, gap: 14 }}>
        <View style={[styles.card, { backgroundColor: t.panel }]}>
          <Text style={{ color: t.muted }}>
            RTT measures first WebSocket dispatch to server acknowledgement in milliseconds. Startup measures JS initialization to the first chat list layout with a saved login.
          </Text>
          <View style={[styles.tr, { borderBottomColor: t.border }]}>
            {['Measure', 'n', 'avg ms', 'p95 ms'].map((h, i) => (
              <Text key={h} style={[styles.cell, i === 0 && styles.first, { color: t.muted, fontWeight: '600' }]}>{h}</Text>
            ))}
          </View>
          {rows.length ? rows.map((r) => (
            <View key={r.name} style={[styles.tr, { borderBottomColor: t.border }]}>
              <Text style={[styles.cell, styles.first, { color: t.text }]}>{r.name}</Text>
              <Text style={[styles.cell, { color: t.text }]}>{r.count}</Text>
              <Text style={[styles.cell, { color: t.text }]}>{fmt(r.avg)}</Text>
              <Text style={[styles.cell, { color: t.text }]}>{fmt(r.p95)}</Text>
            </View>
          )) : <Text style={{ color: t.muted, paddingVertical: 8 }}>Send some messages to see numbers</Text>}
          <View style={{ flexDirection: 'row', gap: 8, marginTop: 6 }}>
            <Pressable style={[styles.btn, { borderColor: t.border }]} onPress={() => {
              setShareError('');
              Share.share({ message: toCsv(), title: 'native-metrics.csv' }).catch(() => setShareError('Could not share CSV.'));
            }}>
              <Text style={{ color: t.text }}>Share CSV</Text>
            </Pressable>
            <Pressable style={[styles.btn, { borderColor: t.border }]} onPress={() => { resetMetrics(); refresh((x) => x + 1); }}>
              <Text style={{ color: t.danger }}>Reset</Text>
            </Pressable>
          </View>
          {shareError ? <Text style={{ color: t.danger }}>{shareError}</Text> : null}
        </View>
        <View style={[styles.card, { backgroundColor: t.panel }]}>
          <Text style={{ color: t.text, fontWeight: '700' }}>Live server metrics</Text>
          {statsError ? <Text style={{ color: t.danger }}>{statsError}</Text> : null}
          {stats && !statsError ? <>
            <Text style={{ color: t.text }}>Connections {stats.activeConnections?.total ?? stats.openConnections} · Online users {stats.onlineUsers}</Text>
            <Text style={{ color: t.text }}>Accepted messages {stats.acceptedMessages ?? stats.messagesSinceStart}</Text>
            {stats.last60Seconds ? <Text style={{ color: t.text }}>
              Last 60 seconds · accepted {fmt(stats.last60Seconds.acceptedPerSecond)}/s · delivered {fmt(stats.last60Seconds.deliveredPerSecond)}/s
            </Text> : null}
          </> : !statsError ? <Text style={{ color: t.muted }}>Loading metrics…</Text> : null}
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 14, padding: 14, gap: 4 },
  tr: { flexDirection: 'row', paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth },
  cell: { flex: 1, fontSize: 13, textAlign: 'right' },
  first: { flex: 2.4, textAlign: 'left' },
  btn: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 14, paddingVertical: 9 },
});
