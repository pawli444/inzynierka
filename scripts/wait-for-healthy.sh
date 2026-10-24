#!/bin/sh
set -eu

url="${1:?Usage: wait-for-healthy.sh URL [attempts] [delay-seconds]}"
attempts="${2:-30}"
delay="${3:-2}"

count=1
while [ "$count" -le "$attempts" ]; do
  if node -e "fetch(process.argv[1]).then((response) => process.exit(response.ok ? 0 : 1)).catch(() => process.exit(1))" "$url"; then
    echo "Healthy: $url"
    exit 0
  fi
  echo "Waiting for $url ($count/$attempts)"
  sleep "$delay"
  count=$((count + 1))
done

echo "Timed out waiting for $url" >&2
exit 1
