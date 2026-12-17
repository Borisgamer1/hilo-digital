// Bot players. They only read public information (the TV view): revealed
// cards, the public pending card, the discard top, piles and HILO lines. They
// never look at their own face-down cards or the draw pile, and they only send
// legal engine actions. Their play is solid but not perfect, with a small
// chance of a weaker move (kart-style COM).

import { Card, Rng } from './cards';
import {
  EngineError,
  GRID_SIZE,
  GameAction,
  GameState,
  HILO_LINES,
  HiloDirection,
  applyAction,
  compactGrid,
  findPlayer,
  initialRevealedCount,
} from './engine';
import { CellView, GameView, PlayerView, getTvView } from './views';

export type BotDecisionKind = 'reveal' | 'hilo' | 'first' | 'second';

export interface BotDecision {
  playerId: string;
  kind: BotDecisionKind;
}

export type BotStepResult = { ok: true; action: GameAction } | EngineError;

/** Chance that a bot skips the best move for a weaker one. */
export const BOT_MISTAKE_RATE = 0.14;

/** Expected value of a face-down card (values -1..11). */
const AVG_CARD = 5;

const LINES_BY_CELL: number[][][] = (function () {
  const out: number[][][] = [];
  let i = 0;
  for (i = 0; i < GRID_SIZE; i++) out.push([]);
  let l = 0;
  for (l = 0; l < HILO_LINES.length; l++) {
    const line = HILO_LINES[l];
    let k = 0;
    for (k = 0; k < 3; k++) out[line[k]].push(line);
  }
  return out;
})();

/** The next bot that has to act, or null when it is a human's turn / phase. */
export function nextBotDecision(state: GameState): BotDecision | null {
  if (state.phase === 'reveal2') {
    let i = 0;
    for (i = 0; i < state.players.length; i++) {
      const p = state.players[i];
      if (p.isBot && initialRevealedCount(p) === 0) return { playerId: p.id, kind: 'reveal' };
    }
    return null;
  }
  if (state.phase !== 'playing') return null;
  const cur = findPlayer(state, state.currentPlayerId);
  if (!cur || !cur.isBot) return null;
  if (state.pendingHilo && state.pendingHilo.playerId === cur.id) return { playerId: cur.id, kind: 'hilo' };
  if (state.pending && state.pending.playerId === cur.id) return { playerId: cur.id, kind: 'second' };
  return { playerId: cur.id, kind: 'first' };
}

/** True when putting a card of `color` into `index` completes a public HILO line. */
function completesLine(grid: CellView[], index: number, color: string, ignore?: number): boolean {
  const lines = LINES_BY_CELL[index];
  let l = 0;
  for (l = 0; l < lines.length; l++) {
    const line = lines[l];
    let ok = true;
    let k = 0;
    for (k = 0; k < 3; k++) {
      const idx = line[k];
      if (idx === index || idx === ignore) continue;
      const cell = grid[idx];
      if (!cell || cell.state !== 'open' || !cell.card || cell.card.color !== color) {
        ok = false;
        break;
      }
    }
    if (ok) return true;
  }
  return false;
}

function openCards(p: PlayerView): { index: number; card: Card }[] {
  const out: { index: number; card: Card }[] = [];
  let i = 0;
  for (i = 0; i < GRID_SIZE; i++) {
    const cell = p.grid[i];
    if (cell && cell.state === 'open' && cell.card) out.push({ index: i, card: cell.card });
  }
  return out;
}

function chooseReveal(bot: PlayerView, rng: Rng): number[] | null {
  const hidden: number[] = [];
  let i = 0;
  for (i = 0; i < GRID_SIZE; i++) {
    const cell = bot.grid[i];
    if (cell && cell.state === 'hidden') hidden.push(i);
  }
  if (hidden.length < 2) return null;
  const a = Math.floor(rng() * hidden.length) % hidden.length;
  const first = hidden[a];
  hidden.splice(a, 1);
  const b = Math.floor(rng() * hidden.length) % hidden.length;
  return [first, hidden[b]];
}

