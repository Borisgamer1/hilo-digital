// HiLo TV client. Renders the living-room table and hosts the PeerJS room.
// This file is bundled to ES5; keep syntax and browser APIs Chromium 56 friendly.

import qrcode from 'qrcode-generator';
import {
  Card,
  cardName,
  formatSigned,
} from '../shared/cards';
import {
  GameEvent,
  GameState,
  RoundPlayerResult,
  RoundResult,
} from '../shared/engine';
import { CellView, GameView, PlayerView } from '../shared/views';
import {
  buildJoinUrl,
  normalizeRoomCode,
} from '../shared/protocol';
import {
  brandMarkHtml,
  cardHtml,
  cardInnerHtml,
  ensureCardSprite,
  feltLogoHtml,
  iconSvg,
} from '../shared/cardMarkup';
import { HostHandle, HostStatus, createHost } from './host';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const EASE = 'cubic-bezier(0.2, 0.8, 0.2, 1)';

function byId(id: string): HTMLElement {
  return document.getElementById(id) as HTMLElement;
}

function esc(value: any): string {
  return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
    if (ch === '&') return '&amp;';
    if (ch === '<') return '&lt;';
    if (ch === '>') return '&gt;';
    if (ch === '"') return '&quot;';
    return '&#39;';
  });
}

function setText(el: HTMLElement, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

function showEl(el: HTMLElement, visible: boolean): void {
  if (visible) el.removeAttribute('hidden');
  else el.setAttribute('hidden', '');
}

function forceReflow(el: HTMLElement): void {
  // Reading offsetWidth flushes layout so the next class change animates.
  void el.offsetWidth;
}

function motionOk(): boolean {
  try {
    return !(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  } catch (e) {
    return true;
  }
}

function findPlayer(view: GameView, playerId: string | null | undefined): PlayerView | null {
  if (!playerId) return null;
  let i = 0;
  for (i = 0; i < view.players.length; i++) {
    if (view.players[i].id === playerId) return view.players[i];
  }
  return null;
}

function playerName(view: GameView, playerId: string | null | undefined): string {
  const p = findPlayer(view, playerId);
  return p ? p.name : 'Unbekannt';
}

function joinNames(names: string[]): string {
  if (names.length === 0) return '';
  if (names.length === 1) return names[0];
  if (names.length === 2) return names[0] + ' & ' + names[1];
  return names.slice(0, names.length - 1).join(', ') + ' & ' + names[names.length - 1];
}

// ---------------------------------------------------------------------------
// DOM references
// ---------------------------------------------------------------------------

const stage = byId('stage');
const brandEl = byId('brand');
const topbarCenter = byId('topbarCenter');
const joinChip = byId('joinChip') as HTMLButtonElement;
const soundBtn = byId('soundBtn') as HTMLButtonElement;
const fsBtn = byId('fsBtn') as HTMLButtonElement;
const lobbyScreen = byId('lobbyScreen');
const lobbyLogo = byId('lobbyLogo');
const lobbyTicket = byId('lobbyTicket');
const rosterEl = byId('roster');
const rosterCount = byId('rosterCount');
const startBtn = byId('startBtn') as HTMLButtonElement;
const startBtnLabel = byId('startBtnLabel');
const startBtnIcon = byId('startBtnIcon');
const gameScreen = byId('gameScreen');
const feltLogo = byId('feltLogo');
const seatsLayer = byId('seatsLayer');
const drawPile = byId('drawPile');
const drawStack = byId('drawStack');
const drawCountEl = byId('drawCount');
const discardPile = byId('discardPile');
const discardStack = byId('discardStack');
const discardCountEl = byId('discardCount');
const poolCenter = byId('poolCenter');
const fxLayer = byId('fxLayer');
const statusbarEl = byId('statusbar');
const statusTextEl = byId('statusText');
const statusUrlBtn = byId('statusUrl') as HTMLButtonElement;
const statusActionBtn = byId('statusAction') as HTMLButtonElement;
const statusPrimaryBtn = byId('statusPrimary') as HTMLButtonElement;
const bannerEl = byId('banner');
const joinOverlay = byId('joinOverlay');
const resultOverlay = byId('resultOverlay');
const connectOverlay = byId('connectOverlay');
const toastEl = byId('toast');

// ---------------------------------------------------------------------------
// Client state
// ---------------------------------------------------------------------------

let view: GameView | null = null;
let host: HostHandle | null = null;
let hostStatus: HostStatus = 'connecting';
let roomCode = '';
let joinUrl = '';
let joinBase: string | undefined = undefined;
let lastEventSeq = 0;

let tableBuilt = false;
let tablePlayerKey = '';
let currentResultKey = '';
let resultDismissedKey = '';
let resultShowTimer: any = null;
let resultRevealDelay = 950;
let joinOverlayOpen = false;

let rosterSig = '';
let bannerTimer: any = null;
let toastTimer: any = null;
let statusSig = '';

let stageScale = 1;
let soundOn = true;
let audioUnlocked = false;
let audioCtx: any = null;

interface CellRefs {
  root: HTMLElement;
  cardEl: HTMLElement | null;
  state: string;
  cardId: string | null;
}

interface SeatRefs {
  root: HTMLElement;
  roleEl: HTMLElement;
  nameEl: HTMLElement;
  totalEl: HTMLElement;
  cells: CellRefs[];
  lastTotal: number;
}

let seatEls: { [playerId: string]: SeatRefs } = {};

interface PoolRefs {
  drawTop: HTMLElement;
  drawCount: number;
  discardTop: HTMLElement;
  discardTopId: string | null;
  discardCount: number;
  centerKey: string;
  pendingCardRect: RectBox | null;
}
let poolRefs: PoolRefs | null = null;

interface LayoutDef {
  fs: number;
  header: number;
  pad: number;
  positions: { x: number; y: number }[];
}

interface SeatDims {
  w: number;
  h: number;
}

// Positions are relative to the 1876 x 916 game area inside the felt.
// The large pool sits at its centre (x 628..1248, y 340..576).
function getLayout(n: number): LayoutDef {
  if (n <= 2) {
    return {
      fs: 12.2,
      header: 60,
      pad: 12,
      positions: [{ x: 150, y: 140 }, { x: 1374, y: 140 }],
    };
  }
  if (n === 3) {
    return {
      fs: 5.8,
      header: 36,
      pad: 8,
      positions: [{ x: 220, y: 10 }, { x: 1447, y: 10 }, { x: 833, y: 577 }],
    };
  }
  if (n === 4) {
    return {
      fs: 7.8,
      header: 46,
      pad: 10,
      positions: [
        { x: 330, y: 8 }, { x: 1276, y: 8 },
        { x: 330, y: 470 }, { x: 1276, y: 470 },
      ],
    };
  }
  if (n === 5) {
    return {
      fs: 5.8,
      header: 36,
      pad: 8,
      positions: [
        { x: 190, y: 0 }, { x: 833, y: 0 }, { x: 1477, y: 0 },
        { x: 717, y: 577 }, { x: 949, y: 577 },
      ],
    };
  }
  return {
    fs: 5.8,
    header: 36,
    pad: 8,
    positions: [
      { x: 190, y: 0 }, { x: 833, y: 0 }, { x: 1477, y: 0 },
      { x: 190, y: 577 }, { x: 833, y: 577 }, { x: 1477, y: 577 },
    ],
  };
}

function seatDims(layout: LayoutDef): SeatDims {
  const gridW = 30 * layout.fs + 16;
  const gridH = 46.2 * layout.fs + 16;
  return {
    w: gridW + layout.pad * 2 + 3,
    h: layout.header + gridH + layout.pad * 2 + 3,
  };
}

// ---------------------------------------------------------------------------
// Stage scaling
// ---------------------------------------------------------------------------

function scaleStage(): void {
  const w = window.innerWidth || 1920;
  const h = window.innerHeight || 1080;
  const s = Math.min(w / 1920, h / 1080);
  stageScale = s || 1;
  stage.style.transform = 'scale(' + String(s) + ')';
  stage.style.left = String(Math.max(0, (w - 1920 * s) / 2)) + 'px';
  stage.style.top = String(Math.max(0, (h - 1080 * s) / 2)) + 'px';
}

// ---------------------------------------------------------------------------
// Join URL, QR ticket
// ---------------------------------------------------------------------------

function readJoinBase(): string | undefined {
  try {
    const query = window.location.search.replace(/^\?/, '').split('&');
    let i = 0;
    for (i = 0; i < query.length; i++) {
      const pair = query[i].split('=');
      if (decodeURIComponent(pair[0] || '') === 'joinBase') {
        const val = decodeURIComponent((pair[1] || '').replace(/\+/g, ' '));
        if (val) return val;
      }
    }
  } catch (e) { /* ignore */ }
  if (window.HILO_JOIN_BASE) return window.HILO_JOIN_BASE;
  return undefined;
}

function qrSvg(url: string): string {
  const qr = qrcode(0, 'M');
  qr.addData(url);
  qr.make();
  const count = qr.getModuleCount();
  const quiet = 4;
  const total = count + quiet * 2;
  let d = '';
  let r = 0;
  let c = 0;
  for (r = 0; r < count; r++) {
    for (c = 0; c < count; c++) {
      if (qr.isDark(r, c)) {
        d += 'M' + String(c + quiet) + ' ' + String(r + quiet) + 'h1v1h-1z';
      }
    }
  }
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + String(total) + ' ' + String(total) + '" shape-rendering="crispEdges" role="img" aria-label="QR-Code zum Beitreten">' +
    '<rect width="100%" height="100%" fill="#f7f5ef"></rect>' +
    '<path d="' + d + '" fill="#14291f"></path>' +
    '</svg>'
  );
}

function ticketUrlHtml(url: string): string {
  const q = url.indexOf('?');
  const base = q < 0 ? url : url.slice(0, q);
  const query = q < 0 ? '' : url.slice(q);
  const proto = base.indexOf('://');
  const prefix = proto >= 0 ? base.slice(0, proto + 3) : '';
  const rest = proto >= 0 ? base.slice(proto + 3) : base;
  const parts = rest.split('/');
  let html = esc(prefix) + esc(parts[0]);
  let i = 0;
  for (i = 1; i < parts.length; i++) html += '/<wbr>' + esc(parts[i]);
  if (query) {
    const eq = query.indexOf('=');
    if (eq < 0) html += '<wbr>' + esc(query);
    else html += '<wbr>' + esc(query.slice(0, eq + 1)) + '<wbr>' + esc(query.slice(eq + 1));
  }
  return html;
}

function ticketInnerHtml(): string {
  return (
    '<div class="ticket-head">' +
    '<span class="ticket-title">Mitspielen</span>' +
    '</div>' +
    '<div class="ticket-body">' +
    '<div class="qr-wrap">' + qrSvg(joinUrl) + '</div>' +
    '<div class="ticket-side">' +
    '<span class="ticket-label">Tisch-Code</span>' +
    '<span class="ticket-code">' + esc(roomCode) + '</span>' +
    '<div class="ticket-url">' + ticketUrlHtml(joinUrl) + '</div>' +
    '</div>' +
    '</div>'
  );
}

function renderLobbyTicket(): void {
  if (!roomCode || !joinUrl) return;
  lobbyTicket.innerHTML = ticketInnerHtml();
  lobbyTicket.setAttribute('data-join-url', joinUrl);
  lobbyTicket.setAttribute('data-room-code', roomCode);
}

function setRoomCode(code: string): void {
  roomCode = normalizeRoomCode(code);
  joinUrl = buildJoinUrl(window.location.href, roomCode, joinBase);
  renderLobbyTicket();
  updateJoinChip();
  if (joinOverlayOpen) renderJoinOverlay();
  if (view) renderStatusbar(view, []);
  if (host) renderDebug();
}

function updateJoinChip(): void {
  if (!roomCode) {
    joinChip.innerHTML = iconSvg('qr') + '<span>Beitreten</span>';
    return;
  }
  joinChip.innerHTML = iconSvg('qr') + '<span>Code</span><b>' + esc(roomCode) + '</b>';
}

// ---------------------------------------------------------------------------
// Sound (small WebAudio cues; created only after the first user gesture)
// ---------------------------------------------------------------------------

function loadSoundSetting(): void {
  try {
    const stored = window.localStorage.getItem('hilo.tv.sound');
    if (stored === '0') soundOn = false;
  } catch (e) { /* ignore */ }
}

function saveSoundSetting(): void {
  try {
    window.localStorage.setItem('hilo.tv.sound', soundOn ? '1' : '0');
  } catch (e) { /* ignore */ }
}

function unlockAudio(): void {
  audioUnlocked = true;
  if (!soundOn) return;
  ensureAudio();
}

function ensureAudio(): any {
  if (audioCtx) {
    if (audioCtx.state === 'suspended') {
      try { audioCtx.resume(); } catch (e) { /* ignore */ }
    }
    return audioCtx;
  }
  const AC = (window as any).AudioContext || (window as any).webkitAudioContext;
  if (!AC) return null;
  try {
    audioCtx = new AC();
  } catch (e) {
    audioCtx = null;
  }
  return audioCtx;
}

function tone(ctx: any, freq: number, startAt: number, dur: number, type: string, vol: number): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, startAt);
  gain.gain.setValueAtTime(0.0001, startAt);
  gain.gain.exponentialRampToValueAtTime(vol, startAt + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, startAt + dur);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(startAt);
  osc.stop(startAt + dur + 0.03);
}

