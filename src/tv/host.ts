// TV host: owns the authoritative GameState and reaches phones in two ways:
//  1. Room relay over outgoing wss on port 443 (no WebRTC/TURN, works behind
//     any NAT and in every Chrome). Primary path.
//  2. PeerJS WebRTC data channels (direct / STUN / optional TURN). Kept as a
//     second independent path so nothing that worked before breaks.
// Phones can arrive on either path; both feed the same join/action handling.

import {
  EngineResult,
  GameAction,
  GameState,
  addBot,
  applyAction,
  autoPlayOfflineTurn,
  autoRevealForOfflinePlayer,
  canStartGame,
  STARTER_SPIN_MS,
  createLobby,
  findPlayer,
  findResumablePlayer,
  finishStarterSpin,
  joinLobby,
  newGame,
  nextRound,
  removeLobbyPlayer,
  setPlayerConnected,
  startGame,
} from '../shared/engine';
import {
  RelayConnection,
  createRelayConnection,
  randomSlugPart,
  relayDisabled,
} from '../shared/relay';
import {
  applyBotStep,
  botDecisionKey,
  botStepDelay,
  nextBotDecision,
} from '../shared/bot';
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
export type LinkState = 'connecting' | 'ready' | 'lost';

export interface HostLinkInfo {
  relay: LinkState;
  peerjs: LinkState;
  relayAttempt: number;
  peerjsAttempt: number;
  relayError: string;
  peerjsError: string;
}

export interface HostCallbacks {
  onView(view: GameView): void;
  onRoomCode(code: string): void;
  onStatus(status: HostStatus): void;
  onError(message: string): void;
  onLinks?(info: HostLinkInfo): void;
}

export interface HostHandle {
  startGame(): void;
  nextRound(): void;
  newGame(): void;
  addBot(): void;
  removePlayer(playerId: string): void;
  autoRevealOffline(playerId: string): void;
  autoPlayOffline(): void;
  close(): void;
  getRoomCode(): string;
  getState(): GameState;
  getLinks(): HostLinkInfo;
}

interface ConnEntry {
  conn: any;
  playerId: string | null;
  welcomed: boolean;
}

function relayReasonText(reason: string): string {
  if (reason === 'timeout') return 'Relay antwortet nicht';
  if (reason === 'slug_taken') return 'Relay-Kennung belegt';
  if (reason === 'room_full') return 'Relay-Raum ist voll';
  if (reason === 'room_locked') return 'Relay-Raum ist gesperrt';
  if (reason === 'unsupported') return 'WebSocket nicht verfügbar';
  return 'Relay nicht erreichbar';
}

function peerErrorText(type: string): string {
  if (type === 'browser-incompatible') return 'WebRTC nicht verfügbar';
  if (type === 'network' || type === 'server-error' || type === 'socket-error' || type === 'socket-closed') {
    return 'PeerJS-Server nicht erreichbar';
  }
  if (type === 'unavailable-id') return 'Raumcode belegt';
  return 'Direktverbindung fehlgeschlagen';
}

