import test from "ava";
import http from "http";
import { createWorkbenchServer } from "../app/server.mjs";

function request(port, { method = "GET", path = "/", headers = {}, body = null } = {}) {
    return new Promise((resolve, reject) => {
        const req = http.request(
            {
                host: "127.0.0.1",
                port,
                method,
                path,
                headers: {
                    Host: `127.0.0.1:${port}`,
                    ...headers,
                },
            },
            res => {
                const chunks = [];
                res.on("data", c => chunks.push(c));
                res.on("end", () => {
                    resolve({
                        statusCode: res.statusCode,
                        headers: res.headers,
                        body: Buffer.concat(chunks).toString("utf8"),
                    });
                });
            }
        );
        req.on("error", reject);
        if (body !== null) {
            req.write(body);
        }
        req.end();
    });
}

async function withServer(config, fn) {
    const instance = createWorkbenchServer({ host: "127.0.0.1", port: 0, ...config });
    await new Promise(resolve => instance.server.listen(0, "127.0.0.1", resolve));
    const port = instance.server.address().port;
    try {
        await fn({ port, ...instance });
    } finally {
        await new Promise(resolve => instance.server.close(resolve));
    }
}

test("rejects non-JSON Content-Type on POST /api/crawl (415)", async t => {
    await withServer({}, async ({ port, sessionToken }) => {
        const res = await request(port, {
            method: "POST",
            path: "/api/crawl",
            headers: {
                "Content-Type": "text/plain",
                "X-Crawler-Token": sessionToken,
            },
            body: JSON.stringify({ mode: "list", urls: ["https://example.com"] }),
        });
        t.is(res.statusCode, 415);
    });
});

test("rejects mismatched Host header (DNS rebinding protection, 403)", async t => {
    await withServer({}, async ({ port, sessionToken }) => {
        const res = await request(port, {
            method: "POST",
            path: "/api/crawl",
            headers: {
                Host: `evil.example.com:${port}`,
                "Content-Type": "application/json",
                "X-Crawler-Token": sessionToken,
            },
            body: JSON.stringify({ mode: "list", urls: ["https://example.com"] }),
        });
        t.is(res.statusCode, 403);

        const htmlRes = await request(port, {
            method: "GET",
            path: "/",
            headers: { Host: `evil.example.com:${port}` },
        });
        t.is(htmlRes.statusCode, 403);
    });
});

test("rejects cross-origin Origin and Sec-Fetch-Site headers (403)", async t => {
    await withServer({}, async ({ port, sessionToken }) => {
        const originRes = await request(port, {
            method: "POST",
            path: "/api/crawl",
            headers: {
                Origin: "https://evil.example.com",
                "Content-Type": "application/json",
                "X-Crawler-Token": sessionToken,
            },
            body: JSON.stringify({ mode: "list", urls: ["https://example.com"] }),
        });
        t.is(originRes.statusCode, 403);

        const fetchSiteRes = await request(port, {
            method: "POST",
            path: "/api/crawl",
            headers: {
                "Sec-Fetch-Site": "cross-site",
                "Content-Type": "application/json",
                "X-Crawler-Token": sessionToken,
            },
            body: JSON.stringify({ mode: "list", urls: ["https://example.com"] }),
        });
        t.is(fetchSiteRes.statusCode, 403);
    });
});

test("rejects missing or invalid X-Crawler-Token (403)", async t => {
    await withServer({}, async ({ port }) => {
        const missing = await request(port, {
            method: "POST",
            path: "/api/crawl",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ mode: "list", urls: ["https://example.com"] }),
        });
        t.is(missing.statusCode, 403);

        const wrong = await request(port, {
            method: "POST",
            path: "/api/crawl",
            headers: {
                "Content-Type": "application/json",
                "X-Crawler-Token": "0".repeat(64),
            },
            body: JSON.stringify({ mode: "list", urls: ["https://example.com"] }),
        });
        t.is(wrong.statusCode, 403);
    });
});

