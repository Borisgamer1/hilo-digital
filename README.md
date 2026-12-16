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
  cardMarkup.ts / card.css   Vektor-Karten (Vorder-/Rückseite), HiLo-Sticker-Logo, Icons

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
- Jedes Handy sendet nur `join`, `ping` oder `action` mit seiner eigenen Spieler-ID; der Host ignoriert fremde IDs.
- Der Host sendet pro Handy eine eigene Sicht (`buildView(state, playerId)`): Ein Handy sieht nur die eigenen verdeckten Karten und die eigene gezogene Karte. Andere verdeckte Karten und die gezogene Karte anderer Spieler werden nie mitgeschickt. Der TV bekommt gar keine verdeckten Karten.
- Die Ablage ist öffentlich. Die Wertung läuft ausschließlich auf dem TV.
- Raumcode: 5 Zeichen, Peer-ID `hilo-tv-<code>`. Das Handy speichert `{room, playerId, resumeToken, name}` in `localStorage` und kommt nach Verbindungsabbruch oder Reload mit derselben Spieler-ID zurück; der TV reserviert den Platz und zeigt Offline-Spieler an.

Die Regeln liegen in `src/shared/engine.ts` und sind unabhängig von DOM und Netzwerk. Der TV wird als klassisches IIFE-Bundle (`assets/tv.js`) gebaut, PeerJS wird aus `dist/peerjs.js` (1.3.2) per Babel nach ES5 transpiliert. Das Handy-Bundle ist modernes ES2018. Beide nutzen dieselben Dateien aus `src/shared/`.

## Regeln und getroffene Entscheidungen

- 104 Karten: 8 Farben (Rot, Orange, Gelb, Hellgrün, Grün, Blau, Dunkelblau, Pink) mit Werten −1 bis 11. Jeder hat 9 verdeckte Karten im 3×3-Raster.
- Rundenbeginn: Jeder deckt 2 beliebige eigene Karten auf. Die höchste Summe beginnt; bei Gleichstand der niedrigere Sitzplatz (früher beigetreten).
- Zug: Karte vom Nachziehstapel ziehen oder obere Ablagekarte nehmen. Dann mit einer eigenen Karte (offen oder verdeckt) tauschen. Nur nach dem Ziehen darf man stattdessen die Karte direkt ablegen und eine eigene verdeckte Karte aufdecken.
- Ablagekarte nehmen erzwingt einen Tausch. Ist der Nachziehstapel leer, wird die Ablage ohne die oberste Karte neu gemischt.
- HILO: Drei offene Karten gleicher Farbe waagrecht, senkrecht oder diagonal werden automatisch entfernt und auf die Ablage gelegt (niedrigste oben). Alle vollständigen Linien werden gleichzeitig aufgelöst; leere Felder bleiben leer. Das gilt auch für HILOs beim finalen Aufdecken – entfernte Karten zählen nicht zur Summe.
- Rundenende: Sobald ein Spieler keine verdeckte Karte mehr hat, sind alle anderen genau einmal dran (Spieler mit leerem Raster werden übersprungen). Danach werden alle Karten aufgedeckt, HILOs aufgelöst und Summen gebildet.
- Wertung wie in der Referenz-App: Der Runden-Ender verdoppelt seine Summe, außer er hat allein die niedrigste Summe oder seine Summe ist negativ. Bei Gleichstand an der niedrigsten Summe wird verdoppelt.
- Spielende: Nach der Runde, in der mindestens ein Gesamtstand über 99 liegt. Es gewinnt der niedrigste Gesamtstand; Gleichstand ergibt mehrere Sieger. „Neues Spiel“ setzt Gesamtsummen und Verlauf zurück.
- Host-Hilfen: Ist ein Spieler offline und am Zug (oder muss Startkarten aufdecken), kann der TV dessen Zug automatisch ausführen.

## Design und Karten

