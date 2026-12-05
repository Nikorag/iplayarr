#!/bin/sh
set -e

PUID=${PUID:-1000}
PGID=${PGID:-1000}
USERNAME="iplayarr"

echo "Starting container with UID:$PUID and GID:$PGID"

EXISTING_GROUP=$(getent group "$PGID" | cut -d: -f1)
if [ -z "$EXISTING_GROUP" ]; then
    GROUPNAME="$USERNAME"
    addgroup -g "$PGID" "$GROUPNAME"
else
    GROUPNAME="$EXISTING_GROUP"
fi

EXISTING_USER=$(getent passwd "$PUID" | cut -d: -f1)
if [ -z "$EXISTING_USER" ]; then
    adduser -D -u "$PUID" -G "$GROUPNAME" "$USERNAME"
    EXISTING_USER="$USERNAME"
fi

if [ -n "$STORAGE_LOCATION" ] && [ -d "$STORAGE_LOCATION" ]; then
    chown -R "${EXISTING_USER}":"${GROUPNAME}" "${STORAGE_LOCATION}" || { echo "Failed to change ownership of ${STORAGE_LOCATION} to ${PUID}:${PGID}"; exit 1; }
else
    echo "STORAGE_LOCATION is not set or does not exist"
    exit 1
fi

if [ -n "$CACHE_LOCATION" ] && [ -d "$CACHE_LOCATION" ]; then
    chown -R "${EXISTING_USER}":"${GROUPNAME}" "${CACHE_LOCATION}" || { echo "Failed to change ownership of ${CACHE_LOCATION} to ${PUID}:${PGID}"; exit 1; }
else
    echo "CACHE_LOCATION is not set or does not exist"
    exit 1
fi

# Database directory (SQLite file, and the legacy Redis dump.rdb that gets migrated on first start)
CONFIG_DIR=$(dirname "${SQLITE_PATH:-/config/iplayarr.db}")
mkdir -p "${CONFIG_DIR}"
chown -R "${EXISTING_USER}":"${GROUPNAME}" "${CONFIG_DIR}" || { echo "Failed to change ownership of ${CONFIG_DIR} to ${PUID}:${PGID}"; exit 1; }

if [ -n "$LOG_DIR" ] && [ -d "$LOG_DIR" ]; then
    chown -R "${EXISTING_USER}":"${GROUPNAME}" "${LOG_DIR}" || { echo "Failed to change ownership of ${LOG_DIR} to ${PUID}:${PGID}"; exit 1; }
else
    echo "LOG_DIR is not set or does not exist"
    exit 1
fi

# The redis variant of the image runs its own Redis as the cache, unless one is configured (REDIS_HOST) or
# it is switched off (BUNDLED_REDIS=false). It holds nothing but cache: no persistence, memory capped, and only
# reachable from inside the container. The old dump.rdb in /config is not touched by it.
if [ -n "$REDIS_SERVER_BIN" ] && [ -x "$REDIS_SERVER_BIN" ] && [ -z "$REDIS_HOST" ] && [ "${BUNDLED_REDIS:-true}" != "false" ]; then
    REDIS_CACHE_DIR=$(mktemp -d)
    chown "${EXISTING_USER}":"${GROUPNAME}" "${REDIS_CACHE_DIR}"
    echo "Starting bundled Redis cache (maxmemory ${BUNDLED_REDIS_MAXMEMORY:-256mb})"
    su-exec "$EXISTING_USER" "$REDIS_SERVER_BIN" \
        --bind 127.0.0.1 --port "${BUNDLED_REDIS_PORT:-6379}" \
        --dir "$REDIS_CACHE_DIR" --save "" --appendonly no \
        --maxmemory "${BUNDLED_REDIS_MAXMEMORY:-256mb}" --maxmemory-policy allkeys-lru \
        --daemonize yes --logfile "$REDIS_CACHE_DIR/redis.log"
    export REDIS_HOST=127.0.0.1
    export REDIS_PORT="${BUNDLED_REDIS_PORT:-6379}"
    # Tells iPlayarr this Redis is its own cache, not an old install's data to import
    export REDIS_BUNDLED=true
    unset REDIS_PASSWORD REDIS_SSL
fi

find /app -name "node_modules" -prune -o \! -user "$PUID" \! -group "$PGID" -exec chown "${EXISTING_USER}":"${GROUPNAME}" {} +
exec su-exec "$EXISTING_USER" "$@"
