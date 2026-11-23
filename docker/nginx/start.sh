#!/bin/sh
set -eu
: "${TLS_SERVER_NAME:?Set the certificate hostname}"
case "$TLS_SERVER_NAME" in
  *[!A-Za-z0-9.-]*) echo 'Invalid TLS_SERVER_NAME characters' >&2; exit 1 ;;
esac
if [ "${#TLS_SERVER_NAME}" -gt 253 ] || ! printf '%s\n' "$TLS_SERVER_NAME" | grep -Eq '^([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$'; then
  echo 'Invalid TLS_SERVER_NAME hostname' >&2
  exit 1
fi
TLS_SERVER_NAME="$(printf '%s' "$TLS_SERVER_NAME" | tr '[:upper:]' '[:lower:]')"
export TLS_SERVER_NAME
test -r /run/tls/fullchain.pem
test -r /run/tls/privkey.pem
case "${SERVE_FRONTEND:-false}" in
  true)
    test -r /opt/nutriplan/site/index.html
    cp /opt/nutriplan/frontend.conf /tmp/frontend.conf
    ;;
  false) : > /tmp/frontend.conf ;;
  *) echo 'SERVE_FRONTEND must be true or false' >&2; exit 1 ;;
esac
envsubst '${TLS_SERVER_NAME}' < /opt/nutriplan/nginx.conf.template > /tmp/nginx.conf
case "${1:-}" in
  '') exec nginx -c /tmp/nginx.conf -g 'daemon off;' ;;
  --check) exec nginx -c /tmp/nginx.conf -t ;;
  *) echo 'Unknown proxy startup option' >&2; exit 1 ;;
esac
