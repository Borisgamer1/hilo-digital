# HiLo – Wohnzimmerspiel

HiLo als digitales Spiel fürs Wohnzimmer: Der Fernseher zeigt den Spieltisch, 2–6 Handys spielen über den Browser mit. Beitritt per QR-Code, Kurzcode oder Link. Der Punktezähler ist Teil des Spiels: Rundenwertung, Verdopplung des Runden-Enders, Gesamtstände, Spielende über 99 und Sieger werden automatisch berechnet.

Kein eigener Server, keine laufenden Kosten: Der TV ist der Host-Peer, die Handys verbinden sich direkt per WebRTC-Datenkanal (PeerJS 1.3.2). Alles ist statisch hostbar.

## Lokal starten

Voraussetzung: Node.js 20+ (entwickelt mit Node 24).

```bash
npm install
npm run dev
```

- TV: `http://localhost:3000/`
- Handy: `http://localhost:3000/join.html` oder QR-Code auf dem TV scannen
- Anderer Port: `PORT=8080 npm run dev`

**Wichtig für echte Handys im WLAN:** Öffne den TV nicht über `localhost`, sondern über die LAN-IP des Rechners, z. B. `http://192.168.1.20:3000/`. Der QR-Code und Link zeigen sonst auf `localhost` und funktionieren nur auf dem TV-Rechner. Alternativ kann die TV-URL den Parameter `?joinBase=https://deine-adresse/` tragen oder vor dem Laden `window.HILO_JOIN_BASE` setzen.

Weitere Befehle:

| Befehl | Zweck |
| --- | --- |
| `npm run build` | Baut alles nach `dist/` (TV-Bundle, Handy-Bundle, CSS, Fonts, HTML) |
| `npm start` | Liefert `dist/` auf Port 3000 aus (für den lokalen Test) |
| `npm run typecheck` | TypeScript-Prüfung |
| `npm test` | Logik- und Geheimhaltungstests (Vitest) |
| `npm run check:es5` | ES5-/Tizen-4-Prüfung des TV-Bundles (nach `npm run build`) |
| `npm run test:e2e` | Browser-E2E mit 1 TV + 3 Handys über das echte PeerJS-Netz |
| `npm run check` | Typecheck, Logiktests, Build und ES5-Prüfung nacheinander |

## Hosting

`dist/` ist komplett statisch und kann z. B. auf GitHub Pages oder Cloudflare Pages liegen (HTTPS). Es wird kein Server und keine Datenbank gebraucht.

- Der TV liegt unter `index.html`, das Handy unter `join.html` im selben Verzeichnis. Der Join-Link wird relativ zur TV-URL gebaut, funktioniert also auch in Unterpfaden.
- Abweichende Join-Adresse: `?joinBase=https://…/` an die TV-URL hängen oder `window.HILO_JOIN_BASE` setzen.
- PeerJS nutzt standardmäßig den öffentlichen PeerJS-Cloud-Broker (`0.peerjs.com`) und STUN von Cloudflare (`stun.cloudflare.com:3478`, `:443`, `:53`) sowie Google (`stun.l.google.com:19302`, `stun1.l.google.com:19302`). Direkte Verbindungen bleiben bevorzugt (`iceTransportPolicy: 'all'`, nie `relay`).
- Zusätzliche TURN-Server (UDP/TCP/TLS 443) werden vor dem Laden ergänzt: `window.HILO_ICE_SERVERS = [{ urls: ['turn:…?transport=udp', 'turn:…?transport=tcp', 'turns:…:443?transport=tcp'], username: '…', credential: '…' }]`. Die früheren kostenlosen offenen TURN-Relays von PeerJS und Metered Open Relay sind abgeschaltet; ein eigener coturn oder ein Free-Tier-Konto mit kurzlebigen Zugangsdaten ist für Relay-Fälle nötig.
- Für einen eigenen PeerServer: `window.HILO_PEER_CONFIG = { host, port, path, secure, key, config }` vor dem Laden setzen (siehe `src/shared/protocol.ts`).
- Für echte Handys HTTPS verwenden; lokale Tests gehen auch über HTTP im WLAN.

## Architektur

