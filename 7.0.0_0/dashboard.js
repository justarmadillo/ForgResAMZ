(() => {
    const $ = id => document.getElementById(id);
    const keywordSkips = globalThis.productorKeywordSkips;
    const skippedReview = keywordSkips.createReview();
    const storage = chrome.storage.local;
    const prefix = "forger.dashboard.run.";
    const namePrefix = "forger.dashboard.run-name.";
    const filterKey = "forger.dashboard.filters";
    const keywordListKey = "forger.dashboard.keyword-lists";
    const lock = "forger-dashboard-scan";
    const listingConcurrency = 3;
    const fastListingConcurrency = 10;
    const fastListingChecks = $("fast-listing-checks");
    const listingRequestTimeout = 150_000;
    const maxFailures = 3;
    const us = "www.amazon.com";
    const markets = { [us]: "Amazon.com" };
    const defaults = [
        [0, "Fashion", "i=fashion"],
        [2, "Sold by Amazon.com", "rh=p_6:ATVPDKIKX0DER"],
        [3, "Short Sleeve", "rh=p_n_g-101017421825111:215638808011"],
        [4, "Newest Arrivals", "s=date-desc-rank"],
    ].map(([index, name, code]) => ({ id: "us-" + index, name, code, market: us }));
    let active;
    let controller;
    let job;
    let checkingAsin;
    let pendingDeleteId;
    let pendingRenameId;
    const running = () => Boolean(job);
    let editing;
    let filters = [];
    let keywordLists = [];
    const selections = new Set(defaults.map(filter => filter.id));
    const saved = new Map();
    const runNames = new Map();

    function element(tag, label) {
        const node = document.createElement(tag);
        if (label !== undefined) node.textContent = label;
        return node;
    }

    function alert(message) {
        $("message").textContent = message;
        $("message").hidden = !message;
    }

    function handle(action) {
        return async event => {
            event?.preventDefault();
            try {
                alert("");
                await action(event);
            } catch (error) {
                alert(error.message);
            }
        };
    }

    function parseFilter(raw) {
        let code = raw.trim().replace(/^[?&]/, "");
        if (/%[0-9a-f]{2}/i.test(code)) code = decodeURIComponent(code);
        const separator = code.indexOf("=");
        if (separator < 0 && /^[a-z][\w-]*:[^&=\s]+$/i.test(code)) return ["rh", code];
        const key = code.slice(0, separator);
        const value = code.slice(separator + 1).trim();
        if (separator < 1 || !/^[a-z][\w-]*$/i.test(key) ||
            /^(?:k|field-keywords|page|ref|qid|crid|ds|sprefix)$/i.test(key) || !value || /[&\s]/.test(value)) {
            throw new Error("Enter one Amazon URL parameter, such as rh=p_36:1700- or s=date-desc-rank.");
        }
        return [key, value];
    }

    function searchUrl(market, keyword, page, selected, price) {
        if (market !== us) throw new Error("Unsupported Amazon marketplace.");
        const url = new URL("/s", "https://" + market);
        url.searchParams.set("k", keyword);
        url.searchParams.set("page", page);
        const refinements = new Set();
        for (const filter of selected) {
            const [key, value] = parseFilter(filter.code);
            if (price && ["low-price", "high-price"].includes(key)) continue;
            if (key === "rh") {
                const group = value.split(",");
                for (const refinement of group) {
                    if (!refinement.includes(":")) throw new Error("Each Amazon refinement needs a name and value.");
                    if (price && refinement.startsWith("p_36:")) continue;
                    refinements.add(refinement);
                }
            } else {
                const previous = url.searchParams.get(key);
                if (previous && previous !== value) throw new Error("Choose only one filter for " + key + ".");
                url.searchParams.set(key, value);
            }
        }
        if (price) refinements.add("p_36:" + (price.min ?? "") + "-" + (price.max ?? ""));
        if (refinements.size) url.searchParams.set("rh", [...refinements].join(","));
        return url;
    }

    function showSearchReview(run) {
        const items = run.keywords.map(keyword => {
            const url = searchUrl(run.market, keyword, run.page, run.filters, run.price);
            const link = element("a", url.href);
            link.href = url.href;
            link.target = "_blank";
            link.rel = "noopener noreferrer";
            const item = element("li");
            item.append(link);
            return item;
        });
        $("search-review-urls").replaceChildren(...items);
        const dialog = $("search-review");
        dialog.returnValue = "";
        dialog.showModal();
    }

    function useFilters(stored) {
        filters = (stored || defaults).filter(filter => filter.market === us &&
            !(filter.id === "us-1" && filter.code === "rh=p_36:1700-"));
    }

    function showFilters() {
        $("choices").replaceChildren();
        $("filter-list").replaceChildren();
        for (const filter of filters) {
            const option = element("label");
            option.className = "choice";
            const check = element("input");
            check.type = "checkbox";
            check.checked = selections.has(filter.id);
            check.onchange = () => check.checked ? selections.add(filter.id) : selections.delete(filter.id);
            option.append(check, filter.name);
            $("choices").append(option);
            const row = element("div");
            row.className = "entry";
            const name = element("span", filter.name + " · " + filter.code);
            const button = element("button", "Edit");
            button.type = "button";
            button.onclick = () => {
                editing = filter.id;
                $("filter-name").value = filter.name;
                $("filter-code").value = filter.code;
                $("save-filter").textContent = "Save changes";
                $("cancel-edit").hidden = false;
                $("filter-name").focus();
            };
            row.append(name, button);
            $("filter-list").append(row);
        }
        if (!$("choices").childElementCount) $("choices").textContent = "Add search filters in Settings.";
    }

    function resetEdit() {
        editing = undefined;
        $("filter-form").reset();
        $("save-filter").textContent = "Add filter";
        $("cancel-edit").hidden = true;
    }

    function readKeywords() {
        return [...new Set($("keywords").value.split(/\r?\n/).map(term => term.trim()).filter(Boolean))];
    }

    function showKeywordLists(selected = $("keyword-list").value) {
        const select = $("keyword-list");
        select.replaceChildren(new Option("Choose a saved list", ""));
        for (const list of keywordLists.toSorted((a, b) => a.name.localeCompare(b.name))) {
            select.add(new Option(list.name, list.id));
        }
        select.value = keywordLists.some(list => list.id === selected) ? selected : "";
        $("delete-keyword-list").disabled = !select.value;
    }

    function setupKeywordLists() {
        $("keyword-list").onchange = () => {
            const list = keywordLists.find(item => item.id === $("keyword-list").value);
            $("delete-keyword-list").disabled = !list;
            $("keyword-list-name").value = list?.name || "";
            if (list) $("keywords").value = list.keywords.join("\n");
        };
        $("save-keyword-list").onclick = handle(async () => {
            const name = $("keyword-list-name").value.trim();
            if (!name) throw new Error("Enter a name for the keyword list.");
            const keywords = readKeywords();
            if (!keywords.length) throw new Error("Enter at least one keyword to save.");
            await navigator.locks.request(keywordListKey, async () => {
                const current = (await storage.get(keywordListKey))[keywordListKey] || [];
                const existing = current.find(list => list.name.toLowerCase() === name.toLowerCase());
                const list = { id: existing?.id || crypto.randomUUID(), name, keywords };
                const updated = existing ? current.map(item => item.id === list.id ? list : item) : [...current, list];
                await storage.set({ [keywordListKey]: updated });
                keywordLists = updated;
                showKeywordLists(list.id);
            });
            $("keyword-list-name").value = name;
            alert("Keyword list saved.");
        });
        $("delete-keyword-list").onclick = handle(async () => {
            const id = $("keyword-list").value;
            if (!id) return;
            await navigator.locks.request(keywordListKey, async () => {
                const current = (await storage.get(keywordListKey))[keywordListKey] || [];
                const updated = current.filter(list => list.id !== id);
                await storage.set({ [keywordListKey]: updated });
                keywordLists = updated;
                showKeywordLists();
            });
            $("keyword-list-name").value = "";
            alert("Keyword list deleted.");
        });
        showKeywordLists();
    }

    function setupPrice() {
        const min = $("price-min");
        const max = $("price-max");
        const minSlider = $("price-min-slider");
        const maxSlider = $("price-max-slider");
        const enabled = $("price-enabled");
        const controls = $("price-controls");
        const formatter = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
        const floor = Number(minSlider.min);
        const ceiling = Number(maxSlider.max);
        const percent = value => 100 * ((value - floor) / (ceiling - floor));

        function syncSliders() {
            minSlider.value = min.value || floor;
            maxSlider.value = max.value || ceiling;
            const low = percent(minSlider.valueAsNumber);
            const high = percent(maxSlider.valueAsNumber);
            controls.style.setProperty("--low", Math.min(low, high) + "%");
            controls.style.setProperty("--high", Math.max(low, high) + "%");
            minSlider.style.zIndex = low > 50 ? "2" : "";
            minSlider.setAttribute("aria-valuetext", formatter.format(minSlider.valueAsNumber));
            maxSlider.setAttribute("aria-valuetext", formatter.format(maxSlider.valueAsNumber));
        }

        function syncEnabled() {
            controls.hidden = !enabled.checked;
            for (const field of [min, max, minSlider, maxSlider]) field.disabled = !enabled.checked;
        }

        minSlider.oninput = () => {
            const limit = max.validity.valid ? max.valueAsNumber : ceiling;
            min.value = Math.min(minSlider.valueAsNumber, limit).toFixed(2);
            syncSliders();
        };
        maxSlider.oninput = () => {
            const limit = min.validity.valid ? min.valueAsNumber : floor;
            max.value = Math.max(maxSlider.valueAsNumber, limit).toFixed(2);
            syncSliders();
        };
        for (const field of [min, max]) {
            field.oninput = syncSliders;
            field.onchange = () => {
                if (field.validity.valid) field.value = field.valueAsNumber.toFixed(2);
                syncSliders();
            };
        }
        enabled.onchange = syncEnabled;
        syncSliders();
        syncEnabled();
    }

    function readPrice() {
        if (!$("price-enabled").checked) return;
        const min = $("price-min");
        const max = $("price-max");
        if (!min.validity.valid || !max.validity.valid) throw new Error("Enter prices in dollars and cents.");
        const lower = Math.round(min.valueAsNumber * 100);
        const upper = Math.round(max.valueAsNumber * 100);
        if (lower > upper) {
            throw new Error("The minimum price must be at or below the maximum price.");
        }
        return { min: lower, max: upper };
    }

    function defaultRunName(run) {
        return run.keywords[0] + (run.keywords.length > 1 ? " +" + (run.keywords.length - 1) : "");
    }

    function showSaved() {
        $("saved").replaceChildren();
        const runs = [...saved.values()].sort((a, b) => b.started - a.started);
        if (!runs.length) $("saved").textContent = "No saved keyword runs.";
        for (const run of runs) {
            const row = element("div");
            row.className = "entry";
            const caption = runNames.get(run.id) || defaultRunName(run);
            const date = new Date(run.started).toLocaleDateString();
            const button = element("button", "Open");
            button.type = "button";
            button.disabled = running() || active?.id === run.id;
            button.onclick = handle(async () => {
                active = run;
                render();
                if (canAutomaticallyCheckDetails(run)) {
                    await scan(run, { mode: "details", automatic: true });
                }
            });
            const rename = element("button", "Rename");
            rename.type = "button";
            rename.setAttribute("aria-label", "Rename run for " + caption);
            rename.onclick = handle(() => {
                const dialog = $("rename-run");
                pendingRenameId = run.id;
                $("run-name").value = caption;
                dialog.returnValue = "";
                dialog.showModal();
                $("run-name").select();
            });
            const remove = element("button", "Delete");
            remove.type = "button";
            remove.setAttribute("aria-label", "Delete run for " + caption);
            remove.disabled = running() && active?.id === run.id;
            remove.onclick = handle(() => {
                const dialog = $("delete-run");
                pendingDeleteId = run.id;
                $("delete-run-help").textContent = `Delete “${caption}” from ${date} and all its saved results?`;
                dialog.returnValue = "";
                dialog.showModal();
            });
            const actions = element("div");
            actions.className = "actions";
            actions.append(button, rename, remove);
            row.append(element("span", caption + " · " + date +
                " · " + (run.done ? Object.values(run.products).some(listingReadyToCheck) ? "Details pending" : "Finished" : "Unfinished")), actions);
            $("saved").append(row);
        }
    }

    function forgetRun(id) {
        if (active?.id === id) active = undefined;
        saved.delete(id);
        runNames.delete(id);
    }

    function updateText(id, value) {
        if ($(id).textContent !== value) $(id).textContent = value;
    }

    function showMeter(id, done, total) {
        const percent = total ? Math.floor(done / total * 100) : 0;
        if ($(id + "-meter").value !== percent) $(id + "-meter").value = percent;
        updateText(id + "-percent", percent + "%");
    }

    function showProgress() {
        if (!active) return;
        const run = active;
        const pagesPerKeyword = run.to - run.from + 1;
        const total = run.keywords.length * pagesPerKeyword;
        const current = run.index * pagesPerKeyword + run.page - run.from;
        const seconds = Math.ceil((run.waitUntil - Date.now()) / 1000);
        const retry = run.detailRetry;
        const waiting = Math.ceil((retry?.waitUntil - Date.now()) / 1000);
        const state = job === "search" ? (seconds > 0 ? "Search cooldown" : "Searching") :
            job === "details" ? (waiting > 0 ? "Listing cooldown" : "Checking listings") :
                run.done ? (detailsDone === detailsTotal ? "Complete" : "Listing details paused") : "Search paused";
        updateText("run-state", state);
        updateText("phase-announcement", state);
        $("run-state").dataset.state = state === "Complete" ? "complete" : running() ? "running" : "paused";
        showMeter("page", run.done ? total : current, total);
        showMeter("detail", run.done && !detailsTotal ? 1 : detailsDone, detailsTotal || (run.done ? 1 : 0));

        const completedKeywords = run.index + " of " + run.keywords.length + " keywords finished";
        const countedPages = run.pagesScanned == null ? "" : " · " + run.pagesScanned + " pages scanned";
        const place = run.done ? "" : " · " + run.keywords[run.index] + " · page " + run.page + " of " + run.to;
        const cooldown = job === "search" && seconds > 0 ? " · Next request in " + seconds + " s" : "";
        updateText("progress", completedKeywords + countedPages + place + cooldown + (run.error ? " · " + run.error : ""));

        let detailText = detailsDone + " of " + detailsTotal + " listings checked";
        if (!run.done) detailText = detailsTotal + " listings found · Details start after search";
        else if (!detailsTotal) detailText = "No listings to check";
        const currentAsin = job === "details" ? retry?.asin || checkingAsin : retry?.error && retry.asin;
        if (currentAsin) detailText += " · " + currentAsin;
        if (job === "details" && waiting > 0) detailText += " · Next request in " + waiting + " s";
        if (retry?.error) detailText += " · " + retry.error;
        if (detailsTimedOut) detailText += " · " + detailsTimedOut + " timed out and can be retried";
        updateText("detail-status", detailText);

        $("pause").hidden = !running();
        $("resume").hidden = running() || run.done;
        $("inspect").hidden = running() || run.done;
        if (!$("inspect").hidden) $("inspect").href = searchUrl(run.market, run.keywords[run.index], run.page, run.filters, run.price).href;
        const inspect = $("inspect-listing");
        inspect.hidden = running() || !retry?.error;
        if (!inspect.hidden) inspect.href = new URL("/dp/" + retry.asin + "/", "https://" + run.market).href;
        $("start-run").disabled = running();
        $("load-details").hidden = running() || !run.done || detailsDone === detailsTotal;
    }

    let detailsTotal = 0;
    let detailsDone = 0;
    let detailsTimedOut = 0;
    const currency = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

    function describePrice(price) {
        if (!price) return [];
        const min = price.min == null ? "" : currency.format(price.min / 100);
        const max = price.max == null ? "" : currency.format(price.max / 100);
        if (min && max) return [min + "–" + max];
        if (min) return [min + " and up"];
        return max ? ["Up to " + max] : [];
    }

    function render() {
        $("active").hidden = !active;
        const skipped = [];
        if (active) {
            const run = active;
            const name = runNames.get(run.id);
            updateText("heading", name ? "Run progress · " + name : "Run progress");
            const products = Object.values(run.products);
            detailsTotal = products.length;
            detailsDone = 0;
            detailsTimedOut = 0;
            for (const product of products) {
                if (!listingNeedsDetails(product)) {
                    detailsDone++;
                } else if (keywordSkips.matches(product).length) {
                    detailsTotal--;
                    if (listingNeedsCoreDetails(product)) skipped.push(product);
                } else if (product.detailTimedOut) {
                    detailsTimedOut++;
                }
            }
            skippedReview.update(skipped);
            $("run-settings").textContent = [markets[run.market], "Pages " + run.from + "–" + run.to,
                ...describePrice(run.price), ...run.filters.map(filter => filter.name)].join(" · ");
            $("queue").replaceChildren(...run.keywords.map((term, index) => element("li", term + " · " +
                (index < run.index ? run.empty.includes(index) ? "No results" : "Finished" :
                    index === run.index ? "Page " + run.page : "Waiting"))));
            showProgress();
        }
        globalThis.productorDashboardResults.render(active, new Set(skipped.map(product => product.asin)));
        showSaved();
    }

    async function save(run) {
        await storage.set({ [prefix + run.id]: run });
        saved.set(run.id, run);
    }

    function wait(until, signal) {
        if (until <= Date.now()) return Promise.resolve();
        return new Promise((resolve, reject) => {
            signal.throwIfAborted();
            const abort = () => {
                clearTimeout(timer);
                reject(signal.reason);
            };
            const timer = setTimeout(() => {
                signal.removeEventListener("abort", abort);
                resolve();
            }, Math.min(until - Date.now(), 2_147_000_000));
            signal.addEventListener("abort", abort, { once: true });
        });
    }

    async function collect(run, signal) {
        while (!run.done) {
            while (run.waitUntil > Date.now()) await wait(run.waitUntil, signal);
            signal.throwIfAborted();
            const keyword = run.keywords[run.index];
            const url = searchUrl(run.market, keyword, run.page, run.filters, run.price);
            let result;
            try {
                const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(45_000)]);
                const html = await globalThis.productorRangeFetch(url, {
                    signal: requestSignal, credentials: "include", cache: "reload",
                });
                result = globalThis.productorSearchPage.parseSearchPage(html, url, run.page);
                const fingerprint = result.records.map(record => record.asin).join(",");
                if ((!result.selectedPage && run.page > 1 && !result.noResults) ||
                    (result.selectedPage && result.selectedPage !== run.page) ||
                    (fingerprint && run.fingerprints.includes(fingerprint))) {
                    throw new Error("Amazon did not return the requested page.");
                }
                if (!result.records.length && !result.noResults) throw new Error("Amazon results could not be read.");
                if (fingerprint) run.fingerprints.push(fingerprint);
            } catch (error) {
                signal.throwIfAborted();
                applyRetry(run, error);
                await save(run);
                render();
                if (run.blocked) return;
                continue;
            }
            for (const record of result.records) {
                const { asin, title, url: productUrl, purchases, image, previewImage, isAdvertising, priceCents } = record;
                const product = run.products[asin] ||= { asin, title, url: productUrl, purchases, keywords: [] };
                product.brand ||= record.brand;
                product.image ||= image;
                product.previewImage ||= previewImage;
                product.purchases ||= purchases;
                if (Number.isSafeInteger(priceCents)) product.priceCents ??= priceCents;
                if (!product.keywords.includes(keyword)) product.keywords.push(keyword);
                // Keep the listing if it appeared organically for any keyword.
                if (!isAdvertising || product.isAdvertising == null) product.isAdvertising = isAdvertising;
            }
            if (Number.isSafeInteger(run.pagesScanned)) run.pagesScanned++;
            if (result.noResults || result.last || run.page === run.to) {
                if (result.noResults && !run.fingerprints.length) run.empty.push(run.index);
                run.index++;
                run.page = run.from;
                run.fingerprints = [];
            } else {
                run.page++;
            }
            run.done = run.index === run.keywords.length;
            run.error = "";
            run.failures = 0;
            run.waitUntil = run.spacing && !run.done ? Date.now() + 5_000 + Math.floor(Math.random() * 5_001) : 0;
            await save(run);
            render();
        }
    }

    function listingNeedsPrice(product) {
        return product.url?.startsWith("https://www.amazon.com/") &&
            !Number.isSafeInteger(product.priceCents) && !product.details?.priceChecked;
    }

    function listingNeedsCoreDetails(product) {
        return !product.details || listingNeedsPrice(product);
    }

    function listingNeedsBrand(product) {
        return !product.brand && !product.details?.brandChecked;
    }

    function listingNeedsDetails(product) {
        return listingNeedsCoreDetails(product) || listingNeedsBrand(product);
    }

    function listingReadyToCheck(product) {
        return listingNeedsDetails(product) && !keywordSkips.matches(product).length;
    }

    function canAutomaticallyCheckDetails(run) {
        return run?.done && !run.detailsPaused && !run.detailRetry?.blocked &&
            Object.values(run.products).some(product => !product.detailTimedOut && listingReadyToCheck(product));
    }

    function listingTimedOut(error) {
        if (/captcha|verification/i.test(error.message)) return false;
        if (error.status != null) return [408, 504].includes(error.status);
        return error.name === "TimeoutError" || /\b(?:timeout|timed out)\b/i.test(error.message);
    }

    async function requestListingDetails(product, signal, forceFresh) {
        signal.throwIfAborted();
        let abort;
        let timer;
        try {
            const interruption = new Promise((_, reject) => {
                abort = () => reject(signal.reason);
                signal.addEventListener("abort", abort, { once: true });
                timer = setTimeout(() => reject(new DOMException("Listing details request timed out.", "TimeoutError")), listingRequestTimeout);
            });
            const request = chrome.runtime.sendMessage({ cmd: "researchProductBasics", reportErrors: true, data: {
                asin: product.asin, rangeScan: true, forceFresh,
                includeImage: !product.image && listingNeedsCoreDetails(product),
                includePrice: listingNeedsPrice(product), includeBrand: listingNeedsBrand(product),
            } });
            return await Promise.race([interruption, request]);
        } finally {
            clearTimeout(timer);
            signal.removeEventListener("abort", abort);
        }
    }

    async function checkListing(product, signal, forceFresh) {
        const response = await requestListingDetails(product, signal, forceFresh);
        signal.throwIfAborted();
        if ([404, 410].includes(response?.error?.status)) {
            product.details = { ...product.details, priceChecked: true, brandChecked: true };
        } else if (response?.result && !response?.error) {
            const { title, brand, rank, publishedDate, publishedDateInt, image, priceCents } = response.result;
            if (listingNeedsCoreDetails(product)) {
                const previous = product.details;
                if (title?.trim()) product.title = title.trim();
                product.details = {
                    ...previous,
                    rank: rank || previous?.rank,
                    publishedDate: publishedDate || previous?.publishedDate,
                    publishedDateInt: publishedDateInt || previous?.publishedDateInt,
                    priceChecked: true,
                };
                if (Number.isSafeInteger(priceCents)) product.priceCents ??= priceCents;
                product.image ||= globalThis.productorSearchPage.amazonImageUrl(image);
            }
            product.brand = globalThis.productorBrandName(brand) || product.brand;
            product.details.brandChecked = true;
        } else {
            throw Object.assign(new Error(response?.error?.message || "Listing details could not be loaded."),
                { name: response?.error?.name || "Error", status: response?.error?.status, retryAfter: response?.error?.retryAfter });
        }
        delete product.detailTimedOut;
    }

    function recordListingRetry(retry, error) {
        retry.timeouts = listingTimedOut(error) ? (retry.timeouts || 0) + 1 : 0;
        applyRetry(retry, error);
    }

    function advanceDetailRetry(run) {
        const next = run.detailRetryQueue?.shift();
        if (next) run.detailRetry = next;
        else delete run.detailRetry;
        if (!run.detailRetryQueue?.length) delete run.detailRetryQueue;
    }

    function runListingBatch(products, start, signal) {
        const outcomes = [];
        let next = start;
        let inFlight = 0;
        let launched = 0;
        let failed = false;

        return new Promise(resolve => {
            function finishIfIdle() {
                if (inFlight) return;
                fastListingChecks.removeEventListener("change", launch);
                resolve(outcomes);
            }

            function settle(index, outcome) {
                outcomes[index - start] = outcome;
                if (outcome.status === "rejected") failed = true;
                inFlight--;
                finishIfIdle();
            }

            function launch() {
                const concurrency = fastListingChecks.checked ? fastListingConcurrency : listingConcurrency;
                // Enabling fast mode can extend this batch. Any failure closes it to new requests.
                while (!signal.aborted && !failed && launched < concurrency && next < products.length) {
                    const index = next++;
                    const product = products[index];
                    if (keywordSkips.matches(product).length) {
                        outcomes[index - start] = null;
                        continue;
                    }
                    launched++;
                    inFlight++;
                    checkListing(product, signal, product.detailTimedOut === true).then(
                        () => settle(index, { status: "fulfilled" }),
                        reason => settle(index, { status: "rejected", reason }),
                    );
                }
                finishIfIdle();
            }

            fastListingChecks.addEventListener("change", launch);
            launch();
        });
    }

    async function checkListingBatch(run, products, start, signal) {
        checkingAsin = products[start].asin;
        showProgress();
        const outcomes = await runListingBatch(products, start, signal);
        checkingAsin = undefined;

        const retries = [];
        let checked = false;
        let cooldown = 0;
        for (const [index, outcome] of outcomes.entries()) {
            if (!outcome) continue;
            if (outcome.status === "fulfilled") {
                checked = true;
            } else if (!signal.aborted || outcome.reason !== signal.reason) {
                const retry = { asin: products[start + index].asin, failures: 0 };
                recordListingRetry(retry, outcome.reason);
                cooldown = Math.max(cooldown, retry.waitUntil, outcome.reason.retryAfter || 0);
                retries.push(retry);
            }
        }
        // Finish the batch before deciding whether a failure requires a scan-wide pause or cooldown.
        retries.sort((left, right) => Number(right.blocked) - Number(left.blocked));
        for (const retry of retries) retry.waitUntil = cooldown;
        run.detailRetryQueue = retries;
        advanceDetailRetry(run);
        return { checked, count: outcomes.length };
    }

    async function collectDetails(run, signal, includeDeferred) {
        const deferredThisRun = new Set();
        function pendingProducts() {
            const pending = [];
            const deferred = [];
            const retrying = new Set([run.detailRetry?.asin, ...(run.detailRetryQueue || []).map(retry => retry.asin)]);
            for (const product of Object.values(run.products)) {
                if (retrying.has(product.asin) || !listingNeedsDetails(product) || deferredThisRun.has(product.asin)) continue;
                if (!product.detailTimedOut) pending.push(product);
                else if (includeDeferred) deferred.push(product);
            }
            return pending.concat(deferred);
        }
        let products = pendingProducts();
        let revision = keywordSkips.revision;
        if (run.detailRetry?.blocked) {
            Object.assign(run.detailRetry, { blocked: false, failures: 0, timeouts: 0 });
        }

        let start = 0;
        let deferredSinceLastSuccess = false;
        while (run.detailRetry || start < products.length || revision !== keywordSkips.revision) {
            signal.throwIfAborted();
            if (revision !== keywordSkips.revision) {
                products = pendingProducts();
                revision = keywordSkips.revision;
                start = 0;
            }
            const retry = run.detailRetry;
            if (retry) {
                const product = run.products[retry.asin];
                while (product && retry.waitUntil > Date.now()) await wait(retry.waitUntil, signal);
                if (!product || !listingReadyToCheck(product)) {
                    advanceDetailRetry(run);
                    await save(run);
                    render();
                    if (run.detailRetry?.blocked) return;
                    continue;
                }
                try {
                    const forceFresh = product.detailTimedOut === true || retry.timeouts > 0 || listingTimedOut({ message: retry.error });
                    await checkListing(product, signal, forceFresh);
                    deferredSinceLastSuccess = false;
                    advanceDetailRetry(run);
                } catch (error) {
                    signal.throwIfAborted();
                    recordListingRetry(retry, error);
                    // Try another listing after an isolated timeout. A second exhausted listing pauses the run.
                    if (retry.blocked && retry.timeouts >= maxFailures && !deferredSinceLastSuccess) {
                        product.detailTimedOut = true;
                        deferredThisRun.add(product.asin);
                        deferredSinceLastSuccess = true;
                        advanceDetailRetry(run);
                    }
                }
            } else {
                if (start >= products.length) break;
                const batch = await checkListingBatch(run, products, start, signal);
                start += batch.count;
                if (batch.checked) deferredSinceLastSuccess = false;
                signal.throwIfAborted();
            }
            await save(run);
            render();
            if (run.detailRetry?.blocked) return;
        }
    }

    function applyRetry(state, error) {
        state.failures++;
        state.error = error.message;
        const permanent = error.status >= 400 && error.status < 500 && ![408, 425, 429].includes(error.status);
        state.blocked = permanent || /captcha|verification/i.test(error.message) || state.failures >= maxFailures;
        state.waitUntil = state.blocked ? 0 : Math.max(Date.now() + 8 * 60_000, error.retryAfter || 0);
    }

    async function scan(run, options = {}) {
        if (!run || running()) return;
        await keywordSkips.ready();
        await navigator.locks.request(lock, { ifAvailable: true }, async lease => {
            if (!lease) {
                if (options.automatic) return;
                throw new Error("A keyword run is already scanning in another dashboard.");
            }
            await navigator.locks.request(prefix + run.id, () => scanLockedRun(run, options));
        });
    }

    async function scanLockedRun(run, { fresh = false, mode = "search", automatic = false }) {
        const stored = fresh ? run : (await storage.get(prefix + run.id))[prefix + run.id];
        if (automatic && !canAutomaticallyCheckDetails(stored)) return;
        active = stored;
        if (!active || (mode === "search" && active.done)) return render();
        if (mode === "details" && !Object.values(active.products).some(listingReadyToCheck)) return render();
        if (fresh || (active.index === 0 && active.page === active.from)) active.pagesScanned ??= 0;
        if (mode === "search" && active.blocked) {
            active.blocked = false;
            active.failures = 0;
            active.error = "";
        }
        controller = new AbortController();
        const signal = controller.signal;
        job = mode;
        if (mode === "details") delete active.detailsPaused;
        render();
        try {
            await save(active);
            if (mode === "search") await collect(active, signal);
            if (mode === "details" || (active.done && Object.values(active.products).some(listingNeedsDetails))) {
                job = "details";
                render();
                await collectDetails(active, signal, !automatic);
            }
        } catch (error) {
            if (!signal.aborted) throw error;
            if (job === "details") {
                active.detailsPaused = true;
                await save(active);
            }
        } finally {
            job = undefined;
            controller = undefined;
            render();
        }
    }

    async function init() {
        $("skip-keywords").append(keywordSkips.createEditor().element);
        $("skipped-listings").append(skippedReview.element);
        keywordSkips.subscribe(render);
        const state = await storage.get(null);
        useFilters(state[filterKey]);
        keywordLists = state[keywordListKey] || [];
        for (const [key, run] of Object.entries(state)) {
            if (key.startsWith(prefix) && run?.market === us) saved.set(run.id, run);
            if (key.startsWith(namePrefix) && typeof run === "string") runNames.set(key.slice(namePrefix.length), run);
        }
        chrome.storage.onChanged.addListener((changes, area) => {
            if (area !== "local") return;
            if (changes[filterKey]) {
                useFilters(changes[filterKey].newValue);
                showFilters();
            }
            if (changes[keywordListKey]) {
                keywordLists = changes[keywordListKey].newValue || [];
                showKeywordLists();
            }
            let changed = false;
            for (const [key, change] of Object.entries(changes)) {
                if (key.startsWith(namePrefix)) {
                    const id = key.slice(namePrefix.length);
                    if (change.newValue) runNames.set(id, change.newValue);
                    else runNames.delete(id);
                    changed = true;
                    continue;
                }
                if (!key.startsWith(prefix)) continue;
                const id = key.slice(prefix.length);
                if (running() && active?.id === id) continue;
                const run = change.newValue;
                if (!run && (saved.has(id) || active?.id === id)) forgetRun(id);
                else if (run?.market === us) {
                    saved.set(id, run);
                    if (active?.id === id) active = run;
                } else continue;
                changed = true;
            }
            if (changed) render();
        });
        setupKeywordLists();
        setupPrice();
        $("cancel-edit").onclick = resetEdit;
        $("filter-form").onsubmit = handle(async () => {
            const name = $("filter-name").value.trim();
            if (!name) throw new Error("Enter a filter name.");
            const [key, value] = parseFilter($("filter-code").value);
            const filter = { id: editing || crypto.randomUUID(), name, code: key + "=" + value, market: us };
            searchUrl(us, "preview", 1, [filter]);
            await navigator.locks.request(filterKey, async () => {
                const current = (await storage.get(filterKey))[filterKey] || defaults;
                const updated = editing ? current.map(item => item.id === editing ? filter : item) : [...current, filter];
                await storage.set({ [filterKey]: updated });
            });
            resetEdit();
            alert("Filter saved.");
        });
        let pendingRun;
        $("start").onsubmit = handle(() => {
            if (running() || pendingRun) return;
            const keywords = readKeywords();
            if (!keywords.length) throw new Error("Enter at least one keyword.");
            const from = $("from").valueAsNumber;
            const to = $("to").valueAsNumber;
            if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 1 || to < from) {
                throw new Error("Enter a valid page range.");
            }
            const chosen = filters.filter(filter => selections.has(filter.id));
            const price = readPrice();
            const run = { keywords, market: us, filters: chosen, price,
                from, to, page: from, index: 0, products: {}, empty: [], fingerprints: [], waitUntil: 0,
                failures: 0, spacing: $("spacing").checked, done: false, blocked: false };
            showSearchReview(run);
            pendingRun = run;
        });
        $("search-review").onclose = handle(async event => {
            const run = pendingRun;
            pendingRun = undefined;
            if (run && event.currentTarget.returnValue === "start") {
                await scan({ ...run, id: crypto.randomUUID(), started: Date.now() }, { fresh: true });
            }
        });
        $("resume").onclick = handle(() => scan(active));
        $("load-details").onclick = handle(() => scan(active, { mode: "details" }));
        $("rename-run").onclose = handle(async event => {
            const id = pendingRenameId;
            pendingRenameId = undefined;
            if (!id || event.currentTarget.returnValue !== "save") return;
            const name = $("run-name").value.trim();
            const nameKey = namePrefix + id;
            await navigator.locks.request(nameKey, async () => {
                const runKey = prefix + id;
                const run = (await storage.get(runKey))[runKey];
                if (!run) throw new Error("This saved run has been deleted.");
                if (name && name !== defaultRunName(run)) {
                    await storage.set({ [nameKey]: name });
                    runNames.set(id, name);
                } else {
                    await storage.remove(nameKey);
                    runNames.delete(id);
                }
                render();
                $("saved-runs-title").focus();
                alert("Run name saved.");
            });
        });
        $("delete-run").onclose = handle(async event => {
            const id = pendingDeleteId;
            pendingDeleteId = undefined;
            if (!id || event.currentTarget.returnValue !== "delete") return;
            await navigator.locks.request(prefix + id, { ifAvailable: true }, async lease => {
                if (!lease) throw new Error("Pause the run before deleting it.");
                const nameKey = namePrefix + id;
                await navigator.locks.request(nameKey, () => storage.remove([prefix + id, nameKey]));
                forgetRun(id);
                render();
                $("saved-runs-title").focus();
                alert("Saved run deleted.");
            });
        });
        $("pause").onclick = () => controller?.abort();
        setInterval(showProgress, 1000);
        showFilters();
        await keywordSkips.ready();
        render();
    }

    init().catch(error => alert(error.message));
})();
