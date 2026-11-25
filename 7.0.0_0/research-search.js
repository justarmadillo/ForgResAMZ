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
    const keywordFields = [
        ["ResearchFocusKeywords", "Focus keywords"],
        ["ResearchAllKeywords", "All keywords"],
        ["ResearchLongTailKeywords", "Long-tail keywords"],
        ["ResearchSuggestedKeywords", "Keyword suggestions"],
    ];
    const additionalFields = [
        ["ResearchCategoriesBsr", "Sales rank categories"],
        ["ResearchCategoryBsrLast90Days", "90-day average BSR"],
        ["ResearchEstimatedSales", "Estimated sales"],
        ["ResearchReviews", "Reviews and ratings"],
        ["ResearchPrice", "Price"],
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
        const response = await fetch(url, { signal, cache: forceFresh ? "reload" : "default" });
        if (!response.ok) throw new Error(`Amazon returned ${response.status}`);
        return response.text();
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

    function show(message, api) {
        const { page, settings } = message;
        if (page !== location.href || currentSearch?.active()) return;
        searchConfig = { message, api };
        disposeSearch();
        const list = [...document.querySelectorAll(".s-result-list")].find(node => node.querySelector(cardSelector));
        if (!list) return;
        const searchUrl = new URL(page);
        const firstPage = Number(searchUrl.searchParams.get("page")) || 1;
        const searchTerm = searchUrl.searchParams.get("k") || searchUrl.searchParams.get("field-keywords") ||
            document.querySelector(".s-breadcrumb .a-color-state.a-text-bold")?.textContent.trim() || "";
        const marketplace = searchUrl.hostname.replace(/^(www|smile)\.amazon\./, "");

        const root = makeElement("div", "", "productor-style-container productor-research-overview mb-5");
        const form = makeElement("form", "", "rounded border border-black/10 bg-white p-3 shadow-sm");
        const choices = makeElement("fieldset", "", "border-0 p-0");
        const keywordChoices = makeFieldChoices(keywordFields);
        const moreOptions = makeElement("details", "", "mt-3");
        const moreLabel = makeElement("summary", "More research options", "cursor-pointer text-sm font-semibold");
        const extraChoices = makeFieldChoices(additionalFields.filter(([key]) =>
            key !== "ResearchCategoryBsrLast90Days" || settings.MIv2Token));
        extraChoices.classList.add("mt-2");
        moreOptions.append(moreLabel, extraChoices);
        choices.append(makeElement("legend", "Productor keyword tools", "mb-2 text-base font-semibold"), keywordChoices, moreOptions);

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
        const cooldownLabel = makeElement("label", "", "text-sm");
        const cooldownInput = makeElement("input");
        cooldownInput.type = "checkbox";
        cooldownInput.name = "randomCooldowns";
        cooldownLabel.append(cooldownInput, "Automatic random cooldowns (from 5 to 10 seconds)");
        rangeInputs.append(cooldownLabel);
        const rangeError = makeElement("span", "To page must be at or after From page.", "text-sm");
        rangeError.hidden = true;
        rangeInputs.append(rangeError);
        const stopRange = makeElement("button", "Stop", "btn btn-sm prdm-page-range-stop");
        stopRange.type = "button";
        stopRange.hidden = true;
        const clearSaved = makeElement("button", "Clear saved progress", "btn btn-sm prdm-page-range-clear");
        clearSaved.type = "button";
        clearSaved.hidden = true;
        const progress = makeElement("progress");
        progress.setAttribute("aria-label", "Productor research progress");
        progress.hidden = true;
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
        let hasPageReport = false;
        let recovering = true;
        let scanTimer;
        let disposed = false;
        const active = () => !disposed && location.href === page && root.isConnected && list.isConnected;
        const renderToolbar = settings => api.renderToolbar(toolbar, searchTerm, settings, sortByPastMonth);
        const rangeResults = globalThis.productorPageRange.create({
            api, page, marketplace, searchTerm, isActiveSearch: active,
            fetchPage: (pageNumber, signal, forceFresh) => readRangePage(searchUrl, pageNumber, signal, forceFresh),
            onRefresh: plan => startResearch(plan, true),
            async loadListing(record, keys, signal, forceFresh, reportError) {
                const lookup = forceFresh ? undefined : listingLookups.get(record.asin);
                let data;
                if (keys.some(key => !localFields.has(key))) {
                    const url = new URL(record.url);
                    url.searchParams.set("psc", "1");
                    const outcome = await requestProduct("researchProduct", { asin: record.asin, url: url.href,
                        isAdvertising: record.isAdvertising, fields: keys, forceFresh });
                    data = outcome.result;
                    if (outcome.error || !data?.asin) await reportError("Load listing details", outcome.error || "No listing details returned");
                }
                if (!data?.asin && active() && !signal.aborted) {
                    let outcome;
                    if (forceFresh) outcome = await requestProduct("researchProductBasics", { asin: record.asin, forceFresh });
                    else {
                        const waiting = lookup || getListingLookup(record.asin);
                        drainListings();
                        outcome = await waiting.promise;
                    }
                    data = outcome.result;
                    if (outcome.error || !data) await reportError("Load listing rank and date", outcome.error || "No listing rank or date response returned");
                }
                const cached = lookup?.result;
                return { ...data,
                    asin: record.asin, title: data?.title || record.title, sourcePage: record.sourcePage, position: record.position,
                    rank: Number(data?.rank || cached?.rank) || 0, publishedDate: data?.publishedDate || cached?.publishedDate,
                    publishedDateInt: Number(data?.publishedDateInt || cached?.publishedDateInt) || 0, isAdvertising: record.isAdvertising,
                };
            },
        });
        stopRange.addEventListener("click", () => rangeResults.stop());

        start.disabled = true;
        actions.append(start, pageCount, rangeInputs, stopRange, clearSaved, progress, status);
        form.append(choices, actions);
        root.append(form, pageErrorLog.element, toolbar, summary, rangeResults.element);
        list.before(root);
        renderToolbar({});

        function getListingLookup(asin) {
            if (listingLookups.has(asin)) return listingLookups.get(asin);
            const lookup = {};
            lookup.promise = new Promise(resolve => { lookup.resolve = resolve; });
            listingLookups.set(asin, lookup);
            queuedListings.push(asin);
            return lookup;
        }

        function drainListings() {
            while (active() && pendingListings < 3 && queuedListings.length) {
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

        function updateStart() {
            const rangeMode = pageCount.value === "range";
            const from = rangeFrom.valueAsNumber;
            const to = rangeTo.valueAsNumber;
            const validRange = Number.isSafeInteger(from) && Number.isSafeInteger(to) && from >= 1 && to >= from;
            const blocked = busy || recovering;
            start.disabled = blocked || (rangeMode ? !validRange : !choices.querySelector("input:checked"));
            pageCount.disabled = choices.disabled = blocked;
            clearSaved.hidden = !rangeMode || !rangeResults.hasSavedProgress();
            clearSaved.disabled = blocked;
            rangeError.hidden = !(rangeMode && from >= 1 && to >= 1 && to < from);
            rangeInputs.hidden = !rangeMode;
            rangeFrom.disabled = rangeTo.disabled = cooldownInput.disabled = !rangeMode || blocked;
            const rangeVisible = rangeResults.setVisible(rangeMode, blocked);
            pageErrorLog.element.hidden = rangeMode || !hasPageReport;
            for (const section of [list, toolbar, summary]) section.classList.toggle("prdm-range-grid-hidden", rangeVisible);
            const extraCount = extraChoices.querySelectorAll("input:checked").length;
            moreLabel.textContent = extraCount ? `More research options (${extraCount} selected)` : "More research options";
        }

        rangeInputs.addEventListener("input", updateStart);
        form.addEventListener("change", event => {
            if (event.target === pageCount && (pageCount.value === "range" || !rangeInputs.hidden)) status.textContent = "";
            updateStart();
            if (event.target === pageCount) scanCards();
        });
        clearSaved.addEventListener("click", async () => {
            if (busy || !active()) return;
            busy = true;
            updateStart();
            try {
                await rangeResults.clearSavedProgress();
                if (active()) status.textContent = "Saved progress cleared.";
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

        async function startResearch(saved, refreshExisting = false) {
            if (busy || recovering || !active() || (!refreshExisting && start.disabled)) return;
            if (refreshExisting) applySavedPlan(saved);
            const rangeMode = pageCount.value === "range";
            const keys = saved?.keys ?? [...choices.querySelectorAll("input:checked")].map(input => input.name);
            const selected = Object.fromEntries(keys.map(key => [key, true]));
            const reportError = (stage, error, context) => {
                if (active()) pageErrorLog.append(globalThis.productorErrorLog.entry(stage, error, context));
            };
            if (!rangeMode) {
                pageErrorLog.reset();
                hasPageReport = true;
            }
            busy = true;
            updateStart();
            progress.hidden = false;
            progress.removeAttribute("value");
            status.textContent = keys.length ? "Loading selected research details…" : "Loading Amazon result pages…";

            let missing = 0;
            try {
                if (rangeMode) {
                    scanCards();
                    stopRange.hidden = false;
                    const rangeRun = rangeResults.run({ from: rangeFrom.valueAsNumber, to: rangeTo.valueAsNumber,
                        settings: { ...selected, MIv2Token: settings.MIv2Token || "", SearchPage: true, rangeFrom: rangeFrom.valueAsNumber },
                        keys, progress, status, refreshExisting, randomCooldowns: cooldownInput.checked });
                    updateStart();
                    await rangeRun;
                    return;
                }

                api.unmount(summary);
                api.unmount(toolbar);
                renderToolbar({});
                scanCards();

                const researchSettings = { ...selected, MIv2Token: settings.MIv2Token || "", SearchPage: true };
                const byAsin = new Map();
                for (const entry of entries.values()) {
                    prepareDetails(entry, researchSettings);
                    if (!byAsin.has(entry.asin)) byAsin.set(entry.asin, []);
                    byAsin.get(entry.asin).push(entry);
                }
                const needsListing = keys.some(key => !localFields.has(key));
                const needsRank = selected.ResearchSummary || selected.ResearchCategoryBsrLast90Days;
                const products = [];
                progress.max = byAsin.size || 1;
                progress.value = 0;
                await api.runQueue([...byAsin].map(([asin, matchingEntries]) => async () => {
                    if (!active()) return;
                    let data;
                    const context = `ASIN ${asin} · Amazon page ${firstPage}`;
                    if (needsListing) {
                        const { result: listing, error } = await requestProduct("researchProduct", { asin, isAdvertising: matchingEntries[0].isAdvertising,
                            url: new URL(`/dp/${asin}/?psc=1`, searchUrl).href, fields: keys });
                        if (error || !listing?.asin) reportError("Load listing details", error || "No listing details returned", context);
                        if (listing?.asin) data = listing;
                    } else if (needsRank) {
                        const { result, error } = await listingLookups.get(asin).promise;
                        if (error || !result) reportError("Load listing rank and date", error || "No listing rank or date response returned", context);
                        data = { asin, rank: result?.rank || 0 };
                    } else {
                        data = { asin, rank: matchingEntries[0].rank || 0 };
                    }
                    if (!active()) return;
                    if (data) products.push({ ...data, asin, rank: data.rank || matchingEntries[0].rank || 0 });
                    else missing += 1;
                    for (const entry of matchingEntries) displayDetails(entry, data, researchSettings);
                    progress.value += 1;
                }), 3);
                if (!active()) return;
                await api.renderExtras({ products, researchSettings, marketplace, searchTerm, page, loadedPages: 1, summary, active, reportError });
                if (active()) renderToolbar(researchSettings);
            } catch (error) {
                console.error("[Productor] Could not finish search research", error);
                if (!rangeMode) reportError("Finish current page research", error, `Amazon page ${firstPage}`);
                if (active()) status.textContent = rangeMode ? "Page range could not finish. Click Start to continue." :
                    "Some details could not be loaded. Click Start to retry.";
                return;
            } finally {
                if (active()) {
                    busy = false;
                    progress.hidden = true;
                    stopRange.hidden = true;
                    updateStart();
                }
            }
            if (active()) {
                status.textContent = missing ? `Details unavailable for ${missing} ${missing === 1 ? "listing" : "listings"}.` : "Selected details loaded.";
            }
        }

        form.addEventListener("submit", event => {
            event.preventDefault();
            startResearch();
        });

        updateStart();
        observer.observe(list, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-asin"] });
        rangeResults.restore((keys, from) => ({ ...Object.fromEntries(keys.map(key => [key, true])),
            MIv2Token: settings.MIv2Token || "", SearchPage: true, rangeFrom: from })).then(async saved => {
            if (!active()) return;
            const resume = saved && !saved.finished && await rangeResults.consumeResume(saved.id);
            if (!active()) return;
            recovering = false;
            if (saved) {
                applySavedPlan(saved);
                cooldownInput.checked = saved.randomCooldowns === true;
                status.textContent = saved.finished ? "Saved results restored." : "Saved progress restored. Click Start to resume.";
            }
            updateStart();
            if (resume) startResearch(saved);
            else scanCards();
        });
    }

    globalThis.productorSearchResearch = { show, reset, refresh };
})();
