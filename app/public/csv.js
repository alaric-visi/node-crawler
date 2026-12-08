const FORMULA_PREFIX_RE = /^(?:[=+\-@\t\r]|\s+[=+\-@])/;

export function csvEscape(val) {
    const str = String(val ?? "");
    const safe = FORMULA_PREFIX_RE.test(str) ? `'${str}` : str;
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, "\"\"")}"` : safe;
}

export const CSV_HEADERS = [
    "url",
    "redirectsTo",
    "depth",
    "discoveredFrom",
    "ok",
    "statusCode",
    "errorCode",
    "error",
    "title",
    "titleLength",
    "h1",
    "h1Count",
    "metaDescription",
    "metaDescriptionLength",
    "canonical",
    "metaRobots",
    "xRobotsTag",
    "wordCount",
    "imagesWithoutAlt",
    "inlinks",
    "issues",
    "cssMatchesCount",
    "cssMatches",
    "bytes",
    "durationMs",
];

/**
 * @param {Array<object>} results crawl result items
 * @param {string[][]} [issueLabels] human-readable issue names for each result (same order as results)
 */
export function buildResultsCsv(results, issueLabels = []) {
    const rows = results.map((r, i) => [
        r.url,
        r.finalUrl ?? "",
        r.depth ?? 0,
        r.discoveredFrom ?? "",
        r.ok,
        r.statusCode ?? "",
        r.errorCode ?? "",
        r.error ?? "",
        r.title ?? "",
        r.title ? r.title.length : 0,
        r.h1 ?? "",
        r.h1s?.length ?? (r.h1 ? 1 : 0),
        r.metaDescription ?? "",
        r.metaDescription ? r.metaDescription.length : 0,
        r.canonical ?? "",
        r.robotsMeta ?? "",
        r.xRobotsTag ?? "",
        r.wordCount ?? 0,
        r.imgNoAlt ?? 0,
        r.inlinks ?? "",
        (issueLabels[i] || []).join("; "),
        r.matches?.length ?? 0,
        (r.matches || []).join(" | "),
        r.bytes ?? 0,
        r.durationMs ?? 0,
    ].map(csvEscape).join(","));
    return [CSV_HEADERS.join(","), ...rows].join("\n");
}