```
src/shared/    Regeln, Kartenmodell, Wertung, Sichten, Protokoll, Karten-Design
  cards.ts       104 Karten (8 Farben × Werte −1…11), Mischen
  scoring.ts     Rundenwertung (aus der Referenz hilo-counter übernommen)
  engine.ts      Reine Spiellogik: Lobby, Zugvalidierung, HILO, Rundenende, Spielende
  views.ts       Gekürzte Sichten pro Empfänger (Geheimhaltung)
  protocol.ts    Raumcodes, Join-URLs, PeerJS-Optionen, Nachrichtentypen
  sfx.ts         Web-Audio-Soundeffekte (Synthese, offline, WebKit-Fallback)
  narrator.ts    Narrator-Ansagen: vorab erzeugte MP3-Clips + optionale Web-Speech-Stimme
  cardMarkup.ts / card.css   Vektor-Karten (Vorder-/Rückseite), HiLo-Sticker-Logo, Icons

public/audio/narrator/   10 deutsche Narrator-Clips (MP3), CREDITS.md mit Stimme/Lizenz

src/tv/        TV-Client (Host)
  host.ts        PeerJS-Host, Join/Resume, Broadcast, Host-Kommandos
  main.ts        Rendering der 1920×1080-Bühne, QR-Ticket, Overlays, Kartenanimationen
  tv.css         Chrome-56-taugliches CSS (Flex, keine Grid/Modern-APIs)
  index.html

src/phone/     Handy-Client
  main.ts        PeerJS-Client, Reconnect, 3×3-Raster, Zug-Dock, Ergebnis-Sheets
  phone.css      Modernes CSS, Hochformat, Touch
  index.html

scripts/       build.mjs, serve.mjs, check-es5.mjs, e2e.mjs, visual.mjs
tests/         Vitest: Karten, Wertung, Engine, Geheimhaltung, Protokoll
```

Datenfluss und Geheimhaltung:

- Der TV hält den einzigen verbindlichen Spielstand (`GameState`) und wendet alle Aktionen an.
- Jedes Handy sendet nur `join`, `ping` oder `action` mit seiner eigenen Spieler-ID; der Host ignoriert fremde IDs. Host-Kommandos (`host`-Nachricht mit `start`, `nextRound`, `newGame`, `autoReveal`, `autoPlay`, `autoHilo`, `removePlayer`) werden nur angenommen, wenn sie vom ersten beigetretenen Spieler (`players[0]`, Host) kommen.
- Der Host sendet pro Handy eine eigene Sicht (`buildView(state, playerId)`): Ein Handy sieht nur die eigenen verdeckten Karten. Andere verdeckte Karten werden nie mitgeschickt. Der TV bekommt gar keine verdeckten Karten.
- Die Ablage und die gerade gezogene Karte sind öffentlich: `pending.card` steht in der TV-Sicht und in allen Handy-Sichten, damit jeder die gezogene Karte des Spielers am TV sieht.
- Der TV ist reine Anzeige und löst selbst keine Spielzüge aus: Start, nächste Runde und neues Spiel kommen ausschließlich vom Host-Handy. Die Wertung läuft ausschließlich auf dem TV.
- Raumcode: 5 Zeichen, Peer-ID `hilo-tv-<code>`. Das Handy speichert `{room, playerId, resumeToken, name}` in `localStorage` und kommt nach Verbindungsabbruch oder Reload mit derselben Spieler-ID zurück; der TV reserviert den Platz und zeigt Offline-Spieler an.

Die Regeln liegen in `src/shared/engine.ts` und sind unabhängig von DOM und Netzwerk. Der TV wird als klassisches IIFE-Bundle (`assets/tv.js`) gebaut, PeerJS wird aus `dist/peerjs.js` (1.3.2) per Babel nach ES5 transpiliert. Das Handy-Bundle ist modernes ES2018. Beide nutzen dieselben Dateien aus `src/shared/`.

## Regeln und getroffene Entscheidungen

