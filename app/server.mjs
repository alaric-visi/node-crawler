import crypto from "crypto";
import http from "http";
import fs from "fs";
import net from "net";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";
import Crawler from "../dist/index.js";
import { checkUrlAgainstPolicy, fetchRobotsPolicy, productToken } from "./robots.js";
import { isSameSite, stripWww, visitedKey } from "./scope.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, "public");

const MIN_BODY_BYTES = 1024 * 1024; // 1 MB, grown for large URL lists (see createWorkbenchServer)
const BODY_BYTES_PER_LIST_URL = 512;
// Crawl size limits. The defaults can be changed with MAX_PAGES and MAX_LIST_URLS (or the matching
// config options); the hard ceilings keep the browser, which holds every result, from running out of memory.
const DEFAULT_MAX_SPIDER_PAGES = 10000;
const HARD_MAX_SPIDER_PAGES = 50000;
const DEFAULT_MAX_LIST_URLS = 5000;
const HARD_MAX_LIST_URLS = 20000;
const DEFAULT_RATE_LIMIT_MS = 500;
const MAX_CRAWL_DELAY_MS = 10000;
const DEFAULT_USER_AGENT = "NodeCrawlerWorkbench/1.0 (+https://github.com/alaric-visi/node-crawler)";

const SKIP_EXTENSIONS = /\.(?:png|jpe?g|gif|webp|svg|ico|bmp|avif|pdf|zip|tar|gz|tgz|rar|7z|mp4|webm|mp3|wav|ogg|woff2?|ttf|eot|css|mjs|cjs|js|json|xml)$/i;

const STATIC_FILES = new Map([
    ["/", { file: "index.html", type: "text/html; charset=utf-8", isHtml: true }],
    ["/index.html", { file: "index.html", type: "text/html; charset=utf-8", isHtml: true }],
    ["/styles.css", { file: "styles.css", type: "text/css; charset=utf-8", isHtml: false }],
    ["/app.js", { file: "app.js", type: "application/javascript; charset=utf-8", isHtml: false }],
    ["/csv.js", { file: "csv.js", type: "application/javascript; charset=utf-8", isHtml: false }],
    ["/issues.js", { file: "issues.js", type: "application/javascript; charset=utf-8", isHtml: false }],
]);

const SECURITY_HEADERS = {
    "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

function sendJson(res, statusCode, payload) {
    const body = JSON.stringify(payload);
    res.writeHead(statusCode, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Length": Buffer.byteLength(body),
    });
    res.end(body);
}

