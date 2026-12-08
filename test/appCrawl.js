import test from "ava";
import http from "http";
import { createWorkbenchServer } from "../app/server.mjs";

// End-to-end tests of POST /api/crawl against a local fake website.

function startSite(handler) {
    const hits = [];
    const server = http.createServer((req, res) => {
        hits.push(req.url);
        handler(req, res);
    });
    return new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve({ server, hits, port: server.address().port })));
}

function html(res, body) {
    res.setHeader("content-type", "text/html");
    res.end(`<html><head><title>T</title></head><body>${body}</body></html>`);
}

async function withApp(fn, config = {}) {
    const instance = createWorkbenchServer({ host: "127.0.0.1", port: 0, allowUnsafeOverrides: true, ...config });
    await new Promise(resolve => instance.server.listen(0, "127.0.0.1", resolve));
    try {
        await fn({ port: instance.server.address().port, token: instance.sessionToken });
    } finally {
        instance.server.closeAllConnections();
        await new Promise(resolve => instance.server.close(resolve));
    }
}

function crawl({ port, token }, payload) {
    const body = JSON.stringify({ blockPrivateIPs: false, rateLimit: 0, retries: 0, ...payload });
    return new Promise((resolve, reject) => {
        const req = http.request({
            host: "127.0.0.1", port, method: "POST", path: "/api/crawl",
            headers: {
                Host: `127.0.0.1:${port}`,
                "Content-Type": "application/json",
                "X-Crawler-Token": token,
                "Content-Length": Buffer.byteLength(body),
            },
        }, res => {
            let data = "";
            res.on("data", c => { data += c; });
            res.on("end", () => resolve(data.trim().split("\n").filter(Boolean).map(l => JSON.parse(l))));
        });
        req.on("error", reject);
        req.end(body);
    });
}

const resultsOf = events => events.filter(e => e.type === "result").map(e => e.item);

test("robots.txt: disallowed pages are reported as ROBOTS and never requested", async t => {
    const site = await startSite((req, res) => {
        if (req.url === "/robots.txt") return res.end("User-agent: *\nDisallow: /private/");
        if (req.url === "/") return html(res, '<a href="/open">o</a><a href="/private/secret">p</a>');
        html(res, "<h1>page</h1>");
    });
    await withApp(async app => {
        const events = await crawl(app, { mode: "spider", startUrl: `http://127.0.0.1:${site.port}/`, maxDepth: 2 });
        const items = resultsOf(events);
        const blocked = items.find(i => i.url.endsWith("/private/secret"));
        t.is(blocked.errorCode, "ROBOTS");
        t.false(blocked.ok);
        t.true(items.find(i => i.url.endsWith("/open")).ok);
        t.false(site.hits.includes("/private/secret"));
        t.is(events.at(-1).type, "done");
    });
    site.server.close();
});

test("robots.txt can be switched off", async t => {
    const site = await startSite((req, res) => {
        if (req.url === "/robots.txt") return res.end("User-agent: *\nDisallow: /");
        html(res, "<h1>page</h1>");
    });
    await withApp(async app => {
        const items = resultsOf(await crawl(app, { mode: "list", urls: [`http://127.0.0.1:${site.port}/`], respectRobots: false }));
        t.true(items[0].ok);
    });
    site.server.close();
});

test("robots.txt: a 5xx response blocks the crawl, a 404 does not", async t => {
    const broken = await startSite((req, res) => { if (req.url === "/robots.txt") { res.statusCode = 503; return res.end("no"); } html(res, "x"); });
    const missing = await startSite((req, res) => { if (req.url === "/robots.txt") { res.statusCode = 404; return res.end("no"); } html(res, "x"); });
    await withApp(async app => {
        const a = resultsOf(await crawl(app, { mode: "list", urls: [`http://127.0.0.1:${broken.port}/`] }));
        t.is(a[0].errorCode, "ROBOTS");
        t.false(broken.hits.includes("/"));
        const b = resultsOf(await crawl(app, { mode: "list", urls: [`http://127.0.0.1:${missing.port}/`] }));
        t.true(b[0].ok);
    });
    broken.server.close();
    missing.server.close();
});

