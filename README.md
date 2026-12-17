# HiLo – Wohnzimmerspiel

HiLo als digitales Spiel fürs Wohnzimmer: Der Fernseher zeigt den Spieltisch, 2–6 Handys spielen über den Browser mit – auch allein mit Bots. Beitritt per QR-Code, Kurzcode oder Link. Der Punktezähler ist Teil des Spiels: Rundenwertung, Verdopplung des Runden-Enders, Gesamtstände, Spielende über 99 und Sieger werden automatisch berechnet.

Kein eigener Server, keine laufenden Kosten: Der TV hostet den Spielstand und verbindet sich mit den Handys primär über ein WebSocket-Relay (Open Rooms, `wss://relay.open-rooms.dev`), das ohne TURN und ohne WebRTC auskommt. Parallel läuft der bisherige PeerJS/WebRTC-Direktweg als Fallback. Alles ist statisch hostbar.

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
| `npm run test:e2e` | Browser-E2E mit Relay (ohne TURN), Bots, WebRTC-freiem Lauf und PeerJS-Fallback |
| `npm run check` | Typecheck, Logiktests, Build und ES5-Prüfung nacheinander |

## Hosting

`dist/` ist komplett statisch und kann z. B. auf GitHub Pages oder Cloudflare Pages liegen (HTTPS). Es wird kein Server und keine Datenbank gebraucht.

- Der TV liegt unter `index.html`, das Handy unter `join.html` im selben Verzeichnis. Der Join-Link wird relativ zur TV-URL gebaut, funktioniert also auch in Unterpfaden.
- Abweichende Join-Adresse: `?joinBase=https://…/` an die TV-URL hängen oder `window.HILO_JOIN_BASE` setzen.
- PeerJS nutzt standardmäßig den öffentlichen PeerJS-Cloud-Broker (`0.peerjs.com`) und STUN von Cloudflare (`stun.cloudflare.com:3478`, `:443`, `:53`) sowie Google (`stun.l.google.com:19302`, `stun1.l.google.com:19302`). Direkte Verbindungen bleiben bevorzugt (`iceTransportPolicy: 'all'`, nie `relay`).
- Zusätzliche TURN-Server (UDP/TCP/TLS 443) werden vor dem Laden ergänzt: `window.HILO_ICE_SERVERS = [{ urls: ['turn:…?transport=udp', 'turn:…?transport=tcp', 'turns:…:443?transport=tcp'], username: '…', credential: '…' }]`. Die früheren kostenlosen offenen TURN-Relays von PeerJS und Metered Open Relay sind abgeschaltet; ein eigener coturn oder ein Free-Tier-Konto mit kurzlebigen Zugangsdaten ist für Relay-Fälle nötig.
- **WebSocket-Relay (Primärweg):** Der TV öffnet den Raum `hilo-v2-<raumcode>` auf `wss://relay.open-rooms.dev/rooms/<namespace>` (Cloudflare Worker + Durable Object, kein Account nötig). Jedes Gerät hat einen eigenen Slug (`tv-…` für den TV, `ph-…` für Handys); Nachrichten sind JSON-Umschläge und laufen verschlüsselt über `wss`. Eigener Relay: `window.HILO_RELAY_URL = 'https://relay.example/'` (wird zu `wss://…/rooms/<namespace>`); abschalten für Tests: `window.HILO_DISABLE_RELAY = true`.
- **PeerJS-Fallback:** Solange das Relay verbindet, startet das Handy zusätzlich nach 1,8 s PeerJS; die erste Route, die den Tisch findet, gewinnt und die andere wird geschlossen. Fällt das Relay aus, bleibt der Direktweg nutzbar.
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
  relay.ts       WebSocket-Relay-Client (Open Rooms, ES5-tauglich, Heartbeat, Fehlercodes)
  bot.ts         Bot-Entscheidungen nur aus der öffentlichen TV-Sicht (HiLo, Tausch, Ablegen)
  sfx.ts         Web-Audio-Soundeffekte (Synthese, Voice-/Knoten-Management, offline, WebKit-Fallback)
  cardMarkup.ts / card.css   Vektor-Karten (Vorder-/Rückseite), HiLo-Sticker-Logo, Icons

public/        favicon.svg (keine Audio-Dateien; alle Sounds werden synthetisiert)

