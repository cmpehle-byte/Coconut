import { create } from 'zustand';
import type {
  AIProfile, ChatToast, MatchEndInfo, MatchSnapshot, TokenPack, User, UserStats,
} from '../types';

export type Screen = 'loading' | 'menu' | 'game';
export type Modal =
  | null
  | 'buy'
  | 'settings'
  | 'help'
  | 'leaderboard'
  | 'profile'
  | 'aiSetup'
  | 'joinRoom'
  | 'insufficient';

export interface Settings {
  master: number;
  music: number;
  sfx: number;
  muted: boolean;
  quality: 'high' | 'low';
}

const storedSettings = ((): Settings => {
  try {
    const raw = localStorage.getItem('coco.settings');
    if (raw) return { ...defaultSettings(), ...JSON.parse(raw) };
  } catch {}
  return defaultSettings();
})();

function defaultSettings(): Settings {
  const smallScreen = typeof window !== 'undefined' && window.innerWidth < 768;
  return { master: 0.8, music: 0.55, sfx: 0.9, muted: false, quality: smallScreen ? 'low' : 'high' };
}

interface State {
  screen: Screen;
  connected: boolean;
  connFailed: boolean;
  user: User | null;
  stats: UserStats | null;
  aiProfiles: AIProfile[];
  aiDifficulties: string[];
  avatars: string[];
  bonusReadyAt: number;
  match: MatchSnapshot | null;
  lastEvent: string | null;
  matchEnd: MatchEndInfo | null;
  modal: Modal;
  toasts: ChatToast[];
  errorToast: string | null;
  queueing: boolean;
  room: { code: string; link: string } | null;
  pendingRoomCode: string | null;
  packs: TokenPack[];
  packsProvider: string;
  settings: Settings;

  set: (partial: Partial<State>) => void;
  setSettings: (s: Partial<Settings>) => void;
  pushToast: (t: Omit<ChatToast, 'id'>) => void;
  removeToast: (id: number) => void;
  showError: (message: string) => void;
  applyMatch: (match: MatchSnapshot, event: string | null) => void;
  updateBalance: (balance: number) => void;
}

let toastSeq = 1;

export const useStore = create<State>((set, get) => ({
  screen: 'loading',
  connected: false,
  connFailed: false,
  user: null,
  stats: null,
  aiProfiles: [],
  aiDifficulties: ['easy', 'normal', 'hard'],
  avatars: [],
  bonusReadyAt: 0,
  match: null,
  lastEvent: null,
  matchEnd: null,
  modal: null,
  toasts: [],
  errorToast: null,
  queueing: false,
  room: null,
  pendingRoomCode: null,
  packs: [],
  packsProvider: 'mock',
  settings: storedSettings,

  set: (partial) => set(partial),

  setSettings: (s) => {
    const settings = { ...get().settings, ...s };
    localStorage.setItem('coco.settings', JSON.stringify(settings));
    set({ settings });
  },

  pushToast: (t) => {
    const toast = { ...t, id: toastSeq++ };
    set({ toasts: [...get().toasts.slice(-3), toast] });
    setTimeout(() => get().removeToast(toast.id), 6000);
  },

  removeToast: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),

  showError: (message) => {
    set({ errorToast: message });
    setTimeout(() => {
      if (get().errorToast === message) set({ errorToast: null });
    }, 4000);
  },

  applyMatch: (match, event) => {
    const me = match.players.find((p) => p.seat === match.yourSeat);
    set({
      match,
      lastEvent: event,
      screen: 'game',
      queueing: false,
      room: null,
      matchEnd: null,
      ...(me && get().user ? { user: { ...get().user!, balance: me.balance } } : {}),
    });
  },

  updateBalance: (balance) => {
    const user = get().user;
    if (user) set({ user: { ...user, balance } });
  },
}));
