# Node Crawler Spider & Workbench

A local web application and security-hardened fork of [bda-research/node-crawler](https://github.com/bda-research/node-crawler) for spidering all pages on a domain and inspecting **Titles**, **H1s**, **Meta Descriptions**, and custom **CSS selector** matches in a spreadsheet-style interface.

## Features

### Domain Spider Web App
- **Domain Spider & URL List modes**: Enter a homepage URL to recursively discover and crawl same-domain pages (with configurable max pages, max depth, subdomain inclusion, and query-string deduplication), or switch to URL List mode to crawl an explicit list.
- **Spreadsheet UI**: Full-width grid with a collapsible left control panel, draggable column resize handles, live row filtering, text-wrap toggle, and a row inspector (**Page & CSS Data** and **Headers**).
- **Automatic SEO & CSS extraction**: Pulls **Title**, **H1**, and **Meta Description** on every HTML page by default, plus any optional Cheerio CSS selector.
- **Live streaming & export**: Real-time NDJSON progress, live `queueSize` counter, cancellation, and one-click **JSON** and **CSV** export.
- **Zero extra runtime dependencies**: Served directly by a built-in Node.js HTTP server (`web/server.mjs`) bound to `127.0.0.1`.

### Security & Reliability Improvements (vs. Upstream)
- **TLS verification enabled by default**: `rejectUnauthorized` now defaults to `true` instead of `false`.
- **Opt-in SSRF protection (`blockPrivateIPs: true`)**: Blocks loopback, RFC 1918 private networks, link-local / cloud metadata (`169.254.169.254`), private IPv6 / IPv4-mapped IPv6, `localhost`, redirects to internal IPs, and DNS resolutions pointing to private IPs. Enabled by default in the web app.
- **Proxy credential redaction**: Strips embedded `user:pass@` credentials from `proxy` / `proxies` debug logs.
- **Official npm registry lockfile & patched dependencies**: `package-lock.json` regenerated against `https://registry.npmjs.org/` with runtime (`undici`) and critical/high advisories patched.
- **Working `crawler.queueSize`**: Returns the live total of queued and in-flight tasks across all rate limiters instead of `0`.

## Quick Start

Requires **Node.js >= 22**.

```sh
npm install
npm run build
npm run web
```

Open **http://127.0.0.1:3000** in your browser.

You can customize the host/port with environment variables:

```sh
PORT=4000 HOST=127.0.0.1 npm run web
```

## Library Usage

The underlying `Crawler` library remains intact and can be imported directly:

```js
import Crawler from "./dist/index.js";

const crawler = new Crawler({
    maxConnections: 5,
    rateLimit: 200,
    rejectUnauthorized: true, // default
    blockPrivateIPs: true,    // enable when URLs may come from untrusted users
});

crawler.add({
    url: "https://example.com",
    callback: (error, res, done) => {
        if (error) {
            console.error(error.code, error.message);
        } else {
            console.log(res.statusCode, res.$("title").text().trim());
        }
        done();
    },
});
```

## Development & Testing

Tests run against compiled output in `dist/`, so always build before testing:

```sh
npx eslint
npm run build
npm test
```

## Attribution & License

This repository is a fork of [bda-research/node-crawler](https://github.com/bda-research/node-crawler).

Original work is **Copyright (c) 2023 MiniAst**, licensed under the **MIT License**. See [LICENSE](LICENSE) for the full license text and original copyright notice.
