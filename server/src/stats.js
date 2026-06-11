/**
 * Player stats, match history and leaderboards.
 */
import { db } from './db.js';

const MIN_GAMES_FOR_WINRATE = 10; // anti-abuse threshold (PRD §20.2)

export const stats = {
  forUser(userId) {
    const s = db.prepare('SELECT * FROM user_stats WHERE user_id = ?').get(userId) || {};
    return {
      games: s.games || 0,
      wins: s.wins || 0,
      losses: s.losses || 0,
      winRate: s.games ? Math.round((s.wins / s.games) * 100) : 0,
      curStreak: s.cur_streak || 0,
      bestStreak: s.best_streak || 0,
      aiGames: s.ai_games || 0,
      aiWins: s.ai_wins || 0,
    };
  },

  matchHistory(userId, limit = 20) {
    return db
      .prepare(
        `SELECT m.id, m.mode, m.ai_profile, m.created_at, m.ended_at, m.rounds_played,
                m.p1_id, m.p2_id, m.p1_score, m.p2_score,
                u1.name AS p1_name, u2.name AS p2_name
         FROM matches m
         LEFT JOIN users u1 ON u1.id = m.p1_id
         LEFT JOIN users u2 ON u2.id = m.p2_id
         WHERE (m.p1_id = ? OR m.p2_id = ?) AND m.status = 'ended'
         ORDER BY m.created_at DESC LIMIT ?`
      )
      .all(userId, userId, limit)
      .map((m) => {
        const youAreP1 = m.p1_id === userId;
        return {
          id: m.id,
          mode: m.mode,
          aiProfile: m.ai_profile,
          opponent: youAreP1 ? m.p2_name || m.p2_id : m.p1_name || m.p1_id,
          yourScore: youAreP1 ? m.p1_score : m.p2_score,
          theirScore: youAreP1 ? m.p2_score : m.p1_score,
          rounds: m.rounds_played,
          createdAt: m.created_at,
          endedAt: m.ended_at,
        };
      });
  },

  leaderboard(board = 'wins', limit = 20) {
    const base = `
      SELECT u.name, u.avatar, s.games, s.wins, s.losses, s.best_streak,
             CASE WHEN s.games > 0 THEN ROUND(100.0 * s.wins / s.games, 1) ELSE 0 END AS win_rate
      FROM user_stats s JOIN users u ON u.id = s.user_id
      WHERE u.banned = 0`;
    const queries = {
      wins: `${base} AND s.games > 0 ORDER BY s.wins DESC, win_rate DESC LIMIT ?`,
      streak: `${base} AND s.best_streak > 0 ORDER BY s.best_streak DESC, s.wins DESC LIMIT ?`,
      winrate: `${base} AND s.games >= ${MIN_GAMES_FOR_WINRATE} ORDER BY win_rate DESC, s.wins DESC LIMIT ?`,
      games: `${base} AND s.games > 0 ORDER BY s.games DESC LIMIT ?`,
    };
    const sql = queries[board] || queries.wins;
    return db.prepare(sql).all(limit).map((r, i) => ({
      rank: i + 1,
      name: r.name,
      avatar: r.avatar,
      games: r.games,
      wins: r.wins,
      bestStreak: r.best_streak,
      winRate: r.win_rate,
    }));
  },
};
