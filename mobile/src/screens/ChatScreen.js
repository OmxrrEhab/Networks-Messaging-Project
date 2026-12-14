/** One conversation: bubbles, ticks, "online / last seen", composer. */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { View, Text, TextInput, Pressable, FlatList, KeyboardAvoidingView, Modal, Platform, StyleSheet } from 'react-native';
import { useTheme } from '../theme';
import { useStore, messagesOf, conversationTitle, deliveryStatus } from '../store';
import { sendText, sendVoice, loadHistory } from '../connection';
import { Avatar, Header, HeaderButton, Tick } from '../components';
import { clockTime, lastSeenText, avatarColor } from '../format';
import { RecordVoice, VoiceBubble } from '../voice';
import { conversationKey, open } from '../crypto';
import { loadSecret, saveSecret } from '../secrets';

function ChatContent({ message, keyBytes, mine }) {
  const t = useTheme();
  const result = useMemo(() => open(message, keyBytes), [message, keyBytes]);
  if (message.kind === 'voice' && result.ok) return <VoiceBubble msg={{ ...message, text: result.text }} mine={mine} />;
  return (
    <Text style={{ fontSize: 16, color: mine ? t.mineText : t.text, fontStyle: result.ok ? 'normal' : 'italic' }}>
      {result.ok ? result.text : `🔒 ${result.error}`}
    </Text>
  );
}

