const FORMULA_PREFIX_RE = /^(?:[=+\-@\t\r]|\s+[=+\-@])/;

export function csvEscape(val) {
    const str = String(val ?? "");
    const safe = FORMULA_PREFIX_RE.test(str) ? `'${str}` : str;
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, "\"\"")}"` : safe;
}

export const CSV_HEADERS = [
    "url",
    "depth",
    "discoveredFrom",
    "ok",
    "statusCode",
    "errorCode",
    "error",
    "title",
    "h1",
    "metaDescription",
    "cssMatchesCount",
    "cssMatches",
    "bytes",
    "durationMs",
];

export function buildResultsCsv(results) {
    const rows = results.map(r => [
        r.url,
        r.depth ?? 0,
        r.discoveredFrom ?? "",
        r.ok,
        r.statusCode ?? "",
        r.errorCode ?? "",
        r.error ?? "",
        r.title ?? "",
        r.h1 ?? "",
        r.metaDescription ?? "",
        r.matches?.length ?? 0,
        (r.matches || []).join(" | "),
        r.bytes ?? 0,
        r.durationMs ?? 0,
    ].map(csvEscape).join(","));
    return [CSV_HEADERS.join(","), ...rows].join("\n");
}
