# Kapitel

Your library. Your place.

A small, self-hosted audiobook player and EPUB reader written in Rust. Listen
or read in your browser and continue on another device. Kapitel only
reads your library and keeps its database in a separate volume.

**v0.1 development preview.** Real iPhone/Safari validation remains a release
gate; desktop WebKit is not a substitute. See [acceptance](docs/acceptance.md).

## Start with Docker

Docker Engine with Compose is the only host prerequisite.

```sh
cp .env.example .env
# Set KAPITEL_LIBRARY_PATH to the absolute host directory containing your books.
docker compose build
docker compose run --rm kapitel user create owner --admin
docker compose up -d
```

The account command prompts without echoing your password. Open
<http://localhost:8080>. The first scan waits for two stable observations,
normally 30 seconds apart. Later scans run every 30 seconds.

The container runs as UID/GID `10001:10001`. Give that identity read/traverse
access to your library, or configure Compose `user` and provision the data
volume for your chosen UID. Your books do not need write permission.

## Library layout

```text
library/
  Audiobooks/
    Book Title/
      01.mp3
      02.mp3
      cover.jpg
      metadata.opf
    Author/Another Book/book.m4b
  Ebooks/A Book/book.epub
```

Use one book per directory. Category and author directories are optional and
can have any name. A standalone media file directly in the root is its own
book. Keep all parts in the same directory; nested disc directories are not
grouped in v0.1. Audio and ebooks in one book directory share a book page.

- Audio: MP3 and AAC in M4A/M4B, including chapter metadata. Original audio
  streams to the browser with byte ranges; there is no transcoding.
- Read reflowable EPUBs in the browser. PDF and AZW3 entries remain
  catalog-only and can use local OPF metadata.
- Metadata: your corrections override OPF, embedded tags, then directory/file
  names. Unknown authors remain unknown.
- Covers: local JPEG/PNG/WebP and embedded artwork become bounded thumbnails.
- Hidden files, symlinks and unfinished `.part` files are ignored. Unsupported
  formats and unreadable files are reported under **Manage**.

Files are identified by SHA-256 content fingerprints. Moving or renaming an
unchanged book preserves its ID, corrections, part order and saved positions.
Exact duplicate copies share one entry. Adding an ebook to an audio folder is
supported. Ambiguous or partial matches require review. Changing embedded tags
or re-encoding changes the fingerprint and is outside automatic recognition.
Missing books remain in the index as unavailable.

## Listening and profiles

Profiles share the library but have individual positions and playback speeds.
Administrators create/disable accounts, reset passwords, edit metadata and
adjust part order. There is no public registration or email dependency.

Play/pause/stop, ±10 seconds, chapter/part navigation, 0.75–2× speed and a
15/30/45/60 minute sleep timer are included. Stop preserves your place;
**Start over** is separate. Playback continues while navigating. Space toggles
playback and arrows skip when focus is outside interactive controls.

**Saved** means the server confirmed the position. Taking over on another
device invalidates the old playback session: delayed writes cannot overwrite
your new position, and deliberate rewinds are preserved. Network failures show
**Not synced** and keep a profile-scoped local recovery point. A newer session
takes precedence when reconnecting. Abrupt shutdown can lose progress since
the last acknowledged save. There is no offline library in v0.1.

Lock-screen controls depend on browser support. Sleep timers are best effort
under background restrictions and require real-device validation before release.

## Reading EPUBs

Open a book and choose **Read EPUB** or **Resume reading**. Scroll through the
chapter, use **Previous** and **Next** to turn a screen at a time, or choose
a chapter from the menu. Left and right arrows and Page Up and Page Down
also work when the book text has focus. Reaching the end of a chapter and
turning forward opens the next chapter.

Kapitel saves your place in the text as you read, so it can resume on screens
with different widths. Reading and listening have separate progress and both
appear in **Continue**. Opening the same EPUB on another device takes over
its reading session. **Saved** confirms the server received your place.

The reader uses its own text layout and displays local raster illustrations.
DRM-protected and fixed-layout publications are outside the supported reading
scope. The reader needs a connection to load chapters.

## Remote access

The host binding is loopback only. Put Kapitel behind an HTTPS reverse proxy
or Tailscale Serve and set `KAPITEL_PUBLIC_URL` to its exact origin, for example
`https://books.example.org`. Preserve the browser's `Origin` header and support
GET/HEAD byte-range responses. Do not cache private API/media in a shared cache.

Remote HTTP origins are rejected by default; HTTP is allowed for localhost development.
Secure cookies are automatic for HTTPS. Forwarded client IP headers are not
trusted; sign-in limits are per account and global.

For a trusted LAN test, set `KAPITEL_ALLOW_LAN_HTTP=true` and use an exact
private IP origin such as `http://192.168.1.20:8080`. Explicitly bind the host
port to that LAN address. This opt-in accepts RFC 1918 IPv4 or IPv6 ULA literals,
not public IPs or DNS names. HTTP sends credentials and media without transport
encryption; keep this mode inside your trusted network and use HTTPS remotely.

