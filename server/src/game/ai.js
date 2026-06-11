/**
 * AI opponents.
 *
 * Fairness rule (PRD §10.6): the AI never receives information a human player
 * would not have. When guessing, it sees only the opponent's *historical*
 * behaviour — never the current hidden index. The engine enforces this by what
 * it passes in.
 *
 * Difficulty:
 *   easy   – random guesses, predictable hiding patterns
 *   normal – mild behavioural weighting
 *   hard   – frequency + transition analysis of the human's history
 */
import crypto from 'node:crypto';

export const AI_PROFILES = {
  lao: {
    id: 'lao',
    name: 'Master Lao',
    avatar: '🧙',
    tagline: 'Calm. Wise. Unreadable.',
    thinkMsHide: [2000, 4500],
    thinkMsGuess: [2500, 6000],
    lines: {
      matchStart: ['The coconuts know no haste.', 'Sit. Breathe. Let us begin.'],
      aiHides: ['Watch closely… or do not. It changes nothing.', 'The orb rests where it wishes.'],
      aiWins: ['As the river flows, so the tokens return to me.', 'Patience rewards the still hand.'],
      aiLoses: ['Hm. The student surpasses the lesson… for now.', 'Even mountains erode.'],
      playerStreak: ['Your fire burns bright. Fires burn out.'],
    },
  },
  lotus: {
    id: 'lotus',
    name: 'The Red Lotus Gambler',
    avatar: '🎴',
    tagline: 'Theatrical. Confident. Dangerous.',
    thinkMsHide: [1200, 3000],
    thinkMsGuess: [1500, 4000],
    lines: {
      matchStart: ['Ah, fresh tokens! Let the show begin!', 'I never lose twice. Remember that.'],
      aiHides: ['Eyes on the shells, darling. Not that it will help.', 'A magician never reveals… anything.'],
      aiWins: ['HA! The house of Lotus always collects!', 'Was there ever any doubt? No. There was not.'],
      aiLoses: ['Impossible! The lanterns distracted me.', 'A warm-up. Nothing more.'],
      playerStreak: ['Careful now — luck is a loan, not a gift.'],
    },
  },
  jade: {
    id: 'jade',
    name: 'Jade Fox',
    avatar: '🦊',
    tagline: 'Playful. Mischievous. Sly.',
    thinkMsHide: [800, 2500],
    thinkMsGuess: [1000, 3500],
    lines: {
      matchStart: ['Ooooh, a new friend to tease~', 'Try to keep up, cutie.'],
      aiHides: ['Hidden it! Or have I? Hee hee.', 'Left? Right? Middle? Yes.'],
      aiWins: ['Too slow, too slow~', 'My tokens now! Shiny shiny.'],
      aiLoses: ['Hmph! Beginner’s luck. Obviously.', 'You peeked! …You didn’t? Oh.'],
      playerStreak: ['Streaky streaky! Foxes love streaks. To break them.'],
    },
  },
  panda: {
    id: 'panda',
    name: 'Iron Panda',
    avatar: '🐼',
    tagline: 'Humorous. Expressive. Surprisingly sharp.',
    thinkMsHide: [1500, 3500],
    thinkMsGuess: [2000, 5000],
    lines: {
      matchStart: ['I was eating. This better be worth it.', 'Iron Panda accepts your challenge! *crunch*'],
      aiHides: ['It’s under the… nope, not telling.', 'Hidden with PANDA PRECISION.'],
      aiWins: ['Snack money! Thank you very much.', 'Boom! Panda power!'],
      aiLoses: ['WHAT. Rematch. Right now.', 'I let you win. For morale. Yours.'],
      playerStreak: ['Okay okay, you’re good. I’m better. Probably.'],
    },
  },
};

export const AI_DIFFICULTIES = ['easy', 'normal', 'hard'];

