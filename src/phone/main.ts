// HiLo phone controller. Joins the TV host via PeerJS and renders only the
// player's own redacted view. Modern browsers, portrait, touch-first.

import { Card, cardName, formatCardValue, formatSigned } from '../shared/cards';
import { brandMarkHtml, cardHtml, cardInnerHtml, ensureCardSprite, iconSvg } from '../shared/cardMarkup';
import { CellView, GameView, PendingHiloView, PlayerView, selfPlayer, viewPlayer } from '../shared/views';
import {
  getPeerOptions,
  HostCommand,
  isValidRoomCode,
  normalizeRoomCode,
  parseRoomFromQuery,
  peerIdForRoom,
  safeParseMessage,
} from '../shared/protocol';
import { GameEvent, GRID_SIZE, HiloDirection, MAX_NAME_LENGTH, STARTER_SPIN_INTRO_MS, StarterSpin, compactGrid } from '../shared/engine';
import { buildWheelSvg, wheelColorForSeat } from '../shared/wheel';
import { createSfx, SfxName, SfxPlayer } from '../shared/sfx';
import {
  RelayConnection,
  createRelayConnection,
  randomSlugPart,
  relayDisabled,
} from '../shared/relay';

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
const joinFsBtn = byId<HTMLButtonElement>('joinFsBtn');
const joinFan = byId<HTMLElement>('joinFan');
const joinForm = byId<HTMLFormElement>('joinForm');
const roomInput = byId<HTMLInputElement>('roomInput');
const nameInput = byId<HTMLInputElement>('nameInput');
const joinError = byId<HTMLElement>('joinError');
const joinStatus = byId<HTMLElement>('joinStatus');
const joinBtn = byId<HTMLButtonElement>('joinBtn');

const gameScreen = byId<HTMLElement>('gameScreen');
const gameBrand = byId<HTMLElement>('gameBrand');
const gameFsBtn = byId<HTMLButtonElement>('gameFsBtn');
const headerRound = byId<HTMLElement>('headerRound');
const roomPill = byId<HTMLElement>('roomPill');
const connDot = byId<HTMLElement>('connDot');
const lobbyPanel = byId<HTMLElement>('lobbyPanel');
const selfBar = byId<HTMLElement>('selfBar');
const opps = byId<HTMLElement>('opps');
const tableStrip = byId<HTMLElement>('tableStrip');
const board = byId<HTMLElement>('board');
const dock = byId<HTMLElement>('dock');

const spinLayer = byId<HTMLElement>('spinLayer');
const resultSheet = byId<HTMLElement>('resultSheet');
const reconnectOverlay = byId<HTMLElement>('reconnectOverlay');
const toastEl = byId<HTMLElement>('toast');
const fxLayer = byId<HTMLElement>('fxLayer');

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
type InteractionKind = 'none' | 'reveal2' | 'swap' | 'discardReveal' | 'hilo';

interface CellRef {
  btn: HTMLButtonElement;
  cardEl: HTMLDivElement | null;
  cardId: string | null;
  state: string;
  timer: number | null;
}

interface ActiveConn {
  open: boolean;
  transport: 'relay' | 'peerjs';
  send(msg: any): void;
  close(): void;
}

const SESSION_KEY = 'hilo.session.v1';
const JOIN_MAX_ATTEMPTS = 3;
const JOIN_ATTEMPT_TIMEOUT = 6500;
const JOIN_RETRY_PAUSE = 900;
const RESUME_ATTEMPT_TIMEOUT = 8000;
const RELAY_HEAD_START = 1800;
const RELAY_HOST_WAIT = 1600;

let view: GameView | null = null;
let selfId: string | null = null;
let joined = false;
let connState: ConnState = 'idle';
let pendingJoin: PendingJoin | null = null;
let session: StoredSession | null = null;

let peer: any = null;
let conn: ActiveConn | null = null;
let relay: RelayConnection | null = null;
let activeTransport: 'relay' | 'peerjs' | null = null;
let joinProgress = '';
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
  let lastSelfTotalShown: number | null = null;
  let lastDockKind = '';
  let sheetAnimTimers: number[] = [];
  let sheetShownKey = '';

let cellRefs: CellRef[] = [];
let hiloCompacting = false;
let hiloChoiceReady = false;
let hiloPendingKey = '';
let hiloChoiceTimer: number | null = null;
let hiloPreviewDir: HiloDirection | null = null;
const HILO_REMOVE_MS = 900;
let lobbySig = '';

let spinKey = '';
let spinWinnerId = '';
let spinLanded = false;
let spinFinalRotation = 0;
let spinTimers: number[] = [];
let spinRaf = 0;
let spinAnim: any = null;
let spinHideTimer: number | null = null;

let sheetTimer: number | null = null;
let nextFlipDelays: { [cell: number]: number } = {};
let roundDealPending = false;
let skipSheetDelayOnce = false;
const PHONE_EASE = 'cubic-bezier(0.2, 0.8, 0.2, 1)';
const sfx: SfxPlayer = createSfx();
let audioUnlocked = false;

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

type NoticeKind = 'info' | 'turn' | 'lastRound' | 'hilo' | 'win';

/**
 * Phone-style notification at the top of the screen. "Du bist dran" and
 * "Letzte Runde" use the large variant with an icon tile, a title, a line of
 * text and a shrinking timer bar.
 */
function notify(kind: NoticeKind, title: string, text?: string, ms?: number): void {
  let icon = 'bell';
  if (kind === 'hilo') icon = 'spark';
  else if (kind === 'win') icon = 'crown';
  else if (kind === 'info') icon = 'info';
  const big = kind === 'turn' || kind === 'lastRound' || kind === 'win';
  const dur = ms || (big ? 3200 : 2200);
  toastEl.className = 'toast ' + (big ? 'is-big' : 'is-compact');
  toastEl.setAttribute('data-kind', kind);
  toastEl.innerHTML =
    '<span class="notice-icon">' + iconSvg(icon) + '</span>' +
    '<span class="notice-body">' +
    '<span class="notice-title">' + esc(title) + '</span>' +
    (text ? '<span class="notice-text">' + esc(text) + '</span>' : '') +
    '</span>' +
    '<i class="notice-timer" style="animation-duration:' + String(dur) + 'ms"></i>';
  void toastEl.offsetWidth;
  toastEl.classList.add('is-visible');
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(function () {
    toastTimer = null;
    toastEl.classList.remove('is-visible');
  }, dur);
}

function showToast(message: string, ms?: number): void {
  notify('info', message, undefined, ms || 2200);
}

// ---------------------------------------------------------------------------
// Audio, haptics and host control
// ---------------------------------------------------------------------------

function vibrate(pattern: number | number[]): void {
  try {
    const nav: any = navigator;
    if (nav && typeof nav.vibrate === 'function') nav.vibrate(pattern);
  } catch (e) { /* haptics are optional */ }
}

/** Called from the first touch/click only (browser autoplay rules). */
function unlockPhoneAudio(): void {
  audioUnlocked = true;
  sfx.unlock();
}

function playSfx(name: SfxName): void {
  if (!audioUnlocked) return;
  sfx.play(name);
}

function isHost(): boolean {
  return !!(view && view.hostId && view.selfId === view.hostId);
}

function playerNameOf(v: GameView | null, id: string): string {
  if (!v || !id) return '';
  const p = viewPlayer(v, id);
  return p ? p.name : '';
}

/** Host commands travel to the TV host and are validated again there. */
function sendHostCommand(command: HostCommand, playerId?: string): void {
  if (!view || !joined) return;
  if (!isHost()) {
    showToast('Nur der Host steuert das Spiel', 2000);
    playSfx('error');
    vibrate(30);
    return;
  }
  if (connState !== 'connected' || !conn || !conn.open) {
    showToast('Nicht verbunden', 2000);
    playSfx('error');
    return;
  }
  const msg: any = { t: 'host', command: command };
  if (playerId) msg.playerId = playerId;
  try {
    conn.send(msg);
    playSfx('click');
    vibrate(10);
  } catch (e) {
    showToast('Senden fehlgeschlagen', 2000);
    playSfx('error');
  }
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

function renderJoinStatus(): void {
  const show = connState === 'connecting' && !!joinProgress;
  if (show) {
    joinStatus.hidden = false;
    joinStatus.textContent = joinProgress;
  } else {
    joinStatus.hidden = true;
    joinStatus.textContent = '';
  }
}

function setJoinProgress(text: string): void {
  joinProgress = text;
  renderJoinStatus();
}

function clearLockTimer(): void {
  if (lockTimer) {
    window.clearTimeout(lockTimer);
    lockTimer = null;
  }
}

function clearSheetTimer(): void {
  if (sheetTimer) {
    window.clearTimeout(sheetTimer);
    sheetTimer = null;
  }
}

function fullscreenSupported(): boolean {
  const rootEl: any = document.documentElement;
  return !!(rootEl.requestFullscreen || rootEl.webkitRequestFullscreen);
}

function isPhoneFullscreen(): boolean {
  const doc: any = document;
  return !!(doc.fullscreenElement || doc.webkitFullscreenElement);
}

function togglePhoneFullscreen(): void {
  const doc: any = document;
  const rootEl: any = document.documentElement;
  try {
    if (!isPhoneFullscreen()) {
      if (rootEl.requestFullscreen) {
        const p = rootEl.requestFullscreen();
        if (p && p.catch) p.catch(function () { /* ignore */ });
      } else if (rootEl.webkitRequestFullscreen) {
        rootEl.webkitRequestFullscreen();
      }
    } else if (doc.exitFullscreen) {
      const p2 = doc.exitFullscreen();
      if (p2 && p2.catch) p2.catch(function () { /* ignore */ });
    } else if (doc.webkitExitFullscreen) {
      doc.webkitExitFullscreen();
    }
  } catch (e) { /* ignore */ }
}

function updateFsButtons(): void {
  const on = isPhoneFullscreen();
  const icon = iconSvg(on ? 'expandOff' : 'fullscreen');
  const label = on ? 'Vollbild beenden' : 'Vollbild';
  const supported = fullscreenSupported();
  const btns = [joinFsBtn, gameFsBtn];
  let i = 0;
  for (i = 0; i < btns.length; i++) {
    const btn = btns[i];
    btn.innerHTML = icon;
    btn.setAttribute('aria-label', label);
    btn.setAttribute('title', label);
    btn.hidden = !supported;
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
  joinBtn.textContent = busy ? 'Verbinde…' : (joinErrorText ? 'Erneut versuchen' : 'Platz nehmen');
  if (joinErrorText) {
    joinError.hidden = false;
    joinError.textContent = joinErrorText;
  } else {
    joinError.hidden = true;
    joinError.textContent = '';
  }
  renderJoinStatus();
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
  joinProgress = 'Verbinde…';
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
  joinProgress = '';
  clearSheetTimer();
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
    joinProgress = 'Versuch ' + String(joinAttempt) + ' von ' + String(JOIN_MAX_ATTEMPTS) + '…';
    renderJoinStatus();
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
  joinProgress = '';
  if (room) roomInput.value = room;
  if (name) nameInput.value = name;
  const code = msg && msg.code ? String(msg.code) : '';
  if (code === 'session_expired') joinErrorText = 'Platz neu belegen';
  else if (code === 'in_progress') joinErrorText = 'Spiel läuft schon';
  else if (code === 'room_full') joinErrorText = 'Tisch ist voll';
  else if (code === 'name_taken') joinErrorText = 'Name ist vergeben';
  else joinErrorText = msg.message || 'Beitritt nicht möglich';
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
  clearSheetTimer();
  lastSeen = Date.now();
  sheetKeySeen = '';
  lastPendingKey = '';
  sheetMode = 'hidden';
  nextFlipDelays = {};
  roundDealPending = false;
  skipSheetDelayOnce = true;
  selectedCells = [];
  lastKind = 'none';
  drawMode = 'swap';
  hiloCompacting = false;
  resetHiloChoice();
  lobbySig = '';
  joinErrorText = '';
  joinProgress = '';
  renderJoinStatus();
  updateUrlRoom(room);
  renderAll();
  if (wasReconnect && msg.resumed) showToast('Wieder verbunden');
}

// ---------------------------------------------------------------------------
// Connection
// ---------------------------------------------------------------------------

function relayReasonMessage(reason: string): string {
  if (reason === 'timeout') return 'Relay antwortet nicht.';
  if (reason === 'slug_taken') return 'Relay-Kennung belegt.';
  if (reason === 'room_full') return 'Tisch ist voll';
  if (reason === 'unsupported') return 'Browser nicht unterstützt.';
  if (reason === 'room_locked' || reason === 'invalid_namespace' || reason === 'reserved_namespace') return 'Tisch nicht gefunden';
  return 'Relay nicht erreichbar.';
}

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
    try { c.close(); } catch (e) { /* ignore */ }
  }
  const r = relay;
  relay = null;
  if (r) {
    try { r.close(); } catch (e) { /* ignore */ }
  }
  const p = peer;
  peer = null;
  if (p) {
    try { p.removeAllListeners(); } catch (e) { /* ignore */ }
    try { p.destroy(); } catch (e) { /* ignore */ }
  }
  activeTransport = null;
}

/**
 * Opens the fastest working path to the TV: the WebSocket relay first (no
 * NAT/TURN issues), with PeerJS/WebRTC started in parallel after a short head
 * start (or right away when the relay fails). The first route that finds the
 * table sends the join; the other route is closed before it can join twice.
 */
