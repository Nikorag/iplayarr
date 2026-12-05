# Two variants of the image are built from this file, chosen with --build-arg VARIANT=...
#   standard (default)  no Redis. Data is in SQLite/Postgres and the cache is held in memory.
#   redis               also bundles redis-server, which is run inside the container as the cache, and
#                       lets installs from before the database move import their old dump.rdb on first start.
ARG VARIANT=standard

FROM redis:alpine AS redis

# Everything both variants share
FROM node:24-alpine3.24 AS base

RUN apk --update add \
    ffmpeg \
    openssl \
    perl-mojolicious \
    perl-lwp-protocol-https \
    perl-xml-simple \
    perl-xml-libxml \
    su-exec \
    make \
    build-base \
    atomicparsley --repository http://dl-3.alpinelinux.org/alpine/edge/testing/ --allow-untrusted

# Symlink AtomicParsley
RUN ln -s `which atomicparsley` /usr/local/bin/AtomicParsley

RUN mkdir -p /data/output /data/config /config /data /node-persist /app /logs

WORKDIR /iplayer

ENV GET_IPLAYER_VERSION=3.37

RUN wget -qO- https://github.com/get-iplayer/get_iplayer/archive/v${GET_IPLAYER_VERSION}.tar.gz | tar -xvz -C /tmp && \
    mv /tmp/get_iplayer-${GET_IPLAYER_VERSION}/get_iplayer . && \
    rm -rf /tmp/* && \
    chmod +x ./get_iplayer

ENV GET_IPLAYER_EXEC=/iplayer/get_iplayer
ENV STORAGE_LOCATION=/node-persist
ENV CACHE_LOCATION=/data
# SQLite database lives in the /config volume (same place the old bundled Redis kept its dump.rdb).
# Set DATABASE_URL to a postgres:// connection string to use Postgres instead.
ENV SQLITE_PATH=/config/iplayarr.db
# Where a pre-database install kept its dump.rdb (only the redis variant can import it)
ENV REDIS_DATA_DIR=/config

WORKDIR /ytdlp

RUN apk add --no-cache python3 py3-pip
RUN wget -q https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp
RUN chmod +x ./yt-dlp

ENV YTDLP_EXEC=/ytdlp/yt-dlp

# Install iplayarr
WORKDIR /app

COPY package*.json ./

RUN npm install --no-audit --no-fund
COPY . .
RUN npm run build

# The Nuxt build is self-contained, but only bundles the files it can statically trace. Native modules are
# copied over from the install above so that platforms without prebuilt binaries still get the compiled ones.
RUN for module in better-sqlite3 bcrypt; do \
        rm -rf .output/server/node_modules/$module && cp -a node_modules/$module .output/server/node_modules/$module; \
    done

# Only the build output, database migrations and start script are needed at runtime
RUN rm -rf node_modules .nuxt app server tests

ENV LOG_DIR=/logs

FROM base AS variant-standard
ENV IPLAYARR_VARIANT=standard

FROM base AS variant-redis
COPY --from=redis /usr/local/bin/redis-server /redis/redis-server
RUN chmod +x /redis/redis-server
ENV IPLAYARR_VARIANT=redis
ENV REDIS_SERVER_BIN=/redis/redis-server

FROM variant-${VARIANT}
ARG VARIANT
LABEL io.iplayarr.variant="${VARIANT}"

ENTRYPOINT [ "./docker_entry.sh" ]
CMD ["npm", "run", "start"]
