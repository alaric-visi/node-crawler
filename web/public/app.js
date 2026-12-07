const layout = document.getElementById("layout");
const btnToggleSidebar = document.getElementById("btn-toggle-sidebar");
const btnCloseSidebar = document.getElementById("btn-close-sidebar");

const form = document.getElementById("crawl-form");
const modeSpiderBtn = document.getElementById("mode-spider");
const modeListBtn = document.getElementById("mode-list");
const spiderFields = document.getElementById("spider-fields");
const listFields = document.getElementById("list-fields");

const startUrlInput = document.getElementById("startUrl");
const maxPagesInput = document.getElementById("maxPages");
const maxDepthInput = document.getElementById("maxDepth");
const includeSubdomainsInput = document.getElementById("includeSubdomains");
const ignoreQueryInput = document.getElementById("ignoreQuery");

const urlsInput = document.getElementById("urls");
const selectorInput = document.getElementById("selector");
const blockPrivateInput = document.getElementById("blockPrivateIPs");
const rejectUnauthorizedInput = document.getElementById("rejectUnauthorized");
const http2Input = document.getElementById("http2");
const maxConnectionsInput = document.getElementById("maxConnections");
const rateLimitInput = document.getElementById("rateLimit");
const timeoutInput = document.getElementById("timeout");
const retriesInput = document.getElementById("retries");
const userAgentInput = document.getElementById("userAgent");

const btnStart = document.getElementById("btn-start");
const btnCancel = document.getElementById("btn-cancel");
const btnSpiderExample = document.getElementById("btn-spider-example");
const btnExamples = document.getElementById("btn-examples");
const btnExportJson = document.getElementById("btn-export-json");
const btnExportCsv = document.getElementById("btn-export-csv");
const btnClear = document.getElementById("btn-clear");
const btnCloseDetail = document.getElementById("btn-close-detail");

const filterInput = document.getElementById("filter-input");
const toggleWrap = document.getElementById("toggle-wrap");

const formError = document.getElementById("form-error");
const badgeTls = document.getElementById("badge-tls");
const badgeSsrf = document.getElementById("badge-ssrf");
const badgeQueue = document.getElementById("badge-queue");

const statProgress = document.getElementById("stat-progress");
const statOk = document.getElementById("stat-ok");
const statFail = document.getElementById("stat-fail");
const statElapsed = document.getElementById("stat-elapsed");
const progressBar = document.getElementById("progress-bar");

const resultsTable = document.getElementById("results-table");
const tbody = document.getElementById("results-tbody");

const detailPanel = document.getElementById("detail-panel");
const detailUrl = document.getElementById("detail-url");
const detailContent = document.getElementById("detail-content");
const tabButtons = Array.from(document.querySelectorAll(".tab"));

let mode = "spider";
let results = [];
let selectedIndex = null;
let activeTab = "summary";
let controller = null;

// Collapsible left control panel
function setSidebarCollapsed(collapsed) {
    layout.classList.toggle("sidebar-collapsed", collapsed);
    btnToggleSidebar.textContent = collapsed ? "Show Controls" : "Hide Controls";
    btnToggleSidebar.setAttribute("aria-expanded", String(!collapsed));
}

btnToggleSidebar.addEventListener("click", () => {
    setSidebarCollapsed(!layout.classList.contains("sidebar-collapsed"));
});

btnCloseSidebar.addEventListener("click", () => {
    setSidebarCollapsed(true);
});

// Spreadsheet column resizing
const defaultColWidths = {
    row: 48,
    status: 82,
    depth: 66,
    url: 280,
    title: 240,
    h1: 220,
    meta: 300,
    matches: 200,
    size: 84,
    time: 84,
};

document.querySelectorAll(".col-resizer").forEach(handle => {
    const colKey = handle.dataset.col;
    const colEl = document.querySelector(`#sheet-colgroup col[data-col="${colKey}"]`);
    if (!colEl) return;

    handle.addEventListener("mousedown", e => {
        e.preventDefault();
        e.stopPropagation();
        const startX = e.clientX;
        const startWidth = colEl.getBoundingClientRect().width || defaultColWidths[colKey] || 120;
        document.body.classList.add("resizing");
        handle.classList.add("active");

        const onMove = moveEvent => {
            const nextWidth = Math.max(48, Math.round(startWidth + (moveEvent.clientX - startX)));
            colEl.style.width = `${nextWidth}px`;
        };

        const onUp = () => {
            document.body.classList.remove("resizing");
            handle.classList.remove("active");
            window.removeEventListener("mousemove", onMove);
            window.removeEventListener("mouseup", onUp);
        };

        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
    });

    handle.addEventListener("dblclick", e => {
        e.preventDefault();
        e.stopPropagation();
        colEl.style.width = `${defaultColWidths[colKey] || 150}px`;
    });
});

