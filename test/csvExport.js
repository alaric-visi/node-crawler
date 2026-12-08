import test from "ava";
import { csvEscape, buildResultsCsv } from "../app/public/csv.js";

test("prefixes dangerous formula-triggering characters with a single quote", t => {
    t.is(csvEscape("=cmd|' /C calc'!A0"), "'=cmd|' /C calc'!A0");
    t.is(csvEscape("+1+1"), "'+1+1");
    t.is(csvEscape("-2+3"), "'-2+3");
    t.is(csvEscape("@SUM(1,2)"), "\"'@SUM(1,2)\"");
    t.is(csvEscape("\t=1+1"), "'\t=1+1");
    t.is(csvEscape("\r=1+1"), "\"'\r=1+1\"");
    t.is(csvEscape("  =HYPERLINK(\"http://evil.com\")"), "\"'  =HYPERLINK(\"\"http://evil.com\"\")\"");
});

test("leaves safe text, URLs, and numbers unchanged (while quoting commas/quotes)", t => {
    t.is(csvEscape("Normal Title"), "Normal Title");
    t.is(csvEscape("Hello, World"), "\"Hello, World\"");
    t.is(csvEscape(200), "200");
    t.is(csvEscape("https://example.com/a-b+c"), "https://example.com/a-b+c");
});

test("buildResultsCsv neutralizes formula payloads across crawled fields", t => {
    const csv = buildResultsCsv([
        {
            url: "https://example.com/",
            depth: 0,
            discoveredFrom: "",
            ok: true,
            statusCode: 200,
            errorCode: null,
            error: null,
            title: "=IMPORTXML(\"https://evil.test\", \"//a\")",
            h1: "+cmd|' /C calc'!A0",
            metaDescription: "-1+1",
            matches: ["@SUM(A1:A2)"],
            bytes: 123,
            durationMs: 45,
        },
    ]);

    const lines = csv.split("\n");
    t.is(lines.length, 2);
    t.true(lines[1].includes("\"'=IMPORTXML(\"\"https://evil.test\"\", \"\"//a\"\")\""));
    t.true(lines[1].includes("'+cmd|' /C calc'!A0"));
    t.true(lines[1].includes("'-1+1"));
    t.true(lines[1].includes("'@SUM(A1:A2)"));
});

test("buildResultsCsv includes the SEO columns and issue labels", t => {
    const csv = buildResultsCsv([
        {
            url: "https://example.com/a",
            finalUrl: "",
            depth: 1,
            discoveredFrom: "https://example.com/",
            ok: true,
            statusCode: 200,
            title: "Hello",
            h1: "One",
            h1s: ["One", "Two"],
            metaDescription: "A description",
            canonical: "https://example.com/other",
            robotsMeta: "noindex",
            xRobotsTag: "",
            wordCount: 42,
            imgNoAlt: 3,
            inlinks: 5,
            matches: [],
            bytes: 10,
            durationMs: 1,
        },
    ], [["Missing H1", "Thin content"]]);

    const [header, row] = csv.split("\n");
    const cols = header.split(",");
    for (const name of ["titleLength", "h1Count", "metaDescriptionLength", "canonical", "metaRobots", "wordCount", "imagesWithoutAlt", "inlinks", "issues"]) {
        t.true(cols.includes(name), `missing column ${name}`);
    }
    t.true(row.includes(",Missing H1; Thin content,"));
    t.true(row.includes(",noindex,"));
    t.true(row.includes(",2,A description,13,"));
});

test("buildResultsCsv neutralizes formula payloads in canonical and issue columns", t => {
    const csv = buildResultsCsv([{ url: "https://e.test/", ok: true, canonical: "=HYPERLINK(\"x\")" }], [["=bad"]]);
    t.true(csv.includes("\"'=HYPERLINK(\"\"x\"\")\""));
    t.true(csv.includes("'=bad"));
});