The Compose example is generic. Host deployment belongs in your infrastructure
repository, not in this project.

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `KAPITEL_PUBLIC_URL` | `http://localhost:8080` | Exact browser origin; HTTPS remotely |
| `KAPITEL_ALLOW_LAN_HTTP` | `false` | Explicit private-IP HTTP opt-in for trusted LAN testing |
| `KAPITEL_LIBRARY_DIRECTORY` | `/library` | Read-only path inside the container |
| `KAPITEL_DATA_DIRECTORY` | `/data` | Writable application state |
| `KAPITEL_SCAN_INTERVAL_SECONDS` | `30` | At least 5 seconds |
| `KAPITEL_TELEMETRY_ENABLED` | `false` | Opt in to operational OTLP traces |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | unset | HTTP(S) base URL; required when telemetry is enabled |
| `OTEL_EXPORTER_OTLP_HEADERS` | unset | Optional OTLP authentication headers; keep secret |
| `RUST_LOG` | Kapitel info, exporter warnings | Rust log filter |

`KAPITEL_LIBRARY_PATH` configures the Compose host mount. Configuration errors
prevent startup. Logs go to stdout/stderr. No analytics, external fonts or
external metadata requests are used.

## Optional telemetry

Telemetry is **off by default**. Setting an endpoint alone does not enable it.
When disabled, Kapitel creates no telemetry provider, exporter, worker or spans.
Normal local startup/error logs remain available independently.

To enable traces, set both `KAPITEL_TELEMETRY_ENABLED=true` and
`OTEL_EXPORTER_OTLP_ENDPOINT=http://your-collector:4318`. Kapitel sends
OTLP/HTTP protobuf to that base URL plus `/v1/traces`; prefixes such as
`https://observe.example.org/api/default` are supported. There is no default
destination or vendor dependency. A missing or invalid endpoint prevents startup
when opted in. Use HTTPS when leaving a trusted private container network.
The only supported transport is HTTP/protobuf, not gRPC.

`OTEL_EXPORTER_OTLP_HEADERS` accepts the standard comma-separated
`key=percent-encoded-value` format, for example `Authorization=Bearer%20TOKEN`.
Use environment secrets, not URL credentials. The selected base URL controls the
destination; signal-specific endpoint overrides are not used. Redirects are rejected.

Exported fields are deliberately small: service name/version, generated trace/span
IDs and timestamps, HTTP method, **route templates** and response status, plus
scan success, book/issue counts and duration. Traces help distinguish failed login,
library API errors and conflicting playback saves. Successful progress saves,
  audio, EPUB chapter, illustration and cover transfers, static assets and health checks are omitted. Each index pass
produces one scan span. No request/response bodies, cookies, headers, IP addresses,
usernames, book IDs/titles, searches, filenames or listening positions are collected.
Application logs are not forwarded. Profile CLI commands and media workers do
not initialize telemetry.

The [OpenTelemetry Rust exporter](https://docs.rs/opentelemetry-otlp/0.33.1/opentelemetry_otlp/)
runs on a background worker: at most 256 queued spans, batches of 64, a five-second
flush interval and three-second export timeout. A full queue drops telemetry,
never playback writes. Collector failures produce local warnings and later batches
can recover; there is no on-disk spool. Shutdown attempts a flush for up to five
seconds. Telemetry is best effort, not an audit trail.

## Backup and recovery

Back up media separately. Stop Kapitel and copy the **complete `/data` volume**,
including SQLite WAL files. Restart after the copy completes. The backup
contains account hashes, sessions and reading and listening history; treat it as private.
Never copy only the main SQLite file while a running database has a WAL.

To restore, stop Kapitel, restore the complete volume with the same owner, and
start the same application version. Check login, books and positions before
upgrading. This version upgrades schema 1 to schema 2 on startup and preserves
existing profiles and listening positions. Retain a pre-upgrade backup for
rollback to a build that uses schema 1.

```sh
docker compose run --rm kapitel user reset owner
```

Password resets invalidate existing sessions. `--password-stdin` is available
for automation. Never put passwords in command arguments or commit them.

## Development

```sh
docker build --target test -t kapitel:test .
docker build --target audit -t kapitel:audit .
sh scripts/test-browser.sh
```

Rust formatting, Clippy and integration contracts run in Docker. Browser tests
run Chromium/WebKit with synthetic media generated inside Docker. Node and
FFmpeg are test-only dependencies. The test stack has its own volumes and does
not mount your real books or database.
The browser script also indexes 1,000 synthetic books, reports API timings and
checks resident memory against 128 MiB. It removes its containers and volumes
on exit; screenshots remain in the ignored `test-results/` directory.

One crate contains accounts, books, indexing, metadata, streaming, playback and
reading. Plain ES modules are embedded in the binary. Metadata extraction and
EPUB parsing run in short-lived workers with memory, CPU, output and wall-time
limits.
Application code forbids unsafe Rust; dependencies must still be kept updated.

CI checks pull requests. Main commits publish `sha-<full-commit>` preview images;
version tags publish named releases. Both use generic `linux/amd64` images in
`ghcr.io/grvwy/kapitel` after checks pass. Pin an image digest when deploying.
See [AGENTS.md](AGENTS.md) for project
principles and [SECURITY.md](SECURITY.md) for security reporting. MIT licensed.
