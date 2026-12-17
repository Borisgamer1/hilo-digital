// HiLo game engine. Pure game rules, no DOM and no network code.
// The TV host owns one GameState and applies all actions.

import { Card, Rng, buildDeck, cardColorIndex, shuffle } from './cards';
import { computeRound } from './scoring';
import { wheelRotationFor } from './wheel';

export type Phase = 'lobby' | 'reveal2' | 'spin' | 'playing' | 'roundEnd' | 'gameOver';

export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 6;
export const MAX_NAME_LENGTH = 14;
export const GRID_SIZE = 9;
export const HILO_END_SCORE = 99;

/** Total time the starter wheel stays on screen before play begins. */
export const STARTER_SPIN_MS = 6200;
/** Length of the wheel rotation itself (inside STARTER_SPIN_MS). */
export const STARTER_SPIN_ROTATE_MS = 4400;
/** Short intro before the wheel starts turning (TV/phone animation only). */
export const STARTER_SPIN_INTRO_MS = 340;

/** Server-decided result of the starter wheel; identical on TV and phones. */
export interface StarterSpin {
  winnerId: string;
  /** Player ids in wheel/seat order. */
  order: string[];
  /** Index of the winner in `order`. */
  winnerIndex: number;
  /** Clockwise rotation from 0deg until the winner rests under the pointer. */
  rotation: number;
  /** Rotation animation length in ms. */
  spinMs: number;
  /** Total time of the spin phase before play starts, in ms. */
  totalMs: number;
}

/** Bot names in seat order; borrowed from friendly kart-style COMs. */
export const BOT_NAMES: string[] = [
  'Bot Mia',
  'Bot Finn',
  'Bot Leni',
  'Bot Noah',
  'Bot Emma',
  'Bot Ben',
  'Bot Ella',
  'Bot Luis',
  'Bot Clara',
  'Bot Max',
];

export interface PlayerState {
  id: string;
  name: string;
  seat: number;
  resumeToken: string;
  connected: boolean;
  /** 9 cells, null = empty (removed by HILO). Empty in the lobby. */
  grid: (Card | null)[];
  /** true = face up. Only meaningful while grid[i] is not null. */
  revealed: boolean[];
  /** True for computer players: no phone, controlled by the TV host. */
  isBot?: boolean;
}

export interface PendingAction {
  playerId: string;
  source: 'draw' | 'discard';
  card: Card;
}

/** Direction in which the remaining cards slide after a HILO is cleared.
 *  'horizontal': rows pack to the left, so empty columns vanish and columns move together sideways.
 *  'vertical': columns pack up, so empty rows vanish and rows move together upwards. */
export type HiloDirection = 'horizontal' | 'vertical';

export interface HiloPending {
  playerId: string;
  /** Removed cells (ascending) of the completed line(s). Already empty on the grid. */
  cells: number[];
  /** Cards of `cells`, aligned with the ascending cell order. */
  cards: Card[];
  lines: number[][];
  diagonal: boolean;
}

export interface HiloMove {
  from: number;
  to: number;
  card: Card;
}

export interface HiloWave {
  /** Removed cells (ascending) before the slide. */
  cells: number[];
  /** Cards of `cells`, aligned with the ascending cell order. */
  cards: Card[];
  lines: number[][];
  direction: HiloDirection;
  /** Remaining cards that changed their cell during the slide. */
  moves: HiloMove[];
}

export interface RoundPlayerResult {
  playerId: string;
  /** Values of the cards left in the layout (cell order), for the score reveal. */
  cardValues: number[];
  /** Sum of the cards left in the layout after the final HILO resolution. */
  raw: number;
  /** Round points after the ender multiplier. */
  points: number;
  doubled: boolean;
  /** Reference reason, only filled for the ender. */
  reason: string;
}

export interface RoundResult {
  roundNumber: number;
  enderId: string;
  results: RoundPlayerResult[];
  totals: { [playerId: string]: number };
  gameOver: boolean;
  championIds: string[];
  minTotal: number;
}

export type EventType =
  | 'join'
  | 'remove'
  | 'disconnect'
  | 'reconnect'
  | 'start'
  | 'initialReveal'
  | 'starterSpin'
  | 'playStart'
  | 'draw'
  | 'takeDiscard'
  | 'swap'
  | 'discardReveal'
  | 'hiloPending'
  | 'hilo'
  | 'lastRound'
  | 'roundEnd'
  | 'nextRound'
  | 'newGame'
  | 'auto';

export interface GameEvent {
  seq: number;
  type: EventType;
  playerId?: string;
  name?: string;
  cells?: number[];
  /** Public card attached to the event, if any. Never a secret drawn card. */
  card?: Card;
  /** Card that was replaced or revealed by an action. */
  replaced?: Card;
  cards?: Card[];
  /** Lines that completed (cell indices per line). */
  lines?: number[][];
  /** Slide direction used for a HILO wave. */
  direction?: HiloDirection;
  /** Cards that slid to a new cell during a HILO wave. */
  moves?: HiloMove[];
  /** True when these cards were already removed by an earlier hiloPending event. */
  alreadyRemoved?: boolean;
  /** Starter wheel result (only on the starterSpin event). */
  spin?: StarterSpin;
  final?: boolean;
}

export interface GameState {
  roomCode: string;
  phase: Phase;
  roundNumber: number;
  players: PlayerState[];
  /** drawPile[length - 1] is the top card. Contents are always secret. */
  drawPile: Card[];
  /** discardPile[length - 1] is the top card. */
  discardPile: Card[];
  totals: { [playerId: string]: number };
  starterId: string | null;
  /** Set during the 'spin' phase while the starter wheel is on screen. */
  starterSpin: StarterSpin | null;
  currentPlayerId: string | null;
  pending: PendingAction | null;
  /** Set while the actor of a diagonal HILO has to choose the slide direction. */
  pendingHilo: HiloPending | null;
  finishing: { enderId: string; turnsLeft: number } | null;
  roundResult: RoundResult | null;
  history: RoundResult[];
  events: GameEvent[];
  eventSeq: number;
}