- 104 Karten: 8 Farben (Rot, Orange, Gelb, Hellgrün, Grün, Blau, Dunkelblau, Pink) mit Werten −1 bis 11. Jeder hat 9 verdeckte Karten im 3×3-Raster.
- Rundenbeginn: Jeder deckt 2 beliebige eigene Karten auf. Die höchste Summe beginnt; bei Gleichstand der niedrigere Sitzplatz (früher beigetreten).
- Zug: Karte vom Nachziehstapel ziehen oder obere Ablagekarte nehmen. Dann mit einer eigenen Karte (offen oder verdeckt) tauschen. Nur nach dem Ziehen darf man stattdessen die Karte direkt ablegen und eine eigene verdeckte Karte aufdecken.
- Ablagekarte nehmen erzwingt einen Tausch. Ist der Nachziehstapel leer, wird die Ablage ohne die oberste Karte neu gemischt.
- HILO: Drei offene Karten gleicher Farbe waagrecht, senkrecht oder diagonal werden entfernt und auf die Ablage gelegt (niedrigste oben). Das Raster wird dabei immer wieder geschlossen, es entstehen keine Lücken oder Platzhalter:
  - Waagrechte Reihe: Die Karten darüber rutschen zeilenweise nach unten, leere Zeilen werden übersprungen.
  - Senkrechte Reihe: Die Karten rechts daneben rutschen spaltenweise nach links, leere Spalten werden übersprungen.
  - Diagonale: Der Spieler wählt am Handy die Richtung („Nach oben“ = Spalten nach oben, „Nach links“ = Zeilen nach links). Der Zug wartet auf diese Wahl (`pendingHilo`), TV und Handy heben die drei Felder hervor. Beide Richtungen ergeben ein geschlossenes Feld; mehrere vollständige Linien und Kaskaden werden nacheinander aufgelöst. Grade Linien laufen automatisch.
  Das gilt auch für HILOs beim finalen Aufdecken – entfernte Karten zählen nicht zur Summe.
- Rundenende: Sobald ein Spieler keine verdeckte Karte mehr hat, sind alle anderen genau einmal dran (Spieler mit leerem Raster werden übersprungen). Danach werden alle Karten aufgedeckt, HILOs aufgelöst und Summen gebildet.
- Wertung wie in der Referenz-App: Der Runden-Ender verdoppelt seine Summe, außer er hat allein die niedrigste Summe oder seine Summe ist negativ. Bei Gleichstand an der niedrigsten Summe wird verdoppelt.
- Spielende: Nach der Runde, in der mindestens ein Gesamtstand über 99 liegt. Es gewinnt der niedrigste Gesamtstand; Gleichstand ergibt mehrere Sieger. „Neues Spiel“ setzt Gesamtsummen und Verlauf zurück.
- Host: Der erste beigetretene Spieler (`players[0]`) ist Host. Sein Handy zeigt in der Lobby, im Zug-Dock und in den Ergebnis-Sheets die Knöpfe „Spiel starten“, „Nächste Runde“ und „Neues Spiel“; Gäste sehen nur einen Wartehinweis. Ist ein Spieler offline und am Zug (oder muss Startkarten aufdecken), kann der Host dessen Zug am Handy automatisch ausführen; in der Lobby kann er Offline-Spieler entfernen.

## Design und Karten

