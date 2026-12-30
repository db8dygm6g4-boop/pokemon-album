#!/usr/bin/env python3
"""Server voor het kaartalbum: toont de app en bewaart de collectie in SQLite.

Luistert alleen op 127.0.0.1, zodat alleen de Cloudflare Tunnel op deze machine erbij kan.
Elk verzoek moet bovendien een geldig bewijs van Cloudflare Access hebben. Ontbreekt de
instelling daarvoor, dan weigert de server alles.
"""
import json
import os
import re
import sqlite3
import sys
import time
import uuid
from contextlib import closing
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

import jwt

MAX_BODY = 5_000_000
VARIANTS = {'normal', 'reverse', 'holo', 'firstEdition', 'wPromo'}
# Alleen deze bestanden zijn op te vragen, dus niet de server zelf of verborgen bestanden.
PUBLIC = re.compile(r'/(?:[\w-]+\.(?:html|css|js|webmanifest|png|bin))?')

SCHEMA = '''
CREATE TABLE IF NOT EXISTS meta (name TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS cards (
  key TEXT PRIMARY KEY, card_id TEXT NOT NULL, set_id TEXT NOT NULL, variant TEXT NOT NULL,
  count INTEGER NOT NULL, updated_at INTEGER NOT NULL, seq INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS history (date TEXT PRIMARY KEY, data TEXT NOT NULL, seq INTEGER NOT NULL);
'''


class BadRequest(Exception):
    pass


def is_int(value, low, high):
    return isinstance(value, int) and not isinstance(value, bool) and low <= value <= high