function readJsonBody(req, maxBytes = MIN_BODY_BYTES) {
    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks = [];
        req.on("data", chunk => {
            size += chunk.length;
            if (size > maxBytes) {
                reject(Object.assign(new Error("Request body too large"), { statusCode: 413 }));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on("end", () => {
            try {
                const raw = Buffer.concat(chunks).toString("utf8");
                resolve(raw ? JSON.parse(raw) : {});
            } catch {
                reject(Object.assign(new Error("Invalid JSON body"), { statusCode: 400 }));
            }
        });
        req.on("error", reject);
    });
}

function clampNumber(value, fallback, min, max) {
    const num = Number(value);
    if (!Number.isFinite(num)) return fallback;
    return Math.min(Math.max(Math.trunc(num), min), max);
}

function isLoopbackHost(host) {
    let cleaned = String(host || "").trim().toLowerCase();
    if (cleaned.startsWith("[") && cleaned.endsWith("]")) {
        cleaned = cleaned.slice(1, -1);
    }
    if (cleaned === "localhost" || cleaned === "::1") {
        return true;
    }
    if (net.isIP(cleaned) === 4 && cleaned.startsWith("127.")) {
        return true;
    }
    if (cleaned.startsWith("::ffff:127.")) {
        return true;
    }
    return false;
}

function getAllowedHostnames(bindHost, allowedHostsOverride) {
    if (allowedHostsOverride) {
        const list = Array.isArray(allowedHostsOverride)
            ? allowedHostsOverride
            : String(allowedHostsOverride).split(",");
        const set = new Set(list.map(h => h.trim().toLowerCase()).filter(Boolean));
        if (set.size > 0) return set;
    }
    const normalized = String(bindHost || "127.0.0.1").toLowerCase();
    if (isLoopbackHost(normalized)) {
        return new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
    }
    if (normalized === "0.0.0.0" || normalized === "::" || normalized === "[::]") {
        return null; // Any valid host matching the bound port; Origin must match Host.
    }
    return new Set([normalized]);
}

function isAllowedHostHeader(hostHeader, allowedHostnames, actualPort) {
    if (typeof hostHeader !== "string" || !hostHeader.trim() || /\s/.test(hostHeader)) {
        return false;
    }
    let parsed;
    try {
        parsed = new URL(`http://${hostHeader}`);
    } catch {
        return false;
    }
    if (parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) {
        return false;
    }
    if (allowedHostnames && !allowedHostnames.has(parsed.hostname.toLowerCase())) {
        return false;
    }
    const headerPort = parsed.port || "80";
    return headerPort === String(actualPort);
}

function isAllowedOriginHeader(originHeader, allowedHostnames, hostHeader, actualPort) {
    if (originHeader === undefined) {
        return true;
    }
    if (typeof originHeader !== "string" || !originHeader.trim()) {
        return false;
    }
    let parsed;
    try {
        parsed = new URL(originHeader);
    } catch {
        return false;
    }
    if (parsed.protocol !== "http:") {
        return false;
    }
    if (allowedHostnames) {
        if (!allowedHostnames.has(parsed.hostname.toLowerCase())) {
            return false;
        }
    } else if (parsed.host.toLowerCase() !== String(hostHeader || "").toLowerCase()) {
        return false;
    }
    const originPort = parsed.port || "80";
    return originPort === String(actualPort);
}

function timingSafeSha256Equal(a, b) {
    const hashA = crypto.createHash("sha256").update(String(a)).digest();
    const hashB = crypto.createHash("sha256").update(String(b)).digest();
    return crypto.timingSafeEqual(hashA, hashB);
}

function isBasicAuthValid(authHeader, expectedUser, expectedPassword) {
    if (typeof authHeader !== "string" || !authHeader.startsWith("Basic ")) {
        return false;
    }
    let decoded;
    try {
        decoded = Buffer.from(authHeader.slice(6).trim(), "base64").toString("utf8");
    } catch {
        return false;
    }
    const sep = decoded.indexOf(":");
    if (sep === -1) return false;
    const user = decoded.slice(0, sep);
    const pass = decoded.slice(sep + 1);
    const userOk = timingSafeSha256Equal(user, expectedUser);
    const passOk = timingSafeSha256Equal(pass, expectedPassword);
    return userOk && passOk;
}

function tokensMatch(provided, expected) {
    if (typeof provided !== "string" || !provided) {
        return false;
    }
    const a = Buffer.from(provided, "utf8");
    const b = Buffer.from(expected, "utf8");
    if (a.length !== b.length) {
        return false;
    }
    return crypto.timingSafeEqual(a, b);
}

function normalizeUrl(rawUrl, ignoreQuery) {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return null;
    }
    parsed.hash = "";
    if (ignoreQuery) {
        parsed.search = "";
    }
    if (parsed.pathname === "") {
        parsed.pathname = "/";
    }
    return parsed.toString();
}

function extractSameDomainLinks($, baseUrl, roots, includeSubdomains, ignoreQuery) {
    const found = [];
    const seenOnPage = new Set();

    $("a[href]").each((_idx, el) => {
        const href = $(el).attr("href");
        if (!href) return;
        const trimmed = href.trim();
        if (!trimmed || trimmed.startsWith("#") || /^(?:mailto:|tel:|javascript:|data:)/i.test(trimmed)) {
            return;
        }
        let resolved;
        try {
            resolved = new URL(trimmed, baseUrl);
        } catch {
            return;
        }
        if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return;
        if (!isSameSite(resolved.hostname, roots, includeSubdomains)) return;
        if (SKIP_EXTENSIONS.test(resolved.pathname)) return;

        const normalized = normalizeUrl(resolved.toString(), ignoreQuery);
        if (!normalized || seenOnPage.has(normalized)) return;
        seenOnPage.add(normalized);
        found.push(normalized);
    });

    return found;
}