- **Karten (104 Stück, alles Vektor):** Weißer Papierrand (5,2 % je Seite), abgerundete Farbfläche mit heller Mitte und dunklerem Rand wie bei den gedruckten Schmidt-Karten. Jede der acht Farben hat ihr eigenes Ton-in-Ton-Muster (SVG-`<pattern>` im gemeinsamen Sprite, `ensureCardSprite()`): Rot schräges Labyrinth, Orange Hex-/Y-Netz, Gelb grobes Rechteck-Labyrinth, Hellgrün Winkel-/Fischgrätbündel, Grün feines Labyrinth, Blau Zickzack-Fischgrät, Dunkelblau Hex-Spiralen, Pink Quadratspiralen. Gelb ist etwas wärmer/goldener, Hellgrün etwas kühler/grüner, damit beide im HiLo-Sinn klar unterscheidbar bleiben. Große weiße Zahl (Montserrat 800) mit weichem Schatten, Eckzahlen oben links und unten rechts (gedreht) in großen weißen Eck-Aussparungen (36,8 % × 22 % der Karte). Keine Fotos, keine KI-Bilder.
- **Rückseite:** Fast schwarzes Panel mit feinem Regenbogen-Labyrinth (oben Orange/Rot/Gelb, Mitte Grün/Türkis, unten Blau/Violett/Pink), darauf das große HiLo-Sticker-Logo (Montserrat 900 italic: gelb-grünes „Hi“, schwarze Pfeilbox mit Auf-/Ab-Pfeil, violett-pinkes „Lo“) mit weißem Rand, dunkler Kontur und Schatten, außen weißer Kartenrand. Logo und Kartenrücken sind auf TV und Handy identisch.
- **Schriften:** Kartenzahlen und Logo nutzen Montserrat (700/800 normal, 900 italic) als lokale woff2-Dateien in `dist/assets/fonts/`; UI bleibt bei Fraunces und Instrument Sans.
- **TV:** Fester 1920×1080-Tisch mit Filz und Walnussrahmen. Alle 3×3-Felder aller Spieler sind sichtbar (verdeckt = Rückseite), mit Name, Punktestand und Zug-Markierung; eigene Layouts für 2 bis 6 Spieler. Die 3×3-Felder sind etwas kompakter, dafür sind Zieh- und Ablagestapel sowie die gehaltene Karte deutlich größer (rund 164 px breit); die gezogene Karte eines Spielers liegt groß in der Tischmitte und ist für alle sichtbar. Kompakte Layouts zeigen den Host dezent in der Statusleiste statt als Chip am Platz. Das farbige HiLo-Logo sitzt groß, ton-in-ton geprägt, im grünen Filz hinter dem Tisch. Kartenbewegung über WAAPI/Ghost-Karten in ruhigem Tempo: Ziehen, Aufdrehen, Tauschen, Ablegen; HILO-Karten fliegen gestaffelt (auch als Wellen bei Kaskaden), fehlende Felder werden ohne Platzhalter sofort weggeschoben. Rundenwertung und Spielende erscheinen als große animierte Overlays (Kartenwerte als Chips, Punkte zählen hoch, ×2-Stempel für den Runden-Ender, Sieger mit Konfetti-freiem Podest und Rundentabelle); die „Letzte Runde“-Warnung ist ein großes Banner mit Ton und Narrator. Nur `transform`/`opacity`, keine Dauer-Loops, keine Filter.
- **TV-Lobby:** Großes Ticket mit 460×460-QR-Code, Raumcode, Link und Spielerliste (2 Spalten, Host mit Krone markiert); darunter der Hinweis, dass der erste Spieler Host ist und am Handy startet.
- **Handy:** Klare Zustände statt vieler Knöpfe: Der Tischstreifen zeigt Stapel, Kartenmitte und Ablage als direkte Tap-Ziele (verdeckter Stapel zieht, Ablage nimmt die oberste Karte). Hält man eine gezogene Karte, erscheint im Dock ein Umschalter „Tauschen“ / „Ablegen“; ein Tipp auf ein eigenes Feld sendet sofort (kein Bestätigen-Knopf): offenes Feld tauscht, verdecktes Feld tauscht oder legt ab und deckt auf. Bei diagonalem HILO fragt das Dock nach der Schiebe-Richtung (zwei Pfeil-Knöpfe). Das Layout nutzt auf Tablet und im Querformat den ganzen Screen (zweispaltig: Board links, Stand/Tisch/Dock rechts), kleine Handys bis 320×568 bleiben ohne Scrollen; auf breiten Screens sind auch die Stapel größer. Ergebnis-Sheets sind auf Tablet zentriert (max. 720 px). Host-Knöpfe erscheinen dezent nur beim Host; Gäste sehen einen kurzen Wartehinweis. Dezente Toasts oben melden „Du bist dran“, „Karte abgelegt“, HILO und die letzte Runde; haptisches Feedback (`navigator.vibrate`, sanft und selten) nur wo unterstützt. Kartenanimationen: Ziehen, Nehmen, Tauschflug, Ablegen mit Aufdecken, HILO-Flug mit Richtungswellen, Deal und gestaffeltes Aufdecken; Ergebnis-Sheets erscheinen erst nach dem letzten Kartenflug. Der Vollbild-Button nutzt die echte Fullscreen-API (auf nicht unterstützten Browsern ausgeblendet).
- **Unslop-Richtung Handy:** Produkt = ruhiger Begleiter für den HiLo-Tisch auf dem TV; Charakter = konzentriert, taktil, app-artig; Welt = dunkles Tintengrün, Papierkarten, ein Messing-Akzent; Momente = die Karten und das direkte Tippen auf Stapel und Felder; Signature = klare Hairlines, ein Akzent (Messing) für Aktion und Zug, keine Emojis, keine Verläufe oder Glows, Karten bleiben der Star. Die Karten behalten ihr volles Design und ihre etwas weiter getrennten Gelb-/Hellgrün-Töne.

