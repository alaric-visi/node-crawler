import test from "ava";
import http from "http";
import { createWorkbenchServer } from "../web/server.mjs";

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
