import { buildResultsCsv } from "./csv.js";
import { ISSUES, ISSUE_ORDER, computeIssues, worstSeverity } from "./issues.js";

const $ = id => document.getElementById(id);

const layout = $("layout");
const btnToggleSidebar = $("btn-toggle-sidebar");
const btnCloseSidebar = $("btn-close-sidebar");

const form = $("crawl-form");
const modeSpiderBtn = $("mode-spider");
const modeListBtn = $("mode-list");
const spiderFields = $("spider-fields");
const listFields = $("list-fields");

const startUrlInput = $("startUrl");
const maxPagesInput = $("maxPages");
const maxDepthInput = $("maxDepth");
const includeSubdomainsInput = $("includeSubdomains");
const ignoreQueryInput = $("ignoreQuery");
const urlsInput = $("urls");
const selectorInput = $("selector");
const blockPrivateInput = $("blockPrivateIPs");
const rejectUnauthorizedInput = $("rejectUnauthorized");
const http2Input = $("http2");
const maxConnectionsInput = $("maxConnections");
const rateLimitInput = $("rateLimit");
const timeoutInput = $("timeout");
const retriesInput = $("retries");
const userAgentInput = $("userAgent");
const respectRobotsInput = $("respectRobots");
const advancedDetails = $("advanced");

const btnStart = $("btn-start");
const btnCancel = $("btn-cancel");
const btnSpiderExample = $("btn-spider-example");
const btnExamples = $("btn-examples");
const btnExportJson = $("btn-export-json");
const btnExportCsv = $("btn-export-csv");
const btnClear = $("btn-clear");
const btnCloseDetail = $("btn-close-detail");
const btnColumns = $("btn-columns");
const columnsMenu = $("columns-menu");

const filterInput = $("filter-input");
const statusFilter = $("status-filter");
const filterCount = $("filter-count");
const toggleWrap = $("toggle-wrap");
const issuesBar = $("issues-bar");
const emptyState = $("empty-state");
const sheetWrap = $("results-table-wrap");
const timeEstimate = $("time-estimate");
const maxPagesHint = $("max-pages-hint");
const maxUrlsHint = $("max-urls-hint");

const formError = $("form-error");
const badgeTls = $("badge-tls");
const badgeSsrf = $("badge-ssrf");
const badgeQueue = $("badge-queue");

const statProgress = $("stat-progress");
const statOk = $("stat-ok");
const statFail = $("stat-fail");
const statIssues = $("stat-issues");
const statSkipped = $("stat-skipped");
const statSkippedWrap = $("stat-skipped-wrap");
const statElapsed = $("stat-elapsed");
const progressBar = $("progress-bar");

const resultsTable = $("results-table");
const headRow = $("head-row");
const colgroup = $("sheet-colgroup");
const tbody = $("results-tbody");

const detailPanel = $("detail-panel");
const detailUrl = $("detail-url");
const detailContent = $("detail-content");
const tabButtons = Array.from(document.querySelectorAll(".tab"));

const crawlerTokenMeta = document.querySelector("meta[name='crawler-token']");
const allowUnsafeMeta = document.querySelector("meta[name='crawler-allow-unsafe']");
const crawlerToken = crawlerTokenMeta ? crawlerTokenMeta.content : "";
const allowUnsafeOverrides = allowUnsafeMeta ? allowUnsafeMeta.content === "true" : false;
const metaNumber = (name, fallback) => {
    const el = document.querySelector(`meta[name='${name}']`);
    const value = el ? Number(el.content) : NaN;
    return Number.isFinite(value) && value >= 1 ? value : fallback;
};
const maxPagesLimit = metaNumber("crawler-max-pages", 500);
const maxUrlsLimit = metaNumber("crawler-max-urls", 100);

// The table only puts the rows that are on screen into the page, so thousands of results stay fast.
const ROW_HEIGHT = 32;
const ROW_HEIGHT_WRAPPED = 52;
const OVERSCAN_ROWS = 10;
const RENDER_INTERVAL_MS = 250; // while a crawl is running, redraw at most this often

let mode = "spider";
let results = [];
let issueData = { perItem: [], counts: {}, affected: 0 };
let issuesDirty = false;
let selectedIndex = null;
let activeTab = "summary";
let controller = null;
let running = false;
let sortKey = null;
let sortDir = "asc";
let activeIssue = null;
let renderQueued = false;
let viewOrder = []; // result indexes in display order (after filtering and sorting)
let lastRenderAt = 0;
let windowQueued = false;
let viewVersion = 0;
let lastWindow = { start: -1, end: -1, version: -1 };

// ---------------------------------------------------------------------------
// Saved preferences (localStorage). Everything is wrapped in try/catch because storage can be
// unavailable or empty. Security switches (TLS, SSRF, robots.txt) are never saved: they always
// start from the safe default.
// ---------------------------------------------------------------------------

const PREFS_KEY = "crawlWorkbench.prefs.v1";

