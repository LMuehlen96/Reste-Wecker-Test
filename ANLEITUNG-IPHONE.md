# Reste-Wecker auf dem iPhone

Dieser Ordner ist die fertige iPhone-Web-App. Damit das iPhone sie als App installieren kann,
muss der Ordner über eine HTTPS-Adresse erreichbar sein. Direkt aus OneDrive oder der Dateien-App
lässt sie sich nicht starten, weil iOS dort kein JavaScript bzw. keine Service Worker ausführt.

1. Den Inhalt dieses Ordners auf einen HTTPS-Webspace laden (z. B. GitHub Pages).
2. Die Adresse auf dem iPhone in **Safari** öffnen.
3. Teilen-Symbol → **Zum Home-Bildschirm** → Hinzufügen.
4. Die App über das neue Symbol starten. Sie läuft dann im Vollbild und auch offline,
   einschließlich der Texterkennung.

Hinweise
- Die Daten liegen nur auf diesem iPhone, in der App vom Home-Bildschirm (getrennt von Safari).
  Regelmäßig unter Bilanz → Einstellungen → „Sicherung kopieren“ sichern.
- Erinnerungen erscheinen beim Öffnen im Reiter „Heute“; die App sendet keine Push-Nachrichten.
  Für eine tägliche Erinnerung: Kurzbefehle-App → Automation → Tageszeit (z. B. 18:00) → Aktion „Mitteilung anzeigen“ mit dem Text „Reste-Wecker prüfen“.
- Nach Änderungen am Code: `node build/build-pwa.js` erzeugt diesen Ordner neu.
