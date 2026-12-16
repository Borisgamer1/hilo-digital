// HiLo phone controller. Joins the TV host via PeerJS and renders only the
// player's own redacted view. Modern browsers, portrait, touch-first.

import { Card, cardName, formatCardValue, formatSigned } from '../shared/cards';
import { brandMarkHtml, cardHtml, cardInnerHtml, ensureCardSprite, iconSvg } from '../shared/cardMarkup';
import { GameView, PlayerView, selfPlayer, viewPlayer } from '../shared/views';
import {
  getPeerOptions,
  isValidRoomCode,
  normalizeRoomCode,
  parseRoomFromQuery,
  peerIdForRoom,
  safeParseMessage,
} from '../shared/protocol';
import { MAX_NAME_LENGTH } from '../shared/engine';

// ---------------------------------------------------------------------------
// DOM handles
// ---------------------------------------------------------------------------

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error('Missing element #' + id);
  return el as T;
}

const joinScreen = byId<HTMLElement>('joinScreen');
const joinBrand = byId<HTMLElement>('joinBrand');
const joinFan = byId<HTMLElement>('joinFan');
const joinForm = byId<HTMLFormElement>('joinForm');
const roomInput = byId<HTMLInputElement>('roomInput');
const nameInput = byId<HTMLInputElement>('nameInput');
const joinError = byId<HTMLElement>('joinError');
const joinBtn = byId<HTMLButtonElement>('joinBtn');

const gameScreen = byId<HTMLElement>('gameScreen');
const gameBrand = byId<HTMLElement>('gameBrand');
const headerRound = byId<HTMLElement>('headerRound');
const roomPill = byId<HTMLElement>('roomPill');
const connDot = byId<HTMLElement>('connDot');
const selfBar = byId<HTMLElement>('selfBar');
const opps = byId<HTMLElement>('opps');
const tableStrip = byId<HTMLElement>('tableStrip');
const board = byId<HTMLElement>('board');
const dock = byId<HTMLElement>('dock');

const resultSheet = byId<HTMLElement>('resultSheet');
const reconnectOverlay = byId<HTMLElement>('reconnectOverlay');
const toastEl = byId<HTMLElement>('toast');

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

interface StoredSession {
  room: string;
  playerId: string;
  resumeToken: string;
  name: string;
}

interface PendingJoin {
  room: string;
  name: string;
  resume?: { playerId: string; resumeToken: string };
}

type ConnState = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'offline';
type SheetMode = 'hidden' | 'round' | 'gameover';
type InteractionKind = 'none' | 'reveal2' | 'swap' | 'discardReveal';

interface CellRef {
  btn: HTMLButtonElement;
  cardEl: HTMLDivElement | null;
  cardId: string | null;
  state: string;
  timer: number | null;
}

const SESSION_KEY = 'hilo.session.v1';
const JOIN_MAX_ATTEMPTS = 3;
const JOIN_ATTEMPT_TIMEOUT = 12000;
const JOIN_RETRY_PAUSE = 1200;
const RESUME_ATTEMPT_TIMEOUT = 9000;

let view: GameView | null = null;
let selfId: string | null = null;
let joined = false;
let connState: ConnState = 'idle';
let pendingJoin: PendingJoin | null = null;
let session: StoredSession | null = null;

let peer: any = null;
let conn: any = null;
let gen = 0;
let joinTimer: number | null = null;
let joinRetryTimer: number | null = null;
let joinAttempt = 0;
let lastJoinAttempts = 0;
let reconnectTimer: number | null = null;
let reconnectAttempts = 0;
let lastSeen = 0;
let pingN = 0;

let actionLock = false;
let lockTimer: number | null = null;

let selectedCells: number[] = [];
let lastPendingKey = '';
let lastKind: InteractionKind = 'none';
let drawMode: 'swap' | 'discardReveal' = 'swap';

let sheetMode: SheetMode = 'hidden';
let sheetKeySeen = '';

let joinErrorText = '';
let toastTimer: number | null = null;
let lastReconnectSig = '';

let cellRefs: CellRef[] = [];

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function esc(input: string): string {
  return String(input == null ? '' : input)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showEl(el: HTMLElement, show: boolean): void {
  if (show) el.hidden = false;
  else el.hidden = true;
}

/** Typographic number without a leading plus (for totals and raw sums). */
function fmtNum(n: number): string {
  return formatCardValue(n);
}

function loadSession(): StoredSession | null {
  try {
    const raw = window.localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== 'object') return null;
    if (typeof obj.room !== 'string' || typeof obj.playerId !== 'string' || typeof obj.resumeToken !== 'string' || typeof obj.name !== 'string') {
      return null;
    }
    return { room: normalizeRoomCode(obj.room), playerId: obj.playerId, resumeToken: obj.resumeToken, name: obj.name };
  } catch (e) {
    return null;
  }
}

function saveSession(s: StoredSession): void {
  try {
    window.localStorage.setItem(SESSION_KEY, JSON.stringify(s));
  } catch (e) {
    // Private mode or full storage: reconnect still works for this tab.
  }
}

function clearSession(): void {
  try {
    window.localStorage.removeItem(SESSION_KEY);
  } catch (e) {
    // ignore
  }
  session = null;
}

function updateUrlRoom(room: string): void {
  try {
    const url = window.location.pathname + '?room=' + encodeURIComponent(room);
    window.history.replaceState(null, '', url);
  } catch (e) {
    // ignore
  }
}

function showToast(message: string): void {
  toastEl.textContent = message;
  toastEl.classList.add('is-visible');
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(function () {
    toastTimer = null;
    toastEl.classList.remove('is-visible');
  }, 2800);
}

function setJoinError(message: string): void {
  joinErrorText = message;
  if (message) {
    joinError.hidden = false;
    joinError.textContent = message;
  } else {
    joinError.hidden = true;
    joinError.textContent = '';
  }
}

function clearLockTimer(): void {
  if (lockTimer) {
    window.clearTimeout(lockTimer);
    lockTimer = null;
  }
}

// ---------------------------------------------------------------------------
// Join screen
// ---------------------------------------------------------------------------

function renderJoinScreen(): void {
  showEl(joinScreen, true);
  showEl(gameScreen, false);
  showEl(resultSheet, false);
  showEl(reconnectOverlay, false);
  document.body.classList.remove('has-sheet');
  const busy = connState === 'connecting';
  joinBtn.disabled = busy;
  joinBtn.textContent = busy ? 'Verbinde …' : 'Platz nehmen';
  if (joinErrorText) {
    joinError.hidden = false;
    joinError.textContent = joinErrorText;
  } else {
    joinError.hidden = true;
    joinError.textContent = '';
  }
}

