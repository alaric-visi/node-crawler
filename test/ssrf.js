import test from "ava";
import http from "http";
import { testCb } from "./lib/avaTestCb.js";
import nock from "nock";
import http2Wrapper from "http2-wrapper";
import Crawler from "../dist/index.js";

test.before(() => {
    nock.cleanAll();
});

test("blockPrivateIPs defaults to true", t => {
    const crawler = new Crawler();
    t.is(crawler.options.blockPrivateIPs, true);
});

testCb(test, "blocks loopback requests by default when blockPrivateIPs is omitted", t => {
    const crawler = new Crawler({ retries: 0, jQuery: false });
    crawler.add({
        url: "http://127.0.0.1:8123/",
        callback: (error, _res, done) => {
            t.truthy(error);
            t.is(error.code, "ERR_SSRF_BLOCKED");
            done();
            t.end();
        },
    });
});

testCb(test, "allows loopback requests when blockPrivateIPs is explicitly set to false", t => {
    nock("http://127.0.0.1:8123").get("/").reply(200, "local ok");
    const crawler = new Crawler({ blockPrivateIPs: false, retries: 0, jQuery: false });
    crawler.add({
        url: "http://127.0.0.1:8123/",
        callback: (error, res, done) => {
            t.is(error, null);
            t.is(res.statusCode, 200);
            t.is(res.body, "local ok");
            done();
            t.end();
        },
    });
});

const blockedUrls = [
    "http://127.0.0.1/",
    "http://localhost/",
    "http://sub.localhost/",
    "http://[::1]/",
    "http://10.0.0.1/",
    "http://172.16.0.1/",
    "http://192.168.1.1/",
    "http://169.254.169.254/latest/meta-data/",
    "http://0.0.0.0/",
    "http://100.64.0.1/",
    "http://[::ffff:127.0.0.1]/",
    "http://[::ffff:169.254.169.254]/",
    "http://[fc00::1]/",
    "http://[fd12:3456::1]/",
    "http://[fe80::1]/",
    "http://0x7f000001/",
    "http://2130706433/",
];

for (const blockedUrl of blockedUrls) {
    testCb(test, `blocks ${blockedUrl} when blockPrivateIPs is true`, t => {
        // Use retries: 2 to also verify SSRF errors fail fast without retrying.
        const crawler = new Crawler({
            blockPrivateIPs: true,
            retries: 2,
            retryInterval: 5000,
            jQuery: false,
        });
        crawler.add({
            url: blockedUrl,
            callback: (error, res, done) => {
                t.truthy(error);
                t.is(error.code, "ERR_SSRF_BLOCKED");
                t.is(res.options.retries, 2);
                done();
                t.end();
            },
        });
    });
}

testCb(test, "allows public URLs when blockPrivateIPs is true", t => {
    nock("https://public-ssrf-test.example.com").get("/ok").reply(200, "public ok");
    const crawler = new Crawler({ blockPrivateIPs: true, retries: 0, jQuery: false });
    crawler.add({
        url: "https://public-ssrf-test.example.com/ok",
        callback: (error, res, done) => {
            t.is(error, null);
            t.is(res.statusCode, 200);
            t.is(res.body, "public ok");
            done();
            t.end();
        },
    });
});

testCb(test, "blocks redirects from a public URL to a private IP", t => {
    nock("https://redirect-ssrf-test.example.com")
        .get("/start")
        .reply(302, "", { Location: "http://169.254.169.254/latest/meta-data/" });

    const crawler = new Crawler({ blockPrivateIPs: true, retries: 0, jQuery: false });
    crawler.add({
        url: "https://redirect-ssrf-test.example.com/start",
        callback: (error, _res, done) => {
            t.truthy(error);
            t.is(error.code, "ERR_SSRF_BLOCKED");
            done();
            t.end();
        },
    });
});

testCb(test, "blocks hostname whose DNS resolves to a private IP", t => {
    const crawler = new Crawler({ blockPrivateIPs: true, retries: 0, jQuery: false });
    crawler.add({
        url: "http://rebind.example.com/",
        dnsLookup: (_hostname, options, cb) => {
            const callback = typeof options === "function" ? options : cb;
            if (typeof options === "object" && options && options.all) {
                callback(null, [
                    { address: "93.184.216.34", family: 4 },
                    { address: "127.0.0.1", family: 4 },
                ]);
            } else {
                callback(null, "127.0.0.1", 4);
            }
        },
        callback: (error, _res, done) => {
            t.truthy(error);
            t.is(error.code, "ERR_SSRF_BLOCKED");
            done();
            t.end();
        },
    });
});

