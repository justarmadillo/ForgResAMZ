(() => {
    const { cardSelector, pastMonthPurchases, parseSearchPage, isSponsored, listingTitle, listingBrand } = globalThis.productorSearchPage;
    // Keep the field order stable so existing page-range checkpoints can be resumed.
    const researchFields = [
        ["ResearchFocusKeywords", "Focus keywords", "main"],
        ["ResearchAllKeywords", "All keywords", "main"],
        ["ResearchLongTailKeywords", "Long-tail keywords", "main"],
        ["ResearchSuggestedKeywords", "Keyword suggestions", "main"],
        ["ResearchCategoriesBsr", "Sales rank categories"],
        ["ResearchCategoryBsrLast90Days", "90-day average BSR"],
        ["ResearchEstimatedSales", "Estimated sales"],
        ["ResearchReviews", "Reviews and ratings"],
        ["ResearchPrice", "Price", "main"],
        ["ResearchAsin", "ASIN"],
        ["ResearchBrand", "Brand"],
        ["ResearchIsAmazonChoice", "Amazon’s Choice"],
        ["ResearchMerchantType", "Merchant type"],
        ["ResearchKdpPagesCount", "KDP page count"],
        ["ResearchSummary", "BSR summary"],
        ["ResearchButtons", "Listing tools and Excel export"],
    ];
    const basicValueSelector = ".prdm-entry-bsr, .prdm-entry-added";
    const rankFormatter = new Intl.NumberFormat();
    const localFields = new Set(["ResearchSummary", "ResearchAsin", "ResearchCategoryBsrLast90Days"]);
    let currentSearch;
    let searchConfig;

    function makeElement(tag, text, className) {
        const element = document.createElement(tag);
        if (text) element.textContent = text;
        if (className) element.className = className;
        return element;
    }

    function makeResearchProgress() {
        const panel = makeElement("div", "", "prdm-research-progress");
        const heading = makeElement("div", "", "prdm-research-progress-heading");
        const stage = makeElement("span", "", "prdm-research-progress-stage");
        const count = makeElement("span", "", "prdm-research-progress-count");
        const detail = makeElement("div", "", "prdm-research-progress-detail");
        const summary = makeElement("div", "", "prdm-research-progress-summary");
        const bar = makeElement("progress");
        const percent = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 0 });
        const stages = { pages: "Amazon pages", listings: "Listing details", extras: "Additional research" };
        heading.append(stage, count);
        panel.append(heading, bar, detail, summary);
        panel.hidden = true;
        let metrics;
        let summaryStep;

        function setText(element, text) {
            if (element.textContent !== text) element.textContent = text;
            element.hidden = !text;
        }

        function counts(completed, total, unit) {
            return `${rankFormatter.format(completed)} of ${rankFormatter.format(total)} ${unit} ` +
                `(${percent.format(Math.floor(completed * 100 / total) / 100)}) · ${rankFormatter.format(total - completed)} remaining`;
        }

        function reset() {
            panel.hidden = true;
            delete panel.dataset.phase;
            metrics = undefined;
            summaryStep = undefined;
        }

        function report(event) {
            const { phase, total } = event;
            if (phase === "complete") {
                reset();
                return;
            }
            if (phase === "extras") {
                metrics = undefined;
                summaryStep = undefined;
            } else if (phase === "metrics") metrics = event;
            else if (phase === "summary") summaryStep = event;
            const activePhase = phase === "metrics" || phase === "summary" ? "extras" : phase;
            const label = stages[activePhase];
            const measuring = activePhase === "extras" ? metrics : event;
            const amount = measuring?.total;
            const done = measuring?.completed;
            let countText = "";
            if (amount > 0) {
                const unit = activePhase === "pages" ? (amount === 1 ? "page loaded" : "pages loaded") :
                    activePhase === "listings" ? (amount === 1 ? "listing processed" : "listings processed") :
                        (amount === 1 ? "listing checked for metrics" : "listings checked for metrics");
                countText = counts(done, amount, unit);
                bar.max = amount;
                bar.value = done;
                bar.setAttribute("aria-valuetext", countText);
            } else {
                bar.removeAttribute("value");
                bar.removeAttribute("aria-valuetext");
                if (total === 0 && phase === "listings") countText = "No listings to process";
            }
            bar.hidden = amount === 0;
            bar.setAttribute("aria-label", metrics && activePhase === "extras" ? "Listing metrics" : label);
            if (panel.dataset.phase !== activePhase) panel.dataset.phase = activePhase;
            setText(stage, label);
            setText(count, countText);
            setText(detail, event.detail || "");
            setText(summary, activePhase === "extras" && summaryStep ?
                (summaryStep.completed ? "Research summary ready" : "Research summary pending") : "");
            panel.hidden = false;
        }

        function settle() {
            if (!bar.hasAttribute("value")) bar.hidden = true;
        }

        return { panel, report, reset, settle };
    }

    function makeFieldChoices(fields) {
        const group = makeElement("div", "", "flex flex-wrap gap-3");
        for (const [key, label] of fields) {
            const option = makeElement("label", "", "inline-flex cursor-pointer items-center gap-1 text-sm");
            const input = makeElement("input");
            input.type = "checkbox";
            input.name = key;
            option.append(input, label);
            group.append(option);
        }
        return group;
    }

    function sortByPastMonth(cards, direction) {
        const results = cards.map(card => ({ card, count: pastMonthPurchases(card)?.count ?? null }));
        if (results.every(result => result.count === null)) return null;
        return results.sort((first, second) => {
            if (first.count === second.count) return 0;
            if (first.count === null) return 1;
            if (second.count === null) return -1;
            return direction === "asc" ? first.count - second.count : second.count - first.count;
        }).map(result => result.card);
    }

    function requestProduct(cmd, data) {
        return new Promise(resolve => {
            const timeout = setTimeout(() => resolve({ error: "Extension listing request timed out after 120 seconds" }), 120_000);
            try {
                chrome.runtime.sendMessage({ cmd, data, reportErrors: true }, response => {
                    clearTimeout(timeout);
                    const error = chrome.runtime.lastError;
                    resolve(error ? { error: error.message } : response || {});
                });
            } catch (error) {
                clearTimeout(timeout);
                resolve({ error });
            }
        });
    }

    async function fetchResultHtml(searchUrl, pageNumber, signal, forceFresh) {
        const url = new URL(searchUrl);
        url.searchParams.set("page", pageNumber);
        url.searchParams.set("ref", `sr_pg_${pageNumber}`);
        return globalThis.productorRangeFetch(url, { signal, cache: forceFresh ? "reload" : "default" });
    }

    async function readRangePage(searchUrl, sourcePage, signal, forceFresh) {
        const html = await fetchResultHtml(searchUrl, sourcePage, signal, forceFresh);
        return parseSearchPage(html, searchUrl, sourcePage);
    }

    function showRank(entry, data) {
        const rank = Number(data?.rank) || 0;
        if (entry.rank === rank) return;
        const badge = entry.panel.querySelector(".prdm-entry-bsr");
        badge.textContent = "N/A";
        if (rank > 0) {
            const indicator = makeElement("span", "#", "indicator lh-0 mr-1");
            badge.replaceChildren(indicator, ` ${rankFormatter.format(rank)}`);
        }
        badge.title = data ? "" : "Could not load this product’s BSR";
        badge.classList.toggle("bg-productor", rank > 0);
        entry.card.setAttribute("data-sales-rank", rank);
        entry.rank = rank;
    }

    function showDateAdded(entry, data) {
        const timestamp = data?.publishedDate && data.publishedDateInt > 0 ? Number(data.publishedDateInt) : 0;
        const date = entry.panel.querySelector(".prdm-entry-added");
        date.textContent = timestamp ? data.publishedDate : "N/A";
        date.title = data ? "" : "Could not load this product’s date added";
        entry.card.dataset.salesUploadDate = timestamp;
        entry.publishedDateInt = timestamp;
    }

    function showListingBasics(entry, data) {
        if (data?.brand) entry.brand = data.brand;
        if (data?.rank > 0 || !entry.rank) showRank(entry, data);
        if ((data?.publishedDate && data.publishedDateInt > 0) || !entry.publishedDateInt) showDateAdded(entry, data);
    }

    function disposeSearch() {
        currentSearch?.dispose();
        currentSearch = undefined;
    }

    function reset() {
        disposeSearch();
        searchConfig = undefined;
    }

    function refresh() {
        if (searchConfig && !currentSearch?.active()) show(searchConfig.message, searchConfig.api);
    }

    // A browser reload can leave an unfinished cooldown on an Amazon error document,
    // where the normal results-card observer has nothing to attach to.
    let recoveryAnchor;
    async function restoreOnErrorPage() {
        if (window.top !== window || document.querySelector(cardSelector)) return;
        const status = performance.getEntriesByType("navigation")[0]?.responseStatus;
        const restricted = status === 401 || status === 403 ||
            document.querySelector('#captchacharacters, form[action*="/errors/validateCaptcha"]');
        const dogPage = document.querySelector('img[alt*="dogs of amazon" i], img[src*="/error/" i]') ||
            /dogs of amazon/i.test(document.body?.textContent || "") || /^sorry!|service unavailable/i.test(document.title);
        if (!restricted && !dogPage && !(status >= 500)) return;
        const page = location.href;
        const send = (operation, fields) => chrome.runtime.sendMessage({ cmd: "productorRangeCheckpoint", operation, ...fields });
        const run = (await send("read"))?.result;
        if ((!run?.retry && !run?.activeInTab) || location.href !== page) return;
        if (run.activeInTab && !run.retry) {
            const item = Number(new URL(page).searchParams.get("page")) || 1;
            const context = `Reload of Amazon page ${item}`;
            const retry = { kind: "navigation", item, context, failures: 1, paused: Boolean(restricted),
                until: restricted ? 0 : Date.now() + 8 * 60_000 };
            const entry = restricted ? globalThis.productorErrorLog.entry("Paused", "Amazon requires verification", context) : undefined;
            const written = await send("retryState", { id: run.id, lease: run.lease, retry, entry });
            if (!written || written.stale || written.unavailable || restricted) return;
        }
        if (restricted) {
            if (run.autoRetry) {
                const entry = globalThis.productorErrorLog.entry("Paused", "Amazon requires verification", run.retry.context);
                await send("retryState", { id: run.id, lease: run.lease, entry, retry: { ...run.retry, paused: true, until: 0 } });
            }
            return;
        }
        recoveryAnchor = document.createElement("div");
        document.body.prepend(recoveryAnchor);
        await chrome.runtime.sendMessage({ cmd: "getItemSearchResultsPage", page });
    }
    document.addEventListener("DOMContentLoaded", () => { restoreOnErrorPage().catch(console.error); }, { once: true });

    function show(message, api) {
        const { page, settings } = message;
        if (page !== location.href || currentSearch?.active()) return;
        searchConfig = { message, api };
        disposeSearch();
        const list = [...document.querySelectorAll(".s-result-list")].find(node => node.querySelector(cardSelector)) ||
            (recoveryAnchor?.isConnected ? recoveryAnchor : undefined);
        if (!list) return;
        const searchUrl = new URL(page);
        const firstPage = Number(searchUrl.searchParams.get("page")) || 1;
        const searchTerm = searchUrl.searchParams.get("k") || searchUrl.searchParams.get("field-keywords") ||
            document.querySelector(".s-breadcrumb .a-color-state.a-text-bold")?.textContent.trim() || "";
        const marketplace = searchUrl.hostname.replace(/^(www|smile)\.amazon\./, "");

        const root = makeElement("div", "", "productor-style-container productor-research-overview mb-5");
        const form = makeElement("form", "", "rounded border border-black/10 bg-white p-3 shadow-sm");
        const choices = makeElement("fieldset", "", "border-0 p-0");
        const mainChoices = makeFieldChoices(researchFields.filter(([, , group]) => group === "main"));
        const moreOptions = makeElement("details", "", "mt-3");
        const moreLabel = makeElement("summary", "More research options", "cursor-pointer text-sm font-semibold");
        const extraChoices = makeFieldChoices(researchFields.filter(([key, , group]) =>
            group !== "main" && (key !== "ResearchCategoryBsrLast90Days" || settings.MIv2Token)));
        extraChoices.classList.add("mt-2");
        moreOptions.append(moreLabel, extraChoices);
        choices.append(makeElement("legend", "Forger keyword tools", "mb-2 text-base font-semibold"), mainChoices, moreOptions);

        const actions = makeElement("div", "", "mt-3 flex flex-wrap items-center gap-2");
        const start = makeElement("button", "Start", "btn btn-primary btn-sm");
        start.type = "submit";
        const pageCount = makeElement("select", "", "rounded border border-gray-300 bg-white p-1 text-sm");
        pageCount.setAttribute("aria-label", "Pages to research");
        pageCount.add(new Option("Current page", "1"));
        pageCount.add(new Option("Page range", "range"));
        const rangeInputs = makeElement("span", "", "prdm-page-range-inputs");
        rangeInputs.hidden = true;
        const [rangeFrom, rangeTo] = ["From page", "To page"].map(labelText => {
            const label = makeElement("label", labelText, "text-sm");
            const input = makeElement("input", "", "rounded border border-gray-300 p-1 text-sm");
            input.type = "number";
            input.min = "1";
            input.step = "1";
            label.append(input);
            rangeInputs.append(label);
            return input;
        });
        rangeFrom.value = String(firstPage);
        const extendRun = makeElement("button", "Extend run", "btn btn-sm");
        extendRun.type = "button";
        extendRun.hidden = true;
        rangeInputs.append(extendRun);
        const cooldownLabel = makeElement("label", "", "text-sm");
        const cooldownInput = makeElement("input");
        cooldownInput.type = "checkbox";
        cooldownInput.name = "randomCooldowns";
        cooldownLabel.append(cooldownInput, "Automatic random cooldowns (from 5 to 10 seconds)");
        rangeInputs.append(cooldownLabel);
        const rangeError = makeElement("span", "", "text-sm");
        rangeError.id = "prdm-range-input-feedback";
        rangeError.setAttribute("aria-live", "polite");
        rangeTo.setAttribute("aria-describedby", rangeError.id);
        rangeError.hidden = true;
        rangeInputs.append(rangeError);
        const skipSponsoredLabel = makeElement("label", "", "text-sm");
        const skipSponsoredInput = makeElement("input");
        skipSponsoredInput.type = "checkbox";
        skipSponsoredLabel.append(skipSponsoredInput, " Skip sponsored listings");
        const dateCutoffLabel = makeElement("label", "Ignore listings added before ", "text-sm");
        const dateCutoffInput = makeElement("input");
        dateCutoffInput.type = "date";
        dateCutoffLabel.append(dateCutoffInput);
        const currentResultsDateLabel = makeElement("label", "Hide listings added before ", "text-sm prdm-research-action");
        const currentResultsDate = makeElement("input");
        currentResultsDate.type = "date";
        currentResultsDateLabel.append(currentResultsDate);
        const clearCurrentDate = makeElement("button", "Clear date filter", "btn btn-sm prdm-research-action");
        clearCurrentDate.type = "button";
        const retryNow = makeElement("button", "Retry now", "btn btn-sm prdm-research-action");
        retryNow.type = "button";
        retryNow.hidden = true;
        const clearSaved = makeElement("button", "Clear saved progress", "btn btn-sm prdm-page-range-clear");
        clearSaved.type = "button";
        clearSaved.hidden = true;
        const researchProgress = makeResearchProgress();
        const status = makeElement("span", "", "text-sm");
        status.setAttribute("role", "status");
        const toolbar = makeElement("div");
        const summary = makeElement("div", "", "mt-3");
        const pageErrorLog = globalThis.productorErrorLog.create();
        const keywordSkips = globalThis.productorKeywordSkips;
        const skipEditor = keywordSkips.createEditor();
        const skippedReview = keywordSkips.createReview();
        pageErrorLog.element.hidden = true;
        const entries = new Map();
        const entriesByAsin = new Map();
        const listingLookups = new Map();
        const queuedListings = [];
        let pendingListings = 0;
        let busy = false;
        let pauseResearch;
        let pausing = false;
        let rangeAttempt;
        let extensionFeedback = "";
        let pageRun;
        let recovering = true;
        let scanTimer;
        let disposed = false;
        const active = () => !disposed && location.href === page && root.isConnected && list.isConnected;
        const renderToolbar = settings => api.renderToolbar(toolbar, searchTerm, settings, sortByPastMonth);
        const rangeResults = globalThis.productorPageRange.create({
            api, page, marketplace, searchTerm, retryNow, isActiveSearch: active, onProgress: researchProgress.report,
            onActiveTargetChange: updateStart,
            fetchPage: (pageNumber, signal, forceFresh) => readRangePage(searchUrl, pageNumber, signal, forceFresh),
            onRefresh: plan => startResearch(plan, true),
            async loadListing(record, keys, signal, forceFresh, manualRetry, cutoffTime) {
                let data;
                if (keys.some(key => !localFields.has(key))) {
                    const url = new URL(record.url);
                    url.searchParams.set("psc", "1");
                    const outcome = await requestProduct("researchProduct", { asin: record.asin, url: url.href,
                        isAdvertising: record.isAdvertising, fields: keys, forceFresh, rangeScan: true, manualRetry, cutoffTime });
                    data = outcome.result;
                    if (outcome.error || !data?.asin) {
                        throw listingError(outcome.error, "No listing details returned");
                    }
                } else if (active() && !signal.aborted) {
                    const outcome = await requestProduct("researchProductBasics", { asin: record.asin, forceFresh, rangeScan: true, manualRetry });
                    data = outcome.result;
                    if (outcome.error || !data) {
                        throw listingError(outcome.error, "No listing rank or date response returned");
                    }
                }
                const cached = forceFresh ? undefined : listingLookups.get(record.asin)?.result;
                return { ...data,
                    asin: record.asin, title: data?.title || record.title, sourcePage: record.sourcePage, position: record.position,
                    brand: globalThis.productorBrandName(data?.brand) || record.brand || cached?.brand,
                    rank: Number(data?.rank || cached?.rank) || 0, publishedDate: data?.publishedDate || cached?.publishedDate,
                    publishedDateInt: Number(data?.publishedDateInt || cached?.publishedDateInt) || 0, isAdvertising: record.isAdvertising,
                };
            },
        });

        start.disabled = true;
        actions.append(start, pageCount, rangeInputs, skipSponsoredLabel, dateCutoffLabel, clearSaved, retryNow, status,
            currentResultsDateLabel, clearCurrentDate);
        form.append(choices, actions, skipEditor.element, researchProgress.panel, skippedReview.element);
        root.append(form, pageErrorLog.element, toolbar, summary, rangeResults.element);
        list.before(root);
        renderToolbar({});

        function listingError(error, fallback) {
            return Object.assign(new Error(error?.message || error || fallback), { status: error?.status, retryAfter: error?.retryAfter });
        }

        function getListingLookup(asin, retryFailed = false) {
            const previous = listingLookups.get(asin);
            if (previous && !(retryFailed && previous.result === null)) return previous;
            const lookup = {};
            lookup.promise = new Promise(resolve => { lookup.resolve = resolve; });
            listingLookups.set(asin, lookup);
            queuedListings.push(asin);
            return lookup;
        }

        function drainListings() {
            const organicAsins = skipSponsoredInput.checked ?
                new Set([...entries.values()].filter(entry => !entry.isAdvertising).map(entry => entry.asin)) : null;
            while (active() && !recovering && !rangeAttempt && rangeResults.element.hidden && pendingListings < 3 && queuedListings.length) {
                const next = organicAsins ? queuedListings.findIndex(asin => organicAsins.has(asin)) : 0;
                if (next < 0) return;
                const [asin] = queuedListings.splice(next, 1);
                const lookup = listingLookups.get(asin);
                const entry = entriesByAsin.get(asin);
                if (!entry || keywordSkips.matches(entry).length) {
                    listingLookups.delete(asin);
                    lookup.resolve({ skipped: true });
                    continue;
                }
                pendingListings += 1;
                requestProduct("researchProductBasics", { asin }).then(outcome => {
                    const { result } = outcome;
                    lookup.result = result ?? null;
                    lookup.resolve(outcome);
                    if (active()) {
                        for (const entry of entries.values()) {
                            if (entry.asin === asin && entry.card.isConnected) {
                                showListingBasics(entry, result);
                                applyCurrentFilters(entry);
                            }
                        }
                        if (result?.brand) updateSkippedReview();
                    }
                }).finally(() => {
                    pendingListings -= 1;
                    drainListings();
                });
            }
        }

        function applyCurrentFilters(entry) {
            const product = pageRun?.products.get(entry.asin);
            const listing = product?.publishedDateInt ? product : entry;
            const hidden = (!product && keywordSkips.matches(entriesByAsin.get(entry.asin)).length > 0) || Boolean(pageRun &&
                ((pageRun.filters.skipSponsored && entry.isAdvertising) ||
                    globalThis.productorListingBefore(listing, Math.max(pageRun.cutoffTime, pageRun.resultsCutoffTime))));
            entry.card.classList.toggle("prdm-range-grid-hidden", hidden);
            // The current-page toolbar exports cards marked as research results.
            entry.card.classList.toggle("prdm-rank-done", !hidden);
        }

        function scanCards() {
            if (!active() || recovering || !rangeResults.element.hidden) return;
            for (const [card, entry] of entries) {
                if (card.isConnected && card.dataset.asin?.toUpperCase() === entry.asin) continue;
                entry.panel.remove();
                card.classList.remove("prdm-rank-done", "prdm-range-grid-hidden");
                api.clearCardData(card);
                entries.delete(card);
            }
            for (const card of list.querySelectorAll(cardSelector)) {
                const asin = card.dataset.asin?.toUpperCase();
                if (!/^[A-Z0-9]{10}$/.test(asin || "") || entries.has(card)) continue;
                const link = card.querySelector("h2 a, a.s-access-detail-page, a");
                if (link?.href.includes("primevideo.")) continue;
                const anchor = card.querySelector('.s-card-container > div:not([id^="bsr-"]):first-child, .s-expand-height > .a-section, .s-item-container, .sg-col-inner .a-section .sg-row:last-child') || card;
                const template = makeElement("template");
                template.innerHTML = api.cardMarkup({}, asin, false, true);
                const panel = template.content.firstElementChild;
                anchor.append(panel);
                const exportSlot = makeElement("div", "", "checkbox-placeholder");
                panel.prepend(exportSlot);
                card.classList.add("prdm-rank-done");
                card.dataset.salesPage ||= firstPage;
                card.dataset.salesPos ||= entries.size;
                const isAdvertising = isSponsored(card);
                card.dataset.isadvertising = isAdvertising ? 1 : 0;
                const entry = { asin, card, panel, isAdvertising };
                entries.set(card, entry);
                const lookup = listingLookups.get(asin);
                if (lookup?.result !== undefined) showListingBasics(entry, lookup.result);
            }
            entriesByAsin.clear();
            for (const entry of entries.values()) {
                entry.title = listingTitle(entry.card, entry.asin);
                entry.brand = listingLookups.get(entry.asin)?.result?.brand || listingBrand(entry.card, entry.title);
                const first = entriesByAsin.get(entry.asin);
                if (first) first.brand ||= entry.brand;
                else entriesByAsin.set(entry.asin, entry);
            }
            for (const entry of entries.values()) {
                if ((!skipSponsoredInput.checked || !entry.isAdvertising) &&
                    !keywordSkips.matches(entriesByAsin.get(entry.asin)).length) getListingLookup(entry.asin);
                applyCurrentFilters(entry);
            }
            updateSkippedReview();
            drainListings();
        }

        function updateSkippedReview() {
            skippedReview.update([...entriesByAsin.values()].filter(entry =>
                !pageRun?.products.has(entry.asin) && keywordSkips.matches(entry).length));
        }

        function prepareDetails(entry, selected) {
            entry.card.classList.remove("prdm-hidden");
            const badge = entry.panel.querySelector(".prdm-entry-bsr");
            badge.classList.remove("bg-success", "bg-warning", "text-white", "text-dark");
            const indicator = badge.querySelector(".indicator");
            if (indicator) indicator.textContent = "#";
            const template = makeElement("template");
            template.innerHTML = api.cardMarkup(selected, entry.asin, true, true);
            for (const row of entry.panel.querySelectorAll(".prdm-research-entry")) {
                if (!row.querySelector(basicValueSelector)) row.remove();
            }
            for (const row of template.content.firstElementChild.children) {
                if (!row.querySelector(basicValueSelector)) entry.panel.append(row.cloneNode(true));
            }
        }

        function displayDetails(entry, data, selected) {
            if (!active() || !entry.card.isConnected) return;
            if (!entry.rank && data?.rank > 0) showRank(entry, data);
            if (!entry.publishedDateInt && data?.publishedDate && data.publishedDateInt > 0) showDateAdded(entry, data);
            if (data) api.renderProduct({ ...data, rank: entry.rank || 0, isAdvertising: entry.isAdvertising }, entry.card, entry.panel, selected);
            for (const node of entry.panel.querySelectorAll(".prdm-research-entry span, .prdm-research-entry div, .prdm-research-entry small")) {
                if (!node.children.length && node.textContent.trim() === "Loading..." && !node.matches(basicValueSelector)) {
                    node.textContent = "N/A";
                }
            }
        }

        const observer = new MutationObserver(() => {
            if (scanTimer || !active()) return;
            scanTimer = setTimeout(() => {
                scanTimer = undefined;
                scanCards();
            }, 100);
        });

        currentSearch = {
            active,
            dispose() {
                disposed = true;
                if (!rangeAttempt) pauseResearch?.();
                rangeResults.dispose();
                list.classList.remove("prdm-range-grid-hidden");
                observer.disconnect();
                unsubscribeSkips();
                skipEditor.dispose();
                clearTimeout(scanTimer);
                for (const lookup of listingLookups.values()) lookup.resolve({});
                queuedListings.length = 0;
                api.unmount(toolbar);
                api.unmount(summary);
                for (const { card, panel } of entries.values()) {
                    panel.remove();
                    card.classList.remove("prdm-rank-done", "prdm-hidden", "prdm-range-grid-hidden");
                    api.clearCardData(card);
                }
                root.remove();
            },
        };

        function selectedKeys() {
            const checkedKeys = new Set([...choices.querySelectorAll("input:checked")].map(input => input.name));
            return researchFields.filter(([key]) => checkedKeys.has(key)).map(([key]) => key);
        }

        function listingFilters() {
            return { skipSponsored: skipSponsoredInput.checked, dateCutoff: dateCutoffInput.value };
        }

        function currentPageSignature(keys, filters) {
            return JSON.stringify([keys, filters]);
        }

        function updateStart() {
            const rangeMode = pageCount.value === "range";
            const from = rangeFrom.valueAsNumber;
            const to = rangeTo.valueAsNumber;
            const validRange = Number.isSafeInteger(from) && Number.isSafeInteger(to) && from >= 1 && to >= from;
            const keys = selectedKeys();
            const filters = listingFilters();
            const extension = rangeMode && validRange ? rangeResults.extensionPlan(from, to, keys, filters) : undefined;
            const canResume = rangeMode ? validRange && rangeResults.canResume(from, to, keys, filters) :
                pageRun?.signature === currentPageSignature(keys, filters) && !pageRun.finished;
            const blocked = busy || recovering;
            const staleRange = rangeMode && rangeResults.isStale();
            const activeTarget = rangeMode && rangeAttempt && !pausing && !staleRange ? rangeResults.activeTarget() : undefined;
            const canAdjustTarget = activeTarget !== undefined;
            const savingTarget = Boolean(rangeAttempt?.targetUpdate);
            extendRun.hidden = !canAdjustTarget;
            extendRun.disabled = !canAdjustTarget || savingTarget || !Number.isSafeInteger(to) || to <= activeTarget;
            const idleLabel = canResume ? "Resume" : extension ? "Extend run" : "Start";
            const canStart = rangeMode ? validRange && !extension?.lastPage :
                keys.length > 0 || filters.skipSponsored || Boolean(filters.dateCutoff);
            start.textContent = pauseResearch ? (pausing ? "Pausing…" : "Pause") : idleLabel;
            start.disabled = pauseResearch ? pausing || savingTarget : blocked || staleRange || !canStart;
            start.formNoValidate = Boolean(pauseResearch);
            pageCount.disabled = choices.disabled = skipSponsoredInput.disabled = dateCutoffInput.disabled = blocked;
            currentResultsDateLabel.hidden = rangeMode || !pageRun;
            clearCurrentDate.hidden = currentResultsDateLabel.hidden || !currentResultsDate.value;
            clearSaved.hidden = !rangeMode || !rangeResults.hasSavedProgress();
            clearSaved.disabled = blocked || staleRange;
            const invalidOrder = rangeMode && from >= 1 && to >= 1 && to < from;
            let feedback = extensionFeedback;
            if (savingTarget) feedback = "Saving the new end page…";
            else if (invalidOrder) feedback = "To page must be at or after From page.";
            else if (extension?.lastPage) feedback = `Amazon results end on page ${extension.lastPage}.`;
            else if (canAdjustTarget && Number.isSafeInteger(to) && to < activeTarget) feedback = `Enter a page after ${activeTarget}.`;
            rangeError.hidden = !feedback;
            if (rangeError.textContent !== feedback) rangeError.textContent = feedback;
            rangeInputs.hidden = !rangeMode;
            rangeFrom.disabled = cooldownInput.disabled = !rangeMode || blocked;
            rangeTo.disabled = !rangeMode || (blocked && (!canAdjustTarget || savingTarget));
            const rangeVisible = rangeResults.setVisible(rangeMode, blocked || staleRange);
            skippedReview.element.style.display = rangeMode ? "none" : "";
            pageErrorLog.element.hidden = rangeMode || !pageRun;
            for (const section of [list, toolbar, summary]) section.classList.toggle("prdm-range-grid-hidden", rangeVisible);
            const extraCount = extraChoices.querySelectorAll("input:checked").length;
            moreLabel.textContent = extraCount ? `More research options (${extraCount} selected)` : "More research options";
        }

        function updatePlan(event) {
            extensionFeedback = "";
            if (rangeAttempt && event.target === rangeTo) {
                updateStart();
                return;
            }
            const previous = start.textContent;
            if (event.target !== cooldownInput) researchProgress.reset();
            updateStart();
            if (["Resume", "Extend run"].includes(previous) && start.textContent !== previous) status.textContent = "";
        }

        rangeInputs.addEventListener("input", updatePlan);
        function updateCurrentResultsDate() {
            if (!pageRun) return;
            pageRun.resultsCutoffTime = Date.parse(currentResultsDate.value + "T00:00:00") || 0;
            for (const entry of entries.values()) applyCurrentFilters(entry);
            clearCurrentDate.hidden = !currentResultsDate.value;
        }
        clearCurrentDate.addEventListener("click", () => {
            currentResultsDate.value = "";
            updateCurrentResultsDate();
        });
        form.addEventListener("change", event => {
            if (skipEditor.element.contains(event.target)) return;
            if (event.target === currentResultsDate) {
                updateCurrentResultsDate();
                return;
            }
            if (event.target === pageCount && (pageCount.value === "range" || !rangeInputs.hidden)) status.textContent = "";
            updatePlan(event);
            if (event.target === pageCount || event.target === skipSponsoredInput) {
                if (!skipSponsoredInput.checked) {
                    for (const entry of entries.values()) getListingLookup(entry.asin);
                }
                scanCards();
            }
        });
        extendRun.addEventListener("click", async () => {
            const attempt = rangeAttempt;
            if (!active() || !attempt || extendRun.disabled) return;
            const to = rangeTo.valueAsNumber;
            extensionFeedback = "";
            attempt.targetUpdate = (async () => {
                try {
                    attempt.to = await rangeResults.extendActive(to);
                    extensionFeedback = `Run extended through page ${attempt.to}.`;
                } catch (error) {
                    extensionFeedback = error?.message || "Could not extend the run. Try again.";
                }
            })();
            updateStart();
            await attempt.targetUpdate;
            attempt.targetUpdate = undefined;
            if (active()) updateStart();
        });
        rangeTo.addEventListener("keydown", event => {
            if (event.key !== "Enter" || !rangeAttempt) return;
            event.preventDefault();
            if (!extendRun.disabled) extendRun.click();
        });
        clearSaved.addEventListener("click", async () => {
            if (busy || !active()) return;
            busy = true;
            updateStart();
            try {
                await rangeResults.clearSavedProgress();
                if (active()) {
                    researchProgress.reset();
                    extensionFeedback = "";
                    status.textContent = "Saved progress cleared.";
                }
            } catch (error) {
                if (active()) status.textContent = error.stale ? "The saved range changed in another tab. Reload this search to open it again." :
                    "Saved progress could not be cleared. Try again.";
            } finally {
                if (active()) {
                    busy = false;
                    updateStart();
                    scanCards();
                }
            }
        });
        function applySavedPlan(saved) {
            pageCount.value = "range";
            skipSponsoredInput.checked = saved.skipSponsored === true;
            dateCutoffInput.value = saved.dateCutoff || "";
            rangeFrom.value = String(saved.from);
            rangeTo.value = String(saved.to);
            for (const input of choices.querySelectorAll("input[type=checkbox]")) input.checked = saved.keys.includes(input.name);
            moreOptions.open = Boolean(extraChoices.querySelector("input:checked"));
        }

        async function runCurrentPage(keys, researchSettings, controller, filters) {
            const signature = currentPageSignature(keys, filters);
            if (pageRun?.signature !== signature || pageRun.finished) {
                currentResultsDate.value = "";
                pageRun = { signature, filters, products: new Map(), finished: false,
                    cutoffTime: Date.parse(filters.dateCutoff + "T00:00:00") || 0, resultsCutoffTime: 0 };
                pageErrorLog.reset();
            }
            const { products, cutoffTime } = pageRun;
            const { signal } = controller;
            const runActive = () => active() && !signal.aborted;
            const interrupted = new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
            function reportError(stage, error, context) {
                if (runActive()) pageErrorLog.append(globalThis.productorErrorLog.entry(stage, error, context));
            }
            function pauseForError(message) {
                status.textContent = `${message} Click Resume to retry.`;
                controller.abort();
            }

            api.unmount(summary);
            api.unmount(toolbar);
            renderToolbar({});
            scanCards();

            const byAsin = new Map();
            for (const entry of entries.values()) {
                prepareDetails(entry, researchSettings);
                applyCurrentFilters(entry);
                if (filters.skipSponsored && entry.isAdvertising) continue;
                const previous = products.get(entry.asin);
                if (previous && !globalThis.productorListingBefore(previous, cutoffTime)) {
                    displayDetails(entry, previous, researchSettings);
                }
                if (!byAsin.has(entry.asin)) byAsin.set(entry.asin, []);
                byAsin.get(entry.asin).push(entry);
            }
            const needsListing = keys.some(key => !localFields.has(key));
            const needsRank = researchSettings.ResearchSummary || researchSettings.ResearchCategoryBsrLast90Days;
            const isSkipped = asin => !products.has(asin) && keywordSkips.matches(entriesByAsin.get(asin)).length > 0;
            const reportListings = () => {
                const asins = [...byAsin.keys()];
                const completed = asins.filter(asin => products.has(asin)).length;
                const total = asins.length - asins.filter(isSkipped).length;
                researchProgress.report({ phase: "listings", completed, total,
                    detail: `Amazon page ${rankFormatter.format(firstPage)}` });
            };
            status.textContent = "";
            let revision;
            do {
                revision = keywordSkips.revision;
                const pending = [...byAsin].filter(([asin]) => !products.has(asin) && !isSkipped(asin));
                reportListings();
                await Promise.race([api.runQueue(pending.map(([asin, matchingEntries]) => async () => {
                    if (!runActive() || isSkipped(asin)) return;
                    let data;
                    const context = `ASIN ${asin} · Amazon page ${firstPage}`;
                    const basics = listingLookups.get(asin)?.result;
                    if (globalThis.productorListingBefore(basics, cutoffTime)) {
                        data = basics;
                    } else if (needsListing) {
                        const { result, error } = await requestProduct("researchProduct", { asin, isAdvertising: matchingEntries[0].isAdvertising,
                            url: new URL(`/dp/${asin}/?psc=1`, searchUrl).href, fields: keys, cutoffTime });
                        if (!runActive()) return;
                        if (error || !result?.asin) reportError("Load listing details", error || "No listing details returned", context);
                        if (result?.asin) data = result;
                    } else if (needsRank || cutoffTime) {
                        const lookup = getListingLookup(asin, true);
                        drainListings();
                        const { result, error, skipped } = await lookup.promise;
                        if (!runActive() || skipped) return;
                        if (error || !result) reportError("Load listing rank and date", error || "No listing rank or date response returned", context);
                        if (result) data = { ...result, asin };
                    } else {
                        data = { asin, rank: matchingEntries[0].rank || 0 };
                    }
                    if (!data) {
                        pauseForError("Some listing details could not be loaded.");
                        return;
                    }
                    const entry = entriesByAsin.get(asin) || matchingEntries[0];
                    const product = { ...data, asin, title: data.title || entry.title,
                        brand: globalThis.productorBrandName(data.brand) || entry.brand, rank: data.rank || matchingEntries[0].rank || 0,
                        publishedDateInt: data.publishedDateInt || matchingEntries[0].publishedDateInt || 0 };
                    products.set(asin, product);
                    for (const entry of matchingEntries) {
                        applyCurrentFilters(entry);
                        if (!globalThis.productorListingBefore(product, cutoffTime)) displayDetails(entry, product, researchSettings);
                    }
                    updateSkippedReview();
                    reportListings();
                }), 3), interrupted]);
                if (!runActive()) return;
                if (revision !== keywordSkips.revision) continue;

                researchProgress.report({ phase: "extras" });
                await Promise.race([api.renderExtras({ products: [...byAsin.keys()].map(asin => products.get(asin))
                    .filter(product => product && !globalThis.productorListingBefore(product, cutoffTime)),
                    researchSettings, marketplace, searchTerm, page, loadedPages: 1, summary, active: runActive,
                    onProgress(event) {
                        if (runActive()) researchProgress.report(event);
                    },
                    reportError(stage, error, context) {
                        if (!runActive()) return;
                        reportError(stage, error, context);
                        pauseForError("Some selected research details could not be loaded.");
                    },
                }), interrupted]);
                if (!runActive()) return;
            } while (revision !== keywordSkips.revision);
            renderToolbar(researchSettings);
            pageRun.finished = true;
            researchProgress.report({ phase: "complete" });
            const completed = products.size;
            status.textContent = `${rankFormatter.format(completed)} ${completed === 1 ? "listing" : "listings"} processed.`;
        }

        async function startResearch(saved, refreshExisting = false) {
            if (busy || recovering || !active() || (!refreshExisting && start.disabled)) return;
            if (refreshExisting) applySavedPlan(saved);
            const rangeMode = pageCount.value === "range";
            const attempt = rangeMode ? { to: rangeTo.valueAsNumber } : undefined;
            rangeAttempt = attempt;
            extensionFeedback = "";
            const keys = saved?.keys ?? selectedKeys();
            const filters = listingFilters();
            const researchSettings = { ...Object.fromEntries(keys.map(key => [key, true])), MIv2Token: settings.MIv2Token || "", SearchPage: true };
            const controller = rangeMode ? undefined : new AbortController();
            pauseResearch = rangeMode ? () => rangeResults.pause() : () => controller.abort();
            busy = true;
            updateStart();
            researchProgress.reset();
            status.textContent = "Preparing research…";

            try {
                if (rangeMode) {
                    const rangeRun = rangeResults.run({ from: rangeFrom.valueAsNumber, to: attempt.to,
                        settings: { ...researchSettings, rangeFrom: rangeFrom.valueAsNumber },
                        keys, status, filters, refreshExisting, randomCooldowns: cooldownInput.checked });
                    updateStart();
                    await rangeRun;
                } else {
                    const pageAttempt = runCurrentPage(keys, researchSettings, controller, filters);
                    updateStart();
                    await pageAttempt;
                }
            } catch (error) {
                console.error("[Forger] Could not finish search research", error);
                if (!active()) return;
                if (rangeMode) {
                    const next = rangeResults.canResume(rangeFrom.valueAsNumber, attempt.to, keys, filters) ? "Resume" : "Start";
                    status.textContent = `Page range could not finish. Click ${next} to retry.`;
                } else if (!controller.signal.aborted) {
                    pageErrorLog.append(globalThis.productorErrorLog.entry("Finish current page research", error, `Amazon page ${firstPage}`));
                    controller.abort();
                    status.textContent = "Some details could not be loaded. Click Resume to retry.";
                }
            } finally {
                if (attempt?.targetUpdate) await attempt.targetUpdate;
                if (active()) {
                    if (attempt) rangeTo.value = String(attempt.to);
                    rangeAttempt = undefined;
                    if (!rangeMode && pausing) status.textContent = "Current page research paused. Click Resume to continue.";
                    busy = false;
                    pauseResearch = undefined;
                    pausing = false;
                    researchProgress.settle();
                    updateStart();
                }
            }
        }

        form.addEventListener("submit", event => {
            event.preventDefault();
            if (pauseResearch) {
                if (pausing || rangeAttempt?.targetUpdate) return;
                pausing = true;
                status.textContent = "Pausing research…";
                updateStart();
                pauseResearch();
                return;
            }
            startResearch();
        });

        updateStart();
        observer.observe(list, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-asin"] });
        let restoring = false;
        const unsubscribeSkips = keywordSkips.subscribe(() => {
            if (!active()) return;
            if (recovering) void initialize();
            else {
                rangeResults.keywordsChanged();
                scanCards();
            }
        });
        async function initialize() {
            if (restoring) return;
            restoring = true;
            try {
                await keywordSkips.ready();
            } catch {
                restoring = false;
                status.textContent = "Open Skip listings by keyword to retry loading the list.";
                return;
            }
            if (!active()) return;
            const saved = await rangeResults.restore((keys, from) => ({ ...Object.fromEntries(keys.map(key => [key, true])),
                MIv2Token: settings.MIv2Token || "", SearchPage: true, rangeFrom: from }));
            if (!active()) return;
            const requestedResume = saved && !saved.finished && await rangeResults.consumeResume(saved.id);
            const resume = requestedResume || saved?.autoRetry;
            if (!active()) return;
            recovering = false;
            if (saved) {
                applySavedPlan(saved);
                cooldownInput.checked = saved.randomCooldowns === true;
                if (saved.retry?.paused) status.textContent = `Paused · ${saved.retry.context}. Click Resume when Amazon is available.`;
                else if (!saved.finished) status.textContent = "Saved progress restored. Click Resume to continue.";
                else if (saved.lastPage) status.textContent = `Saved results restored. Amazon results ended on page ${saved.lastPage}.`;
                else status.textContent = "Saved results restored. Increase To page to extend this run.";
            }
            updateStart();
            if (resume) startResearch(saved, saved.retry?.kind === "refresh");
            else scanCards();
        }
        void initialize();
    }

    globalThis.productorSearchResearch = { show, reset, refresh };
})();
