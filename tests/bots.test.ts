import { describe, expect, it } from 'vitest';
import { createRng } from '../src/shared/cards';
import {
  GameState,
  addBot,
  applyAction,
  canStartGame,
  createLobby,
  findPlayer,
  findResumablePlayer,
  finishStarterSpin,
  joinLobby,
  nextRound,
  removeLobbyPlayer,
  setPlayerConnected,
  startGame,
} from '../src/shared/engine';
import { getTvView } from '../src/shared/views';
import {
  botActionFor,
  nextBotDecision,
  applyBotStep,
  BotStepResult,
} from '../src/shared/bot';
import { c, giveTurn, setGrid, setValues } from './helpers';

function expectOk(res: BotStepResult): void {
  expect(res.ok, res.ok ? '' : res.code + ': ' + res.error).toBe(true);
}

function botsLobby(count: number): GameState {
  const state = createLobby('BOT01');
  let i = 0;
  for (i = 0; i < count; i++) {
    const res = addBot(state);
    expect(res.ok).toBe(true);
  }
  return state;
}

function hiddenIndices(state: GameState, playerId: string): number[] {
  const player = findPlayer(state, playerId);
  const out: number[] = [];
  if (!player) return out;
  let i = 0;
  for (i = 0; i < 9; i++) {
    if (player.grid[i] && !player.revealed[i]) out.push(i);
  }
  return out;
}

/** Plays only bot decisions; used for host + bots full-round and full-game runs. */
function playBotPhase(state: GameState, rng: () => number, maxSteps: number): number {
  let steps = 0;
  while (state.phase === 'reveal2' || state.phase === 'spin' || state.phase === 'playing') {
    steps++;
    if (steps > maxSteps) throw new Error('Bots kamen nicht voran (Endlosschleife?)');
    if (state.phase === 'spin') {
      // Bots wait for the wheel; the host timer ends the spin phase.
      expect(nextBotDecision(state)).toBeNull();
      expect(finishStarterSpin(state).ok).toBe(true);
      continue;
    }
    expectOk(applyBotStep(state, rng));
  }
  return steps;
}

/** One scripted human turn plus all bot turns until the round is over. */
function playMixedRound(state: GameState, humanId: string, rng: () => number, maxSteps: number): number {
  let steps = 0;
  while (state.phase === 'reveal2' || state.phase === 'spin' || state.phase === 'playing') {
    steps++;
    if (steps > maxSteps) throw new Error('Gemischte Runde kam nicht voran');
    if (state.phase === 'spin') {
      expect(nextBotDecision(state)).toBeNull();
      expect(finishStarterSpin(state).ok).toBe(true);
      continue;
    }
    const decision = nextBotDecision(state);
    if (decision) {
      expectOk(applyBotStep(state, rng));
      continue;
    }
    if (state.phase === 'reveal2') {
      const res = applyAction(state, { type: 'revealInitial', playerId: humanId, cells: [0, 1] }, rng);
      expect(res.ok).toBe(true);
      continue;
    }
    expect(state.currentPlayerId).toBe(humanId);
    if (state.pendingHilo) {
      const res = applyAction(state, { type: 'resolveHilo', playerId: humanId, direction: 'vertical' }, rng);
      expect(res.ok).toBe(true);
      continue;
    }
    if (!state.pending) {
      const res = applyAction(state, { type: 'draw', playerId: humanId }, rng);
      expect(res.ok).toBe(true);
      continue;
    }
    const hidden = hiddenIndices(state, humanId);
    const player = findPlayer(state, humanId)!;
    if (state.pending.source === 'draw' && hidden.length > 0) {
      const res = applyAction(state, { type: 'discardReveal', playerId: humanId, index: hidden[0] }, rng);
      expect(res.ok).toBe(true);
      continue;
    }
    let best = -1;
    let bestVal = -Infinity;
    let i = 0;
    for (i = 0; i < 9; i++) {
      const card = player.grid[i];
      if (card && card.value > bestVal) {
        bestVal = card.value;
        best = i;
      }
    }
    const res = applyAction(state, { type: 'swap', playerId: humanId, index: best }, rng);
    expect(res.ok).toBe(true);
  }
  return steps;
}

