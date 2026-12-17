// Room relay over a plain WebSocket (Open Rooms wire protocol).
// TV and phones only need outgoing wss on port 443; no WebRTC, STUN or TURN.
// The relay forwards JSON envelopes between peers in one room and keeps no
// message history. It stays ES5-safe for the TV bundle.

import { normalizeRoomCode } from './protocol';

export const DEFAULT_RELAY_BASE = 'wss://relay.open-rooms.dev';
export const RELAY_NAMESPACE_PREFIX = 'hilo-v2-';
export const RELAY_HOST_PREFIX = 'tv-';
export const RELAY_CLIENT_PREFIX = 'ph-';

export interface RelayPeerInfo {
  id?: string;
  slug: string;
  actions?: string[];
}

export interface RelayOpenInfo {
  /** Host slug (clients only): the TV peer currently advertising the room. */
  hostSlug: string | null;
  /** True when a host joins and another TV host already sits in the room. */
  conflict: boolean;
}

export interface RelayCallbacks {
  onOpen: (info: RelayOpenInfo) => void;
  onClose: (reason: string) => void;
  onError?: (message: string) => void;
  onMessage: (from: string, payload: any) => void;
  onPeerJoin?: (peer: RelayPeerInfo) => void;
  onPeerLeave?: (slug: string) => void;
  onHostChange?: (hostSlug: string | null) => void;
}

export interface RelayConnectionOptions extends RelayCallbacks {
  room: string;
  slug: string;
  role: 'host' | 'client';
  base?: string;
}

export interface RelayConnection {
  sendTo(slug: string, payload: any): boolean;
  sendAll(payload: any): boolean;
  close(): void;
  isOpen(): boolean;
  getHostSlug(): string | null;
  getBase(): string;
}

/** Normalises an override base URL (https → wss, no trailing slash). */
export function normalizeRelayBase(input: string): string {
  let base = String(input == null ? '' : input).trim();
  if (!base) return '';
  if (base.indexOf('https://') === 0) base = 'wss://' + base.slice(8);
  else if (base.indexOf('http://') === 0) base = 'ws://' + base.slice(7);
  while (base.length > 1 && base.charAt(base.length - 1) === '/') base = base.slice(0, base.length - 1);
  return base;
}

export function getRelayBase(): string {
  const w = typeof window !== 'undefined' ? (window as any) : null;
  const custom = w && typeof w.HILO_RELAY_URL === 'string' ? normalizeRelayBase(w.HILO_RELAY_URL) : '';
  return custom || DEFAULT_RELAY_BASE;
}

export function relayDisabled(): boolean {
  const w = typeof window !== 'undefined' ? (window as any) : null;
  return !!(w && w.HILO_DISABLE_RELAY === true);
}

export function relayNamespace(roomCode: string): string {
  return RELAY_NAMESPACE_PREFIX + normalizeRoomCode(roomCode).toLowerCase();
}

export function relayRoomUrl(roomCode: string, base?: string): string {
  const b = base ? normalizeRelayBase(base) : getRelayBase();
  return b + '/rooms/' + relayNamespace(roomCode);
}

export function isHostSlug(slug: string | null | undefined): boolean {
  return !!slug && String(slug).indexOf(RELAY_HOST_PREFIX) === 0;
}

const SLUG_CHARS = 'abcdefghijkmnpqrstuvwxyz23456789';

export function randomSlugPart(len: number): string {
  let out = '';
  let i = 0;
  for (i = 0; i < len; i++) out += SLUG_CHARS.charAt(Math.floor(Math.random() * SLUG_CHARS.length) % SLUG_CHARS.length);
  return out;
}

function closeReasonText(code: number): string {
  if (code === 4001) return 'room_locked';
  if (code === 4002) return 'invalid_ticket';
  if (code === 4003) return 'room_full';
  if (code === 4004) return 'slug_taken';
  if (code === 4005) return 'invalid_slug';
  if (code === 4006) return 'invalid_namespace';
  if (code === 4007) return 'reserved_namespace';
  return 'closed';
}