function playSfx(kind: string): void {
  if (!soundOn || !audioUnlocked) return;
  const ctx = ensureAudio();
  if (!ctx) return;
  try {
    const t = ctx.currentTime + 0.01;
    if (kind === 'click') {
      tone(ctx, 520, t, 0.05, 'sine', 0.03);
    } else if (kind === 'flip') {
      tone(ctx, 660, t, 0.07, 'triangle', 0.035);
      tone(ctx, 430, t + 0.045, 0.07, 'triangle', 0.028);
    } else if (kind === 'place') {
      tone(ctx, 190, t, 0.1, 'sine', 0.055);
      tone(ctx, 118, t + 0.012, 0.12, 'sine', 0.045);
    } else if (kind === 'draw') {
      tone(ctx, 330, t, 0.05, 'triangle', 0.03);
      tone(ctx, 420, t + 0.05, 0.06, 'triangle', 0.03);
    } else if (kind === 'take') {
      tone(ctx, 480, t, 0.055, 'triangle', 0.032);
      tone(ctx, 610, t + 0.05, 0.06, 'triangle', 0.03);
    } else if (kind === 'hilo') {
      tone(ctx, 523.25, t, 0.12, 'triangle', 0.045);
      tone(ctx, 659.25, t + 0.085, 0.12, 'triangle', 0.045);
      tone(ctx, 783.99, t + 0.17, 0.16, 'triangle', 0.05);
    } else if (kind === 'chime') {
      tone(ctx, 392, t, 0.13, 'sine', 0.04);
      tone(ctx, 523.25, t + 0.1, 0.13, 'sine', 0.04);
      tone(ctx, 659.25, t + 0.2, 0.2, 'sine', 0.045);
    } else if (kind === 'win') {
      tone(ctx, 392, t, 0.16, 'triangle', 0.045);
      tone(ctx, 493.88, t + 0.11, 0.16, 'triangle', 0.045);
      tone(ctx, 587.33, t + 0.22, 0.16, 'triangle', 0.05);
      tone(ctx, 783.99, t + 0.33, 0.34, 'triangle', 0.055);
    } else if (kind === 'warn') {
      tone(ctx, 220, t, 0.1, 'sine', 0.035);
      tone(ctx, 185, t + 0.09, 0.12, 'sine', 0.035);
    }
  } catch (e) { /* audio is optional */ }
}

function updateSoundButton(): void {
  soundBtn.innerHTML = iconSvg(soundOn ? 'soundOn' : 'soundOff');
  soundBtn.setAttribute('aria-label', soundOn ? 'Ton aus' : 'Ton an');
  soundBtn.setAttribute('title', soundOn ? 'Ton aus' : 'Ton an');
}

function updateFullscreenButton(): void {
  const on = !!(document.fullscreenElement || (document as any).webkitFullscreenElement);
  fsBtn.innerHTML = iconSvg(on ? 'expandOff' : 'fullscreen');
  fsBtn.setAttribute('aria-label', on ? 'Vollbild beenden' : 'Vollbild');
}

