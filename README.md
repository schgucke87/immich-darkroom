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
- **Objektivkorrekturen:** Profile aus der lensfun-Datenbank (Verzeichnung, chromatische Aberration,
  Vignettierung; Objektiv wird aus den EXIF-Daten erkannt oder von Hand gewählt) und manuelle
  Korrektur (Verzeichnung, Vignettierung, Farbsäume)
- **Transformieren:** Vertikal, Horizontal, Drehen, Seitenverhältnis, Skalieren, Versatz und
  **Upright** (Ausgleichen, Vertikal, Auto, Voll) – erkennt Linien im Bild und richtet stürzende Linien auf
- **Masken:** bis zu 8 lokale Korrekturen – linearer Verlauf, radialer Verlauf, Pinsel (Malen/Radieren,
  Größe, weiche Kante, Fluss), umkehren, Luminanzbereich, 12 Regler je Maske (Belichtung bis Tönung)
- **Reparieren:** Bereichsreparatur mit Heilen oder Stempeln (bis zu 32 Stellen, Quelle wird
  automatisch gesucht und lässt sich verschieben)
- **Bewerten:** Sterne 1–5, Favorit (♥), Ablehnen (✕) – in Immich gespeichert, auch für die Versionen
- **Clipping-Warnung:** ausgefressene Lichter rot, abgesoffene Tiefen blau im Foto – Taste `J`, die Dreiecke
  im Histogramm oder „◭ Clipping“ im Abschnitt Tonwert (auch auf dem Handy, wo es kein Histogramm gibt)
- **Vergleichen:** 2–4 Fotos nebeneinander, Zoom und Verschieben gekoppelt, bewerten per Taste
- **Stichwörter & Beschreibung** (Immich-Tags, mit Hierarchie „Urlaub/Italien“) für einzelne Fotos
  oder die ganze Auswahl, Filter nach Stichwort
- **Exportieren / Herunterladen:** JPEG oder TIFF 16 Bit oder das Original, lange Kante, Qualität,
  Wasserzeichen, Standort entfernen; mehrere Fotos als ZIP. Metadaten (EXIF, GPS, Stichwörter,
  Beschreibung, Bewertung) kommen mit.
- **Zusammenfügen:** HDR aus Belichtungsreihen und Panoramen – als neues lineares DNG in Immich
- **KI-Entrauschen:** neuronales Netz (SCUNet) auf der NVIDIA-Grafikkarte oder dem Prozessor,
  Ergebnis als „…-Enhanced-NR.dng“ wie in Lightroom
- **Objektivunschärfe (Bokeh):** Hintergrund (und Vordergrund) nachträglich unscharf wie mit
  offener Blende – Tiefe per KI aus dem Foto geschätzt, Fokuspunkt per Klick, live in der Vorschau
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

## Ansehen, dann bearbeiten

- **Ansicht:** Ein Foto in der Bibliothek öffnet sich erst zum Ansehen – groß, ohne Regler, wie in
  Immich. Mausrad, Doppelklick oder Doppeltippen/Zweifinger-Zoom vergrößern (dafür wird die volle
  Auflösung nachgeladen), `←`/`→` oder Wischen blättern, `1`–`5`/`P`/`X` bewerten. Gespeicherte
  Bearbeitungen sind markiert.
- **✎ Bearbeiten** (oder `E`) öffnet den Editor. Wer ein Foto einen Moment ansieht, bekommt es im
  Hintergrund schon fürs Bearbeiten vorbereitet. „‹“ führt vom Editor zurück in die Ansicht (mit
  dem gespeicherten Ergebnis), von dort in die Bibliothek – das Foto bleibt dort markiert.
- Wer lieber direkt bearbeitet: ⚙ Einstellungen → Bibliothek → „Foto öffnen in: Editor“.
- **Foto-Infos** (ⓘ oder `I`) gibt es in der Ansicht und im Editor; **EXIF** (oder `Umschalt+I`)
  zeigt alle Metadaten der Originaldatei (über exiftool, nach Gruppen wie IFD0, ExifIFD,
  Herstellerdaten, XMP, GPS), mit Suche. Im Editor stehen die wichtigsten Daten links unter
  „Metadaten (EXIF)“.
- **Leisten ausblenden:** Im Editor blendet `Tab` (oder das Symbol oben) die Seitenleisten aus, das
  Foto bekommt die ganze Fläche. Auf dem Handy klappt der Pfeil unten rechts im Bild die ganze
  Bearbeitungsleiste weg und wieder ein.

## Zeitachse und Rückblick

