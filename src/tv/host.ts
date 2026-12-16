// TV host: owns the authoritative GameState and the PeerJS host peer.
// Phones connect directly to this peer via WebRTC data channels.

import {
  GameAction,
  GameState,
  applyAction,
  autoPlayOfflineTurn,
  autoRevealForOfflinePlayer,
  canStartGame,
  createLobby,
  findResumablePlayer,
  joinLobby,
  newGame,
  nextRound,
  removeLobbyPlayer,
  setPlayerConnected,
  startGame,
} from '../shared/engine';
import { GameView, buildView, getTvView } from '../shared/views';
import {
  ClientToHost,
  HostToClient,
  generateRoomCode,
  getPeerOptions,
  peerIdForRoom,
  safeParseMessage,
} from '../shared/protocol';

export type HostStatus = 'connecting' | 'ready' | 'signaling-lost';

export interface HostCallbacks {
  onView(view: GameView): void;
  onRoomCode(code: string): void;
  onStatus(status: HostStatus): void;
  onError(message: string): void;
}

export interface HostHandle {
  startGame(): void;
  nextRound(): void;
  newGame(): void;
  removePlayer(playerId: string): void;
  autoRevealOffline(playerId: string): void;
  autoPlayOffline(): void;
  close(): void;
  getRoomCode(): string;
  getState(): GameState;
}

interface ConnEntry {
  conn: any;
  playerId: string | null;
  welcomed: boolean;
}

