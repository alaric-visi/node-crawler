# Crawl Workbench

A personal, local tool for spidering a domain and auditing **titles**, **H1s**, **meta descriptions** and other on-page SEO basics, plus custom **CSS selector** matches, in a spreadsheet-style interface.

It lives in the `app/` folder of a fork of [bda-research/node-crawler](https://github.com/bda-research/node-crawler) and is built on the crawler library in the repository root (see the [root README](../README.md) for the library and its security changes). The app is not part of the published library.

## Quick start

Requires **Node.js >= 22**. Run these from the repository root:

```sh
npm install
npm run build   # the app imports the library's compiled output from ../dist
npm run app
```

Open **http://127.0.0.1:3000** in your browser.

Change the port with `PORT`. The server binds to `127.0.0.1` by default and refuses non-loopback `HOST` bindings unless `AUTH_PASSWORD` is set:

```sh
PORT=4000 npm run app
# Non-loopback binding requires HTTP Basic Auth:
HOST=0.0.0.0 AUTH_USER=admin AUTH_PASSWORD=your-strong-password npm run app
```

## Features

- **Domain Spider & URL List modes**: Enter a homepage URL to recursively discover and crawl same-domain pages (with configurable max pages, max depth, subdomain inclusion, and query-string deduplication), or switch to URL List mode to crawl an explicit list.
- **Spreadsheet UI**: Full-width grid that only draws the rows on screen, so thousands of results stay fast, with a collapsible left control panel, sortable and resizable columns, a **Columns** menu to show or hide any column, a text filter (press `/` to jump to it), a status filter (all, with issues, no issues, errors only), a text-wrap toggle, and a row inspector (**Page & CSS Data** and **Headers**; `Esc` closes it). Column choices, widths and most form settings are remembered in your browser. The security switches (TLS, SSRF, robots.txt) are never remembered and always start on.
- **SEO audit built in**: Every page is checked for the common problems and flagged in an **Issues** column. Click an issue chip above the table to show only the pages with that problem. Checks: missing, short, long or duplicate titles; missing, short, long or duplicate meta descriptions; missing or multiple H1s; thin content (under 200 words); images without `alt`; `noindex`; canonical pointing elsewhere; redirects; HTTP and fetch errors; pages skipped by `robots.txt`. The length limits (title 30-60, description 70-160 characters) are common guidelines, not rules.
- **Extra columns**: title and description length, word count, H1 count, canonical URL, meta robots, `X-Robots-Tag`, images without `alt`, redirect target, the page a link was found on, size, time, and **Inlinks** (how many crawled pages link to each page, Domain Spider mode only). Some start hidden; open the **Columns** menu to add them.
- **Automatic CSS extraction**: Also pulls any optional Cheerio CSS selector you supply; the **CSS matches** column appears automatically when you do.
- **Live streaming & export**: Real-time NDJSON progress, live `queueSize` counter, cancellation, and one-click **JSON** and **CSV** export (with formula-injection protection). Exports include the SEO columns and the list of issues for each page.
- **Zero extra runtime dependencies**: Served directly by a built-in Node.js HTTP server (`server.mjs`) bound to `127.0.0.1` with strict CSP/framing headers, per-process CSRF token, `Host`/`Origin` validation, and locked security defaults.

## Good manners (defaults)

- **`robots.txt` is respected.** Each site's `/robots.txt` is fetched once per crawl and pages it disallows are not requested. They still appear in the results with the status `ROBOTS`, so you can see what was skipped. Matching follows RFC 9309: the group for `NodeCrawlerWorkbench` wins over `*`, the longest rule wins, and `*` and `$` wildcards work. A missing file (404) means no restrictions. If the file cannot be fetched (server error or network failure) every page on that site is skipped, as the standard requires. `Crawl-delay` is honoured up to 10 seconds. The "Respect robots.txt" switch in the form turns this off; only do that for sites you own.
- **Honest user agent.** Requests identify as `NodeCrawlerWorkbench/1.0 (+https://github.com/alaric-visi/node-crawler)` unless you set your own in the form. `robots.txt` rules are matched against the first token of whichever user agent you use.
- **Delay between requests.** The default is 500 ms. Any value above 0 means one request at a time (the "Max connections" setting is ignored).
- **Cancel stops the crawl.** In-flight requests are aborted and queued ones are dropped without retrying.
- **`www` and redirects.** `example.com` and `www.example.com` count as the same site, and if the start page redirects to another host the spider follows it.

## Current limitations

- **Static HTML only.** Pages are parsed with Cheerio; content built by JavaScript in the browser will not appear.
- **Crawl size is capped** at 10,000 pages per spider run and 5,000 URLs in list mode (change with `MAX_PAGES` and `MAX_LIST_URLS`, up to 50,000 and 20,000). All results are held in the browser tab, so very large crawls use a lot of memory there. They are not saved between runs: export JSON or CSV before closing the tab. The tab must stay open for the whole crawl, and the form shows a rough minimum crawl time from the delay you set (10,000 pages at 500 ms is about 83 minutes).
- **Very large crawls need care.** Big crawls are only polite if the delay stays reasonable; the form warns when you ask for thousands of pages with a delay under 250 ms. Large files without a recognisable extension are still downloaded in full.
- **Only crawl sites you own or have permission to crawl.** The Workbench is polite by default (see Good manners below), but that does not replace permission.
- **For local, personal use.** It is not designed to be hosted for other people; see Security below.

## Security (`server.mjs`)
- **Cross-origin & DNS-rebinding defense**:
  - Validates the `Host` header against the server's bound host/port on every request.
  - Rejects mismatched `Origin` headers and `Sec-Fetch-Site` values other than `same-origin` / `none`.
  - Requires `Content-Type: application/json` (`415` otherwise) and a per-process 32-byte random `X-Crawler-Token` (injected into `index.html` with `Cache-Control: no-store` and verified with `crypto.timingSafeEqual`).
- **Loopback-only by default**: Refuses to start on non-loopback `HOST` bindings (e.g. `0.0.0.0`, `::`, LAN IPs) unless `AUTH_PASSWORD` is configured, in which case HTTP Basic Auth is enforced across all UI and API routes.
- **Brute-force and overload limits**: After 5 failed Basic Auth attempts a client is locked out for 60 seconds (`429`). At most 3 crawls run at once (`MAX_CONCURRENT_CRAWLS` to change); further requests get `429` until one finishes or its client disconnects. Basic Auth sends the password unencrypted over plain HTTP, so when binding beyond loopback put the server behind a TLS-terminating reverse proxy.
- **Locked security defaults**: `blockPrivateIPs` and `rejectUnauthorized` are locked to `true` on the server by default; client attempts to pass `false` return `403 Forbidden` unless the server is explicitly started with `--allow-unsafe` or `ALLOW_UNSAFE_OVERRIDES=true`.
- **Security headers**: Every response includes strict `Content-Security-Policy` (no `'unsafe-inline'`, `frame-ancestors 'none'`), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, and `Permissions-Policy`.
- **CSV formula-injection protection**: CSV exports prefix cells starting with `=`, `+`, `-`, `@`, `\t`, `\r`, or leading whitespace followed by `=`, `+`, `-`, `@` with `'` before quoting.

### Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | Port to listen on |
| `HOST` | `127.0.0.1` | Address to bind; non-loopback needs `AUTH_PASSWORD` |
| `AUTH_USER` / `AUTH_PASSWORD` | `admin` / unset | Enables HTTP Basic Auth |
| `ALLOWED_HOSTS` | derived from `HOST` | Extra allowed `Host` header names |
| `ALLOW_UNSAFE_OVERRIDES` | `false` | Lets the UI turn off SSRF protection and TLS verification (also `--allow-unsafe`) |
| `MAX_CONCURRENT_CRAWLS` | `3` | Simultaneous crawls before returning `429` |
| `MAX_PAGES` | `10000` | Most pages one spider crawl may fetch (ceiling 50,000) |
| `MAX_LIST_URLS` | `5000` | Most URLs accepted in URL List mode (ceiling 20,000) |

## Tests

The app's tests are in `test/webSecurity.js`, `test/appCrawl.js`, `test/robots.js`, `test/issues.js` and `test/csvExport.js`, and run with the library's `npm test`. They use local servers only. The library's HTTP/2 tests also run against a local HTTP/2 server (`test/lib/http2Server.js`), which needs the `openssl` command to make a throw-away certificate.
