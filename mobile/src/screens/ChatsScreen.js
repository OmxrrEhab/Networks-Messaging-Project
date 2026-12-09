/** Chat list (pinned first, then newest) + "new chat" people picker. Long-press a chat to pin it. */

import { useState } from 'react';
import { View, Text, TextInput, FlatList, Pressable, Modal, Alert, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { setChatPinned } from '../connection';
import { useTheme } from '../theme';
import { useStore, conversationTitle, lastMessageOf, deliveryStatus } from '../store';
import { Avatar, Header, HeaderButton, Tick } from '../components';
import { shortTime } from '../format';
import { formatDuration } from '../voice';

export default function ChatsScreen({ onOpen, onNewChat, onNewGroup, onStats, onLogout, onLayout }) {
  const t = useTheme();
  const s = useStore();
  const [picking, setPicking] = useState(false);
  const [group, setGroup] = useState(false);
  const [name, setName] = useState('');
  const [members, setMembers] = useState([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const rows = [...s.conversations.values()]
    .map((conv) => ({ conv, last: lastMessageOf(conv.id), pinnedAt: s.pins.get(conv.id) || 0 }))
    .sort((a, b) => (b.pinnedAt - a.pinnedAt) || (b.last?.serverTime ?? b.last?.sentAt ?? b.conv.createdAt ?? 0) - (a.last?.serverTime ?? a.last?.sentAt ?? a.conv.createdAt ?? 0));

  const people = [...s.users.values()].filter((u) => u.id !== s.me?.id);

  function startPicker() {
    setGroup(false);
    setName('');
    setMembers([]);
    setError('');
    setPicking(true);
  }

  async function create(userId) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (group) await onNewGroup(name.trim(), members);
      else await onNewChat(userId);
      setPicking(false);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  function select(userId) {
    if (group) setMembers((selected) => selected.includes(userId)
      ? selected.filter((id) => id !== userId) : [...selected, userId]);
    else void create(userId);
  }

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
    <View style={{ flex: 1, backgroundColor: t.panel }} onLayout={onLayout}>
      <Header
        title="Chats"
        subtitle={s.me ? `as ${s.me.displayName}` : ''}
        right={<>
          <HeaderButton label="✏️" onPress={startPicker} accessibilityLabel="New chat" />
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
        <SafeAreaView style={{ flex: 1, backgroundColor: t.panel }}>
          <Header title={group ? 'New group' : 'New chat'} subtitle={group ? 'Pick at least two people' : 'Pick a person'}
            onBack={() => setPicking(false)} right={
              <Pressable style={styles.action} disabled={busy} onPress={() => { setGroup(!group); setError(''); }}>
                <Text style={{ color: t.brand }}>{group ? 'Private chat' : 'New group'}</Text>
              </Pressable>
            } />
          {group ? <TextInput style={[styles.groupName, { color: t.text, borderColor: t.border }]} value={name}
            onChangeText={setName} maxLength={50} placeholder="Group name" placeholderTextColor={t.muted} /> : null}
          {error ? <Text accessibilityLiveRegion="polite" style={[styles.action, { color: t.danger }]}>{error}</Text> : null}
          <FlatList
            data={people}
            keyboardShouldPersistTaps="handled"
            keyExtractor={(u) => u.id}
            ListEmptyComponent={<Text style={[styles.empty, { color: t.muted }]}>No other users yet</Text>}
            renderItem={({ item: u }) => (
              <Pressable style={styles.row} disabled={busy} onPress={() => select(u.id)}
                accessibilityRole={group ? 'checkbox' : 'button'} accessibilityState={group ? { checked: members.includes(u.id) } : undefined}>
                <Avatar name={u.displayName} size={40} />
                <View style={[styles.rowMain, { borderBottomColor: t.border }]}>
                  <Text style={[styles.rowTitle, { color: t.text }]}>{u.displayName}</Text>
                  <Text style={{ color: t.muted }}>@{u.username}{u.online ? ' · online' : ''}</Text>
                </View>
                {group ? <Text style={{ color: t.brand, fontSize: 20 }}>{members.includes(u.id) ? '☑' : '□'}</Text> : null}
              </Pressable>
            )}
          />
          {group ? <Pressable style={[styles.action, { opacity: busy || !name.trim() || members.length < 2 ? 0.5 : 1 }]}
            disabled={busy || !name.trim() || members.length < 2} onPress={() => create()}>
            <Text style={{ color: t.brand, fontWeight: '700', textAlign: 'center' }}>Create group</Text>
          </Pressable> : null}
        </SafeAreaView>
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
  action: { padding: 14 },
  groupName: { margin: 14, padding: 12, borderWidth: 1, borderRadius: 10, fontSize: 16 },
});
