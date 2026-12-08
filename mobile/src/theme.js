/**
 * theme.js — the same two palettes as the web app (client/css/styles.css):
 * light = "Ocean calm", dark = "Midnight". Follows the phone's dark-mode setting.
 */

import { useColorScheme } from 'react-native';

export const themes = {
  light: {
    name: 'light',
    brand: '#2563eb',
    brandSoft: '#dbeafe',
    bg: '#f1f5f9',
    panel: '#ffffff',
    chatBg: '#ffffff',
    text: '#0f172a',
    muted: '#64748b',
    border: '#e2e8f0',
    mine: '#2563eb',
    mineText: '#ffffff',
    theirs: '#f1f5f9',
    ok: '#14b8a6',
    warn: '#d97706',
    danger: '#dc2626',
    tickRead: '#2563eb',
    tickReadMine: '#7ee7ff',
  },
  dark: {
    name: 'dark',
    brand: '#7c5cff',
    brandSoft: '#2a2546',
    bg: '#0f1115',
    panel: '#16191f',
    chatBg: '#0f1115',
    text: '#e6e8ee',
    muted: '#9aa1b2',
    border: '#2a2f3a',
    mine: '#7c5cff',
    mineText: '#ffffff',
    theirs: '#22262f',
    ok: '#22d3a5',
    warn: '#f59e0b',
    danger: '#f87171',
    tickRead: '#4fc3ff',
    tickReadMine: '#8be9ff',
  },
};

export function useTheme() {
  return useColorScheme() === 'dark' ? themes.dark : themes.light;
}
