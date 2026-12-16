# <img src="https://raw.githubusercontent.com/Nikorag/iplayarr/refs/heads/main/public/iplayarr.png" alt="Description" width="24px"> iPlayarr

iPlayarr is a companion tool for **Sonarr** and **Radarr**, making it easy to integrate **get_iplayer** for searching and downloading iPlayer content directly. It acts as both an **indexer** and a **download client**, allowing seamless automation of TV and movie downloads.

![Build Status](https://img.shields.io/github/actions/workflow/status/nikorag/iplayarr/build.yml?logo=github)
[![Coverage Status](https://coveralls.io/repos/github/Nikorag/iplayarr/badge.svg?branch=main)](https://coveralls.io/github/Nikorag/iplayarr?branch=main)

> **AI Generated Code Update**
> Since releaseing iPlayarr in 2024 I've struggled with the upkeep of the mounting issues. As such, I've been using Claude code to work through the backlog.
>
> Changes it produces are still manually tested and checked
>
> If you prefer not to use AI generated code please stick to the 0.x.x releases which are prior to this update
>
> I realise it's a polarising topic in software development, but without this, iPlayarr would be receiving no updates at all.
> Thanks
> Nikorag

## 📸 Screenshots

<p align="center">
  <img src="https://raw.githubusercontent.com/Nikorag/iplayarr/refs/heads/main/readme-media/login.png" alt="Login View" width="49%">
  <img src="https://raw.githubusercontent.com/Nikorag/iplayarr/refs/heads/main/readme-media/queue.png" alt="Queue View" width="49%">
</p>
<p align="center">
  <img src="https://raw.githubusercontent.com/Nikorag/iplayarr/refs/heads/main/readme-media/search.png" alt="Search View" width="49%">
  <img src="https://raw.githubusercontent.com/Nikorag/iplayarr/refs/heads/main/readme-media/details.png" alt="Details View" width="49%">
</p>

## 📰 News

### Live TV for Jellyfin

iPlayarr can now serve the live BBC channels to Jellyfin as an M3U tuner with an XMLTV guide, either redirecting Jellyfin to the BBC or proxying the stream through iPlayarr. See [Live TV (Jellyfin)](#live-tv-jellyfin).

### iPlayarr is now a single Nuxt application

The Express backend and the separate Vue frontend have been replaced by one [Nuxt](https://nuxt.com) application. The UI, the API (including the Newznab and SABnzbd endpoints that Sonarr and Radarr talk to) and the background tasks now run in a single process, and the frontend and API are served from the same port, `4404` by default.

What this means for you:

- **Nothing to change in Sonarr, Radarr or Prowlarr.** API URLs, API keys and the endpoints they use are unchanged.
- **You'll be logged out once.** Login sessions are handled differently, so you'll need to sign in again after upgrading.
- **Live updates use a native websocket** (`/_ws`) instead of socket.io. If you run iPlayarr behind a reverse proxy, make sure it forwards websocket connections.
- **Smaller Docker image**, as only the production build is shipped.
- **Development is simpler**: `npm install` then `npm run dev` runs everything on `http://localhost:4404`, see [Development Setup](#development-setup).

### SQLite is now the default database

iPlayarr no longer runs or needs Redis for your data. Settings, apps, synonyms, history, statistics and login sessions are stored in a **SQLite** file (`/config/iplayarr.db` in Docker), created automatically with no setup. Postgres is supported too by setting `DATABASE_URL`. Redis is now optional and only used for caching.

Upgrading from a Redis-based version imports your existing data on first start. If your old install used the Redis bundled in the container, start the `-redis` image once to do it. See [Database](#database), [Docker images](#docker-images) and [Migrating from Redis](#migrating-from-redis) for details.

## Why iPlayarr?

iPlayer offers a wide range of high-quality content, but integrating it with Sonarr and Radarr has always been tricky. iPlayarr solves this problem by:

- Acting as a Newznab-compatible indexer, making iPlayer content searchable within Sonarr/Radarr
- Presenting as a SABnzbd-compatible download client, allowing automatic downloads and post-processing
- Handling the full download lifecycle, from fetching content with get_iplayer to organizing completed files

Unlike torrents and Usenet, iPlayarr operates in a less legally ambiguous space by only downloading content that is freely available for streaming.

## Why Create iPlayarr?

This project started as an experiment: Is it possible to integrate iPlayer with Sonarr/Radarr in a clean, automated way?

Most existing solutions rely on torrents or Usenet, but I wanted something that could get media from a reliable source. iPlayarr functions like a personal DVR for iPlayer, making it easier to automate downloads without needing traditional PVR software.

## Getting Started

### Download/Installation

The simplest way to use iPlayarr is via Docker:

```bash
docker run -d --name iplayarr \
  -v ./cache:/data \
  -v ./config:/config \
  -v ./logs:/logs \
  -v /path/to/incomplete:/incomplete \
  -v /path/to/complete:/complete \
  --env-file=env-file \
  -p 4404:4404 \
  nikorag/iplayarr:latest
```

Alternatively, use the bundled Dockerfile:

```bash
docker build -t iplayarr .
docker run -d --name iplayarr \
  -v ./cache:/data \
  -v ./config:/config \
  -v ./logs:/logs \
  -v /path/to/incomplete:/incomplete \
  -v /path/to/complete:/complete \
  --env-file=env-file \
  -p 4404:4404 \
  iplayarr
```

Or use Docker Compose:

```yml
services:
    iplayarr:
        image: 'nikorag/iplayarr:latest'
        container_name: 'iplayarr'
        environment:
            - 'API_KEY=1234'
            - 'DOWNLOAD_DIR=/mnt/media/iplayarr/incomplete'
            - 'COMPLETE_DIR=/mnt/media/iplayarr/complete'
            - 'PUID=1000'
            - 'PGID=1000'
        ports:
            - '4404:4404'
        volumes:
            - '/mnt/media:/mnt/media'
            - './cache:/data'
            - './config:/config'
            - './logs:/logs'
```

You can pre-set the following environment variables, or you can set them in the Settings menu once the container is up.

| Property     | Description                              |
| ------------ | ---------------------------------------- |
| API_KEY      | Api key to secure your iplayarr instance |
| DOWNLOAD_DIR | Download directory for in progress pulls |
| COMPLETE_DIR | Directory to move completed files to     |

There's a few more optional settings too:

| Property         | Description                                                                               |
| ---------------- | ----------------------------------------------------------------------------------------- |
| ACTIVE_LIMIT     | How many downloads are allowed simultaneously, defaults to 3                              |
| REFRESH_SCHEDULE | Cron expression for when to proactively refresh schedule, defaults to hourly, on the hour |
| HIDE_DONATE      | If you don't like the Kofi donate links you can hide them                                 |
| PUID             | User ID iPlayarr runs as. Set it to the same ID as Sonarr/Radarr, see [Permissions](#permissions-and-files-left-in-the-complete-folder) |
| PGID             | Group ID iPlayarr runs as. Set it to the same ID as Sonarr/Radarr                         |
| URL_BASE         | Serve iPlayarr under a URL prefix such as `/iplayarr`, see [Reverse proxy](#running-behind-a-reverse-proxy) |
| DATABASE_URL     | Use Postgres instead of SQLite, see [Database](#database)                                 |
| REDIS_HOST       | Use Redis for caching instead of memory, see [Caching](#caching)                          |

> **Upgrading from a Redis-based version?** See [Migrating from Redis](#migrating-from-redis).

### Docker images

Two images are published for every release:

| Image                                                     | What it is                                                                                                   |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `nikorag/iplayarr:latest`, `nikorag/iplayarr:<version>`             | **The default.** No Redis inside. Data is in SQLite (or Postgres) and the cache is held in memory.         |
| `nikorag/iplayarr:latest-redis`, `nikorag/iplayarr:<version>-redis` | The same, plus a bundled Redis that is run inside the container as the cache, and that can import the `dump.rdb` of an install from before the database move. |

Both behave identically apart from Redis and can be swapped freely: they use the same volumes, settings and database. Each carries an `io.iplayarr.variant` label (`standard` or `redis`). You can still point the default image at a Redis of your own with `REDIS_HOST`, see [Caching](#caching).

In the `-redis` image the bundled Redis only ever holds cache (no persistence, capped at 256MB, reachable only from inside the container). It is not started if you set `REDIS_HOST`, or `BUNDLED_REDIS=false`; `BUNDLED_REDIS_MAXMEMORY` changes the cap.

### Usage

**Authentication**

The default details are:

| Username | Password |
| -------- | -------- |
| admin    | password |

**Sonarr and Radarr link**

> **Info:** The best way to add iPlayarr to Sonarr or Radarr is to use the "Apps" section of the web UI in iPlayarr

iPlayarr presents itself as both an indexer and a download client on port 4404. You can configure it automatically from the **Apps** page or manually as follows:

**Add iPlayarr manually as a Download Client**

1. Go to Settings > Download Clients in Sonarr/Radarr.
2. Add a new SABnzbd client with the following details:

| Property | Value              |
| -------- | ------------------ |
| Name     | iPlayarr           |
| Host     | Your_Docker_Host   |
| Port     | 4404               |
| API Key  | API_KEY from above |
| Category | iplayer            |

3. Test and save.

**Add iPlayarr manually as an Indexer**

1. Go to Settings > Indexers in Sonarr/Radarr.
2. Add a new Newznab indexer with these settings:

| Property        | Value                        |
| --------------- | ---------------------------- |
| Name            | iPlayarr                     |
| URL             | http://Your_Docker_Host:4404 |
| API Key         | API_KEY from above           |
| Download Client | iPlayarr (created above)     |

### Running behind a reverse proxy

To serve iPlayarr under a path, for example `https://example.com/iplayarr`, set **`URL_BASE`** (like Sonarr and Radarr's *URL Base*):

```yml
environment:
    - 'URL_BASE=/iplayarr'
```

iPlayarr then serves the web UI, the API (Newznab and SABnzbd endpoints) and the websocket only under that path, so the proxy should pass the path **through unchanged** (don't strip the prefix). For nginx:

```nginx
location /iplayarr/ {
    proxy_pass http://iplayarr:4404;   # no trailing slash, so /iplayarr/... is forwarded as-is
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;       # the live queue/log updates use a websocket
    proxy_set_header Connection "upgrade";
}
```

Things that include the prefix automatically once it is set:

- Sonarr/Radarr entries created from the **Apps** page get the matching indexer API path and download client *URL Base*. Entries you created by hand need the same values (`/iplayarr/api` for the indexer, `iplayarr` for the download client's URL Base).
- Live TV playlist and guide URLs, and the OIDC callback URL (`<callback host>/iplayarr/auth/oidc/callback`, so update it in your identity provider).
- The session cookie is limited to the prefix.

If your proxy strips the prefix instead, leave `URL_BASE` unset: the UI and API work, but links iPlayarr builds itself (Live TV playlists, NZB download links) won't include the prefix. If you don't use Docker, `NUXT_APP_BASE_URL` does the same thing.

### Permissions and files left in the complete folder

If downloads finish but Sonarr or Radarr can't import them (they sit in the complete folder, or "Import failed, path does not exist or is not accessible"), it is almost always one of these:

- **`PUID` and `PGID` don't match.** iPlayarr writes the finished file as the user and group in `PUID`/`PGID`. Set them to the same values Sonarr/Radarr run as (check their `PUID`/`PGID`, or `id <user>` on the host), otherwise they may not be able to read or move the file. This is especially common on **Synology** and other NAS systems, where containers run as root by default.
- **iPlayarr was added to Sonarr/Radarr by hand.** Use the **Apps** page to create the indexer and download client instead: it sets them up with the settings iPlayarr expects. Hand-made entries have caused files to be left behind on Synology.
- **Different paths in different containers.** iPlayarr reports the complete folder to Sonarr/Radarr, so that same path has to exist inside the Sonarr/Radarr container (mount the same host folder at the same container path, or add a Remote Path Mapping in Sonarr/Radarr).
- **Too many simultaneous downloads.** The default limit is 3 (`ACTIVE_LIMIT`, or *Download Limit* in Settings). A few Synology users have found that setting it to `1` stopped imports failing, then raising it again if it stays reliable. This is a workaround reported by users rather than a known fix, so treat it as something to try.

### Web Interface

To access the web frontend, visit `http://Your_Docker_Host:4404`.
From here, you can manage settings, view logs, and monitor downloads.

### Synonyms and episode numbering

**Synonyms** (in the web UI) map the name Sonarr/Radarr search for onto iPlayer's, and fix numbering that doesn't line up. Besides the **Season Offset** (iPlayer's series *n* is season *n + offset*), a synonym can have:

- **Season Rules**, for when episode numbers differ too. `S2 -> S2 +13` means iPlayer's series 2 is season 2 in Sonarr and every episode number is 13 higher (iPlayer's series 2 episode 1 is Sonarr's S02E14). Separate several rules with `;`. A rule wins over the season offset for the series it names.
- **Pinned Episodes**, to choose the numbering of single programmes: `m002d3lr -> S00E01` (the programme id is in the iPlayer address, and a pasted address works too). A pinned programme wins over everything else, and works even for programmes iPlayer gives no series or episode number.

Both apply to searches (so Sonarr finds the right episode) and to the release names iPlayarr gives. Through the API (`/json-api/synonym`) the rules can also be sent as lists: `seasonRules: [{ series, season, episodeOffset }]` and `pinnedEpisodes: [{ pid, season, episode }]`.

### Pausing downloads

On the **Queue** page, **Pause Queue** stops new downloads from starting, and the pause button on a waiting download holds just that one (it shows as *Paused* until resumed). The same works over the SABnzbd API, which Sonarr and Radarr can't send themselves:

```sh
curl 'http://localhost:4404/api?mode=pause&apikey=YOUR_API_KEY'
curl 'http://localhost:4404/api?mode=resume&apikey=YOUR_API_KEY'
# One or more downloads, by nzo_id (comma separated)
curl 'http://localhost:4404/api?mode=queue&name=pause&value=ID1,ID2&apikey=YOUR_API_KEY'
curl 'http://localhost:4404/api?mode=queue&name=resume&value=ID1&apikey=YOUR_API_KEY'
```

Downloads that have already started carry on and finish: pausing only holds what is waiting. The queue is kept in memory, so a restart clears paused items along with everything else waiting.

### Diagnostics

The **Diagnostics** page runs a set of health checks and shows what needs attention: database connectivity, whether the BBC iPlayer API is reachable, the installed `get_iplayer` version (and whether a newer release exists), `yt-dlp` and `ffmpeg` when your settings need them, free space and write access on the download and complete directories, and the outcome of the last search, download and index refresh. The same report is available as JSON at `/json-api/diagnostics` for logged in users.

### Prometheus Metrics

iPlayarr exposes metrics in the Prometheus text format at `/metrics`. Authenticate with your `API_KEY`, either as a bearer token or as `?apikey=`. A logged in browser session also works, and with `AUTH_TYPE=none` the endpoint is open.

```yaml
scrape_configs:
    - job_name: iplayarr
      metrics_path: /metrics
      authorization:
          credentials: <your API_KEY>
      static_configs:
          - targets: ['Your_Docker_Host:4404']
```

| Metric                                             | Type    | Description                                                 |
| -------------------------------------------------- | ------- | ----------------------------------------------------------- |
| `iplayarr_info{version}`                           | gauge   | Build information                                           |
| `iplayarr_uptime_seconds`                          | gauge   | Seconds since start-up                                      |
| `iplayarr_queue_items{status}`                     | gauge   | Items in the download queue (`downloading`, `queued`)       |
| `iplayarr_searches_total{source,outcome}`          | counter | Searches by backend (`native`, `get_iplayer`) and result    |
| `iplayarr_search_duration_seconds_total{source}`   | counter | Time spent searching                                        |
| `iplayarr_downloads_total{outcome}`                | counter | Finished downloads (`completed`, `failed`, `cancelled`)     |
| `iplayarr_index_refreshes_total{outcome}`          | counter | Schedule index refreshes                                    |
| `iplayarr_upstream_errors_total{service}`          | counter | BBC search errors that were handled and returned no results |
| `iplayarr_last_search_success_timestamp_seconds`   | gauge   | Unix time of the last successful search                     |
| `iplayarr_last_download_success_timestamp_seconds` | gauge   | Unix time of the last successful download                   |
| `process_resident_memory_bytes`                    | gauge   | Resident memory                                             |

Counters are held in memory and reset when iPlayarr restarts. The two `last_*_success` gauges only appear once something has succeeded, so an alert such as `time() - iplayarr_last_download_success_timestamp_seconds > 604800` won't fire straight after a restart. Searches answered from the cache aren't counted.

## Live TV (Jellyfin)

iPlayarr can serve the live BBC channels (BBC One, Two, Three, Four, News, Parliament, CBBC, CBeebies, BBC Scotland, BBC ALBA and S4C) to **Jellyfin** as an M3U tuner with an XMLTV programme guide.

1. In iPlayarr, go to **Settings → Live TV (Jellyfin)**, set **Live TV Enabled?** to _Enabled_, make sure an **API Key** is set, and save.
2. In Jellyfin, go to **Dashboard → Live TV** and add an **M3U Tuner** with the playlist URL shown in iPlayarr's settings, e.g. `http://iplayarr:4404/tv/<API_KEY>/playlist.m3u`.
3. Add an **XMLTV** guide provider with `http://iplayarr:4404/tv/<API_KEY>/guide.xml`, then map the channels. They share ids with the playlist, so Jellyfin normally matches them automatically.

### Redirect or proxy

How the video reaches Jellyfin is your choice:

| Mode         | What happens                                                                              | Use it when                                                                           |
| ------------ | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| **redirect** | iPlayarr answers with a redirect and Jellyfin streams directly from the BBC (the default) | Jellyfin is on a UK connection. It's the lightest option, iPlayarr carries no video   |
| **proxy**    | iPlayarr fetches the stream and relays every playlist and segment to Jellyfin             | Jellyfin can't reach the BBC itself (not in the UK, or restricted), only iPlayarr can |

Set the default in **Settings → Stream Delivery** (`LIVE_TV_MODE`). To use a different mode for one Jellyfin tuner, add `?mode=redirect` or `?mode=proxy` to the end of its playlist URL, e.g. `http://iplayarr:4404/tv/<API_KEY>/playlist.m3u?mode=proxy`.

Notes:

- The BBC only serves live streams to UK IP addresses, so whichever machine connects to the BBC (Jellyfin in redirect mode, iPlayarr in proxy mode) must be in the UK.
- The URLs contain your API key, so treat them like a password. Changing the API key changes the URLs, and the tuner must be updated in Jellyfin.
- Streams are whatever the BBC offers for live viewing, up to 720p. The guide covers yesterday, today and tomorrow and refreshes hourly.
- If you run iPlayarr behind a reverse proxy, forward the `Host` (or `X-Forwarded-Host`/`X-Forwarded-Proto`) headers, as they're used to build the stream URLs in the playlist.

| Property        | Description                                       |
| --------------- | ------------------------------------------------- |
| LIVE_TV_ENABLED | `true` to enable Live TV (default `false`)        |
| LIVE_TV_MODE    | Default delivery: `redirect` (default) or `proxy` |

## VOD sources (M3U and Xtream Codes)

Besides BBC iPlayer, iPlayarr can discover and download VOD (films and series) from any number of **M3U playlists** and **Xtream Codes** accounts. Nothing about the BBC features changes, and the Live TV tuner above is unrelated: your playlists are only ever read for their VOD entries.

**This feature is off by default.** Until you switch on **Settings → VOD Sources → Enable VOD Sources** (`VOD_ENABLED`) and save, none of it is shown or active: no Discover page, no VOD settings or sources, no syncing, no results in search, and nothing offered to Sonarr/Radarr. Turning it off again hides it the same way and keeps your sources and catalogue, but also stops any existing managed STRM links from playing.

1. In **Settings → Media sources**, add a source: an M3U playlist URL (with optional username/password) or a Xtream Codes server, username and password. Use **Test** to check it, and **Sync now** to read its catalogue. Sources also re-sync on a schedule (`VOD_SYNC_SCHEDULE`, every 6 hours by default).
2. Open **Discover** to search the local catalogue across every enabled source. Filter by source, source type, category, genre, year or films/series. Open a title to see which sources offer it, pick one, and download it (for series, pick the episode or a whole season).

Searching never contacts a provider: it uses the synchronised catalogue. Disabling a source hides it from search and stops it syncing without deleting anything. Deleting a source removes what only it provided, but keeps titles that another source still offers.

### FFmpeg or STRM

One global setting (**Settings → VOD**, `VOD_DOWNLOAD_MODE`) decides what "download" means. Both modes use the normal download queue, history, concurrency limit and cancel.

| Mode       | What happens                                                                                                                                     | Trade-off                                                                                                       |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| **ffmpeg** | The original video is saved with FFmpeg's stream copy (`-c copy`): no re-encoding, no quality loss, almost no CPU. Container follows the source (mp4 stays mp4, anything else becomes mkv) | Needs disk space and FFmpeg (included in the Docker image). The file is yours whatever the provider does later |
| **strm**   | A tiny `.strm` file holding the playback URL is written. **Nothing is downloaded.** Jellyfin, Kodi and Emby play from the URL                    | Playback depends on the provider staying available and the link staying valid                                   |

Files go into the complete directory, organised for media servers: `Movies/Title.Year/Title.Year.mkv` and `TV/Show/Season 01/Show.S01E02.Episode.Title.mkv` (or `.strm`). An existing video is never overwritten; an existing STRM with an outdated link is replaced.

#### Resuming HLS downloads

When a source's stream is plain **HLS** (a finished `.m3u8` playlist of unencrypted MPEG-TS segments), FFmpeg mode downloads it segment by segment, four at a time, into the download folder, then joins them with ffmpeg (stream copy, no network). If the connection drops, the provider's link expires or the download is queued again after a restart, it **continues from the last complete segment**, as long as the provider still serves the same stream. Anything else (live streams, encrypted or fragmented HLS, separate audio renditions) and ordinary video files are handed to ffmpeg in one go, as before, and start again if interrupted. Joining the segments needs free space of roughly twice the video's size. Leftover segments are removed with the other stale download folders after three hours.

#### Subtitles

In FFmpeg mode, any **text subtitle tracks** inside the source (SubRip, ASS, WebVTT, `mov_text`...) are also saved as SRT files beside the video, named for Sonarr and Radarr's **Import Extra Files** and for media servers: `<video name>.eng.srt`, `<video name>.eng.sdh.srt` (hearing impaired), `<video name>.pol.forced.srt`. They are written in the same pass as the video, so nothing is downloaded twice. Picture based tracks (PGS, DVD) can't be converted and are skipped. A subtitle problem is logged and never fails the download.

#### What goes inside a STRM file

Providers do not all behave the same, and some generate short-lived URLs. For example one real provider answers `405` to `HEAD`, answers `GET` on its token URL with a `301` to a generated, token-free URL, and serves that with `206` range responses. A STRM file must not hold such a generated URL, as it would stop working. `VOD_STRM_URL` makes the trade-off explicit:

- **direct** (default): the file holds the provider's own URL (for Xtream, `http://server/movie/<user>/<pass>/<id>.<ext>`). Players follow redirects themselves. Simple, and works if iPlayarr is off, but the **file contains your provider credentials/token**, and the link breaks if the provider rotates them (re-run the download after a re-sync to refresh it).
- **managed**: the file holds a link to iPlayarr (`<VOD_PLAYBACK_BASE_URL>/vod/play/<id>?t=<signature>`). When played, iPlayarr looks up the provider's *current* URL, follows redirects, and streams the video straight through, including `Range` requests, without buffering it. The link holds no provider credentials and no API key, only a signature that is valid for that one item. iPlayarr must stay reachable from your media server, and `VOD_PLAYBACK_BASE_URL` must be set to an address the media server can use (for example `http://192.168.1.10:4404`).

In FFmpeg mode the URL is resolved immediately before downloading, so redirects and short-lived tokens are not a problem, and a download interrupted by an expired URL is retried (up to four attempts) with a freshly resolved one.

### Sonarr and Radarr

The VOD catalogue is also searchable by Sonarr and Radarr through the iPlayarr indexer and download client you already set up for the BBC, with nothing extra to configure.

- **Search:** Radarr and Sonarr searches return matching VOD titles alongside BBC results, as release names they can parse (`Dune.2021.WEBDL.2160p-VOD`, `Cool.Show.S01E02.Pilot.WEBDL-VOD`). A resolution tag in the provider's title (4K, FHD, 1080p, 720p) becomes the quality; if there is none the release has no resolution, so a Radarr/Sonarr quality profile that requires one will reject it. Where several sources offer a title, the first enabled source is the one offered. Series episodes are read from the provider when searched, so the first search for a show can take a moment. "Everything" (`*`) queries are not answered from VOD.
- **Grab:** a grab goes through the normal queue and shows in the SABnzbd queue and history. Grabs from Sonarr/Radarr **always use FFmpeg**, whatever the global VOD mode, because they can only import real video files. The file is saved flat in the complete directory as `<release name>.mkv` (or `.mp4`) and reported to them with its real path. If the source has gone by the time of the grab, or the download fails, it is reported as failed so they can look elsewhere.
- Downloads started from the iPlayarr web UI are not shown to Sonarr/Radarr.

### Proxy per source

A source can have its own **Proxy** (in the source's settings), an `http://` or `https://` address such as `http://gluetun:8888`. Everything fetched from that source goes through it: catalogue syncs, connection tests, playback checks, managed STRM streaming and FFmpeg downloads. This is useful for providers that only serve one country, as each source can use its own VPN exit. Leave it blank to connect directly. Proxy addresses with a username or password are refused, because source settings are shown in the browser. A proxy resolves provider hostnames itself, so the private-network checks on resolved addresses cannot apply to proxied sources.

### How sources are recognised

- **M3U**: standard and extended playlists are read as a stream (so large playlists are fine), with any line ending, a BOM, Unicode titles, quoted or bare attributes and missing metadata. Live TV is filtered out: entries are scored on the URL path (`/movie/`, `/series/`, `/live/`), file extension, `#EXTINF` duration, `group-title`, `tvg-id` and season/episode numbering. No single signal decides (a `.mp4` can be a looping channel, VOD often has no extension). Entries that remain unclear are skipped by default (there is a per-source option to include them), and the score and reasons are stored with every item.
- **Xtream Codes**: account info, VOD and series categories, VOD streams and series, with provider differences tolerated (ids as strings or numbers, objects instead of arrays, missing fields, servers that cannot list everything at once). Series episodes and per-title details are fetched on demand when you open a title.

Titles from different sources are merged into one catalogue entry when they are clearly the same: a shared TMDB/IMDb id, or the same normalised title, year and type. Anything less certain (for example a title with no year against one with a year) stays separate, as do titles whose external ids disagree.

### Security

Playlist contents, provider responses and redirect targets are untrusted.

- Only `http` and `https` are accepted. Every request, and every redirect hop (at most 5), is validated, and DNS results are checked at connect time. Link-local, metadata (`169.254.169.254`), multicast and reserved addresses are always refused. The address you type in for a source may be on your own network, but anything a provider points at beyond it (stream URLs, redirects) must be public, unless you enable `VOD_ALLOW_PRIVATE_NETWORKS`.
- Credentials are sent only to the origin they belong to, and are dropped when a redirect changes origin.
- Source credentials and playlist URLs (which routinely hold tokens) are **encrypted at rest** (AES-256-GCM) and never returned by the API: the interface only sees a redacted address and whether a password is set. Errors and logs are scrubbed of credentials and URL query strings. The encryption key is taken from `SECRET_KEY` if set; otherwise one is generated and stored in the database's `meta` table, which protects exports of the sources table but not someone with the whole database. Set `SECRET_KEY` if you want the key kept separate.
- FFmpeg is started with an argument array (never a shell), restricted to `http,https,tcp,tls,crypto`, and copies streams only. Output names are sanitised and confined to the complete directory.
- The one thing ffmpeg does itself is open the final URL iPlayarr resolved for it. iPlayarr validates the redirect chain before handing it over, but ffmpeg then connects on its own.

| Property                   | Description                                                                         |
| -------------------------- | ----------------------------------------------------------------------------------- |
| VOD_ENABLED                | `false` (default) or `true`: switches the whole VOD feature on                      |
| VOD_DOWNLOAD_MODE          | `ffmpeg` (default) or `strm`                                                        |
| VOD_STRM_URL               | `direct` (default) or `managed`                                                     |
| VOD_PLAYBACK_BASE_URL      | Address media players use to reach iPlayarr (needed for `managed`)                  |
| FFMPEG_EXEC                | Path to the ffmpeg executable (default `ffmpeg`)                                    |
| VOD_SYNC_SCHEDULE          | Cron expression for catalogue sync (default `0 */6 * * *`)                          |
| VOD_SYNC_CONCURRENCY       | Sources synchronised at the same time (default `2`)                                 |
| VOD_MAX_ITEMS_PER_SOURCE   | Catalogue size limit per source (default `250000`)                                  |
| VOD_DEFAULT_QUALITY        | Resolution reported to Sonarr/Radarr when a VOD item's quality isn't detected (default `1080p`) |
| VOD_ALLOW_PRIVATE_NETWORKS | `true` to let media/redirect URLs point at private addresses (default `false`)      |
| SECRET_KEY                 | Optional key used to encrypt source credentials                                     |

## Development Setup

To run iPlayarr locally for development:

### Prerequisites

- Node.js (see `.node-version` for current version)
- Docker (optional, only needed for a local Postgres or Redis instance)

### Installation

1. Install dependencies:

```bash
npm install
```

2. By default the dev server uses a local SQLite file at `./config/iplayarr.db`, so there's nothing else to run. To develop against Postgres, see the [Database](#database) section (`npm run serve:postgres` starts a local one).

3. Start the development server:

```bash
npm run dev
```

iPlayarr is a single [Nuxt](https://nuxt.com) application: the Vue frontend lives in `app/` and the API (Nitro server routes, websocket and background tasks) in `server/`. Everything is served from `http://localhost:4404`.

### Additional Useful Scripts

| Script             | Description                                               |
| ------------------ | --------------------------------------------------------- |
| `npm run build`    | Build for production (output goes to `.output`)           |
| `npm start`        | Run the production build (port 4404 unless `PORT` is set) |
| `npm test`         | Run tests with coverage                                   |
| `npm run lint`     | Run ESLint                                                |
| `npm run prettier` | Check code formatting                                     |

## Database

iPlayarr stores its settings, apps, synonyms, history, statistics and login sessions in a database. By default this is a **SQLite** file that is created automatically and **doesn't require any additional setup**. In Docker it lives in the `/config` volume (`/config/iplayarr.db`), so make sure that's mounted.

To use **Postgres** instead, set `DATABASE_URL`. The schema is created and upgraded automatically on startup.

| Property     | Description                                                                                              |
| ------------ | -------------------------------------------------------------------------------------------------------- |
| DATABASE_URL | Postgres connection string, e.g. `postgres://user:password@host:5432/iplayarr`. If unset, SQLite is used |
| DATABASE_SSL | `true` connects to Postgres over TLS without checking the server's certificate (works with self-signed). `verify` also checks the certificate |
| DATABASE_SSL_CA | With `DATABASE_SSL=verify`, path to the CA certificate (PEM) to check against, if it isn't a publicly trusted one |
| SQLITE_PATH  | Location of the SQLite file (default `/config/iplayarr.db` in Docker, `./config/iplayarr.db` otherwise)  |

```yml
services:
    iplayarr:
        image: 'nikorag/iplayarr:latest'
        environment:
            - 'DATABASE_URL=postgres://iplayarr:secret@postgres:5432/iplayarr'
        depends_on:
            - postgres
    postgres:
        image: postgres:16-alpine
        environment:
            - 'POSTGRES_USER=iplayarr'
            - 'POSTGRES_PASSWORD=secret'
            - 'POSTGRES_DB=iplayarr'
        volumes:
            - './postgres:/var/lib/postgresql/data'
```

Back up SQLite by copying the `iplayarr.db` file (plus `-wal`/`-shm` files if present, ideally with the container stopped), or Postgres with `pg_dump`.

## Caching

Search results, schedule and metadata lookups are cached **in memory** by default. This cache is cleared when iPlayarr restarts, and rebuilds itself as needed.

If you would prefer a persistent or shared cache, you can optionally point iPlayarr at a Redis instance by setting the following. Redis is **only** used for caching, never for your data.

- REDIS_HOST
- REDIS_PORT (optional, default 6379)
- REDIS_PASSWORD (optional)
- REDIS_SSL (optionally 'true')

If `REDIS_HOST` isn't set, the in-memory cache is used (or, in the `-redis` [image](#docker-images), the Redis bundled in the container).

## Migrating from Redis

Earlier versions of iPlayarr kept all their data in Redis (either the copy bundled in the container, or an external one via `REDIS_HOST`). On first start, iPlayarr imports your existing data and then carries on as normal.

What is migrated: settings, apps, synonyms, history, cached off-schedule series, search/grab statistics. Logged-in sessions aren't carried over, so you'll need to log in again. Search/schedule/metadata caches and the live log buffer aren't migrated, they simply rebuild.

- **Bundled Redis (the old default):** reading the old `dump.rdb` needs Redis, which only the `-redis` [image](#docker-images) contains. Keep your `/config` volume mounted as before and start `nikorag/iplayarr:latest-redis` once. It reads the `dump.rdb` using a temporary, throwaway Redis process on a _copy_ of the file, so your `dump.rdb` is never modified and is left in place as a backup (once you're happy you can delete it). After that first start you can stay on the `-redis` image or switch to the default `nikorag/iplayarr:latest`: the import is recorded in the database and is not needed again. If you start the default image while an un-imported `dump.rdb` is present, iPlayarr stops with a message telling you to do this, and changes nothing.
- **External Redis (`REDIS_HOST` set):** leave the `REDIS_*` variables as they are. Your data is imported once from that instance, which is then (if you keep `REDIS_HOST`) used purely as the cache. If you don't want a Redis cache, remove the variables after the first successful start.

The migration only runs once (it's recorded in the database) and never overwrites anything that already exists in the new database. If it can't read your old data, iPlayarr stops with an error rather than starting empty, and nothing is changed. Fix the problem and restart, or set `SKIP_REDIS_MIGRATION=true` to deliberately start from scratch.

| Property             | Description                                                      |
| -------------------- | ---------------------------------------------------------------- |
| SKIP_REDIS_MIGRATION | Set to `true` to skip importing old Redis data                   |
| REDIS_DATA_DIR       | Where to look for the old bundled `dump.rdb` (default `/config`) |