test("blocks blockPrivateIPs: false and rejectUnauthorized: false by default (403)", async t => {
    await withServer({}, async ({ port, sessionToken }) => {
        const ssrfOverride = await request(port, {
            method: "POST",
            path: "/api/crawl",
            headers: {
                "Content-Type": "application/json",
                "X-Crawler-Token": sessionToken,
            },
            body: JSON.stringify({
                mode: "list",
                urls: ["https://example.com"],
                blockPrivateIPs: false,
            }),
        });
        t.is(ssrfOverride.statusCode, 403);

        const tlsOverride = await request(port, {
            method: "POST",
            path: "/api/crawl",
            headers: {
                "Content-Type": "application/json",
                "X-Crawler-Token": sessionToken,
            },
            body: JSON.stringify({
                mode: "list",
                urls: ["https://example.com"],
                rejectUnauthorized: false,
            }),
        });
        t.is(tlsOverride.statusCode, 403);
    });
});

test("injects per-process token into index.html and permits valid same-origin request", async t => {
    await withServer({}, async ({ port, sessionToken }) => {
        const htmlRes = await request(port, { method: "GET", path: "/" });
        t.is(htmlRes.statusCode, 200);
        t.is(htmlRes.headers["cache-control"], "no-store");
        t.true(htmlRes.body.includes(`<meta name="crawler-token" content="${sessionToken}"`));
        t.true(htmlRes.body.includes(`<meta name="crawler-allow-unsafe" content="false"`));

        const crawlRes = await request(port, {
            method: "POST",
            path: "/api/crawl",
            headers: {
                Origin: `http://127.0.0.1:${port}`,
                "Sec-Fetch-Site": "same-origin",
                "Content-Type": "application/json",
                "X-Crawler-Token": sessionToken,
            },
            body: JSON.stringify({
                mode: "list",
                urls: [`http://127.0.0.1:${port}/api/health`],
            }),
        });
        t.is(crawlRes.statusCode, 200);
        t.true(crawlRes.body.includes("ERR_SSRF_BLOCKED"));
    });
});

test("refuses non-loopback host bindings without AUTH_PASSWORD", t => {
    for (const host of ["0.0.0.0", "::", "192.168.1.50"]) {
        t.throws(
            () => createWorkbenchServer({ host, authPassword: "" }),
            { message: /Refusing to bind to non-loopback host/ }
        );
    }
});

test("permits non-loopback host when AUTH_PASSWORD is set and enforces Basic Auth", async t => {
    await withServer({ host: "0.0.0.0", authUser: "mike", authPassword: "strong-secret-password" }, async ({ port, sessionToken }) => {
        const unauth = await request(port, { method: "GET", path: "/" });
        t.is(unauth.statusCode, 401);
        t.true(String(unauth.headers["www-authenticate"]).startsWith("Basic "));

        const wrongAuth = await request(port, {
            method: "GET",
            path: "/",
            headers: {
                Authorization: `Basic ${Buffer.from("mike:wrong").toString("base64")}`,
            },
        });
        t.is(wrongAuth.statusCode, 401);

        const okAuth = await request(port, {
            method: "GET",
            path: "/",
            headers: {
                Authorization: `Basic ${Buffer.from("mike:strong-secret-password").toString("base64")}`,
            },
        });
        t.is(okAuth.statusCode, 200);
        t.true(okAuth.body.includes(sessionToken));

        const apiUnauth = await request(port, {
            method: "POST",
            path: "/api/crawl",
            headers: {
                "Content-Type": "application/json",
                "X-Crawler-Token": sessionToken,
            },
            body: JSON.stringify({ mode: "list", urls: ["https://example.com"] }),
        });
        t.is(apiUnauth.statusCode, 401);
    });
});

test("sets strict security headers on HTML, static assets, and API responses", async t => {
    await withServer({}, async ({ port }) => {
        for (const path of ["/", "/styles.css", "/app.js", "/api/health"]) {
            const res = await request(port, { method: "GET", path });
            t.is(res.statusCode, 200);
            t.is(res.headers["x-content-type-options"], "nosniff");
            t.is(res.headers["x-frame-options"], "DENY");
            t.is(res.headers["referrer-policy"], "no-referrer");
            const csp = String(res.headers["content-security-policy"] || "");
            t.true(csp.includes("default-src 'self'"));
            t.true(csp.includes("script-src 'self'"));
            t.true(csp.includes("style-src 'self'"));
            t.true(csp.includes("frame-ancestors 'none'"));
            t.false(csp.includes("unsafe-inline"));
        }
    });
});

