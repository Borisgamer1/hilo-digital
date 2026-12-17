// End-to-end test: TV host + phones over the WebSocket relay (no TURN), bots,
// a WebRTC-free relay run and the PeerJS fallback with a local TURN relay.
// Usage: node scripts/e2e.mjs [--headed]
// Screenshots land in artifacts/screenshots/ for visual review.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createStaticServer, listen } from './serve-lib.mjs';
import { startTurnRelay } from './turn-relay.mjs';
import { runExtraScenarios } from './e2e-scenarios.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const shotsDir = path.join(root, 'artifacts', 'screenshots');
fs.mkdirSync(shotsDir, { recursive: true });

const PORT = Number(process.env.E2E_PORT || 4317);
const BASE = 'http://127.0.0.1:' + PORT;
const HEADED = process.argv.includes('--headed');

function step(name) {
  console.log('\n▶ ' + name);
}
function ok(name) {
  console.log('  ✓ ' + name);
}
function assert(cond, message) {
  if (!cond) throw new Error('Assertion fehlgeschlagen: ' + message);
}

async function shot(page, name) {
  await page.screenshot({ path: path.join(shotsDir, name), animations: 'disabled' });
}

async function tvView(tv) {
  return tv.evaluate(() => window.__HILO_TV__.getView());
}
async function phoneView(phone) {
  return phone.evaluate(() => window.__HILO_PHONE__.getView());
}
async function waitTvPhase(tv, phase, extra) {
  await tv.waitForFunction(
    (arg) => {
      const h = window.__HILO_TV__;
      if (!h) return false;
      const v = h.getView();
      if (!v || v.phase !== arg.phase) return false;
      if (arg.roundNumber !== undefined && v.roundNumber !== arg.roundNumber) return false;
      return true;
    },
    { phase, roundNumber: extra && extra.roundNumber },
    { timeout: 45000 }
  );
}
async function waitPhonePhase(phone, phase, timeout) {
  await phone.waitForFunction(
    (p) => {
      const h = window.__HILO_PHONE__;
      if (!h || !h.isJoined()) return false;
      const v = h.getView();
      return !!v && v.phase === p;
    },
    phase,
    { timeout: timeout || 45000 }
  );
}

async function joinByForm(phone, code, name) {
  await phone.goto(BASE + '/join.html');
  await phone.waitForSelector('#joinForm');
  await phone.fill('#roomInput', code);
  await phone.fill('#nameInput', name);
  await phone.click('#joinBtn');
  await phone.waitForFunction(
    () => {
      const h = window.__HILO_PHONE__;
      return !!(h && h.isJoined() && h.getView() && h.getView().phase === 'lobby');
    },
    null,
    { timeout: 45000 }
  );
}

async function joinByLink(phone, code, name) {
  await phone.goto(BASE + '/join.html?room=' + code);
  await phone.waitForSelector('#joinForm');
  const prefilled = await phone.inputValue('#roomInput');
  assert(prefilled === code, 'Raumcode aus dem Link ist vorausgefüllt (' + prefilled + ')');
  await phone.fill('#nameInput', name);
  await phone.click('#joinBtn');
  await phone.waitForFunction(
    () => {
      const h = window.__HILO_PHONE__;
      return !!(h && h.isJoined() && h.getView() && h.getView().phase === 'lobby');
    },
    null,
    { timeout: 45000 }
  );
}

async function revealInitial(phone) {
  // Direct UX: the second card tap sends the reveal immediately (no confirm).
  await phone.waitForSelector('.cell.is-selectable[data-cell="0"]', { timeout: 30000 });
  await phone.click('.cell.is-selectable[data-cell="0"]');
  await phone.click('.cell.is-selectable[data-cell="1"]');
}

/** Waits for the turn to end; answers a diagonal HILO choice if one appears. */
async function waitTurnFinished(phone, prevId, preferDir) {
  await phone.waitForFunction(
    (id) => {
      const h = window.__HILO_PHONE__;
      const pv = h.getView();
      if (!pv) return false;
      if (pv.phase !== 'playing' || pv.currentPlayerId !== id) return true;
      return !!(pv.pendingHilo && pv.pendingHilo.playerId === pv.selfId);
    },
    prevId,
    { timeout: 25000 }
  );
  const pv = await phoneView(phone);
  if (pv && pv.phase === 'playing' && pv.currentPlayerId === prevId && pv.pendingHilo) {
    const selector = preferDir === 'left' || preferDir === 'horizontal' ? '[data-dock="hilo-horizontal"]' : '[data-dock="hilo-vertical"]';
    // The direction buttons unlock only after the three cards have disappeared.
    await phone.waitForSelector(selector, { timeout: 10000 });
    await phone.waitForFunction(() => window.__HILO_PHONE__.isHiloChoiceReady(), null, { timeout: 5000 });
    await phone.click(selector);
    await phone.waitForFunction(
      (id) => {
        const h = window.__HILO_PHONE__;
        const next = h.getView();
        return !!(next && (next.phase !== 'playing' || next.currentPlayerId !== id));
      },
      prevId,
      { timeout: 30000 }
    );
  }
}

function roundPoints(raw, enderIndex) {
  const eff = raw.slice();
  let doubled = false;
  const v = raw[enderIndex];
  if (v >= 0) {
    const min = Math.min.apply(null, raw);
    let minCount = 0;
    for (let i = 0; i < raw.length; i++) if (raw[i] === min) minCount++;
    if (v > min || (v === min && minCount > 1)) {
      eff[enderIndex] = v * 2;
      doubled = true;
    }
  }
  return { eff, doubled };
}

/**
 * Plays turns until the round ends. Each phone uses the real UI:
 * draw or take discard, then swap or discard+reveal by tapping a cell directly.
 */
