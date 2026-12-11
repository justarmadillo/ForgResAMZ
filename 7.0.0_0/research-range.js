(() => {
    const rowHeight = 72;
    const overscan = 5;
    const number = new Intl.NumberFormat();
    const collectionDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
    const sorts = [
        ["original", "Amazon order"],
        ["rocket", "Rocket sellers", "desc"],
        ["rank", "Sales Rank (BSR)", "asc"],
        ["date", "Date added", "desc"],
        ["bought", "Bought in past month", "desc"],
    ];

    function element(tag, className, text = "") {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text) node.textContent = text;
        return node;
    }

    function button(label, className = "btn btn-sm") {
        const node = element("button", className, label);
        node.type = "button";
        return node;
    }

    function compareValues(a, b, direction) {
        if (a === b) return 0;
        if (a == null) return 1;
        if (b == null) return -1;
        return direction === "asc" ? a - b : b - a;
    }

    function hasRank(record) {
        return record.data?.rank > 0;
    }

    const valueForSort = {
        rank: row => row.data?.rank || null,
        rocket: row => row.data?.publishedDateInt || null,
        date: row => row.data?.publishedDateInt || null,
        bought: row => row.purchases?.count,
    };

    const listingColumns = [
        ["Title", row => row.title],
        ["Brand", row => row.brand],
        ["ASIN", row => row.asin],
        ["Amazon URL", row => row.url],
        ["BSR", row => row.data?.rank || ""],
        ["Date added", row => row.data?.publishedDate],
        ["Bought in past month", row => row.purchases?.display],
        ["Amazon page", row => row.sourcePage],
    ];
    const keywordColumns = [
        ["ResearchFocusKeywords", "Focus keywords", row => row.data?.keywords?.map(keyword => keyword.word).join(", ")],
        ["ResearchAllKeywords", "All keywords", row => row.data?.keywordsAll?.join(", ")],
        ["ResearchLongTailKeywords", "Long-tail keywords", row => row.data?.longTailKeywords?.join(", ")],
    ];

    function applyListing(record, data) {
        record.data = data;
        record.done = true;
        record.brand = globalThis.productorBrandName(data?.brand) || record.brand;
    }

    function mergePageRecords(target, records) {
        for (const record of records) {
            const existing = target.records.get(record.asin);
            if (existing) existing.brand ||= record.brand;
            else target.records.set(record.asin, record);
        }
    }

    function csvCell(value) {
        const text = String(value ?? "");
        const safe = typeof value === "string" && /^(?:[\t\r\n]|\s*[=+\-@])/u.test(text) ? `'${text}` : text;
        return `"${safe.replaceAll('"', '""')}"`;
    }

    async function checkpoint(operation, parameters = {}) {
        const response = await chrome.runtime.sendMessage({ cmd: "productorRangeCheckpoint", operation, ...parameters });
        if (response?.stale) {
            const error = new Error("Saved range changed in another tab");
            error.stale = true;
            throw error;
        }
        if (!response || response.unavailable) {
            const error = new Error(response?.error?.message || "Checkpoint storage unavailable");
            if (response?.error?.stack) error.stack = response.error.stack;
            throw error;
        }
        return response.result;
    }

    function waitForPageCooldown(signal, onTick) {
        return new Promise(resolve => {
            const delay = 5_000 + Math.floor(Math.random() * 5_001);
            const deadline = performance.now() + delay;
            const timer = setTimeout(finish, delay);
            let countdown;

            function tick() {
                const remaining = deadline - performance.now();
                if (remaining <= 0) return;
                const seconds = Math.ceil(remaining / 1_000);
                onTick(seconds);
                countdown = setTimeout(tick, remaining - (seconds - 1) * 1_000);
            }

            function finish() {
                clearTimeout(timer);
                clearTimeout(countdown);
                signal.removeEventListener("abort", finish);
                resolve();
            }
            signal.addEventListener("abort", finish, { once: true });
            tick();
        });
    }

    function create({ api, fetchPage, loadListing, retryNow, onRefresh, onProgress = () => {}, onActiveTargetChange = () => {},
        isActiveSearch, page, marketplace, searchTerm }) {
        const keywordSkips = globalThis.productorKeywordSkips;
        const skippedReview = keywordSkips.createReview();
        const skippedByKeyword = record => !record.done && keywordSkips.matches(record).length > 0;
        const root = element("section", "prdm-page-range");
        root.hidden = true;
        const heading = element("h2", "prdm-page-range-title", "Page range results");
        const countLabel = element("p", "prdm-page-range-count");
        skippedReview.element.classList.add("prdm-page-range-count");
        const collection = element("div", "prdm-page-range-controls prdm-page-range-collection");
        const dateLabel = element("span");
        const refreshResults = button("Refresh results");
        refreshResults.addEventListener("click", () => onRefresh({
            from: state.from, to: state.to, keys: state.keys, skipSponsored: state.skipSponsored, dateCutoff: state.dateCutoff,
        }));
        let retryImmediately;
        retryNow.addEventListener("click", () => retryImmediately?.(true));
        collection.append(dateLabel, refreshResults);
        const saveStatus = element("p", "prdm-page-range-storage-status");
        saveStatus.setAttribute("role", "status");
        saveStatus.hidden = true;
        const pendingErrorSaves = new Map();
        const errorLog = globalThis.productorErrorLog.create({ onDelete: deleteError });
        const controls = element("div", "prdm-page-range-controls");
        const filters = element("div", "prdm-page-range-controls prdm-page-range-filters");
        const excludeLabel = element("label", "prdm-page-range-exclusions", "Exclude keywords in title or brand");
        const exclusionInput = element("input");
        exclusionInput.type = "search";
        exclusionInput.placeholder = "Comma-separated words or phrases";
        exclusionInput.autocomplete = "off";
        excludeLabel.append(exclusionInput);
        const resultsDateLabel = element("label", "prdm-page-range-exclusions", "Hide listings added before");
        const resultsDateInput = element("input");
        resultsDateInput.type = "date";
        resultsDateLabel.append(resultsDateInput);
        const clearResultsDate = button("Clear date filter");
        clearResultsDate.hidden = true;
        const showNoBsrLabel = element("label", "prdm-page-range-no-bsr");
        const showNoBsrInput = element("input");
        showNoBsrInput.type = "checkbox";
        showNoBsrLabel.append(showNoBsrInput, "Show listings without BSR");
        const exportControls = element("div", "prdm-page-range-export");
        const csvSeparator = element("select");
        csvSeparator.setAttribute("aria-label", "CSV separator");
        csvSeparator.add(new Option("Semicolon (;)", ";"));
        csvSeparator.add(new Option("Comma (,)", ","));
        const exportCsv = button("Export CSV");
        exportCsv.disabled = true;
        exportControls.append(showNoBsrLabel, csvSeparator, exportCsv);
        filters.append(excludeLabel, resultsDateLabel, clearResultsDate, exportControls);
        const controlsBySort = new Map();
        const table = element("div", "prdm-page-range-table");
        table.setAttribute("role", "table");
        table.setAttribute("aria-label", "Page range listings");
        const header = element("div", "prdm-page-range-columns prdm-page-range-columns-header");
        header.setAttribute("role", "row");
        header.setAttribute("aria-rowindex", "1");
        for (const label of ["Listing", "BSR", "Date added", "Bought in past month", "Amazon page"]) {
            const cell = element("span", "", label);
            cell.setAttribute("role", "columnheader");
            header.append(cell);
        }
        const viewport = element("div", "prdm-page-range-viewport");
        viewport.tabIndex = 0;
        viewport.setAttribute("aria-label", "Scroll through listings");
        viewport.style.setProperty("--prdm-range-row-height", `${rowHeight}px`);
        const canvas = element("div", "prdm-page-range-canvas");
        canvas.setAttribute("role", "rowgroup");
        viewport.append(canvas);
        table.append(header, viewport);
        const tableWrapper = element("div", "prdm-page-range-table-wrapper");
        tableWrapper.append(table);
        const empty = element("p", "prdm-page-range-empty");
        const details = element("section", "prdm-page-range-details");
        details.hidden = true;
        const detailsHeader = element("div", "prdm-page-range-controls");
        const detailsTitle = element("h3", "prdm-page-range-details-title");
        detailsTitle.tabIndex = -1;
        const closeDetails = button("Close details");
        const detailsBody = element("div");
        detailsHeader.append(detailsTitle, closeDetails);
        details.append(detailsHeader, detailsBody);
        const summary = element("div");
        root.append(heading, countLabel, skippedReview.element, collection, saveStatus, errorLog.element, filters, controls, tableWrapper, empty, details, summary);

        const imagePreview = element("div", "prdm-range-image-preview");
        imagePreview.id = "productor-range-image-preview";
        imagePreview.hidden = true;
        const previewImage = element("img");
        previewImage.decoding = "async";
        imagePreview.append(previewImage);
        const previewEvents = new AbortController();
        let previewTrigger;
        let previewFallback;

        function closeImagePreview(trigger) {
            if (!previewTrigger || (trigger && trigger !== previewTrigger)) return;
            previewTrigger.setAttribute("aria-expanded", "false");
            previewTrigger = undefined;
            imagePreview.hidden = true;
            previewImage.removeAttribute("src");
        }

        function positionImagePreview() {
            if (imagePreview.hidden) return;
            if (!previewTrigger?.isConnected) {
                closeImagePreview();
                return;
            }
            const anchor = previewTrigger.getBoundingClientRect();
            const viewportBounds = viewport.getBoundingClientRect();
            if (anchor.bottom <= Math.max(0, viewportBounds.top) || anchor.top >= Math.min(window.innerHeight, viewportBounds.bottom) ||
                anchor.right <= Math.max(0, viewportBounds.left) || anchor.left >= Math.min(window.innerWidth, viewportBounds.right)) {
                closeImagePreview();
                return;
            }
            const inset = 12;
            const size = Math.min(540, window.innerWidth - 2 * inset, window.innerHeight - 2 * inset);
            const nextToImage = anchor.right + inset + size <= window.innerWidth - inset ?
                anchor.right + inset : anchor.left - size - inset;
            const left = Math.max(inset, Math.min(nextToImage, window.innerWidth - size - inset));
            const top = Math.max(inset, Math.min(anchor.top + (anchor.height - size) / 2, window.innerHeight - size - inset));
            imagePreview.style.left = `${left}px`;
            imagePreview.style.top = `${top}px`;
            imagePreview.style.width = imagePreview.style.height = `${size}px`;
        }

        function showImagePreview(trigger, record) {
            if (previewTrigger === trigger) return;
            closeImagePreview();
            previewTrigger = trigger;
            previewFallback = record.image;
            if (!imagePreview.isConnected) document.body.append(imagePreview);
            previewImage.alt = record.title;
            previewImage.src = record.previewImage || record.image;
        }

        previewImage.addEventListener("load", () => {
            if (!previewTrigger?.isConnected) return;
            imagePreview.hidden = false;
            previewTrigger.setAttribute("aria-expanded", "true");
            positionImagePreview();
        });
        previewImage.addEventListener("error", () => {
            if (!previewTrigger) return;
            if (previewImage.getAttribute("src") !== previewFallback) previewImage.src = previewFallback;
            else closeImagePreview();
        });
        const { signal: previewSignal } = previewEvents;
        window.addEventListener("scroll", positionImagePreview, { capture: true, passive: true, signal: previewSignal });
        window.addEventListener("resize", positionImagePreview, { signal: previewSignal });
        window.addEventListener("pointerdown", event => {
            if (previewTrigger && !previewTrigger.contains(event.target)) closeImagePreview();
        }, { signal: previewSignal });
        window.addEventListener("keydown", event => {
            if (event.key === "Escape") closeImagePreview();
        }, { signal: previewSignal });

        const mounted = new Map();
        let sorted = [];
        let exclusions = [];
        let exclusionRevision = 0;
        let resultFilterRevision = 0;
        let sortKey = "original";
        let sortDirection;
        let openRecord;
        let state;
        let savedId;
        let savedTo;
        let running;
        let allowActiveExtension = false;
        let targetWrite;
        let repaintPageProgress;
        let pendingRefresh;
        let staleRange = false;
        let refreshTimer;
        let animation;

        function updateMetrics() {
            const panel = detailsBody.firstElementChild;
            if (!panel || !openRecord) return;
            api.fillSalesMetrics(panel, openRecord.asin, state.history, state.estimates, state.settings);
        }

        function showDetails(record, focus = false) {
            openRecord = record;
            details.hidden = false;
            detailsTitle.textContent = globalThis.productorSearchPage.productLabel(record);
            if (!record.done) {
                detailsBody.textContent = "Loading selected details…";
            } else {
                const template = element("template");
                template.innerHTML = api.cardMarkup(state.settings, record.asin, true, true);
                const panel = template.content.firstElementChild;
                panel.querySelector(".prdm-entry-bsr")?.closest(".prdm-research-entry").remove();
                panel.querySelector(".prdm-entry-added")?.closest(".prdm-research-entry").remove();
                if (record.data) api.renderProduct(record.data, null, panel, state.settings);
                for (const node of panel.querySelectorAll(".prdm-research-entry span, .prdm-research-entry div, .prdm-research-entry small")) {
                    if (!node.children.length && node.textContent.trim() === "Loading...") node.textContent = "N/A";
                }
                detailsBody.replaceChildren(panel);
                updateMetrics();
            }
            if (focus) detailsTitle.focus();
        }

        function hideDetails() {
            openRecord = undefined;
            details.hidden = true;
            detailsBody.replaceChildren();
        }

        closeDetails.addEventListener("click", () => {
            const opener = mounted.get(openRecord?.asin)?.detailButton;
            hideDetails();
            (opener || viewport).focus({ preventScroll: true });
        });

        function createRow(record) {
            const row = element("div", "prdm-page-range-columns prdm-page-range-row");
            row.dataset.asin = record.asin;
            row.setAttribute("role", "row");
            const product = element("div", "prdm-page-range-product");
            const image = record.image ? button("", "prdm-page-range-image prdm-page-range-image-trigger") :
                element("span", "prdm-page-range-image");
            if (record.image) {
                const thumb = element("img");
                thumb.alt = "";
                thumb.loading = "lazy";
                thumb.decoding = "async";
                thumb.src = record.image;
                image.append(thumb);
                image.setAttribute("aria-label", `Preview image for ${record.title}`);
                image.setAttribute("aria-controls", imagePreview.id);
                image.setAttribute("aria-expanded", "false");
                image.addEventListener("pointerenter", event => {
                    if (event.pointerType !== "touch") showImagePreview(image, record);
                });
                image.addEventListener("pointerleave", event => {
                    if (event.pointerType !== "touch") closeImagePreview(image);
                });
                image.addEventListener("click", () => showImagePreview(image, record));
                image.addEventListener("blur", () => closeImagePreview(image));
            }
            const name = element("div", "prdm-page-range-name");
            const link = element("a", "prdm-page-range-link", record.title);
            link.href = record.url;
            link.target = "_blank";
            link.rel = "noopener noreferrer";
            link.title = record.title;
            const meta = element("div", "prdm-page-range-meta");
            const brand = element("span", "prdm-page-range-brand");
            meta.append(brand);
            name.append(link, meta);
            let detailButton;
            if (state.showListingDetails) {
                detailButton = button("Details", "prdm-page-range-detail-button");
                detailButton.setAttribute("aria-label", `Details for ${record.title}`);
                detailButton.addEventListener("click", () => showDetails(record, true));
                meta.append(detailButton);
            }
            product.append(image, name);
            const rank = element("span", "prdm-page-range-value");
            const date = element("span", "prdm-page-range-value");
            const bought = element("span", "prdm-page-range-value", record.purchases?.display || "—");
            if (record.purchases) bought.title = record.purchases.label;
            const sourcePage = element("span", "prdm-page-range-value", String(record.sourcePage));
            for (const cell of [product, rank, date, bought, sourcePage]) cell.setAttribute("role", "cell");
            row.append(product, rank, date, bought, sourcePage);
            return { row, brand, rank, date, detailButton };
        }

        function drawWindow() {
            if (root.hidden) return;
            const first = Math.max(0, Math.floor(viewport.scrollTop / rowHeight) - overscan);
            const last = Math.min(sorted.length, Math.ceil((viewport.scrollTop + viewport.clientHeight) / rowHeight) + overscan);
            const visible = new Map();
            for (let index = first; index < last; index += 1) visible.set(sorted[index].asin, index);
            // Keep the focused listing mounted while its link or Details button has keyboard focus.
            const focusedControl = document.activeElement;
            const focused = focusedControl?.closest(".prdm-page-range-row");
            if (focused && canvas.contains(focused) && !visible.has(focused.dataset.asin)) {
                const index = sorted.findIndex(record => record.asin === focused.dataset.asin);
                if (index >= 0) visible.set(focused.dataset.asin, index);
            }
            for (const [asin, cells] of mounted) {
                if (visible.has(asin)) continue;
                cells.row.remove();
                mounted.delete(asin);
            }
            let next = canvas.firstElementChild;
            for (const [asin, index] of [...visible].sort((a, b) => a[1] - b[1])) {
                const record = sorted[index];
                const cells = mounted.get(asin) || createRow(record);
                mounted.set(asin, cells);
                if (cells.row === next) next = next.nextElementSibling;
                else canvas.insertBefore(cells.row, next);
                cells.row.style.top = `${index * rowHeight}px`;
                cells.row.setAttribute("aria-rowindex", String(index + 2));
                const rank = record.data?.rank;
                const rankText = rank > 0 ? `# ${number.format(rank)}` : record.done ? "N/A" : "…";
                const dateText = record.data?.publishedDate || (record.done ? "N/A" : "…");
                if (cells.brand.textContent !== (record.brand || "")) {
                    cells.brand.textContent = cells.brand.title = record.brand || "";
                }
                if (cells.rank.textContent !== rankText) cells.rank.textContent = rankText;
                if (cells.date.textContent !== dateText) cells.date.textContent = dateText;
            }
            if (focused && canvas.contains(focused) && document.activeElement !== focusedControl) {
                focusedControl.focus({ preventScroll: true });
            }
            if (previewTrigger && !canvas.contains(previewTrigger)) closeImagePreview();
            else positionImagePreview();
        }

        function queueWindow() {
            if (animation) return;
            animation = requestAnimationFrame(() => {
                animation = undefined;
                drawWindow();
            });
        }

        function refresh() {
            clearTimeout(refreshTimer);
            refreshTimer = undefined;
            const records = [...state.records.values()];
            const skipped = records.filter(skippedByKeyword);
            skippedReview.update(skipped);
            const rocketSort = sortKey === "rocket";
            const rankedOnly = rocketSort || !state.showNoBsr;
            const dateCutoff = Math.max(state.cutoffTime, Date.parse(state.resultsDateCutoff + "T00:00:00") || 0);
            const filtered = dateCutoff || exclusions.length;
            sorted = records.filter(record => !skippedByKeyword(record) && (!rankedOnly || hasRank(record)) &&
                !globalThis.productorListingBefore(record.data, dateCutoff) &&
                !keywordSkips.isExcluded(record, exclusions));
            if (openRecord && !sorted.includes(openRecord)) hideDetails();
            const value = valueForSort[sortKey];
            if (value) sorted.sort((a, b) => compareValues(value(a), value(b), sortDirection));
            const pages = state.from === state.to ? `Amazon page ${state.from}` : `Amazon pages ${state.from}–${state.to}`;
            const count = `${number.format(records.length)} ${records.length === 1 ? "listing" : "listings"}`;
            const shown = number.format(sorted.length);
            const countPrefix = rankedOnly ? `${shown} ranked of ` : filtered ? `${shown} of ` : "";
            countLabel.textContent = `${pages} · ${countPrefix}${count}`;
            const timestamp = state.finished ? state.finishedAt : state.startedAt || state.updatedAt;
            const datePrefix = state.finished ? "Collected" : state.startedAt ? "Collection started" : "Last saved";
            dateLabel.textContent = timestamp ? `${datePrefix} ${collectionDate.format(timestamp)}` : "Collection date unavailable";
            refreshResults.hidden = !onRefresh || !state.id || Boolean(state.retry) || (!state.finished && state.nextPage === state.from);
            showNoBsrLabel.hidden = rocketSort;
            showNoBsrInput.checked = state.showNoBsr;
            showNoBsrInput.disabled = resultsDateInput.disabled = clearResultsDate.disabled = staleRange;
            if (resultsDateInput.value !== state.resultsDateCutoff) resultsDateInput.value = state.resultsDateCutoff;
            clearResultsDate.hidden = !resultsDateInput.value;
            exportCsv.disabled = sorted.length === 0;
            table.setAttribute("aria-rowcount", String(sorted.length + 1));
            tableWrapper.hidden = sorted.length === 0;
            empty.hidden = sorted.length > 0;
            empty.textContent = skipped.length && skipped.length === records.length ? "All collected listings were skipped by keyword." :
                filtered && records.length ? "No listings match the current filters." : rankedOnly ?
                (state.finished ? "No listings with a BSR in this range." : "Listings appear here as their BSR becomes available.") :
                "Results appear here as Amazon pages load.";
            canvas.style.height = `${sorted.length * rowHeight}px`;
            drawWindow();
        }

        function applyExclusions(text) {
            if (exclusionInput.value !== text) exclusionInput.value = text;
            exclusions = keywordSkips.exclusionTerms(text);
        }

        async function saveExclusions(id, text) {
            if (!id) return;
            try {
                await checkpoint("exclusions", { id, text });
            } catch (error) {
                if (!isActiveSearch() || state?.id !== id || exclusionInput.value !== text) return;
                saveStatus.textContent = error.stale ? "This saved run changed in another tab. Reload to edit its filter." :
                    "The exclusion filter could not be saved.";
                saveStatus.hidden = false;
            }
        }

        exclusionInput.addEventListener("input", () => {
            const text = exclusionInput.value;
            exclusionRevision += 1;
            applyExclusions(text);
            saveExclusions(state?.id, text);
            if (!state) return;
            closeImagePreview();
            viewport.scrollTop = 0;
            refresh();
        });

        async function saveResultFilters(target, filters) {
            if (!target.id) return;
            try {
                await checkpoint("resultFilters", { id: target.id, ...filters });
            } catch (error) {
                if (!isActiveSearch() || state !== target ||
                    Object.entries(filters).some(([key, value]) => target[key] !== value)) return;
                saveStatus.textContent = error.stale ? "This saved run changed in another tab. Reload to edit its filters." :
                    "The results filter is applied in this tab. It could not be saved.";
                saveStatus.hidden = false;
            }
        }

        function changeResultFilters(filters) {
            if (!state || !isActiveSearch() || staleRange) return;
            resultFilterRevision += 1;
            Object.assign(state, filters);
            closeImagePreview();
            viewport.scrollTop = 0;
            refresh();
            void saveResultFilters(state, filters);
        }

        showNoBsrInput.addEventListener("change", () => changeResultFilters({ showNoBsr: showNoBsrInput.checked }));
        resultsDateInput.addEventListener("change", () => changeResultFilters({ resultsDateCutoff: resultsDateInput.value }));
        clearResultsDate.addEventListener("click", () => changeResultFilters({ resultsDateCutoff: "" }));

        exportCsv.addEventListener("click", () => {
            refresh();
            if (!sorted.length) return;
            const columns = [...listingColumns, ...keywordColumns.filter(([setting]) => state.settings[setting])
                .map(([, label, value]) => [label, value])];
            const separator = csvSeparator.value;
            const header = columns.map(([label]) => csvCell(label)).join(separator);
            const rows = sorted.map(row => columns.map(([, value]) => csvCell(value(row))).join(separator));
            const url = URL.createObjectURL(new Blob(["\uFEFF", [header, ...rows].join("\r\n"), "\r\n"], { type: "text/csv;charset=utf-8" }));
            const download = element("a");
            const term = searchTerm.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").slice(0, 60);
            download.href = url;
            download.download = `forger${term ? `-${term}` : ""}-pages-${state.from}-${state.to}.csv`;
            document.body.append(download);
            download.click();
            download.remove();
            setTimeout(() => URL.revokeObjectURL(url), 30_000);
        });

        function scheduleRefresh() {
            if (!refreshTimer) refreshTimer = setTimeout(refresh, 180);
        }

        function rangeSignature(from, to, keys, { skipSponsored = false, dateCutoff = "" } = {}) {
            return JSON.stringify([from, to, keys, skipSponsored, dateCutoff]);
        }

        function canResume(from, to, keys, filters = state) {
            const signature = rangeSignature(from, to, keys, filters);
            return !staleRange && (pendingRefresh === signature || (state?.signature === signature && !state.finished));
        }

        function extensionPlan(from, to, keys, filters) {
            if (staleRange || !state?.finished || state.retry || !Number.isSafeInteger(to) || to <= state.to ||
                state.signature !== rangeSignature(from, state.to, keys, filters)) return;
            if (state.lastPage || state.nextPage === state.to + 1) return { lastPage: state.lastPage };
        }

        function loadedPagesText(target) {
            const count = target.nextPage - target.from;
            return `${number.format(count)} ${count === 1 ? "page" : "pages"} loaded`;
        }

        function reportPageProgress(target, detail) {
            onProgress({ phase: "pages", completed: target.nextPage - target.from, total: target.to - target.from + 1, detail });
        }

        function reportSavedProgress(target) {
            if (!target.lastPage && target.nextPage <= target.to) {
                reportPageProgress(target);
                return;
            }
            const records = [...target.records.values()];
            onProgress({ phase: "listings", completed: records.filter(record => record.done).length,
                total: records.length - records.filter(skippedByKeyword).length, detail: loadedPagesText(target) });
        }

        function makeState({ from, to, keys, forceFresh, nextPage = from, lastPage, finished, startedAt, finishedAt, completedThrough,
            updatedAt, history, estimates, errorCount = 0, summary: savedSummary, showNoBsr = false,
            skipSponsored = false, dateCutoff = "", resultsDateCutoff = "", retry }, settings) {
            return {
                from, to, keys, settings, forceFresh, startedAt, updatedAt, finishedAt: finishedAt || (finished ? updatedAt : undefined),
                signature: rangeSignature(from, to, keys, { skipSponsored, dateCutoff }), nextPage, lastPage, finished: Boolean(finished), completedThrough,
                records: new Map(), pageFingerprints: new Set(),
                showListingDetails: keys.some(key => key !== "ResearchSummary" && key !== "ResearchSuggestedKeywords"),
                history: Object.assign(Object.create(null), history), estimates: Object.assign(Object.create(null), estimates),
                savedSummary, showNoBsr, skipSponsored, dateCutoff, resultsDateCutoff,
                cutoffTime: Date.parse(dateCutoff + "T00:00:00") || 0, retry, errorCount, errors: [], unsavedErrors: [],
            };
        }

        function showErrorLog() {
            errorLog.reset(state.errors, {
                count: Math.max(state.errors.length, state.errorCount + state.unsavedErrors.length),
                historyUnavailable: state.legacyErrorLog && !state.errors.length,
                status: errorLogStatus(state),
            });
        }

        function errorLogStatus(target) {
            return target.unsavedErrors.length ? "Some errors are available only in this tab." : target.errorLogStatus;
        }

        function dropError(target, entryId) {
            const index = target.errors.findIndex(entry => entry.entryId === entryId);
            if (index < 0) return;
            target.errors.splice(index, 1);
            const unsavedIndex = target.unsavedErrors.findIndex(entry => entry.entryId === entryId);
            if (unsavedIndex >= 0) target.unsavedErrors.splice(unsavedIndex, 1);
            else target.errorCount = Math.max(0, target.errorCount - 1);
        }

        async function deleteError({ at, entryId }) {
            const target = state;
            await pendingErrorSaves.get(entryId);
            if (!target.unsavedErrors.some(entry => entry.entryId === entryId)) {
                try {
                    if (await checkpoint("deleteError", { id: target.id, at, entryId }) !== true) throw new Error();
                } catch (error) {
                    throw new Error(error?.stale ? "The saved range changed in another tab. Reload this search." :
                        "Couldn’t delete this error. Try again.");
                }
            }
            dropError(target, entryId);
            if (state !== target && state?.id && state.id === target.id) dropError(state, entryId);
            if (isActiveSearch() && (state === target || (state?.id && state.id === target.id))) {
                errorLog.setStatus(errorLogStatus(state));
            }
        }

        function reportError(target, stage, error, context, persist = true) {
            const entry = globalThis.productorErrorLog.entry(stage, error, context);
            target.errors.push(entry);
            if (state === target && isActiveSearch()) errorLog.append(entry);
            function keepInTab() {
                target.unsavedErrors.push(entry);
                if (state === target && isActiveSearch()) errorLog.setStatus(errorLogStatus(target));
            }
            if (!persist || !target.id || !target.errorLease) {
                keepInTab();
                return;
            }
            const saved = checkpoint("recordError", { id: target.id, lease: target.errorLease, entry }).then(() => {
                target.errorCount += 1;
            }, keepInTab).finally(() => pendingErrorSaves.delete(entry.entryId));
            pendingErrorSaves.set(entry.entryId, saved);
            return saved;
        }

        function resetView() {
            closeImagePreview();
            api.unmount(summary);
            mounted.clear();
            sorted = [];
            canvas.replaceChildren();
            viewport.scrollTop = 0;
            hideDetails();
        }

        async function readState(run, settings, active) {
            const recovered = makeState(run, settings);
            recovered.id = run.id;
            recovered.lease = recovered.errorLease = run.lease;
            recovered.legacyErrorLog = run.errorCount == null;
            for (let from = run.from; from < run.nextPage && active(); from += 12) {
                const batch = await checkpoint("pages", { id: run.id, from, to: Math.min(from + 11, run.nextPage - 1) });
                for (const saved of batch) {
                    recovered.pageFingerprints.add(saved.fingerprint);
                    mergePageRecords(recovered, saved.records);
                }
            }
            let after;
            while (active() && recovered.records.size) {
                const batch = await checkpoint("listings", { id: run.id, after });
                for (const saved of batch) {
                    const record = recovered.records.get(saved.asin);
                    if (record) applyListing(record, saved.data);
                    if (saved.history) recovered.history[saved.asin] = saved.history;
                    if (saved.estimates) recovered.estimates[saved.asin] = saved.estimates;
                }
                if (batch.length < 250) break;
                after = batch.at(-1).asin;
            }
            if (run.errorCount > 0 && active()) {
                try {
                    recovered.errors = await checkpoint("reportErrors", { id: run.id });
                    recovered.errorCount = recovered.errors.length;
                } catch (error) {
                    if (error.stale) throw error;
                    recovered.errorLogStatus = "Saved errors could not be loaded.";
                    if (active()) await reportError(recovered, "Load saved error log", error);
                }
            }
            return recovered;
        }

        async function restoreSummary(recovered, active) {
            if (!recovered.finished || !recovered.savedSummary) return;
            const products = [...recovered.records.values()].filter(record => record.data &&
                !globalThis.productorListingBefore(record.data, recovered.cutoffTime)).map(record => record.data);
            await api.renderExtras({ products, researchSettings: recovered.settings, marketplace, searchTerm, page, summary,
                loadedPages: recovered.nextPage - recovered.from, active, restoredSummary: recovered.savedSummary });
        }

        function showStorageUnavailable() {
            saveStatus.textContent = "Local storage is unavailable. The latest progress is kept in this tab.";
            saveStatus.hidden = false;
        }

        async function save(operation, parameters, context) {
            const writing = state;
            if (!writing.id || !writing.lease) return;
            try {
                return await checkpoint(operation, { id: writing.id, lease: writing.lease, ...parameters });
            } catch (error) {
                if (error.stale) throw error;
                writing.lease = undefined;
                if (state === writing && isActiveSearch()) {
                    showStorageUnavailable();
                    await reportError(writing, `Save checkpoint (${operation})`, error, context);
                }
            }
        }

        async function extendRange(to, lease, randomCooldowns) {
            const target = state;
            const { id, from, to: previousTo, keys } = target;
            const filtersAtStart = resultFilterRevision;
            if (id && target.lease) {
                const saved = await checkpoint("extend", { id, lease, from, previousTo, to, keys, randomCooldowns });
                savedTo = saved.to;
                target.lease = target.errorLease = saved.lease;
                target.updatedAt = saved.updatedAt;
                if (filtersAtStart === resultFilterRevision) {
                    target.showNoBsr = saved.showNoBsr === true;
                    target.resultsDateCutoff = saved.resultsDateCutoff || "";
                }
            }
            Object.assign(target, { to, signature: rangeSignature(from, to, keys, target), completedThrough: previousTo,
                finished: false, finishedAt: undefined });
        }

        function activeTarget() {
            if (allowActiveExtension && running && !running.signal.aborted && !state.retry && !state.lastPage && isActiveSearch()) return state.to;
        }

        async function extendActive(to) {
            const previousTo = activeTarget();
            if (previousTo === undefined) throw new Error("The run is no longer accepting more pages.");
            if (!Number.isSafeInteger(to) || to <= previousTo) throw new Error(`Enter a page after ${previousTo}.`);
            if (targetWrite) throw new Error("Wait for the current target to be saved.");
            const target = state;
            const controller = running;
            const writing = Promise.resolve().then(async () => {
                if (target.id && target.lease) {
                    let saved;
                    try {
                        saved = await checkpoint("extendActive", { id: target.id, lease: target.lease, previousTo, to });
                    } catch (error) {
                        throw new Error(error.stale ? "The saved range changed in another tab. Reload this search." :
                            "Could not save the new target. Try again.");
                    }
                    if (saved?.error === "lastPage") throw new Error(`Amazon results end on page ${saved.lastPage}.`);
                    if (saved?.error === "finished") throw new Error("The run finished. Increase To page to extend it again.");
                    if (saved?.to !== to || saved.error) throw new Error("The run could not be extended. Check the current target and try again.");
                    savedTo = saved.to;
                    target.updatedAt = saved.updatedAt;
                }
                target.to = to;
                target.signature = rangeSignature(target.from, to, target.keys, target);
                if (running === controller && isActiveSearch()) {
                    repaintPageProgress?.();
                    refresh();
                    onActiveTargetChange();
                }
                return to;
            });
            targetWrite = writing;
            try {
                return await writing;
            } finally {
                targetWrite = undefined;
            }
        }

        function preparePage(result, number, target) {
            const rawFingerprint = result.records.map(record =>
                target.skipSponsored && record.isAdvertising ? "*" + record.asin : record.asin).join(",");
            const onlySponsored = target.skipSponsored && result.records.every(record => record.isAdvertising);
            const fingerprint = onlySponsored ? "sponsored:" + number + ":" + rawFingerprint : rawFingerprint;
            if (result.selectedPage && result.selectedPage !== number) throw new Error(`Amazon returned page ${result.selectedPage}`);
            if (!rawFingerprint) throw new Error("Amazon returned no product listings");
            if (target.pageFingerprints.has(fingerprint)) throw new Error("Amazon returned the same listings as an earlier page");
            const records = new Map();
            for (const record of result.records) {
                if (target.skipSponsored && record.isAdvertising) continue;
                const existing = target.records.get(record.asin);
                if (existing && (existing.brand || !record.brand)) continue;
                const first = records.get(record.asin);
                if (first) first.brand ||= record.brand;
                else records.set(record.asin, record);
            }
            return { number, records: [...records.values()], fingerprint, last: result.last };
        }

        function applyPage({ number, records, fingerprint, last }) {
            state.pageFingerprints.add(fingerprint);
            mergePageRecords(state, records);
            state.nextPage += 1;
            if (last) {
                state.lastPage = number;
                onActiveTargetChange();
            }
        }

        for (const [key, label, initialDirection] of sorts) {
            const control = button(label);
            control.setAttribute("aria-label", label);
            control.setAttribute("aria-pressed", String(key === sortKey));
            control.addEventListener("click", () => {
                sortDirection = initialDirection && sortKey === key && sortDirection === initialDirection && key !== "rocket" ?
                    (initialDirection === "asc" ? "desc" : "asc") : initialDirection;
                sortKey = key;
                for (const [otherKey, otherButton] of controlsBySort) {
                    otherButton.setAttribute("aria-pressed", String(otherKey === key));
                    const arrow = otherKey === key && sortDirection ? (sortDirection === "asc" ? " ↑" : " ↓") : "";
                    otherButton.textContent = otherButton.getAttribute("aria-label") + arrow;
                }
                viewport.scrollTop = 0;
                refresh();
            });
            controlsBySort.set(key, control);
            controls.append(control);
        }
        viewport.addEventListener("scroll", queueWindow, { passive: true });
        const resize = new ResizeObserver(queueWindow);
        resize.observe(viewport);

        async function run({ from, to, settings, keys, status, filters, refreshExisting = false, randomCooldowns = false }) {
            if (staleRange) return;
            const signature = rangeSignature(from, to, keys, filters);
            refreshExisting ||= pendingRefresh === signature;
            const extension = !refreshExisting && extensionPlan(from, to, keys, filters);
            if (extension?.lastPage) return;
            pendingRefresh = refreshExisting ? signature : undefined;
            const restart = !extension && (refreshExisting || state?.signature !== signature || state.finished);
            const replacement = refreshExisting ? makeState({ from, to, keys, forceFresh: true, startedAt: Date.now(),
                ...filters, showNoBsr: state.showNoBsr, resultsDateCutoff: state.resultsDateCutoff }, settings) : undefined;
            if (restart && !replacement) {
                resetView();
                state = makeState({ from, to, keys, ...filters, startedAt: Date.now() }, settings);
                saveStatus.hidden = true;
                showErrorLog();
            }
            const controller = new AbortController();
            running = controller;
            const { signal } = controller;
            const active = () => running === controller && !signal.aborted && isActiveSearch();
            const aborted = new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
            let pageProgressTarget;
            function showPageProgress(target, detail) {
                pageProgressTarget = target;
                repaintPageProgress = () => reportPageProgress(target, detail?.());
                repaintPageProgress();
            }
            const hasMorePages = () => state.nextPage <= state.to && !state.lastPage;
            const waitForTargetWrite = () => targetWrite?.catch(() => {});
            const report = (stage, error, context) => {
                if (active()) return reportError(state, stage, error, context);
            };

            async function waitForRetry(retry) {
                function countdown() {
                    const seconds = Math.max(0, Math.ceil((retry.until - Date.now()) / 1000));
                    status.textContent = `${retry.context} · Retry ${retry.failures} of 2 in ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
                    return seconds;
                }
                if (!countdown()) return false;
                return new Promise(resolve => {
                    const timer = setInterval(() => { if (!active() || !countdown()) finish(); }, 500);
                    const onAbort = () => finish();
                    function finish(manual = false) {
                        clearInterval(timer);
                        signal.removeEventListener("abort", onAbort);
                        retryImmediately = undefined;
                        retryNow.hidden = true;
                        resolve(manual);
                    }
                    retryImmediately = finish;
                    retryNow.hidden = false;
                    signal.addEventListener("abort", onAbort, { once: true });
                    if (!active()) finish();
                });
            }

            async function recordFailure(kind, item, context, error, failures, failedAt = Date.now()) {
                const restricted = [401, 403].includes(error.status) || /captcha|requires verification/i.test(error.message);
                const permanent = error.status >= 400 && error.status < 500 && ![408, 425, 429].includes(error.status);
                const paused = restricted || permanent || failures >= 3;
                const until = paused ? 0 : Math.max(failedAt + 8 * 60_000, error.retryAfter || 0);
                const retry = state.retry = { kind, item, context, failures, paused, until };
                const reason = failures >= 3 ? `Both retries failed. ${error.message}` : error.message;
                const entry = paused ? globalThis.productorErrorLog.entry("Paused", reason, context) : undefined;
                await save("retryState", { retry, entry }, context);
                if (!active()) return;
                onActiveTargetChange();
                if (paused) {
                    state.errors.push(entry);
                    if (state.lease) state.errorCount++;
                    else state.unsavedErrors.push(entry);
                    errorLog.append(entry);
                    errorLog.element.open = true;
                    if (!state.lease) void checkpoint("pauseAlert", { entry }).catch(() => {});
                    status.textContent = `Paused · ${context}. ${entry.message}. Click Resume when Amazon is available.`;
                }
                return retry;
            }

            const skippedRequest = Symbol("skipped listing");
            const collectedSinceMetrics = new Set();

            async function requestWithRecovery(kind, item, context, request, shouldSkip = () => false) {
                let retry = state.retry;
                if (retry && (retry.kind !== kind || retry.item !== item)) throw new Error("Saved retry does not match the pending request");
                if (retry?.paused) {
                    await save("retryState", { retry: null }, context);
                    retry = state.retry = undefined;
                }
                let initialError;
                if (retry?.inFlight) initialError = new Error("The retry was interrupted before its result was saved");
                while (active()) {
                    let manualRetry = false;
                    if (retry && !initialError) {
                        manualRetry = await waitForRetry(retry);
                        if (!active()) return;
                        if (shouldSkip()) return skippedRequest;
                        retry = state.retry = { ...retry, inFlight: true };
                        await save("retryState", { retry }, context);
                    }
                    if (!active()) return;
                    if (shouldSkip()) return skippedRequest;
                    try {
                        if (initialError) throw initialError;
                        if (retry) status.textContent = `Retrying ${context}…`;
                        return await request(manualRetry);
                    } catch (error) {
                        if (!active() || error.stale) throw error;
                        initialError = undefined;
                        retry = await recordFailure(kind, item, context, error, (retry?.failures || 0) + 1);
                        if (!retry || retry.paused) return;
                    }
                }
            }

            let previousPageFetched = false;
            async function collectPages() {
                while (active() && hasMorePages()) {
                    const sourcePage = state.nextPage;
                    const pageLabel = () => `Amazon page ${number.format(sourcePage)} of ${number.format(state.to)}`;
                    if (randomCooldowns && previousPageFetched) {
                        await waitForPageCooldown(signal, seconds => {
                            if (active()) showPageProgress(state, () => `Next request in ${seconds} s · ${pageLabel()}`);
                        });
                        if (!active()) return false;
                    }
                    showPageProgress(state, () => `Loading ${pageLabel()}`);
                    try {
                        const page = await requestWithRecovery("page", sourcePage, `Amazon page ${sourcePage}`, async manualRetry =>
                            preparePage(await fetchPage(sourcePage, signal, manualRetry || state.forceFresh), sourcePage, state));
                        if (!active() || !page) return false;
                        await save("page", page, `Amazon page ${sourcePage}`);
                        if (!active()) return false;
                        state.retry = undefined;
                        status.textContent = "";
                        applyPage(page);
                        previousPageFetched = true;
                        scheduleRefresh();
                    } catch (error) {
                        if (error.stale) throw error;
                        if (!active()) return false;
                        await reportError(state, "Load search page", error, `Amazon page ${sourcePage}`);
                        if (active()) status.textContent = `Amazon page ${sourcePage} could not be loaded. Click Resume to retry.`;
                        return false;
                    }
                }
                return active();
            }

            async function collectListings(records) {
                if (!records.length) return true;
                const skippedRecords = () => new Set(records.filter(skippedByKeyword));
                let skipped = skippedRecords();
                const pending = records.filter(record => !record.done && !skipped.has(record));
                let listingsProcessed = records.filter(record => record.done).length;
                let revision = keywordSkips.revision;
                const detail = loadedPagesText(state);
                function showListingProgress() {
                    if (revision !== keywordSkips.revision) {
                        revision = keywordSkips.revision;
                        skipped = skippedRecords();
                    }
                    onProgress({ phase: "listings", completed: listingsProcessed, total: records.length - skipped.size, detail });
                }
                showListingProgress();
                const contextFor = record => `ASIN ${record.asin} · Amazon page ${record.sourcePage}`;
                const fetchListing = (record, retrying, manualRetry = false) =>
                    loadListing(record, keys, signal, retrying || state.forceFresh, manualRetry, state.cutoffTime);

                async function storeListing(record, data) {
                    if (!active()) return;
                    await save("listing", { asin: record.asin, data }, contextFor(record));
                    if (!active()) return;
                    applyListing(record, data);
                    skipped.delete(record);
                    collectedSinceMetrics.add(record.asin);
                    listingsProcessed += 1;
                    showListingProgress();
                    if (openRecord === record) showDetails(record);
                    scheduleRefresh();
                }

                let work = pending;
                while ((work.length || state.retry?.kind === "listing") && active()) {
                    const failures = new Map();
                    if (!state.retry) {
                        await Promise.race([api.runQueue(work.map(record => async () => {
                            if (!active() || failures.size || skippedByKeyword(record)) return;
                            let data;
                            try {
                                data = await fetchListing(record, false);
                            } catch (error) {
                                if (!active()) return;
                                const at = Date.now();
                                failures.set(record, { error, at });
                                if (failures.size === 1 || (!state.retry?.paused && [401, 403].includes(error.status))) {
                                    await recordFailure("listing", record.asin, contextFor(record), error, 1, at);
                                }
                                return;
                            }
                            await storeListing(record, data);
                        }), 3), aborted]);
                        if (!active() || state.retry?.paused) return false;
                    }
                    if (state.retry) {
                        const first = state.records.get(state.retry.item);
                        failures.delete(first);
                        // Responses already in flight can carry a longer server cooldown.
                        for (const { error } of failures.values()) {
                            if (error.retryAfter > state.retry.until) {
                                state.retry.until = error.retryAfter;
                                await save("retryState", { retry: state.retry }, state.retry.context);
                            }
                        }
                        for (const record of [first, ...failures.keys()]) {
                            const context = contextFor(record);
                            if (failures.has(record)) {
                                const { error, at } = failures.get(record);
                                const retry = await recordFailure("listing", record.asin, context, error, 1, at);
                                if (!retry || retry.paused) return false;
                            }
                            const data = await requestWithRecovery("listing", record.asin, context,
                                manualRetry => fetchListing(record, true, manualRetry), () => skippedByKeyword(record));
                            if (!active() || !data) return false;
                            if (data === skippedRequest) await save("retryState", { retry: null }, context);
                            else await storeListing(record, data);
                            state.retry = undefined;
                            status.textContent = "";
                        }
                        onActiveTargetChange();
                    }
                    work = records.filter(record => !record.done && !skippedByKeyword(record));
                }
                return active();
            }

            async function collectExtras(records, metricsThrough) {
                if (!keys.length || !records.length) return true;
                const completed = records.filter(record => record.data &&
                    !globalThis.productorListingBefore(record.data, state.cutoffTime));
                const products = completed.map(record => record.data);
                const metricsProducts = metricsThrough == null ? products : completed
                    .filter(record => record.sourcePage > metricsThrough || collectedSinceMetrics.has(record.asin)).map(record => record.data);
                let failedExtras = false;
                async function applyMetrics(type, data) {
                    if (!active()) return;
                    await save("metrics", { type, data }, type);
                    if (!active()) return;
                    Object.assign(state[type], data);
                    updateMetrics();
                }
                onProgress({ phase: "extras" });
                await Promise.race([api.renderExtras({
                    products, metricsProducts, researchSettings: settings, marketplace, searchTerm, page, summary, active,
                    onProgress(event) { if (active()) onProgress(event); },
                    reportError(stage, error, context) {
                        failedExtras = true;
                        return report(stage, error, context);
                    },
                    loadedPages: state.nextPage - from,
                    rangeMetrics: {
                        saveHistory: data => applyMetrics("history", data),
                        saveEstimates: data => applyMetrics("estimates", data),
                        saveSummary(data) { if (active()) state.savedSummary = data; },
                    },
                }), aborted]);
                if (active() && failedExtras) status.textContent = "Some research details could not be loaded. Click Resume to retry.";
                return active() && !failedExtras;
            }

            try {
                refresh();
                let firstPage;
                if (replacement) {
                    if (state.id && state.lease) {
                        const saved = await checkpoint("claimRefresh", { id: state.id, expectedLease: state.lease,
                            expectedTo: state.to, lease: crypto.randomUUID() });
                        state.lease = state.errorLease = saved.lease;
                        state.retry = saved.retry;
                    }
                    status.textContent = "";
                    showPageProgress(replacement, () => `Refreshing Amazon page ${number.format(from)} of ${number.format(to)}`);
                    try {
                        firstPage = await requestWithRecovery("refresh", from, `Amazon page ${from}`, async () =>
                            preparePage(await fetchPage(from, signal, true), from, replacement));
                        if (!firstPage) return;
                    } catch (error) {
                        if (active()) {
                            await reportError(state, "Refresh search page", error, `Amazon page ${from}`);
                            if (active()) status.textContent = `Amazon page ${from} could not be refreshed. Click Resume to retry the refresh.`;
                        }
                        return;
                    }
                    if (!active()) return;
                } else if (!extension && state.nextPage <= to && !state.lastPage) {
                    status.textContent = "";
                    showPageProgress(state);
                }
                try {
                    const lease = crypto.randomUUID();
                    if (extension) {
                        status.textContent = `Extending the run through Amazon page ${to}…`;
                        await extendRange(to, lease, randomCooldowns);
                        if (isActiveSearch()) {
                            showPageProgress(state);
                            refresh();
                        }
                    } else if (restart) {
                        const id = crypto.randomUUID();
                        const exclusionText = exclusionInput.value;
                        const writing = replacement || state;
                        const filtersAtStart = resultFilterRevision;
                        writing.showNoBsr = state.showNoBsr;
                        writing.resultsDateCutoff = state.resultsDateCutoff;
                        const saved = await checkpoint("start", { id, lease, expectedId: savedId, expectedTo: savedTo,
                            expectedLease: replacement ? state.lease : undefined,
                            plan: { from, to, keys, forceFresh: refreshExisting, exclusionText, randomCooldowns,
                                ...filters, showNoBsr: writing.showNoBsr, resultsDateCutoff: writing.resultsDateCutoff }, firstPage });
                        savedId = id;
                        savedTo = to;
                        writing.id = id;
                        writing.lease = writing.errorLease = lease;
                        writing.startedAt = saved?.startedAt || writing.startedAt;
                        if (exclusionInput.value !== exclusionText) saveExclusions(id, exclusionInput.value);
                        if (filtersAtStart !== resultFilterRevision) {
                            writing.showNoBsr = state.showNoBsr;
                            writing.resultsDateCutoff = state.resultsDateCutoff;
                            void saveResultFilters(writing, {
                                showNoBsr: writing.showNoBsr, resultsDateCutoff: writing.resultsDateCutoff,
                            });
                        }
                    } else if (state.id && state.lease) {
                        const revision = exclusionRevision;
                        const filtersAtStart = resultFilterRevision;
                        const saved = await checkpoint("claim", { id: state.id, lease, expectedLease: state.lease, expectedTo: to, randomCooldowns });
                        state.errorLease = saved.lease;
                        const recovered = await readState(saved, settings, active);
                        if (!active()) return;
                        if (state.unsavedErrors.length) {
                            recovered.unsavedErrors.push(...state.unsavedErrors);
                            recovered.errors.push(...state.unsavedErrors);
                        }
                        if (filtersAtStart !== resultFilterRevision) {
                            recovered.showNoBsr = state.showNoBsr;
                            recovered.resultsDateCutoff = state.resultsDateCutoff;
                        }
                        resetView();
                        state = recovered;
                        if (revision === exclusionRevision) applyExclusions(saved.exclusionText || "");
                        showErrorLog();
                        refresh();
                        if (recovered.finished) {
                            await restoreSummary(recovered, active);
                            if (active()) {
                                onProgress({ phase: "complete" });
                                status.textContent = "Saved results restored.";
                            }
                            return;
                        }
                    }
                } catch (error) {
                    if (error.stale) throw error;
                    if (active()) await reportError(state, extension ? "Extend page range" : replacement ? "Save refresh" :
                        restart ? "Start saved run" : "Resume saved run", error);
                    if (extension) {
                        if (isActiveSearch()) status.textContent = "Could not extend the run. Click Extend run to try again.";
                        return;
                    }
                    if (replacement) {
                        if (active()) status.textContent = "Could not save the refresh. Click Resume to retry the refresh.";
                        return;
                    }
                    state.lease = undefined;
                    if (active()) showStorageUnavailable();
                }
                if (replacement && isActiveSearch()) {
                    resetView();
                    state = replacement;
                    pendingRefresh = undefined;
                    saveStatus.hidden = true;
                    applyPage(firstPage);
                    showErrorLog();
                    refresh();
                }
                if (!active()) return;
                status.textContent = "";
                if (state.retry?.kind === "navigation") {
                    const { item, context } = state.retry;
                    const page = await requestWithRecovery("navigation", item, context, async () => {
                        const page = await fetchPage(item, signal, true);
                        if (!page.records.length) throw new Error("Amazon returned no search results on reload");
                        return page;
                    });
                    if (!active() || !page) return;
                    await save("retryState", { retry: null }, context);
                    state.retry = undefined;
                    status.textContent = "";
                }
                allowActiveExtension = true;
                onActiveTargetChange();
                previousPageFetched = Boolean(firstPage);
                let metricsThrough = state.completedThrough;
                let records;
                while (active()) {
                    if (state.retry?.kind === "listing") {
                        const record = state.records.get(state.retry.item);
                        if (!record || !await collectListings([record])) return;
                    }
                    if (!await collectPages()) return;
                    await waitForTargetWrite();
                    if (!active()) return;
                    if (hasMorePages()) continue;
                    pageProgressTarget = undefined;
                    repaintPageProgress = undefined;
                    records = [...state.records.values()];
                    const keywordRevision = keywordSkips.revision;
                    if (!await collectListings(records)) return;
                    await waitForTargetWrite();
                    if (!active()) return;
                    if (hasMorePages()) continue;
                    if (keywordRevision !== keywordSkips.revision) continue;
                    if (!await collectExtras(records, metricsThrough)) return;
                    metricsThrough = state.nextPage - 1;
                    collectedSinceMetrics.clear();
                    await waitForTargetWrite();
                    if (!hasMorePages() && keywordRevision === keywordSkips.revision) break;
                }
                if (!active()) return;
                allowActiveExtension = false;
                onActiveTargetChange();
                state.finishedAt = await save("finish", { expectedTo: state.to, summary: state.savedSummary }) || Date.now();
                if (!isActiveSearch()) return;
                state.finished = true;
                onProgress({ phase: "complete" });
                const checked = records.filter(record => record.done).length;
                const loadedMessage = `${loadedPagesText(state)}. ${number.format(checked)} ${checked === 1 ? "listing" : "listings"} processed.`;
                if (state.lastPage) status.textContent = `Amazon results ended on page ${state.lastPage}. ${loadedMessage}`;
                else status.textContent = `${loadedMessage} Increase To page to extend this run.`;
            } catch (error) {
                if (running !== controller || !isActiveSearch()) return;
                if (!error.stale) {
                    if (!active()) return;
                    await reportError(state, "Finish page range scan", error);
                    if (active()) status.textContent = "Page range could not finish. Click Resume to continue.";
                    return;
                }
                reportError(state, "Save page range scan", error, undefined, false);
                staleRange = true;
                controller.abort();
                status.textContent = "The saved range changed in another tab. Reload this search to open it again.";
            } finally {
                if (running === controller) {
                    allowActiveExtension = false;
                    await waitForTargetWrite();
                    if (isActiveSearch() && state?.lease && !staleRange &&
                        (signal.aborted || (!state.finished && !state.retry))) {
                        await save("suspendRetry", {}, state.retry?.context).catch(() => {});
                    }
                }
                if (running === controller) {
                    if (pageProgressTarget && isActiveSearch()) reportPageProgress(pageProgressTarget);
                    if (signal.aborted && canResume(from, pendingRefresh ? to : state.to, keys)) {
                        status.textContent = pendingRefresh ? "Refresh paused. Click Resume to continue the refresh." :
                            "Page range paused. Click Resume to continue.";
                    }
                    running = undefined;
                    repaintPageProgress = undefined;
                    onActiveTargetChange();
                    refresh();
                }
            }
        }

        return {
            element: root,
            run,
            canResume,
            extensionPlan,
            activeTarget,
            extendActive,
            isStale() { return staleRange; },
            keywordsChanged() {
                if (state) refresh();
            },
            async restore(researchSettings) {
                try {
                    const saved = await checkpoint("read");
                    if (!saved || !isActiveSearch()) return;
                    savedId = saved.id;
                    savedTo = saved.to;
                    const recovered = await readState(saved, researchSettings(saved.keys, saved.from), isActiveSearch);
                    if (!isActiveSearch()) return;
                    state = recovered;
                    if (state.retry?.kind === "refresh") pendingRefresh = state.signature;
                    applyExclusions(saved.exclusionText || "");
                    showErrorLog();
                    refresh();
                    await restoreSummary(recovered, isActiveSearch);
                    if (!recovered.finished && isActiveSearch()) reportSavedProgress(recovered);
                    return { id: saved.id, from: saved.from, to: saved.to, keys: saved.keys, finished: saved.finished && !saved.retry,
                        autoRetry: saved.autoRetry, retry: saved.retry,
                        lastPage: saved.lastPage, randomCooldowns: saved.randomCooldowns,
                        skipSponsored: recovered.skipSponsored, dateCutoff: recovered.dateCutoff };
                } catch (error) {
                    if (isActiveSearch() && !error.stale) showStorageUnavailable();
                }
            },
            async consumeResume(id) {
                try {
                    return await checkpoint("consumeResume", { id });
                } catch {
                    return false;
                }
            },
            hasSavedProgress() { return Boolean(savedId); },
            async clearSavedProgress() {
                if (savedId) await checkpoint("clear", { id: savedId });
                savedId = undefined;
                savedTo = undefined;
                state = undefined;
                pendingRefresh = undefined;
                staleRange = false;
                applyExclusions("");
                resetView();
                errorLog.reset();
                root.hidden = true;
                saveStatus.hidden = true;
            },
            pause() {
                running?.abort();
                if (state?.retry && state.lease) void save("suspendRetry", {}, state.retry.context).catch(() => {});
            },
            setVisible(visible, blocked) {
                root.hidden = !visible || !state;
                refreshResults.disabled = Boolean(blocked || staleRange);
                showNoBsrInput.disabled = resultsDateInput.disabled = clearResultsDate.disabled = staleRange;
                if (!root.hidden) queueWindow();
                else closeImagePreview();
                return !root.hidden;
            },
            dispose() {
                running?.abort();
                running = undefined;
                allowActiveExtension = false;
                repaintPageProgress = undefined;
                clearTimeout(refreshTimer);
                cancelAnimationFrame(animation);
                resize.disconnect();
                closeImagePreview();
                previewEvents.abort();
                imagePreview.remove();
                api.unmount(summary);
            },
        };
    }

    globalThis.productorPageRange = { create };
})();