function openConnection(kind: 'join' | 'resume'): void {
  destroyConnection();
  const myGen = ++gen;
  const room = kind === 'resume' ? (session ? session.room : '') : (pendingJoin ? pendingJoin.room : '');
  if (!room) {
    if (kind === 'join') failJoin('Code fehlt.');
    return;
  }

  let chosen = false;
  let peerStarted = false;
  let peerDone = false;
  let relayDone = false;
  let relayHost: string | null = null;
  let peerMessage = '';
  let relayMessage = '';
  let relayObj: RelayConnection | null = null;
  let peerObj: any = null;
  let peerData: any = null;
  let peerStartTimer: number | null = null;
  let hostWaitTimer: number | null = null;

  function clearTimers(): void {
    if (peerStartTimer !== null) {
      window.clearTimeout(peerStartTimer);
      peerStartTimer = null;
    }
    if (hostWaitTimer !== null) {
      window.clearTimeout(hostWaitTimer);
      hostWaitTimer = null;
    }
  }

  function closePeerSide(): void {
    if (peerStartTimer !== null) {
      window.clearTimeout(peerStartTimer);
      peerStartTimer = null;
    }
    const c = peerData;
    peerData = null;
    if (c) {
      try { c.removeAllListeners(); } catch (e) { /* ignore */ }
      try { c.close(); } catch (e) { /* ignore */ }
    }
    const p = peerObj;
    peerObj = null;
    if (p) {
      try { p.removeAllListeners(); } catch (e) { /* ignore */ }
      try { p.destroy(); } catch (e) { /* ignore */ }
    }
    if (peer === p) peer = null;
  }

  function closeRelaySide(): void {
    if (hostWaitTimer !== null) {
      window.clearTimeout(hostWaitTimer);
      hostWaitTimer = null;
    }
    const r = relayObj;
    relayObj = null;
    if (r) {
      try { r.close(); } catch (e) { /* ignore */ }
    }
    if (relay === r) relay = null;
  }

  function failAttempt(message: string): void {
    if (myGen !== gen || chosen) return;
    clearTimers();
    closePeerSide();
    closeRelaySide();
    if (kind === 'join') {
      retryOrFailJoin(message);
    } else {
      destroyConnection();
      scheduleReconnect();
    }
  }

  function maybeFailAfterBothDead(): void {
    if (myGen !== gen || chosen) return;
    if (relayDone && peerDone) failAttempt(peerMessage || relayMessage || 'Verbindung fehlgeschlagen.');
  }

  function sendJoin(active: ActiveConn): void {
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
      active.send(msg);
    } catch (e) {
      if (kind === 'join') retryOrFailJoin('Verbindung fehlgeschlagen.');
      else {
        destroyConnection();
        scheduleReconnect();
      }
    }
  }

  function useRelay(r: RelayConnection): void {
    if (myGen !== gen || chosen) return;
    chosen = true;
    clearTimers();
    closePeerSide();
    activeTransport = 'relay';
    if (joinProgress) setJoinProgress('');
    const active: ActiveConn = {
      open: true,
      transport: 'relay',
      send: function (msg: any): void {
        if (!active.open) return;
        if (relayHost && r.isOpen()) r.sendTo(relayHost, msg);
      },
      close: function (): void {
        active.open = false;
        r.close();
      },
    };
    conn = active;
    sendJoin(active);
  }

  function usePeer(p: any, c: any): void {
    if (myGen !== gen || chosen) return;
    chosen = true;
    clearTimers();
    closeRelaySide();
    activeTransport = 'peerjs';
    if (joinProgress) setJoinProgress('');
    const active: ActiveConn = {
      open: true,
      transport: 'peerjs',
      send: function (msg: any): void {
        if (active.open && c.open) c.send(msg);
      },
      close: function (): void {
        active.open = false;
        try { c.close(); } catch (e) { /* ignore */ }
        try { p.destroy(); } catch (e) { /* ignore */ }
      },
    };
    conn = active;
    c.on('data', function (raw: any) {
      if (myGen !== gen) return;
      handleMessage(safeParseMessage(raw));
    });
    c.on('close', function () {
      if (myGen !== gen || conn !== active) return;
      active.open = false;
      onConnectionLost(kind);
    });
    c.on('error', function () {
      if (myGen !== gen || conn !== active) return;
      active.open = false;
      onConnectionLost(kind);
    });
    sendJoin(active);
  }

  function startPeer(): void {
    if (myGen !== gen || chosen || peerStarted) return;
    peerStarted = true;
    if (peerStartTimer !== null) {
      window.clearTimeout(peerStartTimer);
      peerStartTimer = null;
    }
    if (!chosen) {
      joinProgress = 'Direktverbindung…';
      renderJoinStatus();
    }
    let p: any;
    try {
      p = new Peer(undefined, getPeerOptions());
    } catch (e) {
      peerDone = true;
      peerMessage = 'Direktverbindung nicht verfügbar.';
      maybeFailAfterBothDead();
      return;
    }
    peerObj = p;
    peer = p;

    function peerFailed(message: string, type?: string): void {
      if (myGen !== gen || chosen) return;
      peerDone = true;
      peerMessage = message;
      closePeerSide();
      if (type === 'peer-unavailable' && !chosen && !relayHost) {
        // No table on PeerJS and none found on the relay: fail fast instead of waiting.
        relayDone = true;
        if (!relayMessage) relayMessage = 'Tisch nicht gefunden';
        closeRelaySide();
      }
      maybeFailAfterBothDead();
    }

    p.on('open', function () {
      if (myGen !== gen || chosen || peerObj !== p) return;
      let c: any;
      try {
        c = p.connect(peerIdForRoom(room), { reliable: true, serialization: 'json' });
      } catch (e) {
        peerFailed('Verbindung fehlgeschlagen.');
        return;
      }
      peerData = c;
      c.on('open', function () {
        if (myGen !== gen || chosen || peerData !== c) return;
        usePeer(p, c);
      });
      c.on('error', function () {
        if (myGen !== gen || chosen) return;
        peerFailed('Verbindung fehlgeschlagen.');
      });
      c.on('close', function () {
        if (myGen !== gen || chosen) return;
        peerFailed('Verbindung abgebrochen.');
      });
    });
    p.on('error', function (err: any) {
      if (myGen !== gen || chosen || peerObj !== p) return;
      const type = err && err.type ? String(err.type) : '';
      if (type === 'browser-incompatible') peerFailed('Browser nicht unterstützt.', type);
      else if (type === 'peer-unavailable') peerFailed('Tisch nicht gefunden', type);
      else if (type === 'network' || type === 'server-error' || type === 'socket-error' || type === 'socket-closed' || type === 'unavailable-id') {
        peerFailed('Server nicht erreichbar.', type);
      } else peerFailed('Verbindung fehlgeschlagen.', type);
    });
    p.on('close', function () {
      if (myGen !== gen || chosen || peerObj !== p) return;
      peerFailed('Verbindung abgebrochen.');
    });
  }

  function startRelay(): void {
    if (myGen !== gen || chosen) return;
    if (relayDisabled()) {
      relayDone = true;
      relayMessage = 'Relay deaktiviert.';
      startPeer();
      return;
    }
    let r: RelayConnection;
    try {
      r = createRelayConnection({
        room: room,
        slug: 'ph-' + randomSlugPart(6),
        role: 'client',
        onOpen: function (info) {
          if (myGen !== gen || chosen) return;
          relayHost = info.hostSlug;
          if (relayHost) {
            useRelay(r);
            return;
          }
          setJoinProgress('Warte auf den Tisch…');
          if (hostWaitTimer !== null) window.clearTimeout(hostWaitTimer);
          hostWaitTimer = window.setTimeout(function () {
            hostWaitTimer = null;
            if (myGen !== gen || chosen || relayHost) return;
            relayDone = true;
            relayMessage = 'Tisch nicht gefunden';
            closeRelaySide();
            startPeer();
            maybeFailAfterBothDead();
          }, RELAY_HOST_WAIT);
        },
        onHostChange: function (slug) {
          if (myGen !== gen) return;
          relayHost = slug;
          if (!slug) {
            if (chosen && conn && conn.transport === 'relay') onConnectionLost(kind);
            return;
          }
          if (hostWaitTimer !== null) {
            window.clearTimeout(hostWaitTimer);
            hostWaitTimer = null;
          }
          if (!chosen) useRelay(r);
        },
        onMessage: function (_from, payload) {
          if (myGen !== gen) return;
          handleMessage(payload);
        },
        onClose: function (reason) {
          if (myGen !== gen) return;
          if (!chosen) {
            relayDone = true;
            relayMessage = relayReasonMessage(reason);
            setJoinProgress(relayMessage);
            closeRelaySide();
            startPeer();
            maybeFailAfterBothDead();
          } else if (conn && conn.transport === 'relay') {
            onConnectionLost(kind);
          }
        },
      });
    } catch (e) {
      relayDone = true;
      relayMessage = 'Relay nicht erreichbar.';
      startPeer();
      maybeFailAfterBothDead();
      return;
    }
    relayObj = r;
    relay = r;
    // Relay normally answers in well under a second. Try PeerJS in parallel
    // if it takes longer, so the first working route wins.
    peerStartTimer = window.setTimeout(function () {
      peerStartTimer = null;
      if (myGen !== gen || chosen) return;
      startPeer();
    }, RELAY_HEAD_START);
  }

  joinTimer = window.setTimeout(function () {
    joinTimer = null;
    if (myGen !== gen) return;
    const message = chosen ? 'Tisch antwortet nicht.' : (relayMessage || peerMessage || 'Tisch antwortet nicht.');
    if (kind === 'join') {
      retryOrFailJoin(message);
    } else {
      destroyConnection();
      scheduleReconnect();
    }
  }, kind === 'resume' ? RESUME_ATTEMPT_TIMEOUT : JOIN_ATTEMPT_TIMEOUT);

  startRelay();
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
  resetHiloChoice();
  connState = 'idle';
  joinAttempt = 0;
  pendingJoin = null;
  actionLock = false;
  clearLockTimer();
  joinErrorText = '';
  joinProgress = '';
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
    const prevView = view;
    const beforeRects = capturePhoneRects();
    const events = collectNewEvents(prevView, nextView);
    view = nextView;
    if (nextView.selfId) selfId = nextView.selfId;
    actionLock = false;
    clearLockTimer();
    preparePhoneAnimations(prevView, nextView, events);
    renderAll();
    hiloCompacting = false;
    runPhoneAnimations(prevView, nextView, events, beforeRects);
    nextFlipDelays = {};
    roundDealPending = false;
    handlePhoneEvents(prevView, nextView, events);
    return;
  }
  if (t === 'rejected') {
    handleRejected(msg);
    return;
  }
  if (t === 'error') {
    actionLock = false;
    clearLockTimer();
    showToast(msg.message || 'Fehlgeschlagen.', 2200);
    playSfx('error');
    vibrate(35);
    selectedCells = [];
    if (joined && view) {
      renderBoard();
      renderDock();
      updatePileActionability();
    }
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
    if (joined && view) {
      renderDock();
      updatePileActionability();
    }
  }, 3500);
  renderDock();
  updatePileActionability();
}

// ---------------------------------------------------------------------------
// Interaction / selection
// ---------------------------------------------------------------------------

