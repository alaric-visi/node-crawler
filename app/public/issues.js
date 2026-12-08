// SEO issue detection for crawl results. Pure functions: no DOM, usable from Node tests and the browser.
//
// The length limits are common search-result guidelines, not hard rules:
//   title 30-60 characters, meta description 70-160 characters, at least ~200 words of content.

export const LIMITS = {
    titleMin: 30,
    titleMax: 60,
    descMin: 70,
    descMax: 160,
    thinWords: 200,
};

export const ISSUES = {
    "http-error": { label: "HTTP error", severity: "error", help: "The server answered with a 4xx or 5xx status." },
    "fetch-error": { label: "Fetch failed", severity: "error", help: "The page could not be fetched (timeout, DNS, TLS, blocked by SSRF protection...)." },
    "title-missing": { label: "Missing title", severity: "error", help: "The page has no <title>." },
    "h1-missing": { label: "Missing H1", severity: "error", help: "The page has no <h1> heading." },
    "title-duplicate": { label: "Duplicate title", severity: "warning", help: "Another page has exactly the same title." },
    "title-long": { label: `Title over ${LIMITS.titleMax}`, severity: "warning", help: `Titles longer than ${LIMITS.titleMax} characters are usually cut off in search results.` },
    "title-short": { label: `Title under ${LIMITS.titleMin}`, severity: "warning", help: `Titles shorter than ${LIMITS.titleMin} characters may not describe the page well.` },
    "desc-missing": { label: "Missing description", severity: "warning", help: "The page has no meta description." },
    "desc-duplicate": { label: "Duplicate description", severity: "warning", help: "Another page has exactly the same meta description." },
    "desc-long": { label: `Description over ${LIMITS.descMax}`, severity: "warning", help: `Descriptions longer than ${LIMITS.descMax} characters are usually cut off in search results.` },
    "desc-short": { label: `Description under ${LIMITS.descMin}`, severity: "warning", help: `Descriptions shorter than ${LIMITS.descMin} characters may be too thin to be useful.` },
    "h1-multiple": { label: "Multiple H1s", severity: "warning", help: "The page has more than one <h1>." },
    "thin-content": { label: "Thin content", severity: "warning", help: `Fewer than ${LIMITS.thinWords} words of visible text.` },
    "img-no-alt": { label: "Images without alt", severity: "warning", help: "At least one <img> has no alt attribute." },
    "noindex": { label: "Noindex", severity: "notice", help: "A robots meta tag or X-Robots-Tag header asks search engines not to index this page." },
    "canonical-other": { label: "Canonical elsewhere", severity: "notice", help: "The canonical URL points to a different page." },
    "redirect": { label: "Redirects", severity: "notice", help: "This URL redirects to another URL." },
    "robots-blocked": { label: "Blocked by robots.txt", severity: "notice", help: "robots.txt disallows this URL, so it was not requested." },
};

export const ISSUE_ORDER = Object.keys(ISSUES);
export const SEVERITY_RANK = { error: 0, warning: 1, notice: 2 };

const norm = value => String(value ?? "").replace(/\s+/g, " ").trim().toLowerCase();

function sameUrl(a, b) {
    try {
        const ua = new URL(a);
        const ub = new URL(b);
        ua.hash = "";
        ub.hash = "";
        const strip = u => `${u.protocol}//${u.hostname.replace(/^www\./, "")}${u.port ? `:${u.port}` : ""}${u.pathname.replace(/\/+$/, "")}${u.search}`;
        return strip(ua) === strip(ub);
    } catch {
        return a === b;
    }
}

export function isHtmlItem(item) {
    return Boolean(item && item.ok && /html|xml/i.test(item.contentType || ""));
}

/**
 * @param {Array<object>} items crawl results
 * @returns {{ perItem: string[][], counts: Record<string, number>, affected: number }}
 *   perItem[i] lists the issue codes of items[i], most severe first.
 */
export function computeIssues(items) {
    const perItem = items.map(() => []);

    const titleGroups = new Map();
    const descGroups = new Map();
    const group = (map, key, index) => {
        if (!key) return;
        if (!map.has(key)) map.set(key, []);
        map.get(key).push(index);
    };

    items.forEach((item, i) => {
        const found = perItem[i];

        if (!item.ok) {
            if (item.errorCode === "ROBOTS") found.push("robots-blocked");
            else if (item.statusCode >= 400) found.push("http-error");
            else found.push("fetch-error");
            return;
        }

        if (item.finalUrl) {
            // The content belongs to the redirect target, so judge it there, not here.
            found.push("redirect");
            return;
        }

        if (!isHtmlItem(item)) return;

        const title = String(item.title ?? "").trim();
        if (!title) found.push("title-missing");
        else {
            if (title.length > LIMITS.titleMax) found.push("title-long");
            if (title.length < LIMITS.titleMin) found.push("title-short");
            group(titleGroups, norm(title), i);
        }

        const desc = String(item.metaDescription ?? "").trim();
        if (!desc) found.push("desc-missing");
        else {
            if (desc.length > LIMITS.descMax) found.push("desc-long");
            if (desc.length < LIMITS.descMin) found.push("desc-short");
            group(descGroups, norm(desc), i);
        }

        const h1Count = item.h1s?.length ?? (item.h1 ? 1 : 0);
        if (h1Count === 0) found.push("h1-missing");
        else if (h1Count > 1) found.push("h1-multiple");

        if (/noindex/.test(`${item.robotsMeta || ""} ${item.xRobotsTag || ""}`)) found.push("noindex");
        if (item.canonical && !sameUrl(item.canonical, item.url)) found.push("canonical-other");
        if ((item.wordCount ?? 0) < LIMITS.thinWords) found.push("thin-content");
        if ((item.imgNoAlt ?? 0) > 0) found.push("img-no-alt");
    });

    for (const [map, code] of [[titleGroups, "title-duplicate"], [descGroups, "desc-duplicate"]]) {
        for (const indexes of map.values()) {
            if (indexes.length > 1) indexes.forEach(i => perItem[i].push(code));
        }
    }

    const counts = {};
    let affected = 0;
    perItem.forEach(found => {
        found.sort((a, b) => SEVERITY_RANK[ISSUES[a].severity] - SEVERITY_RANK[ISSUES[b].severity] || ISSUE_ORDER.indexOf(a) - ISSUE_ORDER.indexOf(b));
        if (found.length) affected += 1;
        found.forEach(code => { counts[code] = (counts[code] || 0) + 1; });
    });

    return { perItem, counts, affected };
}

/** Highest severity among the given issue codes, or null. */
export function worstSeverity(codes) {
    let best = null;
    for (const code of codes) {
        const sev = ISSUES[code]?.severity;
        if (sev && (best === null || SEVERITY_RANK[sev] < SEVERITY_RANK[best])) best = sev;
    }
    return best;
}