export default function ChatScreen({ conversationId, onBack }) {
  const t = useTheme();
  const s = useStore();
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [secret, setSecret] = useState(null);
  const [secretReady, setSecretReady] = useState(false);
  const [editingSecret, setEditingSecret] = useState(false);
  const [secretInput, setSecretInput] = useState('');
  const [secretError, setSecretError] = useState('');
  const [savingSecret, setSavingSecret] = useState(false);
  const keyBytes = useMemo(() => secret ? conversationKey(conversationId, secret) : null, [conversationId, secret]);
  const sendRecording = useCallback((voice) => sendVoice(conversationId, voice), [conversationId]);

  useEffect(() => {
    let active = true;
    loadHistory(conversationId).catch((err) => {
      if (active) setError(`Could not load history: ${err.message}`);
    });
    loadSecret(conversationId).then((value) => {
      if (!active) return;
      setSecret(value);
      setSecretReady(true);
    }).catch(() => {
      if (active) setError('Could not access the encryption settings. Reopen the chat or reset the shared secret.');
    });
    return () => { active = false; };
  }, [conversationId]);

  const conv = s.conversations.get(conversationId);
  if (!conv) return null;
  const isGroup = conv.type === 'group';
  const title = conversationTitle(conv);

  // "online" / "last seen …" for private chats; member names for groups
  const other = isGroup ? null : s.users.get(conv.members.find((id) => id !== s.me.id));
  const presence = !isGroup && s.connection === 'online' ? lastSeenText(other) : '';
  const subtitle = isGroup
    ? conv.members.map((id) => (id === s.me.id ? 'You' : (s.users.get(id)?.displayName || id).split(' ')[0])).join(', ')
    : presence || 'Private chat';

  // newest first, because the list is drawn upside down (inverted) like every chat app
  const messages = messagesOf(conversationId).reverse();

  async function send() {
    if (!text.trim() || sending || !secretReady) return;
    setSending(true);
    setError('');
    try {
      await sendText(conversationId, text);
      setText('');
    } catch (failure) {
      setError(failure.message);
    } finally {
      setSending(false);
    }
  }

  function editSecret() {
    setSecretInput('');
    setSecretError('');
    setEditingSecret(true);
  }

  async function updateSecret(value) {
    if (savingSecret) return;
    setSavingSecret(true);
    setSecretError('');
    try {
      await saveSecret(conversationId, value);
      setSecret(value);
      setSecretReady(true);
      setEditingSecret(false);
    } catch {
      setSecretError('Could not save the shared secret on this device.');
    } finally {
      setSavingSecret(false);
    }
  }

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: t.chatBg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Header
        title={title}
        subtitle={subtitle}
        subtitleColor={presence === 'online' ? t.brand : undefined}
        onBack={onBack}
        left={<Avatar name={title} group={isGroup} size={38} />}
        right={<HeaderButton label={secret ? '🔒' : '🔓'} onPress={editSecret} accessibilityLabel="Chat encryption settings" />}
      />
      {error ? <Text style={{ color: t.danger, padding: 8, textAlign: 'center' }}>{error}</Text> : null}
      <FlatList
        inverted
        data={messages}
        keyExtractor={(m) => m.messageId}
        contentContainerStyle={{ padding: 10 }}
        ListEmptyComponent={<Text style={{ color: t.muted, textAlign: 'center', padding: 40, transform: [{ scaleY: -1 }] }}>No messages yet. Say hi 👋</Text>}
        renderItem={({ item: m, index }) => {
          const mine = m.senderId === s.me.id;
          const older = messages[index + 1];
          const showName = isGroup && !mine && older?.senderId !== m.senderId;
          return (
            <View style={[styles.row, { justifyContent: mine ? 'flex-end' : 'flex-start' }]}>
              <View style={[styles.bubble, mine
                ? { backgroundColor: t.mine, borderBottomRightRadius: 4 }
                : { backgroundColor: t.theirs, borderBottomLeftRadius: 4 }]}>
                {showName ? <Text style={{ fontWeight: '700', fontSize: 13, color: avatarColor(m.senderName || '') }}>{m.senderName}</Text> : null}
                <ChatContent message={m} keyBytes={keyBytes} mine={mine} />
                {m.status === 'failed' && m.error ? <Text style={{ color: t.mineText, fontSize: 12 }}>{m.error}</Text> : null}
                <View style={styles.meta}>
                  <Text style={{ fontSize: 11, color: mine ? 'rgba(255,255,255,0.75)' : t.muted }}>{clockTime(m.sentAt)}</Text>
                  {mine ? <Tick status={deliveryStatus(m)} onBubble /> : null}
                </View>
              </View>
            </View>
          );
        }}
      />
      <View style={[styles.composer, { backgroundColor: t.panel, borderTopColor: t.border }]}>
        <RecordVoice disabled={!secretReady} onError={setError} onSend={sendRecording}>
          {(recordButton) => <>
            <TextInput
              style={[styles.input, { color: t.text, borderColor: t.border, backgroundColor: t.bg }]}
              value={text}
              onChangeText={setText}
              editable={!sending}
              placeholder="Message"
              placeholderTextColor={t.muted}
              maxLength={20_000}
              multiline
            />
            {recordButton}
            <Pressable onPress={send} disabled={sending || !secretReady} style={[styles.send, { backgroundColor: t.brand }]}
              accessibilityLabel="Send">
              <Text style={{ color: '#fff', fontSize: 18 }}>➤</Text>
            </Pressable>
          </>}
        </RecordVoice>
      </View>
      <Modal visible={editingSecret} transparent animationType="fade" onRequestClose={() => setEditingSecret(false)}>
        <KeyboardAvoidingView style={styles.modal} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <View style={[styles.card, { backgroundColor: t.panel }]}>
            <Text style={{ color: t.text, fontWeight: '700', fontSize: 18 }}>Chat encryption</Text>
            <Text style={{ color: t.muted }}>
              Enter the same strong secret on each device. Share it outside LAN Chat. Keep the old secret to unlock older messages.
            </Text>
            <TextInput style={[styles.input, { flex: 0, color: t.text, borderColor: t.border }]} value={secretInput}
              onChangeText={setSecretInput} secureTextEntry autoCapitalize="none" autoCorrect={false} maxLength={256}
              placeholder="Shared secret" placeholderTextColor={t.muted} />
            {secretError ? <Text style={{ color: t.danger }}>{secretError}</Text> : null}
            <View style={styles.actions}>
              <Pressable onPress={() => setEditingSecret(false)} disabled={savingSecret}><Text style={{ color: t.muted }}>Cancel</Text></Pressable>
              {secret ? <Pressable onPress={() => updateSecret(null)} disabled={savingSecret}><Text style={{ color: t.danger }}>Turn off</Text></Pressable> : null}
              <Pressable onPress={() => updateSecret(secretInput.trim())} disabled={savingSecret || !secretInput.trim()}>
                <Text style={{ color: t.brand, opacity: secretInput.trim() ? 1 : 0.5 }}>Save secret</Text>
              </Pressable>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', marginVertical: 2 },
  bubble: { maxWidth: '80%', borderRadius: 14, paddingHorizontal: 10, paddingTop: 6, paddingBottom: 4 },
  meta: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: 4, marginTop: 1 },
  composer: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, padding: 8, borderTopWidth: StyleSheet.hairlineWidth },
  input: { flex: 1, borderWidth: 1, borderRadius: 22, paddingHorizontal: 14, paddingVertical: 9, fontSize: 16, maxHeight: 120 },
  send: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  modal: { flex: 1, justifyContent: 'center', padding: 24, backgroundColor: 'rgba(0,0,0,0.5)' },
  card: { borderRadius: 14, padding: 18, gap: 12 },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 18, paddingVertical: 8 },
});
