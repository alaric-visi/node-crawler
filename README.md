# Node Crawler Spider & Workbench

A local web application and security-hardened fork of [bda-research/node-crawler](https://github.com/bda-research/node-crawler) for spidering all pages on a domain and inspecting **Titles**, **H1s**, **Meta Descriptions**, and custom **CSS selector** matches in a spreadsheet-style interface.

## Web App Features

- **Domain Spider & URL List modes**: Enter a homepage URL to recursively discover and crawl same-domain pages (with configurable max pages, max depth, subdomain inclusion, and query-string deduplication), or switch to URL List mode to crawl an explicit list.
- **Spreadsheet UI**: Full-width grid with a collapsible left control panel, draggable column resize handles, live row filtering, text-wrap toggle, and a row inspector (**Page & CSS Data** and **Headers**).
- **Automatic SEO & CSS extraction**: Pulls **Title**, **H1**, and **Meta Description** on every HTML page by default, plus any optional Cheerio CSS selector.
- **Live streaming & export**: Real-time NDJSON progress, live `queueSize` counter, cancellation, and one-click **JSON** and **CSV** export (with formula-injection protection).
- **Zero extra runtime dependencies**: Served directly by a built-in Node.js HTTP server (`web/server.mjs`) bound to `127.0.0.1` with strict CSP/framing headers, per-process CSRF token, `Host`/`Origin` validation, and locked security defaults.

## Security

This fork hardens both the `Crawler` library and the local Workbench web server by default:

### Library Protections
- **TLS certificate verification (`rejectUnauthorized: true`)**: Enabled by default on all HTTPS/HTTP2 requests. Set `rejectUnauthorized: false` only for local debugging with self-signed certificates.
- **SSRF protection (`blockPrivateIPs: true`)**: Enabled by default. Blocks loopback (`127.0.0.0/8`, `::1`), `localhost` / `*.localhost`, RFC 1918 private networks (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), CGNAT (`100.64.0.0/10`), link-local / cloud metadata (`169.254.0.0/16`), private IPv6 / IPv4-mapped IPv6 / NAT64 addresses, non-HTTP(S) protocols, redirects to private targets, and DNS resolutions returning private IPs (including HTTP/2 and local DNS pre-checks for outbound proxies).
  - *Proxy fail-closed default (`allowUnresolvableProxyTargets: false`):* When crawling through an outbound HTTP `proxy`, a local DNS pre-check blocks both hostnames resolving to private IPs and hostnames that cannot be resolved locally (`ENOTFOUND`), unless `allowUnresolvableProxyTargets: true` is explicitly set. Authoritative DNS resolution still happens at the proxy itself — enforce egress filtering on the proxy if it can reach internal/split-horizon DNS names.
- **Proxy credential redaction**: Embedded `user:pass@` credentials in `proxy` and `proxies` URLs are stripped before debug logging.
- **Clean dependency tree**: `package-lock.json` resolves exclusively from `https://registry.npmjs.org/` with patched runtime dependencies (`undici`).

### Web App Protections (`web/server.mjs`)
- **Cross-origin & DNS-rebinding defense**:
  - Validates the `Host` header against the server's bound host/port on every request.
  - Rejects mismatched `Origin` headers and `Sec-Fetch-Site` values other than `same-origin` / `none`.
  - Requires `Content-Type: application/json` (`415` otherwise) and a per-process 32-byte random `X-Crawler-Token` (injected into `index.html` with `Cache-Control: no-store` and verified with `crypto.timingSafeEqual`).
- **Loopback-only by default**: Refuses to start on non-loopback `HOST` bindings (e.g. `0.0.0.0`, `::`, LAN IPs) unless `AUTH_PASSWORD` is configured, in which case HTTP Basic Auth is enforced across all UI and API routes.
- **Brute-force and overload limits**: After 5 failed Basic Auth attempts a client is locked out for 60 seconds (`429`). At most 3 crawls run at once (`MAX_CONCURRENT_CRAWLS` to change); further requests get `429` until one finishes or its client disconnects. Basic Auth sends the password unencrypted over plain HTTP, so when binding beyond loopback put the server behind a TLS-terminating reverse proxy.
- **Locked security defaults**: `blockPrivateIPs` and `rejectUnauthorized` are locked to `true` on the server by default; client attempts to pass `false` return `403 Forbidden` unless the server is explicitly started with `--allow-unsafe` or `ALLOW_UNSAFE_OVERRIDES=true`.
- **Security headers**: Every response includes strict `Content-Security-Policy` (no `'unsafe-inline'`, `frame-ancestors 'none'`), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, and `Permissions-Policy`.
- **CSV formula-injection protection**: CSV exports prefix cells starting with `=`, `+`, `-`, `@`, `\t`, `\r`, or leading whitespace followed by `=`, `+`, `-`, `@` with `'` before quoting.

### Other Reliability Fixes (vs. Upstream)
- **Working `crawler.queueSize`**: Returns the live total of queued and in-flight tasks across all rate limiters instead of `0`.
- **Private package guard**: `package.json` is marked `"private": true` under the name `node-crawler-workbench` so it cannot be accidentally published over the upstream `crawler` package.

## Quick Start (Web App)

Requires **Node.js >= 22**.

```sh
npm install
npm run build
npm run web
```

Open **http://127.0.0.1:3000** in your browser.

You can customize the port with `PORT` (the server binds to `127.0.0.1` by default, and refuses non-loopback `HOST` bindings unless `AUTH_PASSWORD` is set):

```sh
PORT=4000 npm run web
# Non-loopback binding requires HTTP Basic Auth:
HOST=0.0.0.0 AUTH_USER=admin AUTH_PASSWORD=your-strong-password npm run web
```

---

# Crawler Library Documentation

Crawler v2 is an advanced TypeScript version of [node-crawler](https://www.npmjs.com/package/crawler/v/1.5.0).

Features:

-   Server-side DOM & automatic jQuery insertion with Cheerio (default),
-   Configurable pool size and retries,
-   Control rate limit,
-   Priority queue of requests,
-   Automatic charset detection and conversion.

## Use with AI agents

This package ships an [agent skill](skills/node-crawler/SKILL.md) that teaches AI agents how to crawl with `crawler` — queue vs. direct requests, rate limiting, proxy rotation, Cheerio parsing, and common pitfalls.

## Quick start (Library)

### Import

Requires Node.js 22 or above.

```js
import Crawler from "./dist/index.js";
```

### Execute asynchronously via custom options

```js
import Crawler from "./dist/index.js";

const c = new Crawler({
    maxConnections: 10,
    // This will be called for each crawled page
    callback: (error, res, done) => {
        if (error) {
            console.log(error);
        } else {
            const $ = res.$;
            // $ is Cheerio by default
            // a lean implementation of core jQuery designed specifically for the server
            console.log($("title").text());
        }
        done();
    },
});

// Add just one URL to queue, with default callback
c.add("https://example.com");

// Add a list of URLs
c.add(["https://example.com/", "https://news.ycombinator.com"]);

// Add URLs with custom callbacks & parameters
c.add([
    {
        url: "https://example.org/",
        jQuery: false,

        // The global callback won't be called
        callback: (error, res, done) => {
            if (error) {
                console.log(error);
            } else {
                console.log("Grabbed", res.body.length, "bytes");
            }
            done();
        },
    },
]);

// Add some HTML code directly without grabbing (mostly for tests)
c.add([
    {
        html: "<title>This is a test</title>",
    },
]);
```

Please refer to [options](#options) for detail.

### Slow down

Use `rateLimit` to slow down when you are visiting web sites.

```js
const c = new Crawler({
    rateLimit: 1000, // `maxConnections` will be forced to 1
    callback: (err, res, done) => {
        console.log(res.$("title").text());
        done();
    },
});

c.add(tasks); // between two tasks, minimum time gap is 1000 (ms)
```

### Custom parameters

Sometimes you have to access variables from previous request/response session, what you should do is pass parameters in **options.userParams**:

```js
c.add({
    url: "https://example.com",
    userParams: {
        parameter1: "value1",
        parameter2: "value2",
        parameter3: "value3",
    },
});
```

Then access them in callback via `res.options`:

```js
console.log(res.options.userParams);
```

### Raw body

If you are downloading files like image, pdf, word etc, you have to save the raw response body which means Crawler shouldn't convert it to string. To make it happen, set `encoding` to `null`:

```js
import fs from "fs";

const c = new Crawler({
    encoding: null,
    jQuery: false, // set false to suppress warning message.
    callback: (err, res, done) => {
        if (err) {
            console.error(err.stack);
        } else {
            fs.createWriteStream(res.options.userParams.filename).write(res.body);
        }
        done();
    },
});

c.add({
    url: "https://raw.githubusercontent.com/bda-research/node-crawler/master/crawler_primary.png",
    userParams: {
        filename: "crawler.png",
    },
});
```

### preRequest

If you want to do something either synchronously or asynchronously before each request, you can try the code below. Note that direct requests won't trigger `preRequest`.

```js
const c = new Crawler({
    preRequest: (options, done) => {
        // 'options' here is the options passed to the request
        console.log(options);
        // when done is called, the request will start
        done();
    },
    callback: (err, res, done) => {
        if (err) {
            console.log(err);
        } else {
            console.log(res.statusCode);
        }
        done();
    },
});

c.add({
    url: "https://example.com",
    // this will override the 'preRequest' defined in crawler
    preRequest: (options, done) => {
        setTimeout(() => {
            console.log(options);
            done();
        }, 1000);
    },
});
```

### Direct request

Support both Promise and callback:

```js
const crawler = new Crawler();

// When using directly "send", preRequest won't be called and "Event:request" won't be triggered
const response = await crawler.send("https://github.com/");
console.log(response.options);

crawler.send({
    url: "https://github.com/",
    // When calling `send`, `callback` must be defined explicitly, with two arguments `error` and `response`
    callback: (error, response) => {
        if (error) {
            console.error(error);
        } else {
            console.log("Hello World!");
        }
    },
});
```

# Table of Contents

- [Content](#content)
  - [Work with Http2](#work-with-http2)
  - [Work with rateLimiters](#work-with-ratelimiters)
  - [Class: Crawler](#class-crawler)
    - [Event: 'schedule'](#event-schedule)
    - [Event: 'limiterChange'](#event-limiterchange)
    - [Event: 'request'](#event-request)
    - [Event: 'drain'](#event-drain)
    - [crawler.add(url|options)](#crawleraddurloptions)
    - [crawler.queueSize](#crawlerqueuesize)
  - [Options](#options)
    - [Global only options](#global-only-options)
      - [`silence`](#silence)
      - [`maxConnections`](#maxconnections)
      - [`priorityLevels`](#prioritylevels)
      - [`rateLimit`](#ratelimit)
      - [`skipDuplicates`](#skipduplicates)
      - [`homogeneous`](#homogeneous)
      - [`userAgents`](#useragents)
    - [Crawler General options](#crawler-general-options)
      - [`url | method | headers | body | searchParams...`](#url--method--headers--body--searchparams)
      - [`forceUTF8`](#forceutf8)
      - [`jQuery`](#jquery)
      - [`encoding`](#encoding)
      - [`rateLimiterId`](#ratelimiterid)
      - [`retries`](#retries)
      - [`retryInterval`](#retryinterval)
      - [`timeout`](#timeout)
      - [`priority`](#priority)
      - [`skipEventRequest`](#skipeventrequest)
      - [`html`](#html)
      - [`isJson`](#isjson)
      - [`proxies`](#proxies)
      - [`proxy`](#proxy)
      - [`http2`](#http2)
      - [`rejectUnauthorized`](#rejectunauthorized)
      - [`blockPrivateIPs`](#blockprivateips)
      - [`allowUnresolvableProxyTargets`](#allowunresolvableproxytargets)
      - [`autoSelectFamily`](#autoselectfamily)
      - [`autoSelectFamilyAttemptTimeout`](#autoselectfamilyattempttimeout)
      - [`referer`](#referer)
      - [`userParams`](#userparams)
      - [`preRequest`](#prerequest-1)
      - [`Callback`](#callback)
  - [Work with Cheerio](#work-with-cheerio)
- [Differences and Breaking Changes](#differences-and-breaking-changes)
  - [renaming](#renaming)
    - [Crawler Options](#crawler-options)
    - [Origin Request Options](#origin-request-options)
  - [Behavior Changes](#behavior-changes)
- [How to test](#how-to-test)

# Content

## Work with Http2

Now we offer hassle-free support for using HTTP/2: just set `http2` to true, and Crawler will operate as smoothly as with HTTP (including proxies).

**Note:** `rejectUnauthorized` defaults to `true`. Only set `rejectUnauthorized: false` for local debugging with tools like **Charles** or self-signed certificates — never in production.

```js
crawler.send({
    url: "https://nghttp2.org/httpbin/status/200",
    method: "GET",
    http2: true,
    callback: (error, response) => {
        if (error) {
            console.error(error);
        }
        console.log("inside callback");
        console.log(response.body);
    },
});
```

## Work with rateLimiters

Control the rate limit. All tasks submitted to a rateLimiter will abide the `rateLimit` and `maxConnections` restrictions of the limiter. `rateLimit` is the minimum time gap between two tasks. `maxConnections` is the maximum number of tasks that can be running at the same time. `rateLimiters` are independent of each other. One common use case is setting different rateLimiters for different proxies. When `rateLimit` is set to a non-zero value, `maxConnections` will be forced to `1`.

```js
const c = new Crawler({
    rateLimit: 2000,
    maxConnections: 1,
    callback: (error, res, done) => {
        if (error) {
            console.log(error);
        } else {
            const $ = res.$;
            console.log($("title").text());
        }
        done();
    },
});

// crawl some website with 2000ms gap between requests
c.add("https://example.com/page/1");
c.add("https://example.com/page/2");
c.add("https://example.com/page/3");

// crawl using proxy with 2000ms gap between requests for each proxy
c.add({
    url: "https://example.com/page/1",
    rateLimiterId: 1,
    proxy: "proxy_1",
});
c.add({
    url: "https://example.com/page/2",
    rateLimiterId: 2,
    proxy: "proxy_2",
});
c.add({
    url: "https://example.com/page/3",
    rateLimiterId: 3,
    proxy: "proxy_3",
});
c.add({
    url: "https://example.com/page/4",
    rateLimiterId: 4,
    proxy: "proxy_1",
});
```

Normally, all rateLimiter instances in the limiter cluster of crawler are instantiated with options specified in the crawler constructor. You can change the `rateLimit` property of any rateLimiter using `crawler.setLimiter(0, "rateLimit", 1000);`.

```js
const crawler = new Crawler();
crawler.setLimiter(0, "rateLimit", 1000);
```

## Class: Crawler

### Event: 'schedule'

-   `options`

Emitted when a task is being added to scheduler.

```js
crawler.on("schedule", options => {
    options.proxy = "http://proxy:port";
});
```

### Event: 'limiterChange'

-   `options`
-   `rateLimiterId` : `number`

Emitted when limiter has been changed.

### Event: 'request'

-   `options`

Emitted when crawler is ready to send a request.

If you are going to modify options at last stage before requesting, listen on it:

```js
crawler.on("request", options => {
    options.searchParams.timestamp = new Date().getTime();
});
```

### Event: 'drain'

Emitted when queue is empty.

```js
crawler.on("drain", () => {
    db.end();
});
```

### crawler.add(url|options)

-   `url | options`

Add a task to queue and wait for it to be executed.

### crawler.queueSize

-   `Number`

Size of queue (running + waiting across all rate limiters), read-only.

## Options

You can pass these options to the **Crawler()** constructor if you want them to be global or as
items in the **crawler.add()** calls if you want them to be specific to that item (overwriting global options):

-   Simply passing a URL string as Options is also accepted.
-   Options can also be an array composed of multiple options, in which case multiple tasks will be added at once.
-   When constructing options, all native [got options](https://github.com/sindresorhus/got/blob/main/documentation/2-options.md) are accepted and passed through directly.

### Global only options

#### `silence`
-   **Type:** `boolean`
-   **Default:** `false`
-   If true, the crawler will mute all warning and error messages. The request error will still be reported.

#### `maxConnections`

-   **Type:** `number`
-   **Default:** `10`
-   The maximum number of requests that can be sent simultaneously.

#### `priorityLevels`

-   **Type:** `number`
-   **Default:** `10`
-   The number of levels of priority. Can only be assigned at construction time.

#### `rateLimit`

-   **Type:** `number`
-   **Default:** `0`
-   `1000` means 1000 milliseconds delay between requests on the default rate limiter.
-   **Note:** Set per-limiter values via `crawler.setLimiter()`, and select limiters per task via `options.rateLimiterId`.

```js
crawler.on("schedule", options => {
    options.rateLimiterId = Math.floor(Math.random() * 15);
});
```

#### `skipDuplicates`

-   **Type:** `boolean`
-   **Default:** `false`
-   If true, the crawler will skip duplicate tasks that are already in the queue.

#### `homogeneous`

-   **Type:** `boolean`
-   **Default:** `false`
-   If true, the crawler will dynamically reallocate tasks within the queue blocked due to head-of-line blocking to other queues.

#### `userAgents`

-   **Type:** `string | string[]`
-   **Default:** default Chrome UA string
-   If an array is passed, the crawler rotates the `User-Agent` header for each request.

### Crawler General options

#### `url | method | headers | body | searchParams...`

-   Same as [got options](https://github.com/sindresorhus/got/blob/main/documentation/2-options.md).

#### `forceUTF8`

-   **Type:** `boolean`
-   **Default:** `false`
-   If true, the crawler detects the charset from HTTP headers or HTML `<meta>` tags and converts to UTF-8.

#### `jQuery`

-   **Type:** `boolean`
-   **Default:** `true`
-   If true, the crawler uses Cheerio to parse the HTML content and exposes `res.$`.

#### `encoding`

-   **Type:** `string`
-   **Default:** `'utf8'`
-   The encoding of the response body. Set to `null` for raw `Buffer` downloads.

#### `rateLimiterId`

-   **Type:** `number`
-   **Default:** `0`
-   The rateLimiter ID.

#### `retries`

-   **Type:** `number`
-   **Default:** `2`
-   The number of retries if the request fails.

#### `retryInterval`

-   **Type:** `number`
-   **Default:** `3000`
-   Milliseconds to wait before retrying.

#### `timeout`

-   **Type:** `number`
-   **Default:** `20000`
-   Milliseconds to wait before the request times out.

#### `priority`

-   **Type:** `number`
-   **Default:** `5`
-   The priority of the request.

#### `skipEventRequest`

-   **Type:** `boolean`
-   **Default:** `false`
-   If true, the crawler will not trigger the `'request'` event.

#### `html`

-   **Type:** `boolean`
-   **Default:** `true`
-   If true, the crawler will parse the response body as HTML.

#### `isJson`

-   **Type:** `boolean`
-   **Default:** `false`
-   If true, the crawler will parse the response body as JSON, forcing UTF-8 and disabling jQuery (Cheerio) parsing.

#### `proxies`

-   **Type:** `string[]`
-   **Default:** `[]`
-   List of proxy URLs rotated per request. Prefer setting `options.proxy` in the `'schedule'` event for finer control.

```js
const ProxyManager = {
    index: 0,
    proxies: JSON.parse(fs.readFileSync("../proxies.json")),
    setProxy: function (options) {
        const proxy = this.proxies[this.index];
        this.index = ++this.index % this.proxies.length;
        options.proxy = proxy;
        options.rateLimiterId = Math.floor(Math.random() * 15);
    },
};

crawler.on("schedule", options => {
    ProxyManager.setProxy(options);
});
```

#### `proxy`

-   **Type:** `string`
-   **Default:** `undefined`
-   The proxy URL to use. Overrides `proxies`.

#### `http2`

-   **Type:** `boolean`
-   **Default:** `false`
-   If true, the request is sent using HTTP/2.

#### `rejectUnauthorized`

-   **Type:** `boolean`
-   **Default:** `true`
-   Verify TLS certificates on HTTPS requests. Only set to `false` for local debugging with self-signed certificates; never disable in production.

#### `blockPrivateIPs`

-   **Type:** `boolean`
-   **Default:** `true`
-   Mitigates SSRF by blocking requests, redirects, and DNS resolutions to loopback, private (RFC 1918 / ULA), link-local, cloud metadata (`169.254.169.254`), and other internal IP ranges. Set to `false` only when intentionally crawling trusted local/internal targets.

#### `allowUnresolvableProxyTargets`

-   **Type:** `boolean`
-   **Default:** `false`
-   Only relevant with `blockPrivateIPs` and `proxy`. With a proxy, DNS for the target is resolved by the proxy, so the crawler pre-checks it locally. By default a hostname that cannot be resolved locally is **blocked**, because the proxy might resolve it to an internal address. Set to `true` only on networks where just the proxy has DNS access and you trust the proxy's egress filtering. The local check is also a point-in-time check: enforce egress filtering on the proxy as well.

#### `autoSelectFamily`

-   **Type:** `boolean`
-   **Default:** `true` (Node default)
-   Controls Node's "Happy Eyeballs", which races IPv6 and IPv4 when a host has both. Set to `false` on networks with broken or slow IPv6 to avoid spurious `ETIMEDOUT` errors.
-   **Note:** Node applies this as a process-wide default.

#### `autoSelectFamilyAttemptTimeout`

-   **Type:** `number`
-   **Default:** `250` (Node default)
-   Milliseconds "Happy Eyeballs" waits for one address before trying the next.
-   **Note:** Node applies this as a process-wide default.

#### `referer`

-   **Type:** `string`
-   **Default:** `undefined`
-   If truthy, sets the HTTP `Referer` header.

#### `userParams`

-   **Type:** `unknown`
-   **Default:** `undefined`
-   Custom per-task metadata accessible in the callback via `res.options.userParams`.

#### `preRequest`

-   **Type:** `(options, done) => unknown`
-   **Default:** `undefined`
-   Hook called before each queued request (not `crawler.send`).

#### `Callback`

-   **Type:** `(error, response, done) => unknown`
-   Called after a request completes:
    -   `error`: Error caught by the crawler (or `null`)
    -   `response`: Response object containing `options`, `$` (Cheerio), `statusCode`, `body`, and `headers`
    -   `done`: Must be called to signal task completion and release the queue slot.

## Work with Cheerio

Crawler uses [Cheerio](https://github.com/cheeriojs/cheerio) by default (`jsdom` is not supported).

# Differences and Breaking Changes

## renaming

*Options listed here are renamed but most old ones are still supported for backward compatibility.*

### Crawler Options
`options.priorityRange` → `options.priorityLevels`

`options.uri` → `options.url`

`options.json` → `options.isJson`

`options.limiter` → `options.rateLimiterId`

`options.retryTimeout` → `options.retryInterval`

`crawler.direct` → `crawler.send`

`crawler.queue` → `crawler.add`

`crawler.setLimiterProperty` → `crawler.setLimiter`

### Origin Request Options
`incomingEncoding` → `encoding`

`qs` → `searchParams`

`strictSSL` → `rejectUnauthorized`

`gzip` → `decompress`

`jar` → `cookieJar` (accepts `tough-cookie` jar)

`jsonReviver` → `parseJson`

`jsonReplacer` → `stringifyJson`

## Behavior Changes

- default retries: 3 => 2
- `use "body"` as POST form => **Please use `form` instead.**
- Custom options directly on request options are not forwarded — use `options.userParams`.
- `jsdom` is not supported.

# How to test

Tests run against compiled output in `dist/`, so always build before testing:

```bash
npx eslint
npm run build
npm test
```

## Attribution & License

This repository is a fork of [bda-research/node-crawler](https://github.com/bda-research/node-crawler).

Original work is **Copyright (c) 2023 MiniAst**, licensed under the **MIT License**. See [LICENSE](LICENSE) for the full license text and original copyright notice.