function loadPrefs() {
    try {
        const raw = localStorage.getItem(PREFS_KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
        return {};
    }
}

const prefs = loadPrefs();
prefs.columns = prefs.columns && typeof prefs.columns === "object" ? prefs.columns : {};
prefs.widths = prefs.widths && typeof prefs.widths === "object" ? prefs.widths : {};
prefs.settings = prefs.settings && typeof prefs.settings === "object" ? prefs.settings : {};

function savePrefs() {
    try {
        localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {
        // Ignore: storage is a convenience only.
    }
}

const SAVED_FIELDS = {
    startUrl: startUrlInput,
    maxPages: maxPagesInput,
    maxDepth: maxDepthInput,
    includeSubdomains: includeSubdomainsInput,
    ignoreQuery: ignoreQueryInput,
    urls: urlsInput,
    selector: selectorInput,
    http2: http2Input,
    maxConnections: maxConnectionsInput,
    rateLimit: rateLimitInput,
    timeout: timeoutInput,
    retries: retriesInput,
    userAgent: userAgentInput,
};

function restoreSettings() {
    for (const [key, el] of Object.entries(SAVED_FIELDS)) {
        const saved = prefs.settings[key];
        if (saved === undefined) continue;
        if (el.type === "checkbox") el.checked = saved === true;
        else if (typeof saved === "string" || typeof saved === "number") el.value = String(saved);
    }
}

function persistSettings() {
    for (const [key, el] of Object.entries(SAVED_FIELDS)) {
        prefs.settings[key] = el.type === "checkbox" ? el.checked : el.value;
    }
    prefs.settings.mode = mode;
    prefs.advancedOpen = advancedDetails.open;
    prefs.wrap = toggleWrap.checked;
    savePrefs();
}

// ---------------------------------------------------------------------------
// Layout helpers
// ---------------------------------------------------------------------------

function setSidebarCollapsed(collapsed) {
    layout.classList.toggle("sidebar-collapsed", collapsed);
    btnToggleSidebar.textContent = collapsed ? "Show Controls" : "Hide Controls";
    btnToggleSidebar.setAttribute("aria-expanded", String(!collapsed));
}

btnToggleSidebar.addEventListener("click", () => {
    setSidebarCollapsed(!layout.classList.contains("sidebar-collapsed"));
});
btnCloseSidebar.addEventListener("click", () => setSidebarCollapsed(true));

toggleWrap.addEventListener("change", () => {
    resultsTable.classList.toggle("wrap-cells", toggleWrap.checked);
    persistSettings();
    scheduleRender();
});

function setMode(nextMode) {
    mode = nextMode;
    const isSpider = mode === "spider";
    modeSpiderBtn.classList.toggle("active", isSpider);
    modeSpiderBtn.setAttribute("aria-selected", String(isSpider));
    modeListBtn.classList.toggle("active", !isSpider);
    modeListBtn.setAttribute("aria-selected", String(!isSpider));
    spiderFields.hidden = !isSpider;
    listFields.hidden = isSpider;
    showFormError("");
}

modeSpiderBtn.addEventListener("click", () => { setMode("spider"); persistSettings(); });
modeListBtn.addEventListener("click", () => { setMode("list"); persistSettings(); });

function updateSecurityBadges() {
    if (rejectUnauthorizedInput.checked) {
        badgeTls.textContent = "TLS: Verified";
        badgeTls.className = "pill pill-safe";
    } else {
        badgeTls.textContent = "TLS: Unverified";
        badgeTls.className = "pill pill-warn";
    }

    if (blockPrivateInput.checked) {
        badgeSsrf.textContent = "SSRF: Protected";
        badgeSsrf.className = "pill pill-safe";
    } else {
        badgeSsrf.textContent = "SSRF: Unrestricted";
        badgeSsrf.className = "pill pill-warn";
    }
}

rejectUnauthorizedInput.addEventListener("change", updateSecurityBadges);
blockPrivateInput.addEventListener("change", updateSecurityBadges);
if (!allowUnsafeOverrides) {
    blockPrivateInput.checked = true;
    blockPrivateInput.disabled = true;
    rejectUnauthorizedInput.checked = true;
    rejectUnauthorizedInput.disabled = true;
    const ssrfHint = $("ssrf-lock-hint");
    const tlsHint = $("tls-lock-hint");
    if (ssrfHint) ssrfHint.textContent = "(locked)";
    if (tlsHint) tlsHint.textContent = "(locked)";
}
updateSecurityBadges();

btnSpiderExample.addEventListener("click", () => {
    startUrlInput.value = "https://github.com";
    maxPagesInput.value = "10";
    maxDepthInput.value = "1";
    selectorInput.value = "h2";
});

btnExamples.addEventListener("click", () => {
    urlsInput.value = [
        "https://github.com",
        "https://news.ycombinator.com",
        "http://127.0.0.1/",
    ].join("\n");
    selectorInput.value = "h2";
});

function formatBytes(bytes) {
    if (!bytes) return "0 B";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function setRunning(next) {
    running = next;
    btnStart.disabled = next;
    btnStart.textContent = next ? "Crawling..." : "Start Crawl";
    btnCancel.disabled = !next;
    modeSpiderBtn.disabled = next;
    modeListBtn.disabled = next;
}

function setExportEnabled(enabled) {
    btnExportJson.disabled = !enabled;
    btnExportCsv.disabled = !enabled;
    btnClear.disabled = !enabled;
}

function showFormError(msg) {
    formError.hidden = !msg;
    formError.textContent = msg || "";
}

// ---------------------------------------------------------------------------
// Columns
// ---------------------------------------------------------------------------

const isRobotsSkip = item => item.errorCode === "ROBOTS";

function statusLabel(item) {
    if (isRobotsSkip(item)) return { text: "ROBOTS", cls: "status-skip" };
    if (item.statusCode) {
        if (item.ok && item.finalUrl) return { text: `↪ ${item.statusCode}`, cls: "status-redirect" };
        return { text: String(item.statusCode), cls: item.ok ? "status-ok" : "status-err" };
    }
    return { text: item.errorCode || (item.ok ? "OK" : "ERR"), cls: item.ok ? "status-ok" : "status-err" };
}

const h1Count = item => item.h1s?.length ?? (item.h1 ? 1 : 0);
const hasPage = item => item.ok && !item.finalUrl;
const lengthOf = value => (value ? value.length : 0);

// Each column: label, default width, default visibility, a text getter, a sort value getter,
// an optional cell class and whether it is numeric (right-aligned).
const COLUMNS = [
    { key: "row", label: "#", width: 48, fixed: true, num: true, text: (item, i) => String(i + 1), sort: (item, i) => i },
    { key: "status", label: "Status", width: 86, visible: true, badge: true, text: item => statusLabel(item).text, sort: item => item.statusCode || 999 },
    { key: "url", label: "URL", width: 300, visible: true, mono: true, text: item => item.url, sort: item => item.url },
    { key: "issues", label: "Issues", width: 190, visible: true, issues: true, text: (item, i) => issueData.perItem[i]?.length ? issueData.perItem[i].map(c => ISSUES[c].label).join(", ") : "", sort: (item, i) => issueData.perItem[i]?.length ?? 0 },
    { key: "title", label: "Title", width: 240, visible: true, text: item => (item.ok ? item.title : item.error) || "", sort: item => (item.title || "").toLowerCase(), cls: item => (item.ok || isRobotsSkip(item) ? "" : "text-err") },
    { key: "titleLen", label: "Title len", width: 78, visible: true, num: true, page: true, text: item => String(lengthOf(item.title)), sort: item => lengthOf(item.title), cls: item => (!lengthOf(item.title) ? "cell-bad" : (lengthOf(item.title) > 60 || lengthOf(item.title) < 30 ? "cell-warn" : "")) },
    { key: "h1", label: "H1", width: 200, visible: true, text: item => item.h1 || "", sort: item => (item.h1 || "").toLowerCase() },
    { key: "h1Count", label: "H1s", width: 56, num: true, page: true, text: item => String(h1Count(item)), sort: item => h1Count(item), cls: item => (h1Count(item) === 0 ? "cell-bad" : (h1Count(item) > 1 ? "cell-warn" : "")) },
    { key: "meta", label: "Meta description", width: 280, visible: true, text: item => item.metaDescription || "", sort: item => (item.metaDescription || "").toLowerCase() },
    { key: "metaLen", label: "Desc len", width: 78, visible: true, num: true, page: true, text: item => String(lengthOf(item.metaDescription)), sort: item => lengthOf(item.metaDescription), cls: item => (!lengthOf(item.metaDescription) ? "cell-bad" : (lengthOf(item.metaDescription) > 160 || lengthOf(item.metaDescription) < 70 ? "cell-warn" : "")) },
    { key: "words", label: "Words", width: 68, visible: true, num: true, page: true, text: item => String(item.wordCount ?? 0), sort: item => item.wordCount ?? 0, cls: item => ((item.wordCount ?? 0) < 200 ? "cell-warn" : "") },
    { key: "inlinks", label: "Inlinks", width: 70, visible: true, num: true, text: item => (item.inlinks === null || item.inlinks === undefined ? "" : String(item.inlinks)), sort: item => item.inlinks ?? -1 },
    { key: "depth", label: "Depth", width: 60, visible: true, num: true, text: item => String(item.depth ?? 0), sort: item => item.depth ?? 0 },
    { key: "canonical", label: "Canonical", width: 240, mono: true, text: item => item.canonical || "", sort: item => item.canonical || "" },
    { key: "robotsMeta", label: "Meta robots", width: 120, text: item => item.robotsMeta || "", sort: item => item.robotsMeta || "" },
    { key: "xRobots", label: "X-Robots-Tag", width: 120, text: item => item.xRobotsTag || "", sort: item => item.xRobotsTag || "" },
    { key: "imgNoAlt", label: "Img no alt", width: 80, num: true, page: true, text: item => `${item.imgNoAlt ?? 0}`, sort: item => item.imgNoAlt ?? 0, cls: item => ((item.imgNoAlt ?? 0) > 0 ? "cell-warn" : "") },
    { key: "finalUrl", label: "Redirects to", width: 260, mono: true, text: item => item.finalUrl || "", sort: item => item.finalUrl || "" },
    { key: "from", label: "Found on", width: 260, mono: true, text: item => item.discoveredFrom || "", sort: item => item.discoveredFrom || "" },
    { key: "matches", label: "CSS matches", width: 220, text: item => (item.matches?.length ? `(${item.matches.length}) ${item.matches.join(" | ")}` : ""), sort: item => item.matches?.length ?? 0 },
    { key: "size", label: "Size", width: 80, num: true, text: item => formatBytes(item.bytes), sort: item => item.bytes ?? 0 },
    { key: "time", label: "Time", width: 80, num: true, text: item => `${item.durationMs ?? 0} ms`, sort: item => item.durationMs ?? 0 },
];

const columnByKey = new Map(COLUMNS.map(col => [col.key, col]));
const visibility = {};
for (const col of COLUMNS) {
    visibility[col.key] = col.fixed ? true : (typeof prefs.columns[col.key] === "boolean" ? prefs.columns[col.key] : col.visible === true);
}

function visibleColumns() {
    return COLUMNS.filter(col => visibility[col.key]);
}

function widthOf(col) {
    const saved = Number(prefs.widths[col.key]);
    return Number.isFinite(saved) && saved >= 40 ? saved : col.width;
}

function renderHead() {
    headRow.textContent = "";
    colgroup.textContent = "";
    for (const col of visibleColumns()) {
        const colEl = document.createElement("col");
        colEl.dataset.col = col.key;
        colEl.style.width = `${widthOf(col)}px`;
        colgroup.appendChild(colEl);

        const th = document.createElement("th");
        th.dataset.col = col.key;
        th.scope = "col";
        if (col.num) th.classList.add("th-num");
        th.setAttribute("aria-sort", sortKey === col.key ? (sortDir === "asc" ? "ascending" : "descending") : "none");

        const label = document.createElement("span");
        label.className = "th-label";
        label.textContent = col.label;
        label.title = `Sort by ${col.label}`;
        label.addEventListener("click", () => toggleSort(col.key));
        th.appendChild(label);

        const handle = document.createElement("div");
        handle.className = "col-resizer";
        attachResizer(handle, col, colEl);
        th.appendChild(handle);
        headRow.appendChild(th);
    }
}

function attachResizer(handle, col, colEl) {
    handle.addEventListener("mousedown", e => {
        e.preventDefault();
        e.stopPropagation();
        const startX = e.clientX;
        const startWidth = colEl.getBoundingClientRect().width || widthOf(col);
        document.body.classList.add("resizing");
        handle.classList.add("active");

        const onMove = moveEvent => {
            colEl.style.width = `${Math.max(40, Math.round(startWidth + (moveEvent.clientX - startX)))}px`;
        };
        const onUp = () => {
            document.body.classList.remove("resizing");
            handle.classList.remove("active");
            window.removeEventListener("mousemove", onMove);
            window.removeEventListener("mouseup", onUp);
            prefs.widths[col.key] = Math.round(colEl.getBoundingClientRect().width);
            savePrefs();
        };
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
    });

    handle.addEventListener("click", e => e.stopPropagation());
    handle.addEventListener("dblclick", e => {
        e.preventDefault();
        e.stopPropagation();
        colEl.style.width = `${col.width}px`;
        delete prefs.widths[col.key];
        savePrefs();
    });
}

function toggleSort(key) {
    if (sortKey !== key) {
        sortKey = key;
        sortDir = "asc";
    } else if (sortDir === "asc") {
        sortDir = "desc";
    } else {
        sortKey = null;
        sortDir = "asc";
    }
    renderHead();
    scheduleRender();
}

function renderColumnsMenu() {
    columnsMenu.textContent = "";
    for (const col of COLUMNS) {
        if (col.fixed) continue;
        const label = document.createElement("label");
        const input = document.createElement("input");
        input.type = "checkbox";
        input.checked = visibility[col.key];
        input.addEventListener("change", () => {
            visibility[col.key] = input.checked;
            prefs.columns[col.key] = input.checked;
            savePrefs();
            if (!visibility[sortKey]) sortKey = null;
            renderHead();
            scheduleRender();
        });
        const text = document.createElement("span");
        text.textContent = col.label;
        label.append(input, text);
        columnsMenu.appendChild(label);
    }
    const reset = document.createElement("button");
    reset.type = "button";
    reset.className = "btn btn-ghost menu-reset";
    reset.textContent = "Reset columns";
    reset.addEventListener("click", () => {
        for (const col of COLUMNS) visibility[col.key] = col.fixed ? true : col.visible === true;
        prefs.columns = {};
        prefs.widths = {};
        savePrefs();
        if (sortKey && !visibility[sortKey]) sortKey = null;
        renderColumnsMenu();
        renderHead();
        scheduleRender();
    });
    columnsMenu.appendChild(reset);
}

function setColumnsMenuOpen(open) {
    columnsMenu.hidden = !open;
    btnColumns.setAttribute("aria-expanded", String(open));
}

btnColumns.addEventListener("click", e => {
    e.stopPropagation();
    setColumnsMenuOpen(columnsMenu.hidden);
});
document.addEventListener("click", e => {
    if (!columnsMenu.hidden && !columnsMenu.contains(e.target)) setColumnsMenuOpen(false);
});

// ---------------------------------------------------------------------------
// Filtering, sorting and rendering
// ---------------------------------------------------------------------------

function matchesText(item, query) {
    if (!query) return true;
    const haystack = [
        item.url,
        item.finalUrl,
        item.title,
        item.h1,
        item.metaDescription,
        item.canonical,
        item.error,
        item.errorCode,
        String(item.statusCode ?? ""),
        ...(item.matches || []),
    ].join(" ").toLowerCase();
    return haystack.includes(query);
}

function passesFilters(item, index, query) {
    const codes = issueData.perItem[index] || [];
    if (activeIssue && !codes.includes(activeIssue)) return false;
    switch (statusFilter.value) {
        case "issues": if (codes.length === 0) return false; break;
        case "clean": if (codes.length > 0) return false; break;
        case "errors": if (item.ok) return false; break;
        default: break;
    }
    return matchesText(item, query);
}

function compareValues(a, b) {
    if (typeof a === "number" && typeof b === "number") return a - b;
    return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
}

function scheduleRender() {
    if (renderQueued) return;
    renderQueued = true;
    const run = () => requestAnimationFrame(() => {
        renderQueued = false;
        lastRenderAt = performance.now();
        renderAll();
    });
    const wait = running ? RENDER_INTERVAL_MS - (performance.now() - lastRenderAt) : 0;
    if (wait > 0) setTimeout(run, wait);
    else run();
}

function scheduleWindow() {
    if (windowQueued) return;
    windowQueued = true;
    requestAnimationFrame(() => {
        windowQueued = false;
        renderWindow(false);
    });
}

function refreshIssues() {
    if (!issuesDirty) return;
    issueData = computeIssues(results);
    issuesDirty = false;
}

function makeCell(col, item, index) {
    const td = document.createElement("td");
    if (col.num) td.classList.add("cell-num");
    if (col.mono) td.classList.add("cell-mono");

    if (col.badge) {
        const status = statusLabel(item);
        const badge = document.createElement("span");
        badge.className = `status-badge ${status.cls}`;
        badge.textContent = status.text;
        if (item.error) td.title = item.error;
        td.appendChild(badge);
        return td;
    }

    if (col.issues) {
        const codes = issueData.perItem[index] || [];
        if (codes.length === 0) {
            td.textContent = "—";
            td.classList.add("cell-muted");
            return td;
        }
        const wrap = document.createElement("div");
        wrap.className = "issue-cell";
        const dot = document.createElement("span");
        dot.className = `sev-dot sev-${worstSeverity(codes)}`;
        const name = document.createElement("span");
        name.textContent = ISSUES[codes[0]].label;
        wrap.append(dot, name);
        if (codes.length > 1) {
            const more = document.createElement("span");
            more.className = "more";
            more.textContent = `+${codes.length - 1}`;
            wrap.appendChild(more);
        }
        td.title = codes.map(c => ISSUES[c].label).join("\n");
        td.appendChild(wrap);
        return td;
    }

    // Columns that only make sense for a fetched page show a dash for failures and redirects.
    const notApplicable = col.page && !hasPage(item);
    const text = notApplicable ? "" : col.text(item, index);
    const inner = document.createElement("div");
    inner.className = "clip";
    if (text) {
        inner.textContent = text;
        td.title = text;
        const extra = col.cls ? col.cls(item) : "";
        if (extra) td.classList.add(extra);
    } else {
        inner.textContent = "—";
        td.classList.add("cell-muted");
    }
    td.appendChild(inner);
    return td;
}

function makeRow(item, index, cols) {
    const tr = document.createElement("tr");
    tr.dataset.index = String(index);
    tr.tabIndex = 0;
    if (index === selectedIndex) tr.classList.add("selected");
    for (const col of cols) tr.appendChild(makeCell(col, item, index));
    tr.addEventListener("click", () => selectRow(index));
    tr.addEventListener("keydown", e => {
        if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            selectRow(index);
        } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            moveSelection(index, e.key === "ArrowDown" ? 1 : -1);
        }
    });
    return tr;
}

function selectRow(index, focus = true) {
    selectedIndex = index;
    tbody.querySelectorAll("tr.selected").forEach(row => row.classList.remove("selected"));
    const row = tbody.querySelector(`tr[data-index="${index}"]`);
    if (row) {
        row.classList.add("selected");
        if (focus) row.focus({ preventScroll: true });
    }
    renderDetail();
}

function recompute() {
    refreshIssues();
    const query = filterInput.value.trim().toLowerCase();

    let order = results.map((item, index) => index).filter(index => passesFilters(results[index], index, query));
    if (sortKey && columnByKey.has(sortKey)) {
        const col = columnByKey.get(sortKey);
        const factor = sortDir === "asc" ? 1 : -1;
        order = order
            .map(index => ({ index, value: col.sort(results[index], index) }))
            .sort((a, b) => factor * compareValues(a.value, b.value) || a.index - b.index)
            .map(entry => entry.index);
    }
    viewOrder = order;
    viewVersion += 1;

    emptyState.hidden = results.length > 0;
    filterCount.textContent = results.length === 0
        ? ""
        : (order.length === results.length ? `${results.length.toLocaleString()} rows` : `Showing ${order.length.toLocaleString()} of ${results.length.toLocaleString()}`);

    renderIssuesBar();
    renderStats();
}

const currentRowHeight = () => (resultsTable.classList.contains("wrap-cells") ? ROW_HEIGHT_WRAPPED : ROW_HEIGHT);

function makeSpacer(height, columnCount) {
    const tr = document.createElement("tr");
    tr.className = "spacer";
    tr.setAttribute("aria-hidden", "true");
    const td = document.createElement("td");
    td.colSpan = Math.max(columnCount, 1);
    td.style.height = `${height}px`;
    tr.appendChild(td);
    return tr;
}

function renderWindow(force) {
    const cols = visibleColumns();
    const rowH = currentRowHeight();
    const total = viewOrder.length;
    const headH = headRow.parentElement.offsetHeight || 33;
    const viewTop = sheetWrap.scrollTop - headH;
    const viewHeight = sheetWrap.clientHeight || 600;

    const start = Math.min(total, Math.max(0, Math.floor(viewTop / rowH) - OVERSCAN_ROWS));
    const end = Math.min(total, Math.max(start, Math.ceil((viewTop + viewHeight) / rowH) + OVERSCAN_ROWS));
    if (!force && start === lastWindow.start && end === lastWindow.end && viewVersion === lastWindow.version) return;
    lastWindow = { start, end, version: viewVersion };

    // Keep keyboard focus on the same row across a redraw.
    const active = document.activeElement;
    const focusedIndex = active && tbody.contains(active) && active.dataset ? active.dataset.index : null;

    const fragment = document.createDocumentFragment();
    if (start > 0) fragment.appendChild(makeSpacer(start * rowH, cols.length));
    for (let pos = start; pos < end; pos++) {
        const index = viewOrder[pos];
        const tr = makeRow(results[index], index, cols);
        tr.classList.add("data-row");
        if (pos % 2 === 1) tr.classList.add("alt");
        fragment.appendChild(tr);
    }
    if (end < total) fragment.appendChild(makeSpacer((total - end) * rowH, cols.length));
    tbody.textContent = "";
    tbody.appendChild(fragment);

    if (focusedIndex !== null && focusedIndex !== undefined) {
        const row = tbody.querySelector(`tr[data-index="${focusedIndex}"]`);
        if (row) row.focus({ preventScroll: true });
    }
}

function renderAll() {
    recompute();
    renderWindow(true);
    if (selectedIndex !== null && !running) renderDetail();
}

function ensureVisible(pos) {
    const rowH = currentRowHeight();
    const headH = headRow.parentElement.offsetHeight || 33;
    const rowTop = pos * rowH; // relative to the first row
    if (rowTop < sheetWrap.scrollTop) sheetWrap.scrollTop = rowTop;
    else if (rowTop + rowH + headH > sheetWrap.scrollTop + sheetWrap.clientHeight) sheetWrap.scrollTop = rowTop + rowH + headH - sheetWrap.clientHeight;
}

function moveSelection(fromIndex, delta) {
    const pos = viewOrder.indexOf(fromIndex);
    const next = pos + delta;
    if (pos < 0 || next < 0 || next >= viewOrder.length) return;
    selectedIndex = viewOrder[next];
    ensureVisible(next);
    renderWindow(true);
    const row = tbody.querySelector(`tr[data-index="${selectedIndex}"]`);
    if (row) row.focus({ preventScroll: true });
    renderDetail();
}

sheetWrap.addEventListener("scroll", scheduleWindow, { passive: true });
window.addEventListener("resize", scheduleWindow);

function renderIssuesBar() {
    issuesBar.textContent = "";
    if (results.length === 0) {
        issuesBar.hidden = true;
        return;
    }
    issuesBar.hidden = false;

    const title = document.createElement("span");
    title.className = "issues-title";
    title.textContent = "Issues";
    issuesBar.appendChild(title);

    const codes = ISSUE_ORDER.filter(code => issueData.counts[code]);
    if (codes.length === 0) {
        const ok = document.createElement("span");
        ok.className = "issues-ok";
        ok.textContent = running ? "None found so far" : "No issues found";
        issuesBar.appendChild(ok);
        return;
    }
    for (const code of codes.sort((a, b) => severityOrder(a) - severityOrder(b))) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = `issue-chip sev-${ISSUES[code].severity}${activeIssue === code ? " active" : ""}`;
        chip.title = ISSUES[code].help;
        chip.setAttribute("aria-pressed", String(activeIssue === code));
        const dot = document.createElement("span");
        dot.className = `sev-dot sev-${ISSUES[code].severity}`;
        const name = document.createElement("span");
        name.textContent = ISSUES[code].label;
        const count = document.createElement("span");
        count.className = "count";
        count.textContent = String(issueData.counts[code]);
        chip.append(dot, name, count);
        chip.addEventListener("click", () => {
            activeIssue = activeIssue === code ? null : code;
            scheduleRender();
        });
        issuesBar.appendChild(chip);
    }
}