- **Ansicht** (⚙ Einstellungen → Bibliothek):
  - *Zeitachse* (Standard) wie in Immich – nach Monat und Tag gruppiert, die Fotos in ihrem
    Seitenverhältnis in Zeilen. Der Kreis neben einem Tag wählt alle Fotos dieses Tages aus
    (z. B. für HDR, Bewerten, Export).
  - *Raster* – alle Fotos ohne Tagesgruppen.

  Der Haken *Fotos im echten Seitenverhältnis* (Standard: an) gilt für beide Ansichten: an zeigt
  die Fotos unbeschnitten in Zeilen, aus gleich große, quadratische Kacheln.

  Suchergebnisse sind nach Relevanz sortiert und erscheinen deshalb ohne Tagesgruppen.
- **Größe der Miniaturansichten:** Regler ▦ in der Leiste über den Fotos und über den Alben
  (getrennt einstellbar, wird pro Gerät gemerkt); auf Touch-Geräten geht es auch mit zwei
  Fingern (auseinanderziehen = größer). Große Kacheln laden Immichs Vorschau statt des kleinen
  Vorschaubilds, damit sie scharf bleiben.
- **Alben** als eigener Bereich (oben „Alben“, auf dem Handy unten): Kacheln mit Titelbild,
  Anzahl und Suche; ein Tipp öffnet das Album in der Bibliothek. Ein offenes Album hat eine
  eigene Adresse (`#/album/…`): Zurück (Android-Geste, Browser) führt dorthin, woher es geöffnet
  wurde – in die Alben-Übersicht oder zu „Alle Fotos“. Aus einem Foto des Albums geht es zurück
  ins Album.
- **Auf dem Handy** liegt die Navigation unten wie in der Immich-App: *Fotos · Alben ·
  Werkzeuge*. Sie bleibt auch beim Ansehen eines Fotos sichtbar („Fotos“ führt zurück zur Übersicht)
  und wird nur beim Entwickeln ausgeblendet; „Fotos“ nochmals antippen springt nach oben.
- **Rückblick „Vor … Jahren“:** oben in „Alle Fotos“ eine Karte pro Jahr mit Fotos von genau
  diesem Kalendertag (Ortszeit der Aufnahme). Ein Klick zeigt die Fotos jenes Tages mit allen
  Werkzeugen, „← Zurück“ oder die Zurück-Geste führt zurück zu allen Fotos. Mit ▾ einklappbar (bleibt gemerkt), in den
  Einstellungen abschaltbar.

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

## Bewerten, Vergleichen, Stichwörter, Exportieren

- **Bewerten** in der Bibliothek (Maus über dem Foto oder Auswahl) und beim Entwickeln mit den
  Tasten `1`–`5`, `0` (keine Sterne), `P` (Favorit), `X` (ablehnen), `U` (zurücksetzen) oder über
  „★ Bewerten…“. Filter „Markierung“: ohne abgelehnte, nur Favoriten, nur abgelehnte.
- **Vergleichen:** 2–4 Fotos auswählen → „Vergleichen“ (oder `C`). Mausrad/Doppelklick/Pinch zoomt,
  Ziehen verschiebt – in allen Fotos gleichzeitig („Zoom koppeln“). `←`/`→` wählt das aktive Foto,
  `1`–`5`/`P`/`X` bewertet es, `Enter` öffnet es zum Bearbeiten, `Esc` schließt.
- **Stichwörter:** beim Entwickeln links im Bereich „Stichwörter & Beschreibung“ (Enter fügt hinzu,
  × entfernt, die Beschreibung wird beim Verlassen des Feldes gespeichert). Für viele Fotos:
  auswählen → „Stichwörter…“ (hinzufügen, entfernen, Beschreibung ersetzen). Gespeicherte
  Darkroom-Versionen bekommen die Stichwörter, die Beschreibung und die Bewertung des Originals.
- **Exportieren:** auswählen → „Exportieren…“, oder beim Entwickeln im Speichern-Menü
  „Exportieren / Herunterladen …“ (`Strg+Umschalt+E`, nimmt den aktuellen, auch ungespeicherten Stand).
  Entwickelt wird auf dem Server in voller Auflösung, danach startet der Download.

## Zusammenfügen: HDR und Panorama

Fotos auswählen → „Zusammenfügen…“:

- **HDR** (2–9 Belichtungen): richtet aus der Hand fotografierte Reihen automatisch aus
  (Merkmalspunkte + Homografie), bestimmt die Belichtungsunterschiede aus den Bildern selbst und
  verrechnet sie gewichtet im linearen Raum. „Geisterbilder entfernen“ (Niedrig/Mittel/Hoch) nimmt
  bewegte Bereiche nur aus der mittleren Belichtung. Beim ersten Öffnen wird Auto-Tonwert angewendet.