function startJoin(room: string, name: string, resume?: { playerId: string; resumeToken: string }): void {
  pendingJoin = { room: room, name: name, resume: resume };
  joined = false;
  view = null;
  selfId = null;
  connState = 'connecting';
  joinAttempt = 1;
  lastJoinAttempts = 0;
  joinErrorText = '';
  renderJoinScreen();
  openConnection('join');
}

function failJoin(message: string): void {
  lastJoinAttempts = joinAttempt;
  const room = pendingJoin ? pendingJoin.room : (session ? session.room : roomInput.value);
  const name = pendingJoin ? pendingJoin.name : (session ? session.name : nameInput.value);
  destroyConnection();
  if (reconnectTimer) {
    window.clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  joined = false;
  view = null;
  selfId = null;
  connState = 'idle';
  joinAttempt = 0;
  pendingJoin = null;
  if (room) roomInput.value = room;
  if (name) nameInput.value = name;
  joinErrorText = message;
  renderJoinScreen();
}

/** Repeats a failed join (up to JOIN_MAX_ATTEMPTS total) before showing the error. */
function retryOrFailJoin(message: string): void {
  if (joined || !pendingJoin || connState !== 'connecting') return;
  if (joinAttempt < JOIN_MAX_ATTEMPTS) {
    joinAttempt += 1;
    destroyConnection();
    joinRetryTimer = window.setTimeout(function () {
      joinRetryTimer = null;
      if (joined || !pendingJoin || connState !== 'connecting') return;
      openConnection('join');
    }, JOIN_RETRY_PAUSE);
    return;
  }
  failJoin(message);
}

function handleRejected(msg: any): void {
  const room = pendingJoin ? pendingJoin.room : (session ? session.room : '');
  const name = pendingJoin ? pendingJoin.name : (session ? session.name : '');
  if (msg.code === 'session_expired') clearSession();
  destroyConnection();
  if (reconnectTimer) {
    window.clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  joined = false;
  view = null;
  selfId = null;
  connState = 'idle';
  joinAttempt = 0;
  pendingJoin = null;
  if (room) roomInput.value = room;
  if (name) nameInput.value = name;
  const code = msg && msg.code ? String(msg.code) : '';
  if (code === 'session_expired') joinErrorText = 'Platz neu belegen.';
  else if (code === 'in_progress') joinErrorText = 'Spiel läuft schon.';
  else if (code === 'room_full') joinErrorText = 'Tisch ist voll.';
  else if (code === 'name_taken') joinErrorText = 'Name ist vergeben.';
  else joinErrorText = msg.message || 'Beitritt nicht möglich.';
  renderJoinScreen();
}

function handleWelcome(msg: any): void {
  if (joinTimer) {
    window.clearTimeout(joinTimer);
    joinTimer = null;
  }
  if (joinRetryTimer) {
    window.clearTimeout(joinRetryTimer);
    joinRetryTimer = null;
  }
  joinAttempt = 0;
  const wasReconnect = joined || !!(pendingJoin && pendingJoin.resume) || !!msg.resumed;
  const room = (pendingJoin && pendingJoin.room) || (session && session.room) || (msg.view && msg.view.roomCode) || '';
  const name = (pendingJoin && pendingJoin.name) || (session && session.name) || '';
  joined = true;
  connState = 'connected';
  view = msg.view;
  selfId = msg.playerId;
  session = { room: room, playerId: msg.playerId, resumeToken: msg.resumeToken, name: name };
  saveSession(session);
  pendingJoin = null;
  reconnectAttempts = 0;
  if (reconnectTimer) {
    window.clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  actionLock = false;
  clearLockTimer();
  lastSeen = Date.now();
  sheetKeySeen = '';
  lastPendingKey = '';
  sheetMode = 'hidden';
  selectedCells = [];
  lastKind = 'none';
  drawMode = 'swap';
  joinErrorText = '';
  updateUrlRoom(room);
  renderAll();
  if (wasReconnect && msg.resumed) showToast('Wieder verbunden');
}

// ---------------------------------------------------------------------------
// Connection
// ---------------------------------------------------------------------------

function destroyConnection(): void {
  gen += 1;
  if (joinTimer) {
    window.clearTimeout(joinTimer);
    joinTimer = null;
  }
  if (joinRetryTimer) {
    window.clearTimeout(joinRetryTimer);
    joinRetryTimer = null;
  }
  const c = conn;
  conn = null;
  if (c) {
    try { c.removeAllListeners(); } catch (e) { /* ignore */ }
    try { c.close(); } catch (e) { /* ignore */ }
  }
  const p = peer;
  peer = null;
  if (p) {
    try { p.removeAllListeners(); } catch (e) { /* ignore */ }
    try { p.destroy(); } catch (e) { /* ignore */ }
  }
}

function openConnection(kind: 'join' | 'resume'): void {
  destroyConnection();
  const myGen = ++gen;
  const room = kind === 'resume' ? (session ? session.room : '') : (pendingJoin ? pendingJoin.room : '');
  if (!room) {
    if (kind === 'join') failJoin('Code fehlt.');
    return;
  }
  let p: any;
  try {
    p = new Peer(undefined, getPeerOptions());
  } catch (e) {
    if (kind === 'join') failJoin('Verbindung fehlgeschlagen.');
    else scheduleReconnect();
    return;
  }
  peer = p;
  joinTimer = window.setTimeout(function () {
    joinTimer = null;
    if (myGen !== gen) return;
    if (kind === 'join') {
      retryOrFailJoin('Tisch antwortet nicht.');
    } else {
      destroyConnection();
      scheduleReconnect();
    }
  }, kind === 'resume' ? RESUME_ATTEMPT_TIMEOUT : JOIN_ATTEMPT_TIMEOUT);

  p.on('open', function () {
    if (myGen !== gen) return;
    let c: any;
    try {
      c = p.connect(peerIdForRoom(room), { reliable: true, serialization: 'json' });
    } catch (e) {
      if (kind === 'join') retryOrFailJoin('Verbindung fehlgeschlagen.');
      else {
        destroyConnection();
        scheduleReconnect();
      }
      return;
    }
    conn = c;
    c.on('open', function () {
      if (myGen !== gen) return;
      let msg: any = null;
      if (kind === 'resume' && session) {
        msg = { t: 'join', name: session.name, playerId: session.playerId, resumeToken: session.resumeToken };
      } else if (pendingJoin) {
        msg = { t: 'join', name: pendingJoin.name };
        if (pendingJoin.resume) {
          msg.playerId = pendingJoin.resume.playerId;
          msg.resumeToken = pendingJoin.resume.resumeToken;
        }
      }
      if (!msg) return;
      try {
        c.send(msg);
      } catch (e) {
        if (kind === 'join') retryOrFailJoin('Verbindung fehlgeschlagen.');
        else {
          destroyConnection();
          scheduleReconnect();
        }
      }
    });
    c.on('data', function (raw: any) {
      if (myGen !== gen) return;
      handleMessage(safeParseMessage(raw));
    });
    c.on('close', function () {
      if (myGen !== gen) return;
      onConnectionLost(kind);
    });
    c.on('error', function () {
      if (myGen !== gen) return;
      onConnectionLost(kind);
    });
  });

  p.on('error', function (err: any) {
    if (myGen !== gen) return;
    onPeerError(err, kind);
  });
  p.on('close', function () {
    if (myGen !== gen) return;
    onConnectionLost(kind);
  });
}

function onConnectionLost(kind: 'join' | 'resume'): void {
  if (kind === 'join' && !joined) {
    retryOrFailJoin('Verbindung abgebrochen.');
    return;
  }
  if (joined) {
    handleLost();
    return;
  }
  if (kind === 'resume') {
    destroyConnection();
    scheduleReconnect();
  }
}

function onPeerError(err: any, kind: 'join' | 'resume'): void {
  const type = err && err.type ? String(err.type) : '';
  if (kind === 'join' && !joined) {
    if (type === 'browser-incompatible') {
      failJoin('Browser nicht unterstützt.');
    } else if (type === 'peer-unavailable') {
      retryOrFailJoin('Tisch nicht gefunden.');
    } else if (type === 'network' || type === 'server-error' || type === 'socket-error' || type === 'socket-closed' || type === 'unavailable-id') {
      retryOrFailJoin('Server nicht erreichbar.');
    } else {
      retryOrFailJoin('Verbindung fehlgeschlagen.');
    }
    return;
  }
  destroyConnection();
  scheduleReconnect();
}

function handleLost(): void {
  if (!joined) return;
  if (connState === 'reconnecting' || connState === 'offline') return;
  connState = navigator.onLine === false ? 'offline' : 'reconnecting';
  actionLock = false;
  clearLockTimer();
  destroyConnection();
  renderConn();
  renderReconnect();
  if (view) renderDock();
  scheduleReconnect(700);
}

function scheduleReconnect(delay?: number): void {
  if (!joined || !session) return;
  if (reconnectTimer) window.clearTimeout(reconnectTimer);
  reconnectAttempts += 1;
  const wait = typeof delay === 'number' ? delay : Math.min(800 + reconnectAttempts * 700, 5000);
  reconnectTimer = window.setTimeout(function () {
    reconnectTimer = null;
    attemptReconnect();
  }, wait);
}

function attemptReconnect(): void {
  if (!joined || !session) return;
  if (navigator.onLine === false) {
    connState = 'offline';
    renderConn();
    renderReconnect();
    return;
  }
  connState = 'reconnecting';
  renderConn();
  renderReconnect();
  openConnection('resume');
}

function manualReconnect(): void {
  if (!joined || !session) return;
  if (reconnectTimer) {
    window.clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  reconnectAttempts = 0;
  attemptReconnect();
}

function leaveSeat(): void {
  const room = session ? session.room : roomInput.value;
  const name = session ? session.name : nameInput.value;
  clearSession();
  if (reconnectTimer) {
    window.clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  destroyConnection();
  joined = false;
  view = null;
  selfId = null;
  connState = 'idle';
  joinAttempt = 0;
  pendingJoin = null;
  actionLock = false;
  clearLockTimer();
  joinErrorText = '';
  if (room) roomInput.value = room;
  if (name) nameInput.value = name;
  renderJoinScreen();
}

function sendPing(): void {
  if (!conn || !conn.open) return;
  pingN += 1;
  try {
    conn.send({ t: 'ping', n: pingN });
  } catch (e) {
    // Heartbeat timeout or close event will trigger the reconnect.
  }
}

function handleMessage(msg: any): void {
  if (!msg || typeof msg !== 'object') return;
  lastSeen = Date.now();
  const t = String(msg.t || '');
  if (t === 'pong') return;
  if (t === 'welcome') {
    handleWelcome(msg);
    return;
  }
  if (t === 'state') {
    if (!joined || !msg.view) return;
    const nextView = msg.view as GameView;
    view = nextView;
    if (nextView.selfId) selfId = nextView.selfId;
    actionLock = false;
    clearLockTimer();
    renderAll();
    return;
  }
  if (t === 'rejected') {
    handleRejected(msg);
    return;
  }
  if (t === 'error') {
    actionLock = false;
    clearLockTimer();
    showToast(msg.message || 'Fehlgeschlagen.');
    if (joined && view) renderDock();
  }
}

function sendAction(action: any): void {
  if (actionLock) return;
  if (!joined || connState !== 'connected' || !conn || !conn.open) {
    showToast('Nicht verbunden');
    return;
  }
  actionLock = true;
  try {
    conn.send({ t: 'action', action: action });
  } catch (e) {
    actionLock = false;
    showToast('Senden fehlgeschlagen');
    return;
  }
  clearLockTimer();
  lockTimer = window.setTimeout(function () {
    lockTimer = null;
    actionLock = false;
    if (joined && view) renderDock();
  }, 3500);
  renderDock();
}

// ---------------------------------------------------------------------------
// Interaction / selection
// ---------------------------------------------------------------------------

function currentKind(): InteractionKind {
  if (!view) return 'none';
  const self = selfPlayer(view);
  if (!self) return 'none';
  if (view.phase === 'reveal2' && self.initialRevealed === 0) return 'reveal2';
  if (view.phase === 'playing' && self.isCurrent && view.pending && view.pending.playerId === self.id) {
    if (view.pending.source === 'discard') return 'swap';
    return drawMode === 'discardReveal' ? 'discardReveal' : 'swap';
  }
  return 'none';
}

interface Interaction {
  kind: InteractionKind;
  selectable: boolean[];
  selected: number[];
}

function getInteraction(): Interaction {
  const kind = currentKind();
  const selectable: boolean[] = [false, false, false, false, false, false, false, false, false];
  const self = view ? selfPlayer(view) : null;
  if (self && kind !== 'none') {
    let i = 0;
    for (i = 0; i < 9; i++) {
      const cell = self.grid[i];
      if (!cell || cell.state === 'empty') continue;
      if (kind === 'reveal2' || kind === 'discardReveal') selectable[i] = cell.state === 'hidden';
      else selectable[i] = true;
    }
  }
  const selected: number[] = [];
  let j = 0;
  for (j = 0; j < selectedCells.length; j++) {
    const idx = selectedCells[j];
    if (selectable[idx] && selected.indexOf(idx) < 0) selected.push(idx);
  }
  return { kind: kind, selectable: selectable, selected: selected };
}

function syncSelection(): void {
  const kind = currentKind();
  if (kind !== lastKind) {
    selectedCells = [];
    lastKind = kind;
  }
  selectedCells = getInteraction().selected;
}

function onCellTap(index: number): void {
  if (!view || !joined || actionLock) return;
  const info = getInteraction();
  if (!info.selectable[index]) return;
  if (info.kind === 'reveal2') {
    const pos = selectedCells.indexOf(index);
    if (pos >= 0) {
      selectedCells.splice(pos, 1);
    } else if (selectedCells.length < 2) {
      selectedCells.push(index);
    } else {
      selectedCells = [selectedCells[1], index];
    }
  } else if (info.kind === 'swap' || info.kind === 'discardReveal') {
    if (selectedCells.length === 1 && selectedCells[0] === index) selectedCells = [];
    else selectedCells = [index];
  } else {
    return;
  }
  renderBoard();
  renderDock();
}

// ---------------------------------------------------------------------------
// Rendering: game screen
// ---------------------------------------------------------------------------

function buildBoard(): void {
  board.innerHTML = '';
  cellRefs = [];
  let i = 0;
  for (i = 0; i < 9; i++) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cell';
    btn.setAttribute('data-cell', String(i));
    btn.setAttribute('data-state', 'empty');
    (function (idx: number) {
      btn.addEventListener('click', function () {
        onCellTap(idx);
      });
    })(i);
    board.appendChild(btn);
    cellRefs.push({ btn: btn, cardEl: null, cardId: null, state: 'empty', timer: null });
  }
}

function renderHeader(): void {
  if (!view) return;
  headerRound.textContent = 'Runde ' + String(view.roundNumber);
  roomPill.textContent = view.roomCode;
}

function selfSubtitle(self: PlayerView): string {
  if (!view) return '';
  if (view.phase === 'reveal2') {
    return self.initialRevealed === 0 ? 'Zwei Karten aufdecken' : 'Bereit';
  }
  if (view.phase === 'playing') {
    if (self.isCurrent) {
      if (view.pending && view.pending.playerId === self.id) {
        return view.pending.source === 'draw' ? 'Karte gezogen' : 'Ablage genommen';
      }
      return 'Dein Zug';
    }
    const cur = viewPlayer(view, view.currentPlayerId);
    const curName = cur ? cur.name : 'Mitspieler';
    if (view.finishing) {
      return self.isEnder ? 'Letzter Zug' : curName + ' · letzter Zug';
    }
    return curName + ' am Zug';
  }
  if (view.phase === 'roundEnd') return 'Runde gewertet';
  if (view.phase === 'gameOver') return 'Spiel beendet';
  return '';
}

function renderSelf(): void {
  if (!view) return;
  const self = selfPlayer(view);
  if (!self) {
    selfBar.className = 'self-bar';
    selfBar.innerHTML = '';
    return;
  }
  selfBar.className = 'self-bar' + (self.isCurrent ? ' is-turn' : '');
  selfBar.innerHTML =
    '<div class="self-info">' +
    '<div class="self-name">' + esc(self.name) + '</div>' +
    '<div class="self-sub">' + esc(selfSubtitle(self)) + '</div>' +
    '</div>' +
    '<div class="self-total"><span class="self-total-num">' + fmtNum(self.total) + '</span><span class="self-total-unit">Punkte</span></div>';
}

function renderOpps(): void {
  if (!view) return;
  const others: PlayerView[] = [];
  let i = 0;
  for (i = 0; i < view.players.length; i++) {
    if (view.players[i].id !== view.selfId) others.push(view.players[i]);
  }
  opps.hidden = others.length === 0;
  let html = '';
  for (i = 0; i < others.length; i++) {
    const p = others[i];
    html +=
      '<div class="opp' + (p.isCurrent ? ' is-current' : '') + (p.connected ? '' : ' is-offline') + '" data-player-id="' + esc(p.id) + '">' +
      '<span class="opp-name">' + esc(p.name) + '</span><span class="opp-total">' + fmtNum(p.total) + '</span>' +
      '</div>';
  }
  opps.innerHTML = html;
}

function renderTable(): void {
  if (!view) return;
  const top = view.discardTop;
  const pending = view.pending;
  const pendingPlayer = pending ? viewPlayer(view, pending.playerId) : null;
  let holdHtml = '';
  if (pending && pending.card) {
    const isMine = pending.playerId === view.selfId;
    const label = isMine ? (pending.source === 'draw' ? 'Gezogen' : 'Ablage') : (pendingPlayer ? esc(pendingPlayer.name) : 'Karte');
    holdHtml =
      '<div class="table-card-slot">' + cardHtml(pending.card, true) + '</div>' +
      '<div class="table-label">' + label + '</div>' +
      '<div class="table-value is-accent">' + esc(cardName(pending.card)) + '</div>';
  } else if (pending) {
    const who = pendingPlayer ? esc(pendingPlayer.name) : 'Jemand';
    holdHtml = '<div class="hold-empty">' + iconSvg('eye') + '<span>' + who + ' zieht</span></div>';
  } else if (view.phase === 'reveal2') {
    holdHtml = '<div class="hold-empty">' + iconSvg('eye') + '<span>Startkarten</span></div>';
  } else if (view.phase === 'playing') {
    const self = selfPlayer(view);
    const cur = viewPlayer(view, view.currentPlayerId);
    const txt = self && self.isCurrent ? 'Dein Zug' : (cur ? esc(cur.name) : 'Am Zug');
    holdHtml = '<div class="hold-empty">' + iconSvg('info') + '<span>' + txt + '</span></div>';
  } else if (view.phase === 'roundEnd') {
    holdHtml = '<div class="hold-empty">' + iconSvg('crown') + '<span>Gewertet</span></div>';
  } else if (view.phase === 'gameOver') {
    holdHtml = '<div class="hold-empty">' + iconSvg('crown') + '<span>Beendet</span></div>';
  } else {
    holdHtml = '<div class="hold-empty">' + iconSvg('info') + '<span>Bereit</span></div>';
  }

  tableStrip.innerHTML =
    '<div class="table-cell">' +
    '<div class="table-card-slot"><div class="mini-stack"><span class="mini-under mini-under-2"></span><span class="mini-under mini-under-1"></span>' +
    cardHtml(null, false) +
    '<span class="mini-count">' + String(view.drawCount) + '</span></div></div>' +
    '<div class="table-label">Stapel</div>' +
    '<div class="table-value">' + String(view.drawCount) + '</div>' +
    '</div>' +
    '<div class="table-cell">' +
    '<div class="table-card-slot">' + (top ? cardHtml(top, true) : '') + '</div>' +
    '<div class="table-label">Ablage</div>' +
    '<div class="table-value">' + (top ? esc(cardName(top)) : 'Leer') + '</div>' +
    '</div>' +
    '<div class="table-cell">' + holdHtml + '</div>';
}

function renderBoard(): void {
  if (!view) return;
  const self = selfPlayer(view);
  const info = getInteraction();
  let i = 0;
  for (i = 0; i < 9; i++) {
    const ref = cellRefs[i];
    if (!ref) continue;
    const cell = self ? self.grid[i] : { state: 'empty' as 'empty' };
    const state = cell.state;
    const card: Card | null = cell.card ? cell.card : null;

    if (state === 'empty' || !card) {
      if (ref.timer) {
        window.clearTimeout(ref.timer);
        ref.timer = null;
      }
      if (ref.cardEl) {
        ref.cardEl.remove();
        ref.cardEl = null;
      }
      ref.cardId = null;
      ref.state = 'empty';
      ref.btn.classList.add('is-empty');
      ref.btn.classList.remove('is-selectable', 'is-selected');
      ref.btn.disabled = true;
      ref.btn.setAttribute('data-state', 'empty');
      ref.btn.removeAttribute('data-card');
      ref.btn.setAttribute('aria-label', 'Feld ' + String(i + 1) + ', leer');
      ref.btn.setAttribute('aria-pressed', 'false');
      continue;
    }

    ref.btn.classList.remove('is-empty');
    ref.btn.setAttribute('data-card', card.id);
    ref.btn.setAttribute('data-state', state);

    if (!ref.cardEl) {
      const cardEl = document.createElement('div');
      cardEl.className = 'card';
      cardEl.innerHTML = cardInnerHtml(card);
      ref.btn.appendChild(cardEl);
      ref.cardEl = cardEl;
      ref.cardId = card.id;
      ref.state = state;
      if (state === 'open') {
        // Force a layout pass so the flip from back to front animates.
        void cardEl.offsetWidth;
        cardEl.classList.add('is-faceup');
      }
    } else if (ref.cardId !== card.id) {
      if (ref.timer) {
        window.clearTimeout(ref.timer);
        ref.timer = null;
      }
      ref.cardEl.classList.remove('is-swapping');
      ref.cardEl.innerHTML = cardInnerHtml(card);
      ref.cardId = card.id;
      if (state === 'open') {
        ref.cardEl.classList.add('is-faceup');
        void ref.cardEl.offsetWidth;
        ref.cardEl.classList.add('is-swapping');
        const el = ref.cardEl;
        ref.timer = window.setTimeout(function () {
          el.classList.remove('is-swapping');
          ref.timer = null;
        }, 340);
      } else {
        ref.cardEl.classList.remove('is-faceup');
      }
      ref.state = state;
    } else if (ref.state !== state) {
      if (state === 'open') ref.cardEl.classList.add('is-faceup');
      else ref.cardEl.classList.remove('is-faceup');
      ref.state = state;
    }

    const selectable = !!info.selectable[i];
    const selected = info.selected.indexOf(i) >= 0;
    ref.btn.disabled = !selectable;
    if (selectable) ref.btn.classList.add('is-selectable');
    else ref.btn.classList.remove('is-selectable');
    if (selected) ref.btn.classList.add('is-selected');
    else ref.btn.classList.remove('is-selected');
    ref.btn.setAttribute('aria-label', 'Feld ' + String(i + 1) + ', ' + (state === 'open' ? cardName(card) : 'verdeckt'));
    ref.btn.setAttribute('aria-pressed', selected ? 'true' : 'false');
  }
}

function renderDock(): void {
  if (!view) return;
  const self = selfPlayer(view);
  const info = getInteraction();
  const locked = actionLock;
  const kind = info.kind;
  const selected = info.selected;
  dock.setAttribute('data-kind', kind);
  gameScreen.setAttribute('data-dock-kind', kind);
  let html = '';

  if (!self) {
    html = '<div class="dock-head"><div class="dock-title">Einen Moment</div></div>';
    dock.innerHTML = html;
    return;
  }

  if (view.phase === 'reveal2') {
    if (self.initialRevealed === 0) {
      let text = 'Zwei Karten wählen';
      if (selected.length === 1) text = 'Noch eine Karte';
      else if (selected.length === 2) text = 'Beide aufdecken';
      const canConfirm = selected.length === 2 && !locked;
      html =
        '<div class="dock-head"><div class="dock-title">Startkarten</div><div class="dock-text">' + text + '</div></div>' +
        '<div class="dock-progress" aria-hidden="true"><i class="' + (selected.length >= 1 ? 'is-on' : '') + '"></i><i class="' + (selected.length >= 2 ? 'is-on' : '') + '"></i></div>' +
        '<div class="dock-actions"><button type="button" class="dock-btn is-primary is-full" data-dock="confirm"' + (canConfirm ? '' : ' disabled') + '>' + iconSvg('eye') + '<span>Aufdecken</span></button></div>';
    } else {
      let ready = 0;
      let i = 0;
      for (i = 0; i < view.players.length; i++) {
        if (view.players[i].initialRevealed >= 2) ready += 1;
      }
      html = '<div class="dock-head"><div class="dock-title">Startkarten offen</div><div class="dock-text">' + String(ready) + ' von ' + String(view.players.length) + ' bereit</div></div>';
    }
    dock.innerHTML = html;
    return;
  }

  if (view.phase === 'playing') {
    if (!self.isCurrent) {
      const cur = viewPlayer(view, view.currentPlayerId);
      const curName = cur ? cur.name : 'Mitspieler';
      let text = '';
      if (view.finishing) {
        const left = view.finishing.turnsLeft;
        if (self.isEnder) text = 'Noch ' + String(left) + ' ' + (left === 1 ? 'Zug' : 'Züge');
        else text = 'Letzter Zug · noch ' + String(left);
      }
      html = '<div class="dock-head"><div class="dock-title">' + esc(curName) + ' am Zug</div>' + (text ? '<div class="dock-text">' + esc(text) + '</div>' : '') + '</div>';
      dock.innerHTML = html;
      return;
    }

    if (!view.pending) {
      const top = view.discardTop;
      html =
        '<div class="dock-head"><div class="dock-title">Dein Zug</div></div>' +
        '<div class="dock-actions">' +
        '<button type="button" class="dock-btn is-primary" data-dock="draw"' + (locked ? ' disabled' : '') + '>' + iconSvg('stack') + '<span class="btn-stack"><span class="btn-main">Nachziehen</span><span class="btn-sub">Verdeckt</span></span></button>' +
        '<button type="button" class="dock-btn is-secondary" data-dock="takeDiscard"' + (locked || !top ? ' disabled' : '') + '>' + iconSvg('discard') + '<span class="btn-stack"><span class="btn-main">Ablage</span><span class="btn-sub">' + (top ? esc(cardName(top)) : 'Leer') + '</span></span></button>' +
        '</div>';
      dock.innerHTML = html;
      return;
    }

    const heldName = view.pending.card ? cardName(view.pending.card) : 'Karte';
    if (view.pending.source === 'discard') {
      const canConfirm = selected.length === 1 && !locked;
      html =
        '<div class="dock-head"><div class="dock-title">Tauschen</div><div class="dock-text">' + esc(heldName) + ' gegen eine Karte</div></div>' +
        '<div class="dock-actions"><button type="button" class="dock-btn is-primary is-full" data-dock="confirm"' + (canConfirm ? '' : ' disabled') + '>' + iconSvg('swap') + '<span>' + (selected.length === 1 ? 'Tauschen' : 'Feld wählen') + '</span></button></div>';
      dock.innerHTML = html;
      return;
    }

    // Pending card drawn from the draw pile: choose swap or discard + reveal.
    const isSwap = drawMode === 'swap';
    let hiddenAvailable = false;
    let i = 0;
    for (i = 0; i < 9; i++) {
      const c = self.grid[i];
      if (c && c.state === 'hidden') hiddenAvailable = true;
    }
    const canConfirm = selected.length === 1 && !locked && (isSwap || hiddenAvailable);
    const confirmLabel = selected.length === 1 ? (isSwap ? 'Tauschen' : 'Ablegen & aufdecken') : (isSwap ? 'Feld wählen' : 'Verdeckte Karte wählen');
    html =
      '<div class="dock-head"><div class="dock-title">Karte gezogen</div><div class="dock-text">' + esc(heldName) + '</div></div>' +
      '<div class="segmented" role="group" aria-label="Zugart">' +
      '<button type="button" data-dock="mode-swap" class="' + (isSwap ? 'is-active' : '') + '" aria-pressed="' + (isSwap ? 'true' : 'false') + '">Tauschen</button>' +
      '<button type="button" data-dock="mode-discard" class="' + (!isSwap ? 'is-active' : '') + '" aria-pressed="' + (!isSwap ? 'true' : 'false') + '">Ablegen &amp; aufdecken</button>' +
      '</div>' +
      '<div class="dock-actions"><button type="button" class="dock-btn is-primary is-full" data-dock="confirm"' + (canConfirm ? '' : ' disabled') + '>' + iconSvg(isSwap ? 'swap' : 'eye') + '<span>' + confirmLabel + '</span></button></div>';
    dock.innerHTML = html;
    return;
  }

  if (view.phase === 'roundEnd') {
    const rr = view.roundResult;
    const ender = rr ? viewPlayer(view, rr.enderId) : null;
    const enderName = ender ? ender.name : 'Jemand';
    html =
      '<div class="dock-head"><div class="dock-title">Runde gewertet</div><div class="dock-text">' + esc(enderName) + ' beendet</div></div>' +
      '<div class="dock-actions"><button type="button" class="dock-btn is-primary is-full" data-dock="show-result">' + iconSvg('eye') + '<span>Wertung</span></button></div>';
    dock.innerHTML = html;
    return;
  }

  if (view.phase === 'gameOver') {
    const rr = view.roundResult;
    const winners = rr ? rr.championIds : [];
    let names = '';
    let i = 0;
    for (i = 0; i < winners.length; i++) {
      const p = viewPlayer(view, winners[i]);
      if (p) names += (names ? ' & ' : '') + p.name;
    }
    const text = winners.length > 1 ? names + ' teilen sich den Sieg' : (names ? names + ' gewinnt' : 'Spiel beendet');
    html =
      '<div class="dock-head"><div class="dock-title">Spiel beendet</div><div class="dock-text">' + esc(text) + '</div></div>' +
      '<div class="dock-actions"><button type="button" class="dock-btn is-primary is-full" data-dock="show-result">' + iconSvg('crown') + '<span>Spielende</span></button></div>';
    dock.innerHTML = html;
    return;
  }

  html = '<div class="dock-head"><div class="dock-title">Einen Moment</div></div>';
  dock.innerHTML = html;
}

// ---------------------------------------------------------------------------
// Rendering: result sheets
// ---------------------------------------------------------------------------

function findRoundPlayer(rr: any, playerId: string): any {
  if (!rr || !rr.results) return null;
  let i = 0;
  for (i = 0; i < rr.results.length; i++) {
    if (rr.results[i].playerId === playerId) return rr.results[i];
  }
  return null;
}

function sheetHead(kicker: string, titleHtml: string): string {
  return (
    '<div class="sheet-head"><div><div class="sheet-kicker">' + kicker + '</div><h2 class="sheet-title">' + titleHtml + '</h2></div>' +
    '<button type="button" class="sheet-close" data-sheet="close" aria-label="Schließen">' + iconSvg('x') + '</button></div>'
  );
}

function buildRoundSheet(): string {
  if (!view) return '';
  const rr = view.roundResult;
  if (!rr) return '';
  let rows = '';
  let i = 0;
  for (i = 0; i < view.players.length; i++) {
    const p = view.players[i];
    const res = findRoundPlayer(rr, p.id);
    const raw = res ? res.raw : 0;
    const pts = res ? res.points : 0;
    const doubled = !!(res && res.doubled);
    const isEnder = p.id === rr.enderId;
    let tags = '';
    if (p.id === view.selfId) tags += '<span class="res-tag is-me">Du</span>';
    if (isEnder) tags += '<span class="res-tag">Ender</span>';
    rows +=
      '<div class="res-row' + (isEnder ? ' is-ender' : '') + '" data-player-id="' + esc(p.id) + '">' +
      '<div><div class="res-name"><span class="res-player">' + esc(p.name) + '</span>' + tags + '</div><div class="res-detail">Summe ' + fmtNum(raw) + '</div></div>' +
      '<div class="res-points' + (doubled ? ' is-doubled' : '') + '">' + formatSigned(pts) + '</div>' +
      '<div class="res-total"><b>' + fmtNum(p.total) + '</b></div>' +
      '</div>';
  }

  return (
    '<div class="sheet" role="dialog" aria-modal="true" aria-label="Rundenwertung">' +
    sheetHead('Runde ' + String(rr.roundNumber), 'Wertung') +
    '<div class="res-table">' +
    '<div class="res-head-row"><span>Spieler</span><span>Runde</span><span>Gesamt</span></div>' +
    rows +
    '</div>' +
    '<div class="sheet-actions"><button type="button" class="btn btn-secondary" data-sheet="close">Tisch</button></div>' +
    '</div>'
  );
}

function buildGameOverSheet(): string {
  if (!view) return '';
  const rr = view.roundResult;
  const winners: string[] = rr ? rr.championIds.slice() : [];
  const winnerPlayers: PlayerView[] = [];
  let i = 0;
  for (i = 0; i < winners.length; i++) {
    const p = viewPlayer(view, winners[i]);
    if (p) winnerPlayers.push(p);
  }
  const selfWon = winners.indexOf(view.selfId || '') >= 0;
  let title = 'Spiel beendet';
  if (winnerPlayers.length > 1) title = 'Gleichstand';
  else if (winnerPlayers.length === 1) title = selfWon ? 'Du gewinnst' : winnerPlayers[0].name + ' gewinnt';

  const sorted = view.players.slice().sort(function (a, b) {
    if (a.total !== b.total) return a.total - b.total;
    return a.seat - b.seat;
  });
  let standings = '';
  for (i = 0; i < sorted.length; i++) {
    const p = sorted[i];
    const isWinner = winners.indexOf(p.id) >= 0;
    standings +=
      '<div class="standing-row' + (isWinner ? ' is-winner' : '') + '" data-player-id="' + esc(p.id) + '">' +
      '<span class="standing-rank">' + String(i + 1) + '.</span>' +
      '<span class="standing-name">' + (isWinner ? iconSvg('crown') : '') + '<span class="res-player">' + esc(p.name) + '</span>' + (p.id === view.selfId ? '<span class="res-tag is-me">Du</span>' : '') + '</span>' +
      '<span class="standing-pts">' + fmtNum(p.total) + '</span><span class="standing-unit">Pkt.</span>' +
      '</div>';
  }

  let historyHtml = '';
  if (view.history.length > 0) {
    let headCells = '<th>Runde</th>';
    for (i = 0; i < view.players.length; i++) headCells += '<th>' + esc(view.players[i].name) + '</th>';
    let body = '';
    let r = 0;
    for (r = 0; r < view.history.length; r++) {
      const round = view.history[r];
      let cells = '<td>' + String(round.roundNumber) + '</td>';
      let p = 0;
      for (p = 0; p < view.players.length; p++) {
        const res = findRoundPlayer(round, view.players[p].id);
        const pts = res ? res.points : 0;
        const doubled = !!(res && res.doubled);
        cells += '<td class="' + (doubled ? 'is-doubled' : '') + '"' + (doubled ? ' title="verdoppelt"' : '') + '>' + formatSigned(pts) + '</td>';
      }
      body += '<tr>' + cells + '</tr>';
    }
    let totalCells = '<td>Gesamt</td>';
    for (i = 0; i < view.players.length; i++) totalCells += '<td class="is-total">' + fmtNum(view.players[i].total) + '</td>';
    historyHtml =
      '<div class="history-block"><p class="history-title">Rundenverlauf</p><div class="history-scroll"><table class="history-table">' +
      '<thead><tr>' + headCells + '</tr></thead><tbody>' + body + '<tr>' + totalCells + '</tr></tbody></table></div></div>';
  }

  return (
    '<div class="sheet" role="dialog" aria-modal="true" aria-label="Spielende">' +
    sheetHead('Spiel beendet', iconSvg('crown') + esc(title)) +
    '<div class="standings">' + standings + '</div>' +
    historyHtml +
    '<div class="sheet-actions"><button type="button" class="btn btn-secondary" data-sheet="close">Tisch</button></div>' +
    '</div>'
  );
}

function renderSheet(): void {
  if (!view || !joined || sheetMode === 'hidden') {
    showEl(resultSheet, false);
    resultSheet.removeAttribute('data-mode');
    document.body.classList.remove('has-sheet');
    return;
  }
  resultSheet.innerHTML = sheetMode === 'gameover' ? buildGameOverSheet() : buildRoundSheet();
  resultSheet.setAttribute('data-mode', sheetMode);
  showEl(resultSheet, true);
  document.body.classList.add('has-sheet');
}

function closeSheet(): void {
  sheetMode = 'hidden';
  renderSheet();
}

// ---------------------------------------------------------------------------
// Rendering: connection indicators
// ---------------------------------------------------------------------------

function renderConn(): void {
  let cls = 'conn-dot';
  let title = 'Verbunden';
  if (connState === 'connected') {
    cls = 'conn-dot';
    title = 'Verbunden';
  } else if (connState === 'connecting') {
    cls = 'conn-dot is-connecting';
    title = 'Verbinde …';
  } else {
    cls = 'conn-dot is-offline';
    title = connState === 'offline' ? 'Offline' : 'Verbindung wird wiederhergestellt';
  }
  connDot.className = cls;
  connDot.setAttribute('title', title);
}

function renderReconnect(): void {
  const show = joined && connState !== 'connected';
  if (!show) {
    showEl(reconnectOverlay, false);
    reconnectOverlay.removeAttribute('data-state');
    lastReconnectSig = '';
    return;
  }
  const sig = connState + '|' + (session ? session.room : '');
  if (sig !== lastReconnectSig || reconnectOverlay.hidden) {
    lastReconnectSig = sig;
    const offline = connState === 'offline';
    reconnectOverlay.setAttribute('data-state', connState);
    reconnectOverlay.innerHTML =
      '<div class="reconnect-card">' +
      brandMarkHtml() +
      '<h2 class="reconnect-title">' + (offline ? 'Kein Netz' : 'Verbindung weg') + '</h2>' +
      '<p class="reconnect-text">' + (offline ? 'Wird automatisch neu verbunden.' : 'Tisch wird gesucht.') + '</p>' +
      '<div class="reconnect-actions">' +
      '<button type="button" class="btn btn-primary" data-reconnect="now">Jetzt verbinden</button>' +
      '<button type="button" class="btn btn-secondary" data-reconnect="leave">Platz wechseln</button>' +
      '</div></div>';
  }
  showEl(reconnectOverlay, true);
}

// ---------------------------------------------------------------------------
// Main render
// ---------------------------------------------------------------------------

function renderAll(): void {
  if (!joined || !view) {
    renderJoinScreen();
    return;
  }
  showEl(joinScreen, false);
  showEl(gameScreen, true);
  gameScreen.setAttribute('data-phase', view.phase);
  gameScreen.setAttribute('data-turn', view.currentPlayerId || '');
  gameScreen.setAttribute('data-self', view.selfId || '');
  gameScreen.setAttribute('data-round', String(view.roundNumber));

  // Every fresh pending card starts in "swap" mode; the player can switch to
  // "discard & reveal" explicitly for the drawn card.
  const pend = view.pending;
  const pendKey = pend ? pend.playerId + ':' + pend.source + ':' + (pend.card ? pend.card.id : '') : '';
  if (pendKey !== lastPendingKey) {
    lastPendingKey = pendKey;
    drawMode = 'swap';
  }

  syncSelection();
  renderHeader();
  renderSelf();
  renderOpps();
  renderTable();
  renderBoard();
  renderDock();

  if (view.phase === 'roundEnd' || view.phase === 'gameOver') {
    const key = view.phase + ':' + String(view.roundNumber);
    if (key !== sheetKeySeen) {
      sheetKeySeen = key;
      sheetMode = view.phase === 'gameOver' ? 'gameover' : 'round';
    }
  } else {
    sheetKeySeen = '';
    sheetMode = 'hidden';
  }
  renderSheet();
  renderConn();
  renderReconnect();
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

function handleDockAction(action: string | null): void {
  if (!view || !joined) return;
  if (action === 'mode-swap') {
    if (drawMode !== 'swap') {
      drawMode = 'swap';
      selectedCells = [];
      renderBoard();
      renderDock();
    }
    return;
  }
  if (action === 'mode-discard') {
    if (drawMode !== 'discardReveal') {
      drawMode = 'discardReveal';
      selectedCells = [];
      renderBoard();
      renderDock();
    }
    return;
  }
  if (action === 'show-result') {
    sheetMode = view.phase === 'gameOver' ? 'gameover' : 'round';
    renderSheet();
    return;
  }
  if (actionLock) return;
  if (action === 'draw') {
    sendAction({ type: 'draw' });
    return;
  }
  if (action === 'takeDiscard') {
    sendAction({ type: 'takeDiscard' });
    return;
  }
  if (action === 'confirm') {
    const info = getInteraction();
    if (info.kind === 'reveal2') {
      if (info.selected.length !== 2) return;
      sendAction({ type: 'revealInitial', cells: [info.selected[0], info.selected[1]] });
    } else if (info.kind === 'swap') {
      if (info.selected.length !== 1) return;
      sendAction({ type: 'swap', index: info.selected[0] });
    } else if (info.kind === 'discardReveal') {
      if (info.selected.length !== 1) return;
      sendAction({ type: 'discardReveal', index: info.selected[0] });
    }
  }
}

function init(): void {
  ensureCardSprite();
  joinBrand.innerHTML = brandMarkHtml();
  gameBrand.innerHTML = brandMarkHtml();
  joinFan.innerHTML =
    cardHtml({ id: 'fan-red', color: 'red', value: 11 }, true) +
    cardHtml({ id: 'fan-yellow', color: 'yellow', value: 7 }, true) +
    cardHtml({ id: 'fan-blue', color: 'blue', value: 3 }, true);

  buildBoard();

  session = loadSession();
  const urlRoom = parseRoomFromQuery(window.location.search);
  if (urlRoom) roomInput.value = urlRoom;
  if (session) {
    if (!urlRoom) roomInput.value = session.room;
    nameInput.value = session.name;
  }

  joinForm.addEventListener('submit', function (ev) {
    ev.preventDefault();
    if (connState === 'connecting') return;
    const room = normalizeRoomCode(roomInput.value);
    const name = nameInput.value.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME_LENGTH);
    if (!isValidRoomCode(room)) {
      setJoinError('Code prüfen (5 Zeichen).');
      roomInput.focus();
      return;
    }
    if (!name) {
      setJoinError('Name fehlt.');
      nameInput.focus();
      return;
    }
    setJoinError('');
    const saved = loadSession();
    let resume: { playerId: string; resumeToken: string } | undefined;
    if (saved && saved.room === room && saved.name.toLowerCase() === name.toLowerCase()) {
      resume = { playerId: saved.playerId, resumeToken: saved.resumeToken };
    }
    startJoin(room, name, resume);
  });

  roomInput.addEventListener('input', function () {
    const normalized = normalizeRoomCode(roomInput.value);
    if (roomInput.value !== normalized) roomInput.value = normalized;
    if (joinErrorText) setJoinError('');
  });
  nameInput.addEventListener('input', function () {
    if (joinErrorText) setJoinError('');
  });

  dock.addEventListener('click', function (ev) {
    const target = (ev.target as Element).closest('[data-dock]') as HTMLButtonElement | null;
    if (!target || target.disabled) return;
    handleDockAction(target.getAttribute('data-dock'));
  });

  resultSheet.addEventListener('click', function (ev) {
    const el = ev.target as Element;
    if (el === resultSheet) {
      closeSheet();
      return;
    }
    const btn = el.closest('[data-sheet]');
    if (btn) closeSheet();
  });

  reconnectOverlay.addEventListener('click', function (ev) {
    const btn = (ev.target as Element).closest('[data-reconnect]');
    if (!btn) return;
    const action = btn.getAttribute('data-reconnect');
    if (action === 'now') manualReconnect();
    else if (action === 'leave') leaveSeat();
  });

  window.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape' && sheetMode !== 'hidden') closeSheet();
  });

  window.addEventListener('online', function () {
    if (joined && connState !== 'connected') manualReconnect();
  });
  window.addEventListener('offline', function () {
    if (joined && connState === 'connected') handleLost();
  });
  document.addEventListener('visibilitychange', function () {
    if (document.hidden || !joined) return;
    if (connState === 'connected') {
      if (Date.now() - lastSeen > 12000) handleLost();
      else sendPing();
    } else if (connState === 'reconnecting' && navigator.onLine !== false) {
      manualReconnect();
    }
  });
  window.addEventListener('pagehide', function () {
    const p = peer;
    if (p) {
      try { p.destroy(); } catch (e) { /* ignore */ }
    }
  });

  window.setInterval(function () {
    if (!joined || connState !== 'connected' || document.hidden) return;
    if (Date.now() - lastSeen > 14000) {
      handleLost();
      return;
    }
    sendPing();
  }, 4000);

  renderJoinScreen();

  // Auto-resume when the join link carries the room of a saved session.
  if (urlRoom && session && session.room === urlRoom) {
    startJoin(urlRoom, session.name, { playerId: session.playerId, resumeToken: session.resumeToken });
  }

  (window as any).__HILO_PHONE__ = {
    getView: function () { return view; },
    getSession: function () { return session; },
    getSelfId: function () { return selfId; },
    getConnState: function () { return connState; },
    getSelectedCells: function () { return selectedCells.slice(); },
    getSheetMode: function () { return sheetMode; },
    getRoomCode: function () { return view ? view.roomCode : (session ? session.room : ''); },
    isJoined: function () { return joined; },
    isLocked: function () { return actionLock; },
    getJoinAttempts: function () { return joinAttempt; },
    getLastJoinAttempts: function () { return lastJoinAttempts; },
  };
}

init();