function chooseFirst(view: GameView, bot: PlayerView, playerId: string, rng: Rng): GameAction | null {
  const top = view.discardTop;
  const hasDraw = view.drawCount > 0;
  if (!top) return hasDraw ? { type: 'draw', playerId: playerId } : null;
  if (!hasDraw) return { type: 'takeDiscard', playerId: playerId };

  const open = openCards(bot);
  let maxOpen = -Infinity;
  let i = 0;
  for (i = 0; i < open.length; i++) if (open[i].card.value > maxOpen) maxOpen = open[i].card.value;
  const gain = open.length > 0 ? maxOpen - top.value : AVG_CARD - top.value;
  let hiloTake = false;
  for (i = 0; i < GRID_SIZE; i++) {
    const cell = bot.grid[i];
    if (!cell || cell.state === 'empty') continue;
    if (completesLine(bot.grid, i, top.color)) {
      hiloTake = true;
      break;
    }
  }
  const goodTake = hiloTake || (open.length > 0 ? (gain >= 2 || (top.value <= 1 && gain >= 1)) : top.value <= 3);

  let take = goodTake;
  const roll = rng();
  if (goodTake && roll < BOT_MISTAKE_RATE) {
    take = false; // missed the good discard
  } else if (!goodTake && roll < BOT_MISTAKE_RATE * 0.6) {
    const ceiling = open.length > 0 ? maxOpen + 2 : AVG_CARD + 1;
    if (top.value <= ceiling && top.value <= 6) take = true; // settles for a mediocre discard
  }
  return take ? { type: 'takeDiscard', playerId: playerId } : { type: 'draw', playerId: playerId };
}

interface Candidate {
  action: GameAction;
  score: number;
}

function chooseSecond(view: GameView, bot: PlayerView, playerId: string, rng: Rng): GameAction | null {
  const pending = view.pending;
  if (!pending || !pending.card) return null;
  const held = pending.card;
  const cands: Candidate[] = [];
  let i = 0;

  for (i = 0; i < GRID_SIZE; i++) {
    const cell = bot.grid[i];
    if (!cell || cell.state === 'empty') continue;
    const oldValue = cell.state === 'open' && cell.card ? cell.card.value : AVG_CARD;
    let score = oldValue - held.value;
    if (completesLine(bot.grid, i, held.color)) score += 9;
    cands.push({ action: { type: 'swap', playerId: playerId, index: i }, score: score });
  }

  if (pending.source === 'draw') {
    for (i = 0; i < GRID_SIZE; i++) {
      const cell = bot.grid[i];
      if (cell && cell.state === 'hidden') {
        // Keep the layout, send the drawn card away, uncover one card.
        cands.push({ action: { type: 'discardReveal', playerId: playerId, index: i }, score: 0.2 });
      }
    }
  }
  if (cands.length === 0) return null;

  // Shuffle first so equal scores pick different cells, then sort by score.
  for (i = cands.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1)) % (i + 1);
    const tmp = cands[i];
    cands[i] = cands[j];
    cands[j] = tmp;
  }
  cands.sort(function (a, b) { return b.score - a.score; });

  let pick = 0;
  if (cands.length > 1 && rng() < BOT_MISTAKE_RATE) {
    const spread = Math.min(cands.length - 1, 6);
    pick = 1 + Math.floor(rng() * spread) % spread;
  }
  return cands[pick].action;
}

function hiloPotential(bot: PlayerView, direction: HiloDirection): number {
  const grid: (Card | null)[] = [];
  const revealed: boolean[] = [];
  let i = 0;
  for (i = 0; i < GRID_SIZE; i++) {
    const cell = bot.grid[i];
    if (!cell || cell.state === 'empty') {
      grid.push(null);
      revealed.push(false);
    } else if (cell.state === 'open' && cell.card) {
      grid.push(cell.card);
      revealed.push(true);
    } else {
      // Occupied but unknown: only its position matters for sliding.
      grid.push({ id: 'unknown', color: 'red', value: 0 });
      revealed.push(false);
    }
  }
  const comp = compactGrid(grid, revealed, direction);
  let score = 0;
  let l = 0;
  for (l = 0; l < HILO_LINES.length; l++) {
    const line = HILO_LINES[l];
    const counts: { [color: string]: number } = {};
    let occupied = true;
    let k = 0;
    for (k = 0; k < 3; k++) {
      const idx = line[k];
      if (!comp.grid[idx]) {
        occupied = false;
        break;
      }
      if (comp.revealed[idx]) {
        const color = (comp.grid[idx] as Card).color;
        counts[color] = (counts[color] || 0) + 1;
      }
    }
    if (!occupied) continue;
    let best = 0;
    let key = '';
    for (key in counts) {
      if (Object.prototype.hasOwnProperty.call(counts, key) && counts[key] > best) best = counts[key];
    }
    if (best >= 2) score += best;
  }
  return score;
}

function chooseHiloDirection(bot: PlayerView, rng: Rng): HiloDirection {
  const vertical = hiloPotential(bot, 'vertical');
  const horizontal = hiloPotential(bot, 'horizontal');
  let dir: HiloDirection;
  if (vertical > horizontal) dir = 'vertical';
  else if (horizontal > vertical) dir = 'horizontal';
  else dir = rng() < 0.5 ? 'vertical' : 'horizontal';
  if (rng() < BOT_MISTAKE_RATE) dir = dir === 'vertical' ? 'horizontal' : 'vertical';
  return dir;
}