src/tv/        TV-Client (Host)
  host.ts        Relay- + PeerJS-Host parallel, Join/Resume, Broadcast, Host-Kommandos, Bot-Scheduler
  main.ts        Rendering der 1920×1080-Bühne, QR-Ticket, Overlays, Kartenanimationen
  tv.css         Chrome-56-taugliches CSS (Flex, keine Grid/Modern-APIs)
  index.html

src/phone/     Handy-Client
  main.ts        Relay/PeerJS-Wettlauf mit Timeouts und Retry, Join-Fortschritt, 3×3-Raster, Zug-Dock, Ergebnis-Sheets
  phone.css      Modernes CSS, Hochformat, Touch
  index.html

scripts/       build.mjs, serve.mjs, check-es5.mjs, e2e.mjs, e2e-scenarios.mjs, visual.mjs
tests/         Vitest: Karten, Wertung, Engine, Geheimhaltung, Protokoll, Bots, Sound-Voice-Management
```

Datenfluss und Geheimhaltung:

- Der TV hält den einzigen verbindlichen Spielstand (`GameState`) und wendet alle Aktionen an.
- Jedes Handy sendet nur `join`, `ping` oder `action` mit seiner eigenen Spieler-ID; der Host ignoriert fremde IDs. Host-Kommandos (`host`-Nachricht mit `start`, `nextRound`, `newGame`, `autoReveal`, `autoPlay`, `autoHilo`, `removePlayer`, `addBot`) werden nur angenommen, wenn sie vom ersten beigetretenen Spieler (`players[0]`, Host) kommen.
- Bots sind Spieler mit `isBot: true`, festem Namen („Bot Mia“, „Bot Finn“, …) und ohne Handy. Der TV-Host führt ihre Züge selbst per Timer aus (Entscheidung ~0,7–1,3 s, ganzer Zug ~1,3–2,1 s, HiLo-Wahl ~0,9–1,3 s) und sendet danach wie gewohnt Broadcasts, Events, Animationen und Sounds.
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
  - Waagrechte Reihe: Das Feld rückt senkrecht zusammen – jede Spalte packt nach oben, leere Zeilen verschwinden.
  - Senkrechte Reihe: Das Feld rückt waagrecht zusammen – jede Zeile packt nach links, leere Spalten verschwinden.
  - Diagonale: Zuerst verschwinden die drei Karten sichtbar (Glühen, Auflösen, Strahl) und wandern auf die Ablage; die drei Felder bleiben kurz markiert (`hiloPending`). Erst danach wählt der Spieler am Handy „Waagrecht“ (Zeilen rücken zusammen, leere Spalten verschwinden) oder „Senkrecht“ (Spalten rücken zusammen, leere Zeilen verschwinden) – per Tipp, Halten mit Vorschau oder Wischen über das Feld. Der Zug wartet auf diese Wahl (`pendingHilo`); TV, Handy, Engine und Protokoll nutzen dieselbe Richtung. Beide Richtungen ergeben ein geschlossenes Feld ohne Lücken oder Platzhalter; mehrere vollständige Linien und Kaskaden werden nacheinander automatisch aufgelöst. Grade Linien laufen automatisch.
  Das gilt auch für HILOs beim finalen Aufdecken – entfernte Karten zählen nicht zur Summe.
- Rundenende: Sobald ein Spieler keine verdeckte Karte mehr hat, sind alle anderen genau einmal dran (Spieler mit leerem Raster werden übersprungen). Danach werden alle Karten aufgedeckt, HILOs aufgelöst und Summen gebildet.
- Wertung wie in der Referenz-App: Der Runden-Ender verdoppelt seine Summe, außer er hat allein die niedrigste Summe oder seine Summe ist negativ. Bei Gleichstand an der niedrigsten Summe wird verdoppelt.
- Spielende: Nach der Runde, in der mindestens ein Gesamtstand über 99 liegt. Es gewinnt der niedrigste Gesamtstand; Gleichstand ergibt mehrere Sieger. „Neues Spiel“ setzt Gesamtsummen und Verlauf zurück.
- Host: Der erste beigetretene Spieler (`players[0]`) ist Host. Sein Handy zeigt in der Lobby, im Zug-Dock und in den Ergebnis-Sheets die Knöpfe „Spiel starten“, „Nächste Runde“ und „Neues Spiel“; Gäste sehen nur einen Wartehinweis. Ist ein Spieler offline und am Zug (oder muss Startkarten aufdecken), kann der Host dessen Zug am Handy automatisch ausführen; in der Lobby kann er Offline-Spieler und Bots entfernen.
- Bots: In der Lobby fügt der Host mit „+ Bot“ bis zu 6 Plätze auf (auch gemischt mit echten Handys); er kann Bots jederzeit wieder entfernen. Bots spielen mit den normalen Regeln (Startkarten, Ziehen/Nehmen, Tauschen, Ablegen & Aufdecken, HiLo inkl. Diagonalrichtung, Rundenende, Wertung, Spielende) und sind am TV wie normale Spieler sichtbar. Die KI liest ausschließlich die öffentliche TV-Sicht (`getTvView`: offene Karten, gehaltene Karte, Ablage oben, Stapelzähler, HiLo-Linien) – niemals eigene verdeckte Karten oder den Ziehstapel. Sie spielt solide, aber nicht perfekt: einfache Heuristik (hohe offene Karten tauschen, gute Ablage nehmen, HiLo-Linien vervollständigen), 14 % Fehlentscheidungen unter den legalen Kandidaten und Zufall bei gleichwertigen Zügen – wie Mario-Kart-COMs.

## Design und Karten

- **Karten (104 Stück, alles Vektor):** Weißer Papierrand (5,2 % je Seite), abgerundete Farbfläche mit heller Mitte und dunklerem Rand wie bei den gedruckten Schmidt-Karten. Jede der acht Farben hat ihr eigenes Ton-in-Ton-Muster (SVG-`<pattern>` im gemeinsamen Sprite, `ensureCardSprite()`): Rot schräges Labyrinth, Orange Hex-/Y-Netz, Gelb grobes Rechteck-Labyrinth, Hellgrün Winkel-/Fischgrätbündel, Grün feines Labyrinth, Blau Zickzack-Fischgrät, Dunkelblau Hex-Spiralen, Pink Quadratspiralen. Gelb ist etwas wärmer/goldener, Hellgrün etwas kühler/grüner, damit beide im HiLo-Sinn klar unterscheidbar bleiben. Große weiße Zahl (Montserrat 800) mit weichem Schatten, Eckzahlen oben links und unten rechts (gedreht) in großen weißen Eck-Aussparungen (36,8 % × 22 % der Karte). Keine Fotos, keine KI-Bilder.
- **Rückseite:** Fast schwarzes Panel mit feinem Regenbogen-Labyrinth (oben Orange/Rot/Gelb, Mitte Grün/Türkis, unten Blau/Violett/Pink), darauf das große HiLo-Sticker-Logo (Montserrat 900 italic: gelb-grünes „Hi“, schwarze Pfeilbox mit Auf-/Ab-Pfeil, violett-pinkes „Lo“) mit weißem Rand, dunkler Kontur und Schatten, außen weißer Kartenrand. Logo und Kartenrücken sind auf TV und Handy identisch.
- **Schriften:** Kartenzahlen und Logo nutzen Montserrat (700/800 normal, 900 italic) als lokale woff2-Dateien in `dist/assets/fonts/`; UI bleibt bei Fraunces und Instrument Sans.
- **TV:** Fester 1920×1080-Tisch mit Filz und Walnussrahmen. Alle 3×3-Felder aller Spieler sind sichtbar (verdeckt = Rückseite), mit Name, Punktestand und Zug-Markierung; eigene Layouts für 2 bis 6 Spieler. Die 3×3-Felder nutzen den freien Platz links und rechts deutlich stärker aus (Kartenmaß: 2 Spieler 15,5 px = 155 px Kartenbreite, 3 Spieler 7,8 px, 4 Spieler 8,1 px, 5/6 Spieler 5,3 px, jeweils mit eigenen `is-mid`/`is-large`-Stufen) und bleiben in ihren Feldern zentriert. Zieh- und Ablagestapel stehen als enges Paar (zwei 160-px-Stapel mit 28 px Lücke) in der Tischmitte; die aktuell gezogene/gehaltene Karte löst sich als großes schwebendes Element (190×293 px, 3D-Neigung, Goldkante, tiefer Schatten, sanftes Schweben) über Stapel und Feldern und ist für alle sichtbar. Kompakte Layouts zeigen den Host dezent als kleinen Chip am Platz. Das farbige HiLo-Logo sitzt groß, ton-in-ton geprägt, aber deutlich dezenter (Opazität 0,17–0,24) im grünen Filz hinter dem Tisch. Kartenbewegung über WAAPI/Ghost-Karten in ruhigem Tempo, nur `transform`/`opacity`: Das aktive Spielerfeld leuchtet dezent mit Messing-Rahmen und Lichtschein; Ziehen und Nehmen fliegen sichtbar vom Stapel über das Mittelfeld des Spielers zur schwebenden Karte, Tausch zeigt Lichtspuren vom Feld zur Karte und die ersetzte Karte fliegt zur Ablage, Ablegen fliegt von der Mitte zur Ablage. HILO markiert die Linie mit Ringen und farbigem Strahl, entfernte Karten heben sich leuchtend auf und lösen sich auf, ein Lichtstreifen fegt in die gewählte Richtung über das Feld, die übrigen Karten gleiten mit Leuchtspur nach (verdeckte Karten bleiben dabei verdeckt), Kaskaden laufen gestaffelt; fehlende Felder werden ohne Platzhalter weggeschoben. Bei diagonalem HILO bleiben die drei Felder nach dem Auflösen kurz als leuchtende Rahmen stehen, bis der Spieler die Richtung wählt. Die Anzeige „wer ist dran“ sitzt als Messing-Pille mittig in der unteren Statusleiste (Puls-Punkt, Name, Aktion wie „zieht“, „nimmt“, „wählt die Richtung“ oder „letzter Zug“, Wechsel-Animation und Tick-Sound), die Tischmitte bleibt frei für Stapel und Karten. Rundenwertung und Spielende sind neu als animierte Rangliste aufgebaut: Zeilen fliegen nach Punkten (niedrigste zuerst) gestaffelt mit Rang-Medaillon ein, Punkte zählen hoch, jede Zeile spielt einen Rank-Sound, die beste Zeile ist hervorgehoben; beim Spielende stehen Rangliste mit Sieger-Krone, Puls und hochzählenden Gesamtpunkten links und der Rundenverlauf rechts, der erst nach der Rangliste einfliegt. Die „Letzte Runde“-Warnung ist ein großes Banner mit Ton. Animationen nur über `transform`/`opacity`, keine Filter.
- **TV-Lobby:** Großes Ticket mit 460×460-QR-Code, Raumcode, Link und Spielerliste (2 Spalten, Host mit Krone markiert); keine Hinweistexte, „Bereit“ wird nicht angezeigt (nur „Offline“ bei getrennten Spielern).
- **Handy:** Klare Zustände statt vieler Knöpfe: Der Tischstreifen zeigt Stapel, Kartenmitte und Ablage als direkte Tap-Ziele (verdeckter Stapel zieht, Ablage nimmt die oberste Karte). Hält man eine gezogene Karte, erscheint im Dock ein Umschalter „Tauschen“ / „Ablegen“; ein Tipp auf ein eigenes Feld sendet sofort (kein Bestätigen-Knopf): offenes Feld tauscht, verdecktes Feld tauscht oder legt ab und deckt auf. Bei diagonalem HILO zeigt das Dock zuerst „HiLo! / Karten weg“, während die drei Karten auf dem Feld sichtbar auflösen; nach ~0,9 s erscheinen die beiden animierten Richtungsknöpfe „Waagrecht“ (Spalten zusammen) und „Senkrecht“ (Zeilen zusammen). Halten oder Antippen eines Knopfs zeigt eine Live-Vorschau des zusammengeschobenen Felds (bewegte Karten leuchten), Wischen über das Feld wählt waagrecht/senkrecht mit Vorschau; Tick-Sound und Haptik begleiten die Auswahl. Das Layout nutzt auf Tablet und im Querformat den ganzen Screen (zweispaltig: Board links, Stand/Tisch/Dock rechts), kleine Handys bis 320×568 bleiben ohne Scrollen; auf breiten Screens sind auch die Stapel größer. Ergebnis-Sheets sind auf Tablet zentriert (max. 720 px). Host-Knöpfe erscheinen dezent nur beim Host; Gäste sehen einen kurzen Wartehinweis. „Du bist dran“, „Letzte Runde“ und der Sieg kommen als große Handy-Benachrichtigung von oben hereingefahren (Icon-Kachel, Titel, Text, Timer-Balken, Slide-Animation; „Letzte Runde“ in Warnfarbe) und werden von Sound und Haptik begleitet; kleinere Hinweise (HiLo, Fehler) nutzen eine kompakte Variante. Ergebnis-Sheets sind Ranglisten: Zeilen fliegen nacheinander ein, Rundenpunkte bzw. Gesamtpunkte zählen hoch, Rank-/Tick-/Double-Sounds begleiten die Reihen, die beste Zeile trägt ein Messing-Medaillon, der Sieger ein „Sieger“-Tag mit Krone. Die eigene Gesamtpunktzahl im Kopf poppt bei Änderung kurz auf, das Dock animiert bei Zustandswechsel. Kartenanimationen: Ziehen, Nehmen, Tauschflug, Ablegen mit Aufdecken, HILO-Flug mit Richtungswellen, Deal und gestaffeltes Aufdecken; Ergebnis-Sheets erscheinen erst nach dem letzten Kartenflug. Der Vollbild-Button nutzt die echte Fullscreen-API (auf nicht unterstützten Browsern ausgeblendet).
- **Unslop-Richtung Handy:** Produkt = ruhiger Begleiter für den HiLo-Tisch auf dem TV; Charakter = konzentriert, taktil, app-artig; Welt = dunkles Tintengrün, Papierkarten, ein Messing-Akzent; Momente = die Karten und das direkte Tippen auf Stapel und Felder; Signature = klare Hairlines, ein Akzent (Messing) für Aktion und Zug, keine Emojis, keine Verläufe oder Glows, Karten bleiben der Star. Die Karten behalten ihr volles Design und ihre etwas weiter getrennten Gelb-/Hellgrün-Töne.
- **Unslop- und Feinschliff-Durchläufe (TV + Handy):** Die Richtung bleibt Filz/Messing/Prägung mit Karten als Fokus. Kopie: Ausrufezeichen entfernt, „HILO“ durch „HiLo“ ersetzt, Füllsätze und doppelte Untertitel gestrichen, Buttons kurz („+ Bot“, „Spiel starten“), kurze Meldungen ohne Schlusszeichen. Lobby: Rollenzeile und langer Erklärsatz entfernt, Kopfzeile führt direkt („Alle bereit“, „Warte auf Mitspieler“), Bot-Tag entfällt (Name sagt es), Host-Tag bleibt. TV-Lobby: doppeltes Logo oben links ausgeblendet, Hinweistexte und „Bereit“ gestrichen; `Host`-Chip in Satzcase. TV-Tisch: Statusleiste unten links und Host-Zeile rechts entfernt (nur Raumcode bleibt), Banner und Overlays auf das Nötige gekürzt (Runde, Name, Punkte, „Wertung“/„Spielende“), Erklärtexte in Ergebnis-Overlays und „Letzte Runde“ gestrichen, Pool-Texte kurz („zieht“, „nimmt“, „wählt“). HiLo: Pfeil-Glyphen durch Linien-Icons ersetzt, „Diagonale“-Tag in Satzcase, Dauer-Puls der HiLo-Ringe und des HiLo-Badges entfernt (statischer Messing-Ring), Glow/Gradient im Letzte-Runde-Overlay durch flache Filzfläche mit Hairline ersetzt, „Achtung“-Kicker und Ausrufezeichen gestrichen. Handy: Toast jetzt ruhige dunkle Fläche unter dem Header (verdeckt nicht mehr Runde/Code) und ohne Doppel-Toast bei HiLo; Ergebnis-Sheet-Tags „Rundenende“, „Karten +14“ konsistent mit dem TV; Dock-Titel „Karte nehmen“ statt doppeltem „Dein Zug“; aktive Stapel mit messingfarbenem Aktionsrahmen; Tablet-Lobby mit Aktionszeile rechts unten, Tischstreifen auf Tablet/Querformat mittig zwischen Stand und Dock. Game-Feel- und Leaderboard-Durchlauf: größere 3×3-Felder, engeres Stapelpaar, schwebende gehaltene Karte, dezenteres Filz-Logo, Zug-Pille unten mittig, große Handy-Benachrichtigungen und animierte Ranglisten. HILO- und TV-Action-Durchlauf: Diagonale erst auflösen, dann „Waagrecht“/„Senkrecht“ mit Wisch-/Halte-Vorschau, neuen Pfeil-Icons und kurzen Untertiteln („Spalten zusammen“/„Zeilen zusammen“); TV-Felder mit aktivem Lichtschein, Leucht-Rahmen, Lichtspuren, Strahl, Sweep und Auflöse-Effekt. Vorher-Screenshots liegen in `artifacts/screenshots/before-unslop/`, `artifacts/screenshots/before-polish/`, `artifacts/screenshots/before-gamefeel/` und `artifacts/screenshots/before-hilo-fx/`, Nachher-Screenshots in `artifacts/screenshots/`.

## Sound (SFX)

- **Soundeffekte:** Alle Geräusche werden zur Laufzeit mit der Web Audio API synthetisiert (`src/shared/sfx.ts`) – keine externen Dateien, kein Netz, offlinefähig. Enthalten sind Karte ziehen, aufdecken, ablegen, tauschen, HILO, Rundenende, Verdopplung, Punkte-Ticks, Rang-Sound, Zug-Chime, Sieg, Klick und die „Letzte Runde“-Warnung; weiche Oszillator-/Rauschschichten mit Hüllkurven und Hall, ausgewogen leise. Auf Tizen 4/Chromium 56 mit `AudioContext`/`webkitAudioContext`-Fallback; Audio wird beim Boot und bei der ersten Interaktion entsperrt und blockiert nie das Spiel. Der Ton-Schalter im TV-Kopf schaltet die Effekte stumm.
- **Voice- und Knoten-Management (Bot-Ton-Bug):** Jeder `play()`-Aufruf baut eine eigene Stimme mit trockenem/nassem Bus; alle Oszillatoren, Buffer, Filter und Gains gehören zu dieser Stimme. Nach dem Ende stoppt ein Timer alle Quellen und trennt jeden Knoten vom Graphen, damit sich bei schnellen Bot-Zügen und langen Abenden keine tausenden stillen Knoten im Audio-Thread ansammeln. Gleiche Sounds innerhalb von 0,16 s werden zusammengefasst statt gestapelt; lange Cues (`deal`, `hilo`, `hiloChoice`, `lastRound`, `roundEnd`, `double`, `turn`, `win`, `rank`) werden nie neu gestartet, solange sie klingen. Zusätzlich schützen ein Voice-Limit (14) und ein Knoten-Budget (460) den AudioContext vor Flut; ein Cue, das das Budget sprengen würde, wird verworfen. Ist der Context `suspended`/`interrupted`, wird nichts eingeplant (keine Knoten auf einer stehenden Uhr), sondern nur gedrosselt `resume()` versucht und der Cue übersprungen; `unlock()` bei der nächsten Interaktion nimmt den Ton sofort wieder auf (inkl. stillem Priming-Buffer für strenge Mobile-Browser). Ein unerwartet geschlossener Context wird beim nächsten `play()`/`unlock()` sauber neu aufgebaut. `getStats()` liefert `activeVoices`, `createdVoices`, `droppedVoices`, `activeNodes`, `contextState`; `setEnabled(false)` stoppt alle Stimmen sofort. Bot-Geschwindigkeit bleibt unverändert.
- **Kein Text-to-Speech:** Es gibt keine Sprachansagen, keine Narrator-MP3s, keine Web-Speech-API und keine `public/audio`-Dateien. „Letzte Runde“ läuft nur über Sound und Banner.

## TV-Kompatibilität (Samsung Tizen 4.0 / Chromium 56)

Der TV-Teil verwendet klassische Scripts, ES5 und ein festes 1920×1080-Bühnenlayout, das per JavaScript auf den Bildschirm skaliert wird (kein CSS Grid, kein `gap`, kein `clamp()`/`min()`/`max()`, kein `backdrop-filter`, kein `filter`, kein `sticky`). CSS-3D-Transforms für die Karten sind erlaubt und werden genutzt; Animationen laufen über WAAPI mit Fallback und animieren nur `transform` und `opacity`. Audio nutzt `AudioContext` mit `webkitAudioContext`-Fallback; `navigator.vibrate` wird nur nach Feature-Erkennung aufgerufen. Der TV hat keine Start- oder Aktionsknöpfe mehr, nur den Ton-Schalter und den Vollbild-Schalter.

`npm run check:es5` prüft:

1. `assets/tv.js` und `assets/peerjs.js` parsen mit acorn als ES5 (`ecmaVersion: 5`, klassisches Script).
2. Keine verbotene moderne Syntax in `tv.js` (optional chaining, `??`, Arrow Functions, `class`, `let`/`const`, Spread, Template Literals …).
3. Keine modernen Browser-APIs ohne Fallback (`Object.fromEntries`, `structuredClone`, `replaceAll`, `ResizeObserver`, `globalThis` …).
4. `tv.css` enthält kein CSS Grid, kein Flex-`gap`, kein `clamp()`/`min()`/`max()`, kein `aspect-ratio`, kein `backdrop-filter`, kein `sticky`.
5. `index.html` lädt nur klassische Scripts, `peerjs.js` vor `tv.js`.

Ergebnis des letzten Laufs: **bestanden** (Datum 2026-12-17). Der vollständige Bericht wird nach `dist/es5-report.txt` geschrieben.

## Tests

- `npm test` – 108 Logiktests (Vitest): Deck mit 104 Karten, Mischen, Startspieler, Zuglegalität, Pflicht-Tausch bei Ablagekarte, „Ablegen & aufdecken“, Nachziehstapel-Auffüllen, HILO-Erkennung und -Auflösung (mehrere Linien, niedrigste oben, Kompaktierung senkrecht/waagrecht, diagonale Richtungswahl mit `pendingHilo`: Karten sofort entfernt, beide Richtungen einzeln getestet, alte Richtungen `up`/`left` abgelehnt, Kaskaden nach beiden Richtungen), Rundenende mit letzter Runde, Verdopplung inkl. Gleichstand und negativer Summe, Spielende > 99, Gleichstand-Sieger, Sichtbarkeit/Geheimhaltung inkl. öffentlicher gezogener Karte, Host-Rechte (nur erster Spieler), Raumcodes, Protokoll, ICE-Optionen, Relay-Helfer (Namespace, URL, Basis-Override, Host-Slug) und Bots (Lobby-Anlage bis 6 Plätze, Namen, Entfernen, kein Resume, komplette Runde und komplettes Spiel mit 2 Bots bis Spielende, gemischte Runde Host + 3 Bots, diagonales HiLo für Bots, Fehlerquote > 0 bei klarer Ablage, identische Entscheidung bei geänderten verdeckten Karten = keine Schummelei) sowie 7 Sound-Tests mit Mock-`AudioContext` (Stille bis `unlock`, vollständiges Aufräumen aller Stimmen/Knoten, Burst-Dedupe und Schutz langer Cues, Voice-/Knoten-Budget, Suspend/Resume, Neuaufbau nach `closed`, sofortiges Stoppen bei `setEnabled(false)`).
- `npm run test:e2e` – Browser-E2E mit Playwright/Chromium über das echte WebSocket-Relay **ohne TURN** (1 TV + 3 Handys, 390×844 Touch): Lobby mit QR-Code und Link, nur Host-Handy hat Startknopf, TV hat keine Start-/Aktionsknöpfe, Beitritt per Code-Formular und per Link, alle Handys mit `getTransport() === 'relay'` und 0 TURN-Allocations, Ablehnung doppelter Namen, drei Join-Versuche bei falschem Code („Tisch nicht gefunden“ nach ~9 s), Start am Host-Handy, Aufdecken per direktem Tap, Geheimhaltung in den Sichten, öffentlich sichtbare gezogene Karte, Fullscreen-Button, direkte Stapel-Taps, komplette Runde mit Nachziehen/Ablage nehmen/Tauschen/Ablegen, Gegenrechnung der Wertung, Reload-Reconnect mit gleicher Spieler-ID, nächste Runde, Spielende über 99, Sheet schließen/öffnen, „Neues Spiel“ und diagonales HiLo (Karten weg vor der Wahl, Knöpfe „Waagrecht“/„Senkrecht“, Halte-Vorschau, Wischen, Sliderichtung). Danach folgen vier Zusatz-Szenarien (`scripts/e2e-scenarios.mjs`): Host + 2 Bots spielen eine komplette Runde allein (Bot-Züge max. ~2 s, Wertung mit 3 Spielern); Host + Gast + 1 Bot gemischt; Relay mit komplett fehlendem `RTCPeerConnection`; PeerJS-Fallback mit `HILO_DISABLE_RELAY` über das lokale TURN-Testrelay (Transport `peerjs`, TURN-Allocations steigen). Screenshots landen in `artifacts/screenshots/` (Vorher-Stände: `before-unslop/`, `before-polish/`, `before-gamefeel/`, `before-hilo-fx/`).
- `node scripts/visual.mjs` – erzeugt zusätzliche visuelle Screenshots (TV mit 2 bis 6 Spielern, Lobby, Letzte-Runde-Banner, Handy-Ansicht in 390×844, Tablet hoch/quer, Querformat-Handy und 320×568, Tablet-Lobby, Karte gezogen, HILO-Effekt (gerade und diagonal mit Auflösen, Handy-Auswahl, Halte-Vorschau und Slide), Tausch-/Zug-/Ablege-Flüge am TV, Nahaufnahme eines TV-Platzes sowie `visual-cards-closeup.png` mit allen acht Farben, großer/negativer Zahl und Rückseite) in `artifacts/screenshots/visual-*.png`. Braucht einen gebauten `dist/`-Stand und Netzzugang zum WebSocket-Relay.
- `npm run check` – Typecheck, Logiktests, Build und ES5-Prüfung.

E2E-Voraussetzungen:

```bash
npx playwright install chromium
# nur falls Systembibliotheken fehlen:
npx playwright install-deps chromium
npm run build
npm run test:e2e
```

Das E2E-Skript startet einen eigenen statischen Server (Port `E2E_PORT`, Standard 4317) und beendet ihn danach. Die Hauptszene verbindet TV und Handys über das öffentliche WebSocket-Relay ohne TURN; das lokale TURN-Testrelay (`scripts/turn-relay.mjs`, TCP) wird nur für das PeerJS-Fallback-Szenario gestartet. Für die Tests werden Netzzugang zum Relay (`relay.open-rooms.dev`), für den Fallback zum PeerJS-Cloud-Broker (`0.peerjs.com`) benötigt.

## Offene Punkte und Risiken

- **Alter Tizen-TV:** Nicht auf einem echten Samsung-Gerät von 2018 getestet. Syntax, APIs, CSS und Audio-Fallbacks sind statisch geprüft; die Laufzeit auf dem Gerät (Leistung bei 3D-Karten, Vollbild, Ton-Entsperren, tatsächliche Lautstärke der Synthese-Clips, Langzeit-Ton mit schnellen Bots) muss noch am Fernseher geprüft werden. Die Sounds wurden im Container nicht angehört (kein Audio-Ausgang), nur das fehlerfreie Abspielverhalten und die Aufräumlogik im Browser bzw. in Unit-Tests geprüft. Eine Tizen-App-Verpackung gibt es nicht – der TV-Browser öffnet die URL.
- **Relay, PeerJS und TURN:** Der Primärweg ist das öffentliche Open-Rooms-Relay (`wss://relay.open-rooms.dev`, kostenlos, ohne Account, ohne Garantie; 100 Clients/Raum, 1 MB Frames, 50 Nachrichten/s). Ein eigener Relay (Cloudflare Worker + Durable Object) kann über `window.HILO_RELAY_URL` eingetragen werden; ein eigener Cloudflare-Worker ließ sich hier nicht deployen, weil der Cloudflare-Zugang keine Konto-ID/Auth lieferte. Der PeerJS-Cloud-Broker (`0.peerjs.com`) bleibt als paralleler Fallback aktiv; die öffentlichen TURN-Server von PeerJS und Metered Open Relay sind abgeschaltet. Für den Direktweg sind STUN-Server aktiv; hinter symmetrischem NAT hilft dort nur ein eigenes TURN über `window.HILO_ICE_SERVERS` – der Relay-Primärweg braucht kein TURN.
- **Netzwerk zu Hause:** TV und Handys müssen sich erreichen können. Öffnet man den TV über `localhost`, zeigt der QR-Code auf `localhost`; für echte Handys die LAN-IP oder eine HTTPS-Adresse verwenden.
- **Browser:** Handy-Code nutzt moderne Browser-Features (u. a. `dvh`, `min()/max()`, `closest`). Auf iOS/Safari wurde nicht separat getestet.
- **Screenshots:** Die visuelle Prüfung lief in Chromium (Desktop-Engine) mit 1920×1080 für den TV und 390×844, 320×568, 844×390, 768×1024 sowie 1180×820 für das Handy/Tablet. Echte TV-/Handy-Displays, 4K-Skalierung, Haptik und Touch-Gesten auf iOS/Android sind noch am Gerät zu prüfen.
- **Kein Anti-Cheat/Accounts:** Der TV ist vertrauenswürdig und gibt nur gefilterte Sichten heraus; wer Entwicklerwerkzeuge direkt auf dem TV öffnet, kann den Host-Zustand sehen. Das ist für ein Wohnzimmerspiel gedacht.
- **Deployment:** Der aktuelle Stand liegt auf GitHub Pages (Branch `gh-pages`, aus `dist/` gebaut): TV `https://borisgamer1.github.io/hilo-digital/`, Handy `https://borisgamer1.github.io/hilo-digital/join.html`. Stand: 17.12.2026.