function extractPageDetails(response, selector, pageUrl) {
    const $ = response.$;
    const bytes = Buffer.isBuffer(response.body)
        ? response.body.length
        : typeof response.body === "string"
            ? Buffer.byteLength(response.body)
            : 0;

    let title = "";
    let h1s = [];
    let metaDescription = "";
    let matches = [];
    let selectorError = null;
    let canonical = "";
    let robotsMeta = "";
    let wordCount = 0;
    let imgCount = 0;
    let imgNoAlt = 0;

    if (typeof $ === "function") {
        title = $("title").first().text().replace(/\s+/g, " ").trim();

        h1s = $("h1")
            .toArray()
            .map(el => $(el).text().replace(/\s+/g, " ").trim())
            .filter(Boolean);

        $("meta").each((_idx, el) => {
            if (metaDescription) return;
            const name = ($(el).attr("name") || "").trim().toLowerCase();
            if (name === "description") {
                metaDescription = ($(el).attr("content") || "").replace(/\s+/g, " ").trim();
            }
        });

        $("link[rel]").each((_idx, el) => {
            if (canonical) return;
            const rel = ($(el).attr("rel") || "").toLowerCase().split(/\s+/);
            const href = ($(el).attr("href") || "").trim();
            if (!rel.includes("canonical") || !href) return;
            try {
                canonical = new URL(href, response.url || pageUrl).toString();
            } catch {
                canonical = href;
            }
        });

        $("meta[name]").each((_idx, el) => {
            if (robotsMeta) return;
            if (($(el).attr("name") || "").trim().toLowerCase() === "robots") {
                robotsMeta = ($(el).attr("content") || "").replace(/\s+/g, " ").trim().toLowerCase();
            }
        });

        const bodyText = $("body").clone().find("script, style, noscript, template").remove().end().text();
        wordCount = bodyText.split(/\s+/).filter(Boolean).length;

        $("img").each((_idx, el) => {
            imgCount += 1;
            if ($(el).attr("alt") === undefined) imgNoAlt += 1;
        });

        if (selector) {
            try {
                matches = $(selector)
                    .toArray()
                    .slice(0, 100)
                    .map(el => {
                        const node = $(el);
                        const text = node.text().replace(/\s+/g, " ").trim();
                        const attr = node.attr("content") || node.attr("href") || node.attr("src") || null;
                        if (text && attr) return `${text} — ${attr}`;
                        return text || attr || "";
                    })
                    .filter(Boolean);
            } catch (selErr) {
                selectorError = selErr.message;
            }
        }
    }

    return {
        $,
        title,
        h1: h1s.join(" | "),
        h1s,
        metaDescription,
        matches,
        selectorError,
        bytes,
        contentType: String(response.headers?.["content-type"] || ""),
        headers: response.headers || {},
        canonical,
        robotsMeta,
        xRobotsTag: String(response.headers?.["x-robots-tag"] || "").toLowerCase(),
        wordCount,
        imgCount,
        imgNoAlt,
    };
}

function shortErrorMessage(error) {
    const status = error?.response?.statusCode;
    if (status) {
        const text = error.response.statusMessage ? ` ${error.response.statusMessage}` : "";
        return `HTTP ${status}${text}`;
    }
    return error?.message || String(error);
}

function makeErrorItem(index, url, depth, discoveredFrom, error, response, durationMs) {
    return {
        index,
        url,
        depth,
        discoveredFrom,
        ok: false,
        statusCode: response?.statusCode ?? error?.response?.statusCode ?? null,
        error: shortErrorMessage(error),
        errorCode: error.code || null,
        durationMs,
        title: "",
        h1: "",
        h1s: [],
        metaDescription: "",
        contentType: "",
        bytes: 0,
        matches: [],
        headers: error?.response?.headers || {},
        canonical: "",
        robotsMeta: "",
        xRobotsTag: "",
        wordCount: 0,
        imgCount: 0,
        imgNoAlt: 0,
        finalUrl: "",
        redirectCount: 0,
        inlinks: null,
    };
}

