/** Performance numbers for the web-vs-native comparison (docs/web-vs-native.md). */

import { useState } from 'react';
import { View, Text, Pressable, ScrollView, Share, StyleSheet } from 'react-native';
import { useTheme } from '../theme';
import { Header } from '../components';
import { table, toCsv, resetMetrics } from '../metrics';

export default function StatsScreen({ onBack }) {
  const t = useTheme();
  const [, refresh] = useState(0);
  const rows = table();
  const fmt = (n) => (n < 1 ? n.toFixed(3) : n.toFixed(1));

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <Header title="Performance" subtitle="This phone · native app" onBack={onBack} />
      <ScrollView contentContainerStyle={{ padding: 14, gap: 14 }}>
        <View style={[styles.card, { backgroundColor: t.panel }]}>
          <Text style={{ color: t.muted }}>
            RTT = Send pressed → server ack, measured exactly like the web app (Settings → Performance there).
            Startup = app start → chat list on screen.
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
            <Pressable style={[styles.btn, { borderColor: t.border }]} onPress={() => Share.share({ message: toCsv(), title: 'native-metrics.csv' })}>
              <Text style={{ color: t.text }}>Share CSV</Text>
            </Pressable>
            <Pressable style={[styles.btn, { borderColor: t.border }]} onPress={() => { resetMetrics(); refresh((x) => x + 1); }}>
              <Text style={{ color: t.danger }}>Reset</Text>
            </Pressable>
          </View>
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