export function createHost(initialRoomCode: string | null, cb: HostCallbacks): HostHandle {
  let roomCode = initialRoomCode || generateRoomCode();
  const state = createLobby(roomCode);
  let closing = false;
  let entries: ConnEntry[] = [];
  const playerConns: { [playerId: string]: any } = {};

  // PeerJS / WebRTC path
  let peer: any = null;
  let reconnectTimer: any = null;
  let fallbackTimer: any = null;
  let openTimer: any = null;
  let hostReconnectAttempts = 0;

  // Relay path
  let relayConn: RelayConnection | null = null;
  let relayTimer: any = null;
  let relayGen = 0;
  let relayAttempt = 0;
  let relayState: LinkState = 'connecting';
  let relayError = '';
  const relayConns: { [slug: string]: any } = {};

  // PeerJS status
  let peerState: LinkState = 'connecting';
  let peerAttempt = 0;
  let peerError = '';

  let codeRetries = 0;
  let hostStatus: HostStatus = 'connecting';

  // Bots
  let botTimer: any = null;
  let botSig = '';

  // Starter wheel: the host owns the result and the timing of the spin phase.
  let spinTimer: any = null;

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
    scheduleSpinFinish();
    scheduleBots();
  }

  /**
   * Keeps the authoritative spin phase on screen for STARTER_SPIN_MS, then
   * hands the first turn to the wheel winner. No phone input is needed, so
   * bot and offline rounds run exactly the same way.
   */
  function scheduleSpinFinish(): void {
    if (closing) return;
    if (state.phase !== 'spin') {
      if (spinTimer) {
        clearTimeout(spinTimer);
        spinTimer = null;
      }
      return;
    }
    if (spinTimer) return;
    const roundAtStart = state.roundNumber;
    const winnerAtStart = state.starterId;
    const totalMs = state.starterSpin && state.starterSpin.totalMs ? state.starterSpin.totalMs : STARTER_SPIN_MS;
    spinTimer = setTimeout(function () {
      spinTimer = null;
      if (closing) return;
      if (state.phase !== 'spin' || state.roundNumber !== roundAtStart || state.starterId !== winnerAtStart) {
        scheduleSpinFinish();
        return;
      }
      finishStarterSpin(state);
      broadcast();
    }, totalMs);
  }

  function detachEntry(entry: ConnEntry): void {
    if (entry.playerId && playerConns[entry.playerId] === entry.conn) {
      delete playerConns[entry.playerId];
      const player = setPlayerConnected(state, entry.playerId, false);
      if (player && player.connected === false) broadcast();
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
    if (type === 'resolveHilo') {
      if (raw.direction !== 'horizontal' && raw.direction !== 'vertical') return null;
      return { type: 'resolveHilo', playerId: playerId, direction: raw.direction };
    }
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

  function hostPlayerId(): string | null {
    return state.players.length > 0 ? state.players[0].id : null;
  }

  function doStart(): EngineResult {
    if (!canStartGame(state)) {
      if (state.players.length < 2) return { ok: false, code: 'too_few_players', error: 'Ihr braucht mindestens 2 Spieler.' };
      if (state.players.length > 6) return { ok: false, code: 'too_many_players', error: 'Es sind höchstens 6 Spieler.' };
      return { ok: false, code: 'player_offline', error: 'Wartet, bis alle Spieler verbunden sind.' };
    }
    return startGame(state, Math.random);
  }

  function doNextRound(): EngineResult {
    return nextRound(state, Math.random);
  }

  function doNewGame(): EngineResult {
    return newGame(state, Math.random);
  }

  function doAddBot(): EngineResult {
    const res = addBot(state);
    if (!res.ok) return res;
    return { ok: true };
  }

  function doRemovePlayer(playerId: string): EngineResult {
    const res = removeLobbyPlayer(state, playerId, true);
    if (!res.ok) return res;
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
    return { ok: true };
  }

  function doAutoReveal(playerId: string): EngineResult {
    return autoRevealForOfflinePlayer(state, playerId);
  }

  function doAutoPlay(): EngineResult {
    return autoPlayOfflineTurn(state, Math.random);
  }

  function doAutoHilo(): EngineResult {
    const ph = state.pendingHilo;
    if (!ph) return { ok: false, code: 'no_hilo_choice', error: 'Es gibt keine offene HiLo-Auswahl.' };
    return applyAction(state, { type: 'resolveHilo', playerId: ph.playerId, direction: 'vertical' }, Math.random);
  }

  function handleHostCommand(entry: ConnEntry, msg: any): void {
    if (!entry.playerId) return;
    const hostPid = hostPlayerId();
    if (!hostPid || entry.playerId !== hostPid) {
      send(entry, { t: 'error', code: 'not_host', message: 'Nur der Host steuert das Spiel.' });
      return;
    }
    const command = String(msg.command || '');
    let res: EngineResult;
    if (command === 'start') res = doStart();
    else if (command === 'nextRound') res = doNextRound();
    else if (command === 'newGame') res = doNewGame();
    else if (command === 'addBot') res = doAddBot();
    else if (command === 'removePlayer') res = doRemovePlayer(String(msg.playerId || ''));
    else if (command === 'autoReveal') res = doAutoReveal(String(msg.playerId || ''));
    else if (command === 'autoPlay') res = doAutoPlay();
    else if (command === 'autoHilo') res = doAutoHilo();
    else {
      send(entry, { t: 'error', code: 'bad_command', message: 'Unbekannter Befehl.' });
      return;
    }
    if (!res.ok) {
      send(entry, { t: 'error', code: res.code, message: res.error });
      send(entry, { t: 'state', view: buildView(state, entry.playerId) });
      return;
    }
    broadcast();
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
    if (type === 'host') {
      handleHostCommand(entry, msg);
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

  // -------------------------------------------------------------------------
  // Bots
  // -------------------------------------------------------------------------

  function clearBotTimer(): void {
    if (botTimer) {
      clearTimeout(botTimer);
      botTimer = null;
    }
    botSig = '';
  }

  function scheduleBots(): void {
    if (closing) return;
    const decision = nextBotDecision(state);
    const sig = botDecisionKey(state, decision);
    if (!decision || !sig) {
      if (botTimer) clearBotTimer();
      else botSig = '';
      return;
    }
    if (botTimer && sig === botSig) return;
    if (botTimer) clearTimeout(botTimer);
    botSig = sig;
    const delay = botStepDelay(decision.kind, Math.random);
    botTimer = setTimeout(function () {
      botTimer = null;
      if (closing) return;
      const now = nextBotDecision(state);
      if (!now || botDecisionKey(state, now) !== sig) {
        botSig = '';
        scheduleBots();
        return;
      }
      const res = applyBotStep(state, Math.random);
      botSig = '';
      if (!res.ok) {
        // Last resort so a bot can never stall the table.
        const bot = findPlayer(state, now.playerId);
        if (bot) {
          const prevConnected = bot.connected;
          bot.connected = false;
          let done = false;
          if (state.phase === 'reveal2') done = autoRevealForOfflinePlayer(state, now.playerId).ok;
          else if (state.phase === 'playing') done = autoPlayOfflineTurn(state, Math.random).ok;
          bot.connected = prevConnected;
          if (done) {
            broadcast();
            return;
          }
        }
      }
      broadcast();
    }, delay);
  }

  // -------------------------------------------------------------------------
  // Relay transport (WebSocket)
  // -------------------------------------------------------------------------

  function createRelayConnAdapter(slug: string): any {
    const listeners: { [evt: string]: any[] } = { data: [], close: [], error: [] };
    let closed = false;

    function fire(evt: string, arg?: any): void {
      const list = (listeners[evt] || []).slice();
      let i = 0;
      for (i = 0; i < list.length; i++) {
        try { list[i](arg); } catch (e) { /* ignore */ }
      }
    }

    const adapter: any = {
      open: true,
      send: function (msg: any): void {
        if (closed || !relayConn) return;
        relayConn.sendTo(slug, msg);
      },
      close: function (): void {
        if (closed) return;
        closed = true;
        adapter.open = false;
        if (relayConns[slug] === adapter) delete relayConns[slug];
        fire('close');
      },
      on: function (evt: string, fn: any): void {
        if (!listeners[evt]) listeners[evt] = [];
        listeners[evt].push(fn);
      },
      emitData: function (raw: any): void {
        if (!closed) fire('data', raw);
      },
      emitRemoteClose: function (): void {
        if (closed) return;
        closed = true;
        adapter.open = false;
        if (relayConns[slug] === adapter) delete relayConns[slug];
        fire('close');
      },
    };
    return adapter;
  }

  function relayConnFor(slug: string): any {
    if (relayConns[slug]) return relayConns[slug];
    const adapter = createRelayConnAdapter(slug);
    relayConns[slug] = adapter;
    handleConnection(adapter);
    return adapter;
  }

  function detachRelayConns(): void {
    const slugs: string[] = [];
    let key = '';
    for (key in relayConns) {
      if (Object.prototype.hasOwnProperty.call(relayConns, key)) slugs.push(key);
    }
    let i = 0;
    for (i = 0; i < slugs.length; i++) {
      const c = relayConns[slugs[i]];
      if (c) c.emitRemoteClose();
    }
    for (key in relayConns) {
      if (Object.prototype.hasOwnProperty.call(relayConns, key)) delete relayConns[key];
    }
  }

  function closeRelay(): void {
    relayGen += 1;
    if (relayTimer) {
      clearTimeout(relayTimer);
      relayTimer = null;
    }
    detachRelayConns();
    const old = relayConn;
    relayConn = null;
    if (old) {
      try { old.close(); } catch (e) { /* ignore */ }
    }
  }

  function scheduleRelayReconnect(): void {
    if (closing || relayTimer) return;
    const attempt = Math.max(0, relayAttempt - 1);
    const delay = Math.min(600 * Math.pow(1.8, attempt), 5000);
    relayTimer = setTimeout(function () {
      relayTimer = null;
      if (closing) return;
      openRelay();
    }, Math.max(500, delay));
  }

  function openRelay(): void {
    if (closing) return;
    if (relayDisabled()) {
      relayState = 'lost';
      relayError = 'Relay deaktiviert';
      updateLinks();
      return;
    }
    relayAttempt += 1;
    relayState = 'connecting';
    relayError = '';
    updateLinks();
    const myGen = relayGen;
    const attemptRoom = roomCode;
    const slug = 'tv-' + randomSlugPart(6);
    let rc: RelayConnection;
    try {
      rc = createRelayConnection({
        room: attemptRoom,
        slug: slug,
        role: 'host',
        onOpen: function (info: any): void {
          if (closing || relayConn !== rc || myGen !== relayGen) return;
          if (info.conflict && state.players.length === 0 && codeRetries < 6) {
            rotateRoom();
            return;
          }
          relayState = 'ready';
          relayAttempt = 0;
          relayError = '';
          updateLinks();
        },
        onClose: function (reason: string): void {
          if (closing || relayConn !== rc || myGen !== relayGen) return;
          relayConn = null;
          relayState = 'lost';
          relayError = relayReasonText(reason);
          detachRelayConns();
          updateLinks();
          scheduleRelayReconnect();
        },
        onError: function (message: string): void {
          if (closing || relayConn !== rc || myGen !== relayGen) return;
          relayError = message || relayError;
          updateLinks();
        },
        onMessage: function (from: string, payload: any): void {
          if (closing || relayConn !== rc || myGen !== relayGen) return;
          if (!from) return;
          const conn = relayConnFor(from);
          conn.emitData(payload);
        },
        onPeerLeave: function (peerSlug: string): void {
          if (closing || relayConn !== rc || myGen !== relayGen) return;
          const c = relayConns[peerSlug];
          if (c) c.emitRemoteClose();
        },
      });
    } catch (e) {
      relayState = 'lost';
      relayError = 'Relay nicht erreichbar';
      updateLinks();
      scheduleRelayReconnect();
      return;
    }
    relayConn = rc;
  }

  // -------------------------------------------------------------------------
  // PeerJS transport
  // -------------------------------------------------------------------------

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

  function setPeerLost(message: string): void {
    peerState = 'lost';
    if (message) peerError = message;
    updateLinks();
  }

  function openPeer(): void {
    if (closing) return;
    peerAttempt += 1;
    peerState = 'connecting';
    peerError = '';
    updateLinks();
    let p: any;
    try {
      p = new Peer(peerIdForRoom(roomCode), getPeerOptions());
    } catch (e) {
      const msg = e && (e as any).message ? String((e as any).message) : '';
      if (msg.indexOf('WebRTC') >= 0) {
        setPeerLost('WebRTC nicht verfügbar');
        return;
      }
      setPeerLost('Direktverbindung nicht verfügbar');
      scheduleReconnect(peer);
      return;
    }
    peer = p;
    p._hiloOpened = false;
    if (openTimer) clearTimeout(openTimer);
    openTimer = setTimeout(function () {
      openTimer = null;
      if (closing || p !== peer || p._hiloOpened) return;
      setPeerLost('Direktverbindung antwortet nicht');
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
      peerState = 'ready';
      peerAttempt = 0;
      peerError = '';
      updateLinks();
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
      setPeerLost('Direktverbindung getrennt');
      scheduleReconnect(p);
    });

    p.on('close', function () {
      if (p !== peer || closing) return;
      setPeerLost('Direktverbindung getrennt');
      scheduleReconnect(p);
    });

    p.on('error', function (err: any) {
      if (p !== peer || closing) return;
      const type = err && err.type ? String(err.type) : 'unknown';
      if (type === 'unavailable-id' && !p._hiloOpened && state.players.length === 0 && codeRetries < 6) {
        // Collision with an existing room code: pick a fresh one.
        rotateRoom();
        return;
      }
      setPeerLost(peerErrorText(type));
      if (type === 'browser-incompatible') return; // WebRTC is missing for good; the relay stays.
      scheduleReconnect(p);
    });
  }

  // -------------------------------------------------------------------------
  // Shared status and room-code rotation
  // -------------------------------------------------------------------------

  function linksInfo(): HostLinkInfo {
    return {
      relay: relayState,
      peerjs: peerState,
      relayAttempt: relayAttempt,
      peerjsAttempt: peerAttempt,
      relayError: relayError,
      peerjsError: peerError,
    };
  }

  function updateLinks(): void {
    const next: HostStatus = relayState === 'ready' || peerState === 'ready' ? 'ready' : (relayState === 'lost' && peerState === 'lost' ? 'signaling-lost' : 'connecting');
    if (cb.onLinks) cb.onLinks(linksInfo());
    if (next !== hostStatus) {
      hostStatus = next;
      cb.onStatus(next);
    }
  }

  function rotateRoom(): void {
    codeRetries++;
    roomCode = generateRoomCode();
    state.roomCode = roomCode;
    cb.onRoomCode(roomCode);
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    if (fallbackTimer) { clearTimeout(fallbackTimer); fallbackTimer = null; }
    closeRelay();
    closePeer();
    hostReconnectAttempts = 0;
    relayAttempt = 0;
    peerAttempt = 0;
    relayState = relayDisabled() ? 'lost' : 'connecting';
    peerState = 'connecting';
    relayError = relayDisabled() ? 'Relay deaktiviert' : '';
    peerError = '';
    updateLinks();
    openRelay();
    openPeer();
  }

  // -------------------------------------------------------------------------
  // Boot
  // -------------------------------------------------------------------------

  cb.onRoomCode(roomCode);
  cb.onView(getTvView(state));
  cb.onLinks && cb.onLinks(linksInfo());
  updateLinks();
  openRelay();
  openPeer();

  return {
    startGame: function (): void {
      const res = doStart();
      if (!res.ok) {
        cb.onError(res.error);
        return;
      }
      broadcast();
    },
    nextRound: function (): void {
      const res = doNextRound();
      if (!res.ok) {
        cb.onError(res.error);
        return;
      }
      broadcast();
    },
    newGame: function (): void {
      const res = doNewGame();
      if (!res.ok) {
        cb.onError(res.error);
        return;
      }
      broadcast();
    },
    addBot: function (): void {
      const res = doAddBot();
      if (!res.ok) {
        cb.onError(res.error);
        return;
      }
      broadcast();
    },
    removePlayer: function (playerId: string): void {
      const res = doRemovePlayer(playerId);
      if (!res.ok) {
        cb.onError(res.error);
        return;
      }
      broadcast();
    },
    autoRevealOffline: function (playerId: string): void {
      const res = doAutoReveal(playerId);
      if (!res.ok) {
        cb.onError(res.error);
        return;
      }
      broadcast();
    },
    autoPlayOffline: function (): void {
      const res = doAutoPlay();
      if (!res.ok) {
        cb.onError(res.error);
        return;
      }
      broadcast();
    },
    close: function (): void {
      closing = true;
      clearBotTimer();
      if (spinTimer) { clearTimeout(spinTimer); spinTimer = null; }
      if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
      if (fallbackTimer) { clearTimeout(fallbackTimer); fallbackTimer = null; }
      if (relayTimer) { clearTimeout(relayTimer); relayTimer = null; }
      entries.forEach(function (entry) {
        try { entry.conn.close(); } catch (e) { /* ignore */ }
      });
      entries = [];
      detachRelayConns();
      closeRelay();
      closePeer();
    },
    getRoomCode: function (): string {
      return roomCode;
    },
    getState: function (): GameState {
      return state;
    },
    getLinks: function (): HostLinkInfo {
      return linksInfo();
    },
  };
}