- **Karten (104 Stück, alles Vektor):** Weißer Papierrand (5,2 % je Seite), abgerundete Farbfläche mit heller Mitte und dunklerem Rand wie bei den gedruckten Schmidt-Karten. Jede der acht Farben hat ihr eigenes Ton-in-Ton-Muster (SVG-`<pattern>` im gemeinsamen Sprite, `ensureCardSprite()`): Rot schräges Labyrinth, Orange Hex-/Y-Netz, Gelb grobes Rechteck-Labyrinth, Hellgrün Winkel-/Fischgrätbündel, Grün feines Labyrinth, Blau Zickzack-Fischgrät, Dunkelblau Hex-Spiralen, Pink Quadratspiralen. Gelb ist etwas wärmer/goldener, Hellgrün etwas kühler/grüner, damit beide im HiLo-Sinn klar unterscheidbar bleiben. Große weiße Zahl (Montserrat 800) mit weichem Schatten, Eckzahlen oben links und unten rechts (gedreht) in großen weißen Eck-Aussparungen (36,8 % × 22 % der Karte). Keine Fotos, keine KI-Bilder.
- **Rückseite:** Fast schwarzes Panel mit feinem Regenbogen-Labyrinth (oben Orange/Rot/Gelb, Mitte Grün/Türkis, unten Blau/Violett/Pink), darauf das große HiLo-Sticker-Logo (Montserrat 900 italic: gelb-grünes „Hi“, schwarze Pfeilbox mit Auf-/Ab-Pfeil, violett-pinkes „Lo“) mit weißem Rand, dunkler Kontur und Schatten, außen weißer Kartenrand. Logo und Kartenrücken sind auf TV und Handy identisch.
- **Schriften:** Kartenzahlen und Logo nutzen Montserrat (700/800 normal, 900 italic) als lokale woff2-Dateien in `dist/assets/fonts/`; UI bleibt bei Fraunces und Instrument Sans.
- **TV:** Fester 1920×1080-Tisch mit Filz und Walnussrahmen. Alle 3×3-Felder aller Spieler sind sichtbar (verdeckt = Rückseite), mit Name, Punktestand und Zug-Markierung; eigene Layouts für 2 bis 6 Spieler. Zieh- und Ablagestapel sind groß (Karten 126 px breit, rund 1,8-fach vergrößert); das farbige HiLo-Logo sitzt stattdessen groß, ton-in-ton geprägt, im grünen Filz hinter dem Tisch und verbraucht keinen eigenen Platz. Kartenbewegung über WAAPI/Ghost-Karten in ruhigem Tempo: Karte wird sichtbar vom Stapel gezogen (ca. 0,78 s Bogenflug), langsam aufgedreht (3D-Flip ca. 0,84 s, gestaffelt), zum Feld geflogen und abgelegt; die ersetzte Karte fliegt aufgedreht zur Ablage, HILO-Karten fliegen gestaffelt mit Ring-Effekt dorthin. Deal und Ergebnis-Overlay warten auf die Kartenshow. Nur `transform`/`opacity`, keine Dauer-Loops, keine Filter.
- **Handy:** Auf einen Screen ausgelegt (auch auf kurzen Displays ohne Scrollen): schmale Kopfzeile mit Vollbild-Button, eigener Stand, einzeilige Gegner-Chips, Tischstreifen mit großem ziehbarem Stapel, Ablage und Kartenmitte, großes 3×3-Board und ein Dock fester Höhe. Stapel sind direkte Tap-Ziele: verdeckter Stapel zieht eine Karte, Ablage nimmt die letzte Karte; hält man eine gezogene Karte, wechselt ein Tipp auf die Ablage in „Ablegen & aufdecken“ bzw. legt die gewählte verdeckte Karte direkt ab. Kartenanimationen auf dem Handy: Ziehen mit Aufdrehen, Nehmen von der Ablage, Tauschflug ins Feld samt alter Karte zur Ablage, Ablegen mit Aufdecken, HILO-Kartenflug, Deal und gestaffeltes Aufdecken der Startkarten; Ergebnis-Sheets erscheinen erst nach dem letzten Kartenflug. Der Vollbild-Button nutzt die echte Fullscreen-API (auf nicht unterstützten Browsern ausgeblendet).
- **Unslop-Richtung Handy:** Produkt = ruhiger Begleiter für den HiLo-Tisch auf dem TV; Charakter = konzentriert, taktil, app-artig; Welt = dunkles Tintengrün, Papierkarten, ein Messing-Akzent; Momente = die Karten und das direkte Tippen auf Stapel und Felder; Signature = klare Hairlines, ein Akzent (Messing) für Aktion und Zug, keine Emojis, keine Verläufe oder Glows, Karten bleiben der Star. Die Karten behalten ihr volles Design und ihre etwas weiter getrennten Gelb-/Hellgrün-Töne.

