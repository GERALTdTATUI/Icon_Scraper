# Node Icon Scraper

A lightweight REST API built with Node.js and Express that finds a website's icon and redirects the request to the selected icon URL. It also supports optional caching of icon URLs or local image files, including automatic cache migration between modes.

The project is designed to run as a Docker container, making it easy to deploy alongside other self-hosted services.

## How it works

The scraper searches for an icon using three strategies, in this order:

1. **HTML metadata** – downloads the target page and checks its `<link>` elements for common icon declarations:
   - `icon`
   - `shortcut icon`
   - `apple-touch-icon`
   - `apple-touch-icon-precomposed`
   - `mask-icon`

   When multiple candidates are found, it scores them using the declared `sizes` and `type` attributes and selects the highest-scoring candidate. SVG icons (`image/svg+xml`) and icons declared with `sizes="any"` receive the highest score (`9999`).

2. **Common icon paths** – if no icon is found in the page metadata, the scraper checks a predefined list of conventional paths (such as `/favicon.ico`, `/favicon.png`, `/favicon.svg`, `/apple-touch-icon.*`, `/logo.*`, and known self-hosted paths like LuCI, OPNsense, and ESPHome) and validates that the response returns an `image/*` content type.

3. **External icon services** – if the previous strategies fail, the scraper checks external services using the target hostname:
   - [geticon.dev](https://geticon.dev) (`https://geticon.dev<domain>`)
   - [favicon.im](https://favicon.im) (`https://favicon.im<domain>?larger=true`)
   - [DuckDuckGo Icons](https://duckduckgo.com) (`https://duckduckgo.com<domain>.ico`)

The first successful result is returned as a redirect (or served directly from disk when cached in `full` mode). If no icon can be found, the API responds with `404 Not Found`.

## API

### `GET /`

Health-check endpoint that returns a JSON status message (`{"message": "Icon Scraper server running"}`).

### `GET /fetchIcon`

Finds the best available icon for the requested website.

**Query parameters**

| Parameter | Type | Default | Description |
|---|---|---:|---|
| `url` | string | — | Website URL or domain to search. Defaults to `https://` if no protocol is provided. Required. |
| `rejectDown` | boolean | `false` | If `true`, stop immediately if the initial target page scrape fails instead of running fallback strategies. |
| `pathGuess` | boolean | `true` | If `true`, check the predefined list of common icon paths when no icon is found in the page HTML. |
| `useAPI` | boolean | `true` | If `true`, use external icon services as a fallback. |

Boolean parameters accept `true` or `1` (case-insensitive) for `true`; any other provided value evaluates to `false`.

### Examples

Search for a website icon:

```http
GET /fetchIcon?url=example.com
```

Use an explicit URL and disable external services:

```http
GET /fetchIcon?url=https://example.com&useAPI=false
```

Only inspect the page's HTML metadata:

```http
GET /fetchIcon?url=example.com&pathGuess=false&useAPI=false
```

Stop if the initial request to the website fails:

```http
GET /fetchIcon?url=example.com&rejectDown=true
```

### Responses

**Icon found**

- **Default / `CACHE_TYPE=none` / `CACHE_TYPE=url`:** The API redirects (`302`) to the selected icon URL.
- **`CACHE_TYPE=full`:** On the first request, the API redirects (`302`) to the icon URL while downloading and caching the image in the background. On subsequent requests, the API serves the locally stored image file directly.

**No icon found**

The API responds with `404 Not Found` and a JSON payload:

```json
{
  "error": "Internal Server Error.",
  "message": "<reason>"
}
```


## Icon cache

Caching is controlled by the `CACHE_TYPE` environment variable. It accepts `none`, `url`, or `full` (case-insensitive) and defaults to `none`.

| Value | Behavior |
|---|---|
| `none` | Disables caching. |
| `url` | Stores the website URL and resolved icon URL in `cache.json`. |
| `full` | Stores the website URL and icon URL, validates the response (`image/*`, SVG XML, or valid binary icon extensions), downloads the image as a SHA-256 hashed file, and serves it locally. |

### Automatic cache migration (`url` → `full`)

If you switch `CACHE_TYPE` from `url` to `full`, existing URL-only cache entries are upgraded automatically:
- **On startup:** The server runs a background migration worker pool (concurrency of 5) to download missing local image files for existing entries.
- **On demand:** Requesting a URL-only entry in `full` mode triggers lazy download and local storage (falling back to the remote URL if the download fails).

### Cache storage & management endpoints

The cache is created automatically in `app/icon-cache/`, with records stored atomically in `cache.json` and downloaded images saved in `images/`. Concurrent identical downloads are deduplicated in flight, and file writes are queued to prevent cache corruption.

Cache-management endpoints:

- `DELETE /delete?url=<website-url>` – deletes the cache entry and its associated image file, if present.
- `DELETE /deleteAll` or `DELETE /resetCache` – clears the entire cache directory and reinitializes `cache.json`.

## Docker deployment

The repository includes a `Dockerfile` (based on `node:24-alpine`, running as the non-root `node` user) and a `docker-compose.yml` for container deployment.

### Requirements

- Docker
- Docker Compose

### Configuration

The Compose file uses the `PORT` and `CACHE_TYPE` environment variables. Create a `.env` file in the project root:

```dotenv
PORT=3000
CACHE_TYPE=full
```

> **Note:** In `docker-compose.yml`, the environment entry for `CACHE_TYPE` should be formatted as `CACHE_TYPE=${CACHE_TYPE:-none}` so Docker Compose passes the variable key properly. You can also uncomment the volume mount (`./icon-cache:/home/node/app/icon-cache`) to persist cached icons on the host.

### Start the API

Build and start the container:

```bash
docker compose up -d --build
```

Check the container logs:

```bash
docker compose logs -f
```

Stop the service:

```bash
docker compose down
```

Once running, the API is available at:

```text
http://localhost:3000/fetchIcon?url=example.com
```

If you changed `PORT`, replace `3000` with the configured host port.

## Run locally

The project requires Node.js (`>=20.18.1`, Node 24 recommended) and npm.

Install dependencies:

```bash
npm install
```

Start the API:

```bash
npm start
```


For development with auto-reload via `nodemon`:

```bash
npm run start-nodemon
```


By default, the server listens on port `3000`. You can customize `PORT` and `CACHE_TYPE` when running locally:

```bash
PORT=8080 CACHE_TYPE=url npm start
```

## Project structure

```text
.
├── app/
│   ├── app.js             # Express API, startup cache migration, and HTTP endpoints
│   ├── icon-scraper.js    # Icon discovery, scoring, and fallback logic
│   ├── icon-cache.js      # Queued JSON cache, file storage, and migration workers
│   └── icon-cache/        # Cache data and downloaded images (created automatically)
│        ├── cache.json    # Cache data file listing icon file locations and site URLs
│        └── images/       # Folder containing all SHA-256 hashed cached images
├── Dockerfile             # Node 24 Alpine Docker image definition
├── docker-compose.yml     # Container service configuration
├── package.json           # Project metadata, scripts, and dependencies (v2.3.0)
├── LICENSE                # MIT License
└── README.md              # Project documentation
```


## Implementation details and limitations

- The scraper uses a shared 8-second `AbortController` timeout across the target-page request and subsequent fallback requests.
- The icon search is based on HTML metadata, a predefined list of paths, and the configured external services. It does not render JavaScript or execute scripts from the target website.
- By default, the selected icon is returned as a URL redirect. When `CACHE_TYPE=full`, the API downloads and stores the icon; when `CACHE_TYPE=url`, it stores only the icon URL.
- External services may return a fallback image or placeholder rather than an icon hosted by the target website.
- A website may block automated requests, require authentication, or expose its icon through mechanisms that this implementation does not inspect.
- To scrape internal or self-signed HTTPS endpoints, NODE_TLS_REJECT_UNAUTHORIZED=0 can be enabled in docker-compose.yml (use with caution).

> **Deployment security:** The `url` parameter causes the server to make HTTP requests to a user-supplied address. Do not expose this API publicly without adding URL validation and protections against requests to localhost, private network ranges, and cloud metadata endpoints. Otherwise, the endpoint may be abused to access internal services (SSRF).

## License

This project is licensed under the [MIT License](LICENSE).
