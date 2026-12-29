#!/bin/bash
# Installeert of vernieuwt het kaartalbum op een Debian-container. Draaien als root, vanuit de uitgepakte map.
# De collectie in /var/lib/kaartalbum en de instellingen in /etc/kaartalbum.env blijven bij vernieuwen staan.
set -euo pipefail

[ "$(id -u)" = 0 ] || { echo 'Start dit script als root.'; exit 1; }
from="$(cd "$(dirname "$0")/.." && pwd)"
for file in index.html app.js data.js sync.js cards.bin server/server.py; do
  [ -f "$from/$file" ] || { echo "Bestand ontbreekt: $file"; exit 1; }
done

apt-get update -q
apt-get install -y -q python3 python3-jwt python3-cryptography curl
id kaartalbum >/dev/null 2>&1 || useradd --system --home-dir /var/lib/kaartalbum --shell /usr/sbin/nologin kaartalbum

install -d -m 755 /opt/kaartalbum /opt/kaartalbum/app /opt/kaartalbum/server
install -m 644 "$from"/*.html "$from"/*.css "$from"/*.js "$from"/*.webmanifest "$from"/*.png "$from"/*.bin /opt/kaartalbum/app/
install -m 644 "$from/server/server.py" /opt/kaartalbum/server/

if [ ! -f /etc/kaartalbum.env ]; then
  cat > /etc/kaartalbum.env <<'EOF'
# Uit Cloudflare Zero Trust. Zolang een van deze drie leeg is, laat de server niemand toe.
# ACCESS_TEAM: bijvoorbeeld mijnteam.cloudflareaccess.com
ACCESS_TEAM=
# ACCESS_AUD: Application Audience (AUD) Tag van de toepassing
ACCESS_AUD=
# ACCESS_EMAIL: het enige e-mailadres dat erin mag
ACCESS_EMAIL=
EOF
  chmod 600 /etc/kaartalbum.env
fi

install -m 644 "$from/server/kaartalbum.service" /etc/systemd/system/
systemctl daemon-reload
systemctl enable -q kaartalbum
systemctl restart kaartalbum

for _ in 1 2 3 4 5 6 7 8 9 10; do
  code="$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8000/ || true)"
  # Zonder bewijs van Cloudflare hoort de server te weigeren.
  [ "$code" = 403 ] && { echo 'Klaar: de server draait en weigert bezoekers zonder inlog, zoals bedoeld.'; exit 0; }
  sleep 1
done
echo "Er klopt iets niet (antwoord: $code). Bekijk de melding met: journalctl -u kaartalbum -n 30"
exit 1
