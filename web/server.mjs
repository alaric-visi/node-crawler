import http from "http";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import Crawler from "../dist/index.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, "public");

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || "127.0.0.1";
const MAX_BODY_BYTES = 1024 * 1024; // 1 MB
const MAX_URLS = 100;
const MAX_SPIDER_PAGES = 500;

const SKIP_EXTENSIONS = /\.(?:png|jpe?g|gif|webp|svg|ico|bmp|avif|pdf|zip|tar|gz|tgz|rar|7z|mp4|webm|mp3|wav|ogg|woff2?|ttf|eot|css|mjs|cjs|js|json|xml)$/i;

const STATIC_FILES = new Map([
    ["/", { file: "index.html", type: "text/html; charset=utf-8" }],
    ["/index.html", { file: "index.html", type: "text/html; charset=utf-8" }],
    ["/styles.css", { file: "styles.css", type: "text/css; charset=utf-8" }],
    ["/app.js", { file: "app.js", type: "application/javascript; charset=utf-8" }],
]);

function sendJson(res, statusCode, payload) {
    const body = JSON.stringify(payload);
    res.writeHead(statusCode, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Length": Buffer.byteLength(body),
    });
    res.end(body);
}

function readJsonBody(req) {
    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks = [];
        req.on("data", chunk => {
            size += chunk.length;
            if (size > MAX_BODY_BYTES) {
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

function isSameDomain(candidateHostname, rootHostname, includeSubdomains) {
    const cand = candidateHostname.toLowerCase();
    const root = rootHostname.toLowerCase();
    if (cand === root) return true;
    if (!includeSubdomains) return false;
    const base = root.startsWith("www.") ? root.slice(4) : root;
    return cand === base || cand.endsWith(`.${base}`);
}

function extractSameDomainLinks($, baseUrl, rootHostname, includeSubdomains, ignoreQuery) {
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
        if (!isSameDomain(resolved.hostname, rootHostname, includeSubdomains)) return;
        if (SKIP_EXTENSIONS.test(resolved.pathname)) return;

        const normalized = normalizeUrl(resolved.toString(), ignoreQuery);
        if (!normalized || seenOnPage.has(normalized)) return;
        seenOnPage.add(normalized);
        found.push(normalized);
    });

    return found;
}

function extractPageDetails(response, selector) {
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
    };
}

function makeErrorItem(index, url, depth, discoveredFrom, error, response, durationMs) {
    return {
        index,
        url,
        depth,
        discoveredFrom,
        ok: false,
        statusCode: response?.statusCode ?? null,
        error: error.message || String(error),
        errorCode: error.code || null,
        durationMs,
        title: "",
        h1: "",
        h1s: [],
        metaDescription: "",
        contentType: "",
        bytes: 0,
        matches: [],
        headers: {},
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
    };
}

async function handleCrawl(req, res) {
    let payload;
    try {
        payload = await readJsonBody(req);
    } catch (err) {
        sendJson(res, err.statusCode || 400, { error: err.message });
        return;
    }

    const mode = payload.mode === "spider" ? "spider" : "list";
    const selector = typeof payload.selector === "string" ? payload.selector.trim() : "";
    const blockPrivateIPs = payload.blockPrivateIPs !== false;
    const rejectUnauthorized = payload.rejectUnauthorized !== false;
    const maxConnections = clampNumber(payload.maxConnections, 5, 1, 20);
    const rateLimit = clampNumber(payload.rateLimit, 0, 0, 10000);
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
        maxPages = clampNumber(payload.maxPages, 25, 1, MAX_SPIDER_PAGES);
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
        if (listUrls.length > MAX_URLS) {
            sendJson(res, 400, { error: `Too many URLs (maximum ${MAX_URLS} per crawl).` });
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

    req.on("close", () => {
        aborted = true;
    });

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
    };
    if (userAgent) {
        crawlerOptions.userAgents = userAgent;
    }

    const crawler = new Crawler(crawlerOptions);
    let finished = false;
    const finish = () => {
        if (finished) return;
        finished = true;
        writeEvent({
            type: "done",
            mode,
            total: enqueued,
            completed,
            durationMs: Date.now() - startedAt,
        });
        if (!res.writableEnded) res.end();
    };

    crawler.on("drain", finish);

    if (mode === "spider") {
        const visited = new Set();
        writeEvent({ type: "start", mode: "spider", total: 1, maxPages, maxDepth });

        const enqueuePage = (pageUrl, depth, discoveredFrom) => {
            if (aborted || visited.has(pageUrl) || enqueued >= maxPages) return false;
            visited.add(pageUrl);
            const index = enqueued;
            enqueued += 1;
            const taskStart = Date.now();

            crawler.add({
                url: pageUrl,
                callback: (error, response, done) => {
                    completed += 1;
                    const durationMs = Date.now() - taskStart;

                    if (!aborted) {
                        if (error) {
                            writeEvent({
                                type: "result",
                                completed,
                                total: enqueued,
                                queueSize: Math.max(crawler.queueSize - 1, 0),
                                item: makeErrorItem(index, pageUrl, depth, discoveredFrom, error, response, durationMs),
                            });
                        } else {
                            const details = extractPageDetails(response, selector);
                            const finalUrl = response.url || pageUrl;

                            // Follow same-domain links internally without returning raw link lists.
                            if (typeof details.$ === "function" && depth < maxDepth) {
                                const links = extractSameDomainLinks(
                                    details.$,
                                    finalUrl,
                                    rootHostname,
                                    includeSubdomains,
                                    ignoreQuery
                                );
                                for (const link of links) {
                                    if (enqueued >= maxPages) break;
                                    enqueuePage(link, depth + 1, pageUrl);
                                }
                            }

                            writeEvent({
                                type: "result",
                                completed,
                                total: enqueued,
                                queueSize: Math.max(crawler.queueSize - 1, 0),
                                item: makeSuccessItem(index, pageUrl, depth, discoveredFrom, response, details, durationMs),
                            });
                        }
                    }

                    done();
                },
            });
            return true;
        };

        enqueuePage(spiderStartUrl, 0, null);
    } else {
        enqueued = listUrls.length;
        writeEvent({ type: "start", mode: "list", total: listUrls.length });

        listUrls.forEach((url, index) => {
            const taskStart = Date.now();
            crawler.add({
                url,
                callback: (error, response, done) => {
                    completed += 1;
                    const durationMs = Date.now() - taskStart;

                    if (!aborted) {
                        const item = error
                            ? makeErrorItem(index, url, 0, null, error, response, durationMs)
                            : makeSuccessItem(index, url, 0, null, response, extractPageDetails(response, selector), durationMs);

                        writeEvent({
                            type: "result",
                            completed,
                            total: listUrls.length,
                            queueSize: Math.max(crawler.queueSize - 1, 0),
                            item,
                        });
                    }

                    done();
                },
            });
        });

        setImmediate(() => {
            if (crawler.queueSize === 0 && completed === 0) {
                writeEvent({
                    type: "result",
                    completed: listUrls.length,
                    total: listUrls.length,
                    queueSize: 0,
                    item: makeErrorItem(
                        0,
                        listUrls[0],
                        0,
                        null,
                        Object.assign(new Error("No valid URLs were scheduled. Make sure URLs include http:// or https://."), { code: "ERR_INVALID_URL" }),
                        null,
                        Date.now() - startedAt
                    ),
                });
                finish();
            }
        });
    }
}

const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

    if (req.method === "GET" && reqUrl.pathname === "/api/health") {
        sendJson(res, 200, { ok: true, service: "node-crawler-workbench" });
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

server.listen(PORT, HOST, () => {
    console.log(`Node Crawler Workbench running at http://${HOST}:${PORT}`);
});