async function playRound(tv, phonesById, options) {
  const maxTurns = (options && options.maxTurns) || 120;
  let turns = 0;
  while (true) {
    const v = await tvView(tv);
    if (v.phase !== 'playing') break;
    if (turns >= maxTurns) throw new Error('Runde nach ' + maxTurns + ' Zügen nicht beendet');
    const curId = v.currentPlayerId;
    const curPlayer = v.players.find((p) => p.id === curId);
    const phone = phonesById[curId];
    if (!phone) {
      // A bot's turn: no phone drives it. Wait until the TV host moves on.
      assert(!!curPlayer && curPlayer.isBot, 'Nur Bots spielen ohne Handy (Spieler ' + curId + ')');
      const botStarted = Date.now();
      await tv.waitForFunction(
        (arg) => {
          const h = window.__HILO_TV__;
          const nv = h && h.getView();
          if (!nv) return false;
          if (nv.phase !== 'playing') return true;
          return nv.currentPlayerId !== arg.id;
        },
        { id: curId },
        { timeout: 20000 }
      );
      const botMs = Date.now() - botStarted;
      const botStats = options && options.botStats;
      if (botStats) {
        botStats.turns += 1;
        botStats.maxMs = Math.max(botStats.maxMs || 0, botMs);
        botStats.totalMs = (botStats.totalMs || 0) + botMs;
      }
      turns++;
      if (options && typeof options.stopAfter === 'number' && turns >= options.stopAfter) break;
      continue;
    }
    assert(!!phone, 'Handy für aktuellen Spieler ' + curId + ' vorhanden');
    await phone.waitForFunction(
      (currentId) => {
        const h = window.__HILO_PHONE__;
        if (!h || !h.isJoined()) return false;
        const pv = h.getView();
        if (!pv) return false;
        if (pv.phase !== 'playing') return true;
        return pv.currentPlayerId === currentId && pv.selfId === currentId && pv.pending === null && !pv.pendingHilo;
      },
      curId,
      { timeout: 30000 }
    );
    const before = await phoneView(phone);
    if (before.phase !== 'playing') break;

    // Greedy HiLo play: keep open values low, reveal hidden cards when the drawn
    // card does not improve the layout, and only take a cheaper discard card.
    const selfBefore = before.players.find((p) => p.id === before.selfId);
    const openBefore = [];
    for (let i = 0; i < selfBefore.grid.length; i++) {
      const c = selfBefore.grid[i];
      if (c.state === 'open' && c.card) openBefore.push({ i, value: c.card.value });
    }
    let maxOpen = -Infinity;
    for (let i = 0; i < openBefore.length; i++) if (openBefore[i].value > maxOpen) maxOpen = openBefore[i].value;
    const takeDiscard = !!before.discardTop && openBefore.length > 0 && before.discardTop.value < maxOpen && turns % 2 === 0;
    // Piles are tapped directly: discard pile takes the top card, draw pile draws.
    if (takeDiscard) {
      await phone.click('[data-pile="discard"]');
    } else {
      await phone.click('[data-pile="draw"]');
    }
    await phone.waitForFunction(
      () => {
        const h = window.__HILO_PHONE__;
        const pv = h.getView();
        return !!(pv && pv.pending && pv.pending.playerId === pv.selfId);
      },
      null,
      { timeout: 20000 }
    );

    const pv = await phoneView(phone);
    const self = pv.players.find((p) => p.id === pv.selfId);
    const occupied = [];
    const open = [];
    const hidden = [];
    for (let i = 0; i < self.grid.length; i++) {
      if (self.grid[i].state !== 'empty') occupied.push(i);
      if (self.grid[i].state === 'open' && self.grid[i].card) open.push({ i, value: self.grid[i].card.value });
      if (self.grid[i].state === 'hidden') hidden.push(i);
    }
    assert(occupied.length > 0, 'Eigene Karte zum Tauschen vorhanden');
    let bestOpen = null;
    for (let i = 0; i < open.length; i++) {
      if (!bestOpen || open[i].value > bestOpen.value) bestOpen = open[i];
    }
    const heldValue = pv.pending.card ? pv.pending.card.value : 0;
    const improves = !!bestOpen && heldValue < bestOpen.value;

    if (pv.pending.source === 'draw' && hidden.length > 0 && !improves) {
      // Direct UX: switch to discard mode and tap the hidden card once.
      await phone.click('[data-dock="mode-discard"]');
      const idx = hidden[turns % hidden.length];
      await phone.click('.cell[data-cell="' + idx + '"]');
    } else {
      // Swap into the highest open card, otherwise into the first occupied cell.
      const idx = bestOpen ? bestOpen.i : occupied[0];
      await phone.click('.cell[data-cell="' + idx + '"]');
    }

    await waitTurnFinished(phone, curId, turns % 2 === 0 ? 'left' : 'up');
    turns++;
    if (options && typeof options.stopAfter === 'number' && turns >= options.stopAfter) break;
  }
  return turns;
}

