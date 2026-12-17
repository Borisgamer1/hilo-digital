// Per-client redacted views. The TV and other phones never receive hidden cards.

import { Card } from './cards';
import {
  GameEvent,
  GameState,
  HiloPending,
  RoundResult,
  StarterSpin,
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
  isBot: boolean;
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
  /** Public: the drawn/taken card is shown face up in the middle of the TV table. */
  card: Card;
}

export interface PendingHiloView {
  playerId: string;
  cells: number[];
  cards: Card[];
  lines: number[][];
}

export interface GameView {
  roomCode: string;
  phase: GameState['phase'];
  roundNumber: number;
  players: PlayerView[];
  selfId: string | null;
  /** First joined player (seat 0); controls start / next round / new game from the phone. */
  hostId: string | null;
  starterId: string | null;
  /** Set during the 'spin' phase: winner and rotation chosen by the host. */
  starterSpin: StarterSpin | null;
  currentPlayerId: string | null;
  /** Set while the actor of a diagonal HILO picks the slide direction on the phone. */
  pendingHilo: PendingHiloView | null;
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
 * - The freshly drawn / taken card is public: it lies face up in the middle of
 *   the TV table so everyone can see which card is currently held.
 * - The TV never gets any face-down card, and never the draw pile.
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
      isBot: !!player.isBot,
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
      card: state.pending.card,
    };
  }

  let pendingHilo: PendingHiloView | null = null;
  if (state.pendingHilo) {
    const ph: HiloPending = state.pendingHilo;
    pendingHilo = {
      playerId: ph.playerId,
      cells: ph.cells.slice(),
      cards: ph.cards.slice(),
      lines: ph.lines.map(function (line) { return line.slice(); }),
    };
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
    hostId: state.players.length > 0 ? state.players[0].id : null,
    starterId: state.starterId,
    starterSpin: state.starterSpin
      ? {
          winnerId: state.starterSpin.winnerId,
          order: state.starterSpin.order.slice(),
          winnerIndex: state.starterSpin.winnerIndex,
          rotation: state.starterSpin.rotation,
          spinMs: state.starterSpin.spinMs,
          totalMs: state.starterSpin.totalMs,
        }
      : null,
    currentPlayerId: state.currentPlayerId,
    pendingHilo: pendingHilo,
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
