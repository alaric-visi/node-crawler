// Minimal, dependency-free robots.txt support (RFC 9309 semantics).
//   - groups of User-agent lines followed by Allow / Disallow / Crawl-delay rules
//   - the group with the longest matching user-agent token wins, otherwise "*"
//   - the longest matching rule wins; on a tie, Allow wins
//   - "*" matches any run of characters and a trailing "$" anchors the end of the path
//   - 2xx: obey the file; 4xx: no restrictions; 5xx / network error: treat as disallow-all

const MAX_ROBOTS_BYTES = 512 * 1024;

export function parseRobots(text) {
    const groups = [];
    let current = null;
    let lastWasAgent = false;

    for (const rawLine of String(text).slice(0, MAX_ROBOTS_BYTES).split(/\r?\n/)) {
        const line = rawLine.replace(/#.*/, "").trim();
        if (!line) continue;
        const sep = line.indexOf(":");
        if (sep === -1) continue;
        const field = line.slice(0, sep).trim().toLowerCase();
        const value = line.slice(sep + 1).trim();

        if (field === "user-agent") {
            if (!current || !lastWasAgent) {
                current = { agents: [], rules: [], crawlDelay: null };
                groups.push(current);
            }
            if (value) current.agents.push(value.toLowerCase());
            lastWasAgent = true;
            continue;
        }

        lastWasAgent = false;
        if (!current) continue;

        if (field === "allow" || field === "disallow") {
            // An empty Disallow means "allow everything", so it adds no rule.
            if (value) current.rules.push({ allow: field === "allow", pattern: value });
        } else if (field === "crawl-delay") {
            const seconds = Number(value);
            if (Number.isFinite(seconds) && seconds >= 0 && current.crawlDelay === null) {
                current.crawlDelay = seconds;
            }
        }
    }
    return groups;
}

function patternToRegExp(pattern) {
    let anchored = false;
    let body = pattern;
    if (body.endsWith("$")) {
        anchored = true;
        body = body.slice(0, -1);
    }
    const source = body
        .split("*")
        .map(part => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
        .join(".*");
    return new RegExp(`^${source}${anchored ? "$" : ""}`);
}

/** The user-agent token a robots.txt group is matched against, e.g. "NodeCrawlerWorkbench". */
export function productToken(userAgent) {
    return String(userAgent || "").trim().split(/[\s/(]/)[0] || "*";
}

export function evaluateRobots(groups, uaToken, pathWithQuery) {
    const token = String(uaToken || "").toLowerCase();

    let bestLength = -1;
    let selected = [];
    for (const group of groups) {
        for (const agent of group.agents) {
            if (agent === "*" || !token.includes(agent)) continue;
            if (agent.length > bestLength) {
                bestLength = agent.length;
                selected = [group];
            } else if (agent.length === bestLength && !selected.includes(group)) {
                selected.push(group);
            }
        }
    }
    if (selected.length === 0) {
        selected = groups.filter(g => g.agents.includes("*"));
    }
    if (selected.length === 0) {
        return { allowed: true, crawlDelay: 0 };
    }

    let match = null;
    for (const group of selected) {
        for (const rule of group.rules) {
            if (!patternToRegExp(rule.pattern).test(pathWithQuery)) continue;
            if (
                !match ||
                rule.pattern.length > match.pattern.length ||
                (rule.pattern.length === match.pattern.length && rule.allow && !match.allow)
            ) {
                match = rule;
            }
        }
    }

    const delays = selected.map(g => g.crawlDelay).filter(d => d !== null);
    return { allowed: match ? match.allow : true, crawlDelay: delays.length ? delays[0] : 0 };
}

/**
 * Fetches and interprets /robots.txt for an origin using any client with a promise-returning
 * `send({ url, signal })` (the Crawler's `send`). Never throws.
 */
export async function fetchRobotsPolicy(client, origin, { signal } = {}) {
    try {
        const response = await client.send({ url: `${origin}/robots.txt`, signal });
        const body = Buffer.isBuffer(response.body)
            ? response.body.toString("utf8")
            : String(response.body ?? "");
        return { kind: "rules", groups: parseRobots(body) };
    } catch (err) {
        const status = err?.response?.statusCode ?? err?.statusCode;
        if (status >= 400 && status < 500) {
            return { kind: "allow-all", note: `robots.txt returned ${status}` };
        }
        return {
            kind: "disallow-all",
            note: `robots.txt could not be fetched (${err?.code || status || err?.message || "unknown error"})`,
        };
    }
}

export function checkUrlAgainstPolicy(policy, uaToken, url) {
    if (policy.kind === "allow-all") return { allowed: true, crawlDelay: 0 };
    if (policy.kind === "disallow-all") return { allowed: false, crawlDelay: 0, reason: policy.note };
    const parsed = new URL(url);
    const verdict = evaluateRobots(policy.groups, uaToken, `${parsed.pathname}${parsed.search}`);
    return verdict.allowed
        ? verdict
        : { ...verdict, reason: "Blocked by robots.txt" };
}