test("locks out a client after repeated failed Basic Auth attempts (429), even with correct credentials", async t => {
    await withServer({ host: "0.0.0.0", authUser: "mike", authPassword: "strong-secret-password" }, async ({ port }) => {
        const bad = { Authorization: `Basic ${Buffer.from("mike:wrong").toString("base64")}` };
        for (let i = 0; i < 5; i++) {
            const res = await request(port, { method: "GET", path: "/", headers: bad });
            t.is(res.statusCode, 401);
        }
        const locked = await request(port, {
            method: "GET",
            path: "/",
            headers: { Authorization: `Basic ${Buffer.from("mike:strong-secret-password").toString("base64")}` },
        });
        t.is(locked.statusCode, 429);
        t.truthy(locked.headers["retry-after"]);
    });
});

test("a visit with no credentials does not count towards the lockout", async t => {
    await withServer({ host: "0.0.0.0", authUser: "mike", authPassword: "strong-secret-password" }, async ({ port }) => {
        for (let i = 0; i < 10; i++) {
            const res = await request(port, { method: "GET", path: "/" });
            t.is(res.statusCode, 401);
        }
        const ok = await request(port, {
            method: "GET",
            path: "/",
            headers: { Authorization: `Basic ${Buffer.from("mike:strong-secret-password").toString("base64")}` },
        });
        t.is(ok.statusCode, 200);
    });
});

test("limits simultaneous crawls (429) and frees the slot when the client disconnects", async t => {
    // A target that accepts connections but never answers keeps the first crawl running.
    const sockets = new Set();
    const hang = http.createServer(() => {});
    hang.on("connection", s => sockets.add(s));
    await new Promise(resolve => hang.listen(0, "127.0.0.1", resolve));
    const hangPort = hang.address().port;

    await withServer({ maxConcurrentCrawls: 1, allowUnsafeOverrides: true }, async ({ port, sessionToken }) => {
        const crawlBody = JSON.stringify({
            mode: "list",
            urls: [`http://127.0.0.1:${hangPort}/`],
            blockPrivateIPs: false,
            timeout: 30000,
            retries: 0,
        });
        const headers = {
            "Content-Type": "application/json",
            "X-Crawler-Token": sessionToken,
        };

        const first = http.request({
            host: "127.0.0.1",
            port,
            method: "POST",
            path: "/api/crawl",
            headers: { Host: `127.0.0.1:${port}`, ...headers, "Content-Length": Buffer.byteLength(crawlBody) },
        });
        first.on("error", () => {});
        first.end(crawlBody);
        await new Promise(resolve => {
            const timer = setInterval(() => {
                if (sockets.size > 0) {
                    clearInterval(timer);
                    resolve();
                }
            }, 20);
        });

        const second = await request(port, { method: "POST", path: "/api/crawl", headers, body: crawlBody });
        t.is(second.statusCode, 429);

        first.destroy();
        let freed = false;
        for (let i = 0; i < 50 && !freed; i++) {
            await new Promise(resolve => setTimeout(resolve, 50));
            const retry = await request(port, { method: "POST", path: "/api/crawl", headers, body: "{}" });
            freed = retry.statusCode !== 429; // 400 (no URLs) means the slot was released
        }
        t.true(freed);
    });

    for (const s of sockets) s.destroy();
    await new Promise(resolve => hang.close(resolve));
});

test("serves every module that the front-end script imports", async t => {
    await withServer({}, async ({ port }) => {
        const app = await request(port, { path: "/app.js" });
        const imports = [...app.body.matchAll(/from\s+"\.\/([\w.-]+)"/g)].map(m => `/${m[1]}`);
        t.true(imports.length >= 2);
        for (const path of imports) {
            const res = await request(port, { path });
            t.is(res.statusCode, 200, `${path} should be served`);
            t.regex(String(res.headers["content-type"]), /javascript/);
        }
    });
});

test("tells the page which crawl limits apply", async t => {
    await withServer({ maxSpiderPages: 1234, maxListUrls: 56 }, async ({ port }) => {
        const res = await request(port, { path: "/" });
        t.regex(res.body, /name="crawler-max-pages" content="1234"/);
        t.regex(res.body, /name="crawler-max-urls" content="56"/);
    });
    await withServer({ maxSpiderPages: 10_000_000 }, async ({ port }) => {
        const res = await request(port, { path: "/" });
        t.regex(res.body, /name="crawler-max-pages" content="50000"/, "the hard ceiling applies");
    });
});
