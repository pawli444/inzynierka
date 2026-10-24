#!/bin/sh
set -eu

cd "$(dirname "$0")/.."

if ! command -v openssl >/dev/null 2>&1; then
  echo "OpenSSL is required to generate local secrets." >&2
  exit 1
fi

if [ ! -f .env ]; then
  cp .env.example .env
fi

umask 077
touch .env
for key in POSTGRES_PASSWORD REDIS_PASSWORD JWT_SECRET SERVICE_TOKEN; do
  current_value="$(sed -n "s/^${key}=//p" .env | head -n 1)"
  if [ -z "$current_value" ]; then
    secret="$(openssl rand -hex 32)"
    tmp_file="$(mktemp)"
    awk -v key="$key" -v value="$secret" '
      BEGIN { replaced = 0 }
      index($0, key "=") == 1 {
        if (replaced == 0) print key "=" value
        replaced = 1
        next
      }
      { print }
      END {
        if (replaced == 0) print key "=" value
      }
    ' .env > "$tmp_file"
    chmod 600 "$tmp_file"
    mv "$tmp_file" .env
    unset secret
  fi
done

chmod 600 .env
echo "Local secrets are ready in .env (values were not printed)."