function severityOrder(code) {
    const rank = { error: 0, warning: 1, notice: 2 };
    return rank[ISSUES[code].severity] * 1000 + ISSUE_ORDER.indexOf(code);
}

function renderStats() {
    let ok = 0;
    let failed = 0;
    let skipped = 0;
    for (const item of results) {
        if (isRobotsSkip(item)) skipped += 1;
        else if (item.ok) ok += 1;
        else failed += 1;
    }
    statOk.textContent = String(ok);
    statFail.textContent = String(failed);
    statIssues.textContent = String(issueData.affected);
    statSkipped.textContent = String(skipped);
    statSkippedWrap.hidden = skipped === 0;
}

filterInput.addEventListener("input", scheduleRender);
statusFilter.addEventListener("change", scheduleRender);

// ---------------------------------------------------------------------------
// Inspector
// ---------------------------------------------------------------------------

function addKvRow(grid, label, value, isError = false) {
    const k = document.createElement("div");
    k.className = "kv-label";
    k.textContent = label;
    const v = document.createElement("div");
    v.className = `kv-value${isError ? " text-err" : ""}`;
    v.textContent = value;
    grid.append(k, v);
}

function renderDetail() {
    const item = selectedIndex === null ? null : results[selectedIndex];
    if (!item) {
        detailPanel.hidden = true;
        return;
    }
    detailUrl.textContent = item.url;
    detailPanel.hidden = false;
    detailContent.textContent = "";

    if (activeTab === "summary") {
        const codes = issueData.perItem[selectedIndex] || [];
        if (codes.length > 0) {
            const label = document.createElement("div");
            label.className = "kv-label";
            label.textContent = `Issues (${codes.length})`;
            const list = document.createElement("ul");
            list.className = "issue-list";
            for (const code of codes) {
                const li = document.createElement("li");
                const dot = document.createElement("span");
                dot.className = `sev-dot sev-${ISSUES[code].severity}`;
                const name = document.createElement("div");
                name.className = "issue-name";
                name.textContent = ISSUES[code].label;
                const help = document.createElement("div");
                help.className = "issue-help";
                help.textContent = ISSUES[code].help;
                li.append(dot, name, help);
                list.appendChild(li);
            }
            detailContent.append(label, list);
        }

        const grid = document.createElement("div");
        grid.className = "kv-grid";
        addKvRow(grid, "URL", item.url);
        if (item.finalUrl) addKvRow(grid, "Redirects to", `${item.finalUrl}${item.redirectCount > 1 ? ` (${item.redirectCount} hops)` : ""}`);
        if (item.discoveredFrom) addKvRow(grid, "Found on", `${item.discoveredFrom} (depth ${item.depth})`);
        else addKvRow(grid, "Depth", String(item.depth ?? 0));
        if (item.inlinks !== null && item.inlinks !== undefined) addKvRow(grid, "Inlinks", String(item.inlinks));
        addKvRow(grid, "Status", statusLabel(item).text, !item.ok && !isRobotsSkip(item));
        if (item.error) addKvRow(grid, "Error", item.error, !isRobotsSkip(item));
        if (item.ok && !item.finalUrl) {
            addKvRow(grid, "Title", item.title ? `${item.title} (${item.title.length} chars)` : "(missing)");
            const h1s = item.h1s?.length ? item.h1s : (item.h1 ? [item.h1] : []);
            addKvRow(grid, h1s.length > 1 ? `H1 (${h1s.length} found)` : "H1", h1s.length ? h1s.join("\n") : "(missing)");
            addKvRow(grid, "Meta description", item.metaDescription ? `${item.metaDescription} (${item.metaDescription.length} chars)` : "(missing)");
            addKvRow(grid, "Canonical", item.canonical || "(none)");
            addKvRow(grid, "Meta robots", item.robotsMeta || "(none)");
            addKvRow(grid, "X-Robots-Tag", item.xRobotsTag || "(none)");
            addKvRow(grid, "Words", String(item.wordCount ?? 0));
            addKvRow(grid, "Images", `${item.imgCount ?? 0} (${item.imgNoAlt ?? 0} without alt)`);
        }
        detailContent.appendChild(grid);

        if (item.matches && item.matches.length > 0) {
            const label = document.createElement("div");
            label.className = "kv-label";
            label.textContent = `CSS matches (${item.matches.length})`;
            const ol = document.createElement("ol");
            ol.className = "match-list";
            item.matches.forEach(m => {
                const li = document.createElement("li");
                li.textContent = m;
                ol.appendChild(li);
            });
            detailContent.append(label, ol);
        }
    } else if (activeTab === "headers") {
        const pre = document.createElement("pre");
        pre.className = "code-block";
        pre.textContent = Object.keys(item.headers || {}).length
            ? JSON.stringify(item.headers, null, 2)
            : "(no response headers)";
        detailContent.appendChild(pre);
    }
}

