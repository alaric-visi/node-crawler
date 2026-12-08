import test from "ava";
import { testCb } from "./lib/avaTestCb.js";
import { startHttp2Server } from "./lib/http2Server.js";
import Crawler from "../dist/index.js";

// Runs against a local HTTP/2 server (see lib/http2Server.js), not a public one.

test.before(async t => {
    t.context.server = await startHttp2Server();
    t.context.crawler = new Crawler({
        timeout: 1000,
        retryInterval: 0,
        retries: 2,
        jQuery: false,
        http2: true,
        rejectUnauthorized: false,
        blockPrivateIPs: false,
    });
});

test.after.always(async t => {
    await t.context.server.close();
});

testCb(test, "http2: should retry after timeout.", async t => {
    const options = {
        url: t.context.server.url("/delay/4"),
        callback: (error, response, done) => {
            t.truthy(error);
            t.is(response.options.retries, 0);
            done();
            t.end();
        },
    };
    t.context.crawler.add(options);
    t.is(options.retries, 2);
});

testCb(test, "http2: should return a timeout error after ~3sec.", async t => {
    const started = Date.now();
    t.context.crawler.add({
        url: t.context.server.url("/delay/4"),
        callback: (error, response, done) => {
            t.truthy(error);
            // got 15 aborts an http2 request-timeout by resetting the stream, so
            // it surfaces as ECONNRESET rather than a TimeoutError/ETIMEDOUT.
            t.true(
                ["ETIMEDOUT", "ESOCKETTIMEDOUT", "ECONNRESET"].includes(error.code),
                `unexpected error code: ${error.code}`
            );
            t.true(Date.now() - started >= 2500, "it retried twice before giving up");
            done();
            t.end();
        },
    });
});
