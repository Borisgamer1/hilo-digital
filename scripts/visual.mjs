// Visual review helper: captures TV tables with 2, 4 and 6 players, a seat
// close-up, a phone game view, a pending draw, a HILO resolution and a large
// card gallery with all 8 colours plus the card back. Screenshots go to
// artifacts/screenshots/visual-*.png. Not part of the automated test suite.
// Usage: node scripts/visual.mjs

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createStaticServer, listen } from './serve-lib.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const shotsDir = path.join(root, 'artifacts', 'screenshots');
fs.mkdirSync(shotsDir, { recursive: true });

const PORT = Number(process.env.VISUAL_PORT || 4322);
const BASE = 'http://127.0.0.1:' + PORT;
const NAMES = ['Anna', 'Boris', 'Cem', 'Dora', 'Emil', 'Fynn'];

async function shot(page, name) {
  await page.screenshot({ path: path.join(shotsDir, name) });
}

async function joinPhone(browser, code, name) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, locale: 'de-DE' });
  const page = await ctx.newPage();
  await page.goto(BASE + '/join.html');
  await page.waitForSelector('#joinForm');
  await page.fill('#roomInput', code);
  await page.fill('#nameInput', name);
  await page.click('#joinBtn');
  await page.waitForFunction(
    () => {
      const h = window.__HILO_PHONE__;
      return !!(h && h.isJoined() && h.getView() && h.getView().phase === 'lobby');
    },
    null,
    { timeout: 45000 }
  );
  return page;
}

async function revealInitial(phone) {
  await phone.waitForSelector('.cell.is-selectable[data-cell="0"]', { timeout: 30000 });
  await phone.click('.cell.is-selectable[data-cell="0"]');
  await phone.click('.cell.is-selectable[data-cell="1"]');
}

async function buildRoom(browser, count, label) {
  const tvCtx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1, locale: 'de-DE' });
  const tv = await tvCtx.newPage();
  await tv.goto(BASE + '/');
  await tv.waitForSelector('#lobbyTicket .ticket-head');
  await tv.waitForFunction(
    () => {
      const h = window.__HILO_TV__;
      return !!(h && h.getHostStatus() === 'ready' && h.getRoomCode() && h.getRoomCode().length === 5);
    },
    null,
    { timeout: 45000 }
  );
  const code = await tv.evaluate(() => window.__HILO_TV__.getRoomCode());
  const phones = [];
  for (let i = 0; i < count; i++) phones.push(await joinPhone(browser, code, NAMES[i]));
  await tv.waitForFunction(
    (n) => {
      const v = window.__HILO_TV__.getView();
      return !!(v && v.players && v.players.length === n);
    },
    count,
    { timeout: 30000 }
  );
  await tv.waitForTimeout(350);
  await shot(tv, 'visual-tv-lobby-' + label + '.png');
  if (label === '2') {
    // Host lobby on a tablet uses the full screen (two-column join/lobby layout).
    await phones[0].setViewportSize({ width: 768, height: 1024 });
    await phones[0].waitForTimeout(300);
    await shot(phones[0], 'visual-phone-lobby-tablet.png');
    await phones[0].setViewportSize({ width: 390, height: 844 });
    await phones[0].waitForTimeout(200);
  }
  // The first joined player (phones[0]) is the host and starts on the phone.
  await phones[0].click('#lobbyPanel [data-host-cmd="start"]');
  await tv.waitForFunction(
    () => {
      const v = window.__HILO_TV__.getView();
      return !!(v && v.phase === 'reveal2');
    },
    null,
    { timeout: 20000 }
  );
  for (let i = 0; i < phones.length; i++) await revealInitial(phones[i]);
  await tv.waitForFunction(
    () => {
      const v = window.__HILO_TV__.getView();
      return !!(v && v.phase === 'spin');
    },
    null,
    { timeout: 15000 }
  );
  await tv.waitForSelector('#wheelOverlay:not([hidden]) .wheel-label', { timeout: 8000 });
  await tv.waitForTimeout(900);
  if (label === '2') await shot(phones[0], 'visual-phone-wheel-spin.png');
  await shot(tv, 'visual-tv-wheel-spin-' + label + '.png');
  await tv.waitForFunction(() => window.__HILO_TV__.getWheelState().landed, null, { timeout: 12000 });
  if (label === '2') {
    const winId = await tv.evaluate(() => window.__HILO_TV__.getWheelState().winnerId);
    const winIdx = await tv.evaluate((id) => window.__HILO_TV__.getView().players.findIndex((p) => p.id === id), winId);
    const winPhone = phones[winIdx >= 0 ? winIdx : 0];
    await winPhone.waitForFunction(() => window.__HILO_PHONE__.getSpinState().landed, null, { timeout: 5000 });
    await winPhone.waitForTimeout(420);
    await shot(winPhone, 'visual-phone-wheel-result.png');
  }
  await tv.waitForTimeout(140);
  await shot(tv, 'visual-tv-wheel-result-' + label + '.png');
  await tv.waitForFunction(
    () => {
      const v = window.__HILO_TV__.getView();
      return !!(v && v.phase === 'playing');
    },
    null,
    { timeout: 30000 }
  );
  await tv.waitForTimeout(2600);
  await shot(tv, 'visual-tv-' + label + 'players.png');
  if (label === '2') {
    const seat = await tv.$('.seat.is-active');
    const box = seat ? await seat.boundingBox() : null;
    if (box) {
      await tv.screenshot({
        path: path.join(shotsDir, 'visual-tv-seat-closeup.png'),
        clip: { x: Math.max(0, box.x - 14), y: Math.max(0, box.y - 14), width: box.width + 28, height: box.height + 28 },
      });
    }
  }
  return { tv, tvCtx, phones };
}