function currentKind(): InteractionKind {
  if (!view) return 'none';
  const self = selfPlayer(view);
  if (!self) return 'none';
  if (view.phase === 'reveal2' && self.initialRevealed === 0) return 'reveal2';
  if (view.phase === 'playing' && self.isCurrent && view.pendingHilo && view.pendingHilo.playerId === self.id) return 'hilo';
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

function collectNewEvents(prev: GameView | null, next: GameView): GameEvent[] {
  if (!prev) return [];
  if (next.eventSeq >= prev.eventSeq) {
    const out: GameEvent[] = [];
    let i = 0;
    for (i = 0; i < next.events.length; i++) {
      if (next.events[i].seq > prev.eventSeq) out.push(next.events[i]);
    }
    return out;
  }
  return next.events.slice();
}

function hasDealEvent(events: GameEvent[]): boolean {
  let i = 0;
  for (i = 0; i < events.length; i++) {
    const t = events[i].type;
    if (t === 'start' || t === 'nextRound' || t === 'newGame') return true;
  }
  return false;
}

function motionOkPhone(): boolean {
  return !(typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
}

interface RectBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface PhoneRects {
  draw: RectBox | null;
  discard: RectBox | null;
  hold: RectBox | null;
  cells: (RectBox | null)[];
}

function phoneRect(el: Element | null): RectBox | null {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return null;
  return { x: r.left, y: r.top, w: r.width, h: r.height };
}

function centeredCardRect(r: RectBox | null, w: number): RectBox | null {
  if (!r) return null;
  const ww = Math.min(r.w, w);
  const hh = ww * 1.54;
  return { x: r.x + (r.w - ww) / 2, y: r.y + (r.h - hh) / 2, w: ww, h: hh };
}

function capturePhoneRects(): PhoneRects {
  const cells: (RectBox | null)[] = [];
  let i = 0;
  for (i = 0; i < 9; i++) {
    cells.push(phoneRect(board.querySelector('.cell[data-cell="' + String(i) + '"]')));
  }
  const holdCard = phoneRect(tableStrip.querySelector('.table-hold .card'));
  const holdVisual = phoneRect(tableStrip.querySelector('.table-hold .hold-visual'));
  return {
    draw: phoneRect(tableStrip.querySelector('[data-pile="draw"] .pile-visual')),
    discard: phoneRect(tableStrip.querySelector('[data-pile="discard"] .pile-visual')),
    hold: holdCard || centeredCardRect(holdVisual, 54),
    cells: cells,
  };
}

function holdTargetRect(): RectBox | null {
  const card = phoneRect(tableStrip.querySelector('.table-hold .card'));
  if (card) return card;
  return centeredCardRect(phoneRect(tableStrip.querySelector('.table-hold .hold-visual')), 54);
}

function discardTargetRect(): RectBox | null {
  return phoneRect(tableStrip.querySelector('[data-pile="discard"] .pile-visual'));
}

// ---------------------------------------------------------------------------
// Diagonal HILO: remove cards visibly first, then choose horizontal/vertical
// ---------------------------------------------------------------------------

function clearHiloChoiceTimer(): void {
  if (hiloChoiceTimer !== null) {
    window.clearTimeout(hiloChoiceTimer);
    hiloChoiceTimer = null;
  }
}

function resetHiloChoice(): void {
  clearHiloChoiceTimer();
  hiloPendingKey = '';
  hiloChoiceReady = false;
  hiloPreviewDir = null;
}

function pendingHiloSelfKey(v: GameView | null): string {
  if (!v || !v.pendingHilo || !v.selfId) return '';
  const ph = v.pendingHilo;
  if (ph.playerId !== v.selfId) return '';
  const lineKey = ph.lines.map(function (line) { return line.join('.'); }).join(';');
  return ph.playerId + '|' + ph.cells.join(',') + '|' + lineKey + '|' + String(v.roundNumber);
}

/**
 * After the cards disappear (HILO_REMOVE_MS) the direction buttons unlock.
 * The engine already removed the cards when pendingHilo arrived, so the
 * player literally chooses the slide direction after the line is gone.
 */
function syncHiloChoiceState(next: GameView): void {
  const key = pendingHiloSelfKey(next);
  if (!key) {
    if (hiloPendingKey || hiloChoiceTimer !== null || hiloPreviewDir) resetHiloChoice();
    return;
  }
  if (key === hiloPendingKey) return;
  resetHiloChoice();
  hiloPendingKey = key;
  if (!motionOkPhone()) {
    hiloChoiceReady = true;
    return;
  }
  const expected = key;
  hiloChoiceTimer = window.setTimeout(function () {
    hiloChoiceTimer = null;
    if (hiloPendingKey !== expected || !view) return;
    if (!view.pendingHilo || view.pendingHilo.playerId !== view.selfId) return;
    hiloChoiceReady = true;
    playSfx('hiloChoice');
    vibrate(12);
    renderSelf();
    renderBoard();
    renderDock();
  }, HILO_REMOVE_MS);
}

/** Compacted layout for the live preview while a direction is pressed/swiped. */
function buildHiloPreview(ph: PendingHiloView, dir: HiloDirection): { grid: CellView[]; moved: boolean[] } {
  const empty = { state: 'empty' as const };
  const fallback = { grid: [empty, empty, empty, empty, empty, empty, empty, empty, empty] as CellView[], moved: [false, false, false, false, false, false, false, false, false] };
  const self = view ? selfPlayer(view) : null;
  if (!self) return fallback;
  const grid: (Card | null)[] = [];
  const rev: boolean[] = [];
  let i = 0;
  for (i = 0; i < GRID_SIZE; i++) {
    const c = self.grid[i];
    if (!c || c.state === 'empty' || !c.card) {
      grid.push(null);
      rev.push(false);
    } else {
      grid.push(c.card);
      rev.push(c.state === 'open');
    }
  }
  const comp = compactGrid(grid, rev, dir);
  const out: CellView[] = [];
  const moved: boolean[] = [];
  for (i = 0; i < GRID_SIZE; i++) {
    const card = comp.grid[i];
    if (!card) {
      out.push({ state: 'empty' });
      moved.push(false);
      continue;
    }
    const orig = self.grid[i];
    const origId = orig && orig.card ? orig.card.id : null;
    out.push({ state: comp.revealed[i] ? 'open' : 'hidden', card: card });
    moved.push(origId !== card.id);
  }
  return { grid: out, moved: moved };
}

function setHiloPreview(dir: HiloDirection | null): void {
  if (hiloPreviewDir === dir) return;
  hiloPreviewDir = dir;
  if (view) renderBoard();
  const btns = dock.querySelectorAll('[data-dock="hilo-horizontal"], [data-dock="hilo-vertical"]');
  let i = 0;
  for (i = 0; i < btns.length; i++) {
    const b = btns[i] as HTMLElement;
    const bd = b.getAttribute('data-dock') === 'hilo-horizontal' ? 'horizontal' : 'vertical';
    if (dir && bd === dir) b.classList.add('is-preview');
    else b.classList.remove('is-preview');
  }
}

function chooseHiloDirection(dir: HiloDirection): void {
  if (!view || !view.pendingHilo || view.pendingHilo.playerId !== view.selfId || !hiloChoiceReady || actionLock) return;
  playSfx('hiloChoice');
  vibrate([16, 28, 16]);
  hiloPreviewDir = null;
  sendAction({ type: 'resolveHilo', direction: dir });
  renderBoard();
}

function phoneFinishFx(el: HTMLElement, anim: any, ms: number): void {
  const done = function (): void {
    if (el.parentNode) el.parentNode.removeChild(el);
  };
  if (anim && anim.finished && anim.finished.then) anim.finished.then(done, done);
  else window.setTimeout(done, ms);
}

function spawnPhoneBeam(a: RectBox | null, b: RectBox | null, delay: number): void {
  if (!motionOkPhone() || !a || !b) return;
  const ax = a.x + a.w / 2;
  const ay = a.y + a.h / 2;
  const bx = b.x + b.w / 2;
  const by = b.y + b.h / 2;
  const dx = bx - ax;
  const dy = by - ay;
  const len = Math.sqrt(dx * dx + dy * dy);
  if (len < 16) return;
  const ang = Math.atan2(dy, dx) * 180 / Math.PI;
  const bar = document.createElement('div');
  bar.className = 'fx-beam';
  bar.style.width = String(len) + 'px';
  fxLayer.appendChild(bar);
  const base = 'translate(' + ax + 'px,' + ay + 'px) rotate(' + ang + 'deg)';
  const anim = (bar as any).animate(
    [
      { transform: base + ' scaleX(0)', opacity: 0 },
      { transform: base + ' scaleX(1)', opacity: 1, offset: 0.34 },
      { transform: base + ' scaleX(1)', opacity: 0.85, offset: 0.64 },
      { transform: base + ' scaleX(1.04)', opacity: 0 },
    ],
    { duration: 700, delay: delay, easing: 'ease-out', fill: 'forwards' }
  );
  phoneFinishFx(bar, anim, delay + 800);
}

function spawnPhoneDissolve(card: Card | null, from: RectBox | null, delay: number, idx: number): void {
  if (!motionOkPhone() || !from) return;
  const wrap = document.createElement('div');
  wrap.className = 'fx-card fx-dissolve';
  wrap.style.width = String(from.w) + 'px';
  wrap.style.height = String(from.h) + 'px';
  wrap.style.fontSize = String(from.w / 10) + 'px';
  wrap.innerHTML = '<div class="card' + (card ? ' is-faceup' : '') + '">' + cardInnerHtml(card) + '</div>';
  fxLayer.appendChild(wrap);
  const rot = idx % 2 === 0 ? 5 : -5;
  const anim = (wrap as any).animate(
    [
      { transform: 'translate(' + from.x + 'px,' + from.y + 'px) rotate(0deg) scale(1)', opacity: 1 },
      { transform: 'translate(' + from.x + 'px,' + (from.y - from.h * 0.18) + 'px) rotate(' + rot + 'deg) scale(1.06)', opacity: 1, offset: 0.38 },
      { transform: 'translate(' + (from.x + from.w * 0.08) + 'px,' + (from.y - from.h * 0.24) + 'px) rotate(' + (rot * 1.8) + 'deg) scale(0.5)', opacity: 0 },
    ],
    { duration: 600, delay: delay, easing: PHONE_EASE, fill: 'both' }
  );
  phoneFinishFx(wrap, anim, delay + 720);
}

function spawnPhoneSweep(rect: RectBox | null, dir: HiloDirection, delay: number): void {
  if (!motionOkPhone() || !rect) return;
  const horizontal = dir === 'horizontal';
  const el = document.createElement('div');
  el.className = 'fx-sweep ' + (horizontal ? 'is-horizontal' : 'is-vertical');
  el.style.left = String(rect.x) + 'px';
  el.style.top = String(rect.y) + 'px';
  el.style.width = String(horizontal ? Math.max(70, rect.w * 0.42) : rect.w) + 'px';
  el.style.height = String(horizontal ? rect.h : Math.max(70, rect.h * 0.42)) + 'px';
  fxLayer.appendChild(el);
  const start = horizontal ? 'translateX(' + String(-rect.w * 0.55) + 'px)' : 'translateY(' + String(-rect.h * 0.55) + 'px)';
  const zero = horizontal ? 'translateX(0px)' : 'translateY(0px)';
  const end = horizontal ? 'translateX(' + String(rect.w * 0.95) + 'px)' : 'translateY(' + String(rect.h * 0.95) + 'px)';
  const anim = (el as any).animate(
    [
      { transform: start, opacity: 0 },
      { transform: zero, opacity: 1, offset: 0.38 },
      { transform: end, opacity: 0.8, offset: 0.72 },
      { transform: end, opacity: 0 },
    ],
    { duration: 520, delay: delay + 40, easing: 'ease-out', fill: 'forwards' }
  );
  phoneFinishFx(el, anim, delay + 640);
}

function preparePhoneAnimations(prev: GameView | null, next: GameView, events: GameEvent[]): void {
  nextFlipDelays = {};
  roundDealPending = !!prev && hasDealEvent(events);
  hiloCompacting = false;
  const selfNow = next.selfId || '';
  let h = 0;
  for (h = 0; h < events.length; h++) {
    if (events[h].type === 'hilo' && events[h].playerId === selfNow) hiloCompacting = true;
  }
  if (!prev || !motionOkPhone()) return;
  const self = next.selfId || '';
  let offset = 0;
  let i = 0;
  for (i = 0; i < events.length; i++) {
    const ev = events[i];
    if ((ev.playerId || '') !== self) continue;
    if (ev.type === 'initialReveal' && ev.cells) {
      let k = 0;
      for (k = 0; k < ev.cells.length; k++) {
        nextFlipDelays[ev.cells[k]] = 90 + offset + k * 280;
      }
      offset += ev.cells.length * 280;
    } else if (ev.type === 'discardReveal' && ev.cells && ev.cells.length > 0) {
      nextFlipDelays[ev.cells[0]] = 330;
    }
  }
}

function animatePhoneCard(el: HTMLElement, from: RectBox, to: RectBox, opts: { duration?: number; delay?: number; arc?: number; rot?: number; flip?: boolean }): void {
  if (!motionOkPhone() || !el || !(el as any).animate) return;
  const dx = from.x + from.w / 2 - (to.x + to.w / 2);
  const dy = from.y + from.h / 2 - (to.y + to.h / 2);
  const arc = opts.arc !== undefined ? opts.arc : -38;
  const rot = opts.rot || 0;
  const dur = opts.duration || 560;
  const delay = opts.delay || 0;
  const startScale = Math.max(0.35, Math.min(2.1, from.w / Math.max(to.w, 1)));
  const midScale = startScale + (1 - startScale) * 0.55 + 0.04;
  const kf = [
    { transform: 'translate(' + dx + 'px,' + dy + 'px) rotate(' + rot + 'deg) scale(' + startScale.toFixed(3) + ')', opacity: 0.86 },
    { transform: 'translate(' + (dx * 0.46) + 'px,' + (dy * 0.46 + arc) + 'px) rotate(' + (rot * 0.4) + 'deg) scale(' + midScale.toFixed(3) + ')', opacity: 1, offset: 0.52 },
    { transform: 'translate(0px,0px) rotate(0deg) scale(1)', opacity: 1 },
  ];
  const anim = (el as any).animate(kf, { duration: dur, delay: delay, easing: PHONE_EASE, fill: 'both' });
  const clearAnim = function (): void {
    try { if (anim && anim.cancel) anim.cancel(); } catch (e) { /* ignore */ }
  };
  if (anim && anim.finished && anim.finished.then) anim.finished.then(clearAnim, clearAnim);
  if (opts.flip) {
    const inner = el.querySelector('.card-inner') as HTMLElement | null;
    if (inner && (inner as any).animate) {
      const flipAnim = (inner as any).animate(
        [{ transform: 'rotateY(0deg)' }, { transform: 'rotateY(180deg)' }],
        { duration: Math.round(dur * 0.62), delay: delay + Math.round(dur * 0.12), easing: PHONE_EASE, fill: 'both' }
      );
      const clearFlip = function (): void {
        try { if (flipAnim && flipAnim.cancel) flipAnim.cancel(); } catch (e) { /* ignore */ }
      };
      if (flipAnim && flipAnim.finished && flipAnim.finished.then) flipAnim.finished.then(clearFlip, clearFlip);
    }
  }
}

function spawnPhoneGhost(card: Card | null, from: RectBox, to: RectBox, opts: { delay?: number; duration?: number; rot?: number; spin?: number; faceUp?: boolean; flip?: boolean; arc?: number }): void {
  if (!motionOkPhone() || !from || !to) return;
  const wrap = document.createElement('div');
  wrap.className = 'fx-card';
  wrap.style.width = String(to.w) + 'px';
  wrap.style.height = String(to.h) + 'px';
  wrap.style.fontSize = String(to.w / 10) + 'px';
  const flip = !!(opts.flip && card);
  wrap.innerHTML = '<div class="card' + (opts.faceUp && card && !flip ? ' is-faceup' : '') + '">' + cardInnerHtml(card) + '</div>';
  fxLayer.appendChild(wrap);

  const startX = from.x + (from.w - to.w) / 2;
  const startY = from.y + (from.h - to.h) / 2;
  const midX = startX + (to.x - startX) * 0.5;
  const midY = startY + (to.y - startY) * 0.5 + (opts.arc !== undefined ? opts.arc : -42);
  const rot = opts.rot || 0;
  const spin = opts.spin || 0;
  const delay = opts.delay || 0;
  const duration = opts.duration || 580;
  const startScale = Math.max(0.35, Math.min(2.2, from.w / Math.max(to.w, 1)));
  const midScale = startScale + (1 - startScale) * 0.55 + 0.04;

  const remove = function (): void {
    if (wrap.parentNode) wrap.parentNode.removeChild(wrap);
  };
  if (!(wrap as any).animate) {
    remove();
    return;
  }
  if (flip) {
    const inner = wrap.querySelector('.card-inner') as HTMLElement | null;
    const cEl = wrap.querySelector('.card') as HTMLElement | null;
    if (inner && (inner as any).animate) {
      (inner as any).animate(
        [{ transform: 'rotateY(0deg)' }, { transform: 'rotateY(180deg)' }],
        {
          duration: Math.round(duration * 0.62),
          delay: delay + Math.round(duration * 0.12),
          easing: PHONE_EASE,
          fill: 'both',
        }
      );
    } else if (cEl) {
      cEl.classList.add('is-faceup');
    }
  }
  const kf = [
    { transform: 'translate(' + startX + 'px,' + startY + 'px) rotate(' + rot + 'deg) scale(' + startScale.toFixed(3) + ')', opacity: 0.88 },
    { transform: 'translate(' + midX + 'px,' + midY + 'px) rotate(' + (rot + spin * 0.45) + 'deg) scale(' + midScale.toFixed(3) + ')', opacity: 1, offset: 0.52 },
    { transform: 'translate(' + to.x + 'px,' + to.y + 'px) rotate(' + (rot + spin) + 'deg) scale(1)', opacity: 1 },
  ];
  const anim = (wrap as any).animate(kf, { duration: duration, delay: delay, easing: PHONE_EASE, fill: 'both' });
  if (anim && anim.finished && anim.finished.then) anim.finished.then(remove, remove);
  else window.setTimeout(remove, delay + duration + 100);
}

function pulsePilePhone(which: 'draw' | 'discard', cls: string, ms: number, delayMs?: number): void {
  if (!motionOkPhone()) return;
  const vis = tableStrip.querySelector('.table-pile[data-pile="' + which + '"] .pile-visual') as HTMLElement | null;
  if (!vis) return;
  const delay = delayMs || 0;
  vis.classList.remove(cls);
  if (delay > 0) vis.style.setProperty('--pile-delay', String(delay) + 'ms');
  else vis.style.removeProperty('--pile-delay');
  void vis.offsetWidth;
  vis.classList.add(cls);
  window.setTimeout(function () {
    vis.classList.remove(cls);
    vis.style.removeProperty('--pile-delay');
  }, ms + delay + 80);
}

function animatePhoneDeal(): void {
  if (!motionOkPhone()) return;
  const cards = board.querySelectorAll('.cell .card');
  let k = 0;
  for (k = 0; k < cards.length; k++) {
    const el = cards[k] as HTMLElement;
    el.classList.add('is-dealing');
    el.style.setProperty('--deal-delay', String(Math.min(k * 34, 300)) + 'ms');
  }
  window.setTimeout(function () {
    let j = 0;
    for (j = 0; j < cards.length; j++) {
      const el = cards[j] as HTMLElement;
      el.classList.remove('is-dealing');
      el.style.removeProperty('--deal-delay');
    }
  }, 1150);
}

function runPhoneAnimations(prev: GameView | null, next: GameView, events: GameEvent[], before: PhoneRects): void {
  if (!prev || !motionOkPhone()) return;
  const waveDelays: { [pid: string]: number } = {};
  let i = 0;
  for (i = 0; i < events.length; i++) {
    const ev = events[i];
    const pid = ev.playerId || '';
    const isSelf = pid === next.selfId;

    if (ev.type === 'start' || ev.type === 'nextRound' || ev.type === 'newGame') {
      animatePhoneDeal();
    } else if (ev.type === 'draw') {
      pulsePilePhone('draw', 'is-pulled', 600, 0);
      if (isSelf) {
        const holdCard = tableStrip.querySelector('.table-hold .card') as HTMLElement | null;
        const to = holdCard ? phoneRect(holdCard) : null;
        if (holdCard && before.draw && to) {
          animatePhoneCard(holdCard, before.draw, to, { duration: 620, arc: -38, rot: -6, flip: true });
        }
      } else {
        const toHold = holdTargetRect();
        if (before.draw && toHold) {
          spawnPhoneGhost(null, before.draw, toHold, { duration: 540, arc: -30, rot: -5, spin: 8 });
        }
      }
    } else if (ev.type === 'takeDiscard') {
      pulsePilePhone('discard', 'is-pulled', 600, 0);
      if (isSelf) {
        const holdCard = tableStrip.querySelector('.table-hold .card') as HTMLElement | null;
        const to = holdCard ? phoneRect(holdCard) : null;
        if (holdCard && before.discard && to) {
          animatePhoneCard(holdCard, before.discard, to, { duration: 620, arc: -42, rot: 5 });
        }
      } else {
        const toHold = holdTargetRect();
        if (before.discard && toHold) {
          if (ev.card) spawnPhoneGhost(ev.card, before.discard, toHold, { faceUp: true, duration: 560, arc: -38, rot: 5, spin: 6 });
          else spawnPhoneGhost(null, before.discard, toHold, { duration: 540, arc: -30, rot: 4, spin: -6 });
        }
      }
    } else if (ev.type === 'swap') {
      if (!isSelf) {
        pulsePilePhone('discard', 'is-landed', 460, 180);
        continue;
      }
      if (ev.cells && ev.cells.length > 0) {
        const idx = ev.cells[0];
        const cellEl = board.querySelector('.cell[data-cell="' + String(idx) + '"]') as HTMLElement | null;
        const cellCard = cellEl ? (cellEl.querySelector('.card') as HTMLElement | null) : null;
        const to = cellCard ? phoneRect(cellCard) : phoneRect(cellEl);
        if (cellCard && before.hold && to) {
          cellCard.classList.remove('is-swapping');
          animatePhoneCard(cellCard, before.hold, to, { duration: 580, arc: -44, rot: -7, flip: true });
          window.setTimeout(function () {
            if (!cellCard.isConnected) return;
            cellCard.classList.remove('is-swapping');
            void cellCard.offsetWidth;
            cellCard.classList.add('is-swapping');
            window.setTimeout(function () { cellCard.classList.remove('is-swapping'); }, 520);
          }, 540);
        }
        if (ev.replaced && before.cells[idx]) {
          const toDiscard = discardTargetRect();
          if (toDiscard) {
            spawnPhoneGhost(ev.replaced, before.cells[idx] as RectBox, toDiscard, {
              faceUp: true,
              flip: true,
              duration: 620,
              arc: -48,
              rot: -4,
              spin: 12,
              delay: 340,
            });
            pulsePilePhone('discard', 'is-landed', 460, 880);
          }
        }
      }
    } else if (ev.type === 'discardReveal') {
      if (ev.card) {
        const toDiscard = discardTargetRect();
        const from = before.hold || before.discard;
        if (from && toDiscard) {
          spawnPhoneGhost(ev.card, from, toDiscard, {
            faceUp: true,
            flip: true,
            duration: 600,
            arc: -46,
            rot: -6,
            spin: 14,
            delay: 20,
          });
          pulsePilePhone('discard', 'is-landed', 460, 560);
        }
      }
    } else if (ev.type === 'hiloPending' && ev.cells && ev.cells.length > 0) {
      const waveDelay = waveDelays[pid] || 0;
      if (!isSelf) {
        waveDelays[pid] = waveDelay + 520;
        continue;
      }
      // The three cards dissolve visibly before the direction choice appears.
      const lines = ev.lines || [];
      let l = 0;
      for (l = 0; l < lines.length; l++) {
        const line = lines[l];
        if (line.length >= 3) spawnPhoneBeam(before.cells[line[0]], before.cells[line[2]], waveDelay + 20 + l * 70);
      }
      let k = 0;
      for (k = 0; k < ev.cells.length; k++) {
        const from = before.cells[ev.cells[k]];
        const card = ev.cards && ev.cards[k] ? ev.cards[k] : null;
        spawnPhoneDissolve(card, from, waveDelay + 50 + k * 85, k);
      }
      board.classList.remove('is-hilo-removing');
      void board.offsetWidth;
      board.classList.add('is-hilo-removing');
      window.setTimeout(function () { board.classList.remove('is-hilo-removing'); }, 1100);
      waveDelays[pid] = waveDelay + 560;
    } else if (ev.type === 'hilo' && ev.cells && ev.cells.length > 0) {
      const alreadyRemoved = !!ev.alreadyRemoved;
      const dir: HiloDirection = ev.direction === 'horizontal' ? 'horizontal' : 'vertical';
      const waveDelay = waveDelays[pid] || 0;
      if (!isSelf) {
        if (!alreadyRemoved) pulsePilePhone('discard', 'is-landed', 460, 260 + waveDelay);
        waveDelays[pid] = waveDelay + (alreadyRemoved ? 360 : 440);
        continue;
      }
      const toDiscard = discardTargetRect();
      board.classList.remove('is-hilo', 'is-hilo-horizontal', 'is-hilo-vertical');
      void board.offsetWidth;
      board.classList.add('is-hilo', dir === 'horizontal' ? 'is-hilo-horizontal' : 'is-hilo-vertical');
      window.setTimeout(function () {
        board.classList.remove('is-hilo', 'is-hilo-horizontal', 'is-hilo-vertical');
      }, 900);
      spawnPhoneSweep(phoneRect(board), dir, waveDelay + (alreadyRemoved ? 0 : 70));
      // Remaining cards slide together into their new cells (no gaps, no placeholders).
      if (ev.moves && ev.moves.length > 0) {
        let m = 0;
        for (m = 0; m < ev.moves.length; m++) {
          const mv = ev.moves[m];
          const from = before.cells[mv.from];
          const toCellEl = board.querySelector('.cell[data-cell="' + String(mv.to) + '"]') as HTMLElement | null;
          const destCard = toCellEl ? (toCellEl.querySelector('.card') as HTMLElement | null) : null;
          const toRect = destCard ? phoneRect(destCard) : phoneRect(toCellEl);
          if (!from || !toRect) continue;
          const up = mv.to < mv.from;
          const delay = waveDelay + (alreadyRemoved ? 110 : 190) + m * 16;
          const pvSelf = view ? selfPlayer(view) : null;
          const destCell = pvSelf && pvSelf.grid[mv.to] ? pvSelf.grid[mv.to] : null;
          const destOpen = !!(destCell && destCell.state === 'open');
          // Hidden cards keep their back during the slide; never flash faces.
          if (destCard && (destCard.getAttribute('data-card-id') === mv.card.id || !destOpen)) {
            animatePhoneCard(destCard, from, toRect, { duration: 420, delay: delay, arc: up ? -26 : 16, rot: up ? -2 : 2 });
          } else {
            spawnPhoneGhost(mv.card, from, toRect, { faceUp: destOpen, duration: 420, delay: delay, arc: up ? -26 : 16 });
          }
        }
      }
      if (toDiscard && !alreadyRemoved) {
        let lastLand = 0;
        let k = 0;
        for (k = 0; k < ev.cells.length; k++) {
          const idx2 = ev.cells[k];
          const from = before.cells[idx2];
          const card = ev.cards && ev.cards[k] ? ev.cards[k] : null;
          const delay = waveDelay + 40 + k * 80;
          if (from) {
            spawnPhoneGhost(card, from, toDiscard, {
              faceUp: !!card,
              duration: 620,
              arc: -46,
              rot: k % 2 === 0 ? -6 : 6,
              spin: k % 2 === 0 ? 16 : -16,
              delay: delay,
            });
          }
          lastLand = Math.max(lastLand, delay + 580);
        }
        pulsePilePhone('discard', 'is-landed', 460, lastLand);
      }
      waveDelays[pid] = waveDelay + (alreadyRemoved ? 380 : 460);
    }
  }
}

function handlePhoneEvents(prev: GameView | null, next: GameView, events: GameEvent[]): void {
  const selfNow = next.selfId || '';
  const prevPhase = prev ? prev.phase : '';
  const announced: { [pid: string]: boolean } = {};
  let i = 0;
  for (i = 0; i < events.length; i++) {
    const ev = events[i];
    const pid = ev.playerId || '';
    const isSelf = pid === selfNow;
    const name = ev.name || playerNameOf(next, pid);
    if (ev.type === 'start' || ev.type === 'nextRound' || ev.type === 'newGame') {
      if (next.phase === 'reveal2') playSfx('deal');
    } else if (ev.type === 'initialReveal') {
      if (isSelf) {
        playSfx('flip');
        vibrate(10);
      }
    } else if (ev.type === 'playStart') {
      // The starter gets "Du bist dran" from the turn-change check below;
      // everyone else gets a short note with the wheel result.
      if (!isSelf && name) notify('info', name + ' beginnt', 'Glücksrad-Ergebnis', 2200);
    } else if (ev.type === 'draw') {
      if (isSelf) {
        playSfx('draw');
        vibrate(8);
      }
    } else if (ev.type === 'takeDiscard') {
      if (isSelf) {
        playSfx('take');
        vibrate(8);
      }
    } else if (ev.type === 'swap') {
      if (isSelf) {
        playSfx('swap');
        vibrate(10);
      }
    } else if (ev.type === 'discardReveal') {
      if (isSelf) {
        playSfx('place');
        vibrate(10);
      }
    } else if (ev.type === 'hiloPending') {
      const mineNow = !!(next.pendingHilo && next.pendingHilo.playerId === selfNow);
      playSfx('hilo');
      vibrate(mineNow ? [24, 40, 24] : 12);
      if (!mineNow) {
        const nPending = ev.cards ? ev.cards.length : (ev.cells ? ev.cells.length : 3);
        notify('hilo', 'HiLo', (name || 'Ein Spieler') + ' räumt ' + String(nPending) + ' ab', 2000);
      }
    } else if (ev.type === 'hilo') {
      if (ev.final) continue;
      if (ev.alreadyRemoved) {
        // Slide after the direction choice; the removal was already announced.
        if (!isSelf) {
          playSfx('hiloChoice');
          vibrate(8);
        }
        continue;
      }
      if (announced[pid]) continue;
      announced[pid] = true;
      if (isSelf) {
        notify('hilo', 'HiLo', 'Karten zusammengeschoben', 2200);
        playSfx('hilo');
        vibrate([18, 36, 18]);
      } else {
        notify('hilo', 'HiLo', (name || 'Ein Spieler') + ' räumt ab', 2000);
        playSfx('hilo');
        vibrate(10);
      }
    } else if (ev.type === 'lastRound') {
      notify('lastRound', 'Letzte Runde', isSelf ? 'Du hast die letzte Karte aufgedeckt' : (name || 'Ein Spieler') + ' hat die letzte Karte aufgedeckt', 3600);
      playSfx('lastRound');
      vibrate([30, 60, 30]);
    }
  }

  // Turn change: a real phone-style notification when it is my move.
  const myTurnNow = next.phase === 'playing' && next.currentPlayerId === selfNow;
  const myTurnBefore = !!prev && prev.phase === 'playing' && prev.currentPlayerId === selfNow;
  if (myTurnNow && !myTurnBefore) {
    notify('turn', 'Du bist dran', 'Karte ziehen oder Ablage nehmen', 3400);
    playSfx('turn');
    vibrate([22, 45, 22]);
  }

  if (next.phase === 'roundEnd' && prevPhase !== 'roundEnd') {
    playSfx('roundEnd');
    vibrate([20, 40, 20]);
  } else if (next.phase === 'gameOver' && prevPhase !== 'gameOver') {
    const winners = next.roundResult ? next.roundResult.championIds : [];
    const selfWon = winners.indexOf(selfNow) >= 0;
    playSfx(selfWon ? 'win' : 'roundEnd');
    vibrate(selfWon ? [40, 70, 40, 70, 60] : [20, 40, 20]);
    if (selfWon) {
      notify('win', winners.length > 1 ? 'Gleichstand' : 'Du gewinnst', winners.length > 1 ? 'Ihr teilt euch den Sieg' : 'Niedrigster Gesamtstand', 3600);
    }
  }
}

// ---------------------------------------------------------------------------
// Starter wheel (round start): mirrors the host-decided spin from the TV
// ---------------------------------------------------------------------------

function clearSpinTimers(): void {
  let i = 0;
  for (i = 0; i < spinTimers.length; i++) window.clearTimeout(spinTimers[i]);
  spinTimers = [];
  if (spinRaf) {
    window.cancelAnimationFrame(spinRaf);
    spinRaf = 0;
  }
  if (spinAnim) {
    try { if (spinAnim.cancel) spinAnim.cancel(); } catch (e) { /* ignore */ }
    spinAnim = null;
  }
}

function hideSpinLayerNow(): void {
  clearSpinTimers();
  if (spinHideTimer !== null) {
    window.clearTimeout(spinHideTimer);
    spinHideTimer = null;
  }
  spinKey = '';
  spinLanded = false;
  spinLayer.classList.remove('is-on', 'is-winner', 'is-leaving');
  spinLayer.innerHTML = '';
  showEl(spinLayer, false);
}

function spinPointerSvg(): string {
  return (
    '<svg viewBox="0 0 76 92" width="76" height="92" aria-hidden="true" focusable="false">' +
    '<path d="M6 4 L70 4 L38 86 Z" fill="#1c1006" opacity="0.55" transform="translate(0 5)"></path>' +
    '<path d="M6 4 L70 4 L38 86 Z" fill="#e2b257" stroke="#4d3210" stroke-width="2.5"></path>' +
    '<path d="M17 10 L59 10 L38 64 Z" fill="#f9e3a8" opacity="0.9"></path>' +
    '<circle cx="38" cy="15" r="5" fill="#7a5219" opacity="0.75"></circle>' +
    '</svg>'
  );
}

function buildSpinLayerHtml(v: GameView, spin: StarterSpin): string {
  const names: string[] = [];
  let i = 0;
  for (i = 0; i < v.players.length; i++) names.push(v.players[i].name);
  const winner = viewPlayer(v, spin.winnerId);
  const winnerName = winner ? winner.name : '';
  const winnerColor = wheelColorForSeat(winner ? winner.seat : spin.winnerIndex);
  const isSelfWinner = spin.winnerId === v.selfId;
  const svg = buildWheelSvg(names, { winnerIndex: spin.winnerIndex, rotation: spin.rotation, idPrefix: 'phone-wheel' });
  return (
    '<div class="spin-backdrop"></div>' +
    '<div class="spin-card">' +
    '<div class="spin-kicker">Runde ' + String(v.roundNumber) + ' · Glücksrad</div>' +
    '<div class="spin-arena" id="spinArena">' +
    '<div class="spin-pointer" id="spinPointer">' + spinPointerSvg() + '</div>' +
    '<div class="spin-disc" id="spinDisc">' + svg + '</div>' +
    '<div class="spin-hub"><span>HiLo</span></div>' +
    '</div>' +
    '<div class="spin-result" id="spinResult">' +
    '<div class="spin-result-bar" style="background-color:' + winnerColor + '"></div>' +
    '<div class="spin-result-kicker">Startspieler</div>' +
    '<div class="spin-result-line"><span class="spin-result-name">' + esc(winnerName) + '</span><span class="spin-result-word">beginnt</span></div>' +
    '<div class="spin-result-note">' + (isSelfWinner ? 'Du beginnst – viel Glück!' : 'Viel Glück!') + '</div>' +
    '</div>' +
    '</div>' +
    '<div class="spin-confetti" id="spinConfetti" aria-hidden="true"></div>'
  );
}

function spawnSpinConfetti(v: GameView, spin: StarterSpin): void {
  if (!motionOkPhone()) return;
  const layer = document.getElementById('spinConfetti');
  if (!layer || !(layer as any).animate) return;
  const colors: string[] = ['#f7dc9a', '#e2b257', '#fff3d0', '#b8791d'];
  let i = 0;
  for (i = 0; i < v.players.length; i++) colors.push(wheelColorForSeat(i));
  const count = 26;
  for (i = 0; i < count; i++) {
    const bit = document.createElement('i');
    bit.className = 'spin-confetti-bit';
    const w = 6 + Math.floor(Math.random() * 5);
    const h = 8 + Math.floor(Math.random() * 7);
    bit.style.backgroundColor = colors[i % colors.length];
    bit.style.width = String(w) + 'px';
    bit.style.height = String(h) + 'px';
    bit.style.marginLeft = String(-w / 2) + 'px';
    bit.style.marginTop = String(-h / 2) + 'px';
    layer.appendChild(bit);
    const ang = Math.random() * Math.PI * 2;
    const dist = 110 + Math.random() * 190;
    const dx = Math.cos(ang) * dist;
    const dy = Math.sin(ang) * dist * 0.8 + 120;
    const rot = Math.random() * 540 - 270;
    const dur = 900 + Math.floor(Math.random() * 500);
    const delay = Math.floor(Math.random() * 110);
    const anim = (bit as any).animate(
      [
        { transform: 'translate(0px,0px) rotate(0deg) scale(0.5)', opacity: 0 },
        { transform: 'translate(' + (dx * 0.55).toFixed(1) + 'px,' + (dy * 0.5 - 50).toFixed(1) + 'px) rotate(' + (rot * 0.5).toFixed(1) + 'deg) scale(1)', opacity: 1, offset: 0.32 },
        { transform: 'translate(' + dx.toFixed(1) + 'px,' + dy.toFixed(1) + 'px) rotate(' + rot.toFixed(1) + 'deg) scale(0.86)', opacity: 0 },
      ],
      { duration: dur, delay: delay, easing: 'cubic-bezier(0.16, 0.62, 0.3, 1)', fill: 'both' }
    );
    phoneFinishFx(bit, anim, delay + dur + 80);
  }
}

function landSpin(v: GameView, spin: StarterSpin): void {
  if (spinLanded) return;
  spinLanded = true;
  spinLayer.classList.add('is-winner');
  const disc = document.getElementById('spinDisc');
  if (disc) disc.classList.add('is-winner');
  const result = document.getElementById('spinResult');
  if (result) result.classList.add('is-in');
  const pointer = document.getElementById('spinPointer');
  if (pointer) pointer.classList.add('is-winner');
  playSfx('wheelWin');
  vibrate([16, 34, 22]);
  spawnSpinConfetti(v, spin);
}

function openSpin(v: GameView, spin: StarterSpin): void {
  clearSpinTimers();
  if (spinHideTimer !== null) {
    window.clearTimeout(spinHideTimer);
    spinHideTimer = null;
  }
  spinWinnerId = spin.winnerId;
  spinFinalRotation = spin.rotation;
  spinLanded = false;
  spinLayer.innerHTML = buildSpinLayerHtml(v, spin);
  spinLayer.classList.remove('is-on', 'is-winner', 'is-leaving');
  showEl(spinLayer, true);
  void spinLayer.offsetWidth;
  spinLayer.classList.add('is-on');
  const disc = document.getElementById('spinDisc');
  const seg = 360 / Math.max(2, v.players.length);
  const intro = motionOkPhone() ? STARTER_SPIN_INTRO_MS : 0;
  const spinMs = motionOkPhone() ? spin.spinMs : 0;
  const startSpin = function (): void {
    if (spinKey === '' || !disc || !disc.isConnected) return;
    if (!motionOkPhone() || !(disc as any).animate) {
      disc.style.transform = 'rotate(' + String(spin.rotation) + 'deg)';
      landSpin(v, spin);
      return;
    }
    playSfx('wheelSpin');
    const R = spin.rotation;
    const kf = [
      { transform: 'rotate(0deg)', easing: 'cubic-bezier(0.36, 0.02, 0.62, 0.36)' },
      { transform: 'rotate(' + String(Math.round(R * 0.42 * 100) / 100) + 'deg)', offset: 0.34, easing: 'cubic-bezier(0.08, 0.52, 0.14, 1)' },
      { transform: 'rotate(' + String(R) + 'deg)' },
    ];
    spinAnim = (disc as any).animate(kf, { duration: spinMs, easing: 'linear', fill: 'both' });
    let lastAngle = 0;
    let total = 0;
    let lastTick = 0;
    const endAt = Date.now() + spinMs + 90;
    const frame = function (): void {
      spinRaf = 0;
      if (!disc.isConnected || spinKey === '') return;
      const tr = window.getComputedStyle(disc).transform || '';
      const m = /matrix\(([^)]+)\)/.exec(tr);
      if (m) {
        const parts = m[1].split(',');
        const a = parseFloat(parts[0]);
        const b = parseFloat(parts[1]);
        if (!isNaN(a) && !isNaN(b)) {
          let ang = Math.atan2(b, a) * 180 / Math.PI;
          if (ang < 0) ang += 360;
          let delta = ang - lastAngle;
          if (delta < -180) delta += 360;
          else if (delta > 180) delta -= 360;
          if (delta > 0) {
            total += delta;
            const tick = Math.floor(total / seg);
            if (tick > lastTick) {
              lastTick = tick;
              playSfx('tick');
            }
          }
          lastAngle = ang;
        }
      }
      if (Date.now() < endAt && !spinLanded) spinRaf = window.requestAnimationFrame(frame);
    };
    spinRaf = window.requestAnimationFrame(frame);
    let landed = false;
    const finish = function (): void {
      if (landed) return;
      landed = true;
      if (spinRaf) {
        window.cancelAnimationFrame(spinRaf);
        spinRaf = 0;
      }
      if (spinKey !== '') landSpin(v, spin);
    };
    if (spinAnim && spinAnim.finished && spinAnim.finished.then) spinAnim.finished.then(finish, finish);
    spinTimers.push(window.setTimeout(finish, spinMs + 140));
  };
  if (intro > 0) spinTimers.push(window.setTimeout(startSpin, intro));
  else startSpin();
}

function closeSpin(): void {
  clearSpinTimers();
  if (spinHideTimer !== null) {
    window.clearTimeout(spinHideTimer);
    spinHideTimer = null;
  }
  if (spinLayer.hidden) return;
  spinLayer.classList.remove('is-on');
  spinLayer.classList.add('is-leaving');
  spinHideTimer = window.setTimeout(function () {
    spinHideTimer = null;
    if (spinKey !== '') return;
    spinLayer.classList.remove('is-leaving', 'is-winner');
    spinLayer.innerHTML = '';
    showEl(spinLayer, false);
  }, 260);
}

function syncSpinLayer(v: GameView): void {
  const spin = v.phase === 'spin' ? v.starterSpin : null;
  const key = spin ? 'spin|' + String(v.roundNumber) + '|' + spin.winnerId : '';
  if (key && key !== spinKey) {
    spinKey = key;
    openSpin(v, spin as StarterSpin);
  } else if (!key && spinKey) {
    spinKey = '';
    closeSpin();
  }
}

function updatePileActionability(): void {
  if (!view) return;
  const self = selfPlayer(view);
  const myTurn = !!(view.phase === 'playing' && self && self.isCurrent);
  const noPending = myTurn && !view.pending && !view.pendingHilo;
  const canDraw = noPending && !actionLock;
  const canTake = noPending && !!view.discardTop && !actionLock;
  const canDiscard = canTake;
  const drawBtn = tableStrip.querySelector('[data-pile="draw"]') as HTMLButtonElement | null;
  const discBtn = tableStrip.querySelector('[data-pile="discard"]') as HTMLButtonElement | null;
  if (drawBtn) {
    drawBtn.disabled = !canDraw;
    if (canDraw) drawBtn.classList.add('is-actionable');
    else drawBtn.classList.remove('is-actionable');
  }
  if (discBtn) {
    discBtn.disabled = !canDiscard;
    if (canDiscard) discBtn.classList.add('is-actionable');
    else discBtn.classList.remove('is-actionable');
  }
}

function onPileTap(pile: string): void {
  if (!view || !joined || actionLock) return;
  const self = selfPlayer(view);
  if (!self || view.phase !== 'playing' || !self.isCurrent) return;
  if (view.pending || view.pendingHilo) return;
  if (pile === 'draw') {
    playSfx('draw');
    vibrate(8);
    sendAction({ type: 'draw' });
  } else if (pile === 'discard' && view.discardTop) {
    playSfx('take');
    vibrate(8);
    sendAction({ type: 'takeDiscard' });
  }
}

function onCellTap(index: number): void {
  if (!view || !joined || actionLock) return;
  const info = getInteraction();
  if (!info.selectable[index]) return;
  if (info.kind === 'reveal2') {
    const pos = selectedCells.indexOf(index);
    if (pos >= 0) {
      selectedCells.splice(pos, 1);
      playSfx('click');
    } else if (selectedCells.length < 2) {
      selectedCells.push(index);
      playSfx('flip');
      vibrate(10);
    } else {
      selectedCells = [selectedCells[1], index];
      playSfx('flip');
      vibrate(10);
    }
    if (selectedCells.length === 2) {
      // Direct UX: the second tap sends the action immediately, no confirm button.
      const pair = [selectedCells[0], selectedCells[1]];
      renderBoard();
      sendAction({ type: 'revealInitial', cells: pair });
      return;
    }
  } else if (info.kind === 'swap') {
    selectedCells = [index];
    renderBoard();
    playSfx('swap');
    vibrate(10);
    sendAction({ type: 'swap', index: index });
    return;
  } else if (info.kind === 'discardReveal') {
    selectedCells = [index];
    renderBoard();
    playSfx('place');
    vibrate(10);
    sendAction({ type: 'discardReveal', index: index });
    return;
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
  headerRound.textContent = view.phase === 'lobby' ? 'Lobby' : 'Runde ' + String(view.roundNumber);
  roomPill.textContent = view.roomCode;
}

function renderLobbyPanel(): void {
  if (!view) return;
  const meHost = isHost();
  const host = viewPlayer(view, view.hostId);
  const hostName = host ? host.name : '';
  const sig = view.phase + '|' + (view.hostId || '') + '|' + (view.canStart ? '1' : '0') + '|' + (view.selfId || '') + '|' +
    view.players.map(function (p) { return p.id + ':' + p.name + ':' + (p.connected ? '1' : '0') + ':' + (p.isBot ? '1' : '0'); }).join('|');
  if (sig === lobbySig) return;
  lobbySig = sig;

  let rows = '';
  let i = 0;
  for (i = 0; i < view.players.length; i++) {
    const p = view.players[i];
    const isMe = p.id === view.selfId;
    const pIsHost = p.id === view.hostId;
    rows +=
      '<div class="lobby-row' + (pIsHost ? ' is-host' : '') + (p.connected ? '' : ' is-offline') + '" data-lobby-player="' + esc(p.id) + '">' +
      '<span class="lobby-idx">' + String(i + 1) + '</span>' +
      '<span class="lobby-name">' + esc(p.name) +
      (isMe ? '<span class="lobby-tag is-me">Du</span>' : '') +
      (pIsHost ? '<span class="lobby-tag">Host</span>' : '') +
      '</span>' +
      (meHost && (p.isBot || !p.connected)
        ? '<button type="button" class="lobby-remove" data-host-cmd="removePlayer" data-player="' + esc(p.id) + '">Entfernen</button>'
        : '<span class="lobby-state">' + (p.connected ? 'Bereit' : 'Offline') + '</span>') +
      '</div>';
  }

  let html = '<div class="lobby-card">';
  if (meHost) {
    const hostLine = view.canStart ? 'Alle bereit' : (view.players.length < 2 ? 'Warte auf Mitspieler' : 'Warte auf Verbindung');
    html += '<div class="lobby-headline">' + hostLine + '</div>';
  } else {
    html += '<div class="lobby-headline">' + (view.canStart ? esc(hostName || 'Der Host') + ' startet' : 'Warte auf ' + esc(hostName || 'den Host')) + '</div>';
  }
  html += '<div class="lobby-list">' + rows + '</div>';
  if (meHost) {
    const full = view.players.length >= 6;
    html += '<div class="lobby-actions">';
    html += '<button type="button" class="btn btn-secondary lobby-bot" data-host-cmd="addBot"' + (full ? ' disabled' : '') + '>+ Bot</button>';
    html += '<button type="button" class="btn btn-primary lobby-start" data-host-cmd="start"' + (view.canStart ? '' : ' disabled') + '>' + iconSvg('arrowRight') + '<span>Spiel starten</span></button>';
    html += '</div>';
  }
  html += '</div>';
  lobbyPanel.innerHTML = html;
}

function selfSubtitle(self: PlayerView): string {
  if (!view) return '';
  if (view.phase === 'reveal2') {
    return self.initialRevealed === 0 ? 'Zwei Karten aufdecken' : 'Bereit';
  }
  if (view.phase === 'spin') {
    return 'Glücksrad dreht';
  }
  if (view.phase === 'playing') {
    if (self.isCurrent) {
      if (view.pendingHilo) return hiloChoiceReady ? 'Richtung wählen' : 'HiLo!';
      if (view.pending && view.pending.playerId === self.id) {
        return view.pending.source === 'draw' ? 'Karte gezogen' : 'Ablage genommen';
      }
      return 'Dein Zug';
    }
    if (view.finishing) return self.isEnder ? 'Letzter Zug' : 'Letzte Runde';
    return 'Wartet';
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
  const totalChanged = lastSelfTotalShown !== null && lastSelfTotalShown !== self.total;
  lastSelfTotalShown = self.total;
  selfBar.className = 'self-bar' + (self.isCurrent ? ' is-turn' : '');
  const showStart = self.isStarter && view.phase === 'playing';
  selfBar.innerHTML =
    '<div class="self-info">' +
    '<div class="self-name"><span class="self-name-text">' + esc(self.name) + '</span>' +
    (showStart ? '<span class="self-start-tag" title="Startspieler">' + iconSvg('crown') + '<span>Start</span></span>' : '') +
    '</div>' +
    '<div class="self-sub">' + esc(selfSubtitle(self)) + '</div>' +
    '</div>' +
    '<div class="self-total"><span class="self-total-num">' + fmtNum(self.total) + '</span><span class="self-total-unit">Punkte</span></div>';
  if (totalChanged && motionOkPhone()) {
    const totalEl = selfBar.querySelector('.self-total-num') as HTMLElement | null;
    if (totalEl) {
      totalEl.classList.remove('is-bumped');
      void totalEl.offsetWidth;
      totalEl.classList.add('is-bumped');
    }
  }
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
    const hiloTurn = !!(view.pendingHilo && view.pendingHilo.playerId === p.id);
    const isStarter = p.isStarter && view.phase === 'playing';
    html +=
      '<div class="opp' + (p.isCurrent ? ' is-current' : '') + (hiloTurn ? ' is-hilo' : '') + (isStarter ? ' is-starter' : '') + (p.connected ? '' : ' is-offline') + '" data-player-id="' + esc(p.id) + '">' +
      (isStarter ? '<span class="opp-start" title="Startspieler" aria-label="Startspieler">' + iconSvg('crown') + '</span>' : '') +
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
  const self = selfPlayer(view);
  const myTurn = !!(view.phase === 'playing' && self && self.isCurrent);
  const canDraw = !!(myTurn && !pending && !view.pendingHilo && !actionLock);
  const canTake = !!(canDraw && top);
  const canDiscard = canTake;

  let holdHtml = '';
  if (pending && pending.card) {
    const isMine = pending.playerId === view.selfId;
    const label = isMine ? (pending.source === 'draw' ? 'Gezogen' : 'Genommen') : (pendingPlayer ? esc(pendingPlayer.name) : 'Karte');
    holdHtml =
      '<div class="hold-visual"><div class="hold-card">' + cardHtml(pending.card, true) + '</div></div>' +
      '<div class="table-label">' + label + '</div>' +
      '<div class="table-value is-accent">' + esc(cardName(pending.card)) + '</div>';
  } else if (pending) {
    const who = pendingPlayer ? esc(pendingPlayer.name) : 'Jemand';
    const verb = pending.source === 'draw' ? 'zieht' : 'nimmt';
    holdHtml =
      '<div class="hold-visual"><div class="hold-empty">' + iconSvg('eye') + '<span>' + who + ' ' + verb + '</span></div></div>';
  } else if (view.pendingHilo) {
    holdHtml =
      '<div class="hold-visual"><div class="hold-empty is-hilo"><span class="hold-hilo">HiLo</span></div></div>';
  } else {
    holdHtml = '';
  }

  const drawHint = canDraw ? 'Ziehen' : '';
  const discardHint = canTake ? 'Nehmen' : '';
  const drawSub = String(view.drawCount) + (view.drawCount === 1 ? ' Karte' : ' Karten');
  const discardSub = top ? cardName(top) : 'Leer';
  const drawAria = 'Stapel, ' + drawSub + (canDraw ? ', Karte ziehen' : '');
  const discardAria = 'Ablage, ' + discardSub + (discardHint ? ', ' + discardHint.toLowerCase() : '');
  const under = '<span class="mini-under mini-under-2"></span><span class="mini-under mini-under-1"></span>';

  tableStrip.innerHTML =
    '<button type="button" class="table-pile pile-draw' + (canDraw ? ' is-actionable' : '') + '" data-pile="draw"' + (canDraw ? '' : ' disabled') + ' aria-label="' + esc(drawAria) + '">' +
    '<span class="pile-visual">' + under + cardHtml(null, false) + '<span class="mini-count">' + String(view.drawCount) + '</span></span>' +
    '<span class="pile-caption"><span class="pile-label">Stapel</span>' + (drawHint ? '<span class="pile-hint">' + drawHint + '</span>' : '') + '</span>' +
    '<span class="pile-sub">' + esc(drawSub) + '</span>' +
    '</button>' +
    '<div class="table-hold">' + holdHtml + '</div>' +
    '<button type="button" class="table-pile pile-discard' + (canDiscard ? ' is-actionable' : '') + '" data-pile="discard"' + (canDiscard ? '' : ' disabled') + ' aria-label="' + esc(discardAria) + '">' +
    '<span class="pile-visual">' + (top ? under + cardHtml(top, true) : '<span class="pile-empty">' + iconSvg('discard') + '</span>') + '</span>' +
    '<span class="pile-caption"><span class="pile-label">Ablage</span>' + (discardHint ? '<span class="pile-hint">' + discardHint + '</span>' : '') + '</span>' +
    '<span class="pile-sub">' + esc(discardSub) + '</span>' +
    '</button>';
}

let boardWasPreviewing = false;

function renderBoard(): void {
  if (!view) return;
  const self = selfPlayer(view);
  const info = getInteraction();
  const phMine = view.pendingHilo && view.pendingHilo.playerId === (view.selfId || '') ? view.pendingHilo : null;
  const hiloCells = phMine ? phMine.cells : null;
  const previewActive = !!(phMine && hiloChoiceReady && hiloPreviewDir);
  const preview = previewActive && phMine && hiloPreviewDir ? buildHiloPreview(phMine, hiloPreviewDir) : null;
  if (previewActive) board.classList.add('is-previewing');
  else board.classList.remove('is-previewing');
  if (previewActive && hiloPreviewDir) board.setAttribute('data-preview-dir', hiloPreviewDir);
  else board.removeAttribute('data-preview-dir');
  if (phMine && hiloChoiceReady) board.classList.add('is-hilo-choosing');
  else board.classList.remove('is-hilo-choosing');
  const instant = roundDealPending || hiloCompacting || !!phMine || boardWasPreviewing;
  let i = 0;
  for (i = 0; i < 9; i++) {
    const ref = cellRefs[i];
    if (!ref) continue;
    const cell = preview ? preview.grid[i] : (self ? self.grid[i] : { state: 'empty' as 'empty' });
    const state = cell.state;
    const card: Card | null = cell.card ? cell.card : null;
    const isRemovedCell = !!(hiloCells && hiloCells.indexOf(i) >= 0);
    const previewMove = !!(preview && preview.moved[i]);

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
      ref.btn.classList.remove('is-selectable', 'is-selected', 'is-hilo-line', 'is-hilo-cleared', 'is-preview-move');
      // Cleared cells of a pending diagonal stay visibly marked until the slide.
      if (isRemovedCell && !previewActive) {
        ref.btn.classList.add('is-hilo-line');
        ref.btn.classList.add('is-hilo-cleared');
      }
      ref.btn.disabled = true;
      ref.btn.setAttribute('data-state', 'empty');
      ref.btn.removeAttribute('data-card');
      ref.btn.setAttribute('aria-label', 'Feld ' + String(i + 1) + (isRemovedCell && !previewActive ? ', weggeräumt' : ', leer'));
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
      cardEl.setAttribute('data-card-id', card.id);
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
      ref.cardEl.classList.remove('is-revealed');
      ref.cardEl.innerHTML = cardInnerHtml(card);
      ref.cardEl.setAttribute('data-card-id', card.id);
      ref.cardId = card.id;
      if (state === 'open') {
        ref.cardEl.classList.add('is-faceup');
        if (!instant) {
          void ref.cardEl.offsetWidth;
          ref.cardEl.classList.add('is-swapping');
          const el = ref.cardEl;
          ref.timer = window.setTimeout(function () {
            el.classList.remove('is-swapping');
            ref.timer = null;
          }, 560);
        }
      } else {
        ref.cardEl.classList.remove('is-faceup');
      }
      ref.state = state;
    } else if (ref.state !== state) {
      if (state === 'open') {
        if (instant) {
          ref.cardEl.classList.add('is-faceup');
        } else {
          const delay = nextFlipDelays[i] || 0;
          ref.cardEl.style.setProperty('--flip-delay', String(delay) + 'ms');
          ref.cardEl.style.setProperty('--reveal-delay', String(delay) + 'ms');
          ref.cardEl.classList.add('is-faceup');
          ref.cardEl.classList.remove('is-revealed');
          void ref.cardEl.offsetWidth;
          ref.cardEl.classList.add('is-revealed');
          const el = ref.cardEl;
          window.setTimeout(function () {
            el.classList.remove('is-revealed');
            el.style.removeProperty('--reveal-delay');
            el.style.removeProperty('--flip-delay');
          }, delay + 1050);
        }
      } else {
        ref.cardEl.classList.remove('is-faceup');
        ref.cardEl.style.removeProperty('--flip-delay');
        ref.cardEl.style.removeProperty('--reveal-delay');
      }
      ref.state = state;
    }

    const selectable = !!info.selectable[i];
    const selected = info.selected.indexOf(i) >= 0;
    ref.btn.disabled = !selectable;
    if (selectable) ref.btn.classList.add('is-selectable');
    else ref.btn.classList.remove('is-selectable');
    if (selected) ref.btn.classList.add('is-selected');
    else ref.btn.classList.remove('is-selected');
    ref.btn.classList.remove('is-hilo-line', 'is-hilo-cleared', 'is-preview-move');
    if (isRemovedCell && !previewActive) {
      ref.btn.classList.add('is-hilo-line', 'is-hilo-cleared');
    }
    if (previewMove) ref.btn.classList.add('is-preview-move');
    ref.btn.setAttribute('aria-label', 'Feld ' + String(i + 1) + ', ' + (state === 'open' ? cardName(card) : 'verdeckt'));
    ref.btn.setAttribute('aria-pressed', selected ? 'true' : 'false');
  }
  boardWasPreviewing = previewActive;
}

function hostBtn(cmd: string, label: string, icon: string, cls: string): string {
  return '<button type="button" class="dock-btn ' + cls + '" data-host-cmd="' + esc(cmd) + '">' + iconSvg(icon) + '<span>' + esc(label) + '</span></button>';
}

function setDock(kind: string, html: string): void {
  dock.setAttribute('data-kind', kind);
  gameScreen.setAttribute('data-dock-kind', kind);
  dock.innerHTML = html;
  if (kind !== lastDockKind) {
    lastDockKind = kind;
    if (motionOkPhone()) {
      dock.classList.remove('is-switch');
      void dock.offsetWidth;
      dock.classList.add('is-switch');
    }
  }
}

function renderDock(): void {
  if (!view) return;
  const self = selfPlayer(view);
  const info = getInteraction();
  const locked = actionLock;
  const selected = info.selected;
  if (!self) {
    setDock('none', '<div class="dock-head"><div class="dock-title">Einen Moment</div></div>');
    return;
  }

  if (view.phase === 'lobby') {
    setDock('none', '');
    return;
  }

  if (view.pendingHilo) {
    const ph = view.pendingHilo;
    const mine = ph.playerId === self.id;
    const phName = playerNameOf(view, ph.playerId) || 'Mitspieler';
    if (mine) {
      if (!hiloChoiceReady) {
        // First the three cards dissolve on the board, then the choice unlocks.
        setDock('hilo-remove',
          '<div class="dock-head"><div class="dock-row"><div class="dock-title">HiLo!</div><div class="hilo-tag">Karten weg</div></div></div>' +
          '<div class="hilo-removing" aria-hidden="true"><i></i><i></i><i></i></div>');
        return;
      }
      setDock('hilo',
        '<div class="dock-head"><div class="dock-row"><div class="dock-title">HiLo – wohin?</div><div class="hilo-tag">Tippen / Wischen</div></div></div>' +
        '<div class="hilo-choice">' +
        '<button type="button" class="dock-btn hilo-btn' + (hiloPreviewDir === 'horizontal' ? ' is-preview' : '') + '" data-dock="hilo-horizontal" aria-label="Waagrecht zusammenschieben"' + (locked ? ' disabled' : '') + '>' +
        '<span class="hilo-arrow">' + iconSvg('arrowsH') + '</span><span class="hilo-btn-text"><b>Waagrecht</b><small>Spalten zusammen</small></span></button>' +
        '<button type="button" class="dock-btn hilo-btn' + (hiloPreviewDir === 'vertical' ? ' is-preview' : '') + '" data-dock="hilo-vertical" aria-label="Senkrecht zusammenschieben"' + (locked ? ' disabled' : '') + '>' +
        '<span class="hilo-arrow">' + iconSvg('arrowsV') + '</span><span class="hilo-btn-text"><b>Senkrecht</b><small>Zeilen zusammen</small></span></button>' +
        '</div>');
      return;
    }
    const phTarget = viewPlayer(view, ph.playerId);
    let waitHtml =
      '<div class="dock-head"><div class="dock-row"><div class="dock-title">HiLo</div><div class="hilo-tag">Diagonale</div></div>' +
      '<div class="dock-text">' + esc(phName) + ' schiebt zusammen</div></div>';
    if (isHost() && phTarget && !phTarget.connected) {
      waitHtml += '<div class="dock-actions">' + hostBtn('autoHilo', 'Für ' + phName + ' wählen', 'check', 'is-primary is-full') + '</div>';
    }
    setDock('hilo-wait', waitHtml);
    return;
  }

  if (view.phase === 'reveal2') {
    if (self.initialRevealed === 0) {
      let text = 'Zwei verdeckte Karten antippen';
      if (selected.length === 1) text = 'Noch eine Karte antippen';
      else if (selected.length === 2) text = 'Wird aufgedeckt…';
      setDock('reveal2',
        '<div class="dock-row"><div class="dock-title">Startkarten</div>' +
        '<div class="dock-progress" aria-hidden="true"><i class="' + (selected.length >= 1 ? 'is-on' : '') + '"></i><i class="' + (selected.length >= 2 ? 'is-on' : '') + '"></i></div></div>' +
        '<div class="dock-text">' + text + '</div>');
      return;
    }
    let ready = 0;
    let offlinePlayer: PlayerView | null = null;
    let i = 0;
    for (i = 0; i < view.players.length; i++) {
      const p = view.players[i];
      if (p.initialRevealed >= 2) ready += 1;
      else if (!p.connected && !offlinePlayer) offlinePlayer = p;
    }
    let waitHtml =
      '<div class="dock-head"><div class="dock-title">Startkarten</div>' +
      '<div class="dock-text">' + String(ready) + ' von ' + String(view.players.length) + ' bereit</div></div>';
    if (offlinePlayer && isHost()) {
      waitHtml += '<div class="dock-actions">' + hostBtn('autoReveal:' + offlinePlayer.id, 'Für ' + offlinePlayer.name + ' aufdecken', 'eye', 'is-primary is-full') + '</div>';
    }
    setDock('reveal2-wait', waitHtml);
    return;
  }

  if (view.phase === 'spin') {
    setDock('spin', '<div class="dock-head"><div class="dock-title">Glücksrad</div><div class="dock-text">Startspieler wird ausgelost…</div></div>');
    return;
  }

  if (view.phase === 'playing') {
    if (!self.isCurrent) {
      const cur = viewPlayer(view, view.currentPlayerId);
      const curName = cur ? cur.name : 'Mitspieler';
      let text = '';
      if (view.finishing) {
        const left = view.finishing.turnsLeft;
        if (self.isEnder) text = 'Letzte Runde · noch ' + String(left) + ' ' + (left === 1 ? 'Zug' : 'Züge');
        else text = 'Letzter Zug · noch ' + String(left);
      }
      let waitHtml = '<div class="dock-head"><div class="dock-title">' + esc(curName) + ' am Zug</div>' + (text ? '<div class="dock-text">' + esc(text) + '</div>' : '') + '</div>';
      if (isHost() && cur && !cur.connected) {
        waitHtml += '<div class="dock-actions">' + hostBtn('autoPlay', 'Zug für ' + cur.name, 'arrowRight', 'is-primary is-full') + '</div>';
      }
      setDock('wait', waitHtml);
      return;
    }

    if (!view.pending) {
      setDock('turn', '<div class="dock-head"><div class="dock-title">Karte nehmen</div><div class="dock-text">Stapel oder Ablage antippen</div></div>');
      return;
    }

    const heldName = view.pending.card ? cardName(view.pending.card) : 'Karte';
    if (view.pending.source === 'discard') {
      setDock('swap',
        '<div class="dock-head"><div class="dock-title">Tauschen</div><div class="dock-text">' + esc(heldName) + ' · Feld antippen</div></div>');
      return;
    }

    const isSwap = drawMode === 'swap';
    setDock(isSwap ? 'swap' : 'discardReveal',
      '<div class="dock-row"><div class="segmented" role="group" aria-label="Zugart">' +
      '<button type="button" data-dock="mode-swap" class="' + (isSwap ? 'is-active' : '') + '" aria-pressed="' + (isSwap ? 'true' : 'false') + '">Tauschen</button>' +
      '<button type="button" data-dock="mode-discard" class="' + (!isSwap ? 'is-active' : '') + '" aria-pressed="' + (!isSwap ? 'true' : 'false') + '">Ablegen</button>' +
      '</div><div class="dock-held">' + esc(heldName) + '</div></div>' +
      '<div class="dock-hint">' + (isSwap ? 'Karte antippen zum Tauschen' : 'Verdeckte Karte antippen') + '</div>');
    return;
  }

  if (view.phase === 'roundEnd') {
    const rr = view.roundResult;
    const ender = rr ? viewPlayer(view, rr.enderId) : null;
    const enderName = ender ? ender.name : 'Jemand';
    const host = viewPlayer(view, view.hostId);
    const hostName = host ? host.name : 'Host';
    let html =
      '<div class="dock-head"><div class="dock-title">Runde ' + String(view.roundNumber) + ' gewertet</div>' +
      '<div class="dock-text">' + esc(enderName) + ' beendet' + (isHost() ? '' : ' · ' + esc(hostName) + ' startet weiter') + '</div></div>';
    if (isHost()) {
      html += '<div class="dock-actions"><button type="button" class="dock-btn is-ghost" data-dock="show-result">' + iconSvg('eye') + '<span>Wertung</span></button>' +
        hostBtn('nextRound', 'Nächste Runde', 'arrowRight', 'is-primary') + '</div>';
    } else {
      html += '<div class="dock-actions"><button type="button" class="dock-btn is-primary is-full" data-dock="show-result">' + iconSvg('eye') + '<span>Wertung</span></button></div>';
    }
    setDock('result', html);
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
    const host = viewPlayer(view, view.hostId);
    const hostName = host ? host.name : 'Host';
    let html =
      '<div class="dock-head"><div class="dock-title">Spiel beendet</div><div class="dock-text">' + esc(text) + (isHost() ? '' : ' · ' + esc(hostName) + ' startet neu') + '</div></div>';
    if (isHost()) {
      html += '<div class="dock-actions"><button type="button" class="dock-btn is-ghost" data-dock="show-result">' + iconSvg('eye') + '<span>Wertung</span></button>' +
        hostBtn('newGame', 'Neues Spiel', 'crown', 'is-primary') + '</div>';
    } else {
      html += '<div class="dock-actions"><button type="button" class="dock-btn is-primary is-full" data-dock="show-result">' + iconSvg('crown') + '<span>Spielende</span></button></div>';
    }
    setDock('result', html);
    return;
  }

  setDock('none', '<div class="dock-head"><div class="dock-title">Einen Moment</div></div>');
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

function sheetActions(cmd: 'nextRound' | 'newGame', label: string): string {
  const host = view ? viewPlayer(view, view.hostId) : null;
  const hostName = host ? host.name : 'Host';
  if (isHost()) {
    return (
      '<div class="sheet-actions is-host">' +
      '<button type="button" class="btn btn-secondary" data-sheet="close">Tisch</button>' +
      '<button type="button" class="btn btn-primary" data-host-cmd="' + cmd + '">' + iconSvg(cmd === 'newGame' ? 'crown' : 'arrowRight') + '<span>' + esc(label) + '</span></button>' +
      '</div>'
    );
  }
  return (
    '<div class="sheet-actions">' +
    '<span class="sheet-wait">' + esc(hostName) + ' startet weiter</span>' +
    '<button type="button" class="btn btn-secondary" data-sheet="close">Tisch</button>' +
    '</div>'
  );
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
  // Lower round points are better: rank the rows from best to worst.
  interface RowItem {
    p: PlayerView;
    res: any;
    pts: number;
  }
  const items: RowItem[] = [];
  let i = 0;
  for (i = 0; i < view.players.length; i++) {
    const p = view.players[i];
    const res = findRoundPlayer(rr, p.id);
    items.push({ p: p, res: res, pts: res ? res.points : 0 });
  }
  items.sort(function (a, b) {
    if (a.pts !== b.pts) return a.pts - b.pts;
    return a.p.seat - b.p.seat;
  });
  let rows = '';
  for (i = 0; i < items.length; i++) {
    const p = items[i].p;
    const res = items[i].res;
    const raw = res ? res.raw : 0;
    const pts = res ? res.points : 0;
    const doubled = !!(res && res.doubled);
    const isEnder = p.id === rr.enderId;
    let tags = '';
    if (p.id === view.selfId) tags += '<span class="res-tag is-me">Du</span>';
    if (isEnder) tags += '<span class="res-tag">Rundenende</span>';
    if (doubled) tags += '<span class="res-tag is-double">×2</span>';
    rows +=
      '<div class="res-row res-rank' + (isEnder ? ' is-ender' : '') + (i === 0 ? ' is-best' : '') + '" data-player-id="' + esc(p.id) + '" data-points="' + String(pts) + '" data-rank="' + String(i + 1) + '" style="animation-delay:' + String(110 + i * 110) + 'ms">' +
      '<span class="rank-badge" aria-hidden="true">' + String(i + 1) + '</span>' +
      '<div class="res-main"><div class="res-name"><span class="res-player">' + esc(p.name) + '</span>' + tags + '</div><div class="res-detail">Karten ' + formatSigned(raw) + '</div></div>' +
      '<div class="res-points' + (doubled ? ' is-doubled' : '') + '">' + formatSigned(pts) + '</div>' +
      '<div class="res-total"><b>' + fmtNum(p.total) + '</b></div>' +
      '</div>';
  }

  return (
    '<div class="sheet" role="dialog" aria-modal="true" aria-label="Rundenwertung">' +
    sheetHead('Runde ' + String(rr.roundNumber), 'Wertung') +
    '<div class="res-table">' +
    '<div class="res-head-row"><span></span><span>Spieler</span><span>Runde</span><span>Gesamt</span></div>' +
    rows +
    '</div>' +
    sheetActions('nextRound', 'Nächste Runde') +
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
  let rank = 1;
  for (i = 0; i < sorted.length; i++) {
    const p = sorted[i];
    if (i > 0 && p.total !== sorted[i - 1].total) rank = i + 1;
    const isWinner = winners.indexOf(p.id) >= 0;
    standings +=
      '<div class="standing-row' + (isWinner ? ' is-winner' : '') + '" data-player-id="' + esc(p.id) + '" data-total="' + String(p.total) + '" style="animation-delay:' + String(90 + i * 110) + 'ms">' +
      '<span class="standing-rank"><b>' + String(rank) + '</b></span>' +
      '<span class="standing-name">' + (isWinner ? '<span class="win-tag">' + iconSvg('crown') + '<span>Sieger</span></span>' : '') + '<span class="res-player">' + esc(p.name) + '</span>' + (p.id === view.selfId ? '<span class="res-tag is-me">Du</span>' : '') + '</span>' +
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
      '<div class="history-block" style="animation-delay:' + String(160 + sorted.length * 110) + 'ms"><p class="history-title">Rundenverlauf</p><div class="history-scroll"><table class="history-table">' +
      '<thead><tr>' + headCells + '</tr></thead><tbody>' + body + '<tr>' + totalCells + '</tr></tbody></table></div></div>';
  }

  return (
    '<div class="sheet" role="dialog" aria-modal="true" aria-label="Spielende">' +
    sheetHead('Spielende', iconSvg('crown') + esc(title)) +
    '<div class="standings">' + standings + '</div>' +
    historyHtml +
    sheetActions('newGame', 'Neues Spiel') +
    '</div>'
  );
}

function clearSheetAnim(): void {
  let i = 0;
  for (i = 0; i < sheetAnimTimers.length; i++) {
    window.clearTimeout(sheetAnimTimers[i]);
    window.clearInterval(sheetAnimTimers[i]);
  }
  sheetAnimTimers = [];
}

function scheduleSheet(ms: number, fn: () => void): void {
  const id = window.setTimeout(function () {
    const idx = sheetAnimTimers.indexOf(id);
    if (idx >= 0) sheetAnimTimers.splice(idx, 1);
    fn();
  }, ms);
  sheetAnimTimers.push(id);
}

function countPhoneNumber(el: HTMLElement, to: number, ms: number, signed: boolean): void {
  const start = Date.now();
  el.textContent = signed ? formatSigned(0) : fmtNum(0);
  const id = window.setInterval(function () {
    const p = Math.min(1, (Date.now() - start) / Math.max(1, ms));
    const val = Math.round(to * p);
    el.textContent = signed ? formatSigned(val) : fmtNum(val);
    if (p >= 1) {
      window.clearInterval(id);
      const idx = sheetAnimTimers.indexOf(id);
      if (idx >= 0) sheetAnimTimers.splice(idx, 1);
      el.textContent = signed ? formatSigned(to) : fmtNum(to);
    }
  }, 34);
  sheetAnimTimers.push(id);
}

/** Rows cascade in, round points count up, leaderboard totals tick up. */
function animatePhoneSheet(): void {
  if (!motionOkPhone()) return;
  const rows = resultSheet.querySelectorAll('.res-row');
  let i = 0;
  for (i = 0; i < rows.length; i++) {
    (function (row: HTMLElement, idx: number) {
      const rowDelay = 150 + idx * 110;
      const ptsEl = row.querySelector('.res-points') as HTMLElement | null;
      const target = parseInt(row.getAttribute('data-points') || '0', 10);
      scheduleSheet(rowDelay, function () {
        playSfx('rank');
        if (ptsEl) countPhoneNumber(ptsEl, target, 340, true);
      });
      scheduleSheet(rowDelay + 250, function () {
        playSfx('tick');
      });
    })(rows[i] as HTMLElement, i);
  }
  const standings = resultSheet.querySelectorAll('.standing-row');
  let g = 0;
  for (g = 0; g < standings.length; g++) {
    (function (row: HTMLElement, idx: number) {
      const rowDelay = 150 + idx * 110;
      const ptsEl = row.querySelector('.standing-pts') as HTMLElement | null;
      const target = parseInt(row.getAttribute('data-total') || '0', 10);
      const winner = row.classList.contains('is-winner');
      scheduleSheet(rowDelay, function () {
        playSfx('rank');
        if (ptsEl) countPhoneNumber(ptsEl, target, 460, false);
      });
      scheduleSheet(rowDelay + 560, function () {
        playSfx(winner ? 'double' : 'tick');
        if (ptsEl) {
          ptsEl.classList.remove('is-pop');
          void ptsEl.offsetWidth;
          ptsEl.classList.add('is-pop');
        }
      });
    })(standings[g] as HTMLElement, g);
  }
}

function renderSheet(): void {
  if (!view || !joined || sheetMode === 'hidden') {
    clearSheetAnim();
    sheetShownKey = '';
    showEl(resultSheet, false);
    resultSheet.removeAttribute('data-mode');
    document.body.classList.remove('has-sheet');
    return;
  }
  const key = sheetMode + ':' + String(view.roundNumber);
  showEl(resultSheet, true);
  resultSheet.setAttribute('data-mode', sheetMode);
  document.body.classList.add('has-sheet');
  if (key === sheetShownKey) return;
  sheetShownKey = key;
  clearSheetAnim();
  resultSheet.innerHTML = sheetMode === 'gameover' ? buildGameOverSheet() : buildRoundSheet();
  const sheetEl = resultSheet.querySelector('.sheet') as HTMLElement | null;
  if (sheetEl && motionOkPhone()) sheetEl.classList.add('is-anim');
  scheduleSheet(40, animatePhoneSheet);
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
    title = activeTransport === 'relay' ? 'Verbunden über Relay' : (activeTransport === 'peerjs' ? 'Verbunden direkt' : 'Verbunden');
  } else if (connState === 'connecting') {
    cls = 'conn-dot is-connecting';
    title = 'Verbinde…';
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
    hideSpinLayerNow();
    renderJoinScreen();
    return;
  }
  showEl(joinScreen, false);
  showEl(gameScreen, true);
  gameScreen.setAttribute('data-phase', view.phase);
  gameScreen.setAttribute('data-turn', view.currentPlayerId || '');
  gameScreen.setAttribute('data-self', view.selfId || '');
  gameScreen.setAttribute('data-round', String(view.roundNumber));

  if (view.phase === 'lobby') {
    gameScreen.classList.add('is-lobby');
    showEl(lobbyPanel, true);
    hideSpinLayerNow();
    renderHeader();
    renderLobbyPanel();
    renderDock();
    clearSheetTimer();
    sheetKeySeen = '';
    sheetMode = 'hidden';
    skipSheetDelayOnce = false;
    const selfLobby = selfPlayer(view);
    lastSelfTotalShown = selfLobby ? selfLobby.total : null;
    renderSheet();
    renderConn();
    renderReconnect();
    return;
  }
  gameScreen.classList.remove('is-lobby');
  showEl(lobbyPanel, false);

  // Every fresh pending card starts in "swap" mode; the player can switch to
  // "discard & reveal" explicitly for the drawn card.
  const pend = view.pending;
  const pendKey = pend ? pend.playerId + ':' + pend.source + ':' + (pend.card ? pend.card.id : '') : '';
  if (pendKey !== lastPendingKey) {
    lastPendingKey = pendKey;
    drawMode = 'swap';
  }

  syncHiloChoiceState(view);
  syncSelection();
  renderHeader();
  renderSelf();
  renderOpps();
  renderTable();
  renderBoard();
  renderDock();
  syncSpinLayer(view);

  if (view.phase === 'roundEnd' || view.phase === 'gameOver') {
    const key = view.phase + ':' + String(view.roundNumber);
    if (key !== sheetKeySeen) {
      sheetKeySeen = key;
      const target: SheetMode = view.phase === 'gameOver' ? 'gameover' : 'round';
      clearSheetTimer();
      if (motionOkPhone() && !skipSheetDelayOnce) {
        // Let the final card animations finish before the sheet covers the table.
        sheetMode = 'hidden';
        sheetTimer = window.setTimeout(function () {
          sheetTimer = null;
          if (!joined || !view || sheetKeySeen !== key) return;
          if (view.phase !== 'roundEnd' && view.phase !== 'gameOver') return;
          sheetMode = target;
          renderSheet();
        }, 1050);
      } else {
        sheetMode = target;
      }
    }
  } else {
    clearSheetTimer();
    sheetKeySeen = '';
    sheetMode = 'hidden';
  }
  skipSheetDelayOnce = false;
  renderSheet();
  renderConn();
  renderReconnect();
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

function handleDockAction(action: string | null): void {
  if (!view || !joined) return;
  unlockPhoneAudio();
  if (action === 'mode-swap') {
    if (!actionLock && drawMode !== 'swap') {
      playSfx('click');
      drawMode = 'swap';
      selectedCells = [];
      renderBoard();
      renderDock();
    }
    return;
  }
  if (action === 'mode-discard') {
    if (!actionLock && drawMode !== 'discardReveal') {
      playSfx('click');
      drawMode = 'discardReveal';
      selectedCells = [];
      renderBoard();
      renderDock();
    }
    return;
  }
  if (action === 'show-result') {
    if (actionLock) return;
    playSfx('click');
    clearSheetTimer();
    sheetMode = view.phase === 'gameOver' ? 'gameover' : 'round';
    renderSheet();
    return;
  }
  if (action === 'hilo-horizontal' || action === 'hilo-vertical') {
    chooseHiloDirection(action === 'hilo-horizontal' ? 'horizontal' : 'vertical');
  }
}

function handleHostCommand(raw: string, playerId: string): void {
  if (!view) return;
  unlockPhoneAudio();
  const sep = raw.indexOf(':');
  const cmd = sep >= 0 ? raw.slice(0, sep) : raw;
  const targetId = sep >= 0 ? raw.slice(sep + 1) : playerId;
  if (!isHost()) {
    showToast('Nur der Host steuert das Spiel', 2000);
    playSfx('error');
    vibrate(30);
    return;
  }
  if (cmd === 'start') {
    if (view.phase !== 'lobby') return;
    if (!view.canStart) {
      showToast(view.players.length < 2 ? 'Mindestens 2 Spieler nötig' : 'Warte auf Verbindung', 2000);
      playSfx('error');
      return;
    }
    sendHostCommand('start');
  } else if (cmd === 'nextRound') {
    if (view.phase !== 'roundEnd') return;
    sendHostCommand('nextRound');
  } else if (cmd === 'newGame') {
    if (view.phase !== 'gameOver') return;
    sendHostCommand('newGame');
  } else if (cmd === 'autoReveal') {
    if (targetId) sendHostCommand('autoReveal', targetId);
  } else if (cmd === 'autoPlay') {
    if (view.phase === 'playing') sendHostCommand('autoPlay');
  } else if (cmd === 'autoHilo') {
    if (view.pendingHilo) sendHostCommand('autoHilo');
  } else if (cmd === 'removePlayer') {
    if (targetId) sendHostCommand('removePlayer', targetId);
  } else if (cmd === 'addBot') {
    if (view.phase === 'lobby' && view.players.length < 6) sendHostCommand('addBot');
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
  updateFsButtons();
  joinFsBtn.addEventListener('click', function () {
    unlockPhoneAudio();
    playSfx('click');
    togglePhoneFullscreen();
  });
  gameFsBtn.addEventListener('click', function () {
    unlockPhoneAudio();
    playSfx('click');
    togglePhoneFullscreen();
  });
  document.addEventListener('fullscreenchange', updateFsButtons);
  document.addEventListener('webkitfullscreenchange', updateFsButtons);

  // Unlock Web Audio on the first touch / click (browser autoplay rules).
  document.addEventListener('pointerdown', unlockPhoneAudio, true);
  document.addEventListener('click', function () {
    unlockPhoneAudio();
  }, true);

  // Host controls and lobby buttons rendered into dynamic HTML.
  document.addEventListener('click', function (ev) {
    const el = ev.target as Element;
    if (!el || !el.closest) return;
    const cmdEl = el.closest('[data-host-cmd]') as HTMLButtonElement | null;
    if (cmdEl && !cmdEl.disabled) {
      handleHostCommand(cmdEl.getAttribute('data-host-cmd') || '', cmdEl.getAttribute('data-player') || '');
    }
  });

  tableStrip.addEventListener('click', function (ev) {
    const target = (ev.target as Element).closest('[data-pile]') as HTMLButtonElement | null;
    if (!target || target.disabled) return;
    onPileTap(target.getAttribute('data-pile') || '');
  });

  session = loadSession();
  const urlRoom = parseRoomFromQuery(window.location.search);
  if (urlRoom) roomInput.value = urlRoom;
  if (session) {
    if (!urlRoom) roomInput.value = session.room;
    nameInput.value = session.name;
  }

  joinForm.addEventListener('submit', function (ev) {
    ev.preventDefault();
    unlockPhoneAudio();
    playSfx('click');
    if (connState === 'connecting') return;
    const room = normalizeRoomCode(roomInput.value);
    const name = nameInput.value.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME_LENGTH);
    if (!isValidRoomCode(room)) {
      setJoinError('Code prüfen (5 Zeichen)');
      roomInput.focus();
      return;
    }
    if (!name) {
      setJoinError('Name fehlt');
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

  // Diagonal HILO: holding a direction previews the compacted field; swiping
  // across the board picks horizontal or vertical.
  let hiloSwipe: { x: number; y: number; id: number } | null = null;
  let hiloPressId: number | null = null;
  dock.addEventListener('pointerdown', function (ev) {
    const target = (ev.target as Element).closest('[data-dock="hilo-horizontal"], [data-dock="hilo-vertical"]') as HTMLButtonElement | null;
    if (!target || target.disabled) return;
    if (!view || !view.pendingHilo || view.pendingHilo.playerId !== view.selfId || !hiloChoiceReady || actionLock) return;
    hiloPressId = ev.pointerId;
    setHiloPreview(target.getAttribute('data-dock') === 'hilo-horizontal' ? 'horizontal' : 'vertical');
    playSfx('tick');
    vibrate(6);
  });
  dock.addEventListener('pointerup', function (ev) {
    if (hiloPressId === null || ev.pointerId !== hiloPressId) return;
    hiloPressId = null;
    window.setTimeout(function () {
      if (!hiloPreviewDir) return;
      if (!view || !view.pendingHilo || view.pendingHilo.playerId !== view.selfId || !hiloChoiceReady) return;
      setHiloPreview(null);
    }, 70);
  });
  dock.addEventListener('pointercancel', function () {
    hiloPressId = null;
    if (view && view.pendingHilo && view.pendingHilo.playerId === view.selfId) setHiloPreview(null);
  });
  board.addEventListener('pointerdown', function (ev) {
    if (!view || !view.pendingHilo || view.pendingHilo.playerId !== view.selfId || !hiloChoiceReady || actionLock) return;
    hiloSwipe = { x: ev.clientX, y: ev.clientY, id: ev.pointerId };
    setHiloPreview(null);
  });
  board.addEventListener('pointermove', function (ev) {
    if (!hiloSwipe || ev.pointerId !== hiloSwipe.id) return;
    const dx = ev.clientX - hiloSwipe.x;
    const dy = ev.clientY - hiloSwipe.y;
    if (Math.abs(dx) < 14 && Math.abs(dy) < 14) return;
    const dir: HiloDirection = Math.abs(dx) >= Math.abs(dy) ? 'horizontal' : 'vertical';
    if (hiloPreviewDir !== dir) {
      setHiloPreview(dir);
      playSfx('tick');
      vibrate(6);
    }
  });
  const endBoardSwipe = function (ev: PointerEvent): void {
    if (!hiloSwipe || ev.pointerId !== hiloSwipe.id) return;
    const dx = ev.clientX - hiloSwipe.x;
    const dy = ev.clientY - hiloSwipe.y;
    hiloSwipe = null;
    if (!view || !view.pendingHilo || view.pendingHilo.playerId !== view.selfId || !hiloChoiceReady || actionLock) return;
    if (Math.abs(dx) < 42 && Math.abs(dy) < 42) {
      setHiloPreview(null);
      return;
    }
    chooseHiloDirection(Math.abs(dx) >= Math.abs(dy) ? 'horizontal' : 'vertical');
  };
  board.addEventListener('pointerup', endBoardSwipe);
  board.addEventListener('pointercancel', function () {
    hiloSwipe = null;
    if (view && view.pendingHilo && view.pendingHilo.playerId === view.selfId) setHiloPreview(null);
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
    const r = relay;
    if (r) {
      try { r.close(); } catch (e) { /* ignore */ }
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
    getTransport: function () { return activeTransport; },
    getJoinProgress: function () { return joinProgress; },
    getSelectedCells: function () { return selectedCells.slice(); },
    getSheetMode: function () { return sheetMode; },
    getRoomCode: function () { return view ? view.roomCode : (session ? session.room : ''); },
    isJoined: function () { return joined; },
    isLocked: function () { return actionLock; },
    getJoinAttempts: function () { return joinAttempt; },
    getLastJoinAttempts: function () { return lastJoinAttempts; },
    isFullscreen: function () { return isPhoneFullscreen(); },
    isFullscreenSupported: function () { return fullscreenSupported(); },
    isHost: function () { return isHost(); },
    isAudioUnlocked: function () { return audioUnlocked; },
    isSfxSupported: function () { return sfx.isSupported(); },
    getToastText: function () { return toastEl.textContent || ''; },
    isToastVisible: function () { return toastEl.classList.contains('is-visible'); },
    getToastKind: function () { return toastEl.getAttribute('data-kind') || ''; },
    getSfxStats: function () { return sfx.getStats(); },
    isHiloChoiceReady: function () { return hiloChoiceReady; },
    getHiloPreviewDir: function () { return hiloPreviewDir || ''; },
    getSpinState: function () {
      return {
        key: spinKey,
        visible: !spinLayer.hidden && !spinLayer.classList.contains('is-leaving'),
        landed: spinLanded,
        winnerId: spinWinnerId,
        rotation: spinFinalRotation,
        hasWinnerClass: spinLayer.classList.contains('is-winner'),
      };
    },
  };
}

init();
