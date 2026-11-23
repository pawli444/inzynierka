#!/bin/sh
set -eu

database_list="${POSTGRES_MULTIPLE_DATABASES:-}"
if [ -z "$database_list" ]; then
  echo "POSTGRES_MULTIPLE_DATABASES is empty; skipping additional databases."
  exit 0
fi

for database in $(printf '%s' "$database_list" | tr ',' ' '); do
  case "$database" in
    ''|*[!a-zA-Z0-9_]*|[0-9]*)
      echo "Invalid database name: $database" >&2
      exit 1
      ;;
  esac

  if [ "$database" = "postgres" ]; then
    echo "Skipping reserved database: postgres"
    continue
  fi

  echo "Creating database: $database"
  psql --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" --set ON_ERROR_STOP=1 <<EOSQL
SELECT format('CREATE DATABASE %I', '$database')
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = '$database')
\gexec
EOSQL
done
