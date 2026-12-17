# Türwartung im Prüfkompass

Neue Mitarbeitende erhalten unter „Einstellungen → Team“ eine Einladung. Die öffentliche Registrierung und das Anlegen zusätzlicher Firmen sind im Produktivbetrieb gesperrt.

## Vorbereiten

1. Im Objekt unter „Grundrisse“ die richtige Gebäudeebene wählen. Bei mehrseitigen PDFs die gewünschte Seite auswählen, Vorschau prüfen und gegebenenfalls drehen. Jede Ebene einzeln speichern.
2. Gestrichelte Vorschläge entstehen aus eindeutigen Elementcodes mit Buchstaben und Ziffern in der PDF-Textebene. Die Position bezeichnet den Text im Plan. Liegt die Tür an einer anderen Stelle, das Element manuell auswählen und auf das Türsymbol tippen. Bei Scans oder reinen Raumzahlen von Hand setzen. Bestehende Marker bleiben erhalten.
3. Über den MCP-Connector „Führe mich durch den Rundgang im Haupthaus und zeige mir die Laufkarte“ sagen. Alternativ im Rundgang „Tour mit Plan und Laufkarte“ öffnen. Für eine reine Türwartung „Nur Türen“ auswählen oder in MCP bei jedem `tour`-Aufruf `doorsOnly: true` verwenden. Separate Feststellanlagen und Antriebe bleiben im vollständigen Rundgang. In der Tour das Gebäude vorab online laden oder aktualisieren. Kontrollieren, ob alle benötigten Grundrisse angezeigt werden. Das Offline-Paket liegt in diesem Browserprofil. Auf einem zugeordneten Gerät mit Displaysperre arbeiten und das Gebäude nach dem Einsatz aus dem Offline-Modus entfernen.
4. Über „Laufkarte / PDF“ die Druckansicht als PDF speichern oder ausdrucken. Die Nummer im Kreis ist die Station auf der Laufkarte. Für das Gespräch den daneben angegebenen Elementcode verwenden. Die Laufkarte dient der Orientierung. Das unterschriebene Prüfprotokoll entsteht im bisherigen Berichtsablauf.

## Mit Verbindung

„Tür BS-12. Punkt vier, Schließer zieht nicht zu. Die übrigen Punkte sind geprüft und in Ordnung.“

Der Client verwendet `tour` für die nächste Station und `inspect` für die Prüfung. Mit `detail: true` erhält er die nummerierte Checkliste. Liegt eine Position vor, enthält die Antwort die Planreferenz und die Bildkoordinaten zwischen 0 und 1. Das Planbild lässt sich bei Bedarf mit `get_photo` und der Planreferenz als `ref` abrufen. Für das Gespräch reicht normalerweise der Elementcode. Das spart Bildübertragungen.

Die KI soll bei fehlenden Angaben nachfragen. Ein übersprungenes Element bleibt offen. Die prüfende Person kontrolliert Ergebnisse und unterschreibt in der App. Die Sprachfunktion hängt vom verwendeten MCP-Client ab.

## Ohne Verbindung

In der vorbereiteten Tour einen Marker oder eine Listenzeile antippen und „Manuell prüfen“ wählen. „Mängel schalten“ öffnet die kurze Liste. Ein Schalter setzt einen Mangel. Ausschalten öffnet den Punkt wieder. Über die normale Checkliste lassen sich Schwere, Maßnahme, Fotos und Abweichungen ergänzen. Nur nach Prüfung „Alles andere in Ordnung“ wählen. Fehlende Stammdaten beantworten und die Prüfung abschließen.

Die App speichert die Eingaben auf dem Gerät. Sie nimmt offline kein Audio auf. Die Warteschlange überträgt abgeschlossene Prüfungen bei aktiver App und wiederhergestellter Verbindung. Vor dem Wechsel zurück zu MCP die Warteschlange und „Übertragungen prüfen“ kontrollieren. Danach den Stand über `tour` neu abfragen. Keine Tür parallel in beiden Wegen bearbeiten. Vor einem neuen Einsatz das Paket aktualisieren.

Bei vorübergehendem Ausfall des Servers versucht die geöffnete App nach 15 Sekunden erneut, Prüfungen zu übertragen. Die Wartezeit steigt bis auf fünf Minuten.

## Abschluss

Nach der letzten Station liefert MCP die Links zur Unterschrift und zur Angebotsliste des Objekts. Auch andere unterschriftsbereite Prüfungen dieses Objekts können in der Auswahl stehen. Die Auswahl vor der Unterschrift prüfen.

Bei einer vollständig erfolgreichen Sammelunterschrift für ein Objekt erstellt die App automatisch einen PDF-Bericht. Die Seite geöffnet lassen, bis „Im Archiv gespeichert“ erscheint. Bei einem Speicherfehler das PDF herunterladen und die Archivierung wiederholen. Bei mehreren Objekten oder Teilabschlüssen die Berichte einzeln erstellen. Die Angebotsliste umfasst die offenen Mängel des Objekts.

## Grenzen

Die Tour folgt den Etagen. Bei aufeinanderfolgenden Markierungen auf einem Plan verkürzt sie die geschätzte Luftlinie ab der ersten Station. Stationen ohne Position behalten ihren Platz. Sie berechnet keine Wege durch Räume. Bei fehlendem Planbild bleibt die Liste verfügbar. Der Ausdruck hängt vom Druckdialog des Geräts ab. Vor dem ersten Außeneinsatz auf dem Zielgerät im Flugmodus testen, ob die App nach erneutem Öffnen den Plan und alle Checklisten zeigt.