test("spider follows a start-page redirect to another host name (the www bug)", async t => {
    const site = await startSite((req, res) => {
        const host = req.headers.host.split(":")[0];
        if (req.url === "/robots.txt") { res.statusCode = 404; return res.end(); }
        if (host === "127.0.0.1") { res.statusCode = 302; res.setHeader("location", `http://localhost:${site.port}/home`); return res.end(); }
        if (req.url === "/home") return html(res, '<a href="/about">about</a>');
        html(res, "<h1>about</h1>");
    });
    await withApp(async app => {
        const items = resultsOf(await crawl(app, { mode: "spider", startUrl: `http://127.0.0.1:${site.port}/`, maxDepth: 2 }));
        t.true(items.some(i => i.url.endsWith("/about") && i.ok), "the page linked from the redirected home page is crawled");
    });
    site.server.close();
});

test("a page reached through a redirect is not fetched again when linked by its final URL", async t => {
    const site = await startSite((req, res) => {
        if (req.url === "/robots.txt") { res.statusCode = 404; return res.end(); }
        if (req.url === "/") return html(res, '<a href="/old">o</a>');
        if (req.url === "/old") { res.statusCode = 301; res.setHeader("location", "/new"); return res.end(); }
        html(res, '<a href="/new">self</a>');
    });
    await withApp(async app => {
        await crawl(app, { mode: "spider", startUrl: `http://127.0.0.1:${site.port}/`, maxDepth: 3 });
        t.is(site.hits.filter(u => u === "/new").length, 1, "/new is only fetched as the redirect target of /old");
    });
    site.server.close();
});

test("cancelling stops queued requests instead of letting them run", async t => {
    // The first request never answers. Without a real cancel it would time out after 1s and the
    // queue would carry on requesting the remaining pages.
    const site = await startSite(() => { /* never answers */ });
    await withApp(async ({ port, token }) => {
        const urls = Array.from({ length: 8 }, (_, i) => `http://127.0.0.1:${site.port}/slow${i}`);
        const body = JSON.stringify({ mode: "list", urls, respectRobots: false, blockPrivateIPs: false, rateLimit: 0, maxConnections: 1, retries: 0, timeout: 1000 });
        const req = http.request({
            host: "127.0.0.1", port, method: "POST", path: "/api/crawl",
            headers: { Host: `127.0.0.1:${port}`, "Content-Type": "application/json", "X-Crawler-Token": token, "Content-Length": Buffer.byteLength(body) },
        });
        req.on("error", () => {});
        req.end(body);
        for (let i = 0; i < 100 && site.hits.length === 0; i++) await new Promise(r => setTimeout(r, 20));
        t.is(site.hits.length, 1);
        req.destroy();
        await new Promise(r => setTimeout(r, 2500));
        t.is(site.hits.length, 1, "no further requests are made after cancel");
    });
    site.server.closeAllConnections();
    site.server.close();
});

test("invalid URLs in list mode are reported without hanging the crawl", async t => {
    await withApp(async app => {
        const events = await crawl(app, { mode: "list", urls: ["not a url", "ftp://example.com/x"] });
        const items = resultsOf(events);
        t.is(items.length, 2);
        t.true(items.every(i => i.errorCode === "ERR_INVALID_URL"));
        t.is(events.at(-1).type, "done");
    });
});

