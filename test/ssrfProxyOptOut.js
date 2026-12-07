import test from "ava";
import http from "http";
import { testCb } from "./lib/avaTestCb.js";
import Crawler from "../dist/index.js";

// Kept out of ssrf.js on purpose: that file imports nock, which patches Node's HTTP client and
// interferes with real CONNECT tunnels to the stub proxy used here.

const failingLookup = (_hostname, options, cb) => {
    const callback = typeof options === "function" ? options : cb;
    const err = Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" });
    callback(err);
};

testCb(test, "proxy: allowUnresolvableProxyTargets lets unresolvable targets through to the proxy", t => {
    let proxyHit = false;
    const proxyServer = http.createServer();
    proxyServer.on("connect", (_req, socket) => {
        proxyHit = true;
        socket.destroy();
    });

    proxyServer.listen(0, "127.0.0.1", () => {
        const port = proxyServer.address().port;
        const crawler = new Crawler({
            blockPrivateIPs: true,
            allowUnresolvableProxyTargets: true,
            retries: 0,
            jQuery: false,
        });
        crawler.add({
            url: "https://proxy-only.example.com/",
            proxy: `http://127.0.0.1:${port}`,
            dnsLookup: failingLookup,
            callback: (error, _res, done) => {
                t.truthy(error); // the stub proxy drops the tunnel, so the request itself still fails
                t.not(error.code, "ERR_SSRF_BLOCKED");
                t.true(proxyHit);
                done();
                proxyServer.closeAllConnections();
                proxyServer.close(() => t.end());
            },
        });
    });
});