## TV-Kompatibilität (Samsung Tizen 4.0 / Chromium 56)

Der TV-Teil verwendet klassische Scripts, ES5 und ein festes 1920×1080-Bühnenlayout, das per JavaScript auf den Bildschirm skaliert wird (kein CSS Grid, kein `gap`, kein `clamp()`/`min()`/`max()`, kein `backdrop-filter`, kein `filter`, kein `sticky`). CSS-3D-Transforms für die Karten sind erlaubt und werden genutzt; Animationen laufen über WAAPI mit Fallback und animieren nur `transform` und `opacity`.

`npm run check:es5` prüft:

1. `assets/tv.js` und `assets/peerjs.js` parsen mit acorn als ES5 (`ecmaVersion: 5`, klassisches Script).
2. Keine verbotene moderne Syntax in `tv.js` (optional chaining, `??`, Arrow Functions, `class`, `let`/`const`, Spread, Template Literals …).
3. Keine modernen Browser-APIs ohne Fallback (`Object.fromEntries`, `structuredClone`, `replaceAll`, `ResizeObserver`, `globalThis` …).
4. `tv.css` enthält kein CSS Grid, kein Flex-`gap`, kein `clamp()`/`min()`/`max()`, kein `aspect-ratio`, kein `backdrop-filter`, kein `sticky`.
5. `index.html` lädt nur klassische Scripts, `peerjs.js` vor `tv.js`.

Ergebnis des letzten Laufs: **bestanden** (Datum 2026-12-16). Der vollständige Bericht wird nach `dist/es5-report.txt` geschrieben.

## Tests

- `npm test` – 81 Logiktests (Vitest): Deck mit 104 Karten, Mischen, Startspieler, Zuglegalität, Pflicht-Tausch bei Ablagekarte, „Ablegen & aufdecken“, Nachziehstapel-Auffüllen, HILO-Erkennung und -Auflösung (mehrere Linien, niedrigste oben, leere Felder), Rundenende mit letzter Runde, Verdopplung inkl. Gleichstand und negativer Summe, Spielende > 99, Gleichstand-Sieger, Sichtbarkeit/Geheimhaltung, Raumcodes, Protokoll und ICE-Optionen.
- `npm run test:e2e` – Browser-E2E mit Playwright/Chromium: 1 TV-Kontext (1920×1080) und 3 Handy-Kontexte (390×844, Touch) über den echten öffentlichen PeerJS-Broker. Chromium läuft als normales Chromium mit mDNS-Kandidaten (`WebRtcHideLocalIpsWithMdns` nicht deaktiviert); ein lokales Test-TURN-Relay (`scripts/turn-relay.mjs`, TCP) wird per `HILO_ICE_SERVERS` ergänzt, damit die Verbindung im UDP-blockierten Container real über Relay-Kandidaten zustande kommt. Getestet werden: Lobby mit QR-Code und Link, Beitritt per Code-Formular und per Link, TURN-Nutzung, Ablehnung doppelter Namen, drei Join-Versuche bei falschem Code vor der Fehlermeldung, Start, Aufdecken, Geheimhaltung in den Sichten, Sichtbarkeit des Fullscreen-Buttons, direkte Stapel-Taps (verdeckter Stapel zieht, Ablage nimmt, Ablage legt die gewählte Karte ab), eine komplette Runde über die Handy-Oberfläche mit Nachziehen, Ablage nehmen, Tauschen und Ablegen/Aufdecken, Gegenrechnung der Wertung nach Regel, Reload-Reconnect mit gleicher Spieler-ID, nächste Runde, Spielende über 99 inkl. Siegerprüfung, Schließen/Öffnen des Ergebnis-Sheets und „Neues Spiel“. Screenshots landen in `artifacts/screenshots/`.
- `node scripts/visual.mjs` – erzeugt zusätzliche visuelle Screenshots (TV mit 2, 3, 4, 5 und 6 Spielern, Lobby, Handy-Ansicht, Karte gezogen, Ablage bereit, HILO-Effekt, Nahaufnahme eines TV-Platzes sowie `visual-cards-closeup.png` mit allen acht Farben, großer/negativer Zahl und Rückseite) in `artifacts/screenshots/visual-*.png`. Braucht einen gebauten `dist/`-Stand und PeerJS-Cloud.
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

