import test from "ava";
import { testCb } from "./lib/avaTestCb.js";
import nock from "nock";
import Crawler from "../dist/index.js";

const origin = "http://queuesize-test.example.com";

test.before(() => {
    nock.cleanAll();
});

test("queueSize is 0 initially", t => {
    const crawler = new Crawler();
    t.is(crawler.queueSize, 0);
});

testCb(test, "queueSize reflects queued and in-flight tasks and returns to 0 on drain", t => {
    nock(origin).get("/item").times(3).reply(200, "ok");

    const crawler = new Crawler({
        maxConnections: 1,
        retries: 0,
        jQuery: false,
    });

    const sizesInCallback = [];
    crawler.on("drain", () => {
        t.is(crawler.queueSize, 0);
        t.deepEqual(sizesInCallback, [3, 2, 1]);
        t.end();
    });

    const callback = (error, res, done) => {
        t.is(error, null);
        t.is(res.statusCode, 200);
        // Before calling done(), this task is still running + remaining waiting tasks.
        sizesInCallback.push(crawler.queueSize);
        done();
    };

    crawler.add([
        { url: `${origin}/item`, callback },
        { url: `${origin}/item`, callback },
        { url: `${origin}/item`, callback },
    ]);

    t.is(crawler.queueSize, 3);
});

testCb(test, "queueSize aggregates tasks across multiple rate limiters", t => {
    nock(origin).get("/multi").times(2).reply(200, "ok");

    const crawler = new Crawler({
        maxConnections: 1,
        retries: 0,
        jQuery: false,
    });

    crawler.on("drain", () => {
        t.is(crawler.queueSize, 0);
        t.end();
    });

    const callback = (error, res, done) => {
        t.is(error, null);
        t.is(res.statusCode, 200);
        done();
    };

    crawler.add({ url: `${origin}/multi`, rateLimiterId: 1, callback });
    crawler.add({ url: `${origin}/multi`, rateLimiterId: 2, callback });

    t.is(crawler.queueSize, 2);
});
