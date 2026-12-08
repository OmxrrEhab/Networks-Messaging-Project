/** Chat list (pinned first, then newest) + "new chat" people picker. Long-press a chat to pin it. */

import { useState } from 'react';
import { View, Text, FlatList, Pressable, Modal, Alert, StyleSheet } from 'react-native';
import { setChatPinned } from '../connection';
import { useTheme } from '../theme';
import { useStore, conversationTitle, lastMessageOf, deliveryStatus } from '../store';
import { Avatar, Header, HeaderButton, Tick } from '../components';
import { shortTime } from '../format';
import { formatDuration } from '../voice';

export default function ChatsScreen({ onOpen, onNewChat, onStats, onLogout }) {
  const t = useTheme();
  const s = useStore();
  const [picking, setPicking] = useState(false);

  const rows = [...s.conversations.values()]
    .map((conv) => ({ conv, last: lastMessageOf(conv.id), pinnedAt: s.pins.get(conv.id) || 0 }))
    .sort((a, b) => (b.pinnedAt - a.pinnedAt) || (b.last?.serverTime ?? b.last?.sentAt ?? b.conv.createdAt ?? 0) - (a.last?.serverTime ?? a.last?.sentAt ?? a.conv.createdAt ?? 0));

  const people = [...s.users.values()].filter((u) => u.id !== s.me?.id);

  function pinMenu(conv, title) {
    const pinned = s.pins.has(conv.id);
    Alert.alert(title, pinned ? 'This chat is pinned to the top.' : 'Keep this chat at the top of the list (up to 3).', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: pinned ? 'Unpin chat' : '📌 Pin chat',
        onPress: async () => {
          const error = await setChatPinned(conv.id, !pinned);
          if (error) Alert.alert('Could not pin', error);
        },
      },
    ]);
  }

  return (
    <View style={{ flex: 1, backgroundColor: t.panel }}>
      <Header
        title="Chats"
        subtitle={s.me ? `as ${s.me.displayName}` : ''}
        right={<>
          <HeaderButton label="✏️" onPress={() => setPicking(true)} accessibilityLabel="New chat" />
          <HeaderButton label="📊" onPress={onStats} accessibilityLabel="Performance" />
          <HeaderButton label="🚪" onPress={onLogout} accessibilityLabel="Log out" />
        </>}
      />
      <FlatList
        data={rows}
        keyExtractor={(r) => r.conv.id}
        ListEmptyComponent={<Text style={[styles.empty, { color: t.muted }]}>No chats yet — tap ✏️ to start one</Text>}
        renderItem={({ item: { conv, last, pinnedAt } }) => {
          const title = conversationTitle(conv);
          const unread = s.unread.get(conv.id) || 0;
          const mine = last && last.senderId === s.me?.id;
          const preview = !last ? 'No messages yet'
            : last.kind === 'voice' ? `🎤 Voice message (${formatDuration(last.durationMs || 0)})`
            : last.encrypted ? '🔒 Encrypted message' : last.text;
          return (
            <Pressable onPress={() => onOpen(conv.id)} onLongPress={() => pinMenu(conv, title)}
              accessibilityLabel={pinnedAt ? `${title}, pinned` : title}
              accessibilityHint="Long-press to pin or unpin" style={({ pressed }) => [styles.row, pressed && { backgroundColor: t.bg }]}>
              <Avatar name={title} group={conv.type === 'group'} />
              <View style={[styles.rowMain, { borderBottomColor: t.border }]}>
                <View style={styles.rowTop}>
                  <Text numberOfLines={1} style={[styles.rowTitle, { color: t.text }]}>{title}</Text>
                  <Text style={{ fontSize: 12, color: t.muted }}>{shortTime(last?.serverTime ?? last?.sentAt)}</Text>
                </View>
                <View style={styles.rowTop}>
                  <View style={{ flexDirection: 'row', flex: 1, alignItems: 'center', gap: 4 }}>
                    {mine ? <Tick status={deliveryStatus(last)} /> : null}
                    <Text numberOfLines={1} style={{ flex: 1, color: t.muted }}>{preview}</Text>
                  </View>
                  {pinnedAt ? <Text style={{ fontSize: 12 }}>📌</Text> : null}
                  {unread ? <View style={[styles.badge, { backgroundColor: t.brand }]}><Text style={styles.badgeText}>{unread > 99 ? '99+' : unread}</Text></View> : null}
                </View>
              </View>
            </Pressable>
          );
        }}
      />

      <Modal visible={picking} animationType="slide" onRequestClose={() => setPicking(false)}>
        <View style={{ flex: 1, backgroundColor: t.panel }}>
          <Header title="New chat" subtitle="Pick a person" onBack={() => setPicking(false)} />
          <FlatList
            data={people}
            keyExtractor={(u) => u.id}
            ListEmptyComponent={<Text style={[styles.empty, { color: t.muted }]}>No other users yet</Text>}
            renderItem={({ item: u }) => (
              <Pressable style={styles.row} onPress={() => { setPicking(false); onNewChat(u.id); }}>
                <Avatar name={u.displayName} size={40} />
                <View style={[styles.rowMain, { borderBottomColor: t.border }]}>
                  <Text style={[styles.rowTitle, { color: t.text }]}>{u.displayName}</Text>
                  <Text style={{ color: t.muted }}>@{u.username}{u.online ? ' · online' : ''}</Text>
                </View>
              </Pressable>
            )}
          />
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 8 },
  rowMain: { flex: 1, minWidth: 0, borderBottomWidth: StyleSheet.hairlineWidth, paddingBottom: 10, gap: 2 },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  rowTitle: { flex: 1, fontSize: 16, fontWeight: '600' },
  badge: { borderRadius: 999, minWidth: 20, paddingHorizontal: 6, alignItems: 'center' },
  badgeText: { color: '#fff', fontSize: 12, fontWeight: '700' },
  empty: { textAlign: 'center', padding: 40 },
});
