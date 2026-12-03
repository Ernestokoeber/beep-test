# Produktion auf Vercel und Neon

## 1. Projekt importieren

Das GitHub-Repository `Ernestokoeber/beep-test` in Vercel als neues Projekt importieren. Das Framework-Preset kann auf „Other“ bleiben; Build- und Output-Verzeichnis bleiben leer.

## 2. PostgreSQL verbinden

Im Vercel Marketplace eine Neon-PostgreSQL-Datenbank mit dem Projekt verbinden. Anschließend `schema.sql` einmal in der Neon SQL Console ausführen. Danach die versionierten, ausschließlich additiven Migrationen mit `npm run db:migrate` anwenden. Falls die Integration keinen Wert namens `DATABASE_URL` anlegt, den gepoolten Neon-Connection-String unter diesem Namen als Vercel-Umgebungsvariable hinterlegen.

Vor jeder Migration ist eine überprüfte Sicherung erforderlich. `npm run db:migrate` verwendet eine PostgreSQL-Advisory-Lock, führt jede Datei aus `migrations/` höchstens einmal aus und protokolliert die Version in `schema_migrations`.

Der Rückweg wird ausschließlich auf einer wiederhergestellten Datenbankkopie geprüft:

```bash
ALLOW_DESTRUCTIVE_MIGRATION_ROLLBACK=yes npm run db:migrate:down
```

Dieser Befehl ist destruktiv und darf nicht gegen die produktive Datenbank ausgeführt werden.

## 3. Geschützte Umgebungsvariablen

Für Production, Preview und Development setzen:

| Variable | Bedeutung |
|---|---|
| `DATABASE_URL` | gepoolte PostgreSQL-Verbindung mit geprüfter TLS-Serveridentität; für Migrationen direkte Verbindung verwenden |
| `DATABASE_CA_CERT` | optionales PEM-Zertifikat einer eigenen vertrauenswürdigen CA |
| `JWT_SECRET` | mindestens 48 zufällige Bytes, z. B. `openssl rand -base64 48` |
| `GEMINI_API_KEY` | serverseitiger Google-Gemini-Schlüssel |
| `BOOTSTRAP_ADMIN_EMAIL` | E-Mail des reservierten ersten TSV-Administrators |
| `BOOTSTRAP_ADMIN_SECRET` | mindestens 32 zufällige Zeichen, getrennt vom Trainer-Einladungscode; nur zum Anlegen des ersten Admins |
| `REGISTRATION_INVITE_CODE` | privater Einladungscode für weitere Trainer |
| `TEAM_NAME` | `TSV Lindau Basketball` |
| `TEAM_SLUG` | `tsv-lindau-basketball` |
| `TSV_WEBSITE_API_URL` | vorhandener TSV-Worker für Spielplan und Kalender |
| `ATLAS_API_URL` | Basis-URL der separaten Project-Atlas-Plattform |
| `ATLAS_API_TOKEN` | optionales Bearer-Token für Atlas; aktuell nur als Reserve |
| `ATLAS_WEBHOOK_SECRET` | mindestens 32 zufällige Zeichen für signierte Atlas-Pushes |
| `ATLAS_ACCESS_CLIENT_ID` | Cloudflare-Access-Service-Token-ID für Atlas |
| `ATLAS_ACCESS_CLIENT_SECRET` | Cloudflare-Access-Service-Token-Secret für Atlas |
| `ATLAS_IDENTITY_EMAIL` | Identitätsheader für lokale/direkte Atlas-Tests; hinter Cloudflare Access nicht erforderlich |
| `PUBLIC_APP_URL` | kanonische PWA-Adresse für QR-Codes, z. B. `https://coach.tsv-lindau.de` |
| `CRON_SECRET` | zufälliges Geheimnis für den Vercel-Scheduler der Individual-Erinnerungen |
| `VAPID_SUBJECT` | Kontakt-URI für Web-Push, z. B. `mailto:admin@example.org` |
| `VAPID_PUBLIC_KEY` | öffentlicher VAPID-Schlüssel für die PWA |
| `VAPID_PRIVATE_KEY` | ausschließlich serverseitiger privater VAPID-Schlüssel |

Geheimnisse niemals in Git committen. Nach Änderungen an Variablen neu deployen.

VAPID-Schlüssel einmalig lokal mit `npx web-push generate-vapid-keys` erzeugen. Der Scheduler läuft alle 15 Minuten. Alle Fälligkeiten werden in `Europe/Berlin` berechnet; ohne Push-Berechtigung oder VAPID-Konfiguration bleiben Dashboard-Erinnerungen aktiv.

## 4. Erstes Konto und Rollen

