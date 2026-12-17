# Prüfkompass im Dezember 2026

## Einschätzung

Die Anwendung hat brauchbare Schutzmechanismen, darunter Rollenprüfungen, begrenzte MCP-Schlüssel, OAuth, Anmeldedrosselung und getrennte Prüfungen für Freigaben. Der wichtigste bestätigte Fehler lag im lokalen Speicher auf gemeinsam genutzten Geräten. Vor einem breiten Kundeneinsatz sollten die Rechte für Dateien, die Aufbewahrung von Zugangsdaten und der Umgang mit alten Offline-Daten geklärt sein.

## Geänderte Bereiche

| Priorität | Beobachtung | Änderung und Nachweis |
|---|---|---|
| Hoch | Eine gemeinsame IndexedDB enthielt Pläne, Entwürfe, Fotos und Warteschlangen für alle Anmeldungen im Browser. | Getrennter Speicher je Benutzer und Firma. Zusätzlich prüft der Server die erwartete Identität bei Sitzungsanfragen mit Kontokennung. Die Sitzung bleibt maßgeblich. Test 40 wechselt zwischen zwei Konten. |
| Hoch | Parallele Schreibvorgänge konnten dieselbe alte Warteschlange lesen und fremde Änderungen überschreiben. | Atomare IndexedDB-Aktualisierungen. Test 40 prüft 20 parallele Einträge und zehn Löschungen. Ein fehlendes lokales Foto stoppt die Übertragung des betroffenen Eintrags. |
| Hoch | npm meldete 14 betroffene Pakete, darunter vier im Produktionsbaum. | Lockdatei und Bibliotheken einschließlich Hono, Router, Zod, Vite und Vitest aktualisiert. Nach sauberer Installation meldete npm audit null bekannte Treffer. Die Zahl zählt Pakete, keine nachgewiesenen Angriffe. |
| Mittel | Der Browser durfte private Dateien bis zu sieben Tage im HTTP-Cache halten. | Neue Antworten für Dateien, Berichte, Aufgabenbilder und Freigabebilder verwenden no-store. Bewusst heruntergeladene PDFs und vorbereitete Offline-Pakete bleiben lokal. |
| Mittel | Ein Abmeldefehler wurde als erfolgreiche Abmeldung dargestellt. Die Sammelunterschrift war standardmäßig zum Speichern ausgewählt. | Abmeldefehler werden angezeigt. Unterschrift nur auf ausdrücklichen Wunsch merken. Bereits gemerkte Unterschriften können unter Mein Konto entfernt werden. |
| Mittel | Nach dem Login war die Prüfung des Rücksprungziels zu schwach. | Nur interne Pfade erlauben. Tests für ungültige Ziele und den OAuth-Rückweg stehen in shared/session.test.ts. |

Die ungenutzte Seite Pruefen.tsx wurde entfernt. Bestehende QR-Aufkleber führen weiter zum Element. Der Browser erhält keine Mikrofonfreigabe. Die gedruckte Laufkarte verweist auf manuelle Eingaben. Der Service Worker entfernt bei Updates nur eigene ältere App-Caches und ersetzt die Offline-Startseite nicht durch Fehlerantworten.

## Umstieg auf den getrennten Speicher

Alte Daten enthalten keine zuverlässige Zuordnung zu Konto und Firma. Deshalb bleiben sie in der bisherigen Datenbank erhalten und werden weder automatisch übernommen noch verschickt. Bei alten Entwürfen oder Warteschlangen erscheint im Offline-Modus ein Hinweis. Browserdaten in diesem Fall erhalten und die Zuordnung vor einer Wiederherstellung klären. Für die nächste Tour das Gebäude mit dem richtigen Konto online neu laden. Eine automatische Wiederherstellung für alte Einträge gibt es noch nicht.

Die Trennung innerhalb der App ersetzt keinen Geräteschutz. Bei Wechsel zwischen Mitarbeitern getrennte Geräteprofile einsetzen. Auf einem entsperrten Gerät bleiben heruntergeladene Dateien, gespeicherte Unterschriften und Offline-Daten lokal zugänglich. Bereits geöffnete ältere App-Versionen vor dem Kontowechsel schließen.

## Nächste Schritte vor breitem Einsatz

1. **Dateiberechtigungen** an das zugehörige Objekt und Gebäude binden. Der allgemeine Dateiabruf prüft bisher die Firma. Das reicht bei eingeschränkten Teamrollen nicht aus. Nachrichten und MCP-Fotozugriff im selben Zug prüfen. Auch nachträglich entzogene Gebäuderechte sollten beim nächsten Abgleich lokale Kopien sperren.
2. **Sitzungen und Konten** verbessern. Sitzungs-, Einladungs- und Rücksetzwerte nur gehasht ablegen. Migration und Ablauf bestehender Sitzungen einplanen. Den Passwortschutz unter dem CPU-Limit der Worker messen und anheben. Export und Löschfristen für das letzte Mitglied einer Firma festlegen.
3. **Kundenfreigaben** entscheiden. Der Knopf ist entfernt, die Admin-API und die öffentliche Ansicht existieren weiter. Eine aggregierte Abfrage ergab beim Check null aktive Links. Vor Stilllegung auch externe Integrationen prüfen.
4. **Große Bestände** im Archiv serverseitig nach Objekt und Datum filtern. Der Browser lädt heute alle Seiten in 200er-Blöcken. Die Warteschlange zusätzlich gegen doppelte Übertragung aus mehreren Tabs testen.
5. **Wartbarkeit** verbessern. worker/mcp-tools.ts umfasst über 4.300 Zeilen. Zuerst Prüfungen, Katalog und Aufgaben hinter eigenen Modulen mit unveränderten MCP-Verträgen aufteilen. Alte UI-Tests für entfernte Bedienelemente systematisch aktualisieren.

## Testumfang

Ausgangspunkt war Git-Stand aa05939. Geprüft wurden ausgewählte Quelltexte, der Importpfad ab src/main.tsx, Paketmeldungen, Typprüfung, Build und lokale Tests mit Demodaten. Die Reihen 05, 13, 16, 24 und 31 verwiesen anfangs auf entfernte oder verschobene Bedienelemente. Sie prüfen nun die aktuellen Abläufe und die weiterhin vorhandenen Schnittstellen.

- npm run check ergab 616 bestandene Tests und vier offene Fälle der Texteingabe.
- Über mehrere Läufe bestanden die Browser- und API-Reihen 05, 07, 08, 11, 13, 15, 16, 24, 30, 31, 36, 37 und 40. Für eine lokale Wiederholung in einer isolierten Testumgebung mit leerer lokaler D1 dient der folgende Befehl. Der Testlauf setzt lokale Demodaten zurück.

~~~sh
npm run e2e -- --serve 05 07 08 11 13 15 16 24 30 31 36 37 40
~~~

Die übrigen historischen Browserreihen, reale Fremdgeräte, Lasttests, Backups, Cloud-Kontorechte und ein unabhängiger Penetrationstest waren nicht Teil dieses Checks. Die Bewertung ist keine Sicherheitszertifizierung.