- **Alter Tizen-TV:** Nicht auf einem echten Samsung-Gerät von 2018 getestet. Syntax, APIs und CSS sind statisch geprüft; die Laufzeit auf dem Gerät (Leistung bei 3D-Karten, Fernbedienungsfokus, Vollbild/Ton) muss noch am Fernseher geprüft werden. Eine Tizen-App-Verpackung gibt es nicht – der TV-Browser öffnet die URL.
- **PeerJS-Cloud und TURN:** Der öffentliche Broker ist kostenlos, aber ohne Garantie. Die öffentlichen TURN-Server von PeerJS (seit Dezember 2023) und Metered Open Relay (seit Oktober 2026) sind abgeschaltet; ein zuverlässiges kostenloses offenes TURN-Relay gibt es derzeit nicht. Standardmäßig sind deshalb nur zuverlässige STUN-Server aktiv; direkte Verbindungen und STUN-Fallback werden bevorzugt. Hinter symmetrischem NAT oder blockiertem UDP braucht es ein eigenes TURN-Relay (coturn) oder ein Free-Tier mit kurzlebigen Zugangsdaten, eingetragen über `window.HILO_ICE_SERVERS`; für zuverlässigeren Betrieb eigenen PeerServer per `window.HILO_PEER_CONFIG` setzen.
- **Netzwerk zu Hause:** TV und Handys müssen sich erreichen können. Öffnet man den TV über `localhost`, zeigt der QR-Code auf `localhost`; für echte Handys die LAN-IP oder eine HTTPS-Adresse verwenden.
- **Browser:** Handy-Code nutzt moderne Browser-Features (u. a. `dvh`, `min()/max()`, `closest`). Auf iOS/Safari wurde nicht separat getestet.
- **Screenshots:** Die visuelle Prüfung lief in Chromium (Desktop-Engine) mit 1920×1080 für den TV und 390×844 für das Handy. Echte TV-/Handy-Displays, 4K-Skalierung und Touch-Gesten auf iOS/Android sind noch am Gerät zu prüfen.
- **Kein Anti-Cheat/Accounts:** Der TV ist vertrauenswürdig und gibt nur gefilterte Sichten heraus; wer Entwicklerwerkzeuge direkt auf dem TV öffnet, kann den Host-Zustand sehen. Das ist für ein Wohnzimmerspiel gedacht.
- **Deployment:** Der aktuelle Stand liegt auf GitHub Pages (Branch `gh-pages`, aus `dist/` gebaut): TV `https://borisgamer1.github.io/hilo-digital/`, Handy `https://borisgamer1.github.io/hilo-digital/join.html`.