Für eine neue, leere Datenbank `BOOTSTRAP_ADMIN_SECRET` mit mindestens 32 zufälligen Zeichen setzen. Das erste Konto benötigt die in `BOOTSTRAP_ADMIN_EMAIL` hinterlegte Adresse und dieses Geheimnis im Feld „Einladungscode“. Anschließend `BOOTSTRAP_ADMIN_SECRET` entfernen. Bei bestehenden Konten wird kein neues Bootstrap-Geheimnis benötigt. Weitere Trainer registrieren sich mit dem Einladungscode; Rollen werden danach unter „Konto & Sync“ verwaltet.

## 5. Eigene Adresse

Im Vercel-Projekt unter „Domains“ `coach.tsv-lindau.de` hinzufügen. Beim DNS-Anbieter der Domain den von Vercel angezeigten CNAME-Eintrag setzen und die Prüfung abwarten. Erst wenn Vercel die Domain als gültig markiert, den Link auf der TSV-Webseite von der Übergangsadresse auf `https://coach.tsv-lindau.de` umstellen.

## 6. KI-Betrieb und kontrollierte Abnahme

- KI-Modell: `gemini-3.8-flash`
- Pflichtvariable: `GEMINI_API_KEY`
- Schnellprüfung: `npm run test:ai`
- Limits: Saisonplanung 60 Trainingstermine pro Nutzer und Stunde; alle übrigen KI-Aktionen 30 Anfragen pro Nutzer und Stunde

CourtHub meldet KI-Probleme mit einem stabilen Code und einer `requestId`. Die
wichtigsten Codes sind:

| Code | Bedeutung | Erneuter Versuch |
|---|---|---|
| `AI_TIMEOUT` | Gemini wurde vor dem Vercel-Limit kontrolliert abgebrochen | ja |
| `AI_RATE_LIMIT` | CourtHub- oder Provider-Limit erreicht | später |
| `AI_PROVIDER` | Gemini vorübergehend nicht erreichbar | ja |
| `AI_EMPTY_RESPONSE` | keine verwertbare Kandidatenantwort | ja |
| `AI_TRUNCATED_RESPONSE` | Antwort wurde unvollständig beendet | ja |
| `AI_INVALID_RESPONSE` | JSON, Schema oder Inhalt ist ungültig | nach Prüfung der Eingabe |
| `AI_PROVIDER_REQUEST` | Gemini hat die strukturierte Anfrage abgelehnt | nein; Request-ID prüfen |
| `AI_PROVIDER_AUTH` | Gemini-Schlüssel oder Berechtigung ist ungültig | nein; Konfiguration prüfen |
| `AI_MODEL_UNAVAILABLE` | das konfigurierte Gemini-Modell ist nicht erreichbar | nein; Modellkonfiguration prüfen |
| `AI_INPUT_INVALID` | CourtHub hat unvollständige/zu große Eingaben abgewiesen | nein, Eingabe korrigieren |
| `AI_NOT_CONFIGURED` | `GEMINI_API_KEY` fehlt | nein, Vercel-Konfiguration korrigieren |

Bei einer Fehlermeldung die angezeigte `requestId` kopieren und in Vercel unter
„Logs“ danach suchen. Logs dürfen keine vollständigen Prompts, PDF-Inhalte,
Provider-Rohantworten oder Schlüssel enthalten.

Die Produktionsabnahme erfolgt bewusst mit kleinen Datenmengen in dieser
Reihenfolge:

1. Trainingszusammenfassung erzeugen
2. Taktikerklärung im aktuellen Quick Editor erzeugen
3. kleines PDF importieren und die Schutzvorschau prüfen
4. zwei Saisonwochen planen und eine Fortsetzung nach Neuladen prüfen
5. erst danach eine vollständige Saison planen

## 7. Allgemeine Abnahme

```bash
npm ci
npm run check
```

Danach in einem privaten Browserfenster prüfen:

1. reserviertes Admin-Konto registrieren und anmelden
2. vorhandene lokale Trainingsdaten synchronisieren
3. zweites Konto mit Einladungscode anlegen und Rolle ändern
4. die KI-Abnahme aus Abschnitt 6 in der dort beschriebenen Reihenfolge durchführen
5. TSV-Spielplan synchronisieren und ein Atlas-Paket importieren
6. QR-Code erzeugen, auf einem zweiten Gerät einchecken und Meldung übernehmen
7. Offline-Modus sowie PWA-Installation auf iOS/Android prüfen

## Project Atlas verbinden

Die App erwartet unter `ATLAS_API_URL` den Dienst aus `Ernestokoeber/basketball-ai` und lädt die echte, verifizierbare Spielauswertung über:

```text
GET /api/v1/games/{gameId}/analysis
```

Der derzeitige Vertrag lautet `game-analysis-overview.v1`. Er enthält `latest_job_id`, Scoreboard, Qualitätsbericht, verifizierte Team- und Spielerstatistiken, Review-Zahlen sowie die Event-Timeline. Die Coaching-App übernimmt nur diese geprüften Werte und leitet daraus Trainingsschwerpunkte ab. Offene Review-Events fließen laut Atlas-Vertrag nicht in den Boxscore ein.

