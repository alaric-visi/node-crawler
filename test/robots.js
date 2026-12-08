import test from "ava";
import { parseRobots, evaluateRobots, productToken, checkUrlAgainstPolicy, fetchRobotsPolicy } from "../app/robots.js";
import { isSameSite, stripWww, visitedKey } from "../app/scope.js";

const allowed = (txt, ua, path) => evaluateRobots(parseRobots(txt), ua, path).allowed;

test("productToken takes the first product name from a UA string", t => {
    t.is(productToken("NodeCrawlerWorkbench/1.0 (+https://example.com)"), "NodeCrawlerWorkbench");
    t.is(productToken("Mozilla/5.0 (Windows NT 10.0)"), "Mozilla");
    t.is(productToken(""), "*");
});

test("no matching rules means allowed", t => {
    t.true(allowed("", "Bot", "/anything"));
    t.true(allowed("User-agent: Other\nDisallow: /", "Bot", "/anything"));
});

test("Disallow and Allow use the longest matching rule; Allow wins ties", t => {
    const txt = "User-agent: *\nDisallow: /private/\nAllow: /private/public.html\nDisallow: /tie\nAllow: /tie";
    t.false(allowed(txt, "Bot", "/private/secret.html"));
    t.true(allowed(txt, "Bot", "/private/public.html"));
    t.true(allowed(txt, "Bot", "/tie"));
    t.true(allowed(txt, "Bot", "/open"));
});

test("an empty Disallow allows everything; Disallow: / blocks everything", t => {
    t.true(allowed("User-agent: *\nDisallow:", "Bot", "/x"));
    t.false(allowed("User-agent: *\nDisallow: /", "Bot", "/x"));
});

test("wildcards and $ anchors", t => {
    const txt = "User-agent: *\nDisallow: /*.pdf$\nDisallow: /search?*q=";
    t.false(allowed(txt, "Bot", "/files/a.pdf"));
    t.true(allowed(txt, "Bot", "/files/a.pdf.html"));
    t.false(allowed(txt, "Bot", "/search?x=1&q=cats"));
    t.true(allowed(txt, "Bot", "/search"));
});

test("a specific user-agent group beats the * group", t => {
    const txt = "User-agent: *\nDisallow: /\n\nUser-agent: NodeCrawlerWorkbench\nDisallow: /admin";
    t.true(allowed(txt, "NodeCrawlerWorkbench", "/page"));
    t.false(allowed(txt, "NodeCrawlerWorkbench", "/admin/x"));
    t.false(allowed(txt, "SomeOtherBot", "/page"));
});

test("consecutive User-agent lines share one group; comments and junk are ignored", t => {
    const txt = "# hello\nUser-agent: a\nUser-agent: b # both\nDisallow: /x # nope\nnot a rule\n";
    t.false(allowed(txt, "a", "/x"));
    t.false(allowed(txt, "b", "/x"));
    t.true(allowed(txt, "c", "/x"));
});

test("Crawl-delay is read from the selected group", t => {
    const groups = parseRobots("User-agent: *\nCrawl-delay: 3\nDisallow: /nope");
    t.is(evaluateRobots(groups, "Bot", "/ok").crawlDelay, 3);
});

test("checkUrlAgainstPolicy handles each policy kind", t => {
    t.true(checkUrlAgainstPolicy({ kind: "allow-all" }, "Bot", "https://e.com/x").allowed);
    const denied = checkUrlAgainstPolicy({ kind: "disallow-all", note: "robots.txt could not be fetched (X)" }, "Bot", "https://e.com/x");
    t.false(denied.allowed);
    t.regex(denied.reason, /could not be fetched/);
    const rules = { kind: "rules", groups: parseRobots("User-agent: *\nDisallow: /a") };
    t.false(checkUrlAgainstPolicy(rules, "Bot", "https://e.com/a?x=1").allowed);
    t.is(checkUrlAgainstPolicy(rules, "Bot", "https://e.com/a").reason, "Blocked by robots.txt");
});

test("fetchRobotsPolicy: 2xx parses, 4xx allows all, 5xx or network error disallows all", async t => {
    const ok = await fetchRobotsPolicy({ send: async () => ({ body: "User-agent: *\nDisallow: /z" }) }, "https://e.com");
    t.is(ok.kind, "rules");
    const notFound = await fetchRobotsPolicy({ send: async () => { throw Object.assign(new Error("nf"), { response: { statusCode: 404 } }); } }, "https://e.com");
    t.is(notFound.kind, "allow-all");
    const serverError = await fetchRobotsPolicy({ send: async () => { throw Object.assign(new Error("boom"), { response: { statusCode: 503 } }); } }, "https://e.com");
    t.is(serverError.kind, "disallow-all");
    const network = await fetchRobotsPolicy({ send: async () => { throw Object.assign(new Error("down"), { code: "ECONNRESET" }); } }, "https://e.com");
    t.is(network.kind, "disallow-all");
    t.regex(network.note, /ECONNRESET/);
});

test("isSameSite treats www and bare domains as one site; subdomains only when asked", t => {
    const roots = new Set([stripWww("www.example.com")]);
    t.true(isSameSite("example.com", roots, false));
    t.true(isSameSite("WWW.Example.com", roots, false));
    t.false(isSameSite("blog.example.com", roots, false));
    t.true(isSameSite("blog.example.com", roots, true));
    t.false(isSameSite("badexample.com", roots, true));
    t.false(isSameSite("example.com.evil.net", roots, true));
});

test("visitedKey ignores scheme, www and fragments", t => {
    t.is(visitedKey("https://www.example.com/a?x=1#top"), visitedKey("http://example.com/a?x=1"));
    t.not(visitedKey("https://example.com/a"), visitedKey("https://example.com/b"));
});
