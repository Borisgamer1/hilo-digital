// Network protocol, room codes and PeerJS settings shared by TV and phones.

import { GameAction } from './engine';
import { GameView } from './views';

export const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const ROOM_CODE_LENGTH = 5;
export const PEER_PREFIX = 'hilo-';
export const PEER_ID_PREFIX = 'hilo-tv-';

export function generateRoomCode(rand?: () => number): string {
  const r = rand || Math.random;
  let out = '';
  let i = 0;
  for (i = 0; i < ROOM_CODE_LENGTH; i++) {
    out += ROOM_ALPHABET.charAt(Math.floor(r() * ROOM_ALPHABET.length) % ROOM_ALPHABET.length);
  }
  return out;
}

/** Uppercases input and removes spaces, dashes and other separators. */
export function normalizeRoomCode(input: string): string {
  return String(input == null ? '' : input)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, ROOM_CODE_LENGTH);
}

export function isValidRoomCode(code: string): boolean {
  const c = normalizeRoomCode(code);
  if (c.length !== ROOM_CODE_LENGTH) return false;
  let i = 0;
  for (i = 0; i < c.length; i++) {
    if (ROOM_ALPHABET.indexOf(c.charAt(i)) < 0) return false;
  }
  return true;
}

export function peerIdForRoom(code: string): string {
  return PEER_ID_PREFIX + normalizeRoomCode(code).toLowerCase();
}

export function parseRoomFromQuery(search: string): string {
  const query = String(search || '').replace(/^\?/, '');
  const parts = query.split('&');
  let i = 0;
  for (i = 0; i < parts.length; i++) {
    const pair = parts[i].split('=');
    if (decodeURIComponent(pair[0] || '') === 'room') {
      return normalizeRoomCode(decodeURIComponent((pair[1] || '').replace(/\+/g, ' ')));
    }
  }
  return '';
}

/**
 * Builds the phone join URL.
 * joinBase is optional; when absent the TV's own directory is used.
 */
export function buildJoinUrl(tvHref: string, roomCode: string, joinBase?: string): string {
  const code = normalizeRoomCode(roomCode);
  if (joinBase) {
    let base = String(joinBase);
    if (base.charAt(base.length - 1) !== '/') base += '/';
    return base + 'join.html?room=' + encodeURIComponent(code);
  }
  const qIndex = tvHref.indexOf('?');
  const clean = qIndex >= 0 ? tvHref.slice(0, qIndex) : tvHref;
  const slash = clean.lastIndexOf('/');
  const dir = slash >= 0 ? clean.slice(0, slash + 1) : clean + '/';
  return dir + 'join.html?room=' + encodeURIComponent(code);
}

export interface PeerOptions {
  debug: number;
  host?: string;
  port?: number;
  path?: string;
  secure?: boolean;
  key?: string;
  config?: any;
}

/**
 * PeerJS 1.3.x settings. Defaults to the free public PeerJS cloud broker.
 * A self-hosted PeerServer can be configured with window.HILO_PEER_CONFIG.
 */
export function getPeerOptions(): PeerOptions {
  const defaults: PeerOptions = {
    debug: 1,
    host: '0.peerjs.com',
    port: 443,
    path: '/',
    secure: true,
    key: 'peerjs',
    config: {
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
        // Free public TURN relay that ships with PeerJS cloud.
        { urls: 'turn:0.peerjs.com:3478', username: 'peerjs', credential: 'peerjsp' },
      ],
    },
  };
  const w = typeof window !== 'undefined' ? (window as any) : null;
  const custom = w && w.HILO_PEER_CONFIG ? w.HILO_PEER_CONFIG : null;
  if (!custom) return defaults;
  return {
    debug: 1,
    host: custom.host || defaults.host,
    port: custom.port || defaults.port,
    path: custom.path || defaults.path,
    secure: custom.secure !== undefined ? !!custom.secure : defaults.secure,
    key: custom.key || defaults.key,
    config: custom.config || defaults.config,
  };
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

export interface JoinMessage {
  t: 'join';
  name: string;
  playerId?: string;
  resumeToken?: string;
}

export interface ActionMessage {
  t: 'action';
  action: GameAction;
}

export interface PingMessage {
  t: 'ping';
  n: number;
}

export type ClientToHost = JoinMessage | ActionMessage | PingMessage;

export interface WelcomeMessage {
  t: 'welcome';
  playerId: string;
  resumeToken: string;
  view: GameView;
  resumed: boolean;
}

export interface StateMessage {
  t: 'state';
  view: GameView;
}

export interface RejectedMessage {
  t: 'rejected';
  code: string;
  message: string;
}

export interface ErrorMessage {
  t: 'error';
  code: string;
  message: string;
}

export interface PongMessage {
  t: 'pong';
  n: number;
}

export type HostToClient = WelcomeMessage | StateMessage | RejectedMessage | ErrorMessage | PongMessage;

export function safeParseMessage(raw: any): any {
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw);
    } catch (e) {
      return null;
    }
  }
  return raw;
}