test("results carry SEO fields, HTTP error statuses and inlink counts", async t => {
    const site = await startSite((req, res) => {
        if (req.url === "/robots.txt") { res.statusCode = 404; return res.end(); }
        if (req.url === "/") {
            res.setHeader("content-type", "text/html");
            return res.end(`<html><head><title>Home page title</title>
                <meta name="description" content="Home description"><link rel="canonical" href="http://127.0.0.1/elsewhere">
                <meta name="robots" content="noindex,follow"></head>
                <body><h1>Home</h1><h1>Again</h1><img src="a.png"><img src="b.png" alt="b">
                <a href="/a">a</a><a href="/b">b</a><a href="/gone">gone</a></body></html>`);
        }
        if (req.url === "/a") return html(res, '<h1>A</h1><a href="/b">b</a>');
        if (req.url === "/b") return html(res, "<h1>B</h1>");
        res.statusCode = 404;
        res.end("not found");
    });
    await withApp(async app => {
        const events = await crawl(app, { mode: "spider", startUrl: `http://127.0.0.1:${site.port}/`, maxDepth: 2 });
        const items = resultsOf(events);
        const base = `http://127.0.0.1:${site.port}`;
        const home = items.find(i => i.url === `${base}/`);
        t.is(home.canonical, "http://127.0.0.1/elsewhere");
        t.true(/noindex/.test(home.robotsMeta));
        t.deepEqual(home.h1s, ["Home", "Again"]);
        t.is(home.imgCount, 2);
        t.is(home.imgNoAlt, 1);
        t.true(home.wordCount > 0);

        const gone = items.find(i => i.url === `${base}/gone`);
        t.false(gone.ok);
        t.is(gone.statusCode, 404);

        const inlinks = events.find(e => e.type === "inlinks");
        t.truthy(inlinks, "an inlinks event is sent in spider mode");
        t.is(inlinks.counts[`${base}/b`], 2);
        t.is(inlinks.counts[`${base}/a`], 1);
        t.is(events.at(-1).type, "done");
    });
    site.server.close();
});

test("a spider crawl can go well past the old 500-page limit", async t => {
    const count = 700;
    const site = await startSite((req, res) => {
        if (req.url === "/robots.txt") { res.statusCode = 404; return res.end(); }
        if (req.url === "/") {
            const links = Array.from({ length: count }, (_, i) => `<a href="/p/${i}">p${i}</a>`).join("");
            return html(res, links);
        }
        html(res, "<h1>page</h1>");
    });
    await withApp(async app => {
        const events = await crawl(app, { mode: "spider", startUrl: `http://127.0.0.1:${site.port}/`, maxPages: 1000, maxDepth: 1 });
        const items = resultsOf(events);
        t.is(items.length, count + 1);
        t.true(items.every(i => i.ok));
        t.is(new Set(items.map(i => i.url)).size, count + 1);
        t.is(events.at(-1).type, "done");
        t.is(events.at(-1).total, count + 1);
    });
    site.server.close();
});

test("the page and URL limits are configurable", async t => {
    const site = await startSite((req, res) => {
        if (req.url === "/robots.txt") { res.statusCode = 404; return res.end(); }
        if (req.url === "/") return html(res, Array.from({ length: 30 }, (_, i) => `<a href="/p/${i}">p</a>`).join(""));
        html(res, "<h1>page</h1>");
    });
    await withApp(async app => {
        const spider = resultsOf(await crawl(app, { mode: "spider", startUrl: `http://127.0.0.1:${site.port}/`, maxPages: 5000, maxDepth: 1 }));
        t.is(spider.length, 10, "maxPages is clamped to the server limit");

        const urls = Array.from({ length: 4 }, (_, i) => `http://127.0.0.1:${site.port}/p/${i}`);
        const body = JSON.stringify({ mode: "list", urls, blockPrivateIPs: false });
        const status = await new Promise((resolve, reject) => {
            const req = http.request({
                host: "127.0.0.1", port: app.port, method: "POST", path: "/api/crawl",
                headers: { Host: `127.0.0.1:${app.port}`, "Content-Type": "application/json", "X-Crawler-Token": app.token, "Content-Length": Buffer.byteLength(body) },
            }, res => { res.resume(); res.on("end", () => resolve(res.statusCode)); });
            req.on("error", reject);
            req.end(body);
        });
        t.is(status, 400, "a list longer than the limit is rejected");
    }, { maxSpiderPages: 10, maxListUrls: 3 });
    site.server.close();
});