describe('bots in the lobby', () => {
  it('adds named bots up to six seats, blocks a seventh, and counts them as ready', () => {
    const state = createLobby('BOT02');
    const human = joinLobby(state, 'Anna');
    expect(human.ok).toBe(true);
    const names: string[] = [];
    let i = 0;
    for (i = 0; i < 5; i++) {
      const res = addBot(state);
      expect(res.ok).toBe(true);
      if (res.ok) {
        names.push(res.player.name);
        expect(res.player.isBot).toBe(true);
        expect(res.player.connected).toBe(true);
      }
    }
    expect(state.players).toHaveLength(6);
    expect(new Set(names).size).toBe(5);
    expect(names[0]).toBe('Bot Mia');
    expect(names[1]).toBe('Bot Finn');
    const seventh = addBot(state);
    expect(seventh.ok).toBe(false);
    if (!seventh.ok) expect(seventh.code).toBe('room_full');
    expect(canStartGame(state)).toBe(true);
  });

  it('removes bots in the lobby and never treats them as resumable phones', () => {
    const state = createLobby('BOT03');
    joinLobby(state, 'Anna');
    const bot = addBot(state);
    expect(bot.ok).toBe(true);
    if (!bot.ok) return;
    expect(findResumablePlayer(state, bot.player.id, bot.player.resumeToken)).toBeNull();
    const before = setPlayerConnected(state, bot.player.id, false);
    expect(before && before.connected).toBe(true); // bots cannot be marked offline
    expect(canStartGame(state)).toBe(true);
    const removed = removeLobbyPlayer(state, bot.player.id, true);
    expect(removed.ok).toBe(true);
    expect(state.players).toHaveLength(1);
    expect(canStartGame(state)).toBe(false);
  });

  it('lets the host finish a lobby with a human and bots only', () => {
    const state = createLobby('BOT04');
    joinLobby(state, 'Host');
    addBot(state);
    addBot(state);
    expect(canStartGame(state)).toBe(true);
    const rng = createRng(77);
    expect(startGame(state, rng).ok).toBe(true);
    const view = getTvView(state);
    expect(view.players.map(function (p) { return p.name; }).join(',')).toBe('Host,Bot Mia,Bot Finn');
    expect(view.players.filter(function (p) { return p.isBot; })).toHaveLength(2);
  });
});

