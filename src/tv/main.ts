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
  HiloDirection,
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
import { HostHandle, HostLinkInfo, HostStatus, createHost } from './host';
import { createSfx, SfxName, SfxPlayer } from '../shared/sfx';
import { createNarrator, NarrationOptions, Narrator, NarratorKey } from '../shared/narrator';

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
const soundBtn = byId('soundBtn') as HTMLButtonElement;
const fsBtn = byId('fsBtn') as HTMLButtonElement;
const lobbyScreen = byId('lobbyScreen');
const lobbyLogo = byId('lobbyLogo');
const lobbyTicket = byId('lobbyTicket');
const rosterEl = byId('roster');
const rosterCount = byId('rosterCount');
const lobbyHint = byId('lobbyHint');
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
const statusRight = byId('statusRight');
const bannerEl = byId('banner');
const lastRoundEl = byId('lastRound');
const resultOverlay = byId('resultOverlay');
const connectOverlay = byId('connectOverlay');
const toastEl = byId('toast');

// ---------------------------------------------------------------------------
// Client state
// ---------------------------------------------------------------------------

let view: GameView | null = null;
let host: HostHandle | null = null;
let hostStatus: HostStatus = 'connecting';
let hostLinks: HostLinkInfo | null = null;
let connectSig = '';
let roomCode = '';
let joinUrl = '';
let joinBase: string | undefined = undefined;
let lastEventSeq = 0;

let tableBuilt = false;
let tablePlayerKey = '';
let currentResultKey = '';
let resultShowTimer: any = null;
let resultRevealDelay = 1000;
let resultPlayedKey = '';
let lastRoundTimer: any = null;

let rosterSig = '';
let bannerTimer: any = null;
let toastTimer: any = null;
let statusSig = '';

let stageScale = 1;
let soundOn = true;
let audioUnlocked = false;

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
  hostEl: HTMLElement;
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
// The enlarged pool (draw pile, held card, discard pile) sits in the centre:
// x 598..1278, y 313..603. The 3x3 fields are a little smaller than before.
function getLayout(n: number): LayoutDef {
  if (n <= 2) {
    return {
      fs: 10,
      header: 54,
      pad: 10,
      positions: [{ x: 60, y: 130 }, { x: 1477, y: 130 }],
    };
  }
  if (n === 3) {
    return {
      fs: 5,
      header: 32,
      pad: 8,
      positions: [{ x: 70, y: 0 }, { x: 1621, y: 0 }, { x: 845, y: 613 }],
    };
  }
  if (n === 4) {
    return {
      fs: 6.4,
      header: 34,
      pad: 8,
      positions: [
        { x: 320, y: 0 }, { x: 1329, y: 0 },
        { x: 320, y: 554 }, { x: 1329, y: 554 },
      ],
    };
  }
  if (n === 5) {
    return {
      fs: 5,
      header: 32,
      pad: 8,
      positions: [
        { x: 120, y: 0 }, { x: 845, y: 0 }, { x: 1570, y: 0 },
        { x: 664, y: 613 }, { x: 1027, y: 613 },
      ],
    };
  }
  return {
    fs: 5,
    header: 32,
    pad: 8,
    positions: [
      { x: 120, y: 0 }, { x: 845, y: 0 }, { x: 1570, y: 0 },
      { x: 120, y: 613 }, { x: 845, y: 613 }, { x: 1570, y: 613 },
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
  if (view) renderStatusbar(view, []);
  if (host) renderDebug();
}

// ---------------------------------------------------------------------------
// Sound and narrator (Web Audio cues + pre-generated German narrator clips)
// ---------------------------------------------------------------------------

const sfx: SfxPlayer = createSfx();
const narrator: Narrator = createNarrator('audio/narrator/', function () {
  if (soundOn) showToast('Ton: einmal auf den Fernseher tippen');
});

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

/**
 * Called once at boot (Tizen 4 / Chromium 56 has no autoplay lock) and again
 * on every tap or key press (desktop browsers need one user gesture).
 */
function unlockAudio(): void {
  audioUnlocked = true;
  sfx.setEnabled(soundOn);
  narrator.setEnabled(soundOn);
  sfx.unlock();
  narrator.unlock();
}

function playSfx(kind: SfxName): void {
  if (!soundOn || !audioUnlocked) return;
  sfx.setEnabled(true);
  sfx.play(kind);
}

function say(key: NarratorKey, opts?: NarrationOptions): void {
  if (!soundOn || !audioUnlocked) return;
  narrator.setEnabled(true);
  narrator.speak(key, opts);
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

function showBanner(title: string, sub?: string, ms?: number): void {
  bannerEl.innerHTML =
    '<div class="banner-title">' + esc(title) + '</div>' +
    (sub ? '<div class="banner-sub">' + esc(sub) + '</div>' : '');
  bannerEl.classList.add('is-visible');
  if (bannerTimer) clearTimeout(bannerTimer);
  bannerTimer = setTimeout(function () {
    bannerTimer = null;
    bannerEl.classList.remove('is-visible');
  }, ms || 2200);
}

function hideBanner(): void {
  bannerEl.classList.remove('is-visible');
  if (bannerTimer) {
    clearTimeout(bannerTimer);
    bannerTimer = null;
  }
}

/** Big, cinematic warning when someone revealed their last card. */
function showLastRound(name: string): void {
  lastRoundEl.innerHTML =
    '<div class="lr-inner">' +
    '<div class="lr-title">Letzte Runde</div>' +
    '<div class="lr-sub">' + esc(name) + ' hat die letzte Karte aufgedeckt</div>' +
    '<div class="lr-cta">Jeder hat noch <b>einen Zug</b></div>' +
    '</div>';
  showEl(lastRoundEl, true);
  lastRoundEl.classList.remove('is-on');
  forceReflow(lastRoundEl);
  lastRoundEl.classList.add('is-on');
  if (lastRoundTimer) clearTimeout(lastRoundTimer);
  lastRoundTimer = setTimeout(function () {
    lastRoundTimer = null;
    lastRoundEl.classList.remove('is-on');
    showEl(lastRoundEl, false);
  }, 3800);
}

function hideLastRound(): void {
  if (lastRoundTimer) {
    clearTimeout(lastRoundTimer);
    lastRoundTimer = null;
  }
  lastRoundEl.classList.remove('is-on');
  showEl(lastRoundEl, false);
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
        const isHost = slot === 0;
        const cls = 'roster-seat is-filled' + (offline ? ' is-offline' : '') + (isHost ? ' is-host' : '') + (joinedNow[p.id] ? ' is-enter' : '');
        html +=
          '<div class="' + cls + '" data-roster-player="' + esc(p.id) + '">' +
          '<span class="seat-num">' + String(slot + 1) + '</span>' +
          '<div class="roster-info">' +
          '<div class="roster-name">' + esc(p.name) + '</div>' +
          '<div class="roster-state">' + (offline ? 'Offline' : 'Bereit') + '</div>' +
          '</div>' +
          (isHost ? '<span class="roster-badge">' + iconSvg('crown') + 'Host</span>' : '') +
          '</div>';
      }
    }
    rosterEl.innerHTML = html;
  }

  setText(rosterCount, String(v.players.length) + ' / 6');

  const host = findPlayer(v, v.hostId);
  let hint = '';
  if (!host) {
    hint = 'Wer zuerst beitritt, ist Host.';
  } else if (v.players.length < 2) {
    hint = host.name + ' ist Host. Es fehlt noch ein Spieler.';
  } else if (!v.canStart) {
    hint = host.connected ? 'Wartet auf Verbindung.' : 'Wartet auf ' + host.name + '.';
  } else {
    hint = host.name + ' startet am Handy.';
  }
  if (lobbyHint.textContent !== hint) lobbyHint.textContent = hint;
}