export function createRelayConnection(opts: RelayConnectionOptions): RelayConnection {
  const role = opts.role;
  const selfSlug = opts.slug;
  const base = opts.base ? normalizeRelayBase(opts.base) : getRelayBase();
  const url = base + '/rooms/' + relayNamespace(opts.room);
  let ws: any = null;
  let opened = false;
  let done = false;
  let hostSlug: string | null = null;
  let seq = 0;
  let hbTimer: any = null;
  let hbSentAt = 0;
  let hbWaiting = false;

  function clearHeartbeat(): void {
    if (hbTimer) {
      clearInterval(hbTimer);
      hbTimer = null;
    }
  }

  function startHeartbeat(): void {
    clearHeartbeat();
    hbTimer = setInterval(function () {
      if (done || !ws || ws.readyState !== 1) return;
      if (hbWaiting) {
        if (Date.now() - hbSentAt > 6000) {
          fail('timeout', 'Der Relay antwortet nicht.');
          return;
        }
        return;
      }
      hbWaiting = true;
      hbSentAt = Date.now();
      try {
        ws.send('ping');
      } catch (e) {
        fail('timeout', 'Der Relay antwortet nicht.');
      }
    }, 12000);
  }

  function teardown(): void {
    clearHeartbeat();
    const sock = ws;
    ws = null;
    if (sock) {
      try { sock.onopen = null; } catch (e) { /* ignore */ }
      try { sock.onmessage = null; } catch (e) { /* ignore */ }
      try { sock.onerror = null; } catch (e) { /* ignore */ }
      try { sock.onclose = null; } catch (e) { /* ignore */ }
      try { sock.close(); } catch (e) { /* ignore */ }
    }
  }

  function finish(reason: string): void {
    if (done) return;
    done = true;
    teardown();
    if (opts.onClose) opts.onClose(reason);
  }

  function fail(reason: string, message?: string): void {
    if (done) return;
    if (message && opts.onError) opts.onError(message);
    finish(reason);
  }

  function sendEnvelope(to: string, payload: any): boolean {
    if (done || !ws || ws.readyState !== 1) return false;
    seq += 1;
    const msg = {
      v: 1,
      id: (role === 'host' ? 't' : 'p') + String(seq) + '-' + selfSlug,
      kind: 'message',
      to: to,
      encrypted: false,
      payload: payload,
    };
    try {
      ws.send(JSON.stringify(msg));
      return true;
    } catch (e) {
      return false;
    }
  }

  function pickHost(peers: RelayPeerInfo[]): string | null {
    if (!peers) return null;
    let i = 0;
    for (i = 0; i < peers.length; i++) {
      const p = peers[i];
      if (!p || !p.slug) continue;
      if (p.slug !== selfSlug && isHostSlug(p.slug)) return p.slug;
    }
    return null;
  }

  function handleFrame(raw: string): void {
    if (raw === 'pong') {
      hbWaiting = false;
      return;
    }
    if (raw === 'ping') return;
    let msg: any;
    try {
      msg = JSON.parse(raw);
    } catch (e) {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    const type = String(msg.type || '');
    if (type === 'welcome') {
      opened = true;
      const peers: RelayPeerInfo[] = msg.peers && typeof msg.peers.length === 'number' ? msg.peers : [];
      let conflict = false;
      if (role === 'client') {
        hostSlug = pickHost(peers);
      } else {
        let i = 0;
        for (i = 0; i < peers.length; i++) {
          const p = peers[i];
          if (p && p.slug && p.slug !== selfSlug && isHostSlug(p.slug)) conflict = true;
        }
      }
      startHeartbeat();
      opts.onOpen({ hostSlug: hostSlug, conflict: conflict });
      return;
    }
    if (type === 'peer:join') {
      const peer: RelayPeerInfo = msg.peer;
      if (!peer || !peer.slug || peer.slug === selfSlug) return;
      if (role === 'client') {
        if (isHostSlug(peer.slug) && hostSlug !== peer.slug) {
          hostSlug = peer.slug;
          if (opts.onHostChange) opts.onHostChange(hostSlug);
        }
      } else if (opts.onPeerJoin) {
        opts.onPeerJoin(peer);
      }
      return;
    }
    if (type === 'peer:leave') {
      const peer: RelayPeerInfo = msg.peer;
      if (!peer || !peer.slug) return;
      if (role === 'client') {
        if (peer.slug === hostSlug) {
          hostSlug = null;
          if (opts.onHostChange) opts.onHostChange(null);
        }
      } else if (opts.onPeerLeave) {
        opts.onPeerLeave(peer.slug);
      }
      return;
    }
    if (type === 'error') {
      const text = String(msg.message || msg.code || 'Relay-Fehler.');
      if (!opened) {
        fail('relay_error', text);
      } else if (opts.onError) {
        opts.onError(text);
      }
      return;
    }
    if (type) return; // receipt, peer:update etc.
    if (msg.kind === 'message') {
      const from = String(msg.from || '');
      if (!from || from === selfSlug) return;
      opts.onMessage(from, msg.payload);
    }
  }

  try {
    ws = new WebSocket(url);
  } catch (e) {
    setTimeout(function () { fail('unsupported', 'WebSocket ist nicht verfügbar.'); }, 0);
    return {
      sendTo: function () { return false; },
      sendAll: function () { return false; },
      close: function () { done = true; },
      isOpen: function () { return false; },
      getHostSlug: function () { return null; },
      getBase: function () { return base; },
    };
  }

  ws.onopen = function () {
    if (done) return;
    try {
      ws.send(JSON.stringify({ type: 'hello', slug: selfSlug, description: role === 'host' ? 'HiLo TV' : 'HiLo Handy' }));
    } catch (e) {
      fail('connect_failed', 'Relay nicht erreichbar.');
    }
  };
  ws.onmessage = function (ev: any) {
    if (done) return;
    const data = ev && ev.data;
    if (typeof data === 'string') handleFrame(data);
  };
  ws.onerror = function () {
    if (done) return;
    if (!opened) fail('connect_failed', 'Relay nicht erreichbar.');
  };
  ws.onclose = function (ev: any) {
    if (done) return;
    const code = ev && typeof ev.code === 'number' ? ev.code : 0;
    finish(code >= 4000 ? closeReasonText(code) : (opened ? 'closed' : 'connect_failed'));
  };

  return {
    sendTo: function (slug: string, payload: any): boolean {
      if (!slug) return false;
      if (role === 'client' && !hostSlug && !isHostSlug(slug)) return false;
      return sendEnvelope(slug, payload);
    },
    sendAll: function (payload: any): boolean {
      return sendEnvelope('*', payload);
    },
    close: function (): void {
      if (done) return;
      done = true;
      teardown();
    },
    isOpen: function (): boolean {
      return opened && !done;
    },
    getHostSlug: function (): string | null {
      return hostSlug;
    },
    getBase: function (): string {
      return base;
    },
  };
}
