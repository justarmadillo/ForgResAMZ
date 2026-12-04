(() => {
    const cardSelector = '.s-result-item[data-asin][data-component-type="s-search-result"], .s-result-item[data-asin].s-result-card-for-container';
    const purchaseBadges = [
        /^(.+) bought in (?:the )?past month$/i,
        /^(.+) mal im letzten monat gekauft$/i,
        /^plus de (.+) achetés? au cours du mois dernier$/i,
        /^(.+) acquistat[ie] nel mese scorso$/i,
        /^(.+) comprad[oa]s el mes pasado$/i,
        /^mais de (.+) comprad[oa]s no mês passado$/i,
        /^過去1か月で\s*(.+?)\s*点以上購入されました$/,
    ];
    const purchaseUnits = { k: 1_000, mil: 1_000, m: 1_000_000, 万: 10_000 };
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

    function pastMonthPurchases(card) {
        for (const badge of card.querySelectorAll('.a-color-secondary, [data-cy*="social-proof"]')) {
            if (badge.closest(cardSelector) !== card) continue;
            for (const label of [badge.textContent, badge.getAttribute("aria-label")]) {
                const text = label?.normalize("NFKC").replace(/\s+/g, " ").trim();
                if (!text) continue;
                for (const pattern of purchaseBadges) {
                    const count = pattern.exec(text)?.[1];
                    const amount = count?.match(/^(\d+(?:[., ]\d+)*)\s*(mil|k|m|万)?\s*\+?$/i);
                    if (!amount) continue;
                    const unit = amount[2]?.toLowerCase();
                    const digits = amount[1].replace(/ /g, "");
                    const value = unit ? Number(digits.replace(",", ".")) * purchaseUnits[unit] : Number(digits.replace(/[.,]/g, ""));
                    if (Number.isFinite(value)) {
                        const minimum = count.includes("+") || /^(?:plus de |mais de |過去)/i.test(text);
                        return { count: value, display: `${rankFormatter.format(value)}${minimum ? "+" : ""}`, label: text };
                    }
                }
            }
        }
        return null;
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

    function amazonImageUrl(source) {
        const url = source?.trim();
        if (!/^(?:https:)?\/\/(?:[a-z0-9-]+\.)*(?:media-amazon\.com|ssl-images-amazon\.com)\//i.test(url || "")) return;
        return url.startsWith("//") ? `https:${url}` : url;
    }

    function listingImages(thumb) {
        if (!thumb) return {};
        const candidates = [thumb.getAttribute("srcset"), thumb.getAttribute("data-srcset")]
            .flatMap(srcset => Array.from((srcset || "").matchAll(/(?:^|,)\s*(\S+)\s+(\d+(?:\.\d+)?)(w|x)(?=\s|,|$)/gi), match => ({
                url: amazonImageUrl(match[1]), size: Number(match[2]) * (match[3].toLowerCase() === "x" ? 320 : 1),
            })))
            .filter(candidate => candidate.url)
            .sort((a, b) => a.size - b.size);
        const image = amazonImageUrl(thumb.getAttribute("src")) || amazonImageUrl(thumb.getAttribute("data-src")) || candidates[0]?.url;
        return { image, previewImage: candidates.at(-1)?.url || image };
    }

    async function readRangePage(searchUrl, sourcePage, signal, forceFresh) {
        const template = makeElement("template");
        template.innerHTML = await fetchResultHtml(searchUrl, sourcePage, signal, forceFresh);
        if (template.content.querySelector('#captchacharacters, form[action*="/errors/validateCaptcha"]')) {
            throw new Error("Amazon returned a CAPTCHA challenge");
        }
        const resultLists = [...template.content.querySelectorAll(".s-result-list")];
        const results = resultLists.find(list => list.querySelector(cardSelector)) || template.content;
        const records = [];
        for (const [position, card] of [...results.querySelectorAll(cardSelector)].entries()) {
            const asin = card.dataset.asin?.toUpperCase();
            const link = card.querySelector('h2 a, a.s-access-detail-page, a');
            if (!/^[A-Z0-9]{10}$/.test(asin || "") || link?.getAttribute("href")?.includes("primevideo.")) continue;
            const thumb = card.querySelector('img.s-image[data-image-latency="s-product-image"]') || card.querySelector("img.s-image");
            const title = card.querySelector("h2")?.textContent.trim() || thumb?.alt.trim() || asin;
            const isAdvertising = !!card.querySelector('[data-component-type="sp-sponsored-result"], .s-sponsored-header');
            records.push({ asin, title, ...listingImages(thumb), sourcePage, position, isAdvertising, purchases: pastMonthPurchases(card),
                url: new URL(`/dp/${asin}/`, searchUrl).href });
        }
        const selectedPage = Number(template.content.querySelector(".s-pagination-selected")?.textContent.trim());
        const last = !!template.content.querySelector('.s-pagination-next.s-pagination-disabled, .s-pagination-next[aria-disabled="true"]');
        return { records, selectedPage, last };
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
        const clearSaved = makeElement("button", "Clear saved progress", "btn btn-sm prdm-page-range-clear");
        clearSaved.type = "button";
        clearSaved.hidden = true;
        const researchProgress = makeResearchProgress();
        const status = makeElement("span", "", "text-sm");
        status.setAttribute("role", "status");
        const toolbar = makeElement("div");
        const summary = makeElement("div", "", "mt-3");
        const pageErrorLog = globalThis.productorErrorLog.create();
        pageErrorLog.element.hidden = true;
        const entries = new Map();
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
            api, page, marketplace, searchTerm, isActiveSearch: active, onProgress: researchProgress.report,
            onActiveTargetChange: updateStart,
            fetchPage: (pageNumber, signal, forceFresh) => readRangePage(searchUrl, pageNumber, signal, forceFresh),
            onRefresh: plan => startResearch(plan, true),
            async loadListing(record, keys, signal, forceFresh) {
                let data;
                if (keys.some(key => !localFields.has(key))) {
                    const url = new URL(record.url);
                    url.searchParams.set("psc", "1");
                    const outcome = await requestProduct("researchProduct", { asin: record.asin, url: url.href,
                        isAdvertising: record.isAdvertising, fields: keys, forceFresh, rangeScan: true });
                    data = outcome.result;
                    if (outcome.error || !data?.asin) {
                        throw listingError(outcome.error, "No listing details returned");
                    }
                } else if (active() && !signal.aborted) {
                    const outcome = await requestProduct("researchProductBasics", { asin: record.asin, forceFresh, rangeScan: true });
                    data = outcome.result;
                    if (outcome.error || !data) {
                        throw listingError(outcome.error, "No listing rank or date response returned");
                    }
                }
                const cached = forceFresh ? undefined : listingLookups.get(record.asin)?.result;
                return { ...data,
                    asin: record.asin, title: data?.title || record.title, sourcePage: record.sourcePage, position: record.position,
                    rank: Number(data?.rank || cached?.rank) || 0, publishedDate: data?.publishedDate || cached?.publishedDate,
                    publishedDateInt: Number(data?.publishedDateInt || cached?.publishedDateInt) || 0, isAdvertising: record.isAdvertising,
                };
            },
        });

        start.disabled = true;
        actions.append(start, pageCount, rangeInputs, clearSaved, status);
        form.append(choices, actions, researchProgress.panel);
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
            while (active() && !rangeAttempt && rangeResults.element.hidden && pendingListings < 3 && queuedListings.length) {
                const asin = queuedListings.shift();
                pendingListings += 1;
                requestProduct("researchProductBasics", { asin }).then(outcome => {
                    const { result } = outcome;
                    const lookup = listingLookups.get(asin);
                    lookup.result = result ?? null;
                    lookup.resolve(outcome);
                    if (active()) {
                        for (const entry of entries.values()) {
                            if (entry.asin === asin && entry.card.isConnected) showListingBasics(entry, result);
                        }
                    }
                }).finally(() => {
                    pendingListings -= 1;
                    drainListings();
                });
            }
        }

        function scanCards() {
            if (!active() || recovering || !rangeResults.element.hidden) return;
            for (const [card, entry] of entries) {
                if (card.isConnected && card.dataset.asin?.toUpperCase() === entry.asin) continue;
                entry.panel.remove();
                card.classList.remove("prdm-rank-done");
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
                const isAdvertising = !!card.querySelector('[data-component-type="sp-sponsored-result"], .s-sponsored-header');
                card.dataset.isadvertising = isAdvertising ? 1 : 0;
                const entry = { asin, card, panel, isAdvertising };
                entries.set(card, entry);
                const lookup = getListingLookup(asin);
                if (lookup.result !== undefined) showListingBasics(entry, lookup.result);
            }
            drainListings();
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
                clearTimeout(scanTimer);
                for (const lookup of listingLookups.values()) lookup.resolve({});
                queuedListings.length = 0;
                api.unmount(toolbar);
                api.unmount(summary);
                for (const { card, panel } of entries.values()) {
                    panel.remove();
                    card.classList.remove("prdm-rank-done", "prdm-hidden");
                    api.clearCardData(card);
                }
                root.remove();
            },
        };

        function selectedKeys() {
            const checkedKeys = new Set([...choices.querySelectorAll("input:checked")].map(input => input.name));
            return researchFields.filter(([key]) => checkedKeys.has(key)).map(([key]) => key);
        }

        function updateStart() {
            const rangeMode = pageCount.value === "range";
            const from = rangeFrom.valueAsNumber;
            const to = rangeTo.valueAsNumber;
            const validRange = Number.isSafeInteger(from) && Number.isSafeInteger(to) && from >= 1 && to >= from;
            const keys = selectedKeys();
            const extension = rangeMode && validRange ? rangeResults.extensionPlan(from, to, keys) : undefined;
            const canResume = rangeMode ? validRange && rangeResults.canResume(from, to, keys) :
                pageRun?.signature === JSON.stringify(keys) && !pageRun.finished;
            const blocked = busy || recovering;
            const staleRange = rangeMode && rangeResults.isStale();
            const activeTarget = rangeMode && rangeAttempt && !pausing && !staleRange ? rangeResults.activeTarget() : undefined;
            const canAdjustTarget = activeTarget !== undefined;
            const savingTarget = Boolean(rangeAttempt?.targetUpdate);
            extendRun.hidden = !canAdjustTarget;
            extendRun.disabled = !canAdjustTarget || savingTarget || !Number.isSafeInteger(to) || to <= activeTarget;
            const idleLabel = canResume ? "Resume" : extension ? "Extend run" : "Start";
            const canStart = rangeMode ? validRange && !extension?.lastPage : keys.length > 0;
            start.textContent = pauseResearch ? (pausing ? "Pausing…" : "Pause") : idleLabel;
            start.disabled = pauseResearch ? pausing || savingTarget : blocked || staleRange || !canStart;
            start.formNoValidate = Boolean(pauseResearch);
            pageCount.disabled = choices.disabled = blocked;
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
        form.addEventListener("change", event => {
            if (event.target === pageCount && (pageCount.value === "range" || !rangeInputs.hidden)) status.textContent = "";
            updatePlan(event);
            if (event.target === pageCount) scanCards();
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
            rangeFrom.value = String(saved.from);
            rangeTo.value = String(saved.to);
            for (const input of choices.querySelectorAll("input[type=checkbox]")) input.checked = saved.keys.includes(input.name);
            moreOptions.open = Boolean(extraChoices.querySelector("input:checked"));
        }

        async function runCurrentPage(keys, researchSettings, controller) {
            const signature = JSON.stringify(keys);
            if (pageRun?.signature !== signature || pageRun.finished) {
                pageRun = { signature, products: new Map(), finished: false };
                pageErrorLog.reset();
            }
            const { products } = pageRun;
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
                const previous = products.get(entry.asin);
                if (previous) displayDetails(entry, previous, researchSettings);
                if (!byAsin.has(entry.asin)) byAsin.set(entry.asin, []);
                byAsin.get(entry.asin).push(entry);
            }
            const needsListing = keys.some(key => !localFields.has(key));
            const needsRank = researchSettings.ResearchSummary || researchSettings.ResearchCategoryBsrLast90Days;
            const pending = [...byAsin].filter(([asin]) => !products.has(asin));
            let completed = byAsin.size - pending.length;
            const reportListings = () => researchProgress.report({ phase: "listings", completed, total: byAsin.size,
                detail: `Amazon page ${rankFormatter.format(firstPage)}` });
            status.textContent = "";
            reportListings();
            await Promise.race([api.runQueue(pending.map(([asin, matchingEntries]) => async () => {
                if (!runActive()) return;
                let data;
                const context = `ASIN ${asin} · Amazon page ${firstPage}`;
                if (needsListing) {
                    const { result, error } = await requestProduct("researchProduct", { asin, isAdvertising: matchingEntries[0].isAdvertising,
                        url: new URL(`/dp/${asin}/?psc=1`, searchUrl).href, fields: keys });
                    if (!runActive()) return;
                    if (error || !result?.asin) reportError("Load listing details", error || "No listing details returned", context);
                    if (result?.asin) data = result;
                } else if (needsRank) {
                    const lookup = getListingLookup(asin, true);
                    drainListings();
                    const { result, error } = await lookup.promise;
                    if (!runActive()) return;
                    if (error || !result) reportError("Load listing rank and date", error || "No listing rank or date response returned", context);
                    if (result) data = { asin, rank: result.rank || 0 };
                } else {
                    data = { asin, rank: matchingEntries[0].rank || 0 };
                }
                if (!data) {
                    pauseForError("Some listing details could not be loaded.");
                    return;
                }
                const product = { ...data, asin, rank: data.rank || matchingEntries[0].rank || 0 };
                for (const entry of matchingEntries) displayDetails(entry, product, researchSettings);
                products.set(asin, product);
                completed += 1;
                reportListings();
            }), 3), interrupted]);
            if (!runActive()) return;

            researchProgress.report({ phase: "extras" });
            await Promise.race([api.renderExtras({ products: [...byAsin.keys()].map(asin => products.get(asin)),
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
            renderToolbar(researchSettings);
            pageRun.finished = true;
            researchProgress.report({ phase: "complete" });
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
                        keys, status, refreshExisting, randomCooldowns: cooldownInput.checked });
                    updateStart();
                    await rangeRun;
                } else {
                    const pageAttempt = runCurrentPage(keys, researchSettings, controller);
                    updateStart();
                    await pageAttempt;
                }
            } catch (error) {
                console.error("[Forger] Could not finish search research", error);
                if (!active()) return;
                if (rangeMode) {
                    const next = rangeResults.canResume(rangeFrom.valueAsNumber, attempt.to, keys) ? "Resume" : "Start";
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
        rangeResults.restore((keys, from) => ({ ...Object.fromEntries(keys.map(key => [key, true])),
            MIv2Token: settings.MIv2Token || "", SearchPage: true, rangeFrom: from })).then(async saved => {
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
        });
    }

    globalThis.productorSearchResearch = { show, reset, refresh };
})();