def is_amount(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and 0 <= value < 1e12


def is_text(value):
    return isinstance(value, str) and 0 < len(value) < 60


def check_card(card):
    if not (isinstance(card, dict) and is_text(card.get('cardId')) and is_text(card.get('setId'))
            and is_text(card.get('variant')) and card['variant'] in VARIANTS and is_int(card.get('count'), 0, 99)
            and is_int(card.get('updatedAt'), 0, 10**14)):
        raise BadRequest('Ongeldige kaart')


def check_day(day):
    if not (isinstance(day, dict) and isinstance(day.get('date'), str)
            and re.fullmatch(r'\d{4}-\d\d-\d\d', day['date'], re.ASCII)
            and is_amount(day.get('total')) and is_int(day.get('cards'), 0, 10**7)
            and isinstance(day.get('prices'), dict)
            and all(len(k) < 80 and is_amount(v) for k, v in day['prices'].items())):
        raise BadRequest('Ongeldige dagwaarde')


class Store:
    def __init__(self, path):
        self.path = path
        with closing(self.connect()) as db, db:
            db.executescript(SCHEMA)
            db.execute("INSERT OR IGNORE INTO meta VALUES ('id', ?)", (uuid.uuid4().hex,))

    def connect(self):
        return sqlite3.connect(self.path, timeout=10, isolation_level=None)

    def sync(self, data):
        """Verwerkt de wijzigingen van een toestel en geeft terug wat dat toestel nog niet heeft.

        Per kaart en variant wint de laatste wijziging. Elke bewaarde wijziging krijgt een
        volgnummer (seq), zodat een toestel daarna alleen om nieuwere wijzigingen vraagt.
        """
        if not isinstance(data, dict):
            raise BadRequest('Ongeldig verzoek')
        cards, history, since = data.get('cards', []), data.get('history', []), data.get('since', 0)
        if not (isinstance(cards, list) and isinstance(history, list) and is_int(since, 0, 2**53)):
            raise BadRequest('Ongeldig verzoek')
        for card in cards:
            check_card(card)
        for day in history:
            check_day(day)

        with closing(self.connect()) as db:
            db.execute('BEGIN IMMEDIATE')
            try:
                store_id = db.execute("SELECT value FROM meta WHERE name = 'id'").fetchone()[0]
                if data.get('store') != store_id:
                    since = 0  # nieuw toestel, of een andere database: alles teruggeven
                seq = db.execute('SELECT MAX(COALESCE((SELECT MAX(seq) FROM cards), 0), '
                                 'COALESCE((SELECT MAX(seq) FROM history), 0))').fetchone()[0]
                refused = set()
                for c in cards:
                    key = f"{c['cardId']}|{c['variant']}"
                    changed = db.execute(
                        'INSERT INTO cards VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET '
                        'set_id = excluded.set_id, count = excluded.count, updated_at = excluded.updated_at, seq = excluded.seq '
                        'WHERE excluded.updated_at > cards.updated_at',
                        (key, c['cardId'], c['setId'], c['variant'], c['count'], c['updatedAt'], seq + 1)).rowcount
                    if changed:
                        seq += 1
                    else:
                        refused.add(key)
                for day in history:
                    seq += 1
                    clean = {name: day[name] for name in ('date', 'total', 'cards', 'prices')}
                    db.execute('INSERT OR REPLACE INTO history VALUES (?, ?, ?)', (day['date'], json.dumps(clean), seq))
                rows = db.execute('SELECT key, card_id, set_id, variant, count, updated_at, seq FROM cards').fetchall()
                days = db.execute('SELECT data FROM history WHERE seq > ? ORDER BY date', (since,)).fetchall()
                db.execute('COMMIT')
            except BaseException:
                db.execute('ROLLBACK')
                raise
        return {
            'store': store_id, 'seq': seq,
            'cards': [dict(zip(('key', 'cardId', 'setId', 'variant', 'count', 'updatedAt'), r)) for r in rows
                      if r[6] > since or r[0] in refused],
            'history': [json.loads(d[0]) for d in days],
        }


class Access:
    """Controleert het bewijs dat Cloudflare Access na het inloggen aan elk verzoek toevoegt."""

    def __init__(self, team, audience, email):
        self.ready = bool(team and audience and email)
        self.issuer, self.audience, self.email = f'https://{team}', audience, (email or '').lower()
        self.keys = jwt.PyJWKClient(f'{self.issuer}/cdn-cgi/access/certs', headers={'User-Agent': 'kaartalbum'}) if self.ready else None

    def allows(self, token):
        if not self.ready or not token:
            return False
        try:
            key = self.keys.get_signing_key_from_jwt(token).key
            claims = jwt.decode(token, key, algorithms=['RS256'], audience=self.audience, issuer=self.issuer,
                                options={'require': ['exp', 'iat', 'aud', 'iss']})
        except jwt.PyJWTError as error:
            print('Toegang geweigerd:', error, file=sys.stderr)
            return False
        return str(claims.get('email', '')).lower() == self.email


def make_handler(app_dir, store, access):
    class Handler(SimpleHTTPRequestHandler):
        timeout = 30

        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=app_dir, **kwargs)

        extensions_map = {**SimpleHTTPRequestHandler.extensions_map, '.js': 'text/javascript; charset=utf-8',
                          '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8',
                          '.webmanifest': 'application/manifest+json', '.bin': 'application/octet-stream'}

        def end_headers(self):
            # Cloudflare mag niets bewaren, anders krijgt een toestel na een update nog uren oude bestanden.
            self.send_header('Cache-Control', 'private, no-cache')
            self.send_header('X-Content-Type-Options', 'nosniff')
            self.send_header('X-Frame-Options', 'DENY')
            self.send_header('Referrer-Policy', 'same-origin')
            super().end_headers()

        def reply(self, status, data):
            body = json.dumps(data).encode()
            self.send_response(status)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def allowed(self):
            if access.allows(self.headers.get('Cf-Access-Jwt-Assertion')):
                return True
            self.close_connection = True
            self.reply(403, {'error': 'Geen toegang'})
            return False

        def do_GET(self):
            if not self.allowed():
                return
            path = self.path.split('?', 1)[0]
            if path == '/api/login':  # na het inloggen terug naar de app
                self.send_response(303)
                self.send_header('Location', '/')
                self.send_header('Content-Length', '0')
                self.end_headers()
            elif PUBLIC.fullmatch(path):
                super().do_GET()
            else:
                self.reply(404, {'error': 'Niet gevonden'})

        def do_HEAD(self):
            self.send_error(405)

        def do_POST(self):
            if not self.allowed():
                return
            self.close_connection = True
            if self.path != '/api/sync':
                return self.reply(404, {'error': 'Niet gevonden'})
            # Een andere website kan dit type niet sturen zonder toestemming, en die geeft deze server nooit.
            if self.headers.get('Content-Type', '').split(';')[0] != 'application/json':
                return self.reply(415, {'error': 'Alleen JSON'})
            length = self.headers.get('Content-Length', '')
            if not re.fullmatch('[0-9]{1,9}', length) or int(length) > MAX_BODY:
                return self.reply(413, {'error': 'Te groot of zonder lengte'})
            try:
                data = json.loads(self.rfile.read(int(length)))
            except (ValueError, RecursionError):
                return self.reply(400, {'error': 'Geen geldige JSON'})
            try:
                self.reply(200, store.sync(data))
            except BadRequest as error:
                self.reply(400, {'error': str(error)})
            except sqlite3.Error as error:
                print('Databasefout:', error, file=sys.stderr)
                self.reply(500, {'error': 'Opslaan mislukt'})

        def log_message(self, format, *args):
            pass  # geen lijst bijhouden van wie wat opvraagt

    return Handler


def main():
    env = os.environ.get
    here = os.path.dirname(os.path.abspath(__file__))
    access = Access(env('ACCESS_TEAM'), env('ACCESS_AUD'), env('ACCESS_EMAIL'))
    if not access.ready:
        print('Cloudflare Access is nog niet ingesteld: alle verzoeken worden geweigerd.', file=sys.stderr)
    store = Store(env('DB_PATH', os.path.join(here, 'kaartalbum.db')))
    server = ThreadingHTTPServer(('127.0.0.1', int(env('PORT', '8000'))), make_handler(env('APP_DIR', os.path.dirname(here)), store, access))
    server.daemon_threads = True
    server.serve_forever()


if __name__ == '__main__':
    main()
