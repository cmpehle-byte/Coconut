// Shared shapes mirrored from the server protocol.

export type Phase =
  | 'created'
  | 'intro'
  | 'hiding'
  | 'shuffle'
  | 'guessing'
  | 'reveal'
  | 'intermission'
  | 'ended';

export interface MatchPlayer {
  id: string;
  seat: number;
  name: string;
  avatar: string;
  isAI: boolean;
  aiProfile: string | null;
  difficulty: string | null;
  connected: boolean;
  score: number;
  streak: number;
  balance: number;
}

export interface RevealInfo {
  roundNo: number;
  result: 'correct' | 'wrong' | 'timeout';
  guessIndex: number | null;
  hiddenIndex: number;
  winnerId: string;
  winnerSeat: number;
  pot: number;
  nonce: string;
  commit: string;
  streak: number;
}

export interface MatchSnapshot {
  id: string;
  mode: 'ai' | 'private' | 'public';
  phase: Phase;
  phaseEndsAt: number;
  serverNow: number;
  roundNo: number;
  stake: number;
  pot: number;
  hiderSeat: number;
  yourSeat: number;
  yourRole: 'hider' | 'guesser' | 'spectator';
  commit: string | null;
  shuffle: { seed: number; pattern: number; durationMs: number } | null;
  hiddenIndex: number | null;
  guessIndex: number | null;
  reveal: RevealInfo | null;
  players: MatchPlayer[];
}

export interface User {
  id: string;
  name: string;
  avatar: string;
  balance: number;
  isGuest: boolean;
  email: string | null;
}

export interface UserStats {
  games: number;
  wins: number;
  losses: number;
  winRate: number;
  curStreak: number;
  bestStreak: number;
  aiGames: number;
  aiWins: number;
}

export interface AIProfile {
  id: string;
  name: string;
  avatar: string;
  tagline: string;
}

export interface TokenPack {
  id: string;
  name: string;
  priceCents: number;
  currency: string;
  tokens: number;
  bonus: number;
  badge?: string;
}

export interface ChatToast {
  id: number;
  from: string;
  name: string;
  avatar: string;
  line: string;
}

export interface MatchEndInfo {
  reason: string;
  match: MatchSnapshot;
  yourBalance: number;
}
