/**
 * App.js — the native app's root: remembers the login, picks the screen,
 * and starts/stops the WebSocket connection.
 *
 * Screens: login → chats → chat / stats   (Android back button goes back one step)
 */

import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, BackHandler, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { api, configure, getBaseUrl, getToken } from './src/api';
import { startConnection, stopConnection } from './src/connection';
import { loadMetrics, recordStartup } from './src/metrics';
import { state, useStore, notify, openConversation, upsertConversation, clearAll } from './src/store';
import { useTheme } from './src/theme';
import { ConnectionBar } from './src/components';
import LoginScreen from './src/screens/LoginScreen';
import ChatsScreen from './src/screens/ChatsScreen';
import ChatScreen from './src/screens/ChatScreen';
import StatsScreen from './src/screens/StatsScreen';

const LEGACY_SESSION_KEY = 'session_v1';
const SESSION_KEY = 'session_v2';
const SERVER_KEY = 'server_address_v2';
let startupRecorded = false;

export default function App() {
  const t = useTheme();
  const s = useStore();
  const [screen, setScreen] = useState('boot'); // boot | login | chats | chat | stats
  const [savedServer, setSavedServer] = useState('');
  const [sessionNotice, setSessionNotice] = useState('');
  const [canResume, setCanResume] = useState(false);
  const ending = useRef(false);
  const startupPending = useRef(false);

  /* ---------- open with the saved login (if any) ---------- */
  useEffect(() => {
    let cancelled = false;
    void loadMetrics().then(() => {
      if (!cancelled) return resume({ fromSavedLogin: true, cancelled: () => cancelled });
    });
    return () => { cancelled = true; stopConnection(); };
  }, []);

  async function resume({ fromSavedLogin = false, cancelled = () => false } = {}) {
    let token;
    try {
      const legacy = JSON.parse(await AsyncStorage.getItem(LEGACY_SESSION_KEY));
      const saved = JSON.parse(await SecureStore.getItemAsync(SESSION_KEY));
      const server = saved?.server || await AsyncStorage.getItem(SERVER_KEY) || legacy?.server || '';
      token = saved?.token || legacy?.token;
      if (cancelled()) return;
      setSavedServer(server);
      if (!token) return setScreen('login');
      configure({ server, authToken: token });
      const user = await api.me();
      if (cancelled()) return;
      if (!saved) await persistSession();
      await enter(user, { fromSavedLogin, cancelled });
      setCanResume(false);
    } catch (error) {
      if (cancelled()) return;
      configure({ authToken: null });
      if (error.status === 401) {
        await removeSavedSession().catch(() => {});
        setSessionNotice('Your session expired. Log in again.');
      } else {
        setSessionNotice(error.message);
      }
      setCanResume(Boolean(token && error.status !== 401));
      setScreen('login');
    }
  }

  async function enter(user, { fromSavedLogin = false, cancelled = () => false } = {}) {
    const conversations = await api.conversations();
    if (cancelled()) return;
    state.me = user;
    conversations.forEach(upsertConversation);
    notify();
    startupPending.current = fromSavedLogin;
    setScreen('chats');
    void startConnection(() => endSession('Your session expired. Log in again.'));
  }

  function onChatsLayout() {
    if (startupPending.current && !startupRecorded) {
      startupRecorded = true;
      startupPending.current = false;
      recordStartup(performance.now() - global.__APP_START__);
    }
  }

  async function persistSession() {
    const server = getBaseUrl();
    await AsyncStorage.setItem(SERVER_KEY, server);
    await SecureStore.setItemAsync(SESSION_KEY, JSON.stringify({ server, token: getToken() }));
    await AsyncStorage.removeItem(LEGACY_SESSION_KEY);
  }

  function removeSavedSession() {
    return Promise.all([SecureStore.deleteItemAsync(SESSION_KEY), AsyncStorage.removeItem(LEGACY_SESSION_KEY)]);
  }

  async function login({ mode, server, username, password, displayName }) {
    configure({ server, authToken: null });
    const { user, token } = mode === 'login'
      ? await api.login(username, password)
      : await api.register(username, password, displayName);
    if (!token) throw new Error('The server did not return a native session token.');
    configure({ authToken: token });
    await persistSession();
    setSavedServer(getBaseUrl());
    setSessionNotice('');
    setCanResume(false);
    await enter(user);
  }

  async function endSession(notice = '') {
    if (ending.current) return;
    ending.current = true;
    stopConnection();
    clearAll();
    configure({ authToken: null });
    try {
      await removeSavedSession();
    } catch {
      notice += ' The device could not clear the saved session.';
    }
    setSessionNotice(notice);
    setCanResume(false);
    setScreen('login');
    ending.current = false;
  }

  function logout() {
    const request = api.logout();
    void endSession();
    request.catch((error) => {
      if (error.status !== 401 && !state.me) setSessionNotice('Signed out on this phone. The server could not confirm revocation.');
    });
  }

  function openChat(id) {
    openConversation(id);
    setScreen('chat');
  }

  async function openCreated(request) {
    const user = state.me;
    const conv = await request;
    if (state.me !== user) return;
    upsertConversation(conv);
    openChat(conv.id);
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
  else if (screen === 'login') body = <LoginScreen initialServer={savedServer} notice={sessionNotice} onSubmit={login}
    onResume={canResume ? () => resume() : null} />;
  else if (screen === 'chat' && s.activeConversationId) body = <ChatScreen key={s.activeConversationId} conversationId={s.activeConversationId} onBack={back} />;
  else if (screen === 'stats') body = <StatsScreen onBack={back} />;
  else body = <ChatsScreen onOpen={openChat} onNewChat={(userId) => openCreated(api.createPrivate(userId))}
    onNewGroup={(name, members) => openCreated(api.createGroup(name, members))}
    onStats={() => setScreen('stats')} onLogout={logout} onLayout={onChatsLayout} />;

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