describe('bot decisions use only public information', () => {
  it('picks the same move when hidden card values change but public cards stay the same', () => {
    const state = createLobby('PUB1');
    joinLobby(state, 'Anna');
    addBot(state);
    const rng = createRng(123);
    startGame(state, rng);
    applyAction(state, { type: 'revealInitial', playerId: 'p1', cells: [0, 1] }, rng);
    applyAction(state, { type: 'revealInitial', playerId: 'p2', cells: [0, 1] }, rng);

    const hiddenA = [c('green', 11), c('green', 10), c('green', 9), c('green', 8), c('green', 7), c('green', 6), c('green', 5)];
    const hiddenB = [c('pink', -1), c('pink', 0), c('pink', 1), c('pink', 2), c('pink', 3), c('pink', 4), c('pink', -1)];
    const makeBotGrid = function (hidden: any[]) {
      return [
        c('red', 1), c('orange', 2), hidden[0], hidden[1], hidden[2],
        hidden[3], hidden[4], hidden[5], hidden[6],
      ];
    };
    setGrid(state, 'p1', [c('blue', 3), c('blue', 4), c('navy', 5), c('navy', 6), c('lime', 7), c('lime', 8), c('yellow', 9), c('yellow', 10), c('pink', 1)], [0, 1]);
    setValues(state, 'p2', [1, 2, 3, 4, 5, 6, 7, 8, 9], [0, 1]);
    giveTurn(state, 'p2');

    // Draw/take decision with the same discard top.
    state.discardPile = [c('yellow', 4)];
    setGrid(state, 'p2', makeBotGrid(hiddenA), [0, 1]);
    const firstA = botActionFor(state, { playerId: 'p2', kind: 'first' }, createRng(501));
    setGrid(state, 'p2', makeBotGrid(hiddenB), [0, 1]);
    const firstB = botActionFor(state, { playerId: 'p2', kind: 'first' }, createRng(501));
    expect(firstB).toEqual(firstA);

    // Second step with a public pending card.
    const held = c('green', 6);
    state.pending = { playerId: 'p2', source: 'draw', card: held };
    setGrid(state, 'p2', makeBotGrid(hiddenA), [0, 1]);
    const secondA = botActionFor(state, { playerId: 'p2', kind: 'second' }, createRng(502));
    setGrid(state, 'p2', makeBotGrid(hiddenB), [0, 1]);
    const secondB = botActionFor(state, { playerId: 'p2', kind: 'second' }, createRng(502));
    expect(secondB).toEqual(secondA);
    // The decision must be a legal action shape.
    expect(['swap', 'discardReveal']).toContain((secondA as any).type);
  });

  it('usually takes a clearly better discard, but sometimes misses it (COM, not perfect)', () => {
    const state = createLobby('PUB2');
    joinLobby(state, 'Anna');
    addBot(state);
    const rng = createRng(11);
    startGame(state, rng);
    applyAction(state, { type: 'revealInitial', playerId: 'p1', cells: [0, 1] }, rng);
    applyAction(state, { type: 'revealInitial', playerId: 'p2', cells: [0, 1] }, rng);
    setValues(state, 'p1', [5, 5, 5, 5, 5, 5, 5, 5, 5], [0, 1]);
    setValues(state, 'p2', [11, 10, 5, 5, 5, 5, 5, 5, 5], [0, 1]);
    giveTurn(state, 'p2');
    state.discardPile = [c('pink', -1)];
    let take = 0;
    let draw = 0;
    let seed = 0;
    for (seed = 1; seed <= 300; seed++) {
      const action = botActionFor(state, { playerId: 'p2', kind: 'first' }, createRng(seed));
      if (action && action.type === 'takeDiscard') take++;
      else if (action && action.type === 'draw') draw++;
    }
    expect(take).toBeGreaterThan(200);
    expect(draw).toBeGreaterThan(10);
  });
});

