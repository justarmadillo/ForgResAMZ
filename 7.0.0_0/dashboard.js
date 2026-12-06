(() => {
    const $ = id => document.getElementById(id);
    const storage = chrome.storage.local;
    const prefix = "forger.dashboard.run.";
    const filterKey = "forger.dashboard.filters";
    const keywordListKey = "forger.dashboard.keyword-lists";
    const lock = "forger-dashboard-scan";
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
    const running = () => Boolean(job);
    let editing;
    let filters = [];
    let keywordLists = [];
    const selections = new Set(defaults.map(filter => filter.id));
    const saved = new Map();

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

        function syncSliders(resize) {
            if (resize) {
                const highest = Math.max(min.valueAsNumber || 0, max.valueAsNumber || 0);
                minSlider.max = maxSlider.max = Math.max(100, Math.ceil(highest / 50) * 50);
            }
            const ceiling = Number(maxSlider.max);
            minSlider.value = min.value || 0;
            maxSlider.value = max.value || ceiling;
            const low = 100 * minSlider.valueAsNumber / ceiling;
            const high = 100 * maxSlider.valueAsNumber / ceiling;
            controls.style.setProperty("--low", Math.min(low, high) + "%");
            controls.style.setProperty("--high", Math.max(low, high) + "%");
            minSlider.style.zIndex = low > 50 ? "2" : "";
            minSlider.setAttribute("aria-valuetext", min.value ? formatter.format(min.valueAsNumber) : "No minimum");
            maxSlider.setAttribute("aria-valuetext", max.value ? formatter.format(max.valueAsNumber) : "No maximum");
        }

        function syncEnabled() {
            controls.hidden = !enabled.checked;
            for (const field of [min, max, minSlider, maxSlider]) field.disabled = !enabled.checked;
        }

        minSlider.oninput = () => {
            const limit = max.validity.valid && max.value ? max.valueAsNumber : Infinity;
            min.value = Math.min(minSlider.valueAsNumber, limit).toFixed(2);
            syncSliders();
        };
        maxSlider.oninput = () => {
            max.value = Math.max(maxSlider.valueAsNumber, min.valueAsNumber || 0).toFixed(2);
            syncSliders();
        };
        for (const field of [min, max]) {
            field.oninput = () => syncSliders(true);
            field.onchange = () => {
                if (field.value && field.validity.valid) field.value = field.valueAsNumber.toFixed(2);
                syncSliders(true);
            };
        }
        enabled.onchange = syncEnabled;
        syncSliders(true);
        syncEnabled();
    }

    function readPrice() {
        if (!$("price-enabled").checked) return;
        const min = $("price-min");
        const max = $("price-max");
        if (!min.value && !max.value) return;
        if (!min.validity.valid || !max.validity.valid) throw new Error("Enter prices in dollars and cents.");
        const lower = min.value ? Math.round(min.valueAsNumber * 100) : null;
        const upper = max.value ? Math.round(max.valueAsNumber * 100) : null;
        if ((lower !== null && !Number.isSafeInteger(lower)) || (upper !== null && !Number.isSafeInteger(upper))) {
            throw new Error("Enter a smaller price.");
        }
        if (lower !== null && upper !== null && lower > upper) {
            throw new Error("The minimum price must be at or below the maximum price.");
        }
        return { min: lower, max: upper };
    }

    function showSaved() {
        $("saved").replaceChildren();
        const runs = [...saved.values()].sort((a, b) => b.started - a.started);
        if (!runs.length) $("saved").textContent = "No saved keyword runs.";
        for (const run of runs) {
            const row = element("div");
            row.className = "entry";
            const caption = run.keywords[0] + (run.keywords.length > 1 ? " +" + (run.keywords.length - 1) : "");
            const button = element("button", "Open");
            button.type = "button";
            button.disabled = running() || active?.id === run.id;
            button.onclick = handle(async () => {
                active = run;
                render();
                if (run.done && !run.detailsPaused && !run.detailRetry?.blocked &&
                    Object.values(run.products).some(listingNeedsDetails)) {
                    await scan(run, { mode: "details", automatic: true });
                }
            });
            row.append(element("span", caption + " · " + new Date(run.started).toLocaleDateString() +
                " · " + (run.done ? Object.values(run.products).some(listingNeedsDetails) ? "Details pending" : "Finished" : "Unfinished")), button);
            $("saved").append(row);
        }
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
        if (retry?.asin && (job === "details" || retry.error)) detailText += " · " + retry.asin;
        if (job === "details" && waiting > 0) detailText += " · Next request in " + waiting + " s";
        if (retry?.error) detailText += " · " + retry.error;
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
        if (active) {
            const run = active;
            const products = Object.values(run.products);
            detailsTotal = products.length;
            detailsDone = products.filter(product => !listingNeedsDetails(product)).length;
            $("run-settings").textContent = [markets[run.market], "Pages " + run.from + "–" + run.to,
                ...describePrice(run.price), ...run.filters.map(filter => filter.name)].join(" · ");
            $("queue").replaceChildren(...run.keywords.map((term, index) => element("li", term + " · " +
                (index < run.index ? run.empty.includes(index) ? "No results" : "Finished" :
                    index === run.index ? "Page " + run.page : "Waiting"))));
            showProgress();
        }
        globalThis.productorDashboardResults.render(active);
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

    function listingNeedsDetails(product) {
        return !product.details || listingNeedsPrice(product);
    }

    function requestListingDetails(product, signal) {
        signal.throwIfAborted();
        return new Promise((resolve, reject) => {
            const abort = () => reject(signal.reason);
            signal.addEventListener("abort", abort, { once: true });
            chrome.runtime.sendMessage({ cmd: "researchProductBasics", reportErrors: true, data: {
                asin: product.asin, rangeScan: true,
                includeImage: !product.image, includePrice: listingNeedsPrice(product),
            } }).then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
        });
    }

    async function collectDetails(run, signal) {
        const retrying = run.products[run.detailRetry?.asin];
        const products = Object.values(run.products);
        if (retrying) {
            products.splice(products.indexOf(retrying), 1);
            products.unshift(retrying);
        }
        for (const product of products) {
            if (!listingNeedsDetails(product)) continue;
            const retry = run.detailRetry?.asin === product.asin ? run.detailRetry :
                (run.detailRetry = { asin: product.asin, waitUntil: 0, failures: 0 });
            if (retry.blocked) {
                retry.blocked = false;
                retry.failures = 0;
                retry.error = "";
            }
            while (listingNeedsDetails(product)) {
                while (retry.waitUntil > Date.now()) await wait(retry.waitUntil, signal);
                signal.throwIfAborted();
                try {
                    const response = await requestListingDetails(product, signal);
                    signal.throwIfAborted();
                    if ([404, 410].includes(response?.error?.status)) {
                        product.details = { ...product.details, priceChecked: true };
                    } else if (response?.result && !response?.error) {
                        const { rank, publishedDate, publishedDateInt, image, priceCents } = response.result;
                        const previous = product.details;
                        product.details = {
                            rank: rank || previous?.rank,
                            publishedDate: publishedDate || previous?.publishedDate,
                            publishedDateInt: publishedDateInt || previous?.publishedDateInt,
                            priceChecked: true,
                        };
                        if (Number.isSafeInteger(priceCents)) product.priceCents ??= priceCents;
                        product.image ||= globalThis.productorSearchPage.amazonImageUrl(image);
                    } else {
                        throw Object.assign(new Error(response?.error?.message || "Listing details could not be loaded."),
                            { status: response?.error?.status, retryAfter: response?.error?.retryAfter });
                    }
                } catch (error) {
                    signal.throwIfAborted();
                    applyRetry(retry, error);
                    await save(run);
                    render();
                    if (retry.blocked) return;
                }
            }
            delete run.detailRetry;
            await save(run);
            render();
        }
    }

    function applyRetry(state, error) {
        state.failures++;
        state.error = error.message;
        const permanent = error.status >= 400 && error.status < 500 && ![408, 425, 429].includes(error.status);
        state.blocked = permanent || /captcha|verification/i.test(error.message) || state.failures >= 3;
        state.waitUntil = state.blocked ? 0 : Math.max(Date.now() + 8 * 60_000, error.retryAfter || 0);
    }

    async function scan(run, { fresh = false, mode = "search", automatic = false } = {}) {
        if (running()) return;
        await navigator.locks.request(lock, { ifAvailable: true }, async lease => {
            if (!lease) {
                if (automatic) return;
                throw new Error("A keyword run is already scanning in another dashboard.");
            }
            const stored = fresh ? run : (await storage.get(prefix + run.id))[prefix + run.id];
            if (automatic && (!stored?.done || stored.detailsPaused || stored.detailRetry?.blocked)) return;
            active = stored;
            if (!active || (mode === "search" && active.done)) return render();
            if (mode === "details" && !Object.values(active.products).some(listingNeedsDetails)) return render();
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
                    await collectDetails(active, signal);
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
        });
    }

    async function init() {
        const state = await storage.get(null);
        useFilters(state[filterKey]);
        keywordLists = state[keywordListKey] || [];
        for (const [key, run] of Object.entries(state)) {
            if (key.startsWith(prefix) && run?.market === us) saved.set(run.id, run);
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
            if (running()) return;
            let changed = false;
            for (const [key, change] of Object.entries(changes)) {
                if (!key.startsWith(prefix) || change.newValue?.market !== us) continue;
                const run = change.newValue;
                saved.set(run.id, run);
                if (active?.id === run.id) active = run;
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
        $("start").onsubmit = handle(async () => {
            const keywords = readKeywords();
            if (!keywords.length) throw new Error("Enter at least one keyword.");
            const from = $("from").valueAsNumber;
            const to = $("to").valueAsNumber;
            if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 1 || to < from) {
                throw new Error("Enter a valid page range.");
            }
            const chosen = filters.filter(filter => selections.has(filter.id));
            const price = readPrice();
            searchUrl(us, keywords[0], from, chosen, price);
            await scan({ id: crypto.randomUUID(), started: Date.now(), keywords, market: us, filters: chosen, price,
                from, to, page: from, index: 0, products: {}, empty: [], fingerprints: [], waitUntil: 0,
                failures: 0, spacing: $("spacing").checked, done: false, blocked: false }, { fresh: true });
        });
        $("resume").onclick = handle(() => scan(active));
        $("load-details").onclick = handle(() => scan(active, { mode: "details" }));
        $("pause").onclick = () => controller?.abort();
        setInterval(showProgress, 1000);
        showFilters();
        render();
    }

    init().catch(error => alert(error.message));
})();