async function main() {
  const server = createStaticServer(dist);
  await listen(server, PORT, '127.0.0.1');
  let browser;
  let relay;
  try {
    relay = await startTurnRelay({});
    // Normal Chromium with mDNS enabled. In this UDP-blocked sandbox the .local
    // host candidates cannot connect directly, so a local TURN relay (TCP) is
    // appended via HILO_ICE_SERVERS and the relay candidate path is exercised.
    browser = await chromium.launch({ headless: !HEADED });
  } catch (e) {
    if (relay) await relay.close().catch(() => {});
    await new Promise((resolve) => server.close(resolve));
    throw e;
  }
  console.log('  TURN-Testrelay (nur für den PeerJS-Fallback): ' + relay.url);
  const makeContext = async (options, init) => {
    const cfg = init || {};
    const ctx = await browser.newContext(options);
    await ctx.addInitScript(
      (c) => {
        if (c.relayDisabled) window.HILO_DISABLE_RELAY = true;
        if (c.turn) window.HILO_ICE_SERVERS = [{ urls: c.url, username: c.username, credential: c.credential }];
        if (c.noWebrtc) {
          try { Object.defineProperty(window, 'RTCPeerConnection', { value: undefined, configurable: true }); } catch (e) { /* ignore */ }
          try { Object.defineProperty(window, 'webkitRTCPeerConnection', { value: undefined, configurable: true }); } catch (e) { /* ignore */ }
        }
      },
      {
        url: relay.url,
        username: relay.username,
        credential: relay.credential,
        relayDisabled: !!cfg.relayDisabled,
        turn: !!cfg.turn,
        noWebrtc: !!cfg.noWebrtc,
      }
    );
    return ctx;
  };
  const errors = [];
  const attachErrors = (page, label) => {
    page.on('pageerror', (err) => errors.push(label + ' pageerror: ' + err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(label + ' console: ' + msg.text());
    });
  };
  const phoneOptions = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'de-DE' };
  const openTv = async (init, label) => {
    const ctx = await makeContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1, locale: 'de-DE' }, init);
    const page = await ctx.newPage();
    attachErrors(page, label);
    await page.goto(BASE + '/');
    await page.waitForSelector('#lobbyTicket .ticket-head');
    await page.waitForFunction(
      () => {
        const h = window.__HILO_TV__;
        return !!(h && h.getHostStatus() === 'ready' && h.getRoomCode() && h.getRoomCode().length === 5);
      },
      null,
      { timeout: 45000 }
    );
    const code = await page.evaluate(() => window.__HILO_TV__.getRoomCode());
    return { ctx, page, code };
  };
  const openPhone = async (init, label) => {
    const ctx = await makeContext(phoneOptions, init);
    const page = await ctx.newPage();
    attachErrors(page, label);
    await page.goto(BASE + '/join.html');
    await page.waitForSelector('#joinForm');
    return { ctx, page };
  };
  const joinForm = async (page, code, name) => {
    await page.fill('#roomInput', code);
    await page.fill('#nameInput', name);
    await page.click('#joinBtn');
    await page.waitForFunction(
      () => {
        const h = window.__HILO_PHONE__;
        const v = h && h.getView();
        return !!(h && h.isJoined() && v && v.phase === 'lobby');
      },
      null,
      { timeout: 45000 }
    );
  };

  const tvCtx = await makeContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1, locale: 'de-DE' });
  const phoneCtxs = [];
  const tv = await tvCtx.newPage();
  attachErrors(tv, 'TV');
  const phonePages = [];

  try {
    step('TV laden und Host öffnen (WebSocket-Relay und PeerJS parallel)');
    await tv.goto(BASE + '/');
    await tv.waitForSelector('#lobbyTicket .ticket-head');
    await tv.waitForFunction(() => {
      const h = window.__HILO_TV__;
      return !!(h && h.getHostStatus() === 'ready' && h.getRoomCode() && h.getRoomCode().length === 5);
    }, null, { timeout: 45000 });
    const code = await tv.evaluate(() => window.__HILO_TV__.getRoomCode());
    const joinUrl = await tv.locator('#lobbyTicket').getAttribute('data-join-url');
    assert(/^[A-Z2-9]{5}$/.test(code), 'Raumcode hat 5 Zeichen (' + code + ')');
    assert(joinUrl && joinUrl.indexOf('join.html?room=' + code) >= 0, 'Beitritts-URL enthält join.html?room=' + code + ' (' + joinUrl + ')');
    const qrCount = await tv.locator('#lobbyTicket svg, #lobbyTicket img, #lobbyTicket canvas').count();
    assert(qrCount >= 1, 'QR-Code in der Lobby sichtbar');
    ok('Host bereit, Raum ' + code + ', QR-Code vorhanden');
    await tv.waitForTimeout(400);
    await shot(tv, '01-tv-lobby-empty.png');

    step('Drei Handys treten bei (2 per Code-Formular, 1 per Link)');
    const names = ['Anna', 'Boris', 'Cem'];
    for (let i = 0; i < 3; i++) {
      const ctx = await makeContext({
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
        locale: 'de-DE',
      });
      phoneCtxs.push(ctx);
      const page = await ctx.newPage();
      attachErrors(page, 'Handy ' + names[i]);
      phonePages.push(page);
    }
    await phonePages[0].goto(BASE + '/join.html');
    await phonePages[0].waitForSelector('#joinForm');
    await shot(phonePages[0], '02-phone-join.png');
    const joinStart = Date.now();
    await joinByForm(phonePages[0], code, names[0]);
    await joinByLink(phonePages[1], code, names[1]);
    await joinByForm(phonePages[2], code, names[2]);
    const joinMs = Date.now() - joinStart;

    await tv.waitForFunction(() => {
      const v = window.__HILO_TV__.getView();
      return !!(v && v.players.length === 3 && v.players.every((p) => p.connected));
    }, null, { timeout: 20000 });
    const lobbyView = await tvView(tv);
    assert(lobbyView.players.map((p) => p.name).join(',') === 'Anna,Boris,Cem', 'Spielerreihenfolge auf dem TV');
    assert((await tv.locator('#startBtn').count()) === 0, 'TV hat keinen Start-Button (reine Anzeige)');
    assert((await tv.locator('[data-host]').count()) === 0, 'TV hat keine Aktions-Buttons');
    const hostStart = phonePages[0].locator('#lobbyPanel [data-host-cmd="start"]');
    assert((await hostStart.count()) === 1 && (await hostStart.isEnabled()), 'Host-Handy (Anna, erster Beitritt) hat den Start-Knopf');
    assert((await phonePages[0].evaluate(() => window.__HILO_PHONE__.isHost())) === true, 'Anna (zuerst beigetreten) ist Host');
    assert((await phonePages[1].evaluate(() => window.__HILO_PHONE__.isHost())) === false, 'Boris ist nicht Host');
    assert((await phonePages[1].locator('[data-host-cmd]').count()) === 0, 'Gast-Handy hat keine Host-Knöpfe');
    assert((await phonePages[2].locator('[data-host-cmd]').count()) === 0, 'Gast-Handy hat keine Host-Knöpfe (Cem)');
    await shot(phonePages[0], '04-phone-lobby-host.png');
    await shot(phonePages[1], '04b-phone-lobby-guest.png');
    ok('Lobby zeigt Anna, Boris, Cem; nur Host-Handy Anna kann starten');
    await tv.waitForTimeout(500);
    await shot(tv, '03-tv-lobby-full.png');
    await shot(phonePages[0], '04-phone-lobby.png');
    const transports = [];
    for (let i = 0; i < 3; i++) transports.push(await phonePages[i].evaluate(() => window.__HILO_PHONE__.getTransport()));
    assert(transports.every((t) => t === 'relay'), 'Alle Handys verbinden über das WebSocket-Relay (' + transports.join(',') + ')');
    const tvLinks = await tv.evaluate(() => window.__HILO_TV__.getLinks());
    assert(tvLinks.relay === 'ready', 'TV-Relay ist verbunden (' + JSON.stringify(tvLinks) + ')');
    assert(relay.stats.allocations === 0, 'Kein TURN-Relay nötig (' + relay.stats.allocations + ' Allocations)');
    ok('Chromium: 3 Handys über WebSocket-Relay ohne TURN in ' + joinMs + ' ms (TV-Relay ' + tvLinks.relay + ', TURN-Allocations ' + relay.stats.allocations + ')');

    const selfIds = [];
    for (let i = 0; i < 3; i++) selfIds.push(await phonePages[i].evaluate(() => window.__HILO_PHONE__.getSelfId()));
    assert(new Set(selfIds).size === 3, 'Handys haben unterschiedliche Spieler-IDs (' + selfIds.join(',') + ')');
    const phonesById = {};
    for (let i = 0; i < 3; i++) phonesById[selfIds[i]] = phonePages[i];

    // Ein zweiter Versuch mit gleichem Namen muss abgelehnt werden.
    const extraCtx = await makeContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'de-DE' });
    phoneCtxs.push(extraCtx);
    const extra = await extraCtx.newPage();
    attachErrors(extra, 'Handy Doppelname');
    await extra.goto(BASE + '/join.html?room=' + code);
    await extra.fill('#nameInput', 'Anna');
    await extra.click('#joinBtn');
    await extra.waitForSelector('#joinError:not([hidden])', { timeout: 20000 });
    const errText = await extra.locator('#joinError').textContent();
    assert(errText && errText.toLowerCase().indexOf('name') >= 0, 'Doppelter Name wird abgelehnt (' + errText + ')');
    await extra.close();
    ok('Doppelter Name wird abgelehnt');

    step('Join mit falschem Code versucht es dreimal, bevor die Meldung kommt');
    const badCtx = await makeContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'de-DE' });
    const bad = await badCtx.newPage();
    await bad.goto(BASE + '/join.html');
    await bad.fill('#roomInput', 'ZZZZZ');
    await bad.fill('#nameInput', 'Test');
    const badStart = Date.now();
    await bad.click('#joinBtn');
    await bad.waitForSelector('#joinError:not([hidden])', { timeout: 45000 });
    const badErr = await bad.locator('#joinError').textContent();
    const badAttempts = await bad.evaluate(() => window.__HILO_PHONE__.getLastJoinAttempts());
    const badMs = Date.now() - badStart;
    assert(badAttempts === 3, 'Falscher Code versucht 3 Joins (' + badAttempts + ')');
    assert(badErr && badErr.indexOf('Tisch') >= 0, 'Falscher Code zeigt Tisch-Fehlermeldung (' + badErr + ')');
    assert(badMs >= 2400, 'Zwischen den Join-Versuchen wird gewartet (' + badMs + ' ms)');
    ok('Falscher Code: 3 Versuche, Meldung „' + badErr + '“ nach ' + badMs + ' ms');
    await badCtx.close();

    step('Host startet das Spiel am Handy, alle decken zwei Startkarten auf');
    await phonePages[0].click('#lobbyPanel [data-host-cmd="start"]');
    await waitTvPhase(tv, 'reveal2', { roundNumber: 1 });
    for (let i = 0; i < 3; i++) {
      await waitPhonePhase(phonePages[i], 'reveal2');
    }
    const hiddenSecrecy = await phonePages[0].evaluate(() => {
      const v = window.__HILO_PHONE__.getView();
      return v.players.map((p) => ({
        id: p.id,
        hiddenWithCard: p.grid.filter((c) => c.state === 'hidden' && !!c.card).length,
        hiddenWithoutCard: p.grid.filter((c) => c.state === 'hidden' && !c.card).length,
      }));
    });
    const own = hiddenSecrecy.find((p) => p.id === selfIds[0]);
    const others = hiddenSecrecy.filter((p) => p.id !== selfIds[0]);
    assert(own.hiddenWithCard === 9, 'Eigenes Handy kennt alle 9 verdeckten Karten');
    assert(others.every((p) => p.hiddenWithoutCard === 9 && p.hiddenWithCard === 0), 'Andere Spieler sind auf dem Handy ohne verdeckte Karten');
    const tvHidden = await tv.evaluate(() => {
      const v = window.__HILO_TV__.getView();
      return v.players.every((p) => p.grid.filter((c) => c.state === 'hidden' && !!c.card).length === 0) && !v.drawPile;
    });
    assert(tvHidden, 'TV-View enthält keine verdeckten Karten und kein drawPile');
    await shot(phonePages[0], '05-phone-reveal2.png');

    await phonePages[0].waitForSelector('.cell.is-selectable[data-cell="0"]', { timeout: 30000 });
    await phonePages[0].click('.cell.is-selectable[data-cell="0"]');
    await phonePages[0].click('.cell.is-selectable[data-cell="1"]');
    await shot(phonePages[0], '06-phone-reveal2-card1.png');
    await revealInitial(phonePages[1]);
    await revealInitial(phonePages[2]);
    await waitTvPhase(tv, 'spin', { roundNumber: 1 });
    for (let i = 0; i < 3; i++) await waitPhonePhase(phonePages[i], 'spin');
    // Mid-spin screenshots first: the spin lasts ~4.7 s and PNG encoding on the
    // loaded test machine can take a moment.
    await tv.waitForSelector('#wheelOverlay:not([hidden]) .wheel-label', { timeout: 8000 });
    await tv.waitForTimeout(160);
    await shot(phonePages[0], '06c-phone-wheel-spin.png');
    await shot(tv, '06b-tv-wheel-spin.png');
    const spinView = await tvView(tv);
    assert(!!spinView.starterSpin, 'Host hat das Rad-Ergebnis bestimmt');
    const spinTv = spinView.starterSpin;
    assert(spinTv.winnerId === spinView.starterId, 'Rad-Gewinner ist der Startspieler');
    const wheelNames = await tv.locator('#wheelOverlay .wheel-label').allTextContents();
    assert(
      wheelNames.length === 3 && spinView.players.every((p) => wheelNames.indexOf(p.name) >= 0),
      'Rad zeigt alle Namen der Lobby (' + wheelNames.join(', ') + ')'
    );
    for (let i = 0; i < 3; i++) {
      const pv = await phoneView(phonePages[i]);
      assert(
        !!pv.starterSpin && pv.starterSpin.winnerId === spinTv.winnerId && pv.starterSpin.rotation === spinTv.rotation && pv.starterSpin.spinMs === spinTv.spinMs && pv.starterId === spinView.starterId,
        'Handy ' + (i + 1) + ' zeigt dasselbe Rad-Ergebnis wie der TV'
      );
      await phonePages[i].waitForSelector('#spinLayer:not([hidden]) .spin-disc', { timeout: 8000 });
    }
    await tv.waitForFunction(() => window.__HILO_TV__.getWheelState().landed, null, { timeout: 15000 });
    for (let i = 0; i < 3; i++) {
      await phonePages[i].waitForFunction(() => window.__HILO_PHONE__.getSpinState().landed, null, { timeout: 5000 });
    }
    await tv.waitForTimeout(620);
    const winnerName = spinView.players.find((p) => p.id === spinTv.winnerId).name;
    const tvResultText = (await tv.locator('#wheelOverlay .wheel-result').innerText()).replace(/\s+/g, ' ');
    assert(tvResultText.indexOf(winnerName) >= 0 && tvResultText.indexOf('beginnt') >= 0, 'TV zeigt „' + winnerName + ' beginnt“ (' + tvResultText + ')');
    for (let i = 0; i < 3; i++) {
      const txt = (await phonePages[i].locator('#spinLayer .spin-result').innerText()).replace(/\s+/g, ' ');
      assert(txt.indexOf(winnerName) >= 0 && txt.indexOf('beginnt') >= 0, 'Handy ' + (i + 1) + ' zeigt „' + winnerName + ' beginnt“ (' + txt + ')');
    }
    await shot(tv, '06d-tv-wheel-result.png');
    const starterPhoneIdx = selfIds.indexOf(spinTv.winnerId);
    await shot(phonePages[starterPhoneIdx >= 0 ? starterPhoneIdx : 0], '06e-phone-wheel-result.png');
    ok('Glücksrad dreht mit ' + wheelNames.join(', ') + ' und landet auf ' + winnerName);
    await waitTvPhase(tv, 'playing', { roundNumber: 1 });
    for (let i = 0; i < 3; i++) await waitPhonePhase(phonePages[i], 'playing');
    const playView = await tvView(tv);
    assert(!!playView.starterId && playView.currentPlayerId === playView.starterId, 'Starter ist am Zug');
    assert(playView.starterId === spinTv.winnerId, 'Rad-Gewinner beginnt die Runde');
    const starterPlayer = playView.players.find((p) => p.id === playView.starterId);
    for (let i = 0; i < 3; i++) {
      const mark = await phonePages[i].evaluate(() => ({
        selfTag: !!document.querySelector('#selfBar .self-start-tag'),
        oppStarter: Array.from(document.querySelectorAll('#opps .opp.is-starter')).map((el) => el.getAttribute('data-player-id')),
        oppTags: document.querySelectorAll('#opps .opp-start').length,
      }));
      if (i === starterPhoneIdx) {
        assert(mark.selfTag, 'Startspieler-Handy zeigt die Start-Markierung');
      } else {
        assert(!mark.selfTag && mark.oppStarter.length === 1 && mark.oppStarter[0] === playView.starterId && mark.oppTags === 1, 'Andere Handys markieren den Startspieler (' + JSON.stringify(mark) + ')');
      }
    }
    ok('Startkarten aufgedeckt, Glücksrad bestimmt ' + starterPlayer.name + ' als Startspieler (Handy-Markierung stimmt)');
    const fsInfo = await phonePages[0].evaluate(() => {
      const b = document.getElementById('gameFsBtn');
      return {
        hidden: !!b.hidden,
        label: b.getAttribute('aria-label'),
        supported: window.__HILO_PHONE__.isFullscreenSupported(),
      };
    });
    assert(fsInfo.supported && !fsInfo.hidden && fsInfo.label === 'Vollbild', 'Fullscreen-Button ist sichtbar (' + JSON.stringify(fsInfo) + ')');
    const noDrawButton = await phonePages[0].locator('[data-dock="draw"], [data-dock="takeDiscard"]').count();
    assert(noDrawButton === 0, 'Keine versteckten Zieh-Buttons im Dock; Stapel sind die direkten Ziele');
    ok('Handy: Fullscreen-Button vorhanden, Stapel direkt antippbar');
    await tv.waitForTimeout(500);
    await shot(tv, '07-tv-playing-start.png');
    const starterPhone = phonesById[playView.currentPlayerId];
    await shot(starterPhone, '08-phone-turn-start.png');

    step('Erste Runde über die Handy-Oberfläche spielen');
    // Take one screenshot while a phone has drawn a card.
    const tvBeforeLoop = await tvView(tv);
    const curPhone = phonesById[tvBeforeLoop.currentPlayerId];
    if (curPhone) {
      // Tap the hidden draw pile directly instead of a bottom button.
      await curPhone.click('[data-pile="draw"]');
      await curPhone.waitForFunction(() => {
        const h = window.__HILO_PHONE__;
        const pv = h.getView();
        return !!(pv && pv.pending && pv.pending.playerId === pv.selfId);
      }, null, { timeout: 20000 });
      await curPhone.waitForTimeout(700);
      await shot(curPhone, '08b-phone-pending-draw.png');
      const tvPending = await tvView(tv);
      assert(!!tvPending.pending && !!tvPending.pending.card, 'Gezogene Karte ist am TV öffentlich sichtbar');
      const otherPending = await phoneView(phonePages[1]);
      assert(!!otherPending.pending && !!otherPending.pending.card && otherPending.pending.card.id === tvPending.pending.card.id, 'Auch andere Handys sehen die gezogene Karte');
      const tvHeld = tv.locator('#poolCenter .pool-hold .card');
      assert((await tvHeld.count()) === 1, 'Gezogene Karte liegt groß in der Tischmitte am TV');
      const heldBox = await tvHeld.boundingBox();
      assert(!!heldBox && heldBox.width >= 140, 'Gezogene Karte am TV ist groß (' + (heldBox ? Math.round(heldBox.width) : 0) + ' px)');
      ok('Gezogene Karte öffentlich: TV ' + Math.round(heldBox.width) + ' px groß, auf allen Handys sichtbar');
      await curPhone.click('[data-dock="mode-discard"]');
      await curPhone.waitForTimeout(220);
      await shot(curPhone, '08c-phone-pending-discard-mode.png');
      const pv = await phoneView(curPhone);
      const self = pv.players.find((p) => p.id === pv.selfId);
      let idx = -1;
      for (let i = 0; i < self.grid.length; i++) {
        if (self.grid[i].state === 'hidden') { idx = i; break; }
      }
      assert(idx >= 0, 'Verdeckte Karte für Ablage wählen');
      const prevCur = tvBeforeLoop.currentPlayerId;
      await curPhone.click('.cell[data-cell="' + idx + '"]');
      await curPhone.waitForTimeout(180);
      await shot(curPhone, '08d-phone-discard-reveal.png');
      await waitTurnFinished(curPhone, prevCur, 'up');
    }
    let firstRoundAttempts = 0;
    while (true) {
      firstRoundAttempts++;
      const turns = await playRound(tv, phonesById);
      const afterRound = await tvView(tv);
      if (afterRound.phase === 'roundEnd') {
        ok('Runde beendet nach ' + (turns + 1) + ' Zügen (Wertung)');
        break;
      }
      assert(afterRound.phase === 'gameOver', 'Runde endet mit roundEnd oder gameOver (' + afterRound.phase + ')');
      ok('Runde beendet nach ' + (turns + 1) + ' Zügen – Gesamtstand über 99, Spielende');
      await waitTvPhase(tv, 'gameOver');
      await tv.waitForSelector('#resultOverlay:not([hidden]) .go-row', { timeout: 20000 });
      for (let i = 0; i < 3; i++) {
        await phonePages[i].waitForFunction(() => window.__HILO_PHONE__.getSheetMode() === 'gameover' && !document.getElementById('resultSheet').hidden, null, { timeout: 20000 });
      }
      const go = await tvView(tv);
      assert(!!go.roundResult && go.roundResult.gameOver === true, 'gameOver-Ergebnis vorhanden');
      assert(go.roundResult.championIds.length >= 1, 'Mindestens ein Sieger im gameOver-Ergebnis');
      await tv.waitForTimeout(1400);
      await shot(tv, '09a-tv-game-over.png');
      await shot(phonePages[0], '10a-phone-game-over.png');
      if (firstRoundAttempts >= 4) throw new Error('Kein roundEnd ohne Spielende erreicht');
      await phonePages[0].waitForSelector('#resultSheet [data-host-cmd="newGame"]', { timeout: 15000 });
      await phonePages[0].click('#resultSheet [data-host-cmd="newGame"]');
      await waitTvPhase(tv, 'reveal2', { roundNumber: 1 });
      for (let i = 0; i < 3; i++) await waitPhonePhase(phonePages[i], 'reveal2');
      for (let i = 0; i < 3; i++) await revealInitial(phonePages[i]);
      await waitTvPhase(tv, 'playing', { roundNumber: 1 });
      for (let i = 0; i < 3; i++) await waitPhonePhase(phonePages[i], 'playing');
    }

    step('Rundenwertung auf TV und Handys prüfen');
    await waitTvPhase(tv, 'roundEnd', { roundNumber: 1 });
    for (let i = 0; i < 3; i++) {
      await phonePages[i].waitForFunction(() => window.__HILO_PHONE__.getSheetMode() === 'round' && !document.getElementById('resultSheet').hidden, null, { timeout: 20000 });
    }
    const endView = await tvView(tv);
    const rr = endView.roundResult;
    assert(!!rr, 'roundResult vorhanden');
    const raw = endView.players.map((p) => p.grid.reduce((s, c) => s + (c.card ? c.card.value : 0), 0));
    const enderIdx = endView.players.findIndex((p) => p.id === rr.enderId);
    assert(enderIdx >= 0, 'Runden-Ender gefunden');
    const expected = roundPoints(raw, enderIdx);
    for (let i = 0; i < endView.players.length; i++) {
      const res = rr.results[i];
      assert(res.raw === raw[i], 'Rohsumme ' + endView.players[i].name + ': ' + res.raw + ' = ' + raw[i]);
      assert(res.points === expected.eff[i], 'Rundenpunkte ' + endView.players[i].name + ': ' + res.points + ' = ' + expected.eff[i]);
      const tot = rr.totals[endView.players[i].id];
      assert(tot === expected.eff[i], 'Gesamtstand ' + endView.players[i].name + ': ' + tot + ' = ' + expected.eff[i]);
    }
    assert(rr.results[enderIdx].doubled === expected.doubled, 'Verdopplung des Enders stimmt mit der Regel überein');
    assert(rr.gameOver === false, 'Spiel ist nach Runde 1 noch nicht vorbei');
    ok('Wertung stimmt: Summen ' + raw.join(', ') + ' → Punkte ' + rr.results.map((r) => r.points).join(', ') + (expected.doubled ? ' (Ender verdoppelt)' : ' (Ender nicht verdoppelt)'));
    await tv.waitForSelector('#resultOverlay:not([hidden])', { timeout: 8000 });
    await tv.waitForTimeout(2300);
    await shot(tv, '09-tv-round-end.png');
    await shot(phonePages[0], '10-phone-round-result.png');
    const tvResVisible = await tv.locator('#resultOverlay').isVisible();
    assert(tvResVisible, 'TV zeigt die Rundenwertung');

    step('Reconnect: Handy von Boris neu laden, gleicher Platz bleibt');
    const borisBefore = await phoneView(phonePages[1]);
    const borisSelfId = selfIds[1];
    const borisName = borisBefore.players.find((p) => p.id === borisSelfId).name;
    const borisTotal = borisBefore.players.find((p) => p.id === borisSelfId).total;
    await phonePages[1].reload();
    await phonePages[1].waitForFunction(
      (id) => {
        const h = window.__HILO_PHONE__;
        if (!h || !h.isJoined()) return false;
        const v = h.getView();
        return !!(v && v.phase === 'roundEnd' && v.selfId === id);
      },
      borisSelfId,
      { timeout: 45000 }
    );
    const borisAfter = await phoneView(phonePages[1]);
    assert(borisAfter.selfId === borisSelfId, 'Boris hat nach Reload dieselbe Spieler-ID');
    assert(borisAfter.players.length === 3, 'Nach Reload sind weiterhin 3 Spieler am Tisch');
    const borisAfterSelf = borisAfter.players.find((p) => p.id === borisSelfId);
    assert(borisAfterSelf.name === borisName && borisAfterSelf.total === borisTotal, 'Name und Punktestand bleiben erhalten');
    assert(borisAfterSelf.connected === true, 'Boris ist wieder als verbunden markiert');
    const tvAfterReconnect = await tvView(tv);
    assert(tvAfterReconnect.players.length === 3 && tvAfterReconnect.players.every((p) => p.connected), 'TV sieht alle 3 Spieler online');
    assert((await phonePages[1].evaluate(() => window.__HILO_PHONE__.getSheetMode())) === 'round', 'Wertung erscheint nach Reconnect wieder');
    ok('Reload → automatischer Reconnect mit gleicher ID, Name, Stand');

    step('Nächste Runde am Host-Handy starten und anspielen');
    await phonePages[0].waitForSelector('#resultSheet [data-host-cmd="nextRound"]', { timeout: 15000 });
    await phonePages[0].click('#resultSheet [data-host-cmd="nextRound"]');
    await waitTvPhase(tv, 'reveal2', { roundNumber: 2 });
    for (let i = 0; i < 3; i++) {
      await phonePages[i].waitForFunction(
        () => {
          const h = window.__HILO_PHONE__;
          const v = h.getView();
          return !!(h.isJoined() && v && v.phase === 'reveal2' && v.roundNumber === 2);
        },
        null,
        { timeout: 30000 }
      );
      assert((await phonePages[i].locator('#resultSheet').isHidden()), 'Ergebnis-Sheet ist in Runde 2 geschlossen');
    }
    assert((await tv.locator('#resultOverlay').isHidden()), 'TV-Ergebnisoverlay ist geschlossen');
    for (let i = 0; i < 3; i++) await revealInitial(phonePages[i]);
    await waitTvPhase(tv, 'playing', { roundNumber: 2 });
    for (let i = 0; i < 3; i++) await waitPhonePhase(phonePages[i], 'playing');
    const round2Start = await tvView(tv);
    assert(round2Start.roundNumber === 2 && round2Start.players.every((p) => p.total === rr.totals[p.id]), 'Gesamtstände bleiben in Runde 2 erhalten');
    await tv.waitForTimeout(400);
    await shot(tv, '11-tv-round2.png');
    await shot(phonePages[0], '12-phone-round2.png');
    const turns2 = await playRound(tv, phonesById, { stopAfter: 2 });
    const afterTwo = await tvView(tv);
    assert(afterTwo.roundNumber === 2, 'Runde 2 läuft weiter');
    assert(afterTwo.players.every((p) => p.total === rr.totals[p.id]), 'Punkte ändern sich erst am Rundenende');
    ok('Runde 2 gestartet, ' + turns2 + ' Züge gespielt');

    step('Runde 2 zu Ende spielen und Spielende prüfen (Gesamtstand über 99)');
    // Put every total near the limit via the host debug handle so that the
    // next completed round ends the game (the 99+ rule is also unit-tested).
    let gameOverReached = false;
    for (let attempt = 0; attempt < 3 && !gameOverReached; attempt++) {
      await tv.evaluate(() => {
        const st = window.__HILO_TV__.host.getState();
        Object.keys(st.totals).forEach((id) => { st.totals[id] = 99; });
      });
      const moreTurns = await playRound(tv, phonesById);
      const endState = await tvView(tv);
      if (endState.phase === 'gameOver') {
        gameOverReached = true;
        ok('Spielende nach ' + moreTurns + ' weiteren Zügen: jemand hat über 99 Punkte');
        break;
      }
      assert(endState.phase === 'roundEnd', 'Runde endet mit roundEnd oder gameOver (' + endState.phase + ')');
      // Extremely rare: nobody scored above 0. Start another round and retry.
      await phonePages[0].waitForSelector('#resultSheet [data-host-cmd="nextRound"]', { timeout: 15000 });
      await phonePages[0].click('#resultSheet [data-host-cmd="nextRound"]');
      const nextNum = endState.roundNumber + 1;
      await waitTvPhase(tv, 'reveal2', { roundNumber: nextNum });
      for (let i = 0; i < 3; i++) await waitPhonePhase(phonePages[i], 'reveal2');
      for (let i = 0; i < 3; i++) await revealInitial(phonePages[i]);
      await waitTvPhase(tv, 'playing', { roundNumber: nextNum });
      for (let i = 0; i < 3; i++) await waitPhonePhase(phonePages[i], 'playing');
    }
    assert(gameOverReached, 'Spielende wurde erreicht');
    await waitTvPhase(tv, 'gameOver');
    await tv.waitForSelector('#resultOverlay:not([hidden]) .go-row', { timeout: 20000 });
    for (let i = 0; i < 3; i++) {
      await phonePages[i].waitForFunction(() => window.__HILO_PHONE__.getSheetMode() === 'gameover' && !document.getElementById('resultSheet').hidden, null, { timeout: 20000 });
    }
    const goView = await tvView(tv);
    const goResult = goView.roundResult;
    assert(!!goResult && goResult.gameOver === true, 'gameOver-Ergebnis auf dem TV');
    const minTotal = Math.min.apply(null, goView.players.map((p) => p.total));
    assert(goResult.minTotal === minTotal, 'Niedrigster Gesamtstand stimmt (' + goResult.minTotal + ')');
    const expectedChampions = goView.players.filter((p) => p.total === minTotal).map((p) => p.id).sort();
    assert(goResult.championIds.slice().sort().join(',') === expectedChampions.join(','), 'Sieger sind alle Spieler mit dem niedrigsten Gesamtstand');
    assert(goView.history.length >= 2, 'Rundenverlauf enthält mindestens zwei Runden');
    assert(goView.players.some((p) => p.total > 99), 'Mindestens ein Gesamtstand liegt über 99');
    ok('Spielende korrekt: Sieger ' + goResult.championIds.join(', ') + ' bei ' + minTotal + ' Punkten');
    await tv.waitForTimeout(1400);
    await shot(tv, '13-tv-game-over.png');
    await shot(phonePages[0], '14-phone-game-over.png');

    // Sheet schließen und über den Dock-Button wieder öffnen.
    await phonePages[0].click('[data-sheet="close"]');
    await phonePages[0].waitForFunction(() => window.__HILO_PHONE__.getSheetMode() === 'hidden' && document.getElementById('resultSheet').hidden, null, { timeout: 5000 });
    await phonePages[0].click('[data-dock="show-result"]');
    await phonePages[0].waitForFunction(() => window.__HILO_PHONE__.getSheetMode() === 'gameover' && !document.getElementById('resultSheet').hidden, null, { timeout: 5000 });
    ok('Spielende-Sheet lässt sich schließen und wieder öffnen');

    step('Neues Spiel am Host-Handy starten');
    await phonePages[0].waitForSelector('#resultSheet [data-host-cmd="newGame"]', { timeout: 15000 });
    await phonePages[0].click('#resultSheet [data-host-cmd="newGame"]');
    await waitTvPhase(tv, 'reveal2', { roundNumber: 1 });
    for (let i = 0; i < 3; i++) {
      await phonePages[i].waitForFunction(() => {
        const h = window.__HILO_PHONE__;
        const v = h.getView();
        return !!(h.isJoined() && v && v.phase === 'reveal2' && v.roundNumber === 1 && v.players.every((p) => p.total === 0));
      }, null, { timeout: 20000 });
      assert((await phonePages[i].locator('#resultSheet').isHidden()), 'Game-over-Sheet ist nach neuem Spiel geschlossen');
    }
    assert((await tv.locator('#resultOverlay').isHidden()), 'TV-Overlay ist nach neuem Spiel geschlossen');
    const newView = await tvView(tv);
    assert(newView.players.every((p) => p.total === 0) && newView.history.length === 0, 'Neues Spiel setzt Gesamtstände und Verlauf zurück');
    ok('Neues Spiel startet bei Runde 1 mit 0 Punkten');

    step('HILO-Diagonale: Richtungswahl am Handy und Zusammenschieben ohne Platzhalter');
    for (let i = 0; i < 3; i++) await revealInitial(phonePages[i]);
    await waitTvPhase(tv, 'playing', { roundNumber: 1 });
    for (let i = 0; i < 3; i++) await waitPhonePhase(phonePages[i], 'playing');
    const diagStart = await tvView(tv);
    const diagCurId = diagStart.currentPlayerId;
    const diagPhone = phonesById[diagCurId];
    await diagPhone.waitForSelector('[data-pile="discard"]:not([disabled])', { timeout: 20000 });
    // Diagonale 0-4-8 vorbereiten: 0 und 4 offen rot, 8 offen blau, Ablage oben rot.
    await tv.evaluate(() => {
      const s = window.__HILO_TV__.host.getState();
      const p = s.players.filter((x) => x.id === s.currentPlayerId)[0];
      p.grid[0] = { id: 'e2e-diag-0', color: 'red', value: 1 };
      p.revealed[0] = true;
      p.grid[4] = { id: 'e2e-diag-4', color: 'red', value: 2 };
      p.revealed[4] = true;
      p.grid[8] = { id: 'e2e-diag-8', color: 'blue', value: 3 };
      p.revealed[8] = true;
      if (!s.discardPile.length) s.discardPile.push({ id: 'e2e-diag-red', color: 'red', value: 5 });
      else s.discardPile[s.discardPile.length - 1] = { id: 'e2e-diag-red', color: 'red', value: 5 };
    });
    await diagPhone.click('[data-pile="discard"]');
    await diagPhone.waitForFunction(() => {
      const h = window.__HILO_PHONE__;
      const pv = h.getView();
      return !!(pv && pv.pending && pv.pending.playerId === pv.selfId);
    }, null, { timeout: 20000 });
    await diagPhone.click('.cell[data-cell="8"]');
    await tv.waitForFunction(() => {
      const v = window.__HILO_TV__.getView();
      return !!(v && v.pendingHilo && v.pendingHilo.cells.length === 3);
    }, null, { timeout: 20000 });
    assert((await tv.locator('.seat .cell.is-hilo-line').count()) === 3, 'TV hebt die Diagonale (3 Felder) hervor');
    assert((await tv.locator('.seat .cell.is-hilo-cleared').count()) === 3, 'TV markiert die weggeräumten Felder');
    assert((await tv.locator('#poolCenter.is-hilo-choice').count()) === 1, 'TV zeigt den HILO-Richtungshinweis');
    // The three diagonal cards are already gone before the player chooses.
    const tvCleared = await tvView(tv);
    const tvDiagP = tvCleared.players.find((p) => p.id === tvCleared.pendingHilo.playerId);
    assert(tvDiagP.grid[0].state === 'empty' && tvDiagP.grid[4].state === 'empty' && tvDiagP.grid[8].state === 'empty', 'TV: Diagonale Karten sind vor der Richtungswahl aus dem Feld entfernt');
    await diagPhone.waitForFunction(() => {
      const h = window.__HILO_PHONE__;
      const pv = h.getView();
      if (!pv) return false;
      const p = pv.players.find((x) => x.id === pv.selfId);
      return !!(p && p.grid[0].state === 'empty' && p.grid[4].state === 'empty' && p.grid[8].state === 'empty');
    }, null, { timeout: 10000 });
    // Before the removal delay ends, the phone shows "Karten weg" and no direction buttons.
    assert((await diagPhone.locator('[data-dock="hilo-horizontal"]').count()) === 0, 'Handy zeigt die Richtungswahl noch nicht während die Karten verschwinden');
    await diagPhone.waitForSelector('[data-dock="hilo-horizontal"]', { timeout: 10000 });
    await diagPhone.waitForSelector('[data-dock="hilo-vertical"]', { timeout: 10000 });
    await diagPhone.waitForFunction(() => window.__HILO_PHONE__.isHiloChoiceReady(), null, { timeout: 5000 });
    assert((await diagPhone.locator('.cell.is-hilo-line').count()) === 3, 'Handy hebt die weggeräumten Felder weiter hervor');
    assert((await diagPhone.locator('.cell.is-hilo-cleared').count()) === 3, 'Handy markiert die 3 leeren Felder');
    assert((await diagPhone.locator('[data-dock="hilo-horizontal"]').textContent()).includes('Waagrecht'), 'Handy-Knopf heißt Waagrecht');
    assert((await diagPhone.locator('[data-dock="hilo-vertical"]').textContent()).includes('Senkrecht'), 'Handy-Knopf heißt Senkrecht');
    await shot(tv, '15-tv-hilo-choice.png');
    await shot(diagPhone, '16-phone-hilo-choice.png');
    // Hold "Waagrecht" to preview the compacted board before releasing (= choosing).
    const hBtn = await diagPhone.locator('[data-dock="hilo-horizontal"]').boundingBox();
    assert(!!hBtn, 'Waagrecht-Knopf hat eine Position');
    await diagPhone.mouse.move(hBtn.x + hBtn.width / 2, hBtn.y + hBtn.height / 2);
    await diagPhone.mouse.down();
    await diagPhone.waitForFunction(() => {
      const h = window.__HILO_PHONE__;
      const b = document.getElementById('board');
      return h.getHiloPreviewDir() === 'horizontal' && !!b && b.classList.contains('is-previewing');
    }, null, { timeout: 5000 });
    assert((await diagPhone.locator('.cell.is-preview-move').count()) > 0, 'Handy zeigt beim Halten eine Vorschau der verschobenen Karten');
    await shot(diagPhone, '16b-phone-hilo-preview.png');
    await diagPhone.mouse.up();
    await tv.waitForFunction((prevId) => {
      const v = window.__HILO_TV__.getView();
      if (!v) return false;
      return !v.pendingHilo && (v.phase !== 'playing' || v.currentPlayerId !== prevId);
    }, diagCurId, { timeout: 30000 });
    await tv.waitForFunction((id) => {
      const v = window.__HILO_TV__.getView();
      if (!v) return false;
      const p = v.players.filter((x) => x.id === id)[0];
      if (!p) return false;
      return p.grid[2].state === 'empty' && p.grid[5].state === 'empty' && p.grid[8].state === 'empty' && p.grid[0].state !== 'empty' && p.grid[3].state !== 'empty' && p.grid[6].state !== 'empty';
    }, diagCurId, { timeout: 20000 });
    ok('Diagonale HILO: erst Karten weg, dann „Waagrecht“ mit Vorschau gewählt, zwei volle Spalten, leere Felder ohne Platzhalter');
    await tv.waitForTimeout(160);
    await shot(tv, '17-tv-hilo-slide.png');
    await tv.waitForTimeout(1200);
    await diagPhone.waitForFunction((id) => {
      const h = window.__HILO_PHONE__;
      const pv = h.getView();
      if (!pv) return false;
      const p = pv.players.filter((x) => x.id === id)[0];
      return !!(p && p.grid[2].state === 'empty' && p.grid[5].state === 'empty' && p.grid[8].state === 'empty' && p.grid[0].state !== 'empty');
    }, diagCurId, { timeout: 15000 });
    await shot(diagPhone, '18-phone-after-hilo.png');

    await runExtraScenarios({ makeContext, attachErrors, openTv, openPhone, joinForm, tvView, phoneView, waitTvPhase, waitPhonePhase, revealInitial, playRound, shot, ok, step, assert, relay, turnRelay: relay });

    step('Konsolenfehler prüfen');
    if (errors.length > 0) {
      throw new Error('Browserfehler:\n' + errors.join('\n'));
    }
    ok('Keine Konsolen- oder Seitenfehler');

    console.log('\nE2E BESTANDEN. Screenshots: ' + path.relative(root, shotsDir));
  } finally {
    await browser.close().catch(() => {});
    if (relay) await relay.close().catch(() => {});
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch(function (err) {
  console.error('\nE2E FEHLGESCHLAGEN:\n' + (err && err.stack ? err.stack : err));
  process.exitCode = 1;
});