tabButtons.forEach(btn => {
    btn.addEventListener("click", () => {
        activeTab = btn.dataset.tab;
        tabButtons.forEach(b => b.classList.toggle("active", b === btn));
        renderDetail();
    });
});

function closeDetail() {
    selectedIndex = null;
    tbody.querySelectorAll("tr.selected").forEach(tr => tr.classList.remove("selected"));
    detailPanel.hidden = true;
}

btnCloseDetail.addEventListener("click", closeDetail);

document.addEventListener("keydown", e => {
    const typing = e.target instanceof HTMLElement && (e.target.matches("input, textarea, select") || e.target.isContentEditable);
    if (e.key === "Escape") {
        if (!columnsMenu.hidden) setColumnsMenuOpen(false);
        else if (!detailPanel.hidden) closeDetail();
    } else if (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        filterInput.focus();
        filterInput.select();
    }
});

// ---------------------------------------------------------------------------
// Results lifecycle
// ---------------------------------------------------------------------------

function resetResults() {
    results = [];
    issueData = { perItem: [], counts: {}, affected: 0 };
    issuesDirty = false;
    selectedIndex = null;
    activeIssue = null;
    detailPanel.hidden = true;
    sheetWrap.scrollTop = 0;
    statProgress.textContent = "0 / 0";
    statElapsed.textContent = "—";
    progressBar.style.width = "0%";
    badgeQueue.textContent = "Queue: 0";
    setExportEnabled(false);
    renderAll();
}

