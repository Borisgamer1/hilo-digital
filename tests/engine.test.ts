import { describe, expect, it } from 'vitest';
import { CARD_COLORS, Card, createRng } from '../src/shared/cards';
import {
  GameState,
  HILO_LINES,
  applyAction,
  autoHiloDirection,
  autoPlayOfflineTurn,
  autoRevealForOfflinePlayer,
  canStartGame,
  compactGrid,
  STARTER_SPIN_INTRO_MS,
  STARTER_SPIN_MS,
  STARTER_SPIN_ROTATE_MS,
  createLobby,
  findHiloLines,
  findPlayer,
  finishStarterSpin,
  gridSum,
  hasDiagonalHilo,
  hasNoHidden,
  hiddenCount,
  initialRevealedCount,
  joinLobby,
  newGame,
  nextRound,
  occupiedCount,
  openCount,
  removeLobbyPlayer,
  resolveHilos,
  setPlayerConnected,
  startGame,
} from '../src/shared/engine';
import {
  REASON_NEGATIVE,
  REASON_NOT_LOWEST,
  REASON_SOLE_LOWEST,
  REASON_TIED_LOWEST,
} from '../src/shared/scoring';
import {
  allCells,
  c,
  deckTotal,
  giveTurn,
  makeGame,
  makePlayingGame,
  ok,
  revealAll,
  safeCards,
  setGrid,
  setValues,
} from './helpers';

// ---------------------------------------------------------------------------
// Lobby and dealing
// ---------------------------------------------------------------------------

describe('lobby', () => {
  it('joins players in seat order, sanitizes names and rejects duplicates', () => {
    const state = createLobby('ABCDE');
    const a = joinLobby(state, '  Anna   Maria  ');
    expect(a.ok).toBe(true);
    if (a.ok) {
      expect(a.player.name).toBe('Anna Maria');
      expect(a.player.seat).toBe(0);
      expect(a.player.connected).toBe(true);
      expect(a.player.resumeToken.length).toBeGreaterThanOrEqual(16);
    }
    const b = joinLobby(state, 'Ben');
    expect(b.ok).toBe(true);
    if (b.ok) expect(b.player.seat).toBe(1);
    const dupe = joinLobby(state, 'anna maria');
    expect(dupe.ok).toBe(false);
    if (!dupe.ok) expect(dupe.code).toBe('name_taken');
    const empty = joinLobby(state, '   ');
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.code).toBe('name_required');
    expect(state.players).toHaveLength(2);
    expect(state.totals[a.ok ? a.player.id : '']).toBe(0);
    expect(canStartGame(state)).toBe(true);
  });

  it('caps names at 14 characters', () => {
    const state = createLobby('ABCDE');
    const res = joinLobby(state, 'Maximilian Alexander');
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.player.name).toBe('Maximilian Ale');
      expect(res.player.name).toHaveLength(14);
    }
  });

  it('allows 2 to 6 players and rejects the seventh', () => {
    const state = createLobby('ABCDE');
    expect(canStartGame(state)).toBe(false);
    expect(startGame(state, createRng(1)).ok).toBe(false);
    let i = 0;
    for (i = 0; i < 6; i++) {
      const res = joinLobby(state, 'Spieler ' + String(i + 1));
      expect(res.ok).toBe(true);
    }
    expect(state.players).toHaveLength(6);
    expect(canStartGame(state)).toBe(true);
    const seventh = joinLobby(state, 'Spieler 7');
    expect(seventh.ok).toBe(false);
    if (!seventh.ok) expect(seventh.code).toBe('room_full');
    expect(startGame(state, createRng(1)).ok).toBe(true);
  });

  it('does not allow joining after the game started', () => {
    const { state } = makeGame(['Anna', 'Ben']);
    const late = joinLobby(state, 'Clara');
    expect(late.ok).toBe(false);
    if (!late.ok) {
      expect(late.code).toBe('in_progress');
      expect(late.error).toContain('läuft');
    }
  });

  it('keeps disconnected lobby players resumable and lets the host remove them', () => {
    const { state } = makeGame(['Anna', 'Ben']);
    const p = state.players[1];
    setPlayerConnected(state, p.id, false);
    expect(canStartGame(state)).toBe(false);
    expect(removeLobbyPlayer(state, p.id).ok).toBe(false); // only lobby removal is allowed now
    const lobby = createLobby('ABCDE');
    const a = joinLobby(lobby, 'Anna');
    const b = joinLobby(lobby, 'Ben');
    const cRes = joinLobby(lobby, 'Clara');
    expect(a.ok && b.ok && cRes.ok).toBe(true);
    const ben = lobby.players[1];
    setPlayerConnected(lobby, ben.id, false);
    expect(canStartGame(lobby)).toBe(false);
    expect(startGame(lobby, createRng(1)).ok).toBe(false);
    expect(removeLobbyPlayer(lobby, ben.id).ok).toBe(true);
    expect(lobby.players.map(function (pl) { return pl.name; })).toEqual(['Anna', 'Clara']);
    expect(lobby.players.map(function (pl) { return pl.seat; })).toEqual([0, 1]);
    expect(lobby.totals[ben.id]).toBeUndefined();
    // Connected players are only removed with force.
    expect(removeLobbyPlayer(lobby, lobby.players[0].id).ok).toBe(false);
    expect(removeLobbyPlayer(lobby, lobby.players[0].id, true).ok).toBe(true);
    expect(lobby.players).toHaveLength(1);
    expect(canStartGame(lobby)).toBe(false);
  });
});

describe('dealing and round setup', () => {
  it.each([2, 3, 4, 5, 6])('deals a complete 104-card deck for %i players', function (n) {
    const names: string[] = [];
    let i = 0;
    for (i = 0; i < n; i++) names.push('Spieler ' + String(i + 1));
    const { state } = makeGame(names, 100 + n);
    expect(state.phase).toBe('reveal2');
    expect(state.roundNumber).toBe(1);
    expect(state.players).toHaveLength(n);
    state.players.forEach(function (p) {
      expect(p.grid).toHaveLength(9);
      expect(p.revealed).toHaveLength(9);
      expect(hiddenCount(p)).toBe(9);
      expect(openCount(p)).toBe(0);
      expect(initialRevealedCount(p)).toBe(0);
    });
    expect(state.drawPile).toHaveLength(104 - 9 * n - 1);
    expect(state.discardPile).toHaveLength(1);
    expect(state.discardPile[0]).toBeTruthy();
    expect(state.starterId).toBeNull();
    expect(state.currentPlayerId).toBeNull();
    expect(state.totals).toEqual(Object.fromEntries(state.players.map(function (p) { return [p.id, 0]; })));
    expect(deckTotal(state)).toBe(104);
    const all = state.drawPile.concat(state.discardPile);
    state.players.forEach(function (p) {
      p.grid.forEach(function (card) { if (card) all.push(card); });
    });
    expect(new Set(all.map(function (card) { return card.id; })).size).toBe(104);
  });
});

// ---------------------------------------------------------------------------
// Initial reveal and start player
// ---------------------------------------------------------------------------

