// Which pages count as "the same site" for the domain spider.

/** Lower-cases and removes a leading "www." so example.com and www.example.com match. */
export function stripWww(hostname) {
    return String(hostname || "").toLowerCase().replace(/^www\./, "");
}

/**
 * @param {string} candidateHostname host of a discovered link
 * @param {Set<string>} roots hostnames already passed through stripWww()
 * @param {boolean} includeSubdomains also accept any subdomain of a root
 */
export function isSameSite(candidateHostname, roots, includeSubdomains) {
    const cand = stripWww(candidateHostname);
    for (const root of roots) {
        if (cand === root) return true;
        if (includeSubdomains && cand.endsWith(`.${root}`)) return true;
    }
    return false;
}

/** Key used to avoid crawling the same page twice (ignores scheme, www and fragment). */
export function visitedKey(rawUrl) {
    const u = new URL(rawUrl);
    return `${stripWww(u.hostname)}${u.port ? `:${u.port}` : ""}${u.pathname}${u.search}`;
}
