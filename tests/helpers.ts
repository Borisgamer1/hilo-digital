import { expect } from 'vitest';
import { CARD_COLORS, Card, Rng, createRng } from '../src/shared/cards';
import {
  EngineResult,
  GameState,
  PlayerState,
  applyAction,
  createLobby,
  findPlayer,
  finishStarterSpin,
  joinLobby,
  startGame,
} from '../src/shared/engine';

let uid = 0;

/** A card with arbitrary value/colour for rule tests (ids stay unique). */
export function c(color: Card['color'], value: number): Card {
  uid += 1;
  return { id: 'test:' + color + ':' + String(value) + ':' + String(uid), color: color, value: value };
}

/**
 * Nine cells whose values are given; colours are assigned by cell index so no
 * three cells of a line share a colour (avoids unintended HILOs in tests).
 */
export function safeCards(values: number[]): Card[] {
  const out: Card[] = [];
  let i = 0;
  for (i = 0; i < 9; i++) {
    const v = i < values.length ? values[i] : 0;
    out.push(c(CARD_COLORS[i % CARD_COLORS.length], v));
  }
  return out;
}

export function allCells(): number[] {
  return [0, 1, 2, 3, 4, 5, 6, 7, 8];
}

export function setGrid(state: GameState, playerId: string, cards: (Card | null)[], open: number[]): PlayerState {
  const player = findPlayer(state, playerId);
  if (!player) throw new Error('Player not found: ' + playerId);
  const grid: (Card | null)[] = [];
  let i = 0;
  for (i = 0; i < 9; i++) grid.push(i < cards.length ? cards[i] : null);
  const revealed: boolean[] = [];
  for (i = 0; i < 9; i++) revealed.push(!!grid[i] && open.indexOf(i) >= 0);
  player.grid = grid;
  player.revealed = revealed;
  return player;
}

export function setValues(state: GameState, playerId: string, values: number[], open: number[]): PlayerState {
  return setGrid(state, playerId, safeCards(values), open);
}

export function makeGame(names: string[], seed?: number): { state: GameState; rng: Rng } {
  const state = createLobby('TEST1');
  let i = 0;
  for (i = 0; i < names.length; i++) {
    const res = joinLobby(state, names[i]);
    expect(res.ok).toBe(true);
  }
  const rng = createRng(seed === undefined ? 12345 : seed);
  const started = startGame(state, rng);
  expect(started.ok).toBe(true);
  return { state: state, rng: rng };
}

/**
 * Lets every player reveal cells 0 and 1 and finishes the starter wheel.
 * Assumes the game is in reveal2. The last reveal enters the 'spin' phase;
 * finishStarterSpin mirrors the host timer that starts play.
 */
export function revealAll(state: GameState, rng: Rng): void {
  const ids = state.players.map(function (p) { return p.id; });
  let i = 0;
  for (i = 0; i < ids.length; i++) {
    const res = applyAction(state, { type: 'revealInitial', playerId: ids[i], cells: [0, 1] }, rng);
    expect(res.ok).toBe(true);
  }
  expect(state.phase).toBe('spin');
  expect(state.starterId).toBeTruthy();
  expect(state.starterSpin).toBeTruthy();
  expect(finishStarterSpin(state).ok).toBe(true);
  expect(state.phase).toBe('playing');
  expect(state.currentPlayerId).toBe(state.starterId);
  expect(state.starterSpin).toBeNull();
}

export function makePlayingGame(names: string[], seed?: number): { state: GameState; rng: Rng } {
  const g = makeGame(names, seed);
  revealAll(g.state, g.rng);
  return g;
}

/** Points the turn at a chosen player (test setup shortcut). */
export function giveTurn(state: GameState, playerId: string): void {
  state.phase = 'playing';
  state.currentPlayerId = playerId;
  state.pending = null;
  state.pendingHilo = null;
  state.finishing = null;
  state.starterId = playerId;
}

export function ok(res: EngineResult): void {
  expect(res, res.ok ? '' : res.code + ': ' + res.error).toEqual({ ok: true });
}

export function deckTotal(state: GameState): number {
  let total = state.drawPile.length + state.discardPile.length;
  if (state.pending) total += 1;
  let p = 0;
  for (p = 0; p < state.players.length; p++) {
    let i = 0;
    for (i = 0; i < 9; i++) {
      if (state.players[p].grid[i]) total += 1;
    }
  }
  return total;
}