## Sound und Narrator (TTS)

- **Soundeffekte:** Alle Geräusche werden zur Laufzeit mit der Web Audio API synthetisiert (`src/shared/sfx.ts`) – keine externen Dateien, kein Netz, offlinefähig. Enthalten sind Karte ziehen, aufdecken, ablegen, tauschen, HILO, Rundenende, Verdopplung, Punkte-Ticks, Sieg, Klick und die „Letzte Runde“-Warnung; weiche Oszillator-/Rauschschichten mit Hüllkurven und Hall, ausgewogen leise. Auf Tizen 4/Chromium 56 mit `AudioContext`/`webkitAudioContext`-Fallback; Audio wird beim Boot und bei der ersten Interaktion entsperrt, blockiertes Autoplay erzeugt nur einen dezenten TV-Hinweis („Ton: einmal auf den Fernseher tippen“) und blockiert nie das Spiel. Der Ton-Schalter im TV-Kopf stoppt auch laufende Ansagen.
- **Narrator:** Tiefe deutsche Erzählerstimme für große Ereignisse (Spielstart, neue Runde, neues Spiel, letzte Runde, HILO, Richtungswahl, Rundenende, Verdopplung, Sieg, Gleichstand). Zehn Ansagen liegen vorab erzeugt als MP3 unter `public/audio/narrator/` (zusammen rund 193 KB) und werden auf dem TV abgespielt; kein TTS-Dienst wird zur Laufzeit aufgerufen. Stimme: Thorsten Müller, deutsches Piper-Modell `de_DE-thorsten_cc0-medium` (Thorsten-Voice/Piper-Thorsten-CC0), Lizenz **CC0 1.0**; Aufbereitung, Dauer und Lizenz stehen in [`public/audio/narrator/CREDITS.md`](public/audio/narrator/CREDITS.md).
- **Warum vorab erzeugt?** Der Tizen-4-Browser (Chromium 56) hat keine verlässliche Web-Speech-API; vorab erzeugte Dateien spielen überall gleich und offline. Nur wenn ein Gerät eine deutsche Web-Speech-Stimme anbietet, ergänzt der TV Sätze mit Spielernamen dynamisch („Boris hat die letzte Karte aufgedeckt …“); sonst spielt der passende Clip, während der Name groß im Banner steht. Ansagen sind Fire-and-forget mit Priorität und Zeitbegrenzung und blockieren weder Zug noch Animation.

## TV-Kompatibilität (Samsung Tizen 4.0 / Chromium 56)

Der TV-Teil verwendet klassische Scripts, ES5 und ein festes 1920×1080-Bühnenlayout, das per JavaScript auf den Bildschirm skaliert wird (kein CSS Grid, kein `gap`, kein `clamp()`/`min()`/`max()`, kein `backdrop-filter`, kein `filter`, kein `sticky`). CSS-3D-Transforms für die Karten sind erlaubt und werden genutzt; Animationen laufen über WAAPI mit Fallback und animieren nur `transform` und `opacity`. Audio nutzt `AudioContext` mit `webkitAudioContext`-Fallback und `HTMLAudioElement` für die MP3-Ansagen; `navigator.vibrate` und Web Speech werden nur nach Feature-Erkennung aufgerufen. Der TV hat keine Start- oder Aktionsknöpfe mehr, nur den Ton-Schalter und den Vollbild-Schalter.

`npm run check:es5` prüft:

1. `assets/tv.js` und `assets/peerjs.js` parsen mit acorn als ES5 (`ecmaVersion: 5`, klassisches Script).
2. Keine verbotene moderne Syntax in `tv.js` (optional chaining, `??`, Arrow Functions, `class`, `let`/`const`, Spread, Template Literals …).
3. Keine modernen Browser-APIs ohne Fallback (`Object.fromEntries`, `structuredClone`, `replaceAll`, `ResizeObserver`, `globalThis` …).
4. `tv.css` enthält kein CSS Grid, kein Flex-`gap`, kein `clamp()`/`min()`/`max()`, kein `aspect-ratio`, kein `backdrop-filter`, kein `sticky`.
5. `index.html` lädt nur klassische Scripts, `peerjs.js` vor `tv.js`.