describe('bots play complete rounds and games', () => {
  it('finishes complete rounds and a full game with two bots without stalling', () => {
    const state = botsLobby(2);
    const rng = createRng(2026);
    expect(startGame(state, rng).ok).toBe(true);
    let rounds = 0;
    while (state.phase !== 'gameOver') {
      rounds++;
      if (rounds > 60) throw new Error('Spiel endete nicht');
      if (state.phase === 'reveal2') {
        playBotPhase(state, rng, 2000);
      }
      expect(['roundEnd', 'gameOver']).toContain(state.phase);
      expect(state.roundResult).toBeTruthy();
      expect(state.roundResult!.results).toHaveLength(2);
      state.players.forEach(function (p) {
        expect(typeof state.totals[p.id]).toBe('number');
      });
      if (state.phase === 'roundEnd') {
        expect(nextRound(state, rng).ok).toBe(true);
        playBotPhase(state, rng, 2000);
      }
    }
    expect(rounds).toBeGreaterThanOrEqual(1);
    expect(state.roundResult!.gameOver).toBe(true);
    expect(state.roundResult!.championIds.length).toBeGreaterThanOrEqual(1);
    expect(state.roundResult!.championIds.length).toBeLessThanOrEqual(2);
    // Game over starts once someone crossed 99; the champion can be below that.
    expect(state.players.some(function (p) { return state.totals[p.id] > 99; })).toBe(true);
    const minTotal = Math.min.apply(null, state.players.map(function (p) { return state.totals[p.id]; }));
    expect(state.roundResult!.minTotal).toBe(minTotal);
  });

  it('finishes complete rounds in a mixed game with one human host and three bots', () => {
    const state = createLobby('MIX01');
    const host = joinLobby(state, 'Host');
    expect(host.ok).toBe(true);
    addBot(state);
    addBot(state);
    addBot(state);
    const rng = createRng(4242);
    expect(startGame(state, rng).ok).toBe(true);
    for (let round = 0; round < 3 && state.phase !== 'gameOver'; round++) {
      playMixedRound(state, 'p1', rng, 4000);
      expect(['roundEnd', 'gameOver']).toContain(state.phase);
      const result = state.roundResult!;
      expect(result.results).toHaveLength(4);
      const hostResult = result.results.filter(function (r) { return r.playerId === 'p1'; })[0];
      expect(hostResult).toBeTruthy();
      expect(result.results.filter(function (r) { return r.playerId !== 'p1'; }).every(function (r) { return r.playerId === 'p2' || r.playerId === 'p3' || r.playerId === 'p4'; })).toBe(true);
      if (state.phase === 'roundEnd' && round < 2) {
        expect(nextRound(state, rng).ok).toBe(true);
      }
    }
  });

  it('spins the starter wheel for bots too and lets the winner start', () => {
    const state = botsLobby(3);
    const rng = createRng(31337);
    expect(startGame(state, rng).ok).toBe(true);
    // Bots reveal their two cards one by one; the last reveal starts the wheel.
    expectOk(applyBotStep(state, rng));
    expectOk(applyBotStep(state, rng));
    expect(state.phase).toBe('reveal2');
    expectOk(applyBotStep(state, rng));
    expect(state.phase).toBe('spin');
    expect(state.starterSpin).toBeTruthy();
    expect(state.starterSpin!.order).toEqual(['p1', 'p2', 'p3']);
    expect(state.starterId).toBe(state.starterSpin!.winnerId);
    expect(state.currentPlayerId).toBeNull();
    // No bot acts while the wheel is on screen.
    expect(nextBotDecision(state)).toBeNull();
    expect(applyBotStep(state, rng).ok).toBe(false);
    expect(finishStarterSpin(state).ok).toBe(true);
    expect(state.phase).toBe('playing');
    expect(state.currentPlayerId).toBe(state.starterId);
    expect(nextBotDecision(state)).toEqual({ playerId: state.starterId, kind: 'first' });
  });

  it('schedules and resolves a diagonal HILO for a bot', () => {
    const state = botsLobby(2);
    const rng = createRng(909);
    expect(startGame(state, rng).ok).toBe(true);
    applyAction(state, { type: 'revealInitial', playerId: 'p1', cells: [0, 1] }, rng);
    applyAction(state, { type: 'revealInitial', playerId: 'p2', cells: [0, 1] }, rng);
    setGrid(state, 'p2', [c('blue', 1), c('blue', 2), c('navy', 3), c('navy', 4), c('navy', 5), c('lime', 6), c('lime', 7), c('lime', 8), c('yellow', 9)], [0, 1, 2, 3, 4, 5, 6, 7, 8]);
    setGrid(
      state,
      'p1',
      [c('red', 1), c('orange', 2), c('yellow', 3), c('lime', 4), c('red', 2), c('green', 5), c('blue', 6), c('navy', 7), c('blue', 3)],
      [0, 4, 8]
    );
    giveTurn(state, 'p1');
    state.pending = { playerId: 'p1', source: 'discard', card: c('red', 5) };
    const before = state.players[0].grid.filter(function (card) { return !!card; }).length;
    const swap = applyAction(state, { type: 'swap', playerId: 'p1', index: 8 }, rng);
    expect(swap.ok).toBe(true);
    expect(state.pendingHilo).toBeTruthy();
    expect(state.players[0].grid.filter(function (card) { return !!card; }).length).toBe(before - 3);
    expect(nextBotDecision(state)).toEqual({ playerId: 'p1', kind: 'hilo' });
    expectOk(applyBotStep(state, rng));
    expect(state.pendingHilo).toBeNull();
    expect(state.currentPlayerId).not.toBe('p1');
    const after = state.players[0].grid.filter(function (card) { return !!card; }).length;
    expect(after).toBeLessThan(before);
  });
});