async function closeRoom(room) {
  for (let i = 0; i < room.phones.length; i++) {
    try { await room.phones[i].context().close(); } catch (e) { /* ignore */ }
  }
  try { await room.tvCtx.close(); } catch (e) { /* ignore */ }
}

async function captureCardGallery(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 966 }, deviceScaleFactor: 1, locale: 'de-DE' });
  const page = await ctx.newPage();
  await page.goto(BASE + '/');
  await page.waitForSelector('#hilo-card-sprite', { state: 'attached', timeout: 30000 });
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => {
    const card = window.__HILO_TV__.cardHtml;
    const c = (color, value, faceUp) => card(color ? { id: 'gal-' + color + value, color: color, value: value } : null, faceUp !== false);
    const sprite = document.getElementById('hilo-card-sprite');
    document.body.innerHTML = '';
    document.body.appendChild(sprite);
    document.body.insertAdjacentHTML(
      'beforeend',
      '<style>' +
        '.gal{position:fixed;top:0;right:0;bottom:0;left:0;background:#12271d;display:flex;flex-direction:column;align-items:center;justify-content:center;}' +
        '.gal-row{display:flex;justify-content:center;align-items:flex-start;}' +
        '.gal-big{gap:20px;margin-bottom:24px;}' +
        '.gal-big .card{font-size:35px;}' +
        '.gal-small{gap:12px;}' +
        '.gal-small .card{font-size:18px;}' +
        '</style>' +
        '<div class="gal"><div class="gal-row gal-big">' +
        c('pink', 7) + c('yellow', 10) + c('green', -1) + c(null, 0, false) + c('navy', 5) +
        '</div><div class="gal-row gal-small">' +
        c('red', -1) + c('orange', 11) + c('yellow', 0) + c('lime', -1) + c('green', 7) + c('blue', 9) + c('navy', 5) + c('pink', 3) +
        '</div></div>'
    );
  });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(250);
  await shot(page, 'visual-cards-closeup.png');
  await ctx.close();
}

