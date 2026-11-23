#!/bin/sh
set -eu
exec "$(dirname "$0")/../docker/postgres/init-multiple-dbs.sh" "$@"
