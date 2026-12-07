import test from "ava";
import { testCb } from "./lib/avaTestCb.js";
import nock from "nock";
import Crawler from "../dist/index.js";

const origin = "https://tls-test.example.com";
const path = "/get";

test.before(() => {
    nock.cleanAll();
});

test.beforeEach(t => {
    t.context.scope = nock(origin).get(path).reply(200, "ok").persist();
});

test.afterEach(t => {
    t.context.scope.persist(false);
});

test("rejectUnauthorized defaults to true", t => {
    const crawler = new Crawler();
    t.is(crawler.options.rejectUnauthorized, true);
});

test("rejectUnauthorized can be explicitly disabled in constructor options", t => {
    const crawler = new Crawler({ rejectUnauthorized: false });
    t.is(crawler.options.rejectUnauthorized, false);
});

test("deprecated strictSSL alias still maps to rejectUnauthorized", t => {
    const crawler = new Crawler({ strictSSL: false });
    t.is(crawler.options.rejectUnauthorized, false);
});

testCb(test, "per-request rejectUnauthorized overrides the global default", t => {
    const crawler = new Crawler({ retries: 0, jQuery: false });
    crawler.add({
        url: `${origin}${path}`,
        rejectUnauthorized: false,
        callback: (error, res, done) => {
            t.is(error, null);
            t.is(res.options.rejectUnauthorized, false);
            done();
            t.end();
        }
    });
});

testCb(test, "requests inherit rejectUnauthorized: true by default", t => {
    const crawler = new Crawler({ retries: 0, jQuery: false });
    crawler.add({
        url: `${origin}${path}`,
        callback: (error, res, done) => {
            t.is(error, null);
            t.is(res.options.rejectUnauthorized, true);
            done();
            t.end();
        }
    });
});