// Wrap cells toggle
toggleWrap.addEventListener("change", () => {
    resultsTable.classList.toggle("wrap-cells", toggleWrap.checked);
});

// Mode switch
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

modeSpiderBtn.addEventListener("click", () => setMode("spider"));
modeListBtn.addEventListener("click", () => setMode("list"));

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

function setRunning(running) {
    btnStart.disabled = running;
    btnStart.textContent = running ? "Crawling..." : "Start Crawl";
    btnCancel.disabled = !running;
    modeSpiderBtn.disabled = running;
    modeListBtn.disabled = running;
}

function setExportEnabled(enabled) {
    btnExportJson.disabled = !enabled;
    btnExportCsv.disabled = !enabled;
    btnClear.disabled = !enabled;
}

function showFormError(msg) {
    if (!msg) {
        formError.hidden = true;
        formError.textContent = "";
        return;
    }
    formError.textContent = msg;
    formError.hidden = false;
}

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
    if (selectedIndex === null || !results[selectedIndex]) {
        detailPanel.hidden = true;
        return;
    }
    const item = results[selectedIndex];
    detailUrl.textContent = item.url;
    detailPanel.hidden = false;

    detailContent.innerHTML = "";
    if (activeTab === "summary") {
        const grid = document.createElement("div");
        grid.className = "kv-grid";
        addKvRow(grid, "URL", item.url);
        if (item.discoveredFrom) {
            addKvRow(grid, "Discovered From", `${item.discoveredFrom} (depth ${item.depth})`);
        } else {
            addKvRow(grid, "Depth", String(item.depth ?? 0));
        }
        addKvRow(grid, "Status", item.ok ? String(item.statusCode) : (item.errorCode || "Error"), !item.ok);
        if (item.error) {
            addKvRow(grid, "Error", item.error, true);
        }
        addKvRow(grid, "Title", item.title ? `${item.title} (${item.title.length} chars)` : "(missing)");
        addKvRow(grid, "H1", item.h1 ? `${item.h1} (${item.h1s?.length || 1} found)` : "(missing)");
        addKvRow(
            grid,
            "Meta Description",
            item.metaDescription ? `${item.metaDescription} (${item.metaDescription.length} chars)` : "(missing)"
        );
        detailContent.appendChild(grid);

        if (item.matches && item.matches.length > 0) {
            const label = document.createElement("div");
            label.className = "kv-label";
            label.textContent = `CSS Matches (${item.matches.length})`;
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

btnCloseDetail.addEventListener("click", () => {
    selectedIndex = null;
    tbody.querySelectorAll("tr").forEach(tr => tr.classList.remove("selected"));
    detailPanel.hidden = true;
});

function matchesFilter(item, query) {
    if (!query) return true;
    const haystack = [
        item.url,
        item.title,
        item.h1,
        item.metaDescription,
        item.error,
        item.errorCode,
        String(item.statusCode ?? ""),
        ...(item.matches || []),
    ].join(" ").toLowerCase();
    return haystack.includes(query);
}

function applyFilter() {
    const query = filterInput.value.trim().toLowerCase();
    tbody.querySelectorAll("tr").forEach(tr => {
        const idx = Number(tr.dataset.index);
        const item = results[idx];
        tr.hidden = item ? !matchesFilter(item, query) : false;
    });
}

filterInput.addEventListener("input", applyFilter);

function makeTextCell(text, extraClass = "") {
    const td = document.createElement("td");
    if (extraClass) td.className = extraClass;
    if (text) {
        td.textContent = text;
        td.title = text;
    } else {
        td.textContent = "—";
        td.classList.add("cell-muted");
    }
    return td;
}

function appendResultRow(item, arrayIndex) {
    const tr = document.createElement("tr");
    tr.dataset.index = String(arrayIndex);

    const rowTd = document.createElement("td");
    rowTd.className = "cell-num";
    rowTd.textContent = String(arrayIndex + 1);

    const statusTd = document.createElement("td");
    const badge = document.createElement("span");
    badge.className = `status-badge ${item.ok ? "status-ok" : "status-err"}`;
    badge.textContent = item.ok ? String(item.statusCode) : (item.errorCode || "ERR");
    statusTd.appendChild(badge);

    const depthTd = document.createElement("td");
    depthTd.className = "cell-num";
    depthTd.textContent = String(item.depth ?? 0);

    const urlTd = makeTextCell(item.url, "cell-mono");
    const titleTd = item.ok
        ? makeTextCell(item.title)
        : makeTextCell(item.error, "text-err");
    const h1Td = makeTextCell(item.h1);
    const metaTd = makeTextCell(item.metaDescription);

    const matchesPreview = item.matches && item.matches.length > 0
        ? `(${item.matches.length}) ${item.matches.join(" | ")}`
        : "";
    const matchesTd = makeTextCell(matchesPreview);

    const sizeTd = document.createElement("td");
    sizeTd.className = "cell-num";
    sizeTd.textContent = formatBytes(item.bytes);

    const timeTd = document.createElement("td");
    timeTd.className = "cell-num";
    timeTd.textContent = `${item.durationMs} ms`;

    tr.append(rowTd, statusTd, depthTd, urlTd, titleTd, h1Td, metaTd, matchesTd, sizeTd, timeTd);

    const query = filterInput.value.trim().toLowerCase();
    if (query && !matchesFilter(item, query)) {
        tr.hidden = true;
    }

    tr.addEventListener("click", () => {
        selectedIndex = arrayIndex;
        tbody.querySelectorAll("tr").forEach(row => row.classList.remove("selected"));
        tr.classList.add("selected");
        renderDetail();
    });
    tbody.appendChild(tr);
}

function resetResults() {
    results = [];
    selectedIndex = null;
    tbody.innerHTML = "";
    detailPanel.hidden = true;
    statProgress.textContent = "0 / 0";
    statOk.textContent = "0";
    statFail.textContent = "0";
    statElapsed.textContent = "—";
    progressBar.style.width = "0%";
    badgeQueue.textContent = "Queue: 0";
    setExportEnabled(false);
}

btnClear.addEventListener("click", resetResults);

btnCancel.addEventListener("click", () => {
    if (controller) controller.abort();
});

form.addEventListener("submit", async event => {
    event.preventDefault();
    showFormError("");

    const body = {
        mode,
        selector: selectorInput.value.trim(),
        blockPrivateIPs: blockPrivateInput.checked,
        rejectUnauthorized: rejectUnauthorizedInput.checked,
        http2: http2Input.checked,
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

    resetResults();
    setRunning(true);
    controller = new AbortController();

    let okCount = 0;
    let failCount = 0;
    const startTs = performance.now();

    statProgress.textContent = `0 / ${initialTotal}`;
    badgeQueue.textContent = `Queue: ${initialTotal}`;

    try {
        const response = await fetch("/api/crawl", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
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
                    const idx = results.length;
                    results.push(msg.item);
                    if (msg.item.ok) okCount += 1;
                    else failCount += 1;

                    appendResultRow(msg.item, idx);
                    statProgress.textContent = `${msg.completed} / ${msg.total}`;
                    statOk.textContent = String(okCount);
                    statFail.textContent = String(failCount);
                    statElapsed.textContent = `${((performance.now() - startTs) / 1000).toFixed(2)}s`;
                    badgeQueue.textContent = `Queue: ${msg.queueSize}`;
                    const pct = msg.total > 0 ? Math.round((msg.completed / msg.total) * 100) : 0;
                    progressBar.style.width = `${pct}%`;
                    setExportEnabled(true);
                } else if (msg.type === "done") {
                    badgeQueue.textContent = "Queue: 0";
                    statElapsed.textContent = `${(msg.durationMs / 1000).toFixed(2)}s`;
                    progressBar.style.width = "100%";
                }
            }
        }
    } catch (err) {
        if (err.name === "AbortError") {
            showFormError("Crawl cancelled.");
        } else {
            showFormError(err.message || "Crawl failed.");
        }
    } finally {
        controller = null;
        setRunning(false);
    }
});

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
    downloadFile("crawl-results.json", JSON.stringify(results, null, 2), "application/json");
});

function csvEscape(val) {
    const str = String(val ?? "");
    return /[",\n\r]/.test(str) ? `"${str.replace(/"/g, "\"\"")}"` : str;
}

btnExportCsv.addEventListener("click", () => {
    const header = [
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
    downloadFile("crawl-results.csv", [header.join(","), ...rows].join("\n"), "text/csv");
});