const rand = (n) => crypto.randomInt(n);
const randRange = ([a, b]) => a + rand(Math.max(1, b - a));
const pickLine = (arr) => arr[rand(arr.length)];

export function aiLine(profileId, kind) {
  const p = AI_PROFILES[profileId];
  const lines = p?.lines?.[kind];
  return lines ? pickLine(lines) : null;
}

export function aiThinkTime(profileId, action) {
  const p = AI_PROFILES[profileId] || AI_PROFILES.lao;
  return randRange(action === 'hide' ? p.thinkMsHide : p.thinkMsGuess);
}

/** Softmax-sample an index from weights, with temperature for unpredictability. */
function softmaxPick(weights, temperature) {
  const max = Math.max(...weights);
  const exps = weights.map((w) => Math.exp((w - max) / temperature));
  const sum = exps.reduce((a, b) => a + b, 0);
  let r = (rand(1_000_000) / 1_000_000) * sum;
  for (let i = 0; i < exps.length; i++) {
    r -= exps[i];
    if (r <= 0) return i;
  }
  return exps.length - 1;
}

/**
 * Build a probability estimate of where the opponent hid the ball, from their
 * visible history only.
 *
 * @param {object} history
 *   history.opponentHides   – indexes the opponent chose when hiding (oldest→newest)
 *   history.opponentResults – per opponent-hiding round: true if opponent (hider) won
 */
function estimateHideDistribution(history) {
  const weights = [1, 1, 1];
  const hides = history.opponentHides;
  // Recency-weighted frequency: people repeat favourite spots.
  hides.forEach((idx, i) => {
    const recency = (i + 1) / hides.length;
    weights[idx] += 1.4 * recency;
  });
  // Transition model: tendency to repeat after a winning hide, switch after a losing one.
  if (hides.length >= 1) {
    const last = hides[hides.length - 1];
    const lastWon = history.opponentResults[history.opponentResults.length - 1];
    if (lastWon === true) {
      weights[last] += 1.2; // winners repeat
    } else if (lastWon === false) {
      for (let i = 0; i < 3; i++) if (i !== last) weights[i] += 0.7; // losers switch
    }
  }
  return weights;
}

/** AI guesses a coconut. Never sees the actual hidden index. */
export function aiGuess(difficulty, history) {
  if (difficulty === 'easy' || history.opponentHides.length === 0) {
    return rand(3);
  }
  const weights = estimateHideDistribution(history);
  // normal: high temperature ≈ mild weighting; hard: low temperature ≈ exploit patterns.
  return softmaxPick(weights, difficulty === 'hard' ? 0.8 : 2.5);
}

/**
 * AI hides the ball.
 * @param {object} history
 *   history.opponentGuesses – indexes the opponent chose when guessing
 *   history.myHides         – indexes the AI previously hid at
 */
export function aiHide(difficulty, history) {
  if (difficulty === 'easy') {
    // Obvious patterns: strong middle bias, repeats its previous spot often.
    const last = history.myHides[history.myHides.length - 1];
    const weights = [1, 2.2, 1];
    if (last !== undefined) weights[last] += 2.0;
    return softmaxPick(weights, 1);
  }
  if (difficulty === 'normal') {
    // Mostly random with anti-repeat so it does not look robotic.
    const last = history.myHides[history.myHides.length - 1];
    const weights = [1, 1, 1];
    if (last !== undefined) weights[last] -= 0.5;
    return softmaxPick(weights, 1.5);
  }
  // hard: hide where the opponent is statistically least likely to guess.
  const weights = [1, 1, 1];
  const guesses = history.opponentGuesses;
  guesses.forEach((idx, i) => {
    const recency = (i + 1) / guesses.length;
    weights[idx] -= 1.3 * recency;
  });
  // Occasional deliberate repeat to stay unpredictable.
  if (rand(10) < 2 && history.myHides.length) {
    return history.myHides[history.myHides.length - 1];
  }
  return softmaxPick(weights, 0.9);
}