export function createHost(initialRoomCode: string | null, cb: HostCallbacks): HostHandle {
  let roomCode = initialRoomCode || generateRoomCode();
  const state = createLobby(roomCode);
  let peer: any = null;
  let closing = false;
  let entries: ConnEntry[] = [];
  const playerConns: { [playerId: string]: any } = {};
  let reconnectTimer: any = null;
  let fallbackTimer: any = null;
  let openTimer: any = null;
  let hostReconnectAttempts = 0;
  let codeRetries = 0;

  function send(entry: ConnEntry, msg: HostToClient): void {
    try {
      entry.conn.send(msg);
    } catch (e) {
      // The close handler cleans up dead connections.
    }
  }

  function sendToPlayer(playerId: string, msg: HostToClient): void {
    const conn = playerConns[playerId];
    if (!conn) return;
    const entry = findEntryByConn(conn);
    if (entry) send(entry, msg);
  }

  function findEntryByConn(conn: any): ConnEntry | null {
    let i = 0;
    for (i = 0; i < entries.length; i++) {
      if (entries[i].conn === conn) return entries[i];
    }
    return null;
  }

  function broadcast(): void {
    cb.onView(getTvView(state));
    let i = 0;
    for (i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (!entry.welcomed || !entry.playerId) continue;
      try {
        entry.conn.send({ t: 'state', view: buildView(state, entry.playerId) });
      } catch (e) {
        // Ignore; close handler takes care of it.
      }
    }
  }

  function detachEntry(entry: ConnEntry): void {
    if (entry.playerId && playerConns[entry.playerId] === entry.conn) {
      delete playerConns[entry.playerId];
      const player = setPlayerConnected(state, entry.playerId, false);
      if (player) broadcast();
    }
    entry.playerId = null;
    entry.welcomed = false;
  }

  function closeEntry(entry: ConnEntry, delayMs: number): void {
    setTimeout(function () {
      try {
        entry.conn.close();
      } catch (e) { /* ignore */ }
    }, delayMs);
  }

  function handleJoin(entry: ConnEntry, msg: any): void {
    if (entry.playerId) return; // already seated on this connection

    const wantsResume = !!(msg.playerId && msg.resumeToken);
    if (wantsResume) {
      const existing = findResumablePlayer(state, String(msg.playerId), String(msg.resumeToken));
      if (!existing) {
        send(entry, {
          t: 'rejected',
          code: 'session_expired',
          message: 'Dein Platz ist nicht mehr frei. Tritt neu bei.',
        });
        closeEntry(entry, 900);
        return;
      }
      const oldConn = playerConns[existing.id];
      if (oldConn && oldConn !== entry.conn) {
        const oldEntry = findEntryByConn(oldConn);
        if (oldEntry) {
          oldEntry.playerId = null;
          oldEntry.welcomed = false;
        }
        try {
          oldConn.close();
        } catch (e) { /* ignore */ }
      }
      const wasConnected = existing.connected;
      entry.playerId = existing.id;
      entry.welcomed = true;
      playerConns[existing.id] = entry.conn;
      setPlayerConnected(state, existing.id, true);
      send(entry, {
        t: 'welcome',
        playerId: existing.id,
        resumeToken: existing.resumeToken,
        view: buildView(state, existing.id),
        resumed: true,
      });
      if (wasConnected) {
        // The old connection is being replaced; clients and TV still get fresh views.
        broadcast();
      } else {
        broadcast();
      }
      return;
    }

    if (state.phase !== 'lobby') {
      send(entry, {
        t: 'rejected',
        code: 'in_progress',
        message: 'Das Spiel läuft bereits. Wer schon dabei ist, kommt über seinen gespeicherten Zug zurück.',
      });
      closeEntry(entry, 900);
      return;
    }

    const res = joinLobby(state, String(msg.name == null ? '' : msg.name));
    if (!res.ok) {
      send(entry, { t: 'rejected', code: res.code, message: res.error });
      if (res.code === 'in_progress' || res.code === 'room_full') closeEntry(entry, 900);
      return;
    }
    entry.playerId = res.player.id;
    entry.welcomed = true;
    playerConns[res.player.id] = entry.conn;
    send(entry, {
      t: 'welcome',
      playerId: res.player.id,
      resumeToken: res.player.resumeToken,
      view: buildView(state, res.player.id),
      resumed: false,
    });
    broadcast();
  }

  function sanitizeAction(raw: any, playerId: string): GameAction | null {
    if (!raw || typeof raw !== 'object') return null;
    const type = String(raw.type || '');
    if (type === 'revealInitial') {
      const cells: number[] = [];
      if (raw.cells && typeof raw.cells.length === 'number' && raw.cells.length === 2) {
        cells.push(raw.cells[0]);
        cells.push(raw.cells[1]);
      }
      return { type: 'revealInitial', playerId: playerId, cells: cells };
    }
    if (type === 'draw' || type === 'takeDiscard') {
      return { type: type, playerId: playerId };
    }
    if (type === 'swap' || type === 'discardReveal') {
      return { type: type, playerId: playerId, index: raw.index };
    }
    return null;
  }

  function handleMessage(entry: ConnEntry, raw: any): void {
    const msg = safeParseMessage(raw) as any;
    if (!msg || typeof msg !== 'object') return;
    const type = String(msg.t || '');
    if (type === 'ping') {
      send(entry, { t: 'pong', n: msg.n });
      return;
    }
    if (type === 'join') {
      handleJoin(entry, msg);
      return;
    }
    if (type === 'action') {
      if (!entry.playerId) return;
      const action = sanitizeAction(msg.action, entry.playerId);
      if (!action) {
        send(entry, { t: 'error', code: 'bad_action', message: 'Unbekannte Aktion.' });
        return;
      }
      const res = applyAction(state, action, Math.random);
      if (!res.ok) {
        send(entry, { t: 'error', code: res.code, message: res.error });
        // Resync the actor with the authoritative state (e.g. after a double tap).
        send(entry, { t: 'state', view: buildView(state, entry.playerId) });
        return;
      }
      broadcast();
    }
  }

  function handleConnection(conn: any): void {
    const entry: ConnEntry = { conn: conn, playerId: null, welcomed: false };
    entries.push(entry);

    conn.on('data', function (raw: any) {
      handleMessage(entry, raw);
    });
    conn.on('close', function () {
      const idx = entries.indexOf(entry);
      if (idx >= 0) entries.splice(idx, 1);
      detachEntry(entry);
    });
    conn.on('error', function () {
      // A close event follows; make sure we clean up even if it does not.
      const idx = entries.indexOf(entry);
      if (idx >= 0) entries.splice(idx, 1);
      detachEntry(entry);
    });
  }

  function closePeer(): void {
    if (openTimer) { clearTimeout(openTimer); openTimer = null; }
    const old = peer;
    peer = null;
    if (!old) return;
    try {
      old.removeAllListeners();
    } catch (e) { /* ignore */ }
    try {
      old.destroy();
    } catch (e) { /* ignore */ }
  }

  function scheduleReconnect(p: any): void {
    if (closing || reconnectTimer) return;
    const attempt = hostReconnectAttempts;
    hostReconnectAttempts += 1;
    const delay = attempt === 0 ? 1200 : Math.min(1200 * Math.pow(1.8, attempt), 6000);
    reconnectTimer = setTimeout(function () {
      reconnectTimer = null;
      if (closing || p !== peer) return;
      if (p && !p.destroyed && p._hiloOpened && p.disconnected) {
        // Try the cheap signaling reconnect first; recreate if it does not open.
        p._hiloOpened = false;
        try {
          p.reconnect();
        } catch (e) {
          recreatePeer();
          return;
        }
        if (fallbackTimer) clearTimeout(fallbackTimer);
        fallbackTimer = setTimeout(function () {
          fallbackTimer = null;
          if (closing || p !== peer) return;
          if (!p || p.destroyed || p.disconnected || !p._hiloOpened) recreatePeer();
        }, 5000);
      } else {
        recreatePeer();
      }
    }, delay);
  }

  function recreatePeer(): void {
    if (closing) return;
    if (fallbackTimer) { clearTimeout(fallbackTimer); fallbackTimer = null; }
    // Existing data connections are kept in memory; phones reconnect with their token.
    closePeer();
    openPeer();
  }

  function openPeer(): void {
    cb.onStatus('connecting');
    let p: any;
    try {
      p = new Peer(peerIdForRoom(roomCode), getPeerOptions());
    } catch (e) {
      cb.onStatus('signaling-lost');
      scheduleReconnect(peer);
      return;
    }
    peer = p;
    p._hiloOpened = false;
    if (openTimer) clearTimeout(openTimer);
    openTimer = setTimeout(function () {
      openTimer = null;
      if (closing || p !== peer || p._hiloOpened) return;
      cb.onStatus('signaling-lost');
      scheduleReconnect(p);
    }, 12000);

    p.on('open', function () {
      if (p !== peer) return;
      p._hiloOpened = true;
      hostReconnectAttempts = 0;
      codeRetries = 0;
      if (openTimer) { clearTimeout(openTimer); openTimer = null; }
      if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
      if (fallbackTimer) { clearTimeout(fallbackTimer); fallbackTimer = null; }
      cb.onStatus('ready');
      broadcast();
    });

    p.on('connection', function (conn: any) {
      if (p !== peer) {
        try { conn.close(); } catch (e) { /* ignore */ }
        return;
      }
      handleConnection(conn);
    });

    p.on('disconnected', function () {
      if (p !== peer || closing) return;
      cb.onStatus('signaling-lost');
      scheduleReconnect(p);
    });

    p.on('close', function () {
      if (p !== peer || closing) return;
      cb.onStatus('signaling-lost');
      scheduleReconnect(p);
    });

    p.on('error', function (err: any) {
      if (p !== peer || closing) return;
      const type = err && err.type ? String(err.type) : 'unknown';
      if (type === 'unavailable-id' && !p._hiloOpened && state.players.length === 0 && codeRetries < 6) {
        // Collision with an existing public room code: pick a fresh one.
        codeRetries++;
        roomCode = generateRoomCode();
        state.roomCode = roomCode;
        cb.onRoomCode(roomCode);
        closePeer();
        openPeer();
        return;
      }
      cb.onStatus('signaling-lost');
      scheduleReconnect(p);
    });
  }

  openPeer();
  cb.onRoomCode(roomCode);
  cb.onStatus('connecting');
  cb.onView(getTvView(state));

  return {
    startGame: function (): void {
      if (!canStartGame(state)) {
        if (state.players.length < 2) cb.onError('Ihr braucht mindestens 2 Spieler.');
        else if (state.players.length > 6) cb.onError('Es sind höchstens 6 Spieler.');
        else cb.onError('Wartet, bis alle Spieler verbunden sind.');
        return;
      }
      const res = startGame(state, Math.random);
      if (!res.ok) {
        cb.onError(res.error);
        return;
      }
      broadcast();
    },
    nextRound: function (): void {
      const res = nextRound(state, Math.random);
      if (!res.ok) {
        cb.onError(res.error);
        return;
      }
      broadcast();
    },
    newGame: function (): void {
      const res = newGame(state, Math.random);
      if (!res.ok) {
        cb.onError(res.error);
        return;
      }
      broadcast();
    },
    removePlayer: function (playerId: string): void {
      const res = removeLobbyPlayer(state, playerId, true);
      if (!res.ok) {
        cb.onError(res.error);
        return;
      }
      const conn = playerConns[playerId];
      if (conn) {
        const entry = findEntryByConn(conn);
        if (entry) {
          entry.playerId = null;
          entry.welcomed = false;
        }
        delete playerConns[playerId];
        try { conn.close(); } catch (e) { /* ignore */ }
      }
      broadcast();
    },
    autoRevealOffline: function (playerId: string): void {
      const res = autoRevealForOfflinePlayer(state, playerId);
      if (!res.ok) {
        cb.onError(res.error);
        return;
      }
      broadcast();
    },
    autoPlayOffline: function (): void {
      const res = autoPlayOfflineTurn(state, Math.random);
      if (!res.ok) {
        cb.onError(res.error);
        return;
      }
      broadcast();
    },
    close: function (): void {
      closing = true;
      if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
      if (fallbackTimer) { clearTimeout(fallbackTimer); fallbackTimer = null; }
      if (openTimer) { clearTimeout(openTimer); openTimer = null; }
      entries.forEach(function (entry) {
        try { entry.conn.close(); } catch (e) { /* ignore */ }
      });
      entries = [];
      closePeer();
    },
    getRoomCode: function (): string {
      return roomCode;
    },
    getState: function (): GameState {
      return state;
    },
  };
}