export interface EngineError {
  ok: false;
  code: string;
  error: string;
}

export type EngineResult = { ok: true } | EngineError;

export type JoinResult = { ok: true; player: PlayerState } | EngineError;

export type GameAction =
  | { type: 'revealInitial'; playerId: string; cells: number[] }
  | { type: 'draw'; playerId: string }
  | { type: 'takeDiscard'; playerId: string }
  | { type: 'swap'; playerId: string; index: number }
  | { type: 'discardReveal'; playerId: string; index: number }
  | { type: 'resolveHilo'; playerId: string; direction: HiloDirection };

/** Rows, columns, then both diagonals. */
export const HILO_LINES: number[][] = [
  [0, 1, 2],
  [3, 4, 5],
  [6, 7, 8],
  [0, 3, 6],
  [1, 4, 7],
  [2, 5, 8],
  [0, 4, 8],
  [2, 4, 6],
];

const MAX_EVENTS = 40;

function fail(code: string, error: string): EngineError {
  return { ok: false, code: code, error: error };
}

export function createLobby(roomCode: string): GameState {
  return {
    roomCode: roomCode,
    phase: 'lobby',
    roundNumber: 0,
    players: [],
    drawPile: [],
    discardPile: [],
    totals: {},
    starterId: null,
    starterSpin: null,
    currentPlayerId: null,
    pending: null,
    pendingHilo: null,
    finishing: null,
    roundResult: null,
    history: [],
    events: [],
    eventSeq: 0,
  };
}

function emit(state: GameState, event: Omit<GameEvent, 'seq'>): GameEvent {
  state.eventSeq += 1;
  const full: GameEvent = {
    seq: state.eventSeq,
    type: event.type,
    playerId: event.playerId,
    name: event.name,
    cells: event.cells,
    card: event.card,
    replaced: event.replaced,
    cards: event.cards,
    lines: event.lines,
    direction: event.direction,
    moves: event.moves,
    alreadyRemoved: event.alreadyRemoved,
    spin: event.spin,
    final: event.final,
  };
  state.events.push(full);
  if (state.events.length > MAX_EVENTS) {
    state.events.splice(0, state.events.length - MAX_EVENTS);
  }
  return full;
}

export function findPlayer(state: GameState, playerId: string | null | undefined): PlayerState | null {
  if (!playerId) return null;
  let i = 0;
  for (i = 0; i < state.players.length; i++) {
    if (state.players[i].id === playerId) return state.players[i];
  }
  return null;
}

export function findPlayerIndex(state: GameState, playerId: string | null | undefined): number {
  if (!playerId) return -1;
  let i = 0;
  for (i = 0; i < state.players.length; i++) {
    if (state.players[i].id === playerId) return i;
  }
  return -1;
}

export function normalizeName(input: string): string {
  return String(input == null ? '' : input)
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_NAME_LENGTH);
}

function nextPlayerId(state: GameState): string {
  let n = 1;
  for (n = 1; n <= MAX_PLAYERS + 1; n++) {
    const id = 'p' + String(n);
    if (!findPlayer(state, id)) return id;
  }
  return 'p' + String(Date.now());
}