function toggleFullscreen(): void {
  const doc: any = document;
  const rootEl: any = document.documentElement;
  const active = doc.fullscreenElement || doc.webkitFullscreenElement;
  try {
    if (!active) {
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

// ---------------------------------------------------------------------------
// Toast and banner
// ---------------------------------------------------------------------------

function showToast(message: string): void {
  toastEl.textContent = message;
  toastEl.classList.add('is-visible');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(function () {
    toastEl.classList.remove('is-visible');
  }, 2600);
}

function showBanner(title: string, sub?: string): void {
  bannerEl.innerHTML =
    '<div class="banner-title">' + esc(title) + '</div>' +
    (sub ? '<div class="banner-sub">' + esc(sub) + '</div>' : '');
  bannerEl.classList.add('is-visible');
  if (bannerTimer) clearTimeout(bannerTimer);
  bannerTimer = setTimeout(function () {
    bannerEl.classList.remove('is-visible');
  }, 1900);
}

function hideBanner(): void {
  bannerEl.classList.remove('is-visible');
  if (bannerTimer) {
    clearTimeout(bannerTimer);
    bannerTimer = null;
  }
}

// ---------------------------------------------------------------------------
// Lobby rendering
// ---------------------------------------------------------------------------

function renderLobby(v: GameView, newEvents: GameEvent[]): void {
  const joinedNow: { [id: string]: boolean } = {};
  let i = 0;
  for (i = 0; i < newEvents.length; i++) {
    if (newEvents[i].type === 'join' && newEvents[i].playerId) joinedNow[newEvents[i].playerId as string] = true;
  }
  const sig = v.players.map(function (p) { return p.id + ':' + p.name + ':' + (p.connected ? '1' : '0'); }).join('|');
  if (sig !== rosterSig) {
    rosterSig = sig;
    let html = '';
    let slot = 0;
    for (slot = 0; slot < 6; slot++) {
      const p = slot < v.players.length ? v.players[slot] : null;
      if (!p) {
        html +=
          '<div class="roster-seat is-empty">' +
          '<span class="seat-num">' + String(slot + 1) + '</span>' +
          '<div class="roster-info"><div class="roster-name">Frei</div></div>' +
          '</div>';
      } else {
        const offline = !p.connected;
        const cls = 'roster-seat is-filled' + (offline ? ' is-offline' : '') + (joinedNow[p.id] ? ' is-enter' : '');
        html +=
          '<div class="' + cls + '" data-roster-player="' + esc(p.id) + '">' +
          '<span class="seat-num">' + String(slot + 1) + '</span>' +
          '<div class="roster-info">' +
          '<div class="roster-name">' + esc(p.name) + '</div>' +
          '<div class="roster-state">' + (offline ? 'Offline' : 'Bereit') + '</div>' +
          '</div>' +
          (offline ? '<button class="roster-remove" type="button" data-host="remove-player" data-player="' + esc(p.id) + '">Entfernen</button>' : '') +
          '</div>';
      }
    }
    rosterEl.innerHTML = html;
  }

  setText(rosterCount, String(v.players.length) + ' / 6');

  startBtn.disabled = !v.canStart;
  if (v.canStart) setText(startBtnLabel, 'Spiel starten');
  else if (v.players.length < 2) setText(startBtnLabel, 'Warte auf Mitspieler');
  else setText(startBtnLabel, 'Warte auf Verbindung');
}

// ---------------------------------------------------------------------------
// Game table: build and sync
// ---------------------------------------------------------------------------

function buildSeat(p: PlayerView, layout: LayoutDef, dims: SeatDims, pos: { x: number; y: number }): SeatRefs {
  const el = document.createElement('div');
  el.className = 'seat' + (layout.fs < 6.5 ? ' is-compact' : '');
  el.setAttribute('data-player-id', p.id);
  el.style.left = String(pos.x) + 'px';
  el.style.top = String(pos.y) + 'px';
  el.style.width = String(dims.w) + 'px';
  el.style.height = String(dims.h) + 'px';

  let cellsHtml = '';
  let i = 0;
  for (i = 0; i < 9; i++) {
    const cell = p.grid[i];
    if (!cell || cell.state === 'empty') {
      cellsHtml += '<div class="cell is-empty" data-cell="' + String(i) + '"></div>';
    } else if (cell.state === 'open' && cell.card) {
      cellsHtml +=
        '<div class="cell" data-cell="' + String(i) + '">' +
        '<div class="card is-faceup">' + cardInnerHtml(cell.card) + '</div>' +
        '</div>';
    } else {
      cellsHtml +=
        '<div class="cell" data-cell="' + String(i) + '">' +
        '<div class="card">' + cardInnerHtml(null) + '</div>' +
        '</div>';
    }
  }

  el.innerHTML =
    '<div class="seat-head" style="height:' + String(layout.header) + 'px">' +
    '<div class="seat-who">' +
    '<span class="seat-name"></span>' +
    '<span class="seat-role"></span>' +
    '</div>' +
    '<div class="seat-score"><span class="seat-total">' + esc(String(p.total)) + '</span><span class="seat-unit">Pkt.</span></div>' +
    '</div>' +
    '<div class="seat-grid" style="font-size:' + String(layout.fs) + 'px">' + cellsHtml + '</div>';

  seatsLayer.appendChild(el);

  const cellRefs: CellRefs[] = [];
  for (i = 0; i < 9; i++) {
    const cellRoot = el.querySelector('[data-cell="' + String(i) + '"]') as HTMLElement;
    const cell = p.grid[i];
    const cardEl = cellRoot.querySelector('.card') as HTMLElement | null;
    cellRefs.push({
      root: cellRoot,
      cardEl: cardEl,
      state: cell && cell.state ? cell.state : 'empty',
      cardId: cell && cell.state === 'open' && cell.card ? cell.card.id : null,
    });
  }

  return {
    root: el,
    roleEl: el.querySelector('.seat-role') as HTMLElement,
    nameEl: el.querySelector('.seat-name') as HTMLElement,
    totalEl: el.querySelector('.seat-total') as HTMLElement,
    cells: cellRefs,
    lastTotal: p.total,
  };
}

function rebuildTable(v: GameView, animateDeal: boolean): void {
  seatsLayer.innerHTML = '';
  seatEls = {};
  const layout = getLayout(v.players.length);
  const dims = seatDims(layout);
  let i = 0;
  for (i = 0; i < v.players.length; i++) {
    const p = v.players[i];
    const pos = layout.positions[i] || layout.positions[layout.positions.length - 1];
    seatEls[p.id] = buildSeat(p, layout, dims, pos);
  }
  rebuildPool(v);
  tablePlayerKey = v.players.map(function (p) { return p.id + ':' + p.seat; }).join('|');
  tableBuilt = true;

  if (animateDeal && motionOk()) {
    const cards = seatsLayer.querySelectorAll('.cell .card');
    let k = 0;
    for (k = 0; k < cards.length; k++) {
      const cardEl = cards[k] as HTMLElement;
      cardEl.classList.add('is-dealing');
      cardEl.style.animationDelay = String(Math.min(k * 16, 720)) + 'ms';
    }
    setTimeout(function () {
      let j = 0;
      for (j = 0; j < cards.length; j++) {
        const cardEl = cards[j] as HTMLElement;
        cardEl.classList.remove('is-dealing');
        cardEl.style.animationDelay = '';
      }
    }, 2300);
  }
}

function rebuildPool(v: GameView): void {
  drawStack.innerHTML =
    '<div class="pile-under pile-under-2"></div>' +
    '<div class="pile-under pile-under-1"></div>' +
    '<div class="card pile-top">' + cardInnerHtml(null) + '</div>';
  const drawTop = drawStack.querySelector('.pile-top') as HTMLElement;

  discardStack.innerHTML =
    '<div class="pile-under pile-under-2"></div>' +
    '<div class="pile-under pile-under-1"></div>' +
    '<div class="card pile-top is-faceup"></div>';
  const discardTop = discardStack.querySelector('.pile-top') as HTMLElement;

  poolRefs = {
    drawTop: drawTop,
    drawCount: v.drawCount,
    discardTop: discardTop,
    discardTopId: null,
    discardCount: v.discardCount,
    centerKey: '',
    pendingCardRect: null,
  };
  syncPool(v, true);
}

interface CellTiming {
  flip?: number;
  swap?: number;
}

type TimingMap = { [playerId: string]: { [cell: number]: CellTiming } };

/** Derives slow, card-like reveal and swap beats from the incoming events. */
function buildCellTimings(events: GameEvent[]): TimingMap {
  const map: TimingMap = {};
  let revealOffset = 0;
  let i = 0;
  for (i = 0; i < events.length; i++) {
    const ev = events[i];
    const pid = ev.playerId || '';
    if (ev.type === 'initialReveal' && ev.cells && ev.cells.length > 0) {
      if (!map[pid]) map[pid] = {};
      let k = 0;
      for (k = 0; k < ev.cells.length; k++) {
        const idx = ev.cells[k];
        if (!map[pid][idx]) map[pid][idx] = {};
        map[pid][idx].flip = 280 + revealOffset + k * 500;
      }
      revealOffset += ev.cells.length * 500;
    } else if (ev.type === 'discardReveal' && ev.cells && ev.cells.length > 0) {
      if (!map[pid]) map[pid] = {};
      const idx2 = ev.cells[0];
      if (!map[pid][idx2]) map[pid][idx2] = {};
      map[pid][idx2].flip = 700;
    } else if (ev.type === 'swap' && ev.cells && ev.cells.length > 0) {
      if (!map[pid]) map[pid] = {};
      const idx3 = ev.cells[0];
      if (!map[pid][idx3]) map[pid][idx3] = {};
      map[pid][idx3].swap = 700;
    }
  }
  return map;
}

function syncCell(ref: CellRefs, cell: CellView | undefined, initial: boolean, timing?: CellTiming): void {
  const state = cell && cell.state ? cell.state : 'empty';
  if (state === 'empty') {
    if (ref.state !== 'empty') {
      ref.root.classList.add('is-empty');
      const fading = ref.cardEl;
      if (fading) {
        setTimeout(function () {
          if (ref.cardEl === fading && ref.state === 'empty') fading.classList.add('is-cleared');
        }, 560);
      }
    } else if (initial) {
      ref.root.classList.add('is-empty');
    }
    ref.state = 'empty';
    ref.cardId = null;
    return;
  }

  const cardObj: Card | null = cell && cell.card ? cell.card : null;
  const cardId = state === 'open' && cardObj ? cardObj.id : null;
  ref.root.classList.remove('is-empty');

  if (!ref.cardEl) {
    ref.root.innerHTML = '<div class="card">' + cardInnerHtml(cardObj) + '</div>';
    const newCard = ref.root.querySelector('.card') as HTMLElement;
    ref.cardEl = newCard;
    if (state === 'open') newCard.classList.add('is-faceup');
    ref.state = state;
    ref.cardId = cardId;
    return;
  }

  const cardEl = ref.cardEl;
  cardEl.classList.remove('is-cleared');

  if (state === 'open' && cardObj) {
    if (ref.state === 'hidden') {
      // Reveal in place: swap in the front face and let the slow 3D flip run.
      const flipDelay = timing && timing.flip ? timing.flip : 0;
      cardEl.innerHTML = cardInnerHtml(cardObj);
      cardEl.style.setProperty('--flip-delay', String(flipDelay) + 'ms');
      cardEl.style.setProperty('--reveal-delay', String(flipDelay) + 'ms');
      forceReflow(cardEl);
      cardEl.classList.add('is-faceup');
      if (!initial) {
        cardEl.classList.remove('is-revealed');
        forceReflow(cardEl);
        cardEl.classList.add('is-revealed');
        (function (el: HTMLElement) {
          setTimeout(function () {
            el.classList.remove('is-revealed');
            el.style.removeProperty('--reveal-delay');
            el.style.removeProperty('--flip-delay');
          }, flipDelay + 1300);
        })(cardEl);
      } else {
        cardEl.style.removeProperty('--flip-delay');
        cardEl.style.removeProperty('--reveal-delay');
      }
    } else if (cardId !== ref.cardId) {
      // A different card landed on this cell (swap).
      cardEl.innerHTML = cardInnerHtml(cardObj);
      cardEl.classList.add('is-faceup');
      if (!initial) {
        const swapDelay = timing && timing.swap ? timing.swap : 0;
        cardEl.style.setProperty('--swap-delay', String(swapDelay) + 'ms');
        cardEl.classList.remove('is-swapping');
        forceReflow(cardEl);
        cardEl.classList.add('is-swapping');
        (function (el: HTMLElement) {
          setTimeout(function () {
            el.classList.remove('is-swapping');
            el.style.removeProperty('--swap-delay');
          }, swapDelay + 620);
        })(cardEl);
      }
    }
  } else if (state === 'hidden' && ref.state !== 'hidden') {
    cardEl.innerHTML = cardInnerHtml(null);
    cardEl.classList.remove('is-faceup');
    cardEl.style.removeProperty('--flip-delay');
    cardEl.style.removeProperty('--reveal-delay');
    cardEl.style.removeProperty('--swap-delay');
  }
  ref.state = state;
  ref.cardId = cardId;
}

function syncSeat(p: PlayerView, refs: SeatRefs, v: GameView, initial: boolean, timings?: { [cell: number]: CellTiming }): void {
  if (refs.nameEl.textContent !== p.name) refs.nameEl.textContent = p.name;

  const active =
    (v.phase === 'playing' && p.isCurrent) ||
    (v.phase === 'reveal2' && p.connected && p.initialRevealed < 2);
  if (active) refs.root.classList.add('is-active');
  else refs.root.classList.remove('is-active');
  if (!p.connected) refs.root.classList.add('is-offline');
  else refs.root.classList.remove('is-offline');

  let role = '';
  let roleCls = '';
  if (!p.connected) {
    role = 'Offline';
    roleCls = 'is-warn';
  } else if (v.phase === 'reveal2') {
    if (p.initialRevealed < 2) {
      role = 'Deckt auf';
      roleCls = 'is-live';
    }
  } else if (v.phase === 'playing') {
    if (p.isCurrent) {
      role = v.finishing ? 'Letzter Zug' : 'Am Zug';
      roleCls = 'is-live';
    } else if (p.isEnder) {
      role = 'Rundenende';
      roleCls = 'is-warn';
    }
  }
  refs.roleEl.textContent = role;
  refs.roleEl.className = 'seat-role' + (role ? ' has-text' : '') + (roleCls ? ' ' + roleCls : '');

  if (refs.lastTotal !== p.total) {
    refs.totalEl.textContent = String(p.total);
    refs.lastTotal = p.total;
    if (!initial && motionOk()) {
      refs.totalEl.classList.remove('is-bumped');
      forceReflow(refs.totalEl);
      refs.totalEl.classList.add('is-bumped');
      setTimeout(function () { refs.totalEl.classList.remove('is-bumped'); }, 460);
    }
  }

  let i = 0;
  for (i = 0; i < 9; i++) {
    syncCell(refs.cells[i], p.grid[i], initial, timings ? timings[i] : undefined);
  }
}

function syncPool(v: GameView, initial: boolean): void {
  if (!poolRefs) return;

  const prevCenterKey = poolRefs.centerKey;
  let oldPendingRect: RectBox | null = null;
  if (prevCenterKey.indexOf('pending|') === 0) {
    const oldCardEl = poolCenter.querySelector('.card') as HTMLElement | null;
    oldPendingRect = oldCardEl ? rectInGame(oldCardEl) : null;
  }

  if (poolRefs.drawCount !== v.drawCount || initial) {
    drawCountEl.textContent = String(v.drawCount);
    if (poolRefs.drawCount !== v.drawCount && !initial) {
      drawPile.classList.remove('is-bumped');
      forceReflow(drawPile);
      drawPile.classList.add('is-bumped');
      setTimeout(function () { drawPile.classList.remove('is-bumped'); }, 640);
    }
    poolRefs.drawCount = v.drawCount;
  }

  if (poolRefs.discardCount !== v.discardCount || initial) {
    poolRefs.discardCount = v.discardCount;
    discardCountEl.textContent = String(v.discardCount);
  }

  const top = v.discardTop;
  const topId = top ? top.id : null;
  if (topId !== poolRefs.discardTopId) {
    poolRefs.discardTopId = topId;
    const el = poolRefs.discardTop;
    if (top) {
      el.innerHTML = cardInnerHtml(top);
      el.classList.add('is-faceup');
      el.classList.remove('is-cleared');
      if (!initial) {
        el.classList.remove('is-placed');
        forceReflow(el);
        el.classList.add('is-placed');
        setTimeout(function () { el.classList.remove('is-placed'); }, 820);
      }
    } else {
      el.innerHTML = '';
      el.classList.remove('is-faceup');
    }
  }

  const pending = v.pending;
  let centerKey = '';
  let centerHtml = '';
  if (pending) {
    const name = playerName(v, pending.playerId);
    const showCard = pending.card ? pending.card : null;
    centerKey = 'pending|' + pending.playerId + '|' + pending.source + '|' + (showCard ? showCard.id : 'back');
    centerHtml =
      '<div class="card' + (showCard ? ' is-faceup' : '') + '">' + cardInnerHtml(showCard) + '</div>' +
      '<div class="pool-center-text">' + esc(name) + (pending.source === 'draw' ? ' zieht' : ' nimmt von der Ablage') + '</div>';
  } else {
    let label = '';
    if (v.phase === 'reveal2') label = 'Startkarten';
    else if (v.phase === 'roundEnd') label = 'Gewertet';
    else if (v.phase === 'gameOver') label = 'Beendet';
    centerKey = 'idle|' + v.phase + '|' + (v.currentPlayerId || '') + '|' + label;
    centerHtml = label ? '<div class="pool-idle-label">' + esc(label) + '</div>' : '';
  }
  if (centerKey !== prevCenterKey) {
    poolRefs.centerKey = centerKey;
    if (pending) poolCenter.classList.add('is-pending');
    else poolCenter.classList.remove('is-pending');
    poolCenter.innerHTML = centerHtml;
    if (pending) {
      const cardEl = poolCenter.querySelector('.card') as HTMLElement | null;
      const from = rectInGame(pending.source === 'discard' ? poolRefs.discardTop : poolRefs.drawTop);
      const to = cardEl ? rectInGame(cardEl) : null;
      poolRefs.pendingCardRect = to || oldPendingRect;
      if (cardEl && from && to) {
        animateFlight(cardEl, from, to, { duration: 780, arc: -84, rot: pending.source === 'discard' ? 6 : -8 });
      }
      if (!initial) pulsePile(pending.source === 'discard' ? discardPile : drawPile, 'is-pulled', 860, 0);
    } else {
      poolRefs.pendingCardRect = oldPendingRect || poolRefs.pendingCardRect;
    }
  }
}

function hasHiloEvent(events: GameEvent[]): boolean {
  let i = 0;
  for (i = 0; i < events.length; i++) {
    if (events[i].type === 'hilo') return true;
  }
  return false;
}

function hasRoundStartEvent(events: GameEvent[]): boolean {
  let i = 0;
  for (i = 0; i < events.length; i++) {
    const t = events[i].type;
    if (t === 'start' || t === 'nextRound' || t === 'newGame') return true;
  }
  return false;
}

function ensureTable(v: GameView, newEvents: GameEvent[]): void {
  const key = v.players.map(function (p) { return p.id + ':' + p.seat; }).join('|');
  const roundStart = hasRoundStartEvent(newEvents);
  const needsRebuild = !tableBuilt || tablePlayerKey !== key || roundStart;
  if (needsRebuild) {
    rebuildTable(v, roundStart);
  }
}

function syncTable(v: GameView, newEvents: GameEvent[]): void {
  const timings = buildCellTimings(newEvents);
  let i = 0;
  for (i = 0; i < v.players.length; i++) {
    const p = v.players[i];
    const refs = seatEls[p.id];
    if (refs) syncSeat(p, refs, v, false, timings[p.id]);
  }
  syncPool(v, false);
}

// ---------------------------------------------------------------------------
// Card motion (transform and opacity only; Web Animations API with fallback)
// ---------------------------------------------------------------------------

interface RectBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

function rectInGame(el: HTMLElement | null): RectBox | null {
  if (!el) return null;
  const r = el.getBoundingClientRect();
  const base = gameScreen.getBoundingClientRect();
  const s = stageScale || 1;
  return {
    x: (r.left - base.left) / s,
    y: (r.top - base.top) / s,
    w: r.width / s,
    h: r.height / s,
  };
}

function animateFlight(el: HTMLElement, from: RectBox, to: RectBox, opts: { duration?: number; delay?: number; arc?: number; rot?: number }): void {
  if (!motionOk() || !el || !(el as any).animate) return;
  const dx = from.x + from.w / 2 - (to.x + to.w / 2);
  const dy = from.y + from.h / 2 - (to.y + to.h / 2);
  const arc = opts.arc !== undefined ? opts.arc : -70;
  const rot = opts.rot || 0;
  const startScale = Math.max(0.35, Math.min(2.1, from.w / Math.max(to.w, 1)));
  const midScale = startScale + (1 - startScale) * 0.55 + 0.045;
  const kf = [
    { transform: 'translate(' + dx + 'px,' + dy + 'px) rotate(' + rot + 'deg) scale(' + startScale.toFixed(3) + ')', opacity: 0.86 },
    { transform: 'translate(' + (dx * 0.46) + 'px,' + (dy * 0.46 + arc) + 'px) rotate(' + (rot * 0.42) + 'deg) scale(' + midScale.toFixed(3) + ')', opacity: 1, offset: 0.52 },
    { transform: 'translate(0px,0px) rotate(0deg) scale(1)', opacity: 1 },
  ];
  (el as any).animate(kf, {
    duration: opts.duration || 700,
    delay: opts.delay || 0,
    easing: EASE,
    fill: 'none',
  });
}

function spawnGhost(card: Card | null, from: RectBox, to: RectBox, opts: { delay?: number; duration?: number; rot?: number; spin?: number; faceUp?: boolean; flip?: boolean; arc?: number }): void {
  if (!motionOk() || !from || !to) return;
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
  const endX = to.x;
  const endY = to.y;
  const midX = startX + (endX - startX) * 0.5;
  const midY = startY + (endY - startY) * 0.5 + (opts.arc !== undefined ? opts.arc : -86);
  const rot = opts.rot || 0;
  const spin = opts.spin || 0;
  const delay = opts.delay || 0;
  const duration = opts.duration || 760;
  const startScale = Math.max(0.35, Math.min(2.2, from.w / Math.max(to.w, 1)));
  const midScale = startScale + (1 - startScale) * 0.55 + 0.04;

  const remove = function (): void {
    if (wrap.parentNode) wrap.parentNode.removeChild(wrap);
  };
  if (!(wrap as any).animate) {
    remove();
    return;
  }
  const kf = [
    { transform: 'translate(' + startX + 'px,' + startY + 'px) rotate(' + rot + 'deg) scale(' + startScale.toFixed(3) + ')', opacity: 0.88 },
    { transform: 'translate(' + midX + 'px,' + midY + 'px) rotate(' + (rot + spin * 0.45) + 'deg) scale(' + midScale.toFixed(3) + ')', opacity: 1, offset: 0.52 },
    { transform: 'translate(' + endX + 'px,' + endY + 'px) rotate(' + (rot + spin) + 'deg) scale(1)', opacity: 1 },
  ];
  if (flip) {
    const inner = wrap.querySelector('.card-inner') as HTMLElement | null;
    const cardEl = wrap.querySelector('.card') as HTMLElement | null;
    if (inner && (inner as any).animate) {
      (inner as any).animate(
        [{ transform: 'rotateY(0deg)' }, { transform: 'rotateY(180deg)' }],
        {
          duration: Math.round(duration * 0.62),
          delay: delay + Math.round(duration * 0.12),
          easing: EASE,
          fill: 'both',
        }
      );
    } else if (cardEl) {
      cardEl.classList.add('is-faceup');
    }
  }
  const anim = (wrap as any).animate(kf, { duration: duration, delay: delay, easing: EASE, fill: 'both' });
  if (anim && anim.finished && anim.finished.then) anim.finished.then(remove, remove);
  else setTimeout(remove, delay + duration + 100);
}

function pulsePile(pileEl: HTMLElement, cls: string, ms: number, delayMs?: number): void {
  if (!motionOk() || !pileEl) return;
  const delay = delayMs || 0;
  pileEl.classList.remove(cls);
  if (delay > 0) pileEl.style.setProperty('--pile-delay', String(delay) + 'ms');
  else pileEl.style.removeProperty('--pile-delay');
  forceReflow(pileEl);
  pileEl.classList.add(cls);
  setTimeout(function () {
    pileEl.classList.remove(cls);
    pileEl.style.removeProperty('--pile-delay');
  }, ms + delay + 90);
}

function runActionAnimations(events: GameEvent[]): void {
  if (!tableBuilt || !motionOk()) return;
  let i = 0;
  for (i = 0; i < events.length; i++) {
    const ev = events[i];
    const pid = ev.playerId || '';
    const refs = seatEls[pid];
    if (!refs) continue;

    if (ev.type === 'swap' && ev.cells && ev.cells.length > 0) {
      const cellRef = refs.cells[ev.cells[0]];
      const cardEl = cellRef ? cellRef.cardEl : null;
      const from = poolRefs && poolRefs.pendingCardRect ? poolRefs.pendingCardRect : rectInGame(poolCenter);
      const to = cardEl ? rectInGame(cardEl) : null;
      if (cardEl && from && to) {
        cardEl.classList.remove('is-swapping');
        animateFlight(cardEl, from, to, { duration: 740, arc: -88, rot: -9 });
        const inner = cardEl.querySelector('.card-inner') as HTMLElement | null;
        if (inner && (inner as any).animate) {
          (inner as any).animate(
            [{ transform: 'rotateY(0deg)' }, { transform: 'rotateY(218deg)', offset: 0.72 }, { transform: 'rotateY(180deg)' }],
            { duration: 720, easing: EASE, fill: 'none' }
          );
        }
      }
      if (ev.replaced && poolRefs) {
        const fromCell = cellRef ? rectInGame(cellRef.root) : null;
        const toDiscard = rectInGame(poolRefs.discardTop);
        if (fromCell && toDiscard) {
          spawnGhost(ev.replaced, fromCell, toDiscard, {
            faceUp: true,
            flip: true,
            duration: 780,
            arc: -96,
            rot: -5,
            spin: 14,
            delay: 470,
          });
          pulsePile(discardPile, 'is-landed', 560, 470 + 700);
        }
      }
    } else if (ev.type === 'discardReveal') {
      if (ev.card && poolRefs) {
        const from = poolRefs.pendingCardRect || rectInGame(poolCenter);
        const to = rectInGame(poolRefs.discardTop);
        if (from && to) {
          spawnGhost(ev.card, from, to, {
            faceUp: true,
            flip: true,
            duration: 800,
            arc: -92,
            rot: -7,
            spin: 16,
            delay: 40,
          });
          pulsePile(discardPile, 'is-landed', 560, 40 + 720);
        }
      }
    } else if (ev.type === 'hilo' && ev.cells && ev.cells.length > 0) {
      refs.root.classList.remove('is-hilo');
      forceReflow(refs.root);
      refs.root.classList.add('is-hilo');
      setTimeout(function () { refs.root.classList.remove('is-hilo'); }, 1600);
      const to = poolRefs ? rectInGame(poolRefs.discardTop) : null;
      let lastLand = 0;
      let k = 0;
      for (k = 0; k < ev.cells.length; k++) {
        const cellRef = refs.cells[ev.cells[k]];
        const from = cellRef ? rectInGame(cellRef.cardEl || cellRef.root) : null;
        const card = ev.cards && ev.cards[k] ? ev.cards[k] : null;
        const delay = 130 + k * 130;
        if (from && to) {
          spawnGhost(card, from, to, {
            faceUp: !!card,
            duration: 800,
            arc: -118,
            rot: k % 2 === 0 ? -7 : 7,
            spin: k % 2 === 0 ? 26 : -26,
            delay: delay,
          });
        }
        lastLand = delay + 720;
      }
      if (to) pulsePile(discardPile, 'is-landed', 580, lastLand);
    }
  }
}

// ---------------------------------------------------------------------------
// Topbar, statusbar
// ---------------------------------------------------------------------------

function renderTopbar(v: GameView): void {
  if (v.phase === 'lobby') {
    topbarCenter.innerHTML = '';
  } else {
    topbarCenter.innerHTML = '<span>Runde ' + String(v.roundNumber) + '</span>';
  }
}

function defaultStatus(v: GameView): string {
  if (v.phase === 'lobby') return '';
  if (v.phase === 'reveal2') return 'Startkarten aufdecken';
  if (v.phase === 'playing') {
    const cur = findPlayer(v, v.currentPlayerId);
    if (!cur) return '';
    if (!cur.connected) return cur.name + ' offline';
    if (v.pending) {
      if (v.pending.source === 'draw') return cur.name + ' zieht';
      return cur.name + ' nimmt von der Ablage';
    }
    return cur.name + ' ist am Zug';
  }
  if (v.phase === 'roundEnd') return 'Runde ' + String(v.roundNumber) + ' gewertet';
  return 'Spiel beendet';
}

function eventStatus(ev: GameEvent, v: GameView): string {
  const name = ev.name || playerName(v, ev.playerId);
  if (ev.type === 'join') return (name || 'Ein Spieler') + ' setzt sich';
  if (ev.type === 'remove') return name + ' geht';
  if (ev.type === 'disconnect') return name + ' offline';
  if (ev.type === 'reconnect') return name + ' ist zurück';
  if (ev.type === 'start' || ev.type === 'nextRound') return 'Runde ' + String(v.roundNumber);
  if (ev.type === 'newGame') return 'Neues Spiel';
  if (ev.type === 'initialReveal') return '';
  if (ev.type === 'playStart') return name + ' beginnt';
  if (ev.type === 'draw') return name + ' zieht';
  if (ev.type === 'takeDiscard') return name + ' nimmt ' + (ev.card ? cardName(ev.card) : 'von der Ablage');
  if (ev.type === 'swap') return name + ' tauscht';
  if (ev.type === 'discardReveal') return name + ' deckt auf';
  if (ev.type === 'hilo') {
    const n = ev.cards ? ev.cards.length : (ev.cells ? ev.cells.length : 3);
    return 'HILO · ' + name + ' räumt ' + String(n) + ' ab';
  }
  if (ev.type === 'roundEnd') return 'Runde ' + String(v.roundNumber) + ' gewertet';
  if (ev.type === 'auto') return 'Offline-Zug für ' + name;
  return '';
}

function renderStatusbar(v: GameView, newEvents: GameEvent[]): void {
  let text = defaultStatus(v);
  let i = 0;
  for (i = 0; i < newEvents.length; i++) {
    const st = eventStatus(newEvents[i], v);
    if (st) text = st;
  }
  if (text !== statusSig) {
    statusSig = text;
    statusTextEl.textContent = text;
  }

  const urlHtml = iconSvg('qr') + '<span>Code</span><b>' + esc(v.roomCode) + '</b>';
  if (statusUrlBtn.innerHTML !== urlHtml) statusUrlBtn.innerHTML = urlHtml;
  statusUrlBtn.setAttribute('aria-label', 'Beitritt anzeigen: Code ' + v.roomCode);

  let actionLabel = '';
  let actionHost = '';
  let primaryLabel = '';
  let primaryHost = '';
  let primaryPlayer = '';

  const resultVisible = (v.phase === 'roundEnd' || v.phase === 'gameOver') && resultKey(v) !== resultDismissedKey;
  if ((v.phase === 'roundEnd' || v.phase === 'gameOver') && !resultVisible) {
    actionLabel = 'Wertung anzeigen';
    actionHost = 'show-result';
    primaryLabel = v.phase === 'roundEnd' ? 'Nächste Runde' : 'Neues Spiel';
    primaryHost = v.phase === 'roundEnd' ? 'next-round' : 'new-game';
  } else if (v.phase === 'reveal2') {
    let j = 0;
    for (j = 0; j < v.players.length; j++) {
      const p = v.players[j];
      if (!p.connected && p.initialRevealed < 2) {
        primaryLabel = 'Für ' + p.name + ' aufdecken';
        primaryHost = 'auto-reveal';
        primaryPlayer = p.id;
        break;
      }
    }
  } else if (v.phase === 'playing' && v.currentPlayerId) {
    const cur = findPlayer(v, v.currentPlayerId);
    if (cur && !cur.connected) {
      primaryLabel = 'Zug für ' + cur.name;
      primaryHost = 'auto-play';
    }
  }

  if (actionLabel) {
    statusActionBtn.textContent = actionLabel;
    statusActionBtn.setAttribute('data-host', actionHost);
    showEl(statusActionBtn, true);
  } else {
    showEl(statusActionBtn, false);
  }
  if (primaryLabel) {
    statusPrimaryBtn.textContent = primaryLabel;
    statusPrimaryBtn.setAttribute('data-host', primaryHost);
    if (primaryPlayer) statusPrimaryBtn.setAttribute('data-player', primaryPlayer);
    else statusPrimaryBtn.removeAttribute('data-player');
    showEl(statusPrimaryBtn, true);
  } else {
    showEl(statusPrimaryBtn, false);
  }
}

// ---------------------------------------------------------------------------
// Join overlay
// ---------------------------------------------------------------------------

function renderJoinOverlay(): void {
  joinOverlay.innerHTML =
    '<div class="join-modal">' +
    '<button class="overlay-close" type="button" data-host="close-join" aria-label="Beitritt schließen">' + iconSvg('x') + '</button>' +
    '<div class="join-ticket join-overlay-ticket">' + ticketInnerHtml() + '</div>' +
    '</div>';
}

function openJoinOverlay(): void {
  if (!roomCode) return;
  joinOverlayOpen = true;
  renderJoinOverlay();
  showEl(joinOverlay, true);
  const closeBtn = joinOverlay.querySelector('[data-host="close-join"]') as HTMLElement | null;
  if (closeBtn) closeBtn.focus();
}

function closeJoinOverlay(): void {
  joinOverlayOpen = false;
  showEl(joinOverlay, false);
}

// ---------------------------------------------------------------------------
// Result overlay
// ---------------------------------------------------------------------------

function resultKey(v: GameView): string {
  return v.phase + ':' + String(v.roundNumber);
}

function buildRoundResultHtml(v: GameView): string {
  const res = v.roundResult as RoundResult;
  let rows = '';
  let i = 0;
  for (i = 0; i < res.results.length; i++) {
    const r = res.results[i];
    const p = findPlayer(v, r.playerId);
    const isEnder = r.playerId === res.enderId;
    const ptsCls = 'result-points' + (r.doubled ? ' is-doubled' : '') + (r.points < 0 ? ' is-neg' : '');
    rows +=
      '<tr class="' + (isEnder ? 'is-ender' : '') + '">' +
      '<td><div class="result-name">' + esc(p ? p.name : r.playerId) +
      (isEnder ? '<span class="tag">Rundenende</span>' : '') +
      (r.doubled ? '<span class="tag">×2</span>' : '') +
      '</div></td>' +
      '<td><div class="result-raw">' + esc(formatSigned(r.raw)) + '</div></td>' +
      '<td class="num"><span class="' + ptsCls + '">' + esc(formatSigned(r.points)) + '</span></td>' +
      '<td class="num"><span class="result-total">' + esc(String(res.totals[r.playerId])) + '</span></td>' +
      '</tr>';
  }
  return (
    '<div class="result-modal">' +
    '<div class="result-head"><div>' +
    '<div class="result-kicker">Rundenwertung</div>' +
    '<h2 class="result-title">Runde ' + String(res.roundNumber) + '</h2>' +
    '</div></div>' +
    '<table class="result-table">' +
    '<thead><tr><th>Spieler</th><th>Karten</th><th class="num">Runde</th><th class="num">Gesamt</th></tr></thead>' +
    '<tbody>' + rows + '</tbody>' +
    '</table>' +
    '<div class="result-actions">' +
    '<button class="btn btn-ghost btn-lg" type="button" data-host="peek-result">Tisch ansehen</button>' +
    '<button class="btn btn-primary btn-lg" type="button" data-host="next-round">Nächste Runde' + iconSvg('arrowRight', 'btn-arrow') + '</button>' +
    '</div>' +
    '</div>'
  );
}

function buildGameOverHtml(v: GameView): string {
  const res = v.roundResult as RoundResult;
  const winnerNames: string[] = [];
  let i = 0;
  for (i = 0; i < res.championIds.length; i++) winnerNames.push(playerName(v, res.championIds[i]));
  const title = esc(joinNames(winnerNames)) + (res.championIds.length > 1 ? ' gewinnen' : ' gewinnt');

  const sorted = v.players.slice().sort(function (a, b) {
    if (a.total !== b.total) return a.total - b.total;
    return a.seat - b.seat;
  });
  let standings = '';
  let rank = 1;
  for (i = 0; i < sorted.length; i++) {
    const p = sorted[i];
    if (i > 0 && p.total !== sorted[i - 1].total) rank = i + 1;
    const isWinner = res.championIds.indexOf(p.id) >= 0;
    standings +=
      '<div class="standing-row' + (isWinner ? ' is-winner' : '') + '">' +
      '<span class="standing-rank">' + String(rank) + '.</span>' +
      '<span class="standing-name">' + esc(p.name) + (isWinner ? iconSvg('crown') : '') + '</span>' +
      '<span class="standing-pts">' + esc(String(p.total)) + '</span><span class="standing-unit">Pkt.</span>' +
      '</div>';
  }

  const maxCols = 10;
  const startIdx = Math.max(0, v.history.length - maxCols);
  const rounds = v.history.slice(startIdx);
  let head = '<tr><th>Runde</th>';
  for (i = 0; i < rounds.length; i++) head += '<th>' + String(rounds[i].roundNumber) + '</th>';
  head += '<th>Gesamt</th></tr>';
  let body = '';
  for (i = 0; i < v.players.length; i++) {
    const p = v.players[i];
    body += '<tr><td>' + esc(p.name) + '</td>';
    let c = 0;
    for (c = 0; c < rounds.length; c++) {
      const rr = rounds[c];
      let found: RoundPlayerResult | null = null;
      let k = 0;
      for (k = 0; k < rr.results.length; k++) {
        if (rr.results[k].playerId === p.id) found = rr.results[k];
      }
      if (found) {
        body += '<td class="' + (found.doubled ? 'is-doubled' : '') + '">' + esc(formatSigned(found.points)) + '</td>';
      } else {
        body += '<td>–</td>';
      }
    }
    body += '<td>' + esc(String(res.totals[p.id])) + '</td></tr>';
  }

  const historyTitle = v.history.length > maxCols ? 'Letzte 10 Runden' : 'Runden';

  return (
    '<div class="result-modal is-gameover">' +
    '<div class="result-head"><div>' +
    '<div class="result-kicker">Spiel beendet</div>' +
    '<h2 class="result-title">' + iconSvg('crown') + '<span>' + title + '</span></h2>' +
    '</div></div>' +
    '<div class="gameover-cols">' +
    '<div class="standings">' + standings + '</div>' +
    '<div class="history-panel">' +
    '<h3 class="history-title">' + historyTitle + '</h3>' +
    '<div class="history-scroll"><table class="history-table"><thead>' + head + '</thead><tbody>' + body + '</tbody></table></div>' +
    '</div>' +
    '</div>' +
    '<div class="result-actions">' +
    '<button class="btn btn-ghost btn-lg" type="button" data-host="peek-result">Tisch ansehen</button>' +
    '<button class="btn btn-primary btn-lg" type="button" data-host="new-game">Neues Spiel' + iconSvg('arrowRight', 'btn-arrow') + '</button>' +
    '</div>' +
    '</div>'
  );
}

function focusFirstPrimary(container: HTMLElement): void {
  const primary = container.querySelector('.btn-primary') as HTMLElement | null;
  if (primary) {
    try { primary.focus(); } catch (e) { /* ignore */ }
  }
}

function showResultOverlay(v: GameView): void {
  if (!v.roundResult) return;
  resultDismissedKey = '';
  resultOverlay.innerHTML = v.phase === 'gameOver' ? buildGameOverHtml(v) : buildRoundResultHtml(v);
  showEl(resultOverlay, true);
  if (v.phase === 'gameOver') playSfx('win');
  focusFirstPrimary(resultOverlay);
  renderStatusbar(v, []);
}

function clearResultTimer(): void {
  if (resultShowTimer) {
    clearTimeout(resultShowTimer);
    resultShowTimer = null;
  }
}

function syncResultOverlay(v: GameView): void {
  if (v.phase === 'roundEnd' || v.phase === 'gameOver') {
    const key = resultKey(v);
    if (key !== currentResultKey) {
      currentResultKey = key;
      resultDismissedKey = '';
      clearResultTimer();
      const delay = motionOk() ? resultRevealDelay : 0;
      if (delay === 0) {
        showResultOverlay(v);
      } else {
        resultShowTimer = setTimeout(function () {
          resultShowTimer = null;
          if (!view || resultKey(view) !== key) return;
          showResultOverlay(view);
        }, delay);
      }
    } else if (key !== resultDismissedKey) {
      if (!resultShowTimer) showEl(resultOverlay, true);
    } else {
      showEl(resultOverlay, false);
    }
  } else {
    clearResultTimer();
    currentResultKey = '';
    resultDismissedKey = '';
    showEl(resultOverlay, false);
  }
}

function peekResult(): void {
  if (!view) return;
  resultDismissedKey = resultKey(view);
  showEl(resultOverlay, false);
  renderStatusbar(view, []);
  if (view.phase === 'gameOver' || view.phase === 'roundEnd') {
    if (!statusPrimaryBtn.hasAttribute('hidden')) {
      try { statusPrimaryBtn.focus(); } catch (e) { /* ignore */ }
    }
  }
}

function reopenResult(): void {
  if (!view || !view.roundResult) return;
  if (view.phase !== 'roundEnd' && view.phase !== 'gameOver') return;
  clearResultTimer();
  resultDismissedKey = '';
  showResultOverlay(view);
}

// ---------------------------------------------------------------------------
// Connection overlay
// ---------------------------------------------------------------------------

function renderConnectOverlay(): void {
  connectOverlay.innerHTML =
    '<div class="connect-card">' +
    brandMarkHtml() +
    '<h2 class="connect-title">Tisch wird vorbereitet</h2>' +
    '<p class="connect-sub">Verbinde …</p>' +
    '</div>';
}

function updateConnectOverlay(): void {
  const show = hostStatus !== 'ready' && !!view && view.phase === 'lobby' && view.players.length === 0;
  if (show) {
    if (connectOverlay.hasAttribute('hidden')) renderConnectOverlay();
    showEl(connectOverlay, true);
  } else {
    showEl(connectOverlay, false);
  }
}

// ---------------------------------------------------------------------------
// Event effects (banners, sounds)
// ---------------------------------------------------------------------------

function processEventEffects(v: GameView, newEvents: GameEvent[], isLobby: boolean): void {
  let i = 0;
  for (i = 0; i < newEvents.length; i++) {
    const ev = newEvents[i];
    const name = ev.name || playerName(v, ev.playerId);
    if (ev.type === 'start' || ev.type === 'nextRound' || ev.type === 'newGame') {
      if (!isLobby) {
        showBanner('Runde ' + String(v.roundNumber));
        playSfx('chime');
      }
    } else if (ev.type === 'playStart') {
      showBanner(name + ' beginnt');
      playSfx('chime');
    } else if (ev.type === 'initialReveal') {
      playSfx('flip');
    } else if (ev.type === 'draw') {
      playSfx('draw');
    } else if (ev.type === 'takeDiscard') {
      playSfx('take');
    } else if (ev.type === 'swap') {
      playSfx('place');
    } else if (ev.type === 'discardReveal') {
      playSfx('place');
    } else if (ev.type === 'hilo') {
      if (!ev.final) {
        const n = ev.cards ? ev.cards.length : (ev.cells ? ev.cells.length : 3);
        showBanner('HILO', name + ' räumt ' + String(n) + ' Karten ab');
        playSfx('hilo');
      }
    } else if (ev.type === 'auto') {
      showBanner('Offline-Zug', 'Für ' + name);
      playSfx('warn');
    } else if (ev.type === 'disconnect') {
      playSfx('warn');
    } else if (ev.type === 'join' || ev.type === 'reconnect' || ev.type === 'remove') {
      playSfx('click');
    } else if (ev.type === 'roundEnd') {
      playSfx('chime');
    }
  }
}

// ---------------------------------------------------------------------------
// Main view update
// ---------------------------------------------------------------------------

function applyView(next: GameView): void {
  const prev = view;
  view = next;

  let newEvents: GameEvent[] = [];
  if (next.eventSeq >= lastEventSeq) {
    let i = 0;
    for (i = 0; i < next.events.length; i++) {
      if (next.events[i].seq > lastEventSeq) newEvents.push(next.events[i]);
    }
  } else {
    newEvents = next.events.slice();
  }
  lastEventSeq = next.eventSeq;

  const isLobby = next.phase === 'lobby';
  showEl(lobbyScreen, isLobby);
  showEl(gameScreen, !isLobby);
  showEl(feltLogo, !isLobby);
  showEl(statusbarEl, !isLobby);
  showEl(joinChip, !isLobby);
  if (isLobby) {
    hideBanner();
    clearResultTimer();
    if (tableBuilt) {
      tableBuilt = false;
      tablePlayerKey = '';
      seatEls = {};
      poolRefs = null;
      seatsLayer.innerHTML = '';
      fxLayer.innerHTML = '';
    }
    currentResultKey = '';
    resultDismissedKey = '';
    showEl(resultOverlay, false);
    renderLobby(next, newEvents);
  } else {
    ensureTable(next, newEvents);
    syncTable(next, newEvents);
    runActionAnimations(newEvents);
    resultRevealDelay = hasHiloEvent(newEvents) ? 1750 : 950;
    syncResultOverlay(next);
  }
  renderTopbar(next);
  renderStatusbar(next, newEvents);
  processEventEffects(next, newEvents, isLobby);
  updateConnectOverlay();
  if (prev && prev.phase === 'lobby' && !isLobby) closeJoinOverlay();
  renderDebug();
}

// ---------------------------------------------------------------------------
// Host wiring
// ---------------------------------------------------------------------------

function initHost(): void {
  joinBase = readJoinBase();
  renderConnectOverlay();
  host = createHost(null, {
    onView: function (next: GameView): void {
      applyView(next);
    },
    onRoomCode: function (code: string): void {
      setRoomCode(code);
    },
    onStatus: function (status: HostStatus): void {
      const before = hostStatus;
      hostStatus = status;
      updateConnectOverlay();
      if (status === 'signaling-lost' && before === 'ready') {
        showToast('Vermittlungsserver getrennt. Bestehende Verbindungen laufen weiter.');
      }
    },
    onError: function (message: string): void {
      showToast(message);
      playSfx('warn');
    },
  });
  renderDebug();
}

function renderDebug(): void {
  (window as any).__HILO_TV__ = {
    getView: function () { return view; },
    getRoomCode: function () { return roomCode; },
    getHostStatus: function () { return hostStatus; },
    host: host,
    cardHtml: cardHtml,
  };
}

// ---------------------------------------------------------------------------
// Event listeners
// ---------------------------------------------------------------------------

function closestAttr(target: any, attr: string): HTMLElement | null {
  let node = target;
  while (node && node !== document) {
    if (node.getAttribute && node.hasAttribute && node.hasAttribute(attr)) return node as HTMLElement;
    node = node.parentNode;
  }
  return null;
}

function handleHostAction(hostAction: string, el: HTMLElement): void {
  if (!host) return;
  if (hostAction === 'start') {
    host.startGame();
  } else if (hostAction === 'next-round') {
    host.nextRound();
  } else if (hostAction === 'new-game') {
    host.newGame();
  } else if (hostAction === 'peek-result') {
    peekResult();
  } else if (hostAction === 'show-result') {
    reopenResult();
  } else if (hostAction === 'close-join') {
    closeJoinOverlay();
  } else if (hostAction === 'open-join') {
    openJoinOverlay();
  } else if (hostAction === 'remove-player') {
    host.removePlayer(el.getAttribute('data-player') || '');
  } else if (hostAction === 'auto-reveal') {
    host.autoRevealOffline(el.getAttribute('data-player') || '');
  } else if (hostAction === 'auto-play') {
    host.autoPlayOffline();
  }
}

function wireEvents(): void {
  document.addEventListener('click', function (e: any) {
    unlockAudio();
    const target = e.target;
    if (target === joinOverlay && joinOverlayOpen) {
      closeJoinOverlay();
      return;
    }
    const hostEl = closestAttr(target, 'data-host');
    if (hostEl) {
      playSfx('click');
      handleHostAction(hostEl.getAttribute('data-host') || '', hostEl);
      return;
    }
    const actionEl = closestAttr(target, 'data-action');
    if (actionEl) {
      const action = actionEl.getAttribute('data-action') || '';
      if (action === 'open-join') openJoinOverlay();
    }
  });

  startBtn.addEventListener('click', function () {
    unlockAudio();
    playSfx('click');
    if (host) host.startGame();
  });

  joinChip.addEventListener('click', function () {
    unlockAudio();
    playSfx('click');
    openJoinOverlay();
  });

  soundBtn.addEventListener('click', function () {
    unlockAudio();
    soundOn = !soundOn;
    saveSoundSetting();
    updateSoundButton();
    if (soundOn) playSfx('click');
  });

  fsBtn.addEventListener('click', function () {
    unlockAudio();
    toggleFullscreen();
  });

  document.addEventListener('fullscreenchange', updateFullscreenButton);
  document.addEventListener('webkitfullscreenchange', updateFullscreenButton);

  window.addEventListener('resize', scaleStage);
  window.addEventListener('orientationchange', scaleStage);

  document.addEventListener('keydown', function (e: KeyboardEvent) {
    unlockAudio();
    const key = e.key || '';
    if (key === 'Escape' || key === 'Esc' || key === 'BrowserBack') {
      if (joinOverlayOpen) {
        closeJoinOverlay();
        e.preventDefault();
      }
      return;
    }
    if (key === 'ArrowRight' || key === 'ArrowLeft' || key === 'ArrowDown' || key === 'ArrowUp') {
      // Simple remote-friendly focus cycle through visible buttons.
      const nodes = document.querySelectorAll('button');
      const visible: HTMLElement[] = [];
      let i = 0;
      for (i = 0; i < nodes.length; i++) {
        const b = nodes[i] as HTMLButtonElement;
        if (b.disabled) continue;
        if (b.hasAttribute('hidden')) continue;
        if (!b.offsetParent && getComputedStyle(b).position !== 'fixed') continue;
        visible.push(b);
      }
      if (visible.length === 0) return;
      const active = document.activeElement as HTMLElement;
      const idx = visible.indexOf(active);
      let nextIdx = 0;
      if (idx < 0) nextIdx = 0;
      else if (key === 'ArrowRight' || key === 'ArrowDown') nextIdx = (idx + 1) % visible.length;
      else nextIdx = (idx - 1 + visible.length) % visible.length;
      visible[nextIdx].focus();
      e.preventDefault();
    }
  });
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

function boot(): void {
  ensureCardSprite();
  loadSoundSetting();
  brandEl.innerHTML = brandMarkHtml();
  lobbyLogo.innerHTML = brandMarkHtml();
  feltLogo.innerHTML = feltLogoHtml();
  startBtnIcon.innerHTML = iconSvg('arrowRight');
  updateJoinChip();
  updateSoundButton();
  updateFullscreenButton();
  wireEvents();
  scaleStage();
  initHost();
}

boot();
