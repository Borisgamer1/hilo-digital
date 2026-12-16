import { describe, expect, it } from 'vitest';
import { Card } from '../src/shared/cards';
import { GameState, applyAction, setPlayerConnected } from '../src/shared/engine';
import { getPlayerView, getTvView } from '../src/shared/views';
import { giveTurn, makePlayingGame, ok, setValues } from './helpers';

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

  it('lets only the owner see the pending card drawn from the draw pile', () => {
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

    expect(tv.pending).toEqual({ playerId: 'p1', source: 'draw' });
    expect(tv.pending!.card).toBeUndefined();
    expect(tv).not.toHaveProperty('drawPile');
    expect(tv.drawCount).toBe(state.drawPile.length);
    expect(JSON.stringify(tv)).not.toContain(JSON.stringify(drawn.id));

    // The latest draw event carries no card either.
    const drawEvent = state.events[state.events.length - 1];
    expect(drawEvent.type).toBe('draw');
    expect(drawEvent.card).toBeUndefined();

    expect(anna.pending).toEqual({ playerId: 'p1', source: 'draw', card: drawn });
    expect(ben.pending).toEqual({ playerId: 'p1', source: 'draw' });
    expect(ben.pending!.card).toBeUndefined();
    expect(clara.pending!.card).toBeUndefined();
    expect(JSON.stringify(ben)).not.toContain(JSON.stringify(drawn.id));
    expect(JSON.stringify(clara)).not.toContain(JSON.stringify(drawn.id));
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