function makeSuccessItem(index, url, depth, discoveredFrom, response, details, durationMs) {
    return {
        index,
        url,
        depth,
        discoveredFrom,
        ok: true,
        statusCode: response.statusCode ?? 200,
        error: details.selectorError ? `Selector error: ${details.selectorError}` : null,
        errorCode: null,
        durationMs,
        title: details.title,
        h1: details.h1,
        h1s: details.h1s,
        metaDescription: details.metaDescription,
        contentType: details.contentType,
        bytes: details.bytes,
        matches: details.matches,
        headers: details.headers,
        canonical: details.canonical,
        robotsMeta: details.robotsMeta,
        xRobotsTag: details.xRobotsTag,
        wordCount: details.wordCount,
        imgCount: details.imgCount,
        imgNoAlt: details.imgNoAlt,
        finalUrl: response.url && response.url !== url ? response.url : "",
        redirectCount: Array.isArray(response.redirectUrls) ? response.redirectUrls.length : 0,
        inlinks: null,
    };
}

export function createWorkbenchServer(config = {}) {
    const bindHost = config.host || process.env.HOST || "127.0.0.1";
    const configuredPort = config.port !== undefined ? Number(config.port) : (Number(process.env.PORT) || 3000);
    const authPassword = config.authPassword !== undefined ? String(config.authPassword) : (process.env.AUTH_PASSWORD || "");
    const authUser = config.authUser !== undefined ? String(config.authUser) : (process.env.AUTH_USER || "admin");

    if (!isLoopbackHost(bindHost) && !authPassword) {
        throw new Error(
            `Refusing to bind to non-loopback host "${bindHost}" without authentication. Set AUTH_PASSWORD (and optionally AUTH_USER) to enable HTTP Basic Auth.`
        );
    }

    const maxConcurrentCrawls = Math.max(1, Math.trunc(Number(
        config.maxConcurrentCrawls !== undefined ? config.maxConcurrentCrawls : (process.env.MAX_CONCURRENT_CRAWLS || 3)
    )) || 3);
    const limitFrom = (configured, fromEnv, fallback, ceiling) => {
        const value = Math.trunc(Number(configured !== undefined ? configured : fromEnv));
        return Number.isFinite(value) && value >= 1 ? Math.min(value, ceiling) : fallback;
    };
    const maxSpiderPages = limitFrom(config.maxSpiderPages, process.env.MAX_PAGES, DEFAULT_MAX_SPIDER_PAGES, HARD_MAX_SPIDER_PAGES);
    const maxListUrls = limitFrom(config.maxListUrls, process.env.MAX_LIST_URLS, DEFAULT_MAX_LIST_URLS, HARD_MAX_LIST_URLS);
    const maxBodyBytes = Math.max(MIN_BODY_BYTES, maxListUrls * BODY_BYTES_PER_LIST_URL);
    const AUTH_MAX_FAILURES = 5;
    const AUTH_LOCKOUT_MS = 60 * 1000;
    const authFailures = new Map(); // remote address -> { count, lockedUntil }
    let activeCrawls = 0;

    function authLockRemainingMs(remote) {
        const entry = authFailures.get(remote);
        if (!entry || !entry.lockedUntil) return 0;
        const remaining = entry.lockedUntil - Date.now();
        if (remaining <= 0) {
            authFailures.delete(remote);
            return 0;
        }
        return remaining;
    }

    function recordAuthFailure(remote) {
        const entry = authFailures.get(remote) || { count: 0, lockedUntil: 0 };
        entry.count += 1;
        if (entry.count >= AUTH_MAX_FAILURES) {
            entry.lockedUntil = Date.now() + AUTH_LOCKOUT_MS;
            entry.count = 0;
        }
        authFailures.set(remote, entry);
        if (authFailures.size > 1000) {
            // Bound memory: drop the oldest entries.
            for (const key of authFailures.keys()) {
                authFailures.delete(key);
                if (authFailures.size <= 500) break;
            }
        }
    }

    const sessionToken = config.token || crypto.randomBytes(32).toString("hex");
    const allowUnsafeOverrides = config.allowUnsafeOverrides !== undefined
        ? Boolean(config.allowUnsafeOverrides)
        : (process.env.ALLOW_UNSAFE_OVERRIDES === "true" || process.argv.includes("--allow-unsafe"));
    const allowedHostnames = getAllowedHostnames(bindHost, config.allowedHosts || process.env.ALLOWED_HOSTS);

    async function handleCrawl(req, res) {
        const mediaType = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
        if (mediaType !== "application/json") {
            sendJson(res, 415, { error: "Content-Type must be application/json." });
            return;
        }

        if (!tokensMatch(req.headers["x-crawler-token"], sessionToken)) {
            sendJson(res, 403, { error: "Missing or invalid X-Crawler-Token." });
            return;
        }

        if (activeCrawls >= maxConcurrentCrawls) {
            res.writeHead(429, {
                "Content-Type": "application/json; charset=utf-8",
                "Retry-After": "5",
            });
            res.end(JSON.stringify({ error: `Too many crawls running (maximum ${maxConcurrentCrawls}). Try again shortly.` }));
            return;
        }
        activeCrawls += 1;
        let slotReleased = false;
        const releaseSlot = () => {
            if (slotReleased) return;
            slotReleased = true;
            activeCrawls -= 1;
        };
        res.on("close", releaseSlot);

        let payload;
        try {
            payload = await readJsonBody(req, maxBodyBytes);
        } catch (err) {
            sendJson(res, err.statusCode || 400, { error: err.message });
            return;
        }

        if (!allowUnsafeOverrides && (payload.blockPrivateIPs === false || payload.rejectUnauthorized === false)) {
            sendJson(res, 403, {
                error: "Disabling blockPrivateIPs or rejectUnauthorized is not allowed unless the server is started with --allow-unsafe or ALLOW_UNSAFE_OVERRIDES=true.",
            });
            return;
        }

        const mode = payload.mode === "spider" ? "spider" : "list";
        const selector = typeof payload.selector === "string" ? payload.selector.trim() : "";
        const blockPrivateIPs = allowUnsafeOverrides ? payload.blockPrivateIPs !== false : true;
        const rejectUnauthorized = allowUnsafeOverrides ? payload.rejectUnauthorized !== false : true;
        const maxConnections = clampNumber(payload.maxConnections, 5, 1, 20);
        const rateLimit = clampNumber(payload.rateLimit, DEFAULT_RATE_LIMIT_MS, 0, 10000);
        const respectRobots = payload.respectRobots !== false;
        const timeout = clampNumber(payload.timeout, 15000, 1000, 60000);
        const retries = clampNumber(payload.retries, 1, 0, 3);
        const http2 = payload.http2 === true;
        const userAgent = typeof payload.userAgent === "string" && payload.userAgent.trim()
            ? payload.userAgent.trim()
            : undefined;

        let listUrls = [];
        let spiderStartUrl = "";
        let rootHostname = "";
        let maxPages = 25;
        let maxDepth = 3;
        let includeSubdomains = false;
        let ignoreQuery = true;

        if (mode === "spider") {
            const rawStart = typeof payload.startUrl === "string" ? payload.startUrl.trim() : "";
            if (!rawStart) {
                sendJson(res, 400, { error: "Please provide a homepage URL to spider." });
                return;
            }
            let parsedStart;
            try {
                parsedStart = new URL(rawStart);
            } catch {
                sendJson(res, 400, { error: "Invalid start URL. Include http:// or https://." });
                return;
            }
            if (parsedStart.protocol !== "http:" && parsedStart.protocol !== "https:") {
                sendJson(res, 400, { error: "Start URL must use http:// or https://." });
                return;
            }
            ignoreQuery = payload.ignoreQuery !== false;
            includeSubdomains = payload.includeSubdomains === true;
            maxPages = clampNumber(payload.maxPages, 25, 1, maxSpiderPages);
            maxDepth = clampNumber(payload.maxDepth, 3, 0, 10);
            spiderStartUrl = normalizeUrl(parsedStart.toString(), ignoreQuery);
            rootHostname = parsedStart.hostname;
        } else {
            const rawUrls = Array.isArray(payload.urls)
                ? payload.urls
                : typeof payload.urls === "string"
                    ? payload.urls.split(/\r?\n/)
                    : [];

            listUrls = rawUrls.map(u => String(u).trim()).filter(Boolean);
            if (listUrls.length === 0) {
                sendJson(res, 400, { error: "Please provide at least one URL." });
                return;
            }
            if (listUrls.length > maxListUrls) {
                sendJson(res, 400, { error: `Too many URLs (maximum ${maxListUrls} per crawl).` });
                return;
            }
        }

        res.writeHead(200, {
            "Content-Type": "application/x-ndjson; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        });

        const writeEvent = event => {
            if (!res.writableEnded) {
                res.write(`${JSON.stringify(event)}\n`);
            }
        };

        const startedAt = Date.now();
        let completed = 0;
        let enqueued = 0;
        let aborted = false;

        const userAgentString = userAgent || DEFAULT_USER_AGENT;
        const uaToken = productToken(userAgentString);
        const crawlerOptions = {
            maxConnections,
            rateLimit,
            timeout,
            retries,
            retryInterval: 1000,
            jQuery: true,
            http2,
            blockPrivateIPs,
            rejectUnauthorized,
            silence: true,
            userAgents: userAgentString,
        };

        const crawler = new Crawler(crawlerOptions);
        const abortController = new AbortController();
        const trackedTasks = new Set();
        crawler.on("schedule", taskOptions => trackedTasks.add(taskOptions));

        // Cancel for real: when the client goes away, stop in-flight requests and make queued
        // ones fail immediately without retrying.
        res.on("close", () => {
            if (res.writableFinished) return;
            aborted = true;
            for (const taskOptions of trackedTasks) taskOptions.retries = 0;
            abortController.abort();
        });

        // robots.txt: one policy per origin, fetched lazily with the same safety settings.
        const robotsClient = respectRobots
            ? new Crawler({
                maxConnections: 1,
                rateLimit: 0,
                retries: 0,
                timeout: Math.min(timeout, 10000),
                jQuery: false,
                http2: false,
                blockPrivateIPs,
                rejectUnauthorized,
                silence: true,
                userAgents: userAgentString,
            })
            : null;
        const robotsPolicies = new Map();
        let currentDelayMs = rateLimit;

        const applyCrawlDelay = seconds => {
            const ms = Math.min(Math.max(Math.round(seconds * 1000), 0), MAX_CRAWL_DELAY_MS);
            if (ms > currentDelayMs) {
                currentDelayMs = ms;
                crawler.setLimiter(0, "rateLimit", ms);
            }
        };

        const checkRobots = async pageUrl => {
            if (!robotsClient) return { allowed: true };
            const origin = new URL(pageUrl).origin;
            if (!robotsPolicies.has(origin)) {
                robotsPolicies.set(origin, fetchRobotsPolicy(robotsClient, origin, { signal: abortController.signal }));
            }
            const verdict = checkUrlAgainstPolicy(await robotsPolicies.get(origin), uaToken, pageUrl);
            if (verdict.crawlDelay) applyCrawlDelay(verdict.crawlDelay);
            return verdict;
        };

        let pendingChecks = 0;
        let finished = false;
        const finish = () => {
            if (finished) return;
            finished = true;
            if (mode === "spider" && !aborted) {
                const counts = {};
                for (const [key, rowUrl] of rowUrlByKey) counts[rowUrl] = inlinkCounts.get(key) || 0;
                writeEvent({ type: "inlinks", counts });
            }
            writeEvent({
                type: "done",
                mode,
                total: enqueued,
                completed,
                durationMs: Date.now() - startedAt,
            });
            if (!res.writableEnded) res.end();
        };
        // "Done" means nothing is queued, in flight, or still waiting on a robots.txt check.
        const maybeFinish = () => {
            if (finished || pendingChecks > 0 || crawler.queueSize > 0) return;
            finish();
        };
        crawler.on("drain", maybeFinish);

        const writeResult = item => {
            completed += 1;
            writeEvent({
                type: "result",
                completed,
                total: enqueued,
                queueSize: Math.max(crawler.queueSize - 1, 0),
                item,
            });
        };

        const spiderRoots = new Set(rootHostname ? [stripWww(rootHostname)] : []);
        const visited = new Set();
        const rowUrlByKey = new Map(); // visitedKey -> the URL of the row it belongs to
        const inlinkCounts = new Map(); // visitedKey -> number of distinct pages linking to it

        // Checks robots.txt, then queues the request. `index` is fixed by the caller so rows keep their order.
        const scheduleTask = (pageUrl, index, depth, discoveredFrom) => {
            pendingChecks += 1;
            checkRobots(pageUrl)
                .then(verdict => {
                    if (aborted) return;
                    if (!verdict.allowed) {
                        const reason = verdict.reason || "Blocked by robots.txt";
                        writeResult(makeErrorItem(index, pageUrl, depth, discoveredFrom, Object.assign(new Error(reason), { code: "ROBOTS" }), null, 0));
                        return;
                    }
                    const taskStart = Date.now();
                    crawler.add({
                        url: pageUrl,
                        signal: abortController.signal,
                        callback: (error, response, done) => {
                            const durationMs = Date.now() - taskStart;
                            // Forget the task once it has finished, so a long crawl does not keep every request in memory.
                            if (response && response.options) trackedTasks.delete(response.options);
                            try {
                                if (aborted) return;
                                if (error) {
                                    writeResult(makeErrorItem(index, pageUrl, depth, discoveredFrom, error, response, durationMs));
                                    return;
                                }
                                const details = extractPageDetails(response, selector, pageUrl);
                                if (mode === "spider") {
                                    const finalUrl = response.url || pageUrl;
                                    if (depth === 0) {
                                        // The start page may redirect (example.com -> www.example.com): accept the final host too.
                                        try {
                                            spiderRoots.add(stripWww(new URL(finalUrl).hostname));
                                        } catch { /* keep the original root */ }
                                    }
                                    try {
                                        visited.add(visitedKey(finalUrl));
                                    } catch { /* ignore unparsable final URL */ }
                                    if (typeof details.$ === "function" && depth < maxDepth) {
                                        const links = extractSameDomainLinks(details.$, finalUrl, spiderRoots, includeSubdomains, ignoreQuery);
                                        const ownKey = visitedKey(pageUrl);
                                        for (const link of links) {
                                            const linkKey = visitedKey(link);
                                            if (linkKey !== ownKey) inlinkCounts.set(linkKey, (inlinkCounts.get(linkKey) || 0) + 1);
                                        }
                                        for (const link of links) {
                                            if (enqueued >= maxPages) break;
                                            enqueuePage(link, depth + 1, pageUrl);
                                        }
                                    }
                                }
                                writeResult(makeSuccessItem(index, pageUrl, depth, discoveredFrom, response, details, durationMs));
                            } finally {
                                done();
                            }
                        },
                    });
                })
                .catch(err => {
                    if (!aborted) writeResult(makeErrorItem(index, pageUrl, depth, discoveredFrom, err, null, 0));
                })
                .finally(() => {
                    pendingChecks -= 1;
                    maybeFinish();
                });
        };

        const enqueuePage = (pageUrl, depth, discoveredFrom) => {
            let key;
            try {
                key = visitedKey(pageUrl);
            } catch {
                return false;
            }
            if (aborted || visited.has(key) || enqueued >= maxPages) return false;
            visited.add(key);
            rowUrlByKey.set(key, pageUrl);
            const index = enqueued;
            enqueued += 1;
            scheduleTask(pageUrl, index, depth, discoveredFrom);
            return true;
        };

        if (mode === "spider") {
            writeEvent({ type: "start", mode: "spider", total: 1, maxPages, maxDepth });
            enqueuePage(spiderStartUrl, 0, null);
        } else {
            enqueued = listUrls.length;
            writeEvent({ type: "start", mode: "list", total: listUrls.length });
            listUrls.forEach((url, index) => {
                let valid = false;
                try {
                    const parsed = new URL(url);
                    valid = parsed.protocol === "http:" || parsed.protocol === "https:";
                } catch { /* invalid */ }
                if (!valid) {
                    writeResult(makeErrorItem(
                        index, url, 0, null,
                        Object.assign(new Error("Invalid URL. Make sure it starts with http:// or https://."), { code: "ERR_INVALID_URL" }),
                        null, 0
                    ));
                    return;
                }
                scheduleTask(url, index, 0, null);
            });
        }
        maybeFinish();
    }

    const server = http.createServer((req, res) => {
        for (const [header, value] of Object.entries(SECURITY_HEADERS)) {
            res.setHeader(header, value);
        }

        const address = server.address();
        const actualPort = address && typeof address === "object" ? address.port : configuredPort;

        if (!isAllowedHostHeader(req.headers.host, allowedHostnames, actualPort)) {
            sendJson(res, 403, { error: "Forbidden Host header." });
            return;
        }
        if (!isAllowedOriginHeader(req.headers.origin, allowedHostnames, req.headers.host, actualPort)) {
            sendJson(res, 403, { error: "Forbidden Origin header." });
            return;
        }
        const fetchSite = req.headers["sec-fetch-site"];
        if (typeof fetchSite === "string" && fetchSite !== "same-origin" && fetchSite !== "none") {
            sendJson(res, 403, { error: "Cross-site requests are not allowed." });
            return;
        }
        if (authPassword) {
            const remote = req.socket.remoteAddress || "unknown";
            const lockedMs = authLockRemainingMs(remote);
            if (lockedMs > 0) {
                const body = JSON.stringify({ error: "Too many failed authentication attempts. Try again later." });
                res.writeHead(429, {
                    "Retry-After": String(Math.ceil(lockedMs / 1000)),
                    "Content-Type": "application/json; charset=utf-8",
                    "Content-Length": Buffer.byteLength(body),
                });
                res.end(body);
                return;
            }
            if (!isBasicAuthValid(req.headers.authorization, authUser, authPassword)) {
                // A request with no credentials is the browser's normal first visit, not a guess.
                if (req.headers.authorization) recordAuthFailure(remote);
                const body = JSON.stringify({ error: "Authentication required." });
                res.writeHead(401, {
                    "WWW-Authenticate": 'Basic realm="Node Crawler Workbench"',
                    "Content-Type": "application/json; charset=utf-8",
                    "Content-Length": Buffer.byteLength(body),
                });
                res.end(body);
                return;
            }
        }

        const reqUrl = new URL(req.url || "/", `http://${req.headers.host}`);

        if (req.method === "GET" && reqUrl.pathname === "/api/health") {
            sendJson(res, 200, { ok: true, service: "node-crawler-workbench" });
            return;
        }

        if (req.method === "GET" && reqUrl.pathname === "/favicon.ico") {
            res.writeHead(204);
            res.end();
            return;
        }

        if (req.method === "POST" && reqUrl.pathname === "/api/crawl") {
            handleCrawl(req, res).catch(err => {
                if (!res.headersSent) {
                    sendJson(res, 500, { error: err.message || "Internal server error" });
                } else if (!res.writableEnded) {
                    res.end();
                }
            });
            return;
        }

        if (req.method === "GET" && STATIC_FILES.has(reqUrl.pathname)) {
            const entry = STATIC_FILES.get(reqUrl.pathname);
            const fullPath = path.join(PUBLIC_DIR, entry.file);
            fs.readFile(fullPath, (err, content) => {
                if (err) {
                    sendJson(res, 500, { error: "Failed to load UI asset" });
                    return;
                }
                if (entry.isHtml) {
                    const rendered = content
                        .toString("utf8")
                        .replace("__CRAWLER_TOKEN__", sessionToken)
                        .replace("__ALLOW_UNSAFE__", String(allowUnsafeOverrides))
                        .replace("__MAX_PAGES__", String(maxSpiderPages))
                        .replace("__MAX_URLS__", String(maxListUrls));
                    const body = Buffer.from(rendered, "utf8");
                    res.writeHead(200, {
                        "Content-Type": entry.type,
                        "Content-Length": body.length,
                        "Cache-Control": "no-store",
                    });
                    res.end(body);
                    return;
                }
                res.writeHead(200, {
                    "Content-Type": entry.type,
                    "Content-Length": content.length,
                });
                res.end(content);
            });
            return;
        }

        sendJson(res, 404, { error: "Not found" });
    });

    return { server, bindHost, configuredPort, sessionToken, allowUnsafeOverrides };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
    const { server, bindHost, configuredPort, allowUnsafeOverrides } = createWorkbenchServer();
    server.listen(configuredPort, bindHost, () => {
        const addr = server.address();
        const port = addr && typeof addr === "object" ? addr.port : configuredPort;
        console.log(`Node Crawler Workbench running at http://${bindHost}:${port}${allowUnsafeOverrides ? " (unsafe overrides enabled)" : ""}`);
    });
}
