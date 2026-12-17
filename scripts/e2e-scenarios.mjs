// Extra E2E scenarios, called from scripts/e2e.mjs:
//   A) Host phone + two bots play a complete round on the TV alone.
//   B) Real phones and one bot share a lobby and a round.
//   C) Relay works with WebRTC completely unavailable.
//   D) PeerJS fallback still works with the relay disabled (local TURN relay).

export async function runExtraScenarios(h) {
  const { makeContext, attachErrors, openTv, openPhone, joinForm, tvView, waitTvPhase, revealInitial, playRound, shot, ok, step, assert, turnRelay } = h;

  // ---------------------------------------------------------------------
  // A) Host + two bots: lobby, free reveal, full round without phone input.
  // ---------------------------------------------------------------------
  step('Bots: Host-Handy füllt die Lobby, Bots decken auf und spielen eine ganze Runde');
  const botTv = await openTv({}, 'Bot-TV');
  const botHost = await openPhone({}, 'Bot-Host');
  await joinForm(botHost.page, botTv.code, 'Lea');
  assert((await botHost.page.evaluate(() => window.__HILO_PHONE__.getTransport())) === 'relay', 'Bot-Host verbindet über das Relay');
  const addBot = '#lobbyPanel [data-host-cmd="addBot"]:not([disabled])';
  await botHost.page.waitForSelector(addBot, { timeout: 10000 });
  await botHost.page.click(addBot);
  await botTv.page.waitForFunction(() => window.__HILO_TV__.getView().players.length === 2, null, { timeout: 10000 });
  await botHost.page.click(addBot);
  await botTv.page.waitForFunction(() => {
    const v = window.__HILO_TV__.getView();
    return !!(v && v.players.length === 3 && v.players[1].isBot && v.players[2].isBot);
  }, null, { timeout: 10000 });
  await botHost.page.waitForFunction(() => {
    const v = window.__HILO_PHONE__.getView();
    return !!(v && v.players.length === 3 && document.querySelectorAll('#lobbyPanel .lobby-remove').length === 2);
  }, null, { timeout: 10000 });
  const botLobby = await tvView(botTv.page);
  assert(botLobby.players.map((p) => p.name).join(',') === 'Lea,Bot Mia,Bot Finn', 'Bot-Namen in der Lobby (' + botLobby.players.map((p) => p.name).join(',') + ')');
  assert((await botHost.page.locator('#lobbyPanel .lobby-remove').count()) === 2, 'Host-Handy zeigt Entfernen für beide Bots');
  assert((await botHost.page.locator('#lobbyPanel [data-host-cmd="start"]').isEnabled()), 'Start-Knopf ist mit Host + Bots aktiv');
  await botTv.page.waitForTimeout(400);
  await shot(botTv.page, '19-tv-lobby-bots.png');
  await shot(botHost.page, '19b-phone-lobby-bots.png');
  // Add a third bot and remove it again through the host UI.
  await botHost.page.click(addBot);
  await botTv.page.waitForFunction(() => window.__HILO_TV__.getView().players.length === 4, null, { timeout: 10000 });
  await botHost.page.waitForFunction(() => {
    const v = window.__HILO_PHONE__.getView();
    return !!(v && v.players.length === 4 && document.querySelectorAll('#lobbyPanel .lobby-remove').length === 3);
  }, null, { timeout: 10000 });
  const extraBotId = await botHost.page.evaluate(() => {
    const v = window.__HILO_PHONE__.getView();
    return v.players[v.players.length - 1].id;
  });
  await botHost.page.click('#lobbyPanel .lobby-remove[data-player="' + extraBotId + '"]');
  await botTv.page.waitForFunction(() => window.__HILO_TV__.getView().players.length === 3, null, { timeout: 10000 });
  await botHost.page.waitForFunction(() => {
    const v = window.__HILO_PHONE__.getView();
    return !!(v && v.players.length === 3 && document.querySelectorAll('#lobbyPanel .lobby-remove').length === 2);
  }, null, { timeout: 10000 });
  ok('Bots per Host-Handy hinzugefügt (Bot Mia, Bot Finn) und wieder entfernt');

  await botHost.page.click('#lobbyPanel [data-host-cmd="start"]');
  await waitTvPhase(botTv.page, 'reveal2', { roundNumber: 1 });
  await revealInitial(botHost.page);
  const hostId = await botHost.page.evaluate(() => window.__HILO_PHONE__.getSelfId());
  const botPhones = {};
  botPhones[hostId] = botHost.page;
  await waitTvPhase(botTv.page, 'spin', { roundNumber: 1 });
  await botTv.page.waitForSelector('#wheelOverlay:not([hidden]) .wheel-label', { timeout: 8000 });
  const botSpin = await botTv.page.evaluate(() => {
    const v = window.__HILO_TV__.getView();
    return v.starterSpin ? { winnerId: v.starterSpin.winnerId, rotation: v.starterSpin.rotation, starterId: v.starterId, labels: document.querySelectorAll('#wheelOverlay .wheel-label').length } : null;
  });
  assert(!!botSpin && botSpin.labels === 3, 'Glücksrad zeigt Host und beide Bots (' + JSON.stringify(botSpin) + ')');
  assert(botSpin.winnerId === botSpin.starterId, 'Rad-Gewinner ist Startspieler (Bots)');
  await botTv.page.waitForTimeout(1400);
  await shot(botTv.page, '19c-tv-wheel-bots.png');
  const botSpinPhase = await botTv.page.evaluate(() => window.__HILO_TV__.getView().phase);
  assert(botSpinPhase === 'spin', 'Phase bleibt während des Rads auf spin (' + botSpinPhase + ')');
  await waitTvPhase(botTv.page, 'playing', { roundNumber: 1 });
  await botHost.page.waitForFunction(() => {
    const v = window.__HILO_PHONE__.getView();
    return !!(v && v.phase === 'playing');
  }, null, { timeout: 20000 });
  const revealed = await botTv.page.evaluate(() => {
    const v = window.__HILO_TV__.getView();
    return v.players.map((p) => ({ name: p.name, isBot: p.isBot, open: p.grid.filter((c) => c.state === 'open').length }));
  });
  assert(revealed.every((p) => p.open >= 2), 'Alle Spieler inkl. Bots haben Startkarten aufgedeckt (' + JSON.stringify(revealed) + ')');
  assert(revealed.filter((p) => p.isBot).length === 2, 'TV zeigt zwei Bots als normale Spieler');
  ok('Bots decken ihre Startkarten ohne Handy-Eingabe auf');

  const botStats = { turns: 0, maxMs: 0, totalMs: 0 };
  const botTurns = await playRound(botTv.page, botPhones, { botStats, maxTurns: 160 });
  await botTv.page.waitForFunction(() => {
    const v = window.__HILO_TV__.getView();
    return !!(v && (v.phase === 'roundEnd' || v.phase === 'gameOver'));
  }, null, { timeout: 15000 });
  const botEnd = await tvView(botTv.page);
  assert(!!botEnd.roundResult && botEnd.roundResult.results.length === 3, 'Rundenwertung mit 3 Spielern (Host + 2 Bots)');
  assert(botStats.turns >= 1, 'Mindestens ein Bot-Zug lief ohne Handy-Eingabe');
  assert(botStats.maxMs < 15000, 'Bot-Zug dauert nicht ewig (' + botStats.maxMs + ' ms)');
  const botIds = botEnd.players.filter((p) => p.isBot).map((p) => p.id);
  assert(botIds.every((id) => botEnd.roundResult.results.some((r) => r.playerId === id)), 'Bots stehen in der Wertung');
  let pointsTotal = 0;
  for (let i = 0; i < botEnd.roundResult.results.length; i++) pointsTotal += botEnd.roundResult.results[i].points;
  let totalsTotal = 0;
  for (let i = 0; i < botEnd.players.length; i++) totalsTotal += botEnd.players[i].total;
  assert(pointsTotal === totalsTotal, 'Gesamtstände stimmen mit der Rundenwertung überein');
  ok('Host + 2 Bots: Runde beendet nach ' + botTurns + ' Zügen, ' + botStats.turns + ' Bot-Züge, max ' + botStats.maxMs + ' ms pro Zug');
  await botTv.page.waitForTimeout(2300);
  if (botEnd.phase === 'roundEnd') {
    assert(await botTv.page.locator('#resultOverlay').isVisible(), 'TV zeigt die Rundenwertung mit Bots');
    await shot(botTv.page, '20-tv-round-end-bots.png');
    await botHost.page.waitForSelector('#resultSheet [data-host-cmd="nextRound"]', { timeout: 15000 });
  } else {
    await shot(botTv.page, '20-tv-game-over-bots.png');
  }
  await shot(botHost.page, '20b-phone-round-result-bots.png');
  await botHost.ctx.close();
  await botTv.ctx.close();

  // ---------------------------------------------------------------------
  // B) Mixed lobby: host + guest + one bot.
  // ---------------------------------------------------------------------
  step('Bots mischen sich mit echten Handys: Lobby, Start und Bot-Zug');
  const mixTv = await openTv({}, 'Mix-TV');
  const mixHost = await openPhone({}, 'Mix-Host');
  await joinForm(mixHost.page, mixTv.code, 'Lea');
  const mixGuest = await openPhone({}, 'Mix-Gast');
  await joinForm(mixGuest.page, mixTv.code, 'Tom');
  await mixTv.page.waitForFunction(() => window.__HILO_TV__.getView().players.length === 2, null, { timeout: 10000 });
  assert((await mixGuest.page.locator('#lobbyPanel [data-host-cmd]').count()) === 0, 'Gast-Handy hat keine Host-Knöpfe (auch keinen Bot-Knopf)');
  await mixHost.page.waitForSelector(addBot, { timeout: 10000 });
  await mixHost.page.click(addBot);
  await mixTv.page.waitForFunction(() => window.__HILO_TV__.getView().players.length === 3, null, { timeout: 10000 });
  const mixLobby = await tvView(mixTv.page);
  assert(mixLobby.players.map((p) => p.name).join(',') === 'Lea,Tom,Bot Mia', 'Echte Spieler und Bot teilen sich die Lobby (' + mixLobby.players.map((p) => p.name).join(',') + ')');
  assert(mixLobby.players[2].isBot === true && mixLobby.players[0].isBot === false, 'Nur der dritte Spieler ist ein Bot');
  await mixHost.page.click('#lobbyPanel [data-host-cmd="start"]');
  await waitTvPhase(mixTv.page, 'reveal2', { roundNumber: 1 });
  await revealInitial(mixHost.page);
  await revealInitial(mixGuest.page);
  await waitTvPhase(mixTv.page, 'spin', { roundNumber: 1 });
  const mixSpin = await mixTv.page.evaluate(() => {
    const v = window.__HILO_TV__.getView();
    return v.starterSpin ? { winnerId: v.starterSpin.winnerId, starterId: v.starterId, rotation: v.starterSpin.rotation } : null;
  });
  assert(!!mixSpin && mixSpin.winnerId === mixSpin.starterId, 'Glücksrad bestimmt den Startspieler auch mit Bot');
  for (const p of [mixHost.page, mixGuest.page]) {
    await p.waitForFunction(() => {
      const v = window.__HILO_PHONE__.getView();
      return !!(v && v.phase === 'spin' && v.starterSpin);
    }, null, { timeout: 10000 });
  }
  for (const p of [mixHost.page, mixGuest.page]) {
    const sameSpin = await p.evaluate((w) => {
      const v = window.__HILO_PHONE__.getView();
      return !!(v && v.phase === 'spin' && v.starterSpin && v.starterSpin.winnerId === w && v.starterId === w);
    }, mixSpin.winnerId);
    assert(sameSpin, 'Handy zeigt dasselbe Rad-Ergebnis wie der TV');
  }
  await waitTvPhase(mixTv.page, 'playing', { roundNumber: 1 });
  for (const p of [mixHost.page, mixGuest.page]) {
    await p.waitForFunction(() => {
      const v = window.__HILO_PHONE__.getView();
      return !!(v && v.phase === 'playing');
    }, null, { timeout: 20000 });
  }
  const botSeat = await mixTv.page.locator('.seat[data-player-id]').filter({ hasText: 'Bot Mia' }).count();
  assert(botSeat === 1, 'TV zeigt den Bot als normalen Sitz');
  const mixIds = {};
  mixIds[await mixHost.page.evaluate(() => window.__HILO_PHONE__.getSelfId())] = mixHost.page;
  mixIds[await mixGuest.page.evaluate(() => window.__HILO_PHONE__.getSelfId())] = mixGuest.page;
  await mixTv.page.waitForTimeout(300);
  await shot(mixTv.page, '21-tv-mixed-bots.png');
  const mixStats = { turns: 0, maxMs: 0, totalMs: 0 };
  const mixTurns = await playRound(mixTv.page, mixIds, { botStats: mixStats, stopAfter: 6, maxTurns: 160 });
  assert(mixStats.turns >= 1, 'Bot spielt im gemischten Spiel (' + mixStats.turns + ' Züge)');
  assert(mixStats.maxMs < 15000, 'Bot-Zug im gemischten Spiel dauert nicht ewig (' + mixStats.maxMs + ' ms)');
  const mixAfter = await tvView(mixTv.page);
  assert(mixAfter.players.some((p) => p.isBot && p.name === 'Bot Mia'), 'Bot bleibt im Spiel sichtbar');
  ok('Gemischt: Host, Gast und Bot – ' + mixTurns + ' Züge, davon ' + mixStats.turns + ' Bot-Züge (max ' + mixStats.maxMs + ' ms)');
  await mixGuest.ctx.close();
  await mixHost.ctx.close();
  await mixTv.ctx.close();

  // ---------------------------------------------------------------------
  // C) Relay without WebRTC: RTCPeerConnection is missing entirely.
  // ---------------------------------------------------------------------
  step('Relay ohne WebRTC: Verbindung steht auch, wenn Chrome kein RTCPeerConnection kann');
  const noRtcTv = await openTv({ noWebrtc: true }, 'Ohne-WebRTC-TV');
  await noRtcTv.page.waitForFunction(() => {
    const l = window.__HILO_TV__.getLinks();
    return !!(l && l.peerjs === 'lost');
  }, null, { timeout: 15000 });
  const noRtcLinks = await noRtcTv.page.evaluate(() => window.__HILO_TV__.getLinks());
  assert(noRtcLinks.relay === 'ready', 'TV-Relay ist ohne WebRTC bereit (' + JSON.stringify(noRtcLinks) + ')');
  assert(noRtcLinks.peerjs === 'lost', 'Direktverbindung meldet WebRTC nicht verfügbar (' + noRtcLinks.peerjsError + ')');
  const noRtcPhone = await openPhone({ noWebrtc: true }, 'Ohne-WebRTC-Handy');
  await joinForm(noRtcPhone.page, noRtcTv.code, 'Mika');
  assert((await noRtcPhone.page.evaluate(() => window.__HILO_PHONE__.getTransport())) === 'relay', 'Handy verbindet ohne WebRTC über das Relay');
  await noRtcTv.page.waitForFunction(() => {
    const v = window.__HILO_TV__.getView();
    return !!(v && v.players.length === 1 && v.players[0].name === 'Mika' && v.players[0].connected);
  }, null, { timeout: 10000 });
  ok('Ohne WebRTC: TV und Handy verbinden über das Relay, Lobby zeigt Mika');
  await noRtcPhone.ctx.close();
  await noRtcTv.ctx.close();

  // ---------------------------------------------------------------------
  // D) PeerJS fallback with the relay switched off (local TURN relay).
  // ---------------------------------------------------------------------
  step('PeerJS-Fallback: mit deaktiviertem Relay verbindet der direkte Weg über TURN');
  const allocBefore = turnRelay.stats.allocations;
  const sendsBefore = turnRelay.stats.sends;
  const pjTv = await openTv({ relayDisabled: true, turn: true }, 'PeerJS-TV');
  await pjTv.page.waitForFunction(() => {
    const l = window.__HILO_TV__.getLinks();
    return !!(l && l.peerjs === 'ready');
  }, null, { timeout: 30000 });
  const pjLinks = await pjTv.page.evaluate(() => window.__HILO_TV__.getLinks());
  assert(pjLinks.relay === 'lost', 'TV-Relay ist absichtlich deaktiviert (' + JSON.stringify(pjLinks) + ')');
  const pjPhone = await openPhone({ relayDisabled: true, turn: true }, 'PeerJS-Handy');
  await joinForm(pjPhone.page, pjTv.code, 'Nora');
  const pjTransport = await pjPhone.page.evaluate(() => window.__HILO_PHONE__.getTransport());
  assert(pjTransport === 'peerjs', 'Handy verbindet über den PeerJS-Fallback (' + pjTransport + ')');
  await pjTv.page.waitForFunction(() => {
    const v = window.__HILO_TV__.getView();
    return !!(v && v.players.length === 1 && v.players[0].name === 'Nora' && v.players[0].connected);
  }, null, { timeout: 10000 });
  assert(turnRelay.stats.allocations > allocBefore, 'TURN-Relay wurde für PeerJS genutzt (' + allocBefore + ' → ' + turnRelay.stats.allocations + ')');
  assert(turnRelay.stats.sends > sendsBefore, 'Datenpakete laufen über TURN (' + turnRelay.stats.sends + ')');
  ok('PeerJS-Fallback intakt: Transport peerjs, TURN Allocations ' + turnRelay.stats.allocations + ', Pakete ' + turnRelay.stats.sends);
  await pjPhone.ctx.close();
  await pjTv.ctx.close();
}