async function main() {
  const server = createStaticServer(dist);
  await listen(server, PORT, '127.0.0.1');
  const browser = await chromium.launch({ headless: true, args: ['--disable-features=WebRtcHideLocalIpsWithMdns'] });
  try {
    // 2 players: also capture phone view, HILO effect and a pending draw.
    const two = await buildRoom(browser, 2, '2');
    const v2 = await two.tv.evaluate(() => window.__HILO_TV__.getView());
    const starterId = v2.currentPlayerId;
    const starterPhone = two.phones[v2.players.findIndex((p) => p.id === starterId)];
    await shot(starterPhone, 'visual-phone-game.png');
    // Full-screen layouts on tablet portrait/landscape, landscape phone and a tiny phone.
    const sizes = [
      [768, 1024, 'tablet-portrait'],
      [1180, 820, 'tablet-landscape'],
      [844, 390, 'landscape-phone'],
      [320, 568, 'small-phone'],
    ];
    for (const [w, h, name] of sizes) {
      await starterPhone.setViewportSize({ width: w, height: h });
      await starterPhone.waitForTimeout(350);
      await shot(starterPhone, 'visual-phone-' + name + '.png');
    }
    await starterPhone.setViewportSize({ width: 390, height: 844 });
    await starterPhone.waitForTimeout(300);

    // Last-round warning overlay on the TV (preview hook, same markup as the
    // real event). Wait until it auto-dismisses before continuing.
    await two.tv.evaluate(() => window.__HILO_TV__.previewLastRound('Boris'));
    await two.tv.waitForTimeout(700);
    await shot(two.tv, 'visual-tv-last-round.png');
    await two.tv.waitForFunction(() => document.getElementById('lastRound').hidden, null, { timeout: 8000 });

    // Prepare a HILO row for the current player: two open red cards and a blue
    // card in cell 2; the discard top becomes red. The phone takes the discard
    // and swaps it into cell 2, which completes the red row.
    await two.tv.evaluate(() => {
      const s = window.__HILO_TV__.host.getState();
      const p = s.players.filter((x) => x.id === s.currentPlayerId)[0];
      p.grid[0] = { id: 'vis-a', color: 'red', value: 1 };
      p.revealed[0] = true;
      p.grid[1] = { id: 'vis-b', color: 'red', value: 2 };
      p.revealed[1] = true;
      p.grid[2] = { id: 'vis-c', color: 'blue', value: 3 };
      p.revealed[2] = true;
      if (!s.discardPile.length) s.discardPile.push({ id: 'vis-d', color: 'red', value: 4 });
      else s.discardPile[s.discardPile.length - 1] = { id: 'vis-d', color: 'red', value: 4 };
    });
    await starterPhone.click('[data-pile="discard"]');
    await starterPhone.waitForFunction(
      () => {
        const h = window.__HILO_PHONE__;
        const pv = h.getView();
        return !!(pv && pv.pending && pv.pending.playerId === pv.selfId);
      },
      null,
      { timeout: 20000 }
    );
    await starterPhone.waitForTimeout(170);
    await shot(starterPhone, 'visual-phone-take-flight.png');
    await starterPhone.waitForTimeout(650);
    await shot(starterPhone, 'visual-phone-pending.png');
    // Direct UX: one tap on cell 2 swaps the held red card in immediately.
    await starterPhone.click('.cell[data-cell="2"]');
    await two.tv.waitForFunction(
      (id) => {
        const v = window.__HILO_TV__.getView();
        if (!v || v.phase !== 'playing') return false;
        const p = v.players.filter((x) => x.id === id)[0];
        // Row 0..2 cleared, remaining cards slide up: cells 6..8 are now empty.
        return !!(p && p.grid[6].state === 'empty' && p.grid[7].state === 'empty' && p.grid[8].state === 'empty' && p.grid[0].state !== 'empty');
      },
      starterId,
      { timeout: 20000 }
    );
    await two.tv.waitForTimeout(220);
    await shot(two.tv, 'visual-tv-hilo.png');
    await two.tv.waitForTimeout(1450);
    await shot(two.tv, 'visual-tv-after-hilo.png');
    await shot(starterPhone, 'visual-phone-after-hilo.png');

    // Diagonal HILO: the three cards vanish first, then the phone chooses
    // horizontal (Waagrecht) with a hold preview before the field slides.
    const vDiag = await two.tv.evaluate(() => window.__HILO_TV__.getView());
    const diagId = vDiag.currentPlayerId;
    const diagPhone = two.phones[vDiag.players.findIndex((p) => p.id === diagId)];
    await diagPhone.waitForSelector('[data-pile="discard"]:not([disabled])', { timeout: 20000 });
    await two.tv.evaluate(() => {
      const s = window.__HILO_TV__.host.getState();
      const p = s.players.filter((x) => x.id === s.currentPlayerId)[0];
      p.grid[0] = { id: 'vis-d0', color: 'red', value: 1 };
      p.revealed[0] = true;
      p.grid[4] = { id: 'vis-d4', color: 'red', value: 2 };
      p.revealed[4] = true;
      p.grid[8] = { id: 'vis-d8', color: 'blue', value: 3 };
      p.revealed[8] = true;
      if (!s.discardPile.length) s.discardPile.push({ id: 'vis-dd', color: 'red', value: 5 });
      else s.discardPile[s.discardPile.length - 1] = { id: 'vis-dd', color: 'red', value: 5 };
    });
    await diagPhone.click('[data-pile="discard"]');
    await diagPhone.waitForFunction(
      () => {
        const h = window.__HILO_PHONE__;
        const pv = h.getView();
        return !!(pv && pv.pending && pv.pending.playerId === pv.selfId);
      },
      null,
      { timeout: 20000 }
    );
    await diagPhone.click('.cell[data-cell="8"]');
    await two.tv.waitForFunction(
      () => {
        const v = window.__HILO_TV__.getView();
        return !!(v && v.pendingHilo && v.pendingHilo.cells.length === 3);
      },
      null,
      { timeout: 20000 }
    );
    await diagPhone.waitForTimeout(180);
    await shot(diagPhone, 'visual-phone-hilo-removing.png');
    await shot(two.tv, 'visual-tv-hilo-dissolve.png');
    await diagPhone.waitForSelector('[data-dock="hilo-horizontal"]', { timeout: 10000 });
    await diagPhone.waitForSelector('[data-dock="hilo-vertical"]', { timeout: 10000 });
    await diagPhone.waitForTimeout(180);
    await shot(two.tv, 'visual-tv-hilo-choice.png');
    await shot(diagPhone, 'visual-phone-hilo-choice.png');
    const dBox = await diagPhone.locator('[data-dock="hilo-horizontal"]').boundingBox();
    if (dBox) {
      await diagPhone.mouse.move(dBox.x + dBox.width / 2, dBox.y + dBox.height / 2);
      await diagPhone.mouse.down();
      await diagPhone.waitForFunction(() => window.__HILO_PHONE__.getHiloPreviewDir() === 'horizontal', null, { timeout: 5000 });
      await diagPhone.waitForTimeout(210);
      await shot(diagPhone, 'visual-phone-hilo-preview.png');
      await diagPhone.mouse.up();
    } else {
      await diagPhone.click('[data-dock="hilo-horizontal"]');
    }
    await two.tv.waitForFunction(
      (prevId) => {
        const v = window.__HILO_TV__.getView();
        if (!v) return false;
        return !v.pendingHilo && (v.phase !== 'playing' || v.currentPlayerId !== prevId);
      },
      diagId,
      { timeout: 30000 }
    );
    await two.tv.waitForTimeout(230);
    await shot(two.tv, 'visual-tv-hilo-slide-diag.png');
    await two.tv.waitForTimeout(1400);
    await shot(two.tv, 'visual-tv-after-hilo-diag.png');
    await shot(diagPhone, 'visual-phone-after-hilo-diag.png');

    // Next player draws: phone view with a pending card.
    const v2b = await two.tv.evaluate(() => window.__HILO_TV__.getView());
    const nextPhone = two.phones[v2b.players.findIndex((p) => p.id === v2b.currentPlayerId)];
    await nextPhone.waitForSelector('[data-pile="draw"]:not([disabled])', { timeout: 20000 });
    await nextPhone.click('[data-pile="draw"]');
    await nextPhone.waitForFunction(
      () => {
        const h = window.__HILO_PHONE__;
        const pv = h.getView();
        return !!(pv && pv.pending && pv.pending.playerId === pv.selfId);
      },
      null,
      { timeout: 20000 }
    );
    await nextPhone.waitForTimeout(170);
    await shot(nextPhone, 'visual-phone-draw-flight.png');
    await shot(two.tv, 'visual-tv-draw-flight.png');
    await nextPhone.waitForTimeout(700);
    await shot(nextPhone, 'visual-phone-draw.png');
    await nextPhone.click('[data-dock="mode-discard"]');
    const pvNext = await nextPhone.evaluate(() => window.__HILO_PHONE__.getView());
    const selfNext = pvNext.players.find((p) => p.id === pvNext.selfId);
    let hiddenIdx = 0;
    for (let i = 0; i < selfNext.grid.length; i++) {
      if (selfNext.grid[i].state === 'hidden') { hiddenIdx = i; break; }
    }
    // Direct UX: tapping the hidden card discards the drawn card and reveals it.
    await nextPhone.click('.cell[data-cell="' + hiddenIdx + '"]');
    await nextPhone.waitForTimeout(190);
    await shot(nextPhone, 'visual-phone-discard-flight.png');
    await shot(two.tv, 'visual-tv-discard-flight.png');
    await nextPhone.waitForTimeout(950);
    await shot(nextPhone, 'visual-phone-after-discard.png');
    await closeRoom(two);

    // 3, 4, 5 and 6 players: TV table layouts around the larger pool.
    const three = await buildRoom(browser, 3, '3');
    await closeRoom(three);
    const four = await buildRoom(browser, 4, '4');
    await closeRoom(four);
    const five = await buildRoom(browser, 5, '5');
    await closeRoom(five);
    const six = await buildRoom(browser, 6, '6');
    await closeRoom(six);

    // Large card gallery with every colour, wide/negative values and the back.
    await captureCardGallery(browser);

    console.log('Visuelle Screenshots gespeichert in ' + shotsDir);
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
