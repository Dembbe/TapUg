#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CERT_DIR="$ROOT/.cert"
mkdir -p "$CERT_DIR"

if ! command -v mkcert >/dev/null 2>&1; then
  echo "mkcert is not installed. Install it first: https://github.com/FiloSottile/mkcert" >&2
  exit 1
fi

IP="${1:-}"
if [ -z "$IP" ]; then
  IP="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"
fi
if [ -z "$IP" ]; then
  IP="127.0.0.1"
fi

echo "Creating a trusted dev certificate for localhost, 127.0.0.1, ::1, $IP"
mkcert -install >/dev/null
mkcert -key-file "$CERT_DIR/dev.key" -cert-file "$CERT_DIR/dev.crt" localhost 127.0.0.1 ::1 "$IP"

cat <<EOF

Certificate created:
  $CERT_DIR/dev.crt
  $CERT_DIR/dev.key

Start TapUG with:
  TAPUG_TLS_CERT=.cert/dev.crt TAPUG_TLS_KEY=.cert/dev.key TAPUG_REQUIRE_HTTPS=1 node server.js
EOF