- **Panorama** (2–60 Fotos): Projektion Kugel, Zylinder oder Perspektivisch, Belichtungsausgleich
  zwischen den Fotos, weiche Übergänge, automatisch zuschneiden. Das Objektivprofil wird vorher
  angewendet (empfohlen).

Das Ergebnis ist ein **lineares DNG** (16 Bit, Rec.2020, mit dem vollen Dynamikumfang) mit den
EXIF-Daten des mittleren Fotos. Es wird in Immich hochgeladen (HDR auf Wunsch gestapelt mit der
Reihe) und lässt sich wie ein RAW entwickeln. Die Ausgangsfotos bleiben unverändert.

## KI-Entrauschen

Beim Entwickeln unter *Details → Rauschreduzierung → „KI-Entrauschen…“* oder für mehrere Fotos
in der Bibliothek („Entrauschen…“). Wie in Lightroom entsteht pro Foto ein neues DNG
„NAME-Enhanced-NR.dng“, gestapelt über dem Original; die Entwicklungseinstellungen werden
übernommen (die manuelle Rauschreduzierung steht dann auf 0). Die Stärke regelt, wie viel vom
Ergebnis des Netzes verwendet wird.

Verwendet wird **SCUNet** (Real-Noise-Modell, Apache-2.0, Kai Zhang et al.), das beim Bauen des
Images aus den offiziellen Gewichten nach ONNX umgewandelt wird (`tools/denoise_model/`).
Gerechnet wird mit onnxruntime:

- **Standard-Image** (`:latest`): auf dem Prozessor. Funktioniert überall, braucht für ein
  24-MP-Foto aber mehrere Minuten (läuft im Hintergrund).
- **CUDA-Image** (`:latest-cuda`): auf einer NVIDIA-Grafikkarte, deutlich schneller. Gebaut mit
  CUDA 12, damit auch Pascal-Karten wie die **GTX 1050 (2 GB)** laufen. Auf Unraid:
  1. Plugin **Nvidia-Driver** installieren (für GTX 10xx einen Treiber bis Version 580 wählen).
  2. Im Container: Repository `ghcr.io/schgucke87/immich-darkroom:latest-cuda`,
     *Extra Parameters* `--runtime=nvidia`, Variable `NVIDIA_VISIBLE_DEVICES` = GPU-ID aus dem Plugin.
  3. `DENOISE_GPU_MB` (Standard 1500) begrenzt den Grafikspeicher; bei 2 GB so lassen.

  Klappt der Start auf der Grafikkarte nicht, rechnet Darkroom automatisch auf dem Prozessor
  weiter; der Grund steht im Container-Log („CUDA session failed“). Geht der Grafikkarte
  *während* des Entrauschens der Speicher aus (oder meldet der Treiber einen Fehler), wird das
  Foto ohne Abbruch auf dem Prozessor fertig gerechnet und alle weiteren ebenfalls; der Dialog
  zeigt dann „CPU – GPU-Speicher reichte nicht“, im Log steht „GPU failed during denoise“.

## Objektivunschärfe (Bokeh)

Unter *Effekte → Objektivunschärfe* (wie „Objektivunschärfe“ in Lightroom). Beim ersten Einschalten
schätzt ein neuronales Netz die Tiefe des Fotos (**Depth Anything V2 Small**, Apache-2.0, auf dem
Prozessor, ca. 1–3 s, danach im Cache). Daraus wird pro Pixel berechnet, wie stark es
verschwimmt – wie bei einem echten Objektiv wächst die Unschärfe mit dem Abstand zur Schärfeebene,
nach hinten und nach vorne. Während der Berechnung läuft ein Scan über das Foto; danach wird die
gefundene Tiefenkarte kurz eingeblendet. Schlägt sie fehl, gibt es „↻ Erneut versuchen“ (auch
„⌖ Fokus“ und „Tiefe“ starten einen neuen Versuch).

- **⌖ Fokus:** ins Bild klicken – diese Stelle (und alles in derselben Entfernung) bleibt scharf.
- **Unschärfe:** wie weit die Blende „offen“ ist. **Fokusebene:** Entfernung der Schärfe
  (0 = ganz hinten, 100 = ganz vorne). **Fokusbereich:** wie tief der scharfe Bereich ist.