Ergebnis des letzten Laufs: **bestanden** (Datum 2026-12-17). Der vollständige Bericht wird nach `dist/es5-report.txt` geschrieben.

## Tests

- `npm test` – 90 Logiktests (Vitest): Deck mit 104 Karten, Mischen, Startspieler, Zuglegalität, Pflicht-Tausch bei Ablagekarte, „Ablegen & aufdecken“, Nachziehstapel-Auffüllen, HILO-Erkennung und -Auflösung (mehrere Linien, niedrigste oben, Kompaktierung nach oben/links, diagonale Richtungswahl mit `pendingHilo`, Kaskaden), Rundenende mit letzter Runde, Verdopplung inkl. Gleichstand und negativer Summe, Spielende > 99, Gleichstand-Sieger, Sichtbarkeit/Geheimhaltung inkl. öffentlicher gezogener Karte, Host-Rechte (nur erster Spieler), Raumcodes, Protokoll und ICE-Optionen.
- `npm run test:e2e` – Browser-E2E mit Playwright/Chromium: 1 TV-Kontext (1920×1080) und 3 Handy-Kontexte (390×844, Touch) über den echten öffentlichen PeerJS-Broker. Chromium läuft als normales Chromium mit mDNS-Kandidaten (`WebRtcHideLocalIpsWithMdns` nicht deaktiviert); ein lokales Test-TURN-Relay (`scripts/turn-relay.mjs`, TCP) wird per `HILO_ICE_SERVERS` ergänzt, damit die Verbindung im UDP-blockierten Container real über Relay-Kandidaten zustande kommt. Getestet werden: Lobby mit QR-Code und Link, nur Host-Handy hat Startknopf, TV hat keine Start-/Aktionsknöpfe, Beitritt per Code-Formular und per Link, TURN-Nutzung, Ablehnung doppelter Namen, drei Join-Versuche bei falschem Code vor der Fehlermeldung, Start am Host-Handy, Aufdecken per direktem Tap ohne Bestätigen, Geheimhaltung in den Sichten, öffentlich sichtbare gezogene Karte (TV-View, anderes Handy, großes Karten-Element am TV), Sichtbarkeit des Fullscreen-Buttons, direkte Stapel-Taps (verdeckter Stapel zieht, Ablage nimmt nur noch), eine komplette Runde über die Handy-Oberfläche mit Nachziehen, Ablage nehmen, Tauschen und Ablegen/Aufdecken, Gegenrechnung der Wertung nach Regel, Reload-Reconnect mit gleicher Spieler-ID, nächste Runde, Spielende über 99 inkl. Siegerprüfung, Schließen/Öffnen des Ergebnis-Sheets, „Neues Spiel“ und diagonales HILO mit Richtungswahl am Handy (TV- und Handy-Hervorhebung, zwei Pfeil-Knöpfe, Kompaktierung nach links, leere Felder ohne Platzhalter). Screenshots landen in `artifacts/screenshots/`.
- `node scripts/visual.mjs` – erzeugt zusätzliche visuelle Screenshots (TV mit 2 bis 6 Spielern, Lobby, Letzte-Runde-Banner, Handy-Ansicht in 390×844, Tablet hoch/quer, Querformat-Handy und 320×568, Tablet-Lobby, Karte gezogen, HILO-Effekt, Nahaufnahme eines TV-Platzes sowie `visual-cards-closeup.png` mit allen acht Farben, großer/negativer Zahl und Rückseite) in `artifacts/screenshots/visual-*.png`. Braucht einen gebauten `dist/`-Stand und PeerJS-Cloud.
- `npm run check` – Typecheck, Logiktests, Build und ES5-Prüfung.

E2E-Voraussetzungen:

```bash
npx playwright install chromium
# nur falls Systembibliotheken fehlen:
npx playwright install-deps chromium
npm run build
npm run test:e2e
```

