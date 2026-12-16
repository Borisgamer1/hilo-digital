// Per-client redacted views. The TV and other phones never receive hidden cards.

import { Card } from './cards';
import {
  GameEvent,
  GameState,
  RoundResult,
  canStartGame,
  connectedCount,
  findPlayer,
  hiddenCount,
  initialRevealedCount,
  occupiedCount,
  openCount,
} from './engine';

export interface CellView {
  state: 'empty' | 'hidden' | 'open';
  /** Present for open cards. Present for own hidden cards (owner view only). */
  card?: Card;
}

export interface PlayerView {
  id: string;
  name: string;
  seat: number;
  connected: boolean;
  total: number;
  grid: CellView[];
  initialRevealed: number;
  hiddenCount: number;
  openCount: number;
  remainingCount: number;
  isStarter: boolean;
  isCurrent: boolean;
  isEnder: boolean;
}

export interface PendingView {
  playerId: string;
  source: 'draw' | 'discard';
  /** Always present for the actor. For others only when the card was public (discard). */
  card?: Card;
}

export interface GameView {
  roomCode: string;
  phase: GameState['phase'];
  roundNumber: number;
  players: PlayerView[];
  selfId: string | null;
  starterId: string | null;
  currentPlayerId: string | null;
  finishing: { enderId: string; turnsLeft: number } | null;
  drawCount: number;
  discardCount: number;
  discardTop: Card | null;
  pending: PendingView | null;
  roundResult: RoundResult | null;
  history: RoundResult[];
  eventSeq: number;
  events: GameEvent[];
  canStart: boolean;
  connectedCount: number;
  lastRoundPoints: { [playerId: string]: number };
}

const VIEW_EVENT_COUNT = 30;

/**
 * Builds a view for the TV (selfId = null) or for one phone (selfId = player id).
 * - Own hidden cards are included for the owner only.
 * - Other players' hidden cards are never included.
 * - A freshly drawn card is included for the actor only.
 * - The TV never gets any hidden card, including no drawn card.
 */
export function buildView(state: GameState, selfId: string | null): GameView {
  const lastResult = state.roundResult;
  const lastRoundPoints: { [playerId: string]: number } = {};
  const players: PlayerView[] = [];
  let p = 0;
  for (p = 0; p < state.players.length; p++) {
    const player = state.players[p];
    const grid: CellView[] = [];
    let i = 0;
    for (i = 0; i < 9; i++) {
      const card = player.grid[i];
      if (!card) {
        grid.push({ state: 'empty' });
      } else if (player.revealed[i]) {
        grid.push({ state: 'open', card: card });
      } else if (player.id === selfId) {
        grid.push({ state: 'hidden', card: card });
      } else {
        grid.push({ state: 'hidden' });
      }
    }
    players.push({
      id: player.id,
      name: player.name,
      seat: player.seat,
      connected: player.connected,
      total: state.totals[player.id] || 0,
      grid: grid,
      initialRevealed: initialRevealedCount(player),
      hiddenCount: hiddenCount(player),
      openCount: openCount(player),
      remainingCount: occupiedCount(player),
      isStarter: state.starterId === player.id,
      isCurrent: state.currentPlayerId === player.id,
      isEnder: !!state.finishing && state.finishing.enderId === player.id,
    });
  }

  let pending: PendingView | null = null;
  if (state.pending) {
    pending = {
      playerId: state.pending.playerId,
      source: state.pending.source,
    };
    if (state.pending.source === 'discard' || state.pending.playerId === selfId) {
      pending.card = state.pending.card;
    }
  }

  if (lastResult) {
    let r = 0;
    for (r = 0; r < lastResult.results.length; r++) {
      lastRoundPoints[lastResult.results[r].playerId] = lastResult.results[r].points;
    }
  }

  const events = state.events.length > VIEW_EVENT_COUNT ? state.events.slice(state.events.length - VIEW_EVENT_COUNT) : state.events.slice();

  return {
    roomCode: state.roomCode,
    phase: state.phase,
    roundNumber: state.roundNumber,
    players: players,
    selfId: selfId,
    starterId: state.starterId,
    currentPlayerId: state.currentPlayerId,
    finishing: state.finishing ? { enderId: state.finishing.enderId, turnsLeft: state.finishing.turnsLeft } : null,
    drawCount: state.drawPile.length,
    discardCount: state.discardPile.length,
    discardTop: state.discardPile.length > 0 ? state.discardPile[state.discardPile.length - 1] : null,
    pending: pending,
    roundResult: state.roundResult,
    history: state.history,
    eventSeq: state.eventSeq,
    events: events,
    canStart: canStartGame(state),
    connectedCount: connectedCount(state),
    lastRoundPoints: lastRoundPoints,
  };
}

export function getTvView(state: GameState): GameView {
  return buildView(state, null);
}

export function getPlayerView(state: GameState, playerId: string): GameView {
  return buildView(state, playerId);
}

/** Convenience for UI code that only has a view. */
export function viewPlayer(view: GameView, playerId: string | null | undefined): PlayerView | null {
  if (!playerId) return null;
  let i = 0;
  for (i = 0; i < view.players.length; i++) {
    if (view.players[i].id === playerId) return view.players[i];
  }
  return null;
}

export function selfPlayer(view: GameView): PlayerView | null {
  return viewPlayer(view, view.selfId);
}

export function viewFindPlayerName(view: GameView, playerId: string | null | undefined): string {
  const p = viewPlayer(view, playerId);
  return p ? p.name : '';
}

/** Exported only so tests can check the same lookup the host uses. */
export function hostPlayer(state: GameState, playerId: string): PlayerView | null {
  const p = findPlayer(state, playerId);
  return p ? viewPlayer(buildView(state, null), playerId) : null;
}
