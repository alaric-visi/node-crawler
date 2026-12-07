import test from "ava";
import { testCb } from "./lib/avaTestCb.js";

// Enable debug logging before importing Crawler so tslog captures debug messages.
process.env.NODE_ENV = "debug";
const { default: Crawler } = await import("../dist/index.js");

function captureStdout() {
    const chunks = [];
    const originalWrite = process.stdout.write.bind(process.stdout);
    process.stdout.write = (chunk, ...args) => {
        chunks.push(typeof chunk === "string" ? chunk : chunk.toString());
        return true;
    };
    return {
        getOutput: () => chunks.join(""),
        restore: () => {
            process.stdout.write = originalWrite;
        },
    };
}

testCb(test, "redacts username and password from proxy debug logs", t => {
    const capture = captureStdout();
    const crawler = new Crawler({ retries: 0, jQuery: false });
    const proxyUrl = "http://alice:s3cr3tPass@proxy.example.com:8080";

    crawler.add({
        url: "http://target.example.com/",
        proxy: proxyUrl,
        preRequest: (options, done) => {
            // Original proxy option must remain intact for the actual request.
            t.is(options.proxy, proxyUrl);
            done(new Error("stop-before-network"));
        },
        callback: (_error, _res, done) => {
            const output = capture.getOutput();
            capture.restore();
            t.true(output.includes("Using proxy: http://proxy.example.com:8080/"));
            t.false(output.includes("alice"));
            t.false(output.includes("s3cr3tPass"));
            done();
            t.end();
        },
    });
});

testCb(test, "redacts credentials from proxies array debug logs", t => {
    const capture = captureStdout();
    const crawler = new Crawler({ retries: 0, jQuery: false });

    crawler.add({
        url: "http://target.example.com/",
        proxies: [
            "http://bob:topSecret1@p1.example.com:8080",
            "https://tokenOnly@p2.example.com:8443",
            "http://p3.example.com:8080",
        ],
        preRequest: (_options, done) => {
            done(new Error("stop-before-network"));
        },
        callback: (_error, _res, done) => {
            const output = capture.getOutput();
            capture.restore();
            t.true(output.includes("http://p1.example.com:8080/"));
            t.true(output.includes("https://p2.example.com:8443/"));
            t.true(output.includes("http://p3.example.com:8080"));
            t.false(output.includes("bob"));
            t.false(output.includes("topSecret1"));
            t.false(output.includes("tokenOnly"));
            done();
            t.end();
        },
    });
});
