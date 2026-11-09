# Deployment auf sotto.iriskohlweiss.com

Server: Hetzner Cloud `46.225.126.167` (ssh hetzner2), gemeinsam mit der Iris-Website

## Voraussetzungen

- Docker + Docker Compose auf dem Server (vorhanden)
- DNS A-Record für `sotto.iriskohlweiss.com` → `46.225.126.167`

## 1. DNS einrichten

Bei iwantmyname im DNS von `iriskohlweiss.com`:
- A-Record: `sotto` → `46.225.126.167`

## 2. Repo auf den Server klonen

```bash
ssh hetzner2
cd /opt
git clone https://github.com/Hacklerflow/sotto.git
cd sotto
```

## 3. Environment-Variablen

```bash
cp .env.example .env
# Dann .env editieren:
# IDENTITY_DB_PASSWORD=<starkes Passwort>
# ANSWER_DB_PASSWORD=<anderes starkes Passwort>
# ADMIN_SECRET=<Admin-Token>
```

## 4. Container starten

Die öffentliche Adresse (`ORIGIN`) wird beim Bauen fest eingebaut (Build-Argument in `docker-compose.prod.yml`); adapter-node liest sie zur Laufzeit nicht mehr. Ändert sich die Domain, muss neu gebaut werden.

```bash
docker compose -f docker-compose.prod.yml up -d --build
```

## 5. nginx konfigurieren

```bash
sudo cp deploy/nginx-sotto.conf /etc/nginx/sites-available/sotto
sudo ln -s /etc/nginx/sites-available/sotto /etc/nginx/sites-enabled/sotto
sudo nginx -t
sudo systemctl reload nginx
```

## 6. Testen

```bash
curl -I https://sotto.iriskohlweiss.com
```

HTTPS per certbot: `sudo certbot --nginx -d sotto.iriskohlweiss.com --redirect` (verlängert sich automatisch).

certbot legt dabei einen neuen `server`-Block für Port 80 an, der nur auf HTTPS umleitet. Dieser Block hat kein `access_log off` und würde jede Anfrage über http:// mit IP-Adresse, Zeit und Pfad (auch Einladungs-Token) protokollieren. Danach in `/etc/nginx/sites-available/sotto` im Port-80-Block ergänzen:

```nginx
    access_log off;
    error_log /dev/null crit;
```

und `sudo nginx -t && sudo systemctl reload nginx`.

## Updates deployen

Nur deployen, wenn keine Umfrage offen ist. Ein Neustart verliert die Antworten, die noch im Pool im Arbeitsspeicher warten, in der Regel bis zu 2 pro offener Umfrage. Sie fehlen, bis die Betroffenen die Umfrage- oder Ergebnisseite erneut öffnen; ihr Browser sendet die Antwort dann automatisch noch einmal.

```bash
cd /opt/sotto
git pull
docker compose -f docker-compose.prod.yml up -d --build
```

## Backups

```bash
# Identity-DB
docker compose -f docker-compose.prod.yml exec sotto-identity-db \
  pg_dump -U sotto sotto_identity > backup-identity-$(date +%F).sql

# Answer-DB
docker compose -f docker-compose.prod.yml exec sotto-answer-db \
  pg_dump -U sotto sotto_answer > backup-answer-$(date +%F).sql
```

Die Answer-DB nicht vollständig sichern, solange eine Umfrage offen ist: Ein solches Backup enthält deren Rohantworten, und die überdauern das Einfrieren im Backup. Während Umfragen offen sind, nur die Tabellen ohne Antworten sichern:

```bash
docker compose -f docker-compose.prod.yml exec sotto-answer-db \
  pg_dump -U sotto -t surveys -t result_snapshots -t survey_public_keys sotto_answer > backup-answer-$(date +%F).sql
```

Ältere vollständige Answer-DB-Backups nach jedem Einfrieren löschen.

## Architektur

```
hetzner2: nginx + certbot (443) → sotto-web (3100)
                                    ├── sotto-identity-db (intern)
                                    └── sotto-answer-db (intern)
```

- Kein Caddy: TLS über nginx + certbot auf hetzner2
- Datenbanken nur intern erreichbar (kein Port-Mapping nach außen)
- Web-Container nur auf localhost:3100 (kein direkter Zugriff)

## Anonymitätsmodell v2: Betriebsanforderungen

- Differential Privacy: ε pro Umfrage (2 bis 8, Standard 6), Ergebnisse mit ±-Angabe. Antworten werden im Server-Speicher gesammelt und ab 3 offenen Antworten gebündelt geschrieben; der Rest (1 bis 2) wird beim Einfrieren nur im Speicher mitgezählt, nie geschrieben. Beim Einfrieren (mind. 10 Antworten, auch die noch im Pool wartenden zählen) werden Rohantworten, benutzte Signaturen und Signing-Grants gelöscht. Die Namen der Eingeladenen sind sichtbar.
- Nur ein Server-Prozess (`sotto-web` nicht skalieren): der Pool offener Antworten liegt im Arbeitsspeicher, ein Neustart verliert offene Antworten (Clients senden beim nächsten Besuch erneut). Deshalb nur deployen, wenn keine Umfrage offen ist (siehe „Updates deployen“).
- `ADDRESS_HEADER=X-Real-IP` ist in `docker-compose.prod.yml` gesetzt und nötig, weil nginx davor sitzt.
- nginx: `access_log off` für Sotto (steht in `deploy/nginx-sotto.conf`), sonst entstehen Zeitstempel pro Request. Nach certbot auch im neu angelegten Port-80-Block ergänzen (siehe Abschnitt 6).
- Backups: Answer-DB nur ohne Antworttabellen sichern, solange eine Umfrage offen ist; ältere vollständige Backups nach jedem Einfrieren löschen (siehe „Backups“). Gelöschte Zeilen bleiben auch nach dem Einfrieren forensisch auffindbar, bis der Speicherplatz überschrieben ist.
- Der DB-User der Answer-DB braucht Rechte für `VACUUM`/`CHECKPOINT`; `POSTGRES_USER` des postgres-Images ist Superuser und hat sie.