export function generateResumeToken(): string {
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && crypto && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    let i = 0;
    for (i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  let out = '';
  let j = 0;
  for (j = 0; j < bytes.length; j++) {
    const h = bytes[j].toString(16);
    out += h.length < 2 ? '0' + h : h;
  }
  return out;
}

export function occupiedCount(player: PlayerState): number {
  let c = 0;
  let i = 0;
  for (i = 0; i < GRID_SIZE; i++) {
    if (player.grid[i]) c++;
  }
  return c;
}

export function hiddenCount(player: PlayerState): number {
  let c = 0;
  let i = 0;
  for (i = 0; i < GRID_SIZE; i++) {
    if (player.grid[i] && !player.revealed[i]) c++;
  }
  return c;
}

export function openCount(player: PlayerState): number {
  let c = 0;
  let i = 0;
  for (i = 0; i < GRID_SIZE; i++) {
    if (player.grid[i] && player.revealed[i]) c++;
  }
  return c;
}

export function initialRevealedCount(player: PlayerState): number {
  let c = 0;
  let i = 0;
  for (i = 0; i < GRID_SIZE; i++) {
    if (player.grid[i] && player.revealed[i]) c++;
  }
  return c;
}

/** True when no face-down card is left (all remaining cards are open or the layout is empty). */
export function hasNoHidden(player: PlayerState): boolean {
  return hiddenCount(player) === 0;
}

export function gridSum(player: PlayerState): number {
  let sum = 0;
  let i = 0;
  for (i = 0; i < GRID_SIZE; i++) {
    if (player.grid[i]) sum += (player.grid[i] as Card).value;
  }
  return sum;
}

export function connectedCount(state: GameState): number {
  let c = 0;
  let i = 0;
  for (i = 0; i < state.players.length; i++) {
    if (state.players[i].connected) c++;
  }
  return c;
}

export function allPlayersConnected(state: GameState): boolean {
  if (state.players.length === 0) return false;
  let i = 0;
  for (i = 0; i < state.players.length; i++) {
    if (!state.players[i].connected) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Lobby
// ---------------------------------------------------------------------------

export interface JoinOptions {
  id?: string;
  resumeToken?: string;
}

export function joinLobby(state: GameState, rawName: string, opts?: JoinOptions): JoinResult {
  if (state.phase !== 'lobby') {
    return fail('in_progress', 'Das Spiel läuft bereits.');
  }
  if (state.players.length >= MAX_PLAYERS) {
    return fail('room_full', 'Der Tisch ist voll (6 Spieler).');
  }
  const name = normalizeName(rawName);
  if (!name) {
    return fail('name_required', 'Bitte gib einen Namen ein.');
  }
  const lower = name.toLowerCase();
  let i = 0;
  for (i = 0; i < state.players.length; i++) {
    if (state.players[i].name.toLowerCase() === lower) {
      return fail('name_taken', 'Dieser Name ist schon vergeben.');
    }
  }
  const id = opts && opts.id ? opts.id : nextPlayerId(state);
  if (findPlayer(state, id)) {
    return fail('id_taken', 'Dieser Platz ist schon belegt.');
  }
  const player: PlayerState = {
    id: id,
    name: name,
    seat: state.players.length,
    resumeToken: opts && opts.resumeToken ? opts.resumeToken : generateResumeToken(),
    connected: true,
    grid: [],
    revealed: [],
  };
  state.players.push(player);
  state.totals[player.id] = 0;
  emit(state, { type: 'join', playerId: player.id, name: player.name });
  return { ok: true, player: player };
}

/**
 * Adds a computer player to the lobby. Bots are always "connected", count as
 * normal players for seats and turn order, and can be removed again by the host.
 */
export function addBot(state: GameState): JoinResult {
  if (state.phase !== 'lobby') {
    return fail('in_progress', 'Bots können nur in der Lobby dazukommen.');
  }
  if (state.players.length >= MAX_PLAYERS) {
    return fail('room_full', 'Der Tisch ist voll (6 Spieler).');
  }
  const used: { [name: string]: boolean } = {};
  let i = 0;
  for (i = 0; i < state.players.length; i++) used[state.players[i].name.toLowerCase()] = true;
  let name = '';
  for (i = 0; i < BOT_NAMES.length; i++) {
    if (!used[BOT_NAMES[i].toLowerCase()]) {
      name = BOT_NAMES[i];
      break;
    }
  }
  if (!name) {
    let n = 1;
    while (used[('bot ' + String(n)).toLowerCase()]) n++;
    name = ('Bot ' + String(n)).slice(0, MAX_NAME_LENGTH);
  }
  const player: PlayerState = {
    id: nextPlayerId(state),
    name: name,
    seat: state.players.length,
    resumeToken: '',
    connected: true,
    grid: [],
    revealed: [],
    isBot: true,
  };
  state.players.push(player);
  state.totals[player.id] = 0;
  emit(state, { type: 'join', playerId: player.id, name: player.name });
  return { ok: true, player: player };
}

/** Returns the matching player for a reconnect attempt, or null. */
export function findResumablePlayer(state: GameState, playerId: string, resumeToken: string): PlayerState | null {
  const player = findPlayer(state, playerId);
  if (!player || player.isBot || !resumeToken) return null;
  if (player.resumeToken !== resumeToken) return null;
  return player;
}

export function setPlayerConnected(state: GameState, playerId: string, connected: boolean): PlayerState | null {
  const player = findPlayer(state, playerId);
  if (!player) return null;
  if (player.isBot) return player;
  if (player.connected === connected) return player;
  player.connected = connected;
  if (connected) {
    emit(state, { type: 'reconnect', playerId: player.id, name: player.name });
  } else {
    emit(state, { type: 'disconnect', playerId: player.id, name: player.name });
  }
  return player;
}

/**
 * Removes a player from the lobby. Connected players can only be removed with
 * force=true (used by the host's explicit "Entfernen" action).
 */
export function removeLobbyPlayer(state: GameState, playerId: string, force?: boolean): EngineResult {
  if (state.phase !== 'lobby') {
    return fail('wrong_phase', 'Spieler können nur in der Lobby entfernt werden.');
  }
  const idx = findPlayerIndex(state, playerId);
  if (idx < 0) return fail('player_not_found', 'Spieler nicht gefunden.');
  const player = state.players[idx];
  if (player.connected && !force) {
    return fail('player_online', 'Der Spieler ist noch verbunden.');
  }
  state.players.splice(idx, 1);
  delete state.totals[playerId];
  let i = 0;
  for (i = 0; i < state.players.length; i++) state.players[i].seat = i;
  emit(state, { type: 'remove', playerId: player.id, name: player.name });
  return { ok: true };
}

export function canStartGame(state: GameState): boolean {
  return (
    state.phase === 'lobby' &&
    state.players.length >= MIN_PLAYERS &&
    state.players.length <= MAX_PLAYERS &&
    allPlayersConnected(state)
  );
}

// ---------------------------------------------------------------------------
// Round setup
// ---------------------------------------------------------------------------

function beginRound(state: GameState, rng: Rng, roundNumber: number, type: 'start' | 'nextRound' | 'newGame'): void {
  state.roundNumber = roundNumber;
  state.phase = 'reveal2';
  state.starterId = null;
  state.starterSpin = null;
  state.currentPlayerId = null;
  state.pending = null;
  state.pendingHilo = null;
  state.finishing = null;
  state.roundResult = null;

  const deck = shuffle(buildDeck(), rng);
  let p = 0;
  for (p = 0; p < state.players.length; p++) {
    const player = state.players[p];
    player.grid = [];
    player.revealed = [];
    let i = 0;
    for (i = 0; i < GRID_SIZE; i++) {
      player.grid.push(deck.pop() as Card);
      player.revealed.push(false);
    }
  }
  state.discardPile = [deck.pop() as Card];
  state.drawPile = deck;
  emit(state, { type: type });
}

export function startGame(state: GameState, rng: Rng): EngineResult {
  if (state.phase !== 'lobby') return fail('wrong_phase', 'Das Spiel wurde schon gestartet.');
  if (state.players.length < MIN_PLAYERS) return fail('too_few_players', 'Ihr braucht mindestens 2 Spieler.');
  if (state.players.length > MAX_PLAYERS) return fail('too_many_players', 'Es sind höchstens 6 Spieler.');
  if (!allPlayersConnected(state)) return fail('player_offline', 'Wartet, bis alle Spieler verbunden sind.');
  let i = 0;
  for (i = 0; i < state.players.length; i++) {
    state.players[i].seat = i;
    state.totals[state.players[i].id] = 0;
  }
  state.history = [];
  state.events = [];
  state.roundNumber = 0;
  beginRound(state, rng, 1, 'start');
  return { ok: true };
}

export function nextRound(state: GameState, rng: Rng): EngineResult {
  if (state.phase !== 'roundEnd') return fail('wrong_phase', 'Die Runde ist noch nicht gewertet.');
  beginRound(state, rng, state.roundNumber + 1, 'nextRound');
  return { ok: true };
}

export function newGame(state: GameState, rng: Rng): EngineResult {
  if (state.phase !== 'gameOver') return fail('wrong_phase', 'Das Spiel ist noch nicht beendet.');
  const ids = state.players.map(function (p) { return p.id; });
  let i = 0;
  for (i = 0; i < ids.length; i++) state.totals[ids[i]] = 0;
  state.history = [];
  state.events = [];
  state.roundNumber = 0;
  beginRound(state, rng, 1, 'newGame');
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Turn actions
// ---------------------------------------------------------------------------

function checkTurn(state: GameState, playerId: string): EngineError | null {
  if (state.phase !== 'playing') return fail('wrong_phase', 'Gerade läuft kein Zug.');
  if (state.currentPlayerId !== playerId) return fail('not_your_turn', 'Du bist nicht am Zug.');
  if (state.pendingHilo) return fail('hilo_choice', 'Wähle zuerst die Schieberichtung.');
  if (state.pending) return fail('pending', 'Du hast schon eine Karte genommen.');
  return null;
}

/** Refill the draw pile from the discard pile, keeping the top discard card in place. */
function ensureDrawAvailable(state: GameState, rng: Rng): boolean {
  if (state.drawPile.length > 0) return true;
  if (state.discardPile.length < 2) return false;
  const top = state.discardPile[state.discardPile.length - 1];
  const rest = state.discardPile.slice(0, state.discardPile.length - 1);
  state.discardPile = [top];
  state.drawPile = shuffle(rest, rng);
  return state.drawPile.length > 0;
}

export function findHiloLines(grid: (Card | null)[], revealed: boolean[]): number[][] {
  const found: number[][] = [];
  let l = 0;
  for (l = 0; l < HILO_LINES.length; l++) {
    const line = HILO_LINES[l];
    const a = grid[line[0]];
    const b = grid[line[1]];
    const cc = grid[line[2]];
    if (!a || !b || !cc) continue;
    if (!revealed[line[0]] || !revealed[line[1]] || !revealed[line[2]]) continue;
    if (a.color === b.color && b.color === cc.color) found.push(line);
  }
  return found;
}

export type HiloLineKind = 'row' | 'col' | 'diag';

export interface HiloOutcome {
  cells: number[];
  cards: Card[];
  waves: HiloWave[];
}

export function hiloLineKind(line: number[]): HiloLineKind {
  if (line[1] - line[0] === 1 && line[2] - line[1] === 1) return 'row';
  if (line[1] - line[0] === 3 && line[2] - line[1] === 3) return 'col';
  return 'diag';
}

export function hasDiagonalHilo(lines: number[][]): boolean {
  let i = 0;
  for (i = 0; i < lines.length; i++) {
    if (hiloLineKind(lines[i]) === 'diag') return true;
  }
  return false;
}

/**
 * Automatic slide direction: cleared rows compact vertically (columns pack
 * up, empty rows vanish); cleared columns compact horizontally (rows pack
 * left, empty columns vanish). A diagonal defaults to 'vertical' when there is
 * nobody to choose (final reveal or a cascade).
 */
export function autoHiloDirection(lines: number[][]): HiloDirection {
  let i = 0;
  let hasRow = false;
  for (i = 0; i < lines.length; i++) {
    if (hiloLineKind(lines[i]) === 'row') hasRow = true;
  }
  if (hasRow) return 'vertical';
  if (hasDiagonalHilo(lines)) return 'vertical';
  return 'horizontal';
}

/**
 * Slides the remaining cards together in the chosen direction so no gaps stay
 * between them. 'vertical' packs every column upward and removes empty rows;
 * 'horizontal' packs every row to the left and removes empty columns. Revealed
 * flags travel with their cards (hidden cards can be moved too).
 */
export function compactGrid(grid: (Card | null)[], revealed: boolean[], direction: HiloDirection): { grid: (Card | null)[]; revealed: boolean[]; moves: HiloMove[] } {
  const outGrid: (Card | null)[] = [null, null, null, null, null, null, null, null, null];
  const outRevealed: boolean[] = [false, false, false, false, false, false, false, false, false];
  const placed: { card: Card; from: number; to: number }[] = [];
  let lineIdx = 0;
  if (direction === 'vertical') {
    let outCol = 0;
    let col = 0;
    for (col = 0; col < 3; col++) {
      const stack: { card: Card; revealed: boolean; from: number }[] = [];
      let r = 0;
      for (r = 0; r < 3; r++) {
        const from = r * 3 + col;
        const card = grid[from];
        if (card) stack.push({ card: card, revealed: !!revealed[from], from: from });
      }
      if (stack.length === 0) continue;
      let k = 0;
      for (k = 0; k < stack.length; k++) {
        const to = k * 3 + outCol;
        outGrid[to] = stack[k].card;
        outRevealed[to] = stack[k].revealed;
        placed.push({ card: stack[k].card, from: stack[k].from, to: to });
      }
      outCol++;
    }
  } else {
    let outRow = 0;
    let row = 0;
    for (row = 0; row < 3; row++) {
      const stack: { card: Card; revealed: boolean; from: number }[] = [];
      let c = 0;
      for (c = 0; c < 3; c++) {
        const from = row * 3 + c;
        const card = grid[from];
        if (card) stack.push({ card: card, revealed: !!revealed[from], from: from });
      }
      if (stack.length === 0) continue;
      let k = 0;
      for (k = 0; k < stack.length; k++) {
        const to = outRow * 3 + k;
        outGrid[to] = stack[k].card;
        outRevealed[to] = stack[k].revealed;
        placed.push({ card: stack[k].card, from: stack[k].from, to: to });
      }
      outRow++;
    }
  }
  const moves: HiloMove[] = [];
  for (lineIdx = 0; lineIdx < placed.length; lineIdx++) {
    if (placed[lineIdx].from !== placed[lineIdx].to) {
      moves.push({ from: placed[lineIdx].from, to: placed[lineIdx].to, card: placed[lineIdx].card });
    }
  }
  moves.sort(function (a, b) { return a.to - b.to; });
  return { grid: outGrid, revealed: outRevealed, moves: moves };
}

/**
 * Removes every card of the given HILO lines from the grid and puts them on
 * the discard pile (highest first, lowest on top). Returns the removed cells
 * and cards in ascending cell order.
 */
function removeHiloCards(state: GameState, player: PlayerState, lines: number[][]): { cells: number[]; cards: Card[] } {
  const isRemoved: boolean[] = [false, false, false, false, false, false, false, false, false];
  let l = 0;
  for (l = 0; l < lines.length; l++) {
    const line = lines[l];
    isRemoved[line[0]] = true;
    isRemoved[line[1]] = true;
    isRemoved[line[2]] = true;
  }

  const cells: number[] = [];
  const cards: Card[] = [];
  const picked: { card: Card; cell: number }[] = [];
  let i = 0;
  for (i = 0; i < GRID_SIZE; i++) {
    if (!isRemoved[i]) continue;
    const card = player.grid[i];
    if (!card) continue;
    cells.push(i);
    cards.push(card);
    picked.push({ card: card, cell: i });
    player.grid[i] = null;
    player.revealed[i] = false;
  }
  // Highest first, lowest last: the last pushed card is the top of the discard pile.
  picked.sort(function (a, b) {
    if (a.card.value !== b.card.value) return b.card.value - a.card.value;
    const ca = cardColorIndex(a.card.color);
    const cb = cardColorIndex(b.card.color);
    if (ca !== cb) return ca - cb;
    return a.cell - b.cell;
  });
  let k = 0;
  for (k = 0; k < picked.length; k++) {
    state.discardPile.push(picked[k].card);
  }
  return { cells: cells, cards: cards };
}

function applyHiloWave(state: GameState, player: PlayerState, lines: number[][], direction: HiloDirection, final: boolean): HiloWave {
  const removed = removeHiloCards(state, player, lines);
  if (removed.cells.length === 0) return { cells: [], cards: [], lines: lines, direction: direction, moves: [] };

  const comp = compactGrid(player.grid, player.revealed, direction);
  player.grid = comp.grid;
  player.revealed = comp.revealed;

  emit(state, {
    type: 'hilo',
    playerId: player.id,
    cells: removed.cells,
    cards: removed.cards,
    lines: lines,
    direction: direction,
    moves: comp.moves,
    final: !!final,
  });
  return { cells: removed.cells, cards: removed.cards, lines: lines, direction: direction, moves: comp.moves };
}

/**
 * Resolves every HILO wave of a player (including cascades that only appear
 * after sliding). `chosen` is the player's pick for the first wave; cascades
 * use the automatic direction.
 */
export function resolveHiloWaves(state: GameState, player: PlayerState, final?: boolean, chosen?: HiloDirection): HiloWave[] {
  const waves: HiloWave[] = [];
  let guard = 0;
  let first = true;
  while (guard < 16) {
    guard++;
    const lines = findHiloLines(player.grid, player.revealed);
    if (lines.length === 0) break;
    let dir: HiloDirection;
    if (first && chosen) dir = chosen;
    else dir = autoHiloDirection(lines);
    first = false;
    const wave = applyHiloWave(state, player, lines, dir, !!final);
    if (wave.cells.length === 0) break;
    waves.push(wave);
  }
  return waves;
}

/**
 * Direct helper for tests and final reveals: removes every complete HILO line,
 * sends the cards to the discard pile (lowest on top) and slides the remaining
 * cards together. Actions with a diagonal line go through pendingHilo instead
 * so the player can choose the direction.
 */
export function resolveHilos(state: GameState, player: PlayerState, final?: boolean, direction?: HiloDirection): HiloOutcome | null {
  const waves = resolveHiloWaves(state, player, !!final, direction);
  if (waves.length === 0) return null;
  return { cells: waves[0].cells, cards: waves[0].cards, waves: waves };
}

/**
 * After a swap or reveal: straight lines resolve automatically. A diagonal
 * line first removes its cards visibly (hiloPending) and then waits for the
 * actor to choose the slide direction (horizontal or vertical) on the phone.
 * Returns true when the turn must wait for that choice.
 */
function handleHiloAfterAction(state: GameState, player: PlayerState): boolean {
  const lines = findHiloLines(player.grid, player.revealed);
  if (lines.length === 0) return false;
  if (!hasDiagonalHilo(lines)) {
    resolveHiloWaves(state, player, false);
    return false;
  }
  const removed = removeHiloCards(state, player, lines);
  state.pendingHilo = { playerId: player.id, cells: removed.cells, cards: removed.cards, lines: lines, diagonal: true };
  emit(state, { type: 'hiloPending', playerId: player.id, cells: removed.cells, cards: removed.cards, lines: lines });
  return true;
}

function finalizeRound(state: GameState): void {
  if (!state.finishing) return;
  const enderId = state.finishing.enderId;
  const enderIndex = findPlayerIndex(state, enderId);

  // Reveal every remaining hidden card, then resolve resulting HILOs
  // (including the slide and any cascade; diagonals use the automatic direction).
  state.pendingHilo = null;
  let p = 0;
  for (p = 0; p < state.players.length; p++) {
    const player = state.players[p];
    let i = 0;
    for (i = 0; i < GRID_SIZE; i++) {
      if (player.grid[i]) player.revealed[i] = true;
    }
    resolveHiloWaves(state, player, true);
  }

  const raw: number[] = state.players.map(function (pl) { return gridSum(pl); });
  const comp = computeRound(raw, enderIndex);
  const totals: { [playerId: string]: number } = {};
  const results: RoundPlayerResult[] = [];
  let i = 0;
  for (i = 0; i < state.players.length; i++) {
    const pl = state.players[i];
    const cardValues: number[] = [];
    let ci = 0;
    for (ci = 0; ci < GRID_SIZE; ci++) {
      if (pl.grid[ci]) cardValues.push((pl.grid[ci] as Card).value);
    }
    totals[pl.id] = (state.totals[pl.id] || 0) + comp.eff[i];
    results.push({
      playerId: pl.id,
      cardValues: cardValues,
      raw: raw[i],
      points: comp.eff[i],
      doubled: comp.doubled && i === enderIndex,
      reason: i === enderIndex ? comp.reason : '',
    });
  }

  state.totals = totals;
  const totalValues: number[] = state.players.map(function (pl) { return totals[pl.id]; });
  const minTotal = Math.min.apply(null, totalValues);
  let gameOver = false;
  let j = 0;
  for (j = 0; j < totalValues.length; j++) {
    if (totalValues[j] > HILO_END_SCORE) gameOver = true;
  }
  const championIds: string[] = [];
  if (gameOver) {
    let c = 0;
    for (c = 0; c < state.players.length; c++) {
      if (totals[state.players[c].id] === minTotal) championIds.push(state.players[c].id);
    }
  }
  const totalsCopy: { [playerId: string]: number } = {};
  let key = '';
  for (key in totals) {
    if (Object.prototype.hasOwnProperty.call(totals, key)) totalsCopy[key] = totals[key];
  }

  const result: RoundResult = {
    roundNumber: state.roundNumber,
    enderId: enderId,
    results: results,
    totals: totalsCopy,
    gameOver: gameOver,
    championIds: championIds,
    minTotal: minTotal,
  };
  state.roundResult = result;
  state.history.push(result);
  state.phase = gameOver ? 'gameOver' : 'roundEnd';
  state.currentPlayerId = null;
  state.pending = null;
  state.pendingHilo = null;
  state.finishing = null;
  state.starterId = null;
  state.starterSpin = null;
  emit(state, { type: 'roundEnd', playerId: enderId });
}

/**
 * Ends the starter wheel phase: the winner chosen by the host starts the
 * round. Called by the host after STARTER_SPIN_MS (or directly in tests).
 */
export function finishStarterSpin(state: GameState): EngineResult {
  if (state.phase !== 'spin') return fail('wrong_phase', 'Das Glücksrad dreht gerade nicht.');
  if (!state.starterId) return fail('no_starter', 'Kein Startspieler bestimmt.');
  state.phase = 'playing';
  state.currentPlayerId = state.starterId;
  state.starterSpin = null;
  emit(state, { type: 'playStart', playerId: state.starterId });
  return { ok: true };
}

/**
 * Ends the current player's turn, triggers the last-turn phase if the player
 * has no hidden cards left, skips players with an empty layout, and finalizes
 * the round after every other player had exactly one more turn.
 */
function completeTurn(state: GameState, actor: PlayerState): void {
  const n = state.players.length;
  const idx = findPlayerIndex(state, actor.id);
  let nextIdx = (idx + 1) % n;

  if (!state.finishing) {
    let startedFinishing = false;
    if (hasNoHidden(actor)) {
      state.finishing = { enderId: actor.id, turnsLeft: n - 1 };
      startedFinishing = true;
    }
    if (state.finishing) {
      while (state.finishing.turnsLeft > 0 && occupiedCount(state.players[nextIdx]) === 0) {
        state.finishing.turnsLeft -= 1;
        nextIdx = (nextIdx + 1) % n;
      }
      if (state.finishing.turnsLeft <= 0) {
        finalizeRound(state);
        return;
      }
      if (startedFinishing) {
        emit(state, { type: 'lastRound', playerId: actor.id, name: actor.name });
      }
    }
    state.currentPlayerId = state.players[nextIdx].id;
    return;
  }

  state.finishing.turnsLeft -= 1;
  while (state.finishing.turnsLeft > 0 && occupiedCount(state.players[nextIdx]) === 0) {
    state.finishing.turnsLeft -= 1;
    nextIdx = (nextIdx + 1) % n;
  }
  if (state.finishing.turnsLeft <= 0) {
    finalizeRound(state);
    return;
  }
  state.currentPlayerId = state.players[nextIdx].id;
}

function validIndex(index: number): boolean {
  return typeof index === 'number' && Math.floor(index) === index && index >= 0 && index < GRID_SIZE;
}

export function applyAction(state: GameState, action: GameAction, rng?: Rng): EngineResult {
  const rand: Rng = rng || Math.random;
  const playerId = action && action.playerId;

  if (action.type === 'revealInitial') {
    if (state.phase !== 'reveal2') return fail('wrong_phase', 'Die Startkarten sind schon aufgedeckt.');
    const player = findPlayer(state, playerId);
    if (!player) return fail('player_not_found', 'Spieler nicht gefunden.');
    if (initialRevealedCount(player) !== 0) return fail('already_revealed', 'Du hast schon zwei Karten aufgedeckt.');
    const cells = action.cells;
    if (!cells || cells.length !== 2) return fail('invalid_cells', 'Wähle genau zwei Karten.');
    const a = cells[0];
    const b = cells[1];
    if (!validIndex(a) || !validIndex(b) || a === b) return fail('invalid_cells', 'Wähle zwei verschiedene Karten.');
    if (!player.grid[a] || !player.grid[b]) return fail('invalid_cells', 'Wähle zwei verdeckte Karten.');
    player.revealed[a] = true;
    player.revealed[b] = true;
    emit(state, { type: 'initialReveal', playerId: player.id, cells: [a, b] });

    let everyoneReady = true;
    let i = 0;
    for (i = 0; i < state.players.length; i++) {
      if (initialRevealedCount(state.players[i]) !== 2) everyoneReady = false;
    }
    if (everyoneReady) {
      // The starter wheel replaces the old "highest sum of the two open cards"
      // rule. The host picks the winner once with its rng and publishes the
      // exact result (winner + rotation) so TV and every phone show the same
      // spin. The two-card reveal itself stays part of the round setup.
      const count = state.players.length;
      const order: string[] = [];
      for (i = 0; i < count; i++) order.push(state.players[i].id);
      const pick = Math.floor(rand() * count) % count;
      const winnerIndex = pick < 0 ? 0 : pick;
      const turns = 4 + (Math.floor(rand() * 3) % 3);
      const seg = 360 / count;
      const jitter = (rand() - 0.5) * seg * 0.44;
      const rotation = Math.round(wheelRotationFor(winnerIndex, count, turns, jitter) * 100) / 100;
      const spin: StarterSpin = {
        winnerId: order[winnerIndex],
        order: order,
        winnerIndex: winnerIndex,
        rotation: rotation,
        spinMs: STARTER_SPIN_ROTATE_MS,
        totalMs: STARTER_SPIN_MS,
      };
      state.starterId = spin.winnerId;
      state.starterSpin = spin;
      state.currentPlayerId = null;
      state.phase = 'spin';
      emit(state, { type: 'starterSpin', playerId: spin.winnerId, name: state.players[winnerIndex].name, spin: spin });
    }
    return { ok: true };
  }

  if (action.type === 'resolveHilo') {
    if (state.phase !== 'playing') return fail('wrong_phase', 'Gerade läuft kein Zug.');
    const ph = state.pendingHilo;
    if (!ph) return fail('no_hilo_choice', 'Es gibt keine offene HiLo-Auswahl.');
    if (ph.playerId !== playerId) return fail('not_your_turn', 'Du bist nicht am Zug.');
    if (action.direction !== 'horizontal' && action.direction !== 'vertical') {
      return fail('invalid_direction', 'Unbekannte Richtung.');
    }
    const chooser = findPlayer(state, playerId);
    if (!chooser) return fail('player_not_found', 'Spieler nicht gefunden.');
    state.pendingHilo = null;
    // The removed cards are already gone; slide the remaining cards together
    // in the chosen direction, then resolve any new lines (cascades).
    const comp = compactGrid(chooser.grid, chooser.revealed, action.direction);
    chooser.grid = comp.grid;
    chooser.revealed = comp.revealed;
    emit(state, {
      type: 'hilo',
      playerId: chooser.id,
      cells: ph.cells,
      cards: ph.cards,
      lines: ph.lines,
      direction: action.direction,
      moves: comp.moves,
      alreadyRemoved: true,
    });
    resolveHiloWaves(state, chooser, false);
    completeTurn(state, chooser);
    return { ok: true };
  }

  if (action.type === 'draw' || action.type === 'takeDiscard') {
    const err = checkTurn(state, playerId);
    if (err) return err;
    const player = findPlayer(state, playerId) as PlayerState;
    if (action.type === 'draw') {
      if (!ensureDrawAvailable(state, rand)) return fail('deck_empty', 'Es gibt keine Karte zum Ziehen.');
      const card = state.drawPile.pop() as Card;
      state.pending = { playerId: player.id, source: 'draw', card: card };
      // The drawn card stays secret; the event deliberately carries no card.
      emit(state, { type: 'draw', playerId: player.id });
    } else {
      if (state.discardPile.length === 0) return fail('discard_empty', 'Die Ablage ist leer.');
      const card = state.discardPile.pop() as Card;
      state.pending = { playerId: player.id, source: 'discard', card: card };
      emit(state, { type: 'takeDiscard', playerId: player.id, card: card });
    }
    return { ok: true };
  }

  if (action.type === 'swap') {
    if (state.phase !== 'playing') return fail('wrong_phase', 'Gerade läuft kein Zug.');
    if (state.currentPlayerId !== playerId) return fail('not_your_turn', 'Du bist nicht am Zug.');
    if (state.pendingHilo) return fail('hilo_choice', 'Wähle zuerst die Schieberichtung.');
    if (!state.pending || state.pending.playerId !== playerId) {
      return fail('no_pending', 'Nimm zuerst eine Karte.');
    }
    const index = action.index;
    if (!validIndex(index)) return fail('invalid_cell', 'Dieses Feld gibt es nicht.');
    const player = findPlayer(state, playerId) as PlayerState;
    const old = player.grid[index];
    if (!old) return fail('invalid_cell', 'Dieses Feld ist leer.');
    const held = state.pending.card;
    player.grid[index] = held;
    player.revealed[index] = true;
    state.pending = null;
    state.discardPile.push(old);
    emit(state, { type: 'swap', playerId: player.id, cells: [index], card: held, replaced: old });
    if (!handleHiloAfterAction(state, player)) completeTurn(state, player);
    return { ok: true };
  }

  if (action.type === 'discardReveal') {
    if (state.phase !== 'playing') return fail('wrong_phase', 'Gerade läuft kein Zug.');
    if (state.currentPlayerId !== playerId) return fail('not_your_turn', 'Du bist nicht am Zug.');
    if (state.pendingHilo) return fail('hilo_choice', 'Wähle zuerst die Schieberichtung.');
    if (!state.pending || state.pending.playerId !== playerId) {
      return fail('no_pending', 'Nimm zuerst eine Karte.');
    }
    if (state.pending.source !== 'draw') {
      return fail('not_allowed', 'Eine Karte von der Ablage muss getauscht werden.');
    }
    const index = action.index;
    if (!validIndex(index)) return fail('invalid_cell', 'Dieses Feld gibt es nicht.');
    const player = findPlayer(state, playerId) as PlayerState;
    const hidden = player.grid[index];
    if (!hidden || player.revealed[index]) {
      return fail('invalid_cell', 'Wähle eine verdeckte Karte.');
    }
    const drawn = state.pending.card;
    state.pending = null;
    state.discardPile.push(drawn);
    player.revealed[index] = true;
    emit(state, {
      type: 'discardReveal',
      playerId: player.id,
      cells: [index],
      card: drawn,
      replaced: hidden,
    });
    if (!handleHiloAfterAction(state, player)) completeTurn(state, player);
    return { ok: true };
  }

  return fail('unknown_action', 'Unbekannte Aktion.');
}

// ---------------------------------------------------------------------------
// Host help for disconnected players (keeps a game moving)
// ---------------------------------------------------------------------------

/** Reveals the first two cards of an offline player during the initial reveal. */
export function autoRevealForOfflinePlayer(state: GameState, playerId: string): EngineResult {
  if (state.phase !== 'reveal2') return fail('wrong_phase', 'Gerade werden keine Startkarten aufgedeckt.');
  const player = findPlayer(state, playerId);
  if (!player) return fail('player_not_found', 'Spieler nicht gefunden.');
  if (player.connected) return fail('player_online', 'Der Spieler ist verbunden.');
  if (initialRevealedCount(player) !== 0) return fail('already_revealed', 'Die Karten sind schon offen.');
  emit(state, { type: 'auto', playerId: player.id, name: player.name });
  return applyAction(state, { type: 'revealInitial', playerId: player.id, cells: [0, 1] });
}

/**
 * Safe emergency move for an offline current player: draw a card, then either
 * discard it and reveal the first hidden card, or (if nothing is hidden) swap
 * it with the highest open card.
 */
export function autoPlayOfflineTurn(state: GameState, rng?: Rng): EngineResult {
  if (state.phase !== 'playing') return fail('wrong_phase', 'Gerade läuft kein Zug.');
  const player = findPlayer(state, state.currentPlayerId);
  if (!player) return fail('no_current_player', 'Kein Spieler am Zug.');
  if (player.connected) return fail('player_online', 'Der Spieler ist verbunden.');
  if (state.pendingHilo) {
    if (state.pendingHilo.playerId !== player.id) return fail('hilo_choice', 'Wähle zuerst die Schieberichtung.');
    emit(state, { type: 'auto', playerId: player.id, name: player.name });
    return applyAction(state, { type: 'resolveHilo', playerId: player.id, direction: 'vertical' }, rng);
  }
  if (state.pending) return fail('pending', 'Der Spieler hat schon eine Karte genommen.');

  emit(state, { type: 'auto', playerId: player.id, name: player.name });
  const draw = applyAction(state, { type: 'draw', playerId: player.id }, rng);
  if (!draw.ok) return draw;

  let hiddenIdx = -1;
  let bestIdx = -1;
  let bestVal = -Infinity;
  let i = 0;
  for (i = 0; i < GRID_SIZE; i++) {
    const card = player.grid[i];
    if (!card) continue;
    if (!player.revealed[i] && hiddenIdx < 0) hiddenIdx = i;
    if (card.value > bestVal) {
      bestVal = card.value;
      bestIdx = i;
    }
  }
  if (hiddenIdx >= 0) {
    return applyAction(state, { type: 'discardReveal', playerId: player.id, index: hiddenIdx }, rng);
  }
  if (bestIdx < 0) {
    // No layout cards at all: clean up the pending draw and hand over.
    const held = state.pending as PendingAction | null;
    if (held) state.discardPile.push(held.card);
    state.pending = null;
    emit(state, { type: 'discardReveal', playerId: player.id, cells: [] });
    completeTurn(state, player);
    return { ok: true };
  }
  return applyAction(state, { type: 'swap', playerId: player.id, index: bestIdx }, rng);
}