// ---------------------------------------------------------------------------
// Game table: build and sync
// ---------------------------------------------------------------------------

function buildSeat(p: PlayerView, layout: LayoutDef, dims: SeatDims, pos: { x: number; y: number }): SeatRefs {
  const el = document.createElement('div');
  el.className = 'seat' + (layout.fs < 6.5 ? ' is-compact' : '') + (layout.fs <= 5.5 ? ' is-tiny' : '');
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
        '<div class="card is-faceup" data-card-id="' + esc(cell.card.id) + '">' + cardInnerHtml(cell.card) + '</div>' +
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
    '<span class="seat-host" hidden>Host</span>' +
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
    hostEl: el.querySelector('.seat-host') as HTMLElement,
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

function syncCell(ref: CellRefs, cell: CellView | undefined, initial: boolean, timing?: CellTiming, suppressSwap?: boolean): void {
  const state = cell && cell.state ? cell.state : 'empty';
  if (state === 'empty') {
    // No placeholder boxes: empty cells are simply invisible. The card that
    // left the cell flies to the discard pile as a ghost (see runActionAnimations).
    ref.root.classList.add('is-empty');
    if (ref.cardEl) {
      ref.cardEl.remove();
      ref.cardEl = null;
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
    if (cardId) newCard.setAttribute('data-card-id', cardId);
    if (state === 'open') {
      newCard.classList.add('is-faceup');
      if (!initial) {
        newCard.classList.add('is-dealing');
        setTimeout(function () { newCard.classList.remove('is-dealing'); }, 720);
      }
    }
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
      cardEl.setAttribute('data-card-id', cardObj.id);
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
      // A different card landed on this cell (swap, or a HILO slide which is
      // animated separately from cell rect to cell rect).
      cardEl.innerHTML = cardInnerHtml(cardObj);
      if (cardId) cardEl.setAttribute('data-card-id', cardId);
      cardEl.classList.add('is-faceup');
      if (!initial && !suppressSwap) {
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
    cardEl.removeAttribute('data-card-id');
    cardEl.classList.remove('is-faceup');
    cardEl.style.removeProperty('--flip-delay');
    cardEl.style.removeProperty('--reveal-delay');
    cardEl.style.removeProperty('--swap-delay');
  }
  ref.state = state;
  ref.cardId = cardId;
}

function syncSeat(p: PlayerView, refs: SeatRefs, v: GameView, initial: boolean, timings?: { [cell: number]: CellTiming }, suppressSwap?: boolean): void {
  if (refs.nameEl.textContent !== p.name) refs.nameEl.textContent = p.name;
  showEl(refs.hostEl, p.id === v.hostId);

  const active =
    (v.phase === 'playing' && p.isCurrent) ||
    (v.phase === 'reveal2' && p.connected && p.initialRevealed < 2);
  if (active) refs.root.classList.add('is-active');
  else refs.root.classList.remove('is-active');
  if (!p.connected) refs.root.classList.add('is-offline');
  else refs.root.classList.remove('is-offline');

  const hiloChoice = !!(v.pendingHilo && v.pendingHilo.playerId === p.id);
  if (hiloChoice) refs.root.classList.add('is-hilo-pending');
  else refs.root.classList.remove('is-hilo-pending');

  let role = '';
  let roleCls = '';
  if (!p.connected) {
    role = 'Offline';
    roleCls = 'is-warn';
  } else if (hiloChoice) {
    role = 'HiLo wählt';
    roleCls = 'is-live';
  } else if (v.phase === 'reveal2') {
    if (p.initialRevealed < 2) {
      role = 'Deckt auf';
      roleCls = 'is-live';
    }
  } else if (v.phase === 'playing') {
    if (p.isCurrent) {
      if (v.finishing) {
        role = 'Letzter Zug';
        roleCls = 'is-warn';
      } else {
        role = 'Am Zug';
        roleCls = 'is-live';
      }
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

  const hiloCells = hiloChoice && v.pendingHilo ? v.pendingHilo.cells : null;
  let i = 0;
  for (i = 0; i < 9; i++) {
    const hi = !!hiloCells && hiloCells.indexOf(i) >= 0;
    if (hi) refs.cells[i].root.classList.add('is-hilo-line');
    else refs.cells[i].root.classList.remove('is-hilo-line');
    syncCell(refs.cells[i], p.grid[i], initial, timings ? timings[i] : undefined, suppressSwap);
  }
}

function syncPool(v: GameView, initial: boolean): void {
  if (!poolRefs) return;

  const prevCenterKey = poolRefs.centerKey;
  let oldPendingRect: RectBox | null = null;
  if (prevCenterKey.indexOf('pending|') === 0) {
    const oldCardEl = poolCenter.querySelector('.pool-hold .card') as HTMLElement | null;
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
  const ph = v.pendingHilo;
  let centerKey = '';
  let centerHtml = '';
  if (pending) {
    const name = playerName(v, pending.playerId);
    // The held card is public and shown large in the middle of the table.
    centerKey = 'pending|' + pending.playerId + '|' + pending.source + '|' + pending.card.id;
    centerHtml =
      '<div class="pool-hold"><div class="card is-faceup">' + cardInnerHtml(pending.card) + '</div></div>' +
      '<div class="pool-center-text"><b>' + esc(name) + '</b> ' + (pending.source === 'draw' ? 'zieht' : 'nimmt von der Ablage') + '</div>';
  } else if (ph) {
    const name = playerName(v, ph.playerId);
    centerKey = 'hilochoice|' + ph.playerId + '|' + ph.cells.join(',');
    centerHtml =
      '<div class="pool-hilo-badge">HiLo</div>' +
      '<div class="pool-center-text"><b>' + esc(name) + '</b> wählt die Richtung</div>';
  } else {
    let label = '';
    if (v.phase === 'reveal2') label = 'Startkarten';
    else if (v.phase === 'roundEnd') label = 'Gewertet';
    else if (v.phase === 'gameOver') label = 'Beendet';
    else if (v.phase === 'playing' && v.currentPlayerId) label = playerName(v, v.currentPlayerId) + ' am Zug';
    centerKey = 'idle|' + v.phase + '|' + (v.currentPlayerId || '') + '|' + label;
    centerHtml = label ? '<div class="pool-idle-label">' + esc(label) + '</div>' : '';
  }
  if (centerKey !== prevCenterKey) {
    poolRefs.centerKey = centerKey;
    if (pending) poolCenter.classList.add('is-pending');
    else poolCenter.classList.remove('is-pending');
    if (ph) poolCenter.classList.add('is-hilo-choice');
    else poolCenter.classList.remove('is-hilo-choice');
    poolCenter.innerHTML = centerHtml;
    if (pending) {
      const cardEl = poolCenter.querySelector('.pool-hold .card') as HTMLElement | null;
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
  const hiloPids: { [pid: string]: boolean } = {};
  let h = 0;
  for (h = 0; h < newEvents.length; h++) {
    const he = newEvents[h];
    if ((he.type === 'hilo' || he.type === 'hiloPending') && he.playerId) hiloPids[he.playerId] = true;
  }
  let i = 0;
  for (i = 0; i < v.players.length; i++) {
    const p = v.players[i];
    const refs = seatEls[p.id];
    if (refs) syncSeat(p, refs, v, false, timings[p.id], !!hiloPids[p.id]);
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

function animateFlight(el: HTMLElement, from: RectBox, to: RectBox, opts: { duration?: number; delay?: number; arc?: number; rot?: number; fill?: string }): void {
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
  const anim = (el as any).animate(kf, {
    duration: opts.duration || 700,
    delay: opts.delay || 0,
    easing: EASE,
    fill: opts.fill || 'none',
  });
  if (anim && anim.finished && anim.finished.then) {
    const cancel = function (): void {
      try { if (anim.cancel) anim.cancel(); } catch (e) { /* ignore */ }
    };
    anim.finished.then(cancel, cancel);
  }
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
  const hiloWaveDelays: { [pid: string]: number } = {};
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
      (function (seatEl: HTMLElement) {
        setTimeout(function () { seatEl.classList.remove('is-hilo'); }, 1900);
      })(refs.root);
      const to = poolRefs ? rectInGame(poolRefs.discardTop) : null;
      const waveDelay = hiloWaveDelays[pid] || 0;
      // Cards that stay slide together into their new cells (no gaps, no placeholders).
      if (ev.moves && ev.moves.length > 0) {
        let m = 0;
        for (m = 0; m < ev.moves.length; m++) {
          const mv = ev.moves[m];
          const fromCell = refs.cells[mv.from];
          const toCell = refs.cells[mv.to];
          const from = fromCell ? rectInGame(fromCell.root) : null;
          const destCard = toCell ? toCell.cardEl : null;
          const toRect = destCard ? rectInGame(destCard) : (toCell ? rectInGame(toCell.root) : null);
          if (!from || !toRect) continue;
          const up = mv.to < mv.from;
          const delay = waveDelay + 240 + m * 26;
          if (destCard && destCard.getAttribute('data-card-id') === mv.card.id) {
            animateFlight(destCard, from, toRect, {
              duration: 580,
              delay: delay,
              arc: up ? -46 : 30,
              rot: up ? -3 : 3,
              fill: 'both',
            });
          } else {
            spawnGhost(mv.card, from, toRect, { faceUp: true, duration: 580, arc: up ? -46 : 30, delay: delay });
          }
        }
      }
      const dir: HiloDirection = ev.direction === 'left' ? 'left' : 'up';
      let lastLand = 0;
      let k = 0;
      for (k = 0; k < ev.cells.length; k++) {
        const cellRef = refs.cells[ev.cells[k]];
        const from = cellRef ? rectInGame(cellRef.root) : null;
        const card = ev.cards && ev.cards[k] ? ev.cards[k] : null;
        const delay = waveDelay + 70 + k * 105;
        if (from && to) {
          spawnGhost(card, from, to, {
            faceUp: !!card,
            duration: 800,
            arc: -118,
            rot: dir === 'left' ? (k % 2 === 0 ? 9 : -5) : (k % 2 === 0 ? -7 : 7),
            spin: dir === 'left' ? 20 : (k % 2 === 0 ? 26 : -26),
            delay: delay,
          });
        }
        lastLand = Math.max(lastLand, delay + 740);
      }
      if (to) pulsePile(discardPile, 'is-landed', 580, lastLand);
      hiloWaveDelays[pid] = waveDelay + 660;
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
    if (v.pendingHilo) return cur.name + ' wählt die HiLo-Richtung';
    if (!cur.connected) return cur.name + ' offline';
    if (v.pending) {
      if (v.pending.source === 'draw') return cur.name + ' zieht · ' + cardName(v.pending.card);
      return cur.name + ' nimmt · ' + cardName(v.pending.card);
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
  if (ev.type === 'start' || ev.type === 'nextRound') return 'Runde ' + String(v.roundNumber) + ' · Startkarten aufdecken';
  if (ev.type === 'newGame') return 'Neues Spiel · Startkarten aufdecken';
  if (ev.type === 'initialReveal') return '';
  if (ev.type === 'playStart') return name + ' beginnt';
  if (ev.type === 'draw') return name + ' zieht';
  if (ev.type === 'takeDiscard') return name + ' nimmt ' + (ev.card ? cardName(ev.card) : 'von der Ablage');
  if (ev.type === 'swap') return name + ' tauscht';
  if (ev.type === 'discardReveal') return name + ' deckt auf';
  if (ev.type === 'hiloPending') return 'HiLo · ' + name + ' wählt die Richtung';
  if (ev.type === 'hilo') {
    const n = ev.cards ? ev.cards.length : (ev.cells ? ev.cells.length : 3);
    return 'HiLo · ' + name + ' räumt ' + String(n) + ' ab';
  }
  if (ev.type === 'lastRound') return 'Letzte Runde · jeder hat noch einen Zug';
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

  const host = findPlayer(v, v.hostId);
  const hostName = host ? host.name : '';
  const rightHtml =
    '<span class="status-code">' + iconSvg('qr') + '<span>Code</span><b>' + esc(v.roomCode) + '</b></span>' +
    (hostName ? '<span class="status-host">Host <b>' + esc(hostName) + '</b></span>' : '');
  if (statusRight.innerHTML !== rightHtml) statusRight.innerHTML = rightHtml;
}

// ---------------------------------------------------------------------------
// Result overlay
// ---------------------------------------------------------------------------

function resultKey(v: GameView): string {
  return v.phase + ':' + String(v.roundNumber);
}

let resultAnimTimers: any[] = [];

function clearResultAnimations(): void {
  let i = 0;
  for (i = 0; i < resultAnimTimers.length; i++) {
    clearTimeout(resultAnimTimers[i]);
    clearInterval(resultAnimTimers[i]);
  }
  resultAnimTimers = [];
}

function afterAnim(ms: number, fn: () => void): void {
  const id: any = setTimeout(function () {
    const idx = resultAnimTimers.indexOf(id);
    if (idx >= 0) resultAnimTimers.splice(idx, 1);
    fn();
  }, ms);
  resultAnimTimers.push(id);
}

function countNumber(el: HTMLElement | null, from: number, to: number, ms: number, delay: number, signed: boolean): void {
  afterAnim(delay, function () {
    let start: number | null = null;
    const id: any = setInterval(function () {
      const now = Date.now();
      if (start === null) start = now;
      const p = Math.min(1, (now - start) / ms);
      const val = Math.round(from + (to - from) * p);
      if (el) el.textContent = signed ? formatSigned(val) : String(val);
      if (p >= 1) {
        clearInterval(id);
        const idx = resultAnimTimers.indexOf(id);
        if (idx >= 0) resultAnimTimers.splice(idx, 1);
        if (el) el.textContent = signed ? formatSigned(to) : String(to);
      }
    }, 34);
    resultAnimTimers.push(id);
  });
}

function buildRoundResultHtml(v: GameView): string {
  const res = v.roundResult as RoundResult;
  const ender = findPlayer(v, res.enderId);
  const host = findPlayer(v, v.hostId);
  let rows = '';
  let i = 0;
  for (i = 0; i < res.results.length; i++) {
    const r = res.results[i];
    const p = findPlayer(v, r.playerId);
    const isEnder = r.playerId === res.enderId;
    let chips = '';
    const values = r.cardValues || [];
    let c = 0;
    for (c = 0; c < values.length; c++) {
      const vv = values[c];
      chips += '<span class="score-chip' + (vv < 0 ? ' is-neg' : '') + '">' + esc(formatSigned(vv)) + '</span>';
    }
    if (chips === '') chips = '<span class="score-chip is-zero">leer</span>';
    const rowDelay = 120 + i * 300;
    const totalVal = res.totals[r.playerId];
    rows +=
      '<div class="score-row' + (isEnder ? ' is-ender' : '') + (r.doubled ? ' is-doubled' : '') + '"' +
      ' data-raw="' + String(r.raw) + '" data-points="' + String(r.points) + '" data-cards="' + String(values.length) + '"' +
      ' data-doubled="' + (r.doubled ? '1' : '0') + '" data-total="' + esc(String(totalVal)) + '"' +
      ' style="animation-delay:' + String(rowDelay) + 'ms">' +
      '<div class="score-who">' +
      '<span class="score-name">' + esc(p ? p.name : r.playerId) + '</span>' +
      (isEnder ? '<span class="tag">Rundenende</span>' : '') +
      '<span class="score-raw-wrap">Karten <b class="score-raw">' + esc(formatSigned(r.raw)) + '</b></span>' +
      '</div>' +
      '<div class="score-cards" aria-hidden="true">' + chips + '</div>' +
      '<div class="score-points-wrap">' +
      '<span class="score-mult' + (r.doubled ? '' : ' is-off') + '">×2</span>' +
      '<span class="score-points' + (r.points < 0 ? ' is-neg' : '') + '">' + esc(formatSigned(r.points)) + '</span>' +
      '</div>' +
      '<div class="score-total-wrap"><span class="score-total-label">Gesamt</span><span class="score-total">' + esc(String(totalVal)) + '</span></div>' +
      '</div>';
  }
  return (
    '<div class="result-modal is-round">' +
    '<div class="result-head"><div>' +
    '<div class="result-kicker">Rundenwertung</div>' +
    '<h2 class="result-title">Runde ' + String(res.roundNumber) + '</h2>' +
    '</div><div class="result-ender-note">' +
    (ender ? esc(ender.name) + ' hat die Runde beendet' : '') +
    '</div></div>' +
    '<div class="score-rows">' + rows + '</div>' +
    '<div class="result-foot"><span class="result-foot-dot"></span><b>' + esc(host ? host.name : 'Host') + '</b> startet die nächste Runde</div>' +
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
      '<div class="standing-row go-row' + (isWinner ? ' is-winner' : '') + '">' +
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
  const host = findPlayer(v, v.hostId);
  const firstWinner = findPlayer(v, res.championIds[0]);
  const winTotal = firstWinner ? String(firstWinner.total) : '';

  return (
    '<div class="result-modal is-gameover">' +
    '<div class="result-head"><div>' +
    '<div class="result-kicker">Spiel beendet</div>' +
    '<h2 class="result-title">' + iconSvg('crown') + '<span>' + title + '</span></h2>' +
    '<div class="go-sub">' + (res.championIds.length > 1 ? 'Gleichstand an der Spitze' : 'mit ' + esc(winTotal) + ' Punkten') + '</div>' +
    '</div></div>' +
    '<div class="gameover-cols">' +
    '<div class="standings">' + standings + '</div>' +
    '<div class="history-panel">' +
    '<h3 class="history-title">' + historyTitle + '</h3>' +
    '<div class="history-scroll"><table class="history-table"><thead>' + head + '</thead><tbody>' + body + '</tbody></table></div>' +
    '</div>' +
    '</div>' +
    '<div class="result-foot"><span class="result-foot-dot"></span><b>' + esc(host ? host.name : 'Host') + '</b> startet ein neues Spiel</div>' +
    '</div>'
  );
}

function animateResultOverlay(): void {
  clearResultAnimations();
  if (!motionOk()) return;
  const rows = resultOverlay.querySelectorAll('.score-row');
  let i = 0;
  for (i = 0; i < rows.length; i++) {
    (function (row: HTMLElement, idx: number) {
      const rowDelay = 140 + idx * 300;
      const raw = parseInt(row.getAttribute('data-raw') || '0', 10);
      const points = parseInt(row.getAttribute('data-points') || '0', 10);
      const total = row.getAttribute('data-total') || '0';
      const doubled = row.getAttribute('data-doubled') === '1';
      const nCards = parseInt(row.getAttribute('data-cards') || '0', 10);
      const rawEl = row.querySelector('.score-raw') as HTMLElement | null;
      const ptsEl = row.querySelector('.score-points') as HTMLElement | null;
      const multEl = row.querySelector('.score-mult') as HTMLElement | null;
      const totalEl = row.querySelector('.score-total') as HTMLElement | null;
      const chips = row.querySelectorAll('.score-chip');
      let c = 0;
      for (c = 0; c < chips.length; c++) {
        (function (ce: HTMLElement, cc: number) {
          afterAnim(rowDelay + 240 + cc * 85, function () {
            ce.classList.add('is-in');
            playSfx('tick');
          });
        })(chips[c] as HTMLElement, c);
      }
      const rawStart = rowDelay + 270 + nCards * 85;
      afterAnim(rawStart, function () {
        if (rawEl) rawEl.textContent = '0';
        playSfx('tick');
      });
      countNumber(rawEl, 0, raw, 420, rawStart + 30, true);
      const rawEnd = rawStart + 500;
      if (doubled) {
        afterAnim(rawEnd, function () {
          if (multEl) multEl.classList.add('is-on');
          playSfx('double');
        });
        const ptsStart = rawEnd + 320;
        afterAnim(ptsStart, function () {
          if (ptsEl) {
            ptsEl.textContent = formatSigned(raw);
            ptsEl.classList.add('is-in');
          }
          playSfx('tick');
        });
        countNumber(ptsEl, raw, points, 380, ptsStart + 40, true);
        afterAnim(ptsStart + 470, function () {
          if (ptsEl) {
            ptsEl.classList.add('is-landed');
            forceReflow(ptsEl);
            ptsEl.classList.add('is-pop');
          }
          if (totalEl) {
            totalEl.textContent = total;
            totalEl.classList.add('is-bumped');
          }
          playSfx('place');
        });
      } else {
        afterAnim(rawEnd, function () {
          if (ptsEl) {
            ptsEl.textContent = formatSigned(points);
            ptsEl.classList.add('is-in');
          }
          if (totalEl) {
            totalEl.textContent = total;
            totalEl.classList.add('is-bumped');
          }
          playSfx('tick');
        });
      }
    })(rows[i] as HTMLElement, i);
  }
  const goRows = resultOverlay.querySelectorAll('.go-row');
  let g = 0;
  for (g = 0; g < goRows.length; g++) {
    (function (gr: HTMLElement, gg: number) {
      afterAnim(420 + gg * 140, function () {
        gr.classList.add('is-in');
        playSfx('tick');
      });
    })(goRows[g] as HTMLElement, g);
  }
}

function showResultOverlay(v: GameView): void {
  if (!v.roundResult) return;
  clearResultAnimations();
  resultOverlay.innerHTML = v.phase === 'gameOver' ? buildGameOverHtml(v) : buildRoundResultHtml(v);
  showEl(resultOverlay, true);
  if (motionOk()) {
    const modal = resultOverlay.querySelector('.result-modal');
    if (modal) modal.classList.add('is-anim');
  }
  if (v.phase === 'gameOver') {
    const res = v.roundResult as RoundResult;
    const names: string[] = [];
    let i = 0;
    for (i = 0; i < res.championIds.length; i++) names.push(playerName(v, res.championIds[i]));
    const speech = joinNames(names) + (res.championIds.length > 1 ? ' gewinnen das Spiel!' : ' gewinnt das Spiel!');
    playSfx('win');
    say(res.championIds.length > 1 ? 'tie' : 'win', { speech: speech, priority: 3 });
  } else {
    playSfx('roundEnd');
    say('roundend', { priority: 2 });
  }
  animateResultOverlay();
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
      clearResultTimer();
      clearResultAnimations();
      showEl(resultOverlay, false);
      const delay = motionOk() ? resultRevealDelay : 0;
      if (delay === 0) {
        showResultOverlay(view || v);
      } else {
        resultShowTimer = setTimeout(function () {
          resultShowTimer = null;
          if (!view || resultKey(view) !== key) return;
          showResultOverlay(view);
        }, delay);
      }
    } else if (!resultShowTimer) {
      showEl(resultOverlay, true);
    }
  } else {
    clearResultTimer();
    clearResultAnimations();
    currentResultKey = '';
    showEl(resultOverlay, false);
  }
}

// ---------------------------------------------------------------------------
// Connection overlay
// ---------------------------------------------------------------------------

function linkStateText(state: string, error: string, attempt: number): string {
  if (state === 'ready') return 'verbunden';
  if (state === 'lost') return (error || 'nicht erreichbar') + (attempt > 1 ? ' · Versuch ' + String(attempt) : '');
  return attempt > 1 ? 'Versuch ' + String(attempt) : 'wird verbunden';
}

function renderConnectOverlay(): void {
  const info = hostLinks;
  const relayState = info ? info.relay : 'connecting';
  const peerState = info ? info.peerjs : 'connecting';
  const relayText = linkStateText(relayState, info ? info.relayError : '', info ? info.relayAttempt : 0);
  const peerText = linkStateText(peerState, info ? info.peerjsError : '', info ? info.peerjsAttempt : 0);
  let sub = 'Verbindung wird aufgebaut.';
  if (relayState === 'lost' && peerState === 'lost') sub = 'Keine Verbindung. Neuer Versuch läuft automatisch.';
  else if (relayState === 'lost' && peerState === 'connecting') sub = 'Relay nicht erreichbar. Direktverbindung läuft.';
  else if (peerState === 'lost' && relayState === 'connecting') sub = 'Direktverbindung nicht verfügbar. Relay läuft.';
  connectOverlay.innerHTML =
    '<div class="connect-card">' +
    brandMarkHtml() +
    '<h2 class="connect-title">Tisch wird vorbereitet</h2>' +
    '<div class="connect-links">' +
    '<div class="connect-link" data-state="' + relayState + '"><span class="connect-dot"></span><span class="connect-name">Relay</span><span class="connect-state">' + esc(relayText) + '</span></div>' +
    '<div class="connect-link" data-state="' + peerState + '"><span class="connect-dot"></span><span class="connect-name">Direkt</span><span class="connect-state">' + esc(peerText) + '</span></div>' +
    '</div>' +
    '<p class="connect-sub">' + esc(sub) + '</p>' +
    '</div>';
}

function updateConnectOverlay(): void {
  const show = hostStatus !== 'ready' && !!view && view.phase === 'lobby' && view.players.length === 0;
  if (show) {
    const info = hostLinks;
    const sig = info ? [info.relay, info.peerjs, info.relayAttempt, info.peerjsAttempt, info.relayError, info.peerjsError].join('|') : '';
    if (connectOverlay.hasAttribute('hidden') || sig !== connectSig) {
      connectSig = sig;
      renderConnectOverlay();
    }
    showEl(connectOverlay, true);
  } else {
    connectSig = '';
    showEl(connectOverlay, false);
  }
}

// ---------------------------------------------------------------------------
// Event effects (banners, sounds)
// ---------------------------------------------------------------------------

function processEventEffects(v: GameView, newEvents: GameEvent[], isLobby: boolean): void {
  const hiloAnnounced: { [pid: string]: boolean } = {};
  let i = 0;
  for (i = 0; i < newEvents.length; i++) {
    const ev = newEvents[i];
    const name = ev.name || playerName(v, ev.playerId);
    if (ev.type === 'start' || ev.type === 'nextRound' || ev.type === 'newGame') {
      if (!isLobby) {
        showBanner('Runde ' + String(v.roundNumber), 'Startkarten aufdecken', 2400);
        playSfx('deal');
        const key: NarratorKey = ev.type === 'start' ? 'start' : (ev.type === 'newGame' ? 'newgame' : 'round');
        say(key, { priority: 2 });
      }
    } else if (ev.type === 'playStart') {
      showBanner(name + ' beginnt', undefined, 2000);
      playSfx('turn');
    } else if (ev.type === 'initialReveal') {
      playSfx('flip');
    } else if (ev.type === 'draw') {
      playSfx('draw');
    } else if (ev.type === 'takeDiscard') {
      playSfx('take');
    } else if (ev.type === 'swap') {
      playSfx('swap');
    } else if (ev.type === 'discardReveal') {
      playSfx('place');
      playSfx('flip');
    } else if (ev.type === 'hiloPending') {
      showBanner('HiLo', name + ' wählt die Richtung', 5200);
      playSfx('hiloChoice');
      say('hilochoice', { priority: 2 });
    } else if (ev.type === 'hilo') {
      const pid = ev.playerId || '';
      if (!ev.final && !hiloAnnounced[pid]) {
        hiloAnnounced[pid] = true;
        const n = ev.cards ? ev.cards.length : (ev.cells ? ev.cells.length : 3);
        const slide = ev.direction === 'left' ? 'seitlich geschoben' : 'nach oben geschoben';
        showBanner('HiLo', name + ' räumt ' + String(n) + ' Karten ab · ' + slide, 2800);
        playSfx('hilo');
        say('hilo', { name: name, speech: name + ' hat ein HiLo! Drei gleiche Farben!', priority: 2 });
      }
    } else if (ev.type === 'lastRound') {
      const lrName = name || 'Ein Spieler';
      showLastRound(lrName);
      playSfx('lastRound');
      say('lastround', {
        name: lrName,
        speech: lrName + ' hat die letzte Karte aufgedeckt. Jeder hat noch einen Zug!',
        priority: 3,
      });
    } else if (ev.type === 'auto') {
      showBanner('Offline-Zug', 'Für ' + name, 2000);
      playSfx('warn');
    } else if (ev.type === 'disconnect') {
      playSfx('warn');
    } else if (ev.type === 'join' || ev.type === 'reconnect' || ev.type === 'remove') {
      playSfx('click');
    } else if (ev.type === 'roundEnd') {
      hideLastRound();
    }
  }
}

// ---------------------------------------------------------------------------
// Main view update
// ---------------------------------------------------------------------------

function applyView(next: GameView): void {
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
  if (isLobby) document.body.classList.add('is-lobby-phase');
  else document.body.classList.remove('is-lobby-phase');
  showEl(lobbyScreen, isLobby);
  showEl(gameScreen, !isLobby);
  showEl(feltLogo, !isLobby);
  showEl(statusbarEl, !isLobby);
  if (isLobby) {
    hideBanner();
    hideLastRound();
    clearResultTimer();
    clearResultAnimations();
    if (tableBuilt) {
      tableBuilt = false;
      tablePlayerKey = '';
      seatEls = {};
      poolRefs = null;
      seatsLayer.innerHTML = '';
      fxLayer.innerHTML = '';
    }
    currentResultKey = '';
    showEl(resultOverlay, false);
    renderLobby(next, newEvents);
  } else {
    ensureTable(next, newEvents);
    syncTable(next, newEvents);
    runActionAnimations(newEvents);
    let delay = 1000;
    if (hasHiloEvent(newEvents)) delay = 1900;
    else if (next.phase === 'roundEnd' || next.phase === 'gameOver') delay = 1050;
    resultRevealDelay = delay;
    syncResultOverlay(next);
  }
  renderTopbar(next);
  renderStatusbar(next, newEvents);
  processEventEffects(next, newEvents, isLobby);
  updateConnectOverlay();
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
      if (status === 'signaling-lost' && before !== 'signaling-lost') {
        showToast('Verbindung getrennt. Neuer Versuch läuft.');
      }
    },
    onLinks: function (info: HostLinkInfo): void {
      hostLinks = info;
      updateConnectOverlay();
      renderDebug();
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
    getLinks: function () { return hostLinks; },
    host: host,
    cardHtml: cardHtml,
    sfx: sfx,
    narrator: narrator,
    previewLastRound: function (name: string) { showLastRound(name || 'Anna'); },
    getAudioState: function () {
      return { soundOn: soundOn, unlocked: audioUnlocked, sfxUnlocked: sfx.isUnlocked(), narratorBlocked: narrator.isBlocked() };
    },
  };
}

// ---------------------------------------------------------------------------
// Event listeners
// ---------------------------------------------------------------------------

function wireEvents(): void {
  // The TV is display-only. The only buttons are the sound and fullscreen
  // helpers; every game control lives on the host's phone.
  document.addEventListener('click', function () {
    unlockAudio();
  });

  soundBtn.addEventListener('click', function () {
    unlockAudio();
    soundOn = !soundOn;
    saveSoundSetting();
    sfx.setEnabled(soundOn);
    narrator.setEnabled(soundOn);
    updateSoundButton();
    if (!soundOn) narrator.stop();
    else playSfx('click');
  });

  fsBtn.addEventListener('click', function () {
    unlockAudio();
    toggleFullscreen();
  });

  document.addEventListener('fullscreenchange', updateFullscreenButton);
  document.addEventListener('webkitfullscreenchange', updateFullscreenButton);

  window.addEventListener('resize', scaleStage);
  window.addEventListener('orientationchange', scaleStage);

  document.addEventListener('keydown', function () {
    unlockAudio();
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
  updateSoundButton();
  updateFullscreenButton();
  wireEvents();
  scaleStage();
  initHost();
  // Tizen 4 / Chromium 56 allows audio without a gesture. On desktop browsers
  // this first attempt stays silent; the first tap or key press unlocks audio.
  unlockAudio();
}

boot();