Das E2E-Skript startet einen eigenen statischen Server (Port `E2E_PORT`, Standard 4317) und beendet ihn danach. Chromium läuft ohne das Flag `--disable-features=WebRtcHideLocalIpsWithMdns`, also mit mDNS-Kandidaten wie im echten Chrome. Da im Container UDP außer DNS blockiert ist und es kein zuverlässiges kostenloses öffentliches TURN mehr gibt, startet das Skript ein lokales TURN-Testrelay auf `127.0.0.1` (TCP) und hängt es über `window.HILO_ICE_SERVERS` an die Standard-STUN-Server an. Damit wird der Relay-Fallback mit mDNS an real geprüft. Für den Test wird der echte PeerJS-Cloud-Broker benötigt.

## Offene Punkte und Risiken

- **Alter Tizen-TV:** Nicht auf einem echten Samsung-Gerät von 2018 getestet. Syntax, APIs, CSS und Audio-Fallbacks sind statisch geprüft; die Laufzeit auf dem Gerät (Leistung bei 3D-Karten, Vollbild, Ton-Entsperren, tatsächliche Lautstärke der Synthese-Clips und Narrator-MP3s) muss noch am Fernseher geprüft werden. Die Sounds und Ansagen wurden im Container nicht angehört (kein Audio-Ausgang), nur Pegel/Dauer der MP3s und das fehlerfreie Abspielverhalten im Browser geprüft. Eine Tizen-App-Verpackung gibt es nicht – der TV-Browser öffnet die URL.
- **PeerJS-Cloud und TURN:** Der öffentliche Broker ist kostenlos, aber ohne Garantie. Die öffentlichen TURN-Server von PeerJS (seit Dezember 2023) und Metered Open Relay (seit Oktober 2026) sind abgeschaltet; ein zuverlässiges kostenloses offenes TURN-Relay gibt es derzeit nicht. Standardmäßig sind deshalb nur zuverlässige STUN-Server aktiv; direkte Verbindungen und STUN-Fallback werden bevorzugt. Hinter symmetrischem NAT oder blockiertem UDP braucht es ein eigenes TURN-Relay (coturn) oder ein Free-Tier mit kurzlebigen Zugangsdaten, eingetragen über `window.HILO_ICE_SERVERS`; für zuverlässigeren Betrieb eigenen PeerServer per `window.HILO_PEER_CONFIG` setzen.
- **Netzwerk zu Hause:** TV und Handys müssen sich erreichen können. Öffnet man den TV über `localhost`, zeigt der QR-Code auf `localhost`; für echte Handys die LAN-IP oder eine HTTPS-Adresse verwenden.
- **Browser:** Handy-Code nutzt moderne Browser-Features (u. a. `dvh`, `min()/max()`, `closest`). Auf iOS/Safari wurde nicht separat getestet.
- **Screenshots:** Die visuelle Prüfung lief in Chromium (Desktop-Engine) mit 1920×1080 für den TV und 390×844, 320×568, 844×390, 768×1024 sowie 1180×820 für das Handy/Tablet. Echte TV-/Handy-Displays, 4K-Skalierung, Haptik und Touch-Gesten auf iOS/Android sind noch am Gerät zu prüfen.
- **Kein Anti-Cheat/Accounts:** Der TV ist vertrauenswürdig und gibt nur gefilterte Sichten heraus; wer Entwicklerwerkzeuge direkt auf dem TV öffnet, kann den Host-Zustand sehen. Das ist für ein Wohnzimmerspiel gedacht.
- **Web Speech:** Der optionale Web-Speech-Fallback für Sätze mit Spielernamen hängt von den Stimmen des jeweiligen Browsers ab und wird nur genutzt, wenn eine deutsche Stimme gefunden wird; sonst spielt der generische MP3-Clip. Auf iOS/Android kann die Stimmenliste gesperrt sein, bis der Nutzer interagiert – der TV bleibt in jedem Fall beim MP3-Clip.
- **Deployment:** Der aktuelle Stand liegt auf GitHub Pages (Branch `gh-pages`, aus `dist/` gebaut): TV `https://borisgamer1.github.io/hilo-digital/`, Handy `https://borisgamer1.github.io/hilo-digital/join.html`. Stand: 17.12.2026.
