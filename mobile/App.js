/**
 * App.js — the native app's root: remembers the login, picks the screen,
 * and starts/stops the WebSocket connection.
 *
 * Screens: login → chats → chat / stats   (Android back button goes back one step)
 */

import { useEffect, useState } from 'react';
import { ActivityIndicator, BackHandler, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { api, configure } from './src/api';
import { startConnection, stopConnection } from './src/connection';
import { loadMetrics, recordStartup } from './src/metrics';
import { state, useStore, notify, openConversation, upsertConversation, clearAll } from './src/store';
import { useTheme } from './src/theme';
import { ConnectionBar } from './src/components';
import LoginScreen from './src/screens/LoginScreen';
import ChatsScreen from './src/screens/ChatsScreen';
import ChatScreen from './src/screens/ChatScreen';
import StatsScreen from './src/screens/StatsScreen';

const SESSION_KEY = 'session_v1'; // { server, token }
let startupRecorded = false;

export default function App() {
  const t = useTheme();
  const s = useStore();
  const [screen, setScreen] = useState('boot'); // boot | login | chats | chat | stats
  const [savedServer, setSavedServer] = useState('');

  /* ---------- open with the saved login (if any) ---------- */
  useEffect(() => {
    (async () => {
      await loadMetrics();
      let saved = null;
      try {
        saved = JSON.parse(await AsyncStorage.getItem(SESSION_KEY));
      } catch { /* nothing saved */ }
      setSavedServer(saved?.server || '');
      if (!saved?.token) return setScreen('login');
      configure({ server: saved.server, authToken: saved.token });
      try {
        await enter(await api.me(), { fromSavedLogin: true });
      } catch {
        setScreen('login'); // token no longer valid, or server not reachable
      }
    })();
  }, []);

  async function enter(user, { fromSavedLogin = false } = {}) {
    state.me = user;
    notify();
    try {
      (await api.conversations()).forEach(upsertConversation);
    } catch { /* the connection syncs again when it is online */ }
    setScreen('chats');
    startConnection();
    if (fromSavedLogin && !startupRecorded) {
      // from our JS starting (src/startTime.js) to the chat list being ready.
      // Only when opened with a saved login, so time spent typing a password doesn't count.
      startupRecorded = true;
      recordStartup(performance.now() - global.__APP_START__);
    }
  }

  async function login({ mode, server, username, password, displayName }) {
    configure({ server });
    const { user, token } = mode === 'login'
      ? await api.login(username, password)
      : await api.register(username, password, displayName);
    configure({ authToken: token });
    await AsyncStorage.setItem(SESSION_KEY, JSON.stringify({ server, token }));
    setSavedServer(server);
    await enter(user);
  }

  async function logout() {
    api.logout();
    stopConnection();
    clearAll();
    configure({ authToken: null });
    await AsyncStorage.setItem(SESSION_KEY, JSON.stringify({ server: savedServer, token: null }));
    setScreen('login');
  }

  function openChat(id) {
    openConversation(id);
    setScreen('chat');
  }

  async function newChat(userId) {
    try {
      const conv = await api.createPrivate(userId);
      upsertConversation(conv);
      openChat(conv.id);
    } catch { /* stay on the list */ }
  }

  function back() {
    if (screen === 'chat' || screen === 'stats') {
      openConversation(null);
      setScreen('chats');
      return true;
    }
    return false; // let Android close the app
  }

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', back);
    return () => sub.remove();
  }, [screen]);

  let body;
  if (screen === 'boot') body = <View style={{ flex: 1, justifyContent: 'center' }}><ActivityIndicator color={t.brand} /></View>;
  else if (screen === 'login') body = <LoginScreen initialServer={savedServer} onSubmit={login} />;
  else if (screen === 'chat' && s.activeConversationId) body = <ChatScreen conversationId={s.activeConversationId} onBack={back} />;
  else if (screen === 'stats') body = <StatsScreen onBack={back} />;
  else body = <ChatsScreen onOpen={openChat} onNewChat={newChat} onStats={() => setScreen('stats')} onLogout={logout} />;

  return (
    <SafeAreaProvider>
      <SafeAreaView style={{ flex: 1, backgroundColor: t.panel }} edges={['top', 'bottom']}>
        <StatusBar style={t.name === 'dark' ? 'light' : 'dark'} />
        {screen !== 'login' && screen !== 'boot' ? <ConnectionBar status={s.connection} waiting={s.outboxCount} /> : null}
        {body}
      </SafeAreaView>
    </SafeAreaProvider>
  );
}
