/** Server address + login / register (same accounts as the web app). */

import { useState } from 'react';
import { View, Text, TextInput, Pressable, ActivityIndicator, KeyboardAvoidingView, Platform, ScrollView, StyleSheet } from 'react-native';
import { useTheme } from '../theme';

export default function LoginScreen({ initialServer, notice, onResume, onSubmit }) {
  const t = useTheme();
  const [mode, setMode] = useState('login');
  const [server, setServer] = useState(initialServer || '');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function run(action) {
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      await action();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function submit() {
    if (!server.trim()) return setError('Enter the server address printed by the chat server.');
    void run(() => onSubmit({ mode, server, username, password, displayName }));
  }

  const input = [styles.input, { color: t.text, backgroundColor: t.panel, borderColor: t.border }];

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: t.bg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={styles.wrap} keyboardShouldPersistTaps="handled">
        <View style={[styles.card, { backgroundColor: t.panel }]}>
          <Text style={{ fontSize: 40, textAlign: 'center' }}>💬</Text>
          <Text style={[styles.title, { color: t.text }]}>LAN Chat</Text>
          <Text style={{ color: t.muted, textAlign: 'center', marginBottom: 12 }}>Native app (React Native)</Text>

          <View style={[styles.tabs, { backgroundColor: t.bg }]}>
            {['login', 'register'].map((m) => (
              <Pressable key={m} onPress={() => setMode(m)} style={[styles.tab, mode === m && { backgroundColor: t.panel }]}>
                <Text style={{ fontWeight: '600', color: mode === m ? t.text : t.muted }}>{m === 'login' ? 'Log in' : 'Register'}</Text>
              </Pressable>
            ))}
          </View>

          <Text style={[styles.label, { color: t.muted }]}>Server (from the laptop running the server)</Text>
          <TextInput style={input} value={server} onChangeText={setServer} placeholder="192.168.1.5:3000" placeholderTextColor={t.muted}
            autoCapitalize="none" autoCorrect={false} keyboardType="url" />
          <TextInput style={input} value={username} onChangeText={setUsername} placeholder="Username" placeholderTextColor={t.muted}
            autoCapitalize="none" autoCorrect={false} />
          {mode === 'register' ? (
            <TextInput style={input} value={displayName} onChangeText={setDisplayName} placeholder="Display name" placeholderTextColor={t.muted} />
          ) : null}
          <TextInput style={input} value={password} onChangeText={setPassword} placeholder="Password" placeholderTextColor={t.muted}
            secureTextEntry onSubmitEditing={submit} />

          {error || notice ? <Text accessibilityLiveRegion="polite" style={{ color: t.danger, marginTop: 4 }}>{error || notice}</Text> : null}

          {onResume ? (
            <Pressable onPress={() => run(onResume)} disabled={busy} accessibilityRole="button">
              <Text style={{ color: t.brand, paddingVertical: 6 }}>Reconnect saved session</Text>
            </Pressable>
          ) : null}

          <Pressable onPress={submit} disabled={busy} style={[styles.button, { backgroundColor: t.brand, opacity: busy ? 0.6 : 1 }]}>
            {busy ? <ActivityIndicator color="#fff" /> : <Text style={styles.buttonText}>{mode === 'login' ? 'Log in' : 'Create account'}</Text>}
          </Pressable>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  wrap: { flexGrow: 1, justifyContent: 'center', padding: 18 },
  card: { borderRadius: 18, padding: 20, gap: 8 },
  title: { fontSize: 26, fontWeight: '800', textAlign: 'center' },
  tabs: { flexDirection: 'row', borderRadius: 12, padding: 4, marginBottom: 6 },
  tab: { flex: 1, alignItems: 'center', paddingVertical: 9, borderRadius: 9 },
  label: { fontSize: 12, marginTop: 4 },
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16 },
  button: { marginTop: 10, borderRadius: 12, paddingVertical: 13, alignItems: 'center' },
  buttonText: { color: '#fff', fontWeight: '700', fontSize: 16 },
});