btnClear.addEventListener("click", resetResults);
btnCancel.addEventListener("click", () => {
    if (controller) controller.abort();
});

function issueLabelsFor(items) {
    refreshIssues();
    return items.map((item, index) => (issueData.perItem[index] || []).map(code => ISSUES[code].label));
}

form.addEventListener("submit", async event => {
    event.preventDefault();
    showFormError("");

    const body = {
        mode,
        selector: selectorInput.value.trim(),
        blockPrivateIPs: blockPrivateInput.checked,
        rejectUnauthorized: rejectUnauthorizedInput.checked,
        http2: http2Input.checked,
        respectRobots: respectRobotsInput.checked,
        maxConnections: Number(maxConnectionsInput.value),
        rateLimit: Number(rateLimitInput.value),
        timeout: Number(timeoutInput.value),
        retries: Number(retriesInput.value),
        userAgent: userAgentInput.value.trim(),
    };

    let initialTotal = 1;
    if (mode === "spider") {
        const startUrl = startUrlInput.value.trim();
        if (!startUrl) {
            showFormError("Please enter a homepage URL to spider.");
            return;
        }
        body.startUrl = startUrl;
        body.maxPages = Number(maxPagesInput.value);
        body.maxDepth = Number(maxDepthInput.value);
        body.includeSubdomains = includeSubdomainsInput.checked;
        body.ignoreQuery = ignoreQueryInput.checked;
    } else {
        const urls = urlsInput.value
            .split(/\r?\n/)
            .map(u => u.trim())
            .filter(Boolean);
        if (urls.length === 0) {
            showFormError("Please enter at least one URL.");
            return;
        }
        body.urls = urls;
        initialTotal = urls.length;
    }

    persistSettings();
    resetResults();
    setRunning(true);
    controller = new AbortController();

    // Give the results room, and show the CSS matches column when a selector was supplied.
    if (window.innerWidth < 1800) setSidebarCollapsed(true);
    if (body.selector && !visibility.matches) {
        visibility.matches = true;
        renderColumnsMenu();
        renderHead();
    }

    const startTs = performance.now();
    statProgress.textContent = `0 / ${initialTotal}`;
    badgeQueue.textContent = `Queue: ${initialTotal}`;

    try {
        const response = await fetch("/api/crawl", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-Crawler-Token": crawlerToken,
            },
            signal: controller.signal,
            body: JSON.stringify(body),
        });

        if (!response.ok) {
            const errData = await response.json().catch(() => ({}));
            throw new Error(errData.error || `Request failed (${response.status})`);
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split("\n");
            buffer = lines.pop() || "";

            for (const line of lines) {
                if (!line.trim()) continue;
                const msg = JSON.parse(line);
                if (msg.type === "start") {
                    statProgress.textContent = `0 / ${msg.total}`;
                } else if (msg.type === "result") {
                    results.push(msg.item);
                    issuesDirty = true;
                    statProgress.textContent = `${msg.completed} / ${msg.total}`;
                    statElapsed.textContent = `${((performance.now() - startTs) / 1000).toFixed(2)}s`;
                    badgeQueue.textContent = `Queue: ${msg.queueSize}`;
                    progressBar.style.width = `${msg.total > 0 ? Math.round((msg.completed / msg.total) * 100) : 0}%`;
                    setExportEnabled(true);
                    scheduleRender();
                } else if (msg.type === "inlinks") {
                    const counts = msg.counts || {};
                    for (const item of results) {
                        item.inlinks = Object.hasOwn(counts, item.url) ? counts[item.url] : 0;
                    }
                    scheduleRender();
                } else if (msg.type === "done") {
                    badgeQueue.textContent = "Queue: 0";
                    statElapsed.textContent = `${(msg.durationMs / 1000).toFixed(2)}s`;
                    progressBar.style.width = "100%";
                }
            }
        }
    } catch (err) {
        if (err.name === "AbortError") showFormError("Crawl cancelled.");
        else showFormError(err.message || "Crawl failed.");
    } finally {
        controller = null;
        setRunning(false);
        scheduleRender();
    }
});

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

