/** One conversation: bubbles, ticks, "online / last seen", composer. */

import { useEffect, useState } from 'react';
import { View, Text, TextInput, Pressable, FlatList, KeyboardAvoidingView, Platform, StyleSheet } from 'react-native';
import { useTheme } from '../theme';
import { useStore, messagesOf, conversationTitle, deliveryStatus } from '../store';
import { sendText, loadHistory } from '../connection';
import { Avatar, Header, Tick } from '../components';
import { clockTime, lastSeenText, avatarColor } from '../format';
import { VoiceBubble } from '../voice';

export default function ChatScreen({ conversationId, onBack }) {
  const t = useTheme();
  const s = useStore();
  const [text, setText] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    loadHistory(conversationId).catch((err) => setError(`Could not load history: ${err.message}`));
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

  function send() {
    if (!text.trim()) return;
    sendText(conversationId, text);
    setText('');
  }

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: t.chatBg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Header
        title={title}
        subtitle={subtitle}
        subtitleColor={presence === 'online' ? t.brand : undefined}
        onBack={onBack}
        left={<Avatar name={title} group={isGroup} size={38} />}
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
                {m.kind === 'voice' ? <VoiceBubble msg={m} mine={mine} /> : (
                  <Text style={{ fontSize: 16, color: mine ? t.mineText : t.text, fontStyle: m.encrypted ? 'italic' : 'normal' }}>
                    {m.encrypted ? '🔒 Encrypted message (open it in the web app)' : m.text}
                  </Text>
                )}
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
        <TextInput
          style={[styles.input, { color: t.text, borderColor: t.border, backgroundColor: t.bg }]}
          value={text}
          onChangeText={setText}
          placeholder="Message"
          placeholderTextColor={t.muted}
          multiline
        />
        <Pressable onPress={send} style={[styles.send, { backgroundColor: t.brand }]} accessibilityLabel="Send">
          <Text style={{ color: '#fff', fontSize: 18 }}>➤</Text>
        </Pressable>
      </View>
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
});