- **Bokeh-Lichter:** helle Punkte (Lichter, Reflexe) werden zu runden, leuchtenden Scheiben.
- **Tiefe:** zeigt die Tiefenkarte (hell = nah); grün ist, was scharf bleibt.

Das scharfe Motiv „blutet“ nicht in den unscharfen Hintergrund. An sehr feinen Kanten (Haare)
kann die geschätzte Tiefe ungenau sein – dann hilft ein größerer Fokusbereich.

## Schnelles Laden

- **Sofort ein Bild:** Beim Öffnen erscheint sofort Immichs fertige Vorschau, bis die bearbeitbare
  Version da ist.
- **Bearbeiten mit Immich-Vorschau** (Standard; ⚙ Einstellungen → „Bearbeiten mit“): Statt auf die
  Vorschau aus dem Original zu warten, wird Immichs fertiges Vorschaubild (ca. 1440 px) direkt im
  Browser bearbeitbar gemacht – das Foto ist sofort da, und der Server muss nichts entwickeln oder
  übertragen. Gleichzeitig lädt der Server im Hintergrund das Original, damit die 1:1-Ansicht
  beim Hineinzoomen schnell aus voller Auflösung kommt; gespeichert wird immer aus dem Original.
  - *JPEG, HEIC …:* Das Vorschaubild ist das Foto selbst – kein Unterschied zur normalen Vorschau
    (nur kleiner; auf sehr großen Bildschirmen kommt die volle Auflösung früher vom Server).
  - *RAW:* Immichs Vorschau ist das JPEG der Kamera. Es wird durch die umgekehrte Darkroom-
    Tonkurve zurückgerechnet, sodass alle RAW-Regler sofort wie gewohnt wirken. Im Hintergrund
    wird das RAW entwickelt („RAW wird entwickelt…“ oben links) und ersetzt die Vorschau nach ein
    paar Sekunden; Lichter (die im JPEG schon beschnitten sind) und die Farbabstimmung der Kamera
    können sich dabei noch leicht ändern.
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
  Fotos werden nicht gespeichert; eine bestehende Version wird aktualisiert. Springst du gleich
  wieder zurück (z. B. mit der Zurück-Taste von Android), wartet das Foto, bis es gespeichert ist –
  es entsteht keine zweite, identische Version (der Server prüft das zusätzlich).
- **Foto-Infos:** Das ⓘ oben rechts auf dem Foto (oder `I`) blendet die wichtigsten Daten ein –
  Aufnahmezeit, Kamera und Objektiv, Brennweite/Blende/Zeit/ISO, Auflösung, Format, Dateigröße,
  Ort und welche Version du bearbeitest. Die Einstellung bleibt für das Gerät gespeichert.
- **✕ Verwerfen** (neben „Speichern“, nur sichtbar bei ungespeicherten Änderungen): zurück zum
  gespeicherten Stand – zur Version, die du bearbeitest, oder zum unbearbeiteten Foto. Der Entwurf
  wird gelöscht, es wird nichts gespeichert, auch nicht automatisch. „↶ Rückgängig“ holt die
  Änderungen zurück.
- **Zurück zum Original:** der kleine Pfeil neben „Verwerfen“ (wie beim Speichern-Button) öffnet ein Menü:
  *Änderungen verwerfen* (zurück zum gespeicherten Stand), *Zurück zum Original* (alle Regler auf
  Standard, Speichern legt eine neue Version an – die gespeicherten bleiben), jede gespeicherte
  Version zum Weiterbearbeiten und *Original vergleichen* (Vorher). Alles lässt sich mit ↶ zurücknehmen.
- **Auswählen:** „Auswählen“ (oder Strg-/Umschalt-Klick, auf Handy/Tablet ½ s lange drücken) markiert mehrere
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
Version geöffnet. **🗑** neben einer Version löscht sie: die Datei kommt in den Papierkorb von
Immich (dort wiederherstellbar), der Stapel wird ohne sie neu gebaut, das Original bleibt
unverändert. Wird eine Version in Immich gelöscht, verschwindet sie ebenfalls aus der Liste.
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
und legt es als `ghcr.io/schgucke87/immich-darkroom:latest` ab, dazu die Variante mit
GPU-Unterstützung fürs KI-Entrauschen als `:latest-cuda` (siehe „KI-Entrauschen“).
Ist das Repository privat, stelle das Paket in GitHub unter *Packages → Package settings* auf
„public“ oder hinterlege auf Unraid einen Registry-Login.

### 2. API-Key in Immich anlegen