function downloadFile(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
}

btnExportJson.addEventListener("click", () => {
    const labels = issueLabelsFor(results);
    const rows = results.map((item, index) => ({ ...item, issues: labels[index] }));
    downloadFile("crawl-results.json", JSON.stringify(rows, null, 2), "application/json");
});

btnExportCsv.addEventListener("click", () => {
    downloadFile("crawl-results.csv", buildResultsCsv(results, issueLabelsFor(results)), "text/csv");
});

// ---------------------------------------------------------------------------
// Crawl size limits and time estimate
// ---------------------------------------------------------------------------

function formatDuration(ms) {
    const minutes = ms / 60000;
    if (minutes < 1.5) return `${Math.max(1, Math.round(ms / 1000))} seconds`;
    if (minutes < 90) return `${Math.round(minutes)} minutes`;
    const hours = Math.floor(minutes / 60);
    const rest = Math.round(minutes - hours * 60);
    return `${hours} h${rest ? ` ${rest} min` : ""}`;
}

function updateEstimate() {
    const pages = Number(maxPagesInput.value);
    const delay = Number(rateLimitInput.value);
    timeEstimate.classList.remove("estimate-warn");
    if (!(pages >= 100) || !(delay >= 0)) {
        timeEstimate.hidden = true;
        return;
    }
    const messages = [];
    if (delay > 0) {
        messages.push(`${Math.min(pages, maxPagesLimit).toLocaleString()} pages at ${delay} ms between requests takes at least ${formatDuration(Math.min(pages, maxPagesLimit) * delay)}. Keep this tab open while it runs.`);
    }
    if (pages > 2000 && delay < 250) {
        messages.push("Crawling this many pages this fast can overload a site or get you blocked. Do it only on sites you own.");
        timeEstimate.classList.add("estimate-warn");
    }
    timeEstimate.textContent = messages.join(" ");
    timeEstimate.hidden = messages.length === 0;
}

maxPagesInput.max = String(maxPagesLimit);
maxPagesHint.textContent = `(1–${maxPagesLimit.toLocaleString()})`;
maxUrlsHint.textContent = `(one per line, max ${maxUrlsLimit.toLocaleString()})`;
maxPagesInput.addEventListener("input", updateEstimate);
rateLimitInput.addEventListener("input", updateEstimate);

// ---------------------------------------------------------------------------
// Startup
// ---------------------------------------------------------------------------

restoreSettings();
setMode(prefs.settings.mode === "list" ? "list" : "spider");
advancedDetails.open = prefs.advancedOpen === true;
toggleWrap.checked = prefs.wrap === true;
resultsTable.classList.toggle("wrap-cells", toggleWrap.checked);
advancedDetails.addEventListener("toggle", persistSettings);
for (const el of Object.values(SAVED_FIELDS)) el.addEventListener("change", persistSettings);

updateEstimate();
renderColumnsMenu();
renderHead();
renderAll();
