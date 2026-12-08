import test from "ava";
import { computeIssues, worstSeverity, LIMITS, ISSUES } from "../app/public/issues.js";

const page = (overrides = {}) => ({
    url: "https://example.com/a",
    ok: true,
    statusCode: 200,
    contentType: "text/html",
    title: "A perfectly reasonable page title for testing",
    metaDescription: "A meta description that is comfortably between the seventy and one hundred and sixty character limits.",
    h1: "Heading",
    h1s: ["Heading"],
    robotsMeta: "",
    xRobotsTag: "",
    canonical: "",
    wordCount: 500,
    imgNoAlt: 0,
    finalUrl: "",
    ...overrides,
});
const codes = (item, extra = []) => computeIssues([item, ...extra]).perItem[0];

test("a healthy page has no issues", t => {
    t.deepEqual(codes(page()), []);
});

test("title checks: missing, short, long", t => {
    t.deepEqual(codes(page({ title: "" })), ["title-missing"]);
    t.deepEqual(codes(page({ title: "Short" })), ["title-short"]);
    t.deepEqual(codes(page({ title: "x".repeat(LIMITS.titleMax + 1) })), ["title-long"]);
    t.deepEqual(codes(page({ title: "x".repeat(LIMITS.titleMax) })), []);
    t.deepEqual(codes(page({ title: "x".repeat(LIMITS.titleMin) })), []);
});

test("meta description checks: missing, short, long", t => {
    t.deepEqual(codes(page({ metaDescription: "" })), ["desc-missing"]);
    t.deepEqual(codes(page({ metaDescription: "Too short." })), ["desc-short"]);
    t.deepEqual(codes(page({ metaDescription: "x".repeat(LIMITS.descMax + 1) })), ["desc-long"]);
});

test("H1 checks: missing and multiple", t => {
    t.deepEqual(codes(page({ h1: "", h1s: [] })), ["h1-missing"]);
    t.deepEqual(codes(page({ h1s: ["One", "Two"] })), ["h1-multiple"]);
});

test("duplicate titles and descriptions are flagged on every page that shares them, ignoring case and spacing", t => {
    const a = page({ url: "https://example.com/a", title: "Same   Title for both pages here" });
    const b = page({ url: "https://example.com/b", title: "same title for both pages here", metaDescription: "A completely different description that is long enough to pass the minimum length check." });
    const c = page({ url: "https://example.com/c", title: "A unique title that is long enough to pass" });
    const { perItem } = computeIssues([a, b, c]);
    t.true(perItem[0].includes("title-duplicate"));
    t.true(perItem[1].includes("title-duplicate"));
    t.false(perItem[2].includes("title-duplicate"));
    t.false(perItem[1].includes("desc-duplicate"));
});

test("noindex is detected from the meta tag or the X-Robots-Tag header", t => {
    t.deepEqual(codes(page({ robotsMeta: "noindex, follow" })), ["noindex"]);
    t.deepEqual(codes(page({ xRobotsTag: "noindex" })), ["noindex"]);
    t.deepEqual(codes(page({ robotsMeta: "index, follow" })), []);
});

test("canonical pointing elsewhere is a notice; self-canonical (ignoring www, slash, fragment) is fine", t => {
    t.deepEqual(codes(page({ canonical: "https://example.com/other" })), ["canonical-other"]);
    t.deepEqual(codes(page({ url: "https://example.com/a/", canonical: "https://www.example.com/a#top" })), []);
});

test("thin content and images without alt", t => {
    t.deepEqual(codes(page({ wordCount: 50 })), ["thin-content"]);
    t.deepEqual(codes(page({ imgNoAlt: 2 })), ["img-no-alt"]);
});

test("redirecting URLs only get the redirect notice (their content belongs to the target)", t => {
    t.deepEqual(codes(page({ finalUrl: "https://example.com/new", title: "" })), ["redirect"]);
});

test("failures are classified: robots, HTTP error, other", t => {
    const blocked = { url: "u", ok: false, errorCode: "ROBOTS", statusCode: null };
    const notFound = { url: "u", ok: false, errorCode: "ERR_NON_2XX_3XX_RESPONSE", statusCode: 404 };
    const timeout = { url: "u", ok: false, errorCode: "ETIMEDOUT", statusCode: null };
    t.deepEqual(computeIssues([blocked, notFound, timeout]).perItem, [["robots-blocked"], ["http-error"], ["fetch-error"]]);
});

test("non-HTML responses are not judged on SEO fields", t => {
    t.deepEqual(codes(page({ contentType: "application/pdf", title: "", metaDescription: "", h1s: [], wordCount: 0 })), []);
});

test("issues are sorted most severe first and counts/affected are totalled", t => {
    const bad = page({ title: "", wordCount: 10, robotsMeta: "noindex" });
    const other = page({ url: "https://example.com/other", title: "Another sufficiently long and unique page title", metaDescription: "A different description which also sits comfortably inside the recommended length range." });
    const { perItem, counts, affected } = computeIssues([bad, other]);
    t.is(perItem[0][0], "title-missing");
    t.is(perItem[0].at(-1), "noindex");
    t.is(counts["title-missing"], 1);
    t.is(affected, 1);
});

test("worstSeverity picks the most severe level", t => {
    t.is(worstSeverity(["noindex", "title-long"]), "warning");
    t.is(worstSeverity(["noindex", "http-error"]), "error");
    t.is(worstSeverity([]), null);
    t.truthy(ISSUES["redirect"]);
});