/** Chooses the next legal action for a bot from public information only. */
export function botActionFor(state: GameState, decision: BotDecision, rng?: Rng): GameAction | null {
  const rand = rng || Math.random;
  const view = getTvView(state);
  const bot = view.players.filter(function (p) { return p.id === decision.playerId; })[0];
  if (!bot) return null;

  if (decision.kind === 'reveal') {
    const cells = chooseReveal(bot, rand);
    if (!cells) return null;
    return { type: 'revealInitial', playerId: decision.playerId, cells: cells };
  }
  if (decision.kind === 'hilo') {
    return { type: 'resolveHilo', playerId: decision.playerId, direction: chooseHiloDirection(bot, rand) };
  }
  if (decision.kind === 'first') {
    return chooseFirst(view, bot, decision.playerId, rand);
  }
  return chooseSecond(view, bot, decision.playerId, rand);
}

function fallbackActions(state: GameState, decision: BotDecision): GameAction[] {
  const player = findPlayer(state, decision.playerId);
  const out: GameAction[] = [];
  if (!player) return out;
  const pid = decision.playerId;
  if (decision.kind === 'reveal') {
    const hidden: number[] = [];
    let i = 0;
    for (i = 0; i < GRID_SIZE; i++) if (player.grid[i]) hidden.push(i);
    if (hidden.length >= 2) out.push({ type: 'revealInitial', playerId: pid, cells: [hidden[0], hidden[1]] });
    return out;
  }
  if (decision.kind === 'hilo') {
    out.push({ type: 'resolveHilo', playerId: pid, direction: 'vertical' });
    out.push({ type: 'resolveHilo', playerId: pid, direction: 'horizontal' });
    return out;
  }
  if (decision.kind === 'first') {
    if (state.drawPile.length > 0) out.push({ type: 'draw', playerId: pid });
    if (state.discardPile.length > 0) out.push({ type: 'takeDiscard', playerId: pid });
    return out;
  }
  // second step
  const pending = state.pending;
  if (!pending) return out;
  let i = 0;
  if (pending.source === 'draw') {
    for (i = 0; i < GRID_SIZE; i++) {
      if (player.grid[i] && !player.revealed[i]) out.push({ type: 'discardReveal', playerId: pid, index: i });
    }
    // Prefer swapping into the highest open card before blindly revealing.
  }
  let best = -1;
  let bestVal = -Infinity;
  for (i = 0; i < GRID_SIZE; i++) {
    const card = player.grid[i];
    if (card && card.value > bestVal) {
      bestVal = card.value;
      best = i;
    }
  }
  if (best >= 0) out.unshift({ type: 'swap', playerId: pid, index: best });
  return out;
}

/** Applies the next bot decision, with a legal fallback so a bot never stalls. */
export function applyBotStep(state: GameState, rng?: Rng): BotStepResult {
  const rand = rng || Math.random;
  const decision = nextBotDecision(state);
  if (!decision) return { ok: false, code: 'no_bot_turn', error: 'Kein Bot am Zug.' };
  const action = botActionFor(state, decision, rand);
  if (action) {
    const res = applyAction(state, action, rand);
    if (res.ok) return { ok: true, action: action };
  }
  const fallbacks = fallbackActions(state, decision);
  let i = 0;
  for (i = 0; i < fallbacks.length; i++) {
    const res = applyAction(state, fallbacks[i], rand);
    if (res.ok) return { ok: true, action: fallbacks[i] };
  }
  return { ok: false, code: 'bot_stuck', error: 'Der Bot konnte keinen Zug ausführen.' };
}

/** Human-friendly delay per bot step so turns take about 1.3 to 2.1 seconds. */
export function botStepDelay(kind: BotDecisionKind, rng: Rng): number {
  const r = rng();
  if (kind === 'reveal') return 700 + Math.floor(r * 450);
  if (kind === 'first') return 650 + Math.floor(r * 450);
  if (kind === 'second') return 650 + Math.floor(r * 400);
  return 850 + Math.floor(r * 450);
}

/** True when the bot has to act right now (used by host scheduling). */
export function botDecisionKey(state: GameState, decision: BotDecision | null): string {
  if (!decision) return '';
  return state.phase + '|' + String(state.roundNumber) + '|' + decision.playerId + '|' + decision.kind + '|' + String(state.eventSeq);
}