In Produktion schützt Cloudflare Access die Atlas-API. Dafür werden `ATLAS_ACCESS_CLIENT_ID` und `ATLAS_ACCESS_CLIENT_SECRET` ausschließlich serverseitig gesetzt. `ATLAS_IDENTITY_EMAIL` ist nur für einen direkt gestarteten lokalen Atlas-Dienst vorgesehen. Niemals Access-Secrets in Browsercode oder Workspace-Daten speichern.

Für die Spielerzuordnung wird im Spielerprofil entweder die exakte `entity_id` aus Atlas oder die Trikotnummer hinterlegt. Die App erkennt zusätzlich die Formen `#11` und `player-11` und übernimmt PTS, FG, FT, REB, AST, STL, BLK, TO und Fouls automatisch in den Spiel-Boxscore.

Bei einer bestehenden Datenbank `schema.sql` erneut ausführen. Alle Befehle sind idempotent; dadurch werden die neuen Tabellen `checkin_links` und `checkin_submissions` ergänzt, ohne Workspace-Daten zu löschen.

Atlas kann alternativ zum Abruf ein freigegebenes Paket an `POST /api/games/atlas-webhook` senden. Das Geheimnis kommt als `X-Atlas-Webhook-Secret` oder Bearer-Token. Die Antwort ist ein Import-Receipt mit Checksumme und neuer Workspace-Version; wiederholte Pakete werden idempotent als `already-imported` bestätigt. Dafür wird zusätzlich `atlas_import_receipts` angelegt.

## Sicherheitsänderung vom 3. Dezember 2026

Vor Übernahme des Security-PRs die additive Migration
`migrations/20261203_0001_auth_rate_limit.sql` auf einer Datenbankkopie prüfen, eine
Sicherung verifizieren und anschließend auf der direkten Produktionsverbindung
ausführen. Erst danach den neuen Code deployen. Die Migration ergänzt die
Anmeldeversuchsbegrenzung und `checkin_submissions.submitted_by`; bestehende
Spieler-, Trainings- und Workspace-Daten werden nicht gelöscht oder überschrieben.

- Login: zehn Versuche pro normalisierter E-Mail-Adresse in 15 Minuten, gemeinsam
  über alle Serverinstanzen. Auch unbekannte Adressen erhalten identische Limits.
- QR-Check-in: Anmeldung über das persönliche, eingeladene Spielerkonto nötig;
  nur das zugeordnete aktive Kaderprofil kann gemeldet werden. Alte Meldungen ohne
  Kontozuordnung werden nicht mehr angeboten. Trainer können Anwesenheit weiterhin
  manuell erfassen. Der QR-Code bleibt mit bestehender Spieleranmeldung nutzbar.
- Push: nur Browserdienste von Google, Mozilla, Apple und Microsoft; alte fremde
  Ziele werden vor Versand deaktiviert. Logout meldet das Gerät lokal ab und
  versucht die serverseitige Deaktivierung mit der bisherigen Sitzung. Meldungen
  enthalten keine persönlichen Fokus-Titel oder Coaching-Hinweise. Details bleiben
  im angemeldeten Konto. Auch zwischengespeicherte alte Push-Nachrichten werden vom
  neuen Service Worker ausschließlich als allgemeine Erinnerung angezeigt.
- Atlas-Importe: auch bei neuen IDs/Prüfsummen gilt das gemeinsame 4-MiB-Limit des
  gesamten Workspaces. Eine Überschreitung führt zu HTTP 413 und Transaktionsrollback;
  vorhandene Daten bleiben erhalten. Bereits größere Bestände benötigen vor neuen
  Imports einen geprüften Export und bewusste Bereinigung durch den Betreiber.
- Individual-KI: maximal 30 Entwurfsaufträge je Nutzer und Stunde, sowohl manuell
  als auch im Scheduler. Ein Auftrag erzeugt höchstens zwei Gemini-Anfragen.
- Rollenänderungen sperren die Organisation innerhalb einer Transaktion und prüfen
  die aktuelle Adminberechtigung nochmals. Ein Administrator bleibt erhalten.
- `frame-ancestors` wird zusätzlich als HTTP-Antwortheader ausgeliefert; der
  Service-Worker-Cache erhält eine neue Version.

Abnahme: `npm test`. Die zusätzlichen Tests prüfen echte Handler/SQL in einer
wegwerfbaren PostgreSQL-Engine, DOM-Abläufe, den Service Worker und reale pg/TLS-
Handshakes. Produktionsabnahme zusätzlich: Migration, TLS-Verbindung zur echten
Datenbank, Antwortheader auf der eigenen Domain, QR-Check-in mit Spielerkonto und
Rollenänderungen über unabhängige PostgreSQL-Verbindungen testen.