testCb(test, "http2: true blocks hostname whose DNS resolves to a private IP", t => {
    const crawler = new Crawler({ blockPrivateIPs: true, retries: 0, jQuery: false });
    crawler.add({
        url: "https://rebind-h2.example.com/",
        http2: true,
        dnsLookup: (_hostname, options, cb) => {
            const callback = typeof options === "function" ? options : cb;
            if (typeof options === "object" && options && options.all) {
                callback(null, [{ address: "127.0.0.1", family: 4 }]);
            } else {
                callback(null, "127.0.0.1", 4);
            }
        },
        callback: (error, _res, done) => {
            t.truthy(error);
            t.is(error.code, "ERR_SSRF_BLOCKED");
            done();
            t.end();
        },
    });
});

testCb(test, "http2: true still surfaces ERR_SSRF_BLOCKED when ALPN is cached", t => {
    http2Wrapper.auto.protocolCache.set("rebind-cached-h2.example.com:443:h2,http/1.1", "h2");
    const crawler = new Crawler({ blockPrivateIPs: true, retries: 0, jQuery: false });
    crawler.add({
        url: "https://rebind-cached-h2.example.com/",
        http2: true,
        dnsLookup: (_hostname, options, cb) => {
            const callback = typeof options === "function" ? options : cb;
            if (typeof options === "object" && options && options.all) {
                callback(null, [{ address: "127.0.0.1", family: 4 }]);
            } else {
                callback(null, "127.0.0.1", 4);
            }
        },
        callback: (error, _res, done) => {
            t.truthy(error);
            t.is(error.code, "ERR_SSRF_BLOCKED");
            done();
            t.end();
        },
    });
});

testCb(test, "proxy: blocks hostname whose local DNS resolves to a private IP before hitting proxy", t => {
    let proxyHit = false;
    const proxyServer = http.createServer();
    proxyServer.on("connect", (_req, socket) => {
        proxyHit = true;
        socket.end("HTTP/1.1 200 Connection Established\r\n\r\n");
    });

    proxyServer.listen(0, "127.0.0.1", () => {
        const port = proxyServer.address().port;
        const crawler = new Crawler({ blockPrivateIPs: true, retries: 0, jQuery: false });
        crawler.add({
            url: "https://rebind-proxy.example.com/",
            proxy: `http://127.0.0.1:${port}`,
            dnsLookup: (_hostname, options, cb) => {
                const callback = typeof options === "function" ? options : cb;
                if (typeof options === "object" && options && options.all) {
                    callback(null, [{ address: "169.254.169.254", family: 4 }]);
                } else {
                    callback(null, "169.254.169.254", 4);
                }
            },
            callback: (error, _res, done) => {
                t.truthy(error);
                t.is(error.code, "ERR_SSRF_BLOCKED");
                t.false(proxyHit);
                done();
                proxyServer.close(() => t.end());
            },
        });
    });
});

const failingLookup = (_hostname, options, cb) => {
    const callback = typeof options === "function" ? options : cb;
    const err = Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" });
    callback(err);
};

testCb(test, "proxy: fails closed when the target cannot be resolved locally", t => {
    let proxyHit = false;
    const proxyServer = http.createServer();
    proxyServer.on("connect", (_req, socket) => {
        proxyHit = true;
        socket.end("HTTP/1.1 200 Connection Established\r\n\r\n");
    });

    proxyServer.listen(0, "127.0.0.1", () => {
        const port = proxyServer.address().port;
        const crawler = new Crawler({ blockPrivateIPs: true, retries: 0, jQuery: false });
        crawler.add({
            url: "https://internal-only.example.com/",
            proxy: `http://127.0.0.1:${port}`,
            dnsLookup: failingLookup,
            callback: (error, _res, done) => {
                t.truthy(error);
                t.is(error.code, "ERR_SSRF_BLOCKED");
                t.false(proxyHit);
                done();
                proxyServer.close(() => t.end());
            },
        });
    });
});