describe('initial reveal and starter wheel', () => {
  function fixedRng(values: number[]): () => number {
    let i = 0;
    return function (): number {
      const v = i < values.length ? values[i] : 0.5;
      i++;
      return v;
    };
  }

  function resetForSpin(state: GameState): void {
    state.phase = 'reveal2';
    state.starterId = null;
    state.starterSpin = null;
    state.currentPlayerId = null;
    state.players.forEach(function (p) {
      let k = 0;
      for (k = 0; k < 9; k++) p.revealed[k] = false;
    });
  }

  it('requires exactly two distinct hidden cells and keeps the phase until everyone is ready', () => {
    const { state, rng } = makeGame(['Anna', 'Ben']);
    ok(applyAction(state, { type: 'revealInitial', playerId: 'p1', cells: [0, 1] }, rng));
    expect(state.phase).toBe('reveal2');
    expect(state.players[0].revealed[0]).toBe(true);
    expect(state.players[0].revealed[1]).toBe(true);
    expect(initialRevealedCount(state.players[0])).toBe(2);
    expect(initialRevealedCount(state.players[1])).toBe(0);

    const again = applyAction(state, { type: 'revealInitial', playerId: 'p1', cells: [2, 3] }, rng);
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.code).toBe('already_revealed');
    ok(applyAction(state, { type: 'revealInitial', playerId: 'p2', cells: [0, 1] }, rng));
    expect(state.phase).toBe('spin');
    const wrongPhase = applyAction(state, { type: 'revealInitial', playerId: 'p1', cells: [2, 3] }, rng);
    expect(wrongPhase.ok).toBe(false);
    if (!wrongPhase.ok) expect(wrongPhase.code).toBe('wrong_phase');
    ok(finishStarterSpin(state));
    expect(state.phase).toBe('playing');
  });

  it('rejects malformed reveal choices', () => {
    const { state, rng } = makeGame(['Anna', 'Ben']);
    const bad: number[][] = [[0], [0, 0], [0, 9], [-1, 2], [8, 8]];
    bad.forEach(function (cells) {
      const res = applyAction(state, { type: 'revealInitial', playerId: 'p1', cells: cells }, rng);
      expect(res.ok).toBe(false);
    });
    expect(initialRevealedCount(state.players[0])).toBe(0);
    const noPlayer = applyAction(state, { type: 'revealInitial', playerId: 'nope', cells: [0, 1] }, rng);
    expect(noPlayer.ok).toBe(false);
  });

  it('spins the starter wheel after the last reveal, then starts play with the wheel winner', () => {
    const { state, rng } = makeGame(['Anna', 'Ben']);
    ok(applyAction(state, { type: 'revealInitial', playerId: 'p1', cells: [4, 8] }, rng));
    expect(state.phase).toBe('reveal2');
    expect(state.currentPlayerId).toBeNull();
    ok(applyAction(state, { type: 'revealInitial', playerId: 'p2', cells: [2, 6] }, rng));
    // The wheel decides the starter: phase is 'spin', nobody may act yet.
    expect(state.phase).toBe('spin');
    expect(state.starterId).toBeTruthy();
    expect(state.currentPlayerId).toBeNull();
    const spin = state.starterSpin!;
    expect(spin).toBeTruthy();
    expect(spin.winnerId).toBe(state.starterId);
    expect(spin.order).toEqual(['p1', 'p2']);
    expect(spin.order[spin.winnerIndex]).toBe(spin.winnerId);
    expect(spin.spinMs).toBe(STARTER_SPIN_ROTATE_MS);
    expect(spin.totalMs).toBe(STARTER_SPIN_MS);
    expect(STARTER_SPIN_INTRO_MS).toBeGreaterThan(0);
    const spinEvents = state.events.filter(function (e) { return e.type === 'starterSpin'; });
    expect(spinEvents).toHaveLength(1);
    expect(spinEvents[0].playerId).toBe(spin.winnerId);
    expect(spinEvents[0].spin).toEqual(spin);
    expect(state.events.some(function (e) { return e.type === 'playStart'; })).toBe(false);
    // No turn actions are possible while the wheel is on screen.
    const early = applyAction(state, { type: 'draw', playerId: 'p1' }, rng);
    expect(early.ok).toBe(false);
    if (!early.ok) expect(early.code).toBe('wrong_phase');
    // The host timer ends the spin and hands the first turn to the winner.
    ok(finishStarterSpin(state));
    expect(state.phase).toBe('playing');
    expect(state.currentPlayerId).toBe(state.starterId);
    expect(state.starterSpin).toBeNull();
    const playStart = state.events.filter(function (e) { return e.type === 'playStart'; });
    expect(playStart).toHaveLength(1);
    expect(playStart[0].playerId).toBe(state.starterId);
    const again = finishStarterSpin(state);
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.code).toBe('wrong_phase');
  });

  it('lets the wheel pick the starter instead of the highest sum of the two open cards', () => {
    const { state } = makeGame(['Anna', 'Ben', 'Clara']);
    // Ben has by far the highest open sum, but the wheel (host rng) picks Clara.
    setGrid(state, 'p1', safeCards([2, 3, 1, 1, 1, 1, 1, 1, 1]), []); // 5
    setGrid(state, 'p2', safeCards([6, 5, 1, 1, 1, 1, 1, 1, 1]), []); // 11
    setGrid(state, 'p3', safeCards([10, 0, 1, 1, 1, 1, 1, 1, 1]), []); // 10
    const pickClara = fixedRng([0.9, 0.4, 0.5]); // index 2, 5 full turns, no jitter
    ok(applyAction(state, { type: 'revealInitial', playerId: 'p2', cells: [0, 1] }, pickClara));
    ok(applyAction(state, { type: 'revealInitial', playerId: 'p1', cells: [0, 1] }, pickClara));
    expect(state.phase).toBe('reveal2');
    ok(applyAction(state, { type: 'revealInitial', playerId: 'p3', cells: [0, 1] }, pickClara));
    expect(state.phase).toBe('spin');
    expect(state.starterId).toBe('p3');
    expect(state.currentPlayerId).toBeNull();
    const spin = state.starterSpin!;
    expect(spin.winnerId).toBe('p3');
    expect(spin.winnerIndex).toBe(2);
    expect(spin.order).toEqual(['p1', 'p2', 'p3']);
    // 3 segments of 120deg, centre of segment 2 = 300deg; 5 turns + 60deg landing.
    expect(spin.rotation).toBe(1860);
    ok(finishStarterSpin(state));
    expect(state.currentPlayerId).toBe('p3');

    // A different host rng picks Anna even though Ben still has the highest sum.
    const { state: state2 } = makeGame(['Anna', 'Ben', 'Clara']);
    setGrid(state2, 'p1', safeCards([2, 3, 1, 1, 1, 1, 1, 1, 1]), []);
    setGrid(state2, 'p2', safeCards([6, 5, 1, 1, 1, 1, 1, 1, 1]), []);
    setGrid(state2, 'p3', safeCards([10, 0, 1, 1, 1, 1, 1, 1, 1]), []);
    const pickAnna = fixedRng([0.05, 0.0, 0.5]); // index 0, 4 full turns, no jitter
    ok(applyAction(state2, { type: 'revealInitial', playerId: 'p1', cells: [0, 1] }, pickAnna));
    ok(applyAction(state2, { type: 'revealInitial', playerId: 'p2', cells: [0, 1] }, pickAnna));
    ok(applyAction(state2, { type: 'revealInitial', playerId: 'p3', cells: [0, 1] }, pickAnna));
    expect(state2.starterId).toBe('p1');
    expect(state2.starterSpin!.winnerIndex).toBe(0);
    expect(state2.starterSpin!.rotation).toBe(4 * 360 + 360 - 60); // 1740
  });

  it('picks every player fairly and always lands inside the winner segment', () => {
    const idCount = [2, 3, 4, 5, 6];
    let ci = 0;
    for (ci = 0; ci < idCount.length; ci++) {
      const n = idCount[ci];
      const names: string[] = [];
      let k = 0;
      for (k = 0; k < n; k++) names.push('Spieler ' + String(k + 1));
      const { state } = makeGame(names, 55 + n);
      const trials = 300;
      const counts: number[] = [];
      let c = 0;
      for (c = 0; c < n; c++) counts.push(0);
      const seg = 360 / n;
      let t = 0;
      for (t = 0; t < trials; t++) {
        resetForSpin(state);
        const r = createRng(9000 + n * 1000 + t);
        let p = 0;
        for (p = 0; p < n; p++) {
          ok(applyAction(state, { type: 'revealInitial', playerId: state.players[p].id, cells: [p % 3, 3 + (p % 3)] }, r));
        }
        expect(state.phase).toBe('spin');
        const spin = state.starterSpin!;
        expect(spin.order).toEqual(state.players.map(function (pl) { return pl.id; }));
        expect(spin.winnerIndex).toBeGreaterThanOrEqual(0);
        expect(spin.winnerIndex).toBeLessThan(n);
        expect(spin.winnerId).toBe(spin.order[spin.winnerIndex]);
        expect(state.starterId).toBe(spin.winnerId);
        // 4 to 6 full turns, rotating clockwise only.
        expect(spin.rotation).toBeGreaterThanOrEqual(4 * 360);
        expect(spin.rotation).toBeLessThanOrEqual(7 * 360);
        // The pointer at the top rests well inside the winning segment.
        let offset = (spin.winnerIndex * seg + seg / 2 + spin.rotation) % 360;
        if (offset > 180) offset -= 360;
        expect(Math.abs(offset)).toBeLessThanOrEqual(seg * 0.23);
        counts[spin.winnerIndex]++;
        ok(finishStarterSpin(state));
        expect(state.currentPlayerId).toBe(spin.winnerId);
      }
      // Every player can win, and no player is favoured noticeably.
      const expected = trials / n;
      for (c = 0; c < n; c++) {
        expect(counts[c]).toBeGreaterThan(0);
        expect(counts[c]).toBeGreaterThan(expected * 0.55);
        expect(counts[c]).toBeLessThan(expected * 1.45);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Turn flow
// ---------------------------------------------------------------------------

describe('turn actions', () => {
  function setupTurnGame(): { state: GameState; rng: ReturnType<typeof createRng> } {
    const g = makePlayingGame(['Anna', 'Ben']);
    setValues(g.state, 'p1', [1, 2, 3, 4, 5, 6, 7, 8, 9], [0, 1, 2, 3, 4, 5, 6]);
    setValues(g.state, 'p2', [1, 1, 1, 1, 1, 1, 1, 1, 1], [0, 1, 2, 3, 4, 5, 6]);
    const top = c('red', 4);
    g.state.discardPile.push(top);
    giveTurn(g.state, 'p1');
    return g;
  }

  it('rejects actions from the wrong player, out of turn or in the wrong phase', () => {
    const { state, rng } = setupTurnGame();
    const wrong = applyAction(state, { type: 'draw', playerId: 'p2' }, rng);
    expect(wrong.ok).toBe(false);
    if (!wrong.ok) expect(wrong.code).toBe('not_your_turn');
    const swapEarly = applyAction(state, { type: 'swap', playerId: 'p1', index: 0 }, rng);
    expect(swapEarly.ok).toBe(false);
    if (!swapEarly.ok) expect(swapEarly.code).toBe('no_pending');
    const revealInPlay = applyAction(state, { type: 'revealInitial', playerId: 'p1', cells: [0, 1] }, rng);
    expect(revealInPlay.ok).toBe(false);
  });

  it('draws a secret card and swaps it with an open or hidden cell', () => {
    const { state, rng } = setupTurnGame();
    const drawCountBefore = state.drawPile.length;
    ok(applyAction(state, { type: 'draw', playerId: 'p1' }, rng));
    expect(state.drawPile).toHaveLength(drawCountBefore - 1);
    expect(state.pending).toBeTruthy();
    expect(state.pending && state.pending.source).toBe('draw');
    const drawn = state.pending!.card;
    const oldCard = state.players[0].grid[4] as Card;
    expect(state.currentPlayerId).toBe('p1');

    // A second draw or taking the discard is not allowed while holding a card.
    const twice = applyAction(state, { type: 'draw', playerId: 'p1' }, rng);
    expect(twice.ok).toBe(false);
    if (!twice.ok) expect(twice.code).toBe('pending');
    expect(applyAction(state, { type: 'takeDiscard', playerId: 'p1' }, rng).ok).toBe(false);

    ok(applyAction(state, { type: 'swap', playerId: 'p1', index: 4 }, rng));
    expect(state.pending).toBeNull();
    expect(state.players[0].grid[4]).toEqual(drawn);
    expect(state.players[0].revealed[4]).toBe(true);
    expect(state.discardPile[state.discardPile.length - 1]).toEqual(oldCard);
    expect(state.currentPlayerId).toBe('p2');
  });

  it('can swap a drawn card into a hidden cell and reveals it', () => {
    const { state, rng } = setupTurnGame();
    ok(applyAction(state, { type: 'draw', playerId: 'p1' }, rng));
    const drawn = state.pending!.card;
    const oldHidden = state.players[0].grid[8] as Card;
    expect(state.players[0].revealed[8]).toBe(false);
    ok(applyAction(state, { type: 'swap', playerId: 'p1', index: 8 }, rng));
    expect(state.players[0].grid[8]).toEqual(drawn);
    expect(state.players[0].revealed[8]).toBe(true);
    expect(state.discardPile[state.discardPile.length - 1]).toEqual(oldHidden);
    expect(state.currentPlayerId).toBe('p2');
  });

  it('rejects invalid swap cells and keeps the pending card', () => {
    const { state, rng } = setupTurnGame();
    setGrid(state, 'p1', [safeCards([1, 2, 3, 4, 5, 6, 7, 8, 9])[0], null, null, null, null, null, null, null, null], [0]);
    ok(applyAction(state, { type: 'draw', playerId: 'p1' }, rng));
    const pendingBefore = state.pending!.card.id;
    const bad = [-1, 9, 1, 2.5, 0];
    for (const idx of [ -1, 9, 2, 4 ]) {
      const res = applyAction(state, { type: 'swap', playerId: 'p1', index: idx }, rng);
      expect(res.ok).toBe(false);
    }
    const float = applyAction(state, { type: 'swap', playerId: 'p1', index: 2.5 }, rng);
    expect(float.ok).toBe(false);
    expect(state.pending!.card.id).toBe(pendingBefore);
    expect(state.currentPlayerId).toBe('p1');
    ok(applyAction(state, { type: 'swap', playerId: 'p1', index: 0 }, rng));
  });

  it('drawing then discarding reveals a hidden card and passes the turn', () => {
    const { state, rng } = setupTurnGame();
    ok(applyAction(state, { type: 'draw', playerId: 'p1' }, rng));
    const drawn = state.pending!.card;
    const hidden = state.players[0].grid[8] as Card;
    expect(state.players[0].revealed[8]).toBe(false);
    ok(applyAction(state, { type: 'discardReveal', playerId: 'p1', index: 8 }, rng));
    expect(state.pending).toBeNull();
    expect(state.discardPile[state.discardPile.length - 1]).toEqual(drawn);
    expect(state.players[0].grid[8]).toEqual(hidden);
    expect(state.players[0].revealed[8]).toBe(true);
    expect(state.currentPlayerId).toBe('p2');
  });

  it('requires a hidden cell for discard + reveal and rejects bad indices', () => {
    const { state, rng } = setupTurnGame();
    ok(applyAction(state, { type: 'draw', playerId: 'p1' }, rng));
    const openCell = applyAction(state, { type: 'discardReveal', playerId: 'p1', index: 0 }, rng);
    expect(openCell.ok).toBe(false);
    if (!openCell.ok) expect(openCell.code).toBe('invalid_cell');
    expect(applyAction(state, { type: 'discardReveal', playerId: 'p1', index: 99 }, rng).ok).toBe(false);
    // Pending card must still be held after a rejected action.
    expect(state.pending).not.toBeNull();
    expect(state.currentPlayerId).toBe('p1');
  });

  it('takes the top discard card and forces a swap (no discard + reveal)', () => {
    const { state, rng } = setupTurnGame();
    const top = state.discardPile[state.discardPile.length - 1];
    const countBefore = state.discardPile.length;
    ok(applyAction(state, { type: 'takeDiscard', playerId: 'p1' }, rng));
    expect(state.discardPile).toHaveLength(countBefore - 1);
    expect(state.pending).toMatchObject({ source: 'discard', playerId: 'p1' });
    expect(state.pending!.card).toEqual(top);

    const forbidden = applyAction(state, { type: 'discardReveal', playerId: 'p1', index: 8 }, rng);
    expect(forbidden.ok).toBe(false);
    if (!forbidden.ok) expect(forbidden.code).toBe('not_allowed');
    expect(state.pending).not.toBeNull();

    const old = state.players[0].grid[0] as Card;
    ok(applyAction(state, { type: 'swap', playerId: 'p1', index: 0 }, rng));
    expect(state.players[0].grid[0]).toEqual(top);
    expect(state.players[0].revealed[0]).toBe(true);
    expect(state.discardPile[state.discardPile.length - 1]).toEqual(old);
    expect(state.currentPlayerId).toBe('p2');
  });

  it('wraps turn order from the last seat back to the first', () => {
    const { state, rng } = makePlayingGame(['Anna', 'Ben', 'Clara']);
    state.players.forEach(function (p, i) { setValues(state, p.id, [1, 2, 3, 4, 5, 6, 7, 8, 9], [0, 1, 2, 3, 4, 5, 6].map(function (x) { return x; })); void i; });
    giveTurn(state, 'p3');
    ok(applyAction(state, { type: 'draw', playerId: 'p3' }, rng));
    ok(applyAction(state, { type: 'discardReveal', playerId: 'p3', index: 8 }, rng));
    expect(state.currentPlayerId).toBe('p1');
  });

  it('refills an empty draw pile from the discard pile and keeps the top discard card', () => {
    const { state, rng } = makePlayingGame(['Anna', 'Ben']);
    setValues(state, 'p1', [1, 2, 3, 4, 5, 6, 7, 8, 9], [0, 1, 2, 3, 4, 5, 6]);
    setValues(state, 'p2', [1, 1, 1, 1, 1, 1, 1, 1, 1], [0, 1, 2, 3, 4, 5, 6]);
    const a = c('red', 1);
    const b = c('blue', 2);
    const top = c('yellow', 7);
    state.discardPile = [a, b, top];
    state.drawPile = [];
    giveTurn(state, 'p1');
    ok(applyAction(state, { type: 'draw', playerId: 'p1' }, rng));
    expect(state.discardPile).toEqual([top]);
    expect(state.drawPile).toHaveLength(1);
    const drawn = state.pending!.card;
    expect([a.id, b.id]).toContain(drawn.id);
    expect(drawn.id).not.toBe(top.id);
  });
});

// ---------------------------------------------------------------------------
// HILO
// ---------------------------------------------------------------------------

describe('HILO detection and removal', () => {
  it('recognises all 8 lines only when three open cards share a colour', () => {
    expect(HILO_LINES).toHaveLength(8);
    HILO_LINES.forEach(function (line) {
      const grid: (Card | null)[] = [null, null, null, null, null, null, null, null, null];
      const revealed: boolean[] = [false, false, false, false, false, false, false, false, false];
      line.forEach(function (cell, i) {
        grid[cell] = { id: 'x' + String(i), color: 'green', value: i };
        revealed[cell] = true;
      });
      expect(findHiloLines(grid, revealed)).toEqual([line]);
      // One card face down breaks the HILO.
      revealed[line[0]] = false;
      expect(findHiloLines(grid, revealed)).toEqual([]);
      revealed[line[0]] = true;
      // Different colour breaks the HILO.
      (grid[line[2]] as Card).color = 'blue';
      expect(findHiloLines(grid, revealed)).toEqual([]);
      // Empty cell breaks the HILO.
      grid[line[2]] = null;
      expect(findHiloLines(grid, revealed)).toEqual([]);
    });
  });

  it('does not count three face-down cards of the same colour as HILO', () => {
    const grid = safeCards([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    grid[0] = c('red', 1);
    grid[1] = c('red', 2);
    grid[2] = c('red', 3);
    const revealed = [false, false, false, true, true, true, true, true, true];
    expect(findHiloLines(grid, revealed)).toEqual([]);
  });

  it('removes a row on reveal and puts the lowest card on top of the discard pile', () => {
    const { state, rng } = makePlayingGame(['Anna', 'Ben']);
    const cards = safeCards([1, 1, 1, 5, 4, 2, 0, 3, 3]);
    cards[0] = c('red', 1);
    cards[1] = c('red', 2);
    cards[2] = c('red', 3);
    setGrid(state, 'p1', cards, [0, 1, 3, 4, 5, 6, 7]); // cell 8 hidden, cell 2 hidden
    setValues(state, 'p2', [0, 0, 0, 0, 0, 0, 0, 0, 0], [0, 1, 2, 3, 4, 5, 6]);
    giveTurn(state, 'p1');
    ok(applyAction(state, { type: 'draw', playerId: 'p1' }, rng));
    ok(applyAction(state, { type: 'discardReveal', playerId: 'p1', index: 2 }, rng));

    const p1 = state.players[0];
    // The cleared top row slides the two rows below upward (columns compact).
    expect(p1.grid.slice(0, 6)).toEqual([cards[3], cards[4], cards[5], cards[6], cards[7], cards[8]]);
    expect(p1.grid.slice(6)).toEqual([null, null, null]);
    expect(p1.revealed).toEqual([true, true, true, true, true, false, false, false, false]);
    expect(hiddenCount(p1)).toBe(1);
    expect(occupiedCount(p1)).toBe(6);
    expect(openCount(p1)).toBe(5);
    expect(state.discardPile[state.discardPile.length - 1]).toEqual(cards[0]); // red 1
    expect(state.discardPile[state.discardPile.length - 2]).toEqual(cards[1]); // red 2
    expect(state.discardPile[state.discardPile.length - 3]).toEqual(cards[2]); // red 3
    expect(state.currentPlayerId).toBe('p2');
    expect(hasNoHidden(p1)).toBe(false);
    expect(state.phase).toBe('playing');
    const hilo = state.events.filter(function (e) { return e.type === 'hilo'; });
    expect(hilo).toHaveLength(1);
    expect(hilo[0].cells).toEqual([0, 1, 2]);
    expect(hilo[0].direction).toBe('vertical');
    expect(hilo[0].cards).toEqual([cards[0], cards[1], cards[2]]);
    expect(hilo[0].moves && hilo[0].moves.length).toBe(6);
    expect(deckTotal(state)).toBe(104);
  });

  it('removes columns and both diagonals with the lowest card on top', () => {
    const cases: { cells: number[]; values: number[]; min: number }[] = [
      { cells: [0, 3, 6], values: [7, 2, 9], min: 2 },
      { cells: [1, 4, 7], values: [11, 4, 7], min: 4 },
      { cells: [2, 5, 8], values: [3, 8, 0], min: 0 },
      { cells: [0, 4, 8], values: [5, 1, 4], min: 1 },
      { cells: [2, 4, 6], values: [9, 2, 6], min: 2 },
    ];
    cases.forEach(function (tc) {
      const { state } = makePlayingGame(['Anna', 'Ben']);
      const cards = safeCards([10, 10, 10, 10, 10, 10, 10, 10, 10]);
      tc.cells.forEach(function (cell, i) {
        cards[cell] = c(tc.cells[0] === 0 && tc.cells[2] === 8 ? 'blue' : tc.cells[0] === 2 && tc.cells[2] === 6 ? 'navy' : 'pink', tc.values[i]);
      });
      const p1 = setGrid(state, 'p1', cards, tc.cells);
      const removedIds = tc.cells.map(function (cell) { return cards[cell].id; });
      const before = state.discardPile.length;
      const outcome = resolveHilos(state, p1, false);
      expect(outcome).not.toBeNull();
      expect(outcome!.cells).toEqual(tc.cells.slice().sort(function (a, b) { return a - b; }));
      // Removed cards left the grid; the other six slid together without gaps.
      p1.grid.forEach(function (card) {
        if (card) expect(removedIds).not.toContain(card.id);
      });
      expect(occupiedCount(p1)).toBe(6);
      expect(outcome!.waves[0].direction).toBe(tc.cells[1] - tc.cells[0] === 3 ? 'horizontal' : 'vertical');
      expect(state.discardPile).toHaveLength(before + 3);
      expect(state.discardPile[state.discardPile.length - 1].value).toBe(tc.min);
      expect(state.discardPile[state.discardPile.length - 1].color).toBe(cards[tc.cells[0]].color);
    });
  });

  it('triggers HILO when a swapped card placed on a hidden cell completes a row', () => {
    const { state, rng } = makePlayingGame(['Anna', 'Ben']);
    const cards = safeCards([1, 1, 1, 5, 4, 2, 0, 3, 3]);
    cards[0] = c('red', 1);
    cards[1] = c('red', 2);
    cards[2] = c('pink', 9); // hidden
    setGrid(state, 'p1', cards, [0, 1, 3, 4, 5, 6, 7]);
    setValues(state, 'p2', [0, 0, 0, 0, 0, 0, 0, 0, 0], [0, 1, 2, 3, 4, 5, 6]);
    const red5 = c('red', 5);
    state.discardPile.push(red5);
    giveTurn(state, 'p1');
    ok(applyAction(state, { type: 'takeDiscard', playerId: 'p1' }, rng));
    ok(applyAction(state, { type: 'swap', playerId: 'p1', index: 2 }, rng));
    const p1 = state.players[0];
    expect(occupiedCount(p1)).toBe(6);
    expect(p1.grid.slice(0, 6).every(function (card) { return card !== null; })).toBe(true);
    expect(p1.grid[0]).toEqual(cards[3]);
    // The old hidden ink 9 went to the discard first; HILO cards were placed above it.
    expect(state.discardPile[state.discardPile.length - 4]).toEqual(cards[2]);
    expect(state.discardPile[state.discardPile.length - 1]).toEqual(cards[0]); // red 1 on top
  });

  it('removes all cells of overlapping HILO lines and puts the lowest removed card on top', () => {
    const { state } = makePlayingGame(['Anna', 'Ben']);
    const cards: (Card | null)[] = [null, null, null, null, null, null, null, null, null];
    cards[1] = c('red', 6);
    cards[3] = c('red', 3);
    cards[4] = c('red', 4);
    cards[5] = c('red', 2);
    cards[7] = c('red', 7);
    const p1 = setGrid(state, 'p1', cards, [1, 3, 4, 5, 7]);
    const outcome = resolveHilos(state, p1, false);
    expect(outcome!.cells).toEqual([1, 3, 4, 5, 7]);
    // Event cards follow the ascending cell order.
    expect(outcome!.cards.map(function (x) { return x.value; })).toEqual([6, 3, 4, 2, 7]);
    // Discard order still puts the lowest removed card on top.
    expect(state.discardPile[state.discardPile.length - 1].value).toBe(2);
    expect(state.discardPile[state.discardPile.length - 2].value).toBe(3);
    expect(outcome!.waves[0].direction).toBe('vertical');
    expect(occupiedCount(p1)).toBe(0);
  });

  it('removes all nine cards of a single-colour layout', () => {
    const { state } = makePlayingGame(['Anna', 'Ben']);
    const vals = [8, 3, 5, 1, 7, 2, 6, 4, 0];
    const cards = vals.map(function (v) { return c('green', v); });
    const p1 = setGrid(state, 'p1', cards, allCells());
    const outcome = resolveHilos(state, p1, false);
    expect(outcome!.cells).toEqual(allCells());
    expect(occupiedCount(p1)).toBe(0);
    expect(state.discardPile[state.discardPile.length - 1].value).toBe(0);
    expect(hasNoHidden(p1)).toBe(true);
  });

  it('does not remove different-coloured lines and leaves no HILO unresolved', () => {
    const { state } = makePlayingGame(['Anna', 'Ben']);
    const cards = safeCards([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    cards[0] = c('red', 1);
    cards[1] = c('red', 2);
    cards[2] = c('blue', 3);
    const p1 = setGrid(state, 'p1', cards, allCells());
    expect(resolveHilos(state, p1, false)).toBeNull();
    expect(occupiedCount(p1)).toBe(9);
  });
});

describe('HILO compaction and diagonal direction choice', () => {
  function ids(grid: (Card | null)[]): (string | null)[] {
    return grid.map(function (card) { return card ? card.id : null; });
  }

  it('recognises line kinds and picks the automatic direction', () => {
    expect(hasDiagonalHilo([[0, 1, 2]])).toBe(false);
    expect(hasDiagonalHilo([[0, 3, 6]])).toBe(false);
    expect(hasDiagonalHilo([[0, 4, 8]])).toBe(true);
    expect(hasDiagonalHilo([[2, 4, 6]])).toBe(true);
    // Rows slide vertically (columns pack up), columns slide horizontally (rows pack left).
    expect(autoHiloDirection([[0, 1, 2]])).toBe('vertical');
    expect(autoHiloDirection([[0, 3, 6]])).toBe('horizontal');
    expect(autoHiloDirection([[0, 4, 8]])).toBe('vertical');
    expect(autoHiloDirection([[0, 1, 2], [0, 3, 6]])).toBe('vertical');
  });

  it('slides a cleared diagonal into two full rows (vertical) or two full columns (horizontal)', () => {
    const cards = safeCards([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const grid: (Card | null)[] = cards.slice();
    grid[0] = null;
    grid[4] = null;
    grid[8] = null;
    const revealed = [false, true, true, true, false, true, false, true, false];
    // Vertical: columns pack upward, empty rows disappear.
    const vert = compactGrid(grid, revealed, 'vertical');
    expect(ids(vert.grid)).toEqual([
      cards[3].id, cards[1].id, cards[2].id,
      cards[6].id, cards[7].id, cards[5].id,
      null, null, null,
    ]);
    // Two closed rows of three, no gaps.
    expect(vert.grid.slice(0, 6).every(function (card) { return card !== null; })).toBe(true);
    expect(vert.grid.slice(6)).toEqual([null, null, null]);
    // Hidden/revealed flags travel with their card (card 6 was face down).
    expect(vert.revealed[3]).toBe(false);
    expect(vert.revealed[0]).toBe(true);
    expect(vert.moves).toEqual([
      { from: 3, to: 0, card: cards[3] },
      { from: 6, to: 3, card: cards[6] },
      { from: 7, to: 4, card: cards[7] },
    ]);

    // Horizontal: rows pack left, empty columns disappear.
    const horiz = compactGrid(grid, revealed, 'horizontal');
    expect(ids(horiz.grid)).toEqual([
      cards[1].id, cards[2].id, null,
      cards[3].id, cards[5].id, null,
      cards[6].id, cards[7].id, null,
    ]);
    expect(horiz.moves).toEqual([
      { from: 1, to: 0, card: cards[1] },
      { from: 2, to: 1, card: cards[2] },
      { from: 5, to: 4, card: cards[5] },
    ]);
  });

  it('removes empty rows when sliding vertically and empty columns when sliding horizontally', () => {
    const cards = safeCards([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    // Cross HILO (cells 0,1,2 and 0,3,6 removed): remaining 4,5,7,8.
    const grid: (Card | null)[] = [null, null, null, null, cards[4], cards[5], null, cards[7], cards[8]];
    const rev = [false, false, false, false, true, true, false, true, true];
    const vert = compactGrid(grid, rev, 'vertical');
    expect(ids(vert.grid)).toEqual([
      cards[4].id, cards[5].id, null,
      cards[7].id, cards[8].id, null,
      null, null, null,
    ]);
    const horiz = compactGrid(grid, rev, 'horizontal');
    expect(ids(horiz.grid)).toEqual([
      cards[4].id, cards[5].id, null,
      cards[7].id, cards[8].id, null,
      null, null, null,
    ]);
  });

  function setupDiagonalTurn(direction: 'horizontal' | 'vertical'): { state: GameState; rng: ReturnType<typeof createRng> } {
    const g = makePlayingGame(['Anna', 'Ben']);
    const cards = safeCards([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    cards[0] = c('red', 1);
    cards[4] = c('red', 4);
    // cell 8 is hidden (blue); the discard top red 9 completes the diagonal.
    setGrid(g.state, 'p1', cards, [0, 1, 2, 3, 4, 5, 6, 7]);
    setValues(g.state, 'p2', [0, 0, 0, 0, 0, 0, 0, 0, 0], [0, 1, 2, 3, 4, 5, 6]);
    g.state.discardPile = [c('red', 9)];
    giveTurn(g.state, 'p1');
    ok(applyAction(g.state, { type: 'takeDiscard', playerId: 'p1' }, g.rng));
    ok(applyAction(g.state, { type: 'swap', playerId: 'p1', index: 8 }, g.rng));
    const p1 = g.state.players[0];
    expect(g.state.pendingHilo).toMatchObject({ playerId: 'p1', cells: [0, 4, 8], diagonal: true });
    expect(g.state.pendingHilo!.cards.map(function (x) { return x.value; })).toEqual([1, 4, 9]);
    expect(g.state.pendingHilo!.lines).toEqual([[0, 4, 8]]);
    expect(g.state.currentPlayerId).toBe('p1');
    const pendingEvents = g.state.events.filter(function (e) { return e.type === 'hiloPending'; });
    expect(pendingEvents).toHaveLength(1);
    expect(pendingEvents[0].cells).toEqual([0, 4, 8]);
    expect(pendingEvents[0].lines).toEqual([[0, 4, 8]]);
    expect(g.state.events.some(function (e) { return e.type === 'hilo'; })).toBe(false);
    // The three cards are already gone from the grid before the direction is chosen.
    expect(p1.grid[0]).toBeNull();
    expect(p1.grid[4]).toBeNull();
    expect(p1.grid[8]).toBeNull();
    expect(occupiedCount(p1)).toBe(6);
    expect(hiddenCount(p1)).toBe(0);
    // They sit on the discard pile: highest first, lowest (red 1) on top.
    expect(g.state.discardPile.slice(-3).map(function (x) { return x.value; })).toEqual([9, 4, 1]);
    expect(g.state.discardPile[g.state.discardPile.length - 1]).toEqual(cards[0]);
    expect(deckTotal(g.state)).toBe(104);
    // No other action is allowed while the direction is open.
    const draw = applyAction(g.state, { type: 'draw', playerId: 'p1' }, g.rng);
    expect(draw.ok).toBe(false);
    if (!draw.ok) expect(draw.code).toBe('hilo_choice');
    const early = applyAction(g.state, { type: 'swap', playerId: 'p1', index: 0 }, g.rng);
    expect(early.ok).toBe(false);
    if (!early.ok) expect(early.code).toBe('hilo_choice');
    const foreign = applyAction(g.state, { type: 'resolveHilo', playerId: 'p2', direction: direction }, g.rng);
    expect(foreign.ok).toBe(false);
    if (!foreign.ok) expect(foreign.code).toBe('not_your_turn');
    const badDirs: any[] = ['diagonal', 'up', 'left'];
    badDirs.forEach(function (dir) {
      const badDir = applyAction(g.state, { type: 'resolveHilo', playerId: 'p1', direction: dir }, g.rng);
      expect(badDir.ok).toBe(false);
      if (!badDir.ok) expect(badDir.code).toBe('invalid_direction');
    });
    expect(g.state.pendingHilo).not.toBeNull();
    return g;
  }

  it('removes the diagonal first and slides horizontally on request', () => {
    const g = setupDiagonalTurn('horizontal');
    const p1 = g.state.players[0];
    const old = p1.grid.slice();
    ok(applyAction(g.state, { type: 'resolveHilo', playerId: 'p1', direction: 'horizontal' }, g.rng));
    expect(g.state.pendingHilo).toBeNull();
    const hilo = g.state.events.filter(function (e) { return e.type === 'hilo'; });
    expect(hilo).toHaveLength(1);
    expect(hilo[0].cells).toEqual([0, 4, 8]);
    expect((hilo[0].cards || []).map(function (x) { return x.value; })).toEqual([1, 4, 9]);
    expect(hilo[0].direction).toBe('horizontal');
    expect(hilo[0].alreadyRemoved).toBe(true);
    expect(hilo[0].moves).toEqual([
      { from: 1, to: 0, card: old[1] as Card },
      { from: 2, to: 1, card: old[2] as Card },
      { from: 5, to: 4, card: old[5] as Card },
    ]);
    // Rows slide left: cells 0,1 <- old 1,2; 3,4 <- old 3,5; 6,7 <- old 6,7.
    expect(p1.grid.slice(0, 8).map(function (card) { return card ? card.id : null; })).toEqual([
      (old[1] as Card).id, (old[2] as Card).id, null, (old[3] as Card).id, (old[5] as Card).id, null, (old[6] as Card).id, (old[7] as Card).id,
    ]);
    expect(p1.grid[8]).toBeNull();
    expect(occupiedCount(p1)).toBe(6);
    expect(g.state.currentPlayerId).toBe('p2');
    expect(deckTotal(g.state)).toBe(104);
    expect(g.state.events.filter(function (e) { return e.type === 'hilo'; })).toHaveLength(1);
  });

  it('removes the diagonal first and slides vertically on request', () => {
    const g = setupDiagonalTurn('vertical');
    const p1 = g.state.players[0];
    const old = p1.grid.slice();
    ok(applyAction(g.state, { type: 'resolveHilo', playerId: 'p1', direction: 'vertical' }, g.rng));
    // Columns slide up: col0 <- old 3,6; col1 <- old 1,7; col2 <- old 2,5.
    expect(p1.grid.slice(0, 6).map(function (card) { return card ? card.id : null; })).toEqual([
      (old[3] as Card).id, (old[1] as Card).id, (old[2] as Card).id, (old[6] as Card).id, (old[7] as Card).id, (old[5] as Card).id,
    ]);
    expect(p1.grid.slice(6)).toEqual([null, null, null]);
    expect(occupiedCount(p1)).toBe(6);
    expect(p1.grid.slice(0, 6).every(function (card) { return card !== null; })).toBe(true);
    const hilo = g.state.events.filter(function (e) { return e.type === 'hilo'; });
    expect(hilo).toHaveLength(1);
    expect(hilo[0].direction).toBe('vertical');
    expect(hilo[0].alreadyRemoved).toBe(true);
    expect(hilo[0].moves).toEqual([
      { from: 3, to: 0, card: old[3] as Card },
      { from: 6, to: 3, card: old[6] as Card },
      { from: 7, to: 4, card: old[7] as Card },
    ]);
    expect(g.state.currentPlayerId).toBe('p2');
    expect(g.state.events.filter(function (e) { return e.type === 'hilo'; })).toHaveLength(1);
  });

  it('auto-slides straight HILOs without asking for a direction', () => {
    const g = makePlayingGame(['Anna', 'Ben']);
    const cards = safeCards([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    cards[0] = c('green', 1);
    cards[1] = c('green', 2);
    cards[2] = c('green', 3);
    const p1 = setGrid(g.state, 'p1', cards, [0, 1, 2, 3, 4, 5, 6, 7]);
    const outcome = resolveHilos(g.state, p1, false);
    expect(outcome).not.toBeNull();
    expect(outcome!.waves).toHaveLength(1);
    expect(outcome!.waves[0].direction).toBe('vertical');
    expect(occupiedCount(p1)).toBe(6);
    // Column HILO: cells 0,3,6 slide horizontally (rows pack left).
    const g2 = makePlayingGame(['Anna', 'Ben']);
    const cards2 = safeCards([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    cards2[0] = c('green', 1);
    cards2[3] = c('green', 2);
    cards2[6] = c('green', 3);
    const p2 = setGrid(g2.state, 'p1', cards2, [0, 1, 2, 3, 4, 5, 6, 7]);
    const outcome2 = resolveHilos(g2.state, p2, false);
    expect(outcome2!.waves[0].direction).toBe('horizontal');
    // Rows pack left and empty rows disappear: first row <- old 1,2; ...
    expect(p2.grid[0]).toEqual(cards2[1]);
    expect(p2.grid[2]).toBeNull();
    expect(occupiedCount(p2)).toBe(6);
  });

  it('cascades when sliding creates a new line', () => {
    const g = makePlayingGame(['Anna', 'Ben']);
    const cards = safeCards([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    cards[0] = c('red', 1);
    cards[4] = c('red', 4);
    cards[8] = c('red', 8);
    // Blue row 1,2,3 and green row 5,6,7: sliding the red diagonal vertically
    // produces a blue row, then a green row, then an empty layout.
    cards[1] = c('blue', 1);
    cards[2] = c('blue', 2);
    cards[3] = c('blue', 3);
    cards[5] = c('green', 5);
    cards[6] = c('green', 6);
    cards[7] = c('green', 7);
    const p1 = setGrid(g.state, 'p1', cards, allCells());
    const outcome = resolveHilos(g.state, p1, false);
    expect(outcome).not.toBeNull();
    // Wave 1 clears the red diagonal; sliding up makes a blue row and a green
    // row at the same time, so wave 2 clears both and the layout is empty.
    expect(outcome!.waves).toHaveLength(2);
    expect(outcome!.waves[0].direction).toBe('vertical');
    expect(outcome!.waves[0].cells).toEqual([0, 4, 8]);
    expect(outcome!.waves[1].cells).toEqual([0, 1, 2, 3, 4, 5]);
    expect(outcome!.waves[1].cards.map(function (x) { return x.color; })).toEqual(['blue', 'blue', 'blue', 'green', 'green', 'green']);
    expect(outcome!.waves[1].direction).toBe('vertical');
    expect(occupiedCount(p1)).toBe(0);
    expect(deckTotal(g.state)).toBe(104);
    expect(g.state.events.filter(function (e) { return e.type === 'hilo'; })).toHaveLength(2);
  });

  it('cascades after the direction choice in both directions', () => {
    function setupDiagonalWith(cards: Card[]): { state: GameState; rng: ReturnType<typeof createRng> } {
      const g = makePlayingGame(['Anna', 'Ben']);
      setGrid(g.state, 'p1', cards, [0, 1, 2, 3, 4, 5, 6, 7]); // cell 8 hidden
      setValues(g.state, 'p2', [0, 0, 0, 0, 0, 0, 0, 0, 0], [0, 1, 2, 3, 4, 5, 6]);
      g.state.discardPile = [c('red', 9)];
      giveTurn(g.state, 'p1');
      ok(applyAction(g.state, { type: 'takeDiscard', playerId: 'p1' }, g.rng));
      ok(applyAction(g.state, { type: 'swap', playerId: 'p1', index: 8 }, g.rng));
      expect(g.state.pendingHilo).toMatchObject({ playerId: 'p1', cells: [0, 4, 8] });
      return g;
    }

    // Vertical choice: sliding up forms a blue row and a green row at once,
    // so a second (automatic) wave clears both and the layout is empty.
    const cardsV = safeCards([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    cardsV[0] = c('red', 1);
    cardsV[4] = c('red', 4);
    cardsV[1] = c('blue', 1);
    cardsV[2] = c('blue', 2);
    cardsV[3] = c('blue', 3);
    cardsV[5] = c('green', 5);
    cardsV[6] = c('green', 6);
    cardsV[7] = c('green', 7);
    const gv = setupDiagonalWith(cardsV);
    ok(applyAction(gv.state, { type: 'resolveHilo', playerId: 'p1', direction: 'vertical' }, gv.rng));
    const hiloV = gv.state.events.filter(function (e) { return e.type === 'hilo'; });
    expect(hiloV).toHaveLength(2);
    expect(hiloV[0].cells).toEqual([0, 4, 8]);
    expect(hiloV[0].direction).toBe('vertical');
    expect(hiloV[0].alreadyRemoved).toBe(true);
    expect(hiloV[1].cells).toEqual([0, 1, 2, 3, 4, 5]);
    expect(hiloV[1].direction).toBe('vertical');
    expect((hiloV[1].cards || []).map(function (x) { return x.color; })).toEqual(['blue', 'blue', 'blue', 'green', 'green', 'green']);
    expect(occupiedCount(gv.state.players[0])).toBe(0);
    expect(deckTotal(gv.state)).toBe(104);

    // Horizontal choice: rows pack left into a blue and a green column, which
    // clear together in one automatic cascade wave and leave the layout empty.
    const cardsH = safeCards([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    cardsH[0] = c('red', 1);
    cardsH[4] = c('red', 4);
    cardsH[1] = c('blue', 1);
    cardsH[3] = c('blue', 3);
    cardsH[6] = c('blue', 6);
    cardsH[2] = c('green', 2);
    cardsH[5] = c('green', 5);
    cardsH[7] = c('green', 7);
    const gh = setupDiagonalWith(cardsH);
    ok(applyAction(gh.state, { type: 'resolveHilo', playerId: 'p1', direction: 'horizontal' }, gh.rng));
    const hiloH = gh.state.events.filter(function (e) { return e.type === 'hilo'; });
    expect(hiloH).toHaveLength(2);
    expect(hiloH[0].cells).toEqual([0, 4, 8]);
    expect(hiloH[0].direction).toBe('horizontal');
    expect(hiloH[0].alreadyRemoved).toBe(true);
    expect(hiloH[1].cells).toEqual([0, 1, 3, 4, 6, 7]);
    expect(hiloH[1].lines).toEqual([[0, 3, 6], [1, 4, 7]]);
    expect(hiloH[1].direction).toBe('horizontal');
    expect((hiloH[1].cards || []).map(function (x) { return x.color; })).toEqual(['blue', 'green', 'blue', 'green', 'blue', 'green']);
    expect(occupiedCount(gh.state.players[0])).toBe(0);
    expect(deckTotal(gh.state)).toBe(104);
  });
});

// ---------------------------------------------------------------------------
// Round end and scoring through the engine
// ---------------------------------------------------------------------------

describe('round end', () => {
  /** P1 (ender) has 8 open cells and 1 hidden card, raw sum 17. */
  function setupEnderRound(p2Values: number[], p3Values?: number[]): { state: GameState; rng: ReturnType<typeof createRng> } {
    const names = p3Values ? ['Anna', 'Ben', 'Clara'] : ['Anna', 'Ben'];
    const g = makePlayingGame(names, 77);
    // P1 values: 0+1+1+2+2+3+3 = 12 open, + 5 hidden = 17 raw.
    setValues(g.state, 'p1', [0, 1, 1, 2, 2, 3, 3, 5, 0], [0, 1, 2, 3, 4, 5, 6]);
    findPlayer(g.state, 'p1')!.grid[8] = null;
    setValues(g.state, 'p2', p2Values, [0, 1]);
    if (p3Values) setValues(g.state, 'p3', p3Values, [0, 1]);
    giveTurn(g.state, 'p1');
    return g;
  }

  it('ends the round after every other player had exactly one more turn', () => {
    const { state, rng } = setupEnderRound([1, 1, 1, 1, 1, 1, 1, 1, 1]); // raw 9
    // P1 draws, discards, reveals last hidden card (cell 7) -> triggers last turns.
    ok(applyAction(state, { type: 'draw', playerId: 'p1' }, rng));
    ok(applyAction(state, { type: 'discardReveal', playerId: 'p1', index: 7 }, rng));
    expect(state.phase).toBe('playing');
    expect(state.finishing).toEqual({ enderId: 'p1', turnsLeft: 1 });
    expect(state.currentPlayerId).toBe('p2');
    expect(hasNoHidden(state.players[0])).toBe(true);
    expect(state.roundResult).toBeNull();
    expect(state.totals.p1).toBe(0);
    const lastRoundEvents = state.events.filter(function (e) { return e.type === 'lastRound'; });
    expect(lastRoundEvents).toHaveLength(1);
    expect(lastRoundEvents[0].playerId).toBe('p1');
    expect(lastRoundEvents[0].name).toBe('Anna');

    // P2 takes the one allowed last turn.
    ok(applyAction(state, { type: 'draw', playerId: 'p2' }, rng));
    expect(state.phase).toBe('playing');
    ok(applyAction(state, { type: 'discardReveal', playerId: 'p2', index: 2 }, rng));

    expect(state.phase).toBe('roundEnd');
    expect(state.currentPlayerId).toBeNull();
    expect(state.finishing).toBeNull();
    expect(state.starterId).toBeNull();
    expect(state.roundResult).not.toBeNull();
    expect(state.history).toHaveLength(1);

    const result = state.roundResult!;
    expect(result.roundNumber).toBe(1);
    expect(result.enderId).toBe('p1');
    expect(result.gameOver).toBe(false);
    expect(result.championIds).toEqual([]);
    const r1 = result.results[0];
    const r2 = result.results[1];
    expect(r1.raw).toBe(17);
    expect(r2.raw).toBe(9);
    // Per-card values for the animated score reveal add up to the raw sum.
    expect(r1.cardValues).toEqual([0, 1, 1, 2, 2, 3, 3, 5]);
    expect(r1.cardValues.reduce(function (a, b) { return a + b; }, 0)).toBe(17);
    expect(r2.cardValues).toHaveLength(9);
    expect(r2.cardValues.reduce(function (a, b) { return a + b; }, 0)).toBe(9);
    // Ender is not the lowest -> doubled.
    expect(r1.points).toBe(34);
    expect(r1.doubled).toBe(true);
    expect(r1.reason).toBe(REASON_NOT_LOWEST);
    expect(r2.points).toBe(9);
    expect(r2.doubled).toBe(false);
    expect(r2.reason).toBe('');
    expect(state.totals).toEqual({ p1: 34, p2: 9 });
    expect(result.totals).toEqual({ p1: 34, p2: 9 });
    expect(result.minTotal).toBe(9);
    // Every remaining card is face up; no hidden cells are left.
    state.players.forEach(function (pl) {
      expect(hiddenCount(pl)).toBe(0);
      expect(r1.raw).toBe(gridSum(state.players[0]));
    });
  });

  it('gives every other player exactly one last turn with three players', () => {
    const { state, rng } = setupEnderRound([10, 10, 10, 10, 10, 10, 10, 10, 10], [2, 2, 2, 2, 2, 2, 2, 2, 2]);
    ok(applyAction(state, { type: 'draw', playerId: 'p1' }, rng));
    ok(applyAction(state, { type: 'discardReveal', playerId: 'p1', index: 7 }, rng));
    expect(state.finishing).toEqual({ enderId: 'p1', turnsLeft: 2 });
    expect(state.currentPlayerId).toBe('p2');
    expect(state.events.filter(function (e) { return e.type === 'lastRound'; })).toHaveLength(1);

    ok(applyAction(state, { type: 'draw', playerId: 'p2' }, rng));
    ok(applyAction(state, { type: 'discardReveal', playerId: 'p2', index: 2 }, rng));
    expect(state.phase).toBe('playing');
    expect(state.finishing).toEqual({ enderId: 'p1', turnsLeft: 1 });
    expect(state.currentPlayerId).toBe('p3');

    ok(applyAction(state, { type: 'draw', playerId: 'p3' }, rng));
    ok(applyAction(state, { type: 'discardReveal', playerId: 'p3', index: 2 }, rng));
    expect(state.phase).toBe('roundEnd');
    const result = state.roundResult!;
    expect(result.results.map(function (r) { return r.raw; })).toEqual([17, 90, 18]);
    // P1 (17) is not lowest (P3 has 18? wait P3 18 > 17, so P1 is sole lowest).
    expect(result.results[0].doubled).toBe(false);
    expect(result.results[0].points).toBe(17);
    expect(result.results[0].reason).toBe(REASON_SOLE_LOWEST);
    expect(state.totals).toEqual({ p1: 17, p2: 90, p3: 18 });
  });

  it('does not reset the last turns when another player also finishes revealing', () => {
    // P2 has 8 open cards and 1 hidden; its final turn reveals the last one.
    const { state, rng } = setupEnderRound([1, 1, 1, 1, 1, 1, 1, 1, 1]);
    setValues(state, 'p2', [1, 1, 1, 1, 1, 1, 1, 1, 1], [0, 1, 2, 3, 4, 5, 6, 7]);
    ok(applyAction(state, { type: 'draw', playerId: 'p1' }, rng));
    ok(applyAction(state, { type: 'discardReveal', playerId: 'p1', index: 7 }, rng));
    expect(state.finishing).toEqual({ enderId: 'p1', turnsLeft: 1 });
    expect(state.currentPlayerId).toBe('p2');
    ok(applyAction(state, { type: 'draw', playerId: 'p2' }, rng));
    ok(applyAction(state, { type: 'discardReveal', playerId: 'p2', index: 8 }, rng));
    expect(state.phase).toBe('roundEnd');
    expect(state.roundResult!.enderId).toBe('p1');
    expect(state.roundResult!.results[0].raw).toBe(17);
    expect(state.roundResult!.results[1].raw).toBe(9);
  });

  it('doubles the ender when their sum ties for the lowest', () => {
    // P2 raw 17 as well: 1+1+2+2+2+2+2+2+3 = 17
    const { state, rng } = setupEnderRound([1, 1, 2, 2, 2, 2, 2, 2, 3]);
    ok(applyAction(state, { type: 'draw', playerId: 'p1' }, rng));
    ok(applyAction(state, { type: 'discardReveal', playerId: 'p1', index: 7 }, rng));
    ok(applyAction(state, { type: 'draw', playerId: 'p2' }, rng));
    ok(applyAction(state, { type: 'discardReveal', playerId: 'p2', index: 2 }, rng));
    const r1 = state.roundResult!.results[0];
    const r2 = state.roundResult!.results[1];
    expect(r1.raw).toBe(17);
    expect(r2.raw).toBe(17);
    expect(r1.points).toBe(34);
    expect(r1.doubled).toBe(true);
    expect(r1.reason).toBe(REASON_TIED_LOWEST);
    expect(r2.points).toBe(17);
    expect(r2.doubled).toBe(false);
    expect(state.totals).toEqual({ p1: 34, p2: 17 });
  });

  it('does not double a negative ender even when another player is lower', () => {
    // P1 raw: seven -1 open + 5 hidden = -2, cell 8 empty.
    const { state, rng } = makePlayingGame(['Anna', 'Ben'], 77);
    setValues(state, 'p1', [-1, -1, -1, -1, -1, -1, -1, 5, 0], [0, 1, 2, 3, 4, 5, 6]);
    findPlayer(state, 'p1')!.grid[8] = null;
    setValues(state, 'p2', [-1, -1, -1, -1, 0, 0, 0, 0, 0], [0, 1]); // raw -4
    giveTurn(state, 'p1');
    ok(applyAction(state, { type: 'draw', playerId: 'p1' }, rng));
    ok(applyAction(state, { type: 'discardReveal', playerId: 'p1', index: 7 }, rng));
    ok(applyAction(state, { type: 'draw', playerId: 'p2' }, rng));
    ok(applyAction(state, { type: 'discardReveal', playerId: 'p2', index: 2 }, rng));
    const r1 = state.roundResult!.results[0];
    const r2 = state.roundResult!.results[1];
    expect(r1.raw).toBe(-2);
    expect(r2.raw).toBe(-4);
    expect(r1.points).toBe(-2);
    expect(r1.doubled).toBe(false);
    expect(r1.reason).toBe(REASON_NEGATIVE);
    expect(r2.points).toBe(-4);
    expect(state.totals).toEqual({ p1: -2, p2: -4 });
  });

  it('reveals hidden cards at round end and removes HILOs they create before summing', () => {
    const { state, rng } = setupEnderRound([1, 1, 1, 1, 1, 1, 1, 1, 1]); // P2 raw 9
    // Rebuild P2 so a hidden third green card completes a row at the final reveal.
    const cards = safeCards([5, 4, 2, 1, 1, 1, 1, 1, 1]);
    cards[0] = c('green', 5);
    cards[1] = c('green', 4);
    cards[2] = c('green', 2); // hidden until the final reveal
    setGrid(state, 'p2', cards, [0, 1, 3, 4, 5, 6, 7]); // hidden: 2 and 8
    // P2 draws and reveals cell 8 (value 1), so the green row at 0,1,2 is only
    // completed when the round ends and all remaining cards are turned over.
    const beforeHiloRaw = 5 + 4 + 2 + 6; // cells 0,1,2 plus 3..8 = 1 each => 17
    expect(beforeHiloRaw).toBe(17);
    ok(applyAction(state, { type: 'draw', playerId: 'p1' }, rng));
    ok(applyAction(state, { type: 'discardReveal', playerId: 'p1', index: 7 }, rng));
    ok(applyAction(state, { type: 'draw', playerId: 'p2' }, rng));
    ok(applyAction(state, { type: 'discardReveal', playerId: 'p2', index: 8 }, rng));
    expect(state.phase).toBe('roundEnd');
    const p2 = state.players[1];
    // At the final reveal, cells 0,1,2 (green 5,4,2) form a HILO and are removed;
    // the remaining six cards slide up into cells 0..5.
    expect(p2.grid.slice(0, 6).every(function (card) { return card !== null; })).toBe(true);
    expect(p2.grid.slice(6)).toEqual([null, null, null]);
    expect(occupiedCount(p2)).toBe(6);
    // Remaining cells 3..8 each had value 1 -> raw 6 instead of 17.
    const r2 = state.roundResult!.results[1];
    expect(r2.raw).toBe(6);
    expect(r2.points).toBe(6);
    expect(state.roundResult!.results[0].raw).toBe(17);
    // P1 is no longer lowest -> doubled to 34.
    expect(state.roundResult!.results[0].doubled).toBe(true);
    expect(state.roundResult!.results[0].points).toBe(34);
    const finalHilos = state.events.filter(function (e) { return e.type === 'hilo' && e.final; });
    expect(finalHilos).toHaveLength(1);
    expect(finalHilos[0].playerId).toBe('p2');
    expect(state.discardPile[state.discardPile.length - 1].value).toBe(2);
  });

  it('skips a player with an empty layout during the last turns', () => {
    const { state, rng } = setupEnderRound([5, 5, 5, 5, 5, 5, 5, 5, 5], [2, 2, 2, 2, 2, 2, 2, 2, 2]);
    // P2 has no cards left at all (all removed by earlier HILOs).
    setGrid(state, 'p2', [null, null, null, null, null, null, null, null, null], []);
    ok(applyAction(state, { type: 'draw', playerId: 'p1' }, rng));
    ok(applyAction(state, { type: 'discardReveal', playerId: 'p1', index: 7 }, rng));
    // P2 is skipped automatically; P3 gets the remaining last turn.
    expect(state.finishing).toEqual({ enderId: 'p1', turnsLeft: 1 });
    expect(state.currentPlayerId).toBe('p3');
    ok(applyAction(state, { type: 'draw', playerId: 'p3' }, rng));
    ok(applyAction(state, { type: 'discardReveal', playerId: 'p3', index: 2 }, rng));
    expect(state.phase).toBe('roundEnd');
    expect(state.roundResult!.results[1].raw).toBe(0);
    expect(state.roundResult!.results[2].raw).toBe(18);
  });

  it('finalizes immediately when all other players have empty layouts', () => {
    const { state, rng } = setupEnderRound([5, 5, 5, 5, 5, 5, 5, 5, 5], [2, 2, 2, 2, 2, 2, 2, 2, 2]);
    setGrid(state, 'p2', [null, null, null, null, null, null, null, null, null], []);
    setGrid(state, 'p3', [null, null, null, null, null, null, null, null, null], []);
    ok(applyAction(state, { type: 'draw', playerId: 'p1' }, rng));
    ok(applyAction(state, { type: 'discardReveal', playerId: 'p1', index: 7 }, rng));
    expect(state.phase).toBe('roundEnd');
    expect(state.roundResult!.results.map(function (r) { return r.raw; })).toEqual([17, 0, 0]);
    // P1 is not lowest (0, 0) -> doubled.
    expect(state.roundResult!.results[0].points).toBe(34);
  });

  it('triggers the round end when a HILO removes the last remaining cards', () => {
    const { state, rng } = makePlayingGame(['Anna', 'Ben']);
    const cards: (Card | null)[] = [null, null, null, null, null, null, null, null, null];
    cards[0] = c('yellow', 1);
    cards[1] = c('yellow', 2);
    cards[2] = c('yellow', 3); // hidden
    setGrid(state, 'p1', cards, [0, 1]);
    setValues(state, 'p2', [4, 4, 4, 4, 4, 4, 4, 4, 4], [0, 1]);
    giveTurn(state, 'p1');
    ok(applyAction(state, { type: 'draw', playerId: 'p1' }, rng));
    ok(applyAction(state, { type: 'discardReveal', playerId: 'p1', index: 2 }, rng));
    expect(occupiedCount(state.players[0])).toBe(0);
    expect(state.finishing).toEqual({ enderId: 'p1', turnsLeft: 1 });
    expect(state.currentPlayerId).toBe('p2');
    ok(applyAction(state, { type: 'draw', playerId: 'p2' }, rng));
    ok(applyAction(state, { type: 'discardReveal', playerId: 'p2', index: 2 }, rng));
    expect(state.phase).toBe('roundEnd');
    const r1 = state.roundResult!.results[0];
    expect(r1.raw).toBe(0);
    expect(r1.points).toBe(0);
    expect(r1.doubled).toBe(false); // 0 is the sole lowest sum (P2 has 36)
    expect(r1.reason).toBe(REASON_SOLE_LOWEST);
    expect(state.roundResult!.results[1].raw).toBe(36);
  });

  it('triggers the round end when a swap reveals the last hidden card', () => {
    const { state, rng } = setupEnderRound([1, 1, 1, 1, 1, 1, 1, 1, 1]);
    // P1: swap the held card with the only hidden cell (7).
    ok(applyAction(state, { type: 'draw', playerId: 'p1' }, rng));
    const drawn = state.pending!.card;
    ok(applyAction(state, { type: 'swap', playerId: 'p1', index: 7 }, rng));
    expect(state.finishing).toEqual({ enderId: 'p1', turnsLeft: 1 });
    expect(state.currentPlayerId).toBe('p2');
    expect(hasNoHidden(state.players[0])).toBe(true);
    ok(applyAction(state, { type: 'draw', playerId: 'p2' }, rng));
    ok(applyAction(state, { type: 'discardReveal', playerId: 'p2', index: 2 }, rng));
    expect(state.phase).toBe('roundEnd');
    expect(state.roundResult!.results[0].raw).toBe(12 + drawn.value);
  });
});

// ---------------------------------------------------------------------------
// Round progression and game end
// ---------------------------------------------------------------------------

describe('round progression and game over', () => {
  function playEnderRound(
    state: GameState,
    rng: ReturnType<typeof createRng>,
    p1Values: number[],
    p1Open: number[],
    others: { id: string; values: number[]; open: number[] }[],
  ): void {
    setValues(state, 'p1', p1Values, p1Open);
    others.forEach(function (o) { setValues(state, o.id, o.values, o.open); });
    giveTurn(state, 'p1');
    // Find the single hidden cell of p1.
    const p1 = findPlayer(state, 'p1')!;
    let hidden = -1;
    let i = 0;
    for (i = 0; i < 9; i++) {
      if (p1.grid[i] && !p1.revealed[i]) hidden = i;
    }
    expect(hidden).toBeGreaterThanOrEqual(0);
    ok(applyAction(state, { type: 'draw', playerId: 'p1' }, rng));
    ok(applyAction(state, { type: 'discardReveal', playerId: 'p1', index: hidden }, rng));
    others.forEach(function (o) {
      const pl = findPlayer(state, o.id)!;
      let h = -1;
      let j = 0;
      for (j = 0; j < 9; j++) {
        if (pl.grid[j] && !pl.revealed[j]) { h = j; break; }
      }
      if (h >= 0) {
        ok(applyAction(state, { type: 'draw', playerId: o.id }, rng));
        ok(applyAction(state, { type: 'discardReveal', playerId: o.id, index: h }, rng));
      }
    });
  }

  it('does not end the game at exactly 99 points, but does above 99', () => {
    const g = makePlayingGame(['Anna', 'Ben', 'Clara'], 5);
    g.state.totals = { p1: 91, p2: 50, p3: 40 };
    // Round points: P1 raw 8 (sole lowest), P2 raw 10, P3 raw 12 -> 99, 60, 52.
    playEnderRound(
      g.state, g.rng,
      [1, 1, 1, 1, 1, 1, 1, 1, 0], [0, 1, 2, 3, 4, 5, 6, 7], // raw 8, cell 8 empty
      [
        { id: 'p2', values: [1, 1, 1, 1, 1, 1, 1, 1, 2], open: [0, 1] }, // raw 10
        { id: 'p3', values: [1, 1, 1, 1, 1, 1, 1, 1, 4], open: [0, 1] }, // raw 12
      ],
    );
    expect(g.state.phase).toBe('roundEnd');
    expect(g.state.roundResult!.gameOver).toBe(false);
    expect(g.state.totals).toEqual({ p1: 99, p2: 60, p3: 52 });
    expect(g.state.roundResult!.results.map(function (r) { return r.points; })).toEqual([8, 10, 12]);
    expect(g.state.roundResult!.results[0].doubled).toBe(false);
    expect(g.state.roundResult!.results[0].reason).toBe(REASON_SOLE_LOWEST);
  });

  it('ends the game when someone exceeds 99 totals and picks the lowest total as champion', () => {
    const g = makePlayingGame(['Anna', 'Ben', 'Clara'], 6);
    g.state.totals = { p1: 95, p2: 68, p3: 50 };
    // P1 raw 5 (not lowest, because P2 raw 1) -> doubled to 10 -> 105.
    playEnderRound(
      g.state, g.rng,
      [0, 0, 0, 0, 0, 0, 0, 5, 0], [0, 1, 2, 3, 4, 5, 6, 7], // raw 5, cell 8 empty
      [
        { id: 'p2', values: [0, 0, 1, 0, 0, 0, 0, 0, 0], open: [0, 1] }, // raw 1
        { id: 'p3', values: [0, 0, 0, 0, 2, 0, 0, 0, 0], open: [0, 1] }, // raw 2
      ],
    );
    expect(g.state.phase).toBe('gameOver');
    expect(g.state.roundResult!.gameOver).toBe(true);
    expect(g.state.totals).toEqual({ p1: 105, p2: 69, p3: 52 });
    expect(g.state.roundResult!.minTotal).toBe(52);
    expect(g.state.roundResult!.championIds).toEqual(['p3']);
    expect(g.state.roundResult!.results[0].points).toBe(10);
    expect(g.state.roundResult!.results[0].doubled).toBe(true);
    expect(g.state.currentPlayerId).toBeNull();
    expect(nextRound(g.state, g.rng).ok).toBe(false);
  });

  it('ends the game on a round with tied lowest totals and declares multiple winners', () => {
    const g = makePlayingGame(['Anna', 'Ben', 'Clara'], 7);
    g.state.totals = { p1: 92, p2: 90, p3: 95 };
    // P1 raw 6 (sole lowest, not doubled) -> 98; P2 raw 8 -> 98; P3 raw 60 -> 155.
    playEnderRound(
      g.state, g.rng,
      [1, 1, 1, 1, 1, 1, 0, 0, 0], [0, 1, 2, 3, 4, 5, 6, 7], // raw 6, cell 8 empty
      [
        { id: 'p2', values: [1, 1, 1, 1, 1, 1, 1, 1, 0], open: [0, 1] }, // raw 8
        { id: 'p3', values: [7, 7, 7, 7, 7, 7, 6, 6, 6], open: [0, 1] }, // raw 60
      ],
    );
    expect(g.state.phase).toBe('gameOver');
    expect(g.state.totals).toEqual({ p1: 98, p2: 98, p3: 155 });
    expect(g.state.roundResult!.gameOver).toBe(true);
    expect(g.state.roundResult!.championIds).toEqual(['p1', 'p2']);
    expect(g.state.roundResult!.minTotal).toBe(98);
  });

  it('starts a new round with fresh cards while keeping totals and history', () => {
    const g = makePlayingGame(['Anna', 'Ben'], 8);
    g.state.totals = { p1: 10, p2: 20 };
    playEnderRound(
      g.state, g.rng,
      [0, 0, 0, 0, 0, 0, 0, 0, 0], [0, 1, 2, 3, 4, 5, 6, 7],
      [{ id: 'p2', values: [1, 1, 1, 1, 1, 1, 1, 1, 1], open: [0, 1] }],
    );
    expect(g.state.phase).toBe('roundEnd');
    const totalsAfterRound = { ...g.state.totals };
    expect(nextRound(g.state, g.rng).ok).toBe(true);
    expect(g.state.phase).toBe('reveal2');
    expect(g.state.roundNumber).toBe(2);
    expect(g.state.roundResult).toBeNull();
    expect(g.state.history).toHaveLength(1);
    expect(g.state.totals).toEqual(totalsAfterRound);
    expect(g.state.starterId).toBeNull();
    expect(g.state.starterSpin).toBeNull();
    expect(g.state.currentPlayerId).toBeNull();
    g.state.players.forEach(function (p) {
      expect(p.grid).toHaveLength(9);
      expect(hiddenCount(p)).toBe(9);
      expect(initialRevealedCount(p)).toBe(0);
    });
    expect(deckTotal(g.state)).toBe(104);
    // A second round can be played normally.
    revealAll(g.state, g.rng);
    expect(g.state.phase).toBe('playing');
    expect(g.state.roundNumber).toBe(2);
  });

  it('resets totals and history for a new game, keeping the players', () => {
    const g = makePlayingGame(['Anna', 'Ben'], 9);
    g.state.totals = { p1: 95, p2: 68 };
    playEnderRound(
      g.state, g.rng,
      [0, 0, 0, 0, 0, 0, 0, 5, 0], [0, 1, 2, 3, 4, 5, 6, 7],
      [{ id: 'p2', values: [0, 0, 0, 0, 0, 0, 0, 0, 3], open: [0, 1] }],
    );
    expect(g.state.phase).toBe('gameOver');
    expect(newGame(g.state, g.rng).ok).toBe(true);
    expect(g.state.phase).toBe('reveal2');
    expect(g.state.roundNumber).toBe(1);
    expect(g.state.history).toHaveLength(0);
    expect(g.state.roundResult).toBeNull();
    expect(g.state.starterSpin).toBeNull();
    expect(g.state.totals).toEqual({ p1: 0, p2: 0 });
    expect(g.state.players.map(function (p) { return p.name; })).toEqual(['Anna', 'Ben']);
    expect(g.state.players.map(function (p) { return p.seat; })).toEqual([0, 1]);
    expect(deckTotal(g.state)).toBe(104);
    expect(newGame(g.state, g.rng).ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Host help for disconnected players
// ---------------------------------------------------------------------------

describe('disconnected player help', () => {
  it('auto-reveals two cards for an offline player during the initial reveal', () => {
    const { state, rng } = makeGame(['Anna', 'Ben']);
    const p1 = findPlayer(state, 'p1')!;
    expect(autoRevealForOfflinePlayer(state, 'p1').ok).toBe(false); // still connected
    setPlayerConnected(state, 'p1', false);
    ok(autoRevealForOfflinePlayer(state, 'p1'));
    expect(p1.revealed[0]).toBe(true);
    expect(p1.revealed[1]).toBe(true);
    expect(state.phase).toBe('reveal2');
    expect(autoRevealForOfflinePlayer(state, 'p1').ok).toBe(false); // already open
    ok(applyAction(state, { type: 'revealInitial', playerId: 'p2', cells: [3, 4] }, rng));
    // The last reveal starts the wheel; the host timer (here finishStarterSpin) opens play.
    expect(state.phase).toBe('spin');
    expect(state.starterId).toBeTruthy();
    ok(finishStarterSpin(state));
    expect(state.phase).toBe('playing');
  });

  it('plays a safe emergency turn for an offline current player', () => {
    const g = makePlayingGame(['Anna', 'Ben']);
    setValues(g.state, 'p1', [1, 2, 3, 4, 5, 6, 7, 8, 9], [0, 1, 2, 3, 4, 5, 6]);
    setValues(g.state, 'p2', [1, 1, 1, 1, 1, 1, 1, 1, 1], [0, 1, 2, 3, 4, 5, 6]);
    giveTurn(g.state, 'p1');
    expect(autoPlayOfflineTurn(g.state, g.rng).ok).toBe(false); // connected
    setPlayerConnected(g.state, 'p1', false);
    const drawBefore = g.state.drawPile.length;
    ok(autoPlayOfflineTurn(g.state, g.rng));
    expect(g.state.drawPile).toHaveLength(drawBefore - 1);
    expect(g.state.players[0].revealed[7]).toBe(true); // first hidden cell revealed
    expect(g.state.currentPlayerId).toBe('p2');
    expect(g.state.pending).toBeNull();
    expect(g.state.events.some(function (e) { return e.type === 'auto'; })).toBe(true);
    expect(deckTotal(g.state)).toBe(104);
  });

  it('swaps with the highest open card when an offline player has no hidden cards left', () => {
    const g = makePlayingGame(['Anna', 'Ben']);
    setValues(g.state, 'p1', [1, 2, 3, 4, 5, 6, 7, 8, 9], allCells());
    setValues(g.state, 'p2', [1, 1, 1, 1, 1, 1, 1, 1, 1], [0, 1, 2, 3, 4, 5, 6]);
    giveTurn(g.state, 'p1');
    setPlayerConnected(g.state, 'p1', false);
    const top = g.state.drawPile[g.state.drawPile.length - 1];
    ok(autoPlayOfflineTurn(g.state, g.rng));
    expect(g.state.players[0].grid[8]).toEqual(top); // cell 8 held the highest card (9)
    expect(g.state.players[0].revealed[8]).toBe(true);
    expect(g.state.currentPlayerId).toBe('p2');
    expect(deckTotal(g.state)).toBe(104);
  });
});
