import test from "ava";
import { testCb } from "./lib/avaTestCb.js";
import { startHttp2Server } from "./lib/http2Server.js";
import Crawler from "../dist/index.js";

// These tests run against a local HTTP/2 server (see lib/http2Server.js), not a public one.

test.before(async t => {
    t.context.server = await startHttp2Server();
});

test.after.always(async t => {
    await t.context.server.close();
});

const localOptions = {
    retryInterval: 1000,
    retries: 0,
    http2: true,
    // The local server uses a self-signed certificate and listens on localhost.
    rejectUnauthorized: false,
    blockPrivateIPs: false,
};

testCb(test, "response statusCode.", async t => {
    const { server } = t.context;
    const crawler = new Crawler({ ...localOptions, jQuery: false });
    crawler.add({
        url: server.url("/status/200"),
        callback: (error, response, done) => {
            t.is(error, null);
            t.is(response.statusCode, 200);
            t.is(server.requests.at(-1).httpVersion, "2.0", "the request really used HTTP/2");
            done();
            t.end();
        },
    });
});

testCb(test, "response headers.", async t => {
    const { server } = t.context;
    const crawler = new Crawler({ ...localOptions, jQuery: false });
    crawler.add({
        url: server.url("/status/200"),
        callback: (error, response, done) => {
            t.is(error, null);
            t.truthy(response.headers);
            t.is(typeof response.headers, "object");
            t.is(response.headers["content-type"], "text/html; charset=utf-8");
            done();
            t.end();
        },
    });
});

testCb(test, "html response body.", async t => {
    const { server } = t.context;
    const crawler = new Crawler({ ...localOptions, jQuery: true });
    crawler.add({
        url: server.url("/html"),
        callback: (error, response, done) => {
            t.is(error, null);
            t.truthy(response.$);
            t.is(typeof response.$, "function");
            t.is(response.$("body").length, 1);
            t.is(response.$("h1").text(), "Hello over HTTP/2");
            done();
            t.end();
        },
    });
});

// Uses its own server: http2-wrapper keeps sessions open per host and port, so a session opened by an
// earlier test (which accepted the self-signed certificate) could otherwise be reused here.
testCb(test, "http2 with certificate checking on rejects the self-signed certificate.", async t => {
    const server = await startHttp2Server();
    const crawler = new Crawler({ ...localOptions, rejectUnauthorized: true, jQuery: false });
    crawler.add({
        url: server.url("/status/200"),
        callback: async (error, response, done) => {
            t.truthy(error, "an untrusted certificate must not be accepted");
            t.is(error && error.code, "DEPTH_ZERO_SELF_SIGNED_CERT");
            done();
            await server.close();
            t.end();
        },
    });
});
