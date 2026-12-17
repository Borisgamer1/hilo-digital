import { describe, expect, it } from 'vitest';
import { Card } from '../src/shared/cards';
import {
  GameState,
  applyAction,
  createLobby,
  finishStarterSpin,
  joinLobby,
  removeLobbyPlayer,
  setPlayerConnected,
} from '../src/shared/engine';
import { getPlayerView, getTvView } from '../src/shared/views';
import { giveTurn, makeGame, makePlayingGame, ok, setValues } from './helpers';

function hiddenCardIds(state: GameState): string[] {
  const ids: string[] = [];
  state.players.forEach(function (p) {
    p.grid.forEach(function (card, i) {
      if (card && !p.revealed[i]) ids.push(card.id);
    });
  });
  return ids;
}

function allHiddenIdsInJson(v: unknown): string[] {
  const json = JSON.stringify(v);
  const ids: string[] = [];
  const re = /"id":"([^"]+)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(json)) !== null) ids.push(m[1]);
  return ids;
}

describe('secrecy: TV and phone views', () => {
  it('includes own hidden cards in the owner view, but never in other phones or on the TV', () => {
    const { state, rng } = makePlayingGame(['Anna', 'Ben', 'Clara'], 4321);
    const tv = getTvView(state);
    const anna = getPlayerView(state, 'p1');
    const ben = getPlayerView(state, 'p2');
    const clara = getPlayerView(state, 'p3');

    // TV: no card data on any hidden cell, no drawn card.
    tv.players.forEach(function (p) {
      p.grid.forEach(function (cell) {
        if (cell.state === 'hidden') expect(cell.card).toBeUndefined();
      });
    });
    expect(tv.selfId).toBeNull();

    // Owner: hidden cells carry their own card.
    let ownHidden = 0;
    anna.players[0].grid.forEach(function (cell, i) {
      if (cell.state === 'hidden') {
        ownHidden++;
        expect(cell.card?.id).toBe(state.players[0].grid[i]!.id);
      }
    });
    expect(ownHidden).toBeGreaterThan(0);

    // Other players' hidden cells do not carry cards in Anna's view.
    anna.players.slice(1).forEach(function (p) {
      p.grid.forEach(function (cell) {
        if (cell.state === 'hidden') expect(cell.card).toBeUndefined();
      });
    });
    ben.players.forEach(function (p, idx) {
      if (idx === 0) {
        p.grid.forEach(function (cell) {
          if (cell.state === 'hidden') expect(cell.card).toBeUndefined();
        });
      }
    });

    // Cross-check concrete hidden card ids.
    const annaHidden = state.players[0].grid.filter(function (card, i) {
      return !!card && !state.players[0].revealed[i];
    }) as Card[];
    const benHidden = state.players[1].grid.filter(function (card, i) {
      return !!card && !state.players[1].revealed[i];
    }) as Card[];
    const claraHidden = state.players[2].grid.filter(function (card, i) {
      return !!card && !state.players[2].revealed[i];
    }) as Card[];

    const tvJson = JSON.stringify(tv);
    const annaJson = JSON.stringify(anna);
    const benJson = JSON.stringify(ben);
    const claraJson = JSON.stringify(clara);

    // The TV must not contain any hidden card.
    annaHidden.concat(benHidden, claraHidden).forEach(function (card) {
      expect(tvJson).not.toContain(JSON.stringify(card.id));
    });
    // A phone may contain its own hidden cards, but never those of others.
    annaHidden.forEach(function (card) {
      expect(annaJson).toContain(JSON.stringify(card.id));
      expect(benJson).not.toContain(JSON.stringify(card.id));
      expect(claraJson).not.toContain(JSON.stringify(card.id));
    });
    benHidden.forEach(function (card) {
      expect(benJson).toContain(JSON.stringify(card.id));
      expect(annaJson).not.toContain(JSON.stringify(card.id));
      expect(claraJson).not.toContain(JSON.stringify(card.id));
    });
    claraHidden.forEach(function (card) {
      expect(claraJson).toContain(JSON.stringify(card.id));
      expect(annaJson).not.toContain(JSON.stringify(card.id));
      expect(benJson).not.toContain(JSON.stringify(card.id));
    });
  });

  it('shows the currently drawn card publicly on the TV and on phones, but never the draw pile', () => {
    const { state, rng } = makePlayingGame(['Anna', 'Ben', 'Clara'], 99);
    setValues(state, 'p1', [1, 2, 3, 4, 5, 6, 7, 8, 9], [0, 1, 2, 3, 4, 5, 6]);
    setValues(state, 'p2', [1, 1, 1, 1, 1, 1, 1, 1, 1], [0, 1]);
    setValues(state, 'p3', [2, 2, 2, 2, 2, 2, 2, 2, 2], [0, 1]);
    giveTurn(state, 'p1');
    ok(applyAction(state, { type: 'draw', playerId: 'p1' }, rng));
    const drawn = state.pending!.card;

    const tv = getTvView(state);
    const anna = getPlayerView(state, 'p1');
    const ben = getPlayerView(state, 'p2');
    const clara = getPlayerView(state, 'p3');

    // The drawn card lies face up in the middle of the TV table for everyone.
    expect(tv.pending).toEqual({ playerId: 'p1', source: 'draw', card: drawn });
    expect(JSON.stringify(tv)).toContain(JSON.stringify(drawn.id));
    expect(anna.pending).toEqual({ playerId: 'p1', source: 'draw', card: drawn });
    expect(ben.pending).toEqual({ playerId: 'p1', source: 'draw', card: drawn });
    expect(clara.pending).toEqual({ playerId: 'p1', source: 'draw', card: drawn });

    // The draw pile itself stays secret: no pile contents, only a count.
    expect(tv).not.toHaveProperty('drawPile');
    expect(tv.drawCount).toBe(state.drawPile.length);
    state.drawPile.forEach(function (card) {
      expect(JSON.stringify(tv)).not.toContain(JSON.stringify(card.id));
      expect(JSON.stringify(ben)).not.toContain(JSON.stringify(card.id));
    });

    // The draw event itself still carries no card (the state view carries it).
    const drawEvent = state.events[state.events.length - 1];
    expect(drawEvent.type).toBe('draw');
    expect(drawEvent.card).toBeUndefined();
  });

  it('publishes a pending diagonal HILO (all cards are open) and the host id', () => {
    const { state, rng } = makePlayingGame(['Anna', 'Ben', 'Clara'], 101);
    setValues(state, 'p1', [1, 2, 3, 4, 5, 6, 7, 8, 9], [0, 1, 2, 3, 4, 5, 6, 7]);
    setValues(state, 'p2', [1, 1, 1, 1, 1, 1, 1, 1, 1], [0, 1]);
    setValues(state, 'p3', [2, 2, 2, 2, 2, 2, 2, 2, 2], [0, 1]);
    const p1 = state.players[0];
    p1.grid[0] = { id: 'hiloa', color: 'red', value: 1 };
    p1.grid[4] = { id: 'hilob', color: 'red', value: 4 };
    p1.grid[8] = { id: 'hiloc', color: 'blue', value: 8 };
    p1.revealed[0] = true;
    p1.revealed[4] = true;
    p1.revealed[8] = false;
    state.discardPile.push({ id: 'hilod', color: 'red', value: 9 });
    giveTurn(state, 'p1');
    ok(applyAction(state, { type: 'takeDiscard', playerId: 'p1' }, rng));
    ok(applyAction(state, { type: 'swap', playerId: 'p1', index: 8 }, rng));
    const tv = getTvView(state);
    const ben = getPlayerView(state, 'p2');
    expect(tv.pendingHilo).toMatchObject({ playerId: 'p1', cells: [0, 4, 8], lines: [[0, 4, 8]] });
    expect(tv.pendingHilo!.cards.map(function (x) { return x.id; })).toEqual(['hiloa', 'hilob', 'hilod']);
    expect(ben.pendingHilo!.cells).toEqual([0, 4, 8]);
    expect(tv.hostId).toBe('p1');
    expect(ben.hostId).toBe('p1');
    // The cleared cells are already empty for everyone while the direction is open.
    expect(tv.players[0].grid[0].state).toBe('empty');
    expect(tv.players[0].grid[4].state).toBe('empty');
    expect(tv.players[0].grid[8].state).toBe('empty');
    expect(ben.players[0].grid[4].state).toBe('empty');
    // Still no face-down cards leak through the pending HILO view.
    tv.players.forEach(function (p) {
      p.grid.forEach(function (cell) {
        if (cell.state === 'hidden') expect(cell.card).toBeUndefined();
      });
    });
  });

  it('sets the host to the first joined player and passes it on when seat 0 leaves the lobby', () => {
    const { state } = makePlayingGame(['Anna', 'Ben', 'Clara'], 7);
    expect(getTvView(state).hostId).toBe('p1');
    expect(getPlayerView(state, 'p2').hostId).toBe('p1');
    expect(getPlayerView(state, 'p2').selfId).toBe('p2');
    const lobby = createLobby('TEST2');
    expect(getTvView(lobby).hostId).toBeNull();
    joinLobby(lobby, 'Anna');
    joinLobby(lobby, 'Ben');
    expect(getTvView(lobby).hostId).toBe('p1');
    ok(removeLobbyPlayer(lobby, 'p1', true));
    expect(getTvView(lobby).hostId).toBe('p2');
  });

  it('treats a card taken from the discard pile as public (it was face up)', () => {
    const { state, rng } = makePlayingGame(['Anna', 'Ben']);
    setValues(state, 'p1', [1, 2, 3, 4, 5, 6, 7, 8, 9], [0, 1, 2, 3, 4, 5, 6]);
    setValues(state, 'p2', [1, 1, 1, 1, 1, 1, 1, 1, 1], [0, 1]);
    giveTurn(state, 'p1');
    ok(applyAction(state, { type: 'takeDiscard', playerId: 'p1' }, rng));
    const taken = state.pending!.card;
    const tv = getTvView(state);
    const ben = getPlayerView(state, 'p2');
    expect(tv.pending).toEqual({ playerId: 'p1', source: 'discard', card: taken });
    expect(ben.pending).toEqual({ playerId: 'p1', source: 'discard', card: taken });
  });

  it('hides the swap target card from other players until it lands on the discard pile', () => {
    const { state, rng } = makePlayingGame(['Anna', 'Ben'], 17);
    setValues(state, 'p1', [1, 2, 3, 4, 5, 6, 7, 8, 9], [0, 1, 2, 3, 4, 5, 6]);
    setValues(state, 'p2', [1, 1, 1, 1, 1, 1, 1, 1, 1], [0, 1]);
    giveTurn(state, 'p1');
    const hiddenTarget = state.players[0].grid[8] as Card;
    ok(applyAction(state, { type: 'draw', playerId: 'p1' }, rng));
    const benBefore = JSON.stringify(getPlayerView(state, 'p2'));
    expect(benBefore).not.toContain(JSON.stringify(hiddenTarget.id));
    const tvBefore = JSON.stringify(getTvView(state));
    expect(tvBefore).not.toContain(JSON.stringify(hiddenTarget.id));
    ok(applyAction(state, { type: 'swap', playerId: 'p1', index: 8 }, rng));
    // The replaced card is now face up on the discard pile and public.
    const tvAfter = getTvView(state);
    expect(tvAfter.discardTop).toEqual(hiddenTarget);
    expect(JSON.stringify(tvAfter)).toContain(JSON.stringify(hiddenTarget.id));
  });

  it('reveals every card once the round has ended', () => {
    const { state, rng } = makePlayingGame(['Anna', 'Ben'], 23);
    setValues(state, 'p1', [1, 1, 1, 1, 1, 1, 1, 5, 0], [0, 1, 2, 3, 4, 5, 6, 7]);
    state.players[0].grid[8] = null;
    // P1 has 0 hidden cards already; trigger via draw + swap with an open card.
    setValues(state, 'p2', [2, 2, 2, 2, 2, 2, 2, 2, 2], [0, 1]);
    giveTurn(state, 'p1');
    ok(applyAction(state, { type: 'draw', playerId: 'p1' }, rng));
    ok(applyAction(state, { type: 'swap', playerId: 'p1', index: 0 }, rng));
    expect(state.currentPlayerId).toBe('p2');
    ok(applyAction(state, { type: 'draw', playerId: 'p2' }, rng));
    ok(applyAction(state, { type: 'discardReveal', playerId: 'p2', index: 2 }, rng));
    expect(state.phase).toBe('roundEnd');
    const tv = getTvView(state);
    tv.players.forEach(function (p) {
      p.grid.forEach(function (cell) {
        expect(cell.state).not.toBe('hidden');
        if (cell.state === 'open') expect(cell.card).toBeTruthy();
      });
    });
    expect(hiddenCardIds(state)).toEqual([]);
    // All hidden-cell card ids are gone, and every remaining card is serialized.
    const tvIds = allHiddenIdsInJson(tv);
    state.players.forEach(function (p) {
      p.grid.forEach(function (card) {
        if (card) expect(tvIds).toContain(card.id);
      });
    });
  });

  it('shows the same host-decided starter wheel to the TV and every phone', () => {
    const { state, rng } = makeGame(['Anna', 'Ben', 'Clara'], 77);
    ok(applyAction(state, { type: 'revealInitial', playerId: 'p1', cells: [0, 1] }, rng));
    ok(applyAction(state, { type: 'revealInitial', playerId: 'p2', cells: [0, 1] }, rng));
    ok(applyAction(state, { type: 'revealInitial', playerId: 'p3', cells: [0, 1] }, rng));
    expect(state.phase).toBe('spin');
    const tv = getTvView(state);
    const views = [getPlayerView(state, 'p1'), getPlayerView(state, 'p2'), getPlayerView(state, 'p3')];
    expect(tv.starterSpin).toEqual(state.starterSpin);
    expect(tv.starterId).toBe(state.starterSpin!.winnerId);
    expect(tv.currentPlayerId).toBeNull();
    expect(tv.players.filter(function (p) { return p.isStarter; }).map(function (p) { return p.id; })).toEqual([tv.starterId]);
    views.forEach(function (v) {
      expect(v.starterSpin).toEqual(tv.starterSpin);
      expect(v.starterId).toBe(tv.starterId);
      expect(v.phase).toBe('spin');
      expect(v.players.filter(function (p) { return p.isStarter; }).map(function (p) { return p.id; })).toEqual([tv.starterId]);
    });
    // No hidden card leaks during the spin phase, and the spin result is public data only.
    tv.players.forEach(function (p) {
      p.grid.forEach(function (cell) {
        if (cell.state === 'hidden') expect(cell.card).toBeUndefined();
      });
    });
    expect(JSON.stringify(tv.starterSpin)).not.toContain('"color"');
    ok(finishStarterSpin(state));
    const tvPlay = getTvView(state);
    expect(tvPlay.phase).toBe('playing');
    expect(tvPlay.starterSpin).toBeNull();
    expect(tvPlay.currentPlayerId).toBe(tvPlay.starterId);
    expect(tvPlay.players.filter(function (p) { return p.isStarter; }).map(function (p) { return p.id; })).toEqual([tvPlay.starterId]);
  });

  it('marks disconnected players and keeps secrets intact', () => {
    const { state } = makePlayingGame(['Anna', 'Ben'], 31);
    setPlayerConnected(state, 'p2', false);
    const tv = getTvView(state);
    expect(tv.players[1].connected).toBe(false);
    expect(tv.connectedCount).toBe(1);
    tv.players.forEach(function (p) {
      p.grid.forEach(function (cell) {
        if (cell.state === 'hidden') expect(cell.card).toBeUndefined();
      });
    });
  });
});
