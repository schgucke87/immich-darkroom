<img src="static/icons/icon-192.png" width="72" align="right" alt="">

# Immich Darkroom

Eine Web-App, um Fotos aus [Immich](https://immich.app) zu entwickeln, ähnlich wie in Lightroom.
Sie greift über die Immich-API auf deine Bibliothek zu. Das **Original bleibt immer unverändert**.

## Funktionen

- **RAW-Entwicklung** (LibRaw: CR2/CR3, NEF, ARW, RAF, ORF, RW2, DNG …) sowie JPEG, PNG, TIFF, HEIC/HEIF
- **Live-Vorschau per WebGL2** mit derselben Mathematik wie der Export (getestet: Abweichung < 1/255)
- **Grundeinstellungen:** Weißabgleich (Temperatur/Tönung, Pipette, Auto), Belichtung, Kontrast, Lichter, Tiefen, Weiß, Schwarz
- **Präsenz:** Struktur, Klarheit, Dunst entfernen, Dynamik, Sättigung
- **Gradationskurve** (RGB + einzelne Kanäle)
- **HSL / Farbe** (8 Farbbereiche: Farbton, Sättigung, Luminanz)
- **Color Grading** (Schatten / Mitteltöne / Lichter / Global, Überblendung, Abgleich)
- **Details:** Schärfen (Betrag, Radius, Maskieren), Rauschreduzierung Luminanz/Farbe, sichtbar in der 1:1-Ansicht (vom Server in voller Auflösung berechnet)
- **Effekte:** Vignette, Körnung
- **Zuschneiden & Ausrichten:** freies und festes Seitenverhältnis, Gerade-Ausrichten mit automatischer Begrenzung, 90°-Drehen, Spiegeln
- Vorher/Nachher, Verlauf mit Rückgängig/Wiederholen, Vorgaben (eigene speichern), Einstellungen kopieren/einfügen, Histogramm mit Clipping-Anzeige
- Automatische Entwürfe: Ungespeicherte Änderungen bleiben pro Foto erhalten, auch nach einem
  Neustart, und werden beim nächsten Öffnen wiederhergestellt. „Speichern“ speichert immer nur das
  gerade geöffnete Foto. Fotos mit Entwurf sind in der Übersicht mit „✎ Entwurf“ markiert.
- **Auto-Tonwert** misst das Bild (Helligkeit, Lichter-/Tiefen-Clipping, Kontrastumfang, Dunst,
  Farbigkeit) an einer kleinen Vorschau und stellt die Regler gezielt ein. Nacht- und
  Low-Key-Aufnahmen werden erkannt und bleiben dunkel, statt flau aufgehellt zu werden.
  Ein zweiter Klick auf „Auto“ nimmt die Automatik wieder zurück (wie in Lightroom); solange das
  Auto-Ergebnis aktiv ist, ist der Knopf hervorgehoben.
- **Schnelles Durchblättern:** Das nächste Foto (in Blätterrichtung) wird schon im Hintergrund
  vorgeladen. Am Rechner lädt der Browser die Vorschau komplett vor, am Handy bereitet nur der
  Server sie vor (spart mobile Daten). Einstellbar unter ⚙ Einstellungen.

## Filter und Alben

- **Filter** (Bibliothek, Knopf „Filter“): Standort (mit/ohne), Dateityp (RAW/kein RAW),
  mit Darkroom bearbeitet / noch nicht bearbeitet, Bewertung (ab ★ … ★★★★★, unbewertet),
  Kamera-Hersteller, Kamera-Modell, Objektiv, Land (Auswahllisten kommen aus Immich),
  Aufnahmezeitraum, „In keinem Album“. Filter lassen sich mit Suche, Favoriten und Alben
  kombinieren; aktive Filter stehen oben mit „zurücksetzen“.
- **Zu Album hinzufügen:** Fotos auswählen → „Zu Album…“ → Album wählen oder neuen Namen
  eingeben (legt das Album an).
- **Beim Bearbeiten:** Der Bereich **Alben** zeigt, in welchen Alben das Foto ist; „×“ entfernt
  es, „+ Zu Album hinzufügen…“ fügt Original und alle Versionen hinzu.

## Schnelles Laden

- **Sofort ein Bild:** Beim Öffnen erscheint sofort Immichs fertige Vorschau, bis die bearbeitbare
  Version da ist.
- **Vorschaugröße** (⚙ Einstellungen): Groß 2048 px, Mittel 1536 px (etwa halb so viele Daten),
  Klein 1024 px (etwa ein Viertel). „Automatisch“ nimmt am Rechner Groß, am Handy 1280 px.
  1:1-Ansicht und Speichern nutzen immer die volle Auflösung.
- **Kompakte Übertragung:** Die Vorschaudaten werden verlustfrei kompakter übertragen
  (bei 2048 px etwa 10–13 MB statt 22 MB).
- **Vorschau-Cache:** Fertige Vorschauen liegen auf dem Server in `/data/proxies`. Ein Foto, das
  schon einmal offen oder vorgeladen war, ist in Sekundenbruchteilen wieder da – ohne neue
  RAW-Entwicklung.
- **Schnellere RAW-Vorschau:** Für die Vorschau wird ein RAW in halber Auflösung entwickelt (etwa doppelt
  so schnell). Die volle Entwicklung passiert erst für die 1:1-Ansicht oder beim Speichern.

## Touch-Gesten

Funktionieren immer – am Handy, auf Tablets und auf Touch-Laptops, auch im Desktop-Layout:
wischen = nächstes/vorheriges Foto (das Foto folgt dem Finger, das nächste gleitet sichtbar herein;
kurzes Wischen federt zurück), zwei Finger = zoomen, Doppeltippen = 1:1, gedrückt halten = Vorher,
waagerecht über eine Reglerzeile ziehen = Regler verstellen, in der Bibliothek lange drücken = auswählen.

## Arbeiten wie in Lightroom: bearbeiten, weiter, später speichern

- **Entwürfe:** Bearbeiten und einfach zum nächsten Foto weiterschalten – die Änderungen bleiben als
  Entwurf beim Foto (auf dem Server, auch nach einem Neustart). In der Bibliothek sind solche Fotos
  mit „✎ Entwurf“ markiert; die Sammlung **✎ Entwürfe** zeigt alle.
- **Gesammelt speichern:** Oben in der Bibliothek speichert „✎ N Entwürfe speichern“ alle Entwürfe
  auf einmal in Immich. Das läuft im Hintergrund nacheinander (Anzeige oben „Speichert 2/5“); du
  kannst währenddessen weiterarbeiten, auch die App schließen.
- **Automatisch speichern** (⚙ Einstellungen → „Beim Weiterschalten automatisch speichern“): Beim
  Wechsel zum nächsten Foto wird das bearbeitete Foto im Hintergrund gespeichert. Unveränderte
  Fotos werden nicht gespeichert; eine bestehende Version wird aktualisiert.
- **Auswählen:** „Auswählen“ (oder Strg-/Umschalt-Klick, am Handy lange drücken) markiert mehrere
  Fotos. Danach: **Speichern** (nur die mit Entwurf) oder **Einstellungen übertragen…**
- **Einstellungen übertragen** (Lightroom „Synchronisieren“): Vorlage ist das erste ausgewählte Foto,
  die kopierten Einstellungen oder das zuletzt bearbeitete Foto. Du wählst, was übertragen wird
  (Weißabgleich, Tonwert, Präsenz, Kurve, HSL, Color Grading, Details, Effekte). Zuschnitt und
  Drehung jedes Fotos bleiben erhalten. Die Fotos bekommen die Einstellungen als Entwurf.

API: `GET /api/drafts`, `POST /api/sync`, `POST /api/batch` / `GET /api/batch`.

## Einstellungen

Über das **Zahnrad** oben rechts (oder „Einstellungen …“ im Speichern-Menü): Exportformat
(JPEG/16-Bit-TIFF), JPEG-Qualität, ob neue Versionen standardmäßig mit dem Original gestapelt
werden, und das Vorladen (Automatisch / Komplett im Browser / Nur Server / Aus).
Die Einstellungen werden im Browser gespeichert.

## So wird gespeichert

1. Das Foto wird auf dem Server in voller Auflösung entwickelt (JPEG oder 16-Bit-TIFF, sRGB).
2. EXIF-Daten (Kamera, Objektiv, Aufnahmedatum, GPS) werden mit `exiftool` aus dem Original übernommen.
3. Das Ergebnis wird als **neues Asset** in Immich hochgeladen, mit gleichem Aufnahmedatum.
4. Alben, Favorit und geteilte Links werden vom Original übernommen (`PUT /assets/copy`).
5. Bearbeitung und Original werden **gestapelt**, die Bearbeitung liegt oben.
6. Das „Rezept“ (alle Regler) wird als Asset-Metadatum `darkroom` am Original gespeichert.
   Öffnest du das Foto später wieder, sind alle Regler wie zuvor.

### Versionen / Duplikat speichern

Ein Foto kann mehrere gespeicherte Versionen haben (z. B. Farbe und Schwarzweiß). Beim Speichern
Der Knopf **Speichern** hat einen kleinen Pfeil ▾ mit weiteren Möglichkeiten:

- **Speichern** – aktualisiert die gerade bearbeitete Version (die alte Datei wandert in den
  Immich-Papierkorb) bzw. legt beim ersten Mal Version 1 an.
- **Als Duplikat speichern** (`Strg+Umschalt+S`) – zusätzliche Version; die bisherige bleibt
  erhalten (Dateiname `…_edit2.jpg`, `…_edit3.jpg`, …).
- **Duplikat als eigenständiges Foto / im Stapel speichern** – wie oben, aber mit der jeweils
  anderen Stapel-Einstellung.

Unter **Versionen** (links bzw. am Handy unter „Vorgaben“) wechselst du zwischen den Versionen;
jede behält ihre eigenen Regler. „Neue Version vom Original“ beginnt bei den Standardwerten.
Öffnest du in Darkroom eine gespeicherte Version direkt, wird das Original mit genau dieser
Version geöffnet. Wird eine Version in Immich gelöscht, verschwindet sie auch aus der Liste.
Alle Versionen liegen zusammen mit dem Original in einem Stapel; die zuletzt gespeicherte oben.

**Nicht stapeln:** Beim Speichern kannst du statt „Mit dem Original stapeln“ auch „Als
eigenständiges Foto“ wählen – auch beim ersten Speichern. Die Bearbeitung erscheint dann in Immich
als zweites Foto neben dem Original; die Regler bleiben trotzdem in Darkroom abrufbar.

**Bibliothek:** Wie in der Immich-Zeitleiste zeigt Darkroom von einem Stapel nur das oberste Foto
(mit Anzahl ▤). Die Immich-Suche liefert keine Stapel-Infos, deshalb liest Darkroom die Stapel
einmal pro Minute über `GET /stacks` (Berechtigung `stack.read`).

## Geotagging mit Dawarich

Unter **Werkzeuge → Geotagging (Dawarich)** bekommen Fotos (und Videos) ohne Standort die Position,
die dein [Dawarich](https://dawarich.app)-Server zur Aufnahmezeit aufgezeichnet hat. Voraussetzung:
`DAWARICH_URL` und `DAWARICH_API_KEY` im Container setzen.

- **Zuordnung:** Liegen vor und nach der Aufnahme Dawarich-Punkte innerhalb des Zeitabstands
  (Standard 30 Minuten), wird zwischen ihnen interpoliert, sonst der nächste Punkt genommen.
  Ungenaue Punkte lassen sich ausfiltern.
- **Zeitzone:** Viele Kameras speichern keine Zeitzone – Immich behandelt die Uhrzeit dann wie
  UTC. Für solche Fotos gilt die eingestellte Zeitzone (Standard Europe/Berlin, Sommerzeit wird
  berücksichtigt). Fotos mit Zeitzone (Handys) werden exakt zugeordnet.
- **Von Hand:** Zeitraum wählen → Liste mit gefundenem Standort (Link zur Karte) → auswählen →
  „Standorte übernehmen“.
- **Automatisch:** Alle N Stunden werden neu hochgeladene Fotos ohne Standort geprüft und getaggt
  („Jetzt ausführen“ startet sofort). Der erste Lauf prüft die Uploads der letzten 30 Tage.
- Geschrieben wird über die Immich-API (Karte, Orte und Suche funktionieren sofort); die
  Originaldatei bleibt unverändert. Fotos mit Standort werden nie verändert.
- Mit Darkroom gespeicherte Bearbeitungen übernehmen den Standort des Originals.
- **Beim Bearbeiten:** Der Bereich **Standort** (links, am Handy unter „Vorgaben“) zeigt den
  Standort mit kleiner Karte. „Mit Dawarich taggen“ fragt Dawarich nach der Position zur
  Aufnahmezeit; „Standort übernehmen“ setzt sie für das Original und alle seine Versionen. Ohne
  passenden Punkt steht dort, warum (z. B. „nächster Punkt 45 min entfernt“) – der nächste Punkt
  lässt sich trotzdem übernehmen.
- **Bibliothek:** Jede Miniatur zeigt, ob ein Standort vorhanden ist (grüne Stecknadel) oder nicht
  (graue, durchgestrichene).

## Aufräumen: Originale löschen, Bearbeitung behalten

Unter **Werkzeuge → Originale mit Bearbeitung** listet Darkroom alle Originale, zu denen eine mit
Darkroom gespeicherte Bearbeitung existiert, mit Dateigröße und Summe (Filter „Nur RAW-Originale“).
Ausgewählte Originale wandern in den **Immich-Papierkorb**:

- Vorher prüft Darkroom bei jedem Foto erneut, ob die Bearbeitung in Immich noch existiert und auf
  dieses Original verweist. Sonst wird es übersprungen.
- Speicherplatz wird erst frei, wenn der Papierkorb geleert ist. Bis dahin lassen sich die Originale
  in Immich wiederherstellen.
- Danach ist kein Nachbearbeiten mit den alten Reglern mehr möglich, denn die Einstellungen hängen am Original.
  Öffnest du die Bearbeitung später in Darkroom, wird sie als eigenständiges Foto geöffnet.
- Originale aus externen Bibliotheken werden angezeigt, sind aber nicht auswählbar, weil Löschen dort keinen Platz freigibt.

Gefunden werden Bearbeitungen über den Dateinamen (`*_edit.*`) und den Verweis auf das Original
in den Immich-Metadaten, also auch solche, die vor dieser Funktion gespeichert wurden.

## Installation auf Unraid

### 1. Image bauen lassen (einmalig)

Repository nach GitHub pushen. Der Workflow `.github/workflows/docker.yml` baut das Image automatisch
und legt es als `ghcr.io/schgucke87/immich-darkroom:latest` ab.
Ist das Repository privat, stelle das Paket in GitHub unter *Packages → Package settings* auf
„public“ oder hinterlege auf Unraid einen Registry-Login.

### 2. API-Key in Immich anlegen

Immich → Kontoeinstellungen → API-Schlüssel → Neuer Schlüssel. Nötige Rechte:
`asset.read`, `asset.view`, `asset.download`, `asset.upload`, `asset.update`, `asset.delete`,
`asset.copy`, `album.read`, `stack.read`, `stack.create`, `user.read`.

### 3. Container anlegen

Lege `unraid/immich-darkroom.xml` unter `/boot/config/plugins/dockerMan/templates-user/my-immich-darkroom.xml`
ab (das Template zeigt bereits auf `ghcr.io/schgucke87/immich-darkroom:latest`).
Danach: *Docker → Add Container → Template: immich-darkroom*.

| Variable | Bedeutung |
|---|---|
| `IMMICH_URL` | Wie der Container Immich erreicht, z. B. `http://192.168.1.10:2283` |
| `IMMICH_API_KEY` | API-Schlüssel aus Schritt 2 |
| `IMMICH_PUBLIC_URL` | optional, für „In Immich öffnen“-Links |
| `APP_USERNAME` | Benutzername für die Anmeldeseite (empfohlen; Groß-/Kleinschreibung egal) |
| `DAWARICH_URL` | optional: Dawarich-Server für Geotagging, z. B. `http://192.168.1.10:3000` |
| `DAWARICH_API_KEY` | API-Key aus Dawarich (Konto/Einstellungen) |
| `APP_PASSWORD` | Passwort für die Anmeldeseite. **Dringend empfohlen**, denn wer die App erreicht, kann mit deinem API-Key arbeiten. Ohne Passwort ist die App offen. |
| `SESSION_DAYS` | wie lange „Angemeldet bleiben“ gilt (Standard 30, höchstens 400 Tage – mehr speichern Browser nicht) |
| `PROXY_SIZE` | größte erlaubte lange Kante der Live-Vorschau (Standard 2048; die Größe wählst du in ⚙ Einstellungen) |
| `CACHE_MB` | Platz für zwischengespeicherte Originale in `/data` |
| `PROXY_CACHE_MB` | Platz für fertige Vorschauen in `/data/proxies` (Standard 1500, je 3–12 MB) |
| `MEM_IMAGES` | Anzahl entwickelter Bilder im RAM (je ca. 0,5–1 GB) |

Alternativ mit Docker Compose: siehe `docker-compose.yml`.

## Anmeldung und Zugriff übers Internet

Ist `APP_PASSWORD` gesetzt, zeigt die App eine Anmeldeseite; mit `APP_USERNAME` fragt sie
zusätzlich nach dem Benutzernamen (empfohlen – ein Angreifer muss dann beides erraten, und die
Fehlermeldung verrät nicht, welches falsch war). Die Anmeldung wird in einem
signierten Cookie gespeichert: mit „Angemeldet bleiben“ für `SESSION_DAYS` Tage, sonst bis
zum Schließen des Browsers (höchstens 12 Stunden). „Abmelden“ steht oben rechts.

- Das Cookie ist `HttpOnly` und `SameSite=Lax`. Hinter einem HTTPS-Proxy, der
  `X-Forwarded-Proto: https` setzt (Nginx Proxy Manager, SWAG, Traefik), ist es außerdem `Secure`.
- Nach 5 Fehlversuchen von derselben Adresse (bzw. 30 insgesamt) ist die Anmeldung 15 Minuten gesperrt.
- Ein neues `APP_PASSWORD` oder ein neuer `APP_USERNAME` meldet alle Geräte ab. Der Signaturschlüssel liegt in `/data/session.key`.
- Übers Internet **nur mit HTTPS** freigeben. Noch sicherer: VPN (Tailscale/WireGuard) oder eine
  zusätzliche Anmeldung am Proxy (Authelia/Authentik mit Zwei-Faktor).

## Tastenkürzel

| Taste | Funktion |
|---|---|
| `Strg+Z` / `Strg+Umschalt+Z` | Rückgängig / Wiederholen |
| `\` | Vorher/Nachher |
| `R` | Zuschneiden (Enter = übernehmen, Esc = abbrechen) |
| `W` | Weißabgleich-Pipette |
| `Z` / Doppelklick | Einpassen ↔ 1:1 |
| `←` / `→` | Vorheriges / nächstes Foto |
| `Strg+S` | In Immich speichern |
| `Strg+Umschalt+S` | Als Duplikat speichern |
| `Strg+Umschalt+C / V` | Einstellungen kopieren / einfügen |
| `G` | Bibliothek |

Regler: **Doppelklick** setzt zurück, auf den Zahlenwert klicken für eine exakte Eingabe.

## Auf dem Handy / Tablet

Auf schmalen Bildschirmen (und Handys im Querformat) schaltet Darkroom automatisch auf eine
Touch-Ansicht im Stil mobiler Foto-Apps um:

- **Bild oben, Regler unten:** Eine Leiste am unteren Rand wählt den Bereich –
  Vorgaben (inkl. Verlauf, Kopieren/Einfügen), Zuschnitt, Auto, Licht, Farbe, Mischer (HSL),
  Grading, Effekte, Details, Kurve. Nochmal auf den aktiven Bereich tippen klappt die Regler
  weg (mehr Platz fürs Bild). Im Querformat stehen die Regler rechts.
- **Regler:** irgendwo auf der Zeile waagerecht wischen (senkrecht scrollt), **Doppeltippen**
  setzt zurück.
- **Bild:** zwei Finger zoomen, **Doppeltippen** wechselt Einpassen ↔ 1:1,
  **gedrückt halten** zeigt das Original (Vorher), seitlich **wischen** öffnet das
  vorige/nächste Foto.
- **Zuschnitt:** große Anfasser, „Fertig“ / „Abbrechen“ in der Leiste.
- Die Vorschau wird auf dem Handy mit 1280 px statt 2048 px geladen (deutlich schneller,
  weniger Daten). Gespeichert wird trotzdem in voller Auflösung.
Die Touch-Ansicht greift auch, wenn im Handy-Browser „Desktopversion“ eingeschaltet ist, und
auf Tablets im Hochformat. Ein iPad im Querformat bekommt die Desktop-Ansicht; Gesten (Zoomen,
Halten für Vorher) gehen dort ebenfalls.

## Als App installieren und automatische Updates

Darkroom ist eine installierbare Web-App (Manifest + Service Worker). **Voraussetzung: Aufruf
über HTTPS**, also über deinen Reverse-Proxy (bei reinem `http://IP:8090` bieten Browser die
Installation nicht an).

- **Android (Chrome):** In der Bibliothek erscheint oben „App installieren“; alternativ
  Menü ⋮ → „App installieren“.
- **iPhone/iPad (Safari):** Teilen → „Zum Home-Bildschirm“ (der Knopf „App installieren“
  zeigt die Anleitung).

Die App startet dann mit eigenem Symbol und ohne Browserleiste; die Anmeldung bleibt erhalten.

**Updates kommen von selbst:** Sobald auf Unraid ein neues Image läuft, erkennt die App das
(beim Zurückkehren in die App und alle 5 Minuten) und lädt sich neu – sofort, wenn gerade nichts
bearbeitet wird. Mitten in einer Bearbeitung erscheint „Neue Version verfügbar“; aktualisiert wird
beim Tippen darauf, beim Verlassen des Editors oder wenn die App in den Hintergrund geht. Die
laufende Bearbeitung bleibt dabei als Entwurf erhalten. Die Programmdateien werden außerdem nie
veraltet aus dem Browser-Cache geladen.

Für automatische Updates des Containers selbst auf Unraid z. B. das Plugin
„CA Auto Update Applications“ verwenden.

## Logo und Farben

Logo und App-Symbole erzeugt `scripts/make_icons.py` (Blende mit Verlauf Indigo → Himmelblau auf
Navy). Die Farben stehen als CSS-Variablen oben in `static/css/app.css`.

## Architektur

```
Browser (WebGL2-Vorschau)  ⇄  FastAPI-Backend (Python)  ⇄  Immich-API
                               ├─ rawpy/LibRaw: RAW → linear Rec.2020 (float)
                               ├─ numpy/OpenCV: identische Pipeline in voller Auflösung
                               └─ exiftool: Metadaten übernehmen
```

Die Pipeline (`app/engine.py` und `static/js/shader.js`) arbeitet szenenlinear in Rec.2020:
Weißabgleich → Belichtung → lokale Tonwerte (Lichter/Tiefen/Klarheit/Struktur/Dunst auf
geblurrter Log-Luminanz) → Tone-Mapping (Filmkurve für RAW) → Farbe in Oklab (HSL, Dynamik,
Sättigung, Color Grading) → Kurven → Vignette → Körnung → sRGB.

## Tests

```bash
python tests/parity_prep.py BEISPIEL.CR2 /tmp/parity   # Referenz mit numpy
node tests/parity.mjs /tmp/parity                       # gleiche Rezepte per WebGL
python tests/parity_check.py /tmp/parity                # Vergleich
```

`tests/mock_immich.py` ist ein kleiner Immich-Ersatz (API v3.4) für End-to-End-Tests
(`tests/e2e.mjs` am Desktop, `tests/mobile.mjs` mit Handy-Emulation und Touch-Gesten,
`tests/versions.mjs` für Versionen/Duplikate, `tests/batch.mjs` für Entwürfe/Hintergrund-Speichern/Übertragen, `tests/touch.mjs` für Touch-Gesten im Desktop-Layout, `tests/geotag.mjs` mit `tests/mock_dawarich.py` für Geotagging).

## Grenzen / Ideen für später

- Keine lokalen Masken (Pinsel, Verlauf, KI-Motiv-/Himmelsmaske)
- Keine Objektivkorrektur (lensfun) und keine Bereichsreparatur
- Export nur in sRGB