Immich → Kontoeinstellungen → API-Schlüssel → Neuer Schlüssel. Nötige Rechte:
`asset.read`, `asset.view`, `asset.download`, `asset.upload`, `asset.update`, `asset.delete`,
`asset.copy`, `album.read`, `stack.read`, `stack.create`, `user.read` und für Stichwörter
`tag.read`, `tag.create`, `tag.asset`.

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
| `DENOISE_DEVICE` | `auto` (Grafikkarte, wenn vorhanden) oder `cpu` |
| `DENOISE_GPU_MB` | Obergrenze des Grafikspeichers fürs KI-Entrauschen (Standard 1500) |
| `NVIDIA_VISIBLE_DEVICES` | nur `:latest-cuda`: GPU-ID oder `all` (zusätzlich `--runtime=nvidia`) |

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
| `M` / `Q` | Masken / Reparieren |
| `O` | Maskenüberlagerung ein/aus |
| `[` / `]` | Pinsel- bzw. Reparaturgröße |
| `Entf` | Ausgewählte Maske / Stelle löschen |
| `J` | Clipping-Warnung |
| `1`–`5`, `0`, `P`, `X`, `U` | Sterne, keine Sterne, Favorit, Ablehnen, zurücksetzen (auch in der Bibliothek) |
| `C` | Vergleichen (Bibliothek, 2–4 Fotos ausgewählt) |
| `Strg+Umschalt+E` | Exportieren / Herunterladen |
| `Z` / Doppelklick | Einpassen ↔ 1:1 |
| `←` / `→` | Vorheriges / nächstes Foto |
| `Strg+S` | In Immich speichern |
| `Strg+Umschalt+S` | Als Duplikat speichern |
| `Strg+Umschalt+C / V` | Einstellungen kopieren / einfügen |
| `G` | Bibliothek |
| `I` | Foto-Infos ein/aus (Aufnahmedatum, Kamera, Objektiv, Belichtung, Größe, Ort, Version) |
| `Umschalt+I` | Alle EXIF-Daten |
| `E` / `Enter` | Ansicht → Bearbeiten |
| `Tab` | Editor: Seitenleisten aus-/einblenden |
| `Esc` | Ansicht → Bibliothek |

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
                               ├─ lensfun: Objektivprofile
                               ├─ OpenCV: HDR/Panorama (merge.py), Upright
                               ├─ onnxruntime (CPU/CUDA): KI-Entrauschen (denoise.py)
                               ├─ onnxruntime: Tiefenschätzung für die Objektivunschärfe (depth.py)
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
`tests/versions.mjs` für Versionen/Duplikate, `tests/batch.mjs` für Entwürfe/Hintergrund-Speichern/Übertragen, `tests/touch.mjs` für Touch-Gesten im Desktop-Layout, `tests/geotag.mjs` mit `tests/mock_dawarich.py` für Geotagging, `tests/library.mjs` für Filter und
Alben, `tests/flags.mjs` für Bewertungen und Clipping, `tests/optics.mjs` für Objektiv/Transformieren,
`tests/local.mjs` für Masken und Reparieren, `tests/manage.mjs` für Vergleichen, Stichwörter und
Export, `tests/merge.mjs` für HDR/Panorama (Testmaterial aus `tests/make_merge_set.py`) und
`tests/denoise.mjs` fürs KI-Entrauschen – dafür reicht jedes ONNX-Modell mit Eingang N×3×256×256
in `DENOISE_MODEL`; `tests/denoise_fallback.py` prüft den Wechsel auf den Prozessor bei einem
GPU-Fehler – und `tests/timeline.mjs` für Zeitachse, Rückblick, Alben und Handy-Navigation, `tests/quick.mjs` fürs Bearbeiten mit der Immich-Vorschau, `tests/viewer.mjs` für Ansicht, Leisten ausblenden und EXIF, `tests/original.mjs` für das Menü am Verwerfen-Button und den Clipping-Schalter, `tests/albums.mjs` für Kachelgröße, Zurück aus Alben und Tippen/lange Drücken auf dem Tablet, `tests/dupsave.mjs` für Zurückspringen beim Hintergrund-Speichern, Verwerfen und Versionen löschen, `tests/lensblur.mjs` für die Objektivunschärfe, die mit jedem ONNX-Modell
N×3×H×W → N×H×W in `DEPTH_MODEL` läuft und Vorschau und Server-Ergebnis vergleicht).

## Grenzen / Ideen für später

- Keine KI-Masken (Motiv, Himmel, Personen) – nur Verlauf, Radial, Pinsel und Luminanzbereich
- Keine Kameraprofile/Kalibrierung und kein Softproof
- Export nur in sRGB
