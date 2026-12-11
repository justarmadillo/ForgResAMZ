(() => {
    const $ = id => document.getElementById(id);
    const storage = chrome.storage.local;
    const prefix = "forger.dashboard.run.";
    const filterKey = "forger.dashboard.filters";
    const lock = "forger-dashboard-scan";
    const markets = Object.fromEntries(chrome.runtime.getManifest().host_permissions
        .filter(url => url.startsWith("https://www.amazon."))
        .map(url => {
            const host = new URL(url).hostname;
            return [host, host.slice(4)];
        }));
    const us = "www.amazon.com";
    const defaults = [
        ["Fashion", "i=fashion"],
        ["$17 and up", "rh=p_36:1700-"],
        ["Sold by Amazon.com", "rh=p_6:ATVPDKIKX0DER"],
        ["Short Sleeve", "rh=p_n_g-101017421825111:215638808011"],
        ["Newest Arrivals", "s=date-desc-rank"],
    ].map(([name, code], index) => ({ id: "us-" + index, name, code, market: us }));
    let active;
    let controller;
    let job;
    const running = () => Boolean(job);
    let editing;
    let filters = [];
    const selections = new Set();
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

    function searchUrl(market, keyword, page, selected) {
        if (!Object.hasOwn(markets, market)) throw new Error("Unsupported Amazon marketplace.");
        const url = new URL("/s", "https://" + market);
        url.searchParams.set("k", keyword);
        url.searchParams.set("page", page);
        const refinements = new Set();
        for (const filter of selected) {
            const [key, value] = parseFilter(filter.code);
            if (key === "rh") {
                const group = value.split(",");
                for (const refinement of group) {
                    if (!refinement.includes(":")) throw new Error("Each Amazon refinement needs a name and value.");
                    refinements.add(refinement);
                }
            } else {
                const previous = url.searchParams.get(key);
                if (previous && previous !== value) throw new Error("Choose only one filter for " + key + ".");
                url.searchParams.set(key, value);
            }
        }
        if (refinements.size) url.searchParams.set("rh", [...refinements].join(","));
        return url;
    }

    function showFilters() {
        const market = $("market").value;
        $("choices").replaceChildren();
        $("filter-list").replaceChildren();
        for (const filter of filters) {
            if (filter.market === market) {
                const option = element("label");
                option.className = "choice";
                const check = element("input");
                check.type = "checkbox";
                check.checked = selections.has(filter.id);
                check.onchange = () => check.checked ? selections.add(filter.id) : selections.delete(filter.id);
                option.append(check, filter.name);
                $("choices").append(option);
            }
            const row = element("div");
            row.className = "entry";
            const name = element("span", filter.name + " · " + markets[filter.market] + " · " + filter.code);
            const button = element("button", "Edit");
            button.type = "button";
            button.onclick = () => {
                editing = filter.id;
                $("filter-name").value = filter.name;
                $("filter-code").value = filter.code;
                $("filter-market").value = filter.market;
                $("save-filter").textContent = "Save changes";
                $("cancel-edit").hidden = false;
                $("filter-name").focus();
            };
            row.append(name, button);
            $("filter-list").append(row);
        }
        if (!$("choices").childElementCount) $("choices").textContent = "Add filters for this marketplace in Settings.";
    }

    function resetEdit() {
        editing = undefined;
        $("filter-form").reset();
        $("filter-market").value = $("market").value;
        $("save-filter").textContent = "Add filter";
        $("cancel-edit").hidden = true;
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
            button.onclick = () => {
                active = run;
                render();
            };
            row.append(element("span", caption + " · " + new Date(run.started).toLocaleDateString() +
                " · " + (run.done ? "Finished" : "Unfinished")), button);
            $("saved").append(row);
        }
    }

    function showProgress() {
        if (!active) return;
        const run = active;
        const seconds = Math.max(0, Math.ceil((run.waitUntil - Date.now()) / 1000));
        const place = "Keyword " + (run.index + 1) + " of " + run.keywords.length +
            " · " + run.keywords[run.index] + " · page " + run.page;
        const scanning = job === "search";
        const status = run.done ? "Finished · " + run.keywords.length + " keywords" :
            (scanning ? seconds ? "Cooldown (" + seconds + " s)" : "Scanning" : "Paused") + " · " + place +
            (run.error ? " · " + run.error : "");
        if ($("progress").textContent !== status) $("progress").textContent = status;
        $("pause").hidden = !running();
        $("resume").hidden = running() || run.done;
        $("inspect").hidden = running() || run.done;
        if (!run.done) $("inspect").href = searchUrl(run.market, run.keywords[run.index], run.page, run.filters).href;
        const inspect = $("inspect-listing");
        inspect.hidden = running() || !run.detailRetry?.error;
        if (!inspect.hidden) inspect.href = new URL("/dp/" + run.detailRetry.asin + "/", "https://" + run.market).href;
        $("start").querySelector("button").disabled = running();
        const retry = run.detailRetry;
        const detailStatus = $("detail-status");
        const detailsButton = $("load-details");
        const waiting = Math.ceil((retry?.waitUntil - Date.now()) / 1000);
        let detailText = "";
        if (job === "details") {
            const countdown = waiting > 0 ? " · Cooldown (" + waiting + " s)" : "";
            detailText = "Listing details · " + detailsDone + " of " + detailsTotal + countdown;
        } else if (retry?.error) {
            detailText = "Listing details paused · " + retry.asin + " · " + retry.error;
        } else if (detailsTotal > 0) {
            detailText = detailsDone + " of " + detailsTotal + " listings checked for BSR and date added.";
        }
        if (detailStatus.textContent !== detailText) detailStatus.textContent = detailText;
        detailStatus.hidden = !detailText;
        detailsButton.disabled = running();
        detailsButton.hidden = detailsTotal > 0 && detailsDone === detailsTotal;
        detailsButton.textContent = retry?.error ? "Resume listing details" : "Load BSR and dates";
    }

    let detailsTotal = 0;
    let detailsDone = 0;

    function render() {
        $("active").hidden = !active;
        if (active) {
            const run = active;
            const products = Object.values(run.products);
            detailsTotal = products.length;
            detailsDone = products.filter(product => product.details).length;
            $("run-settings").textContent = markets[run.market] + " · Pages " + run.from + "–" + run.to +
                (run.filters.length ? " · " + run.filters.map(filter => filter.name).join(" · ") : "");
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
            const url = searchUrl(run.market, keyword, run.page, run.filters);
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
                const { asin, title, url: productUrl, purchases, image, previewImage, isAdvertising } = record;
                const product = run.products[asin] ||= { asin, title, url: productUrl, purchases, keywords: [] };
                product.image ||= image;
                product.previewImage ||= previewImage;
                product.purchases ||= purchases;
                if (!product.keywords.includes(keyword)) product.keywords.push(keyword);
                // Keep the listing if it appeared organically for any keyword.
                if (!isAdvertising || product.isAdvertising == null) product.isAdvertising = isAdvertising;
            }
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

    async function collectDetails(run, signal) {
        for (const product of Object.values(run.products)) {
            if (product.details) continue;
            const retry = run.detailRetry ||= { asin: product.asin, waitUntil: 0, failures: 0 };
            if (retry.blocked) {
                retry.blocked = false;
                retry.failures = 0;
                retry.error = "";
            }
            while (!product.details) {
                while (retry.waitUntil > Date.now()) await wait(retry.waitUntil, signal);
                signal.throwIfAborted();
                try {
                    const response = await chrome.runtime.sendMessage({ cmd: "researchProductBasics", reportErrors: true,
                        data: { asin: product.asin, origin: "https://" + run.market, rangeScan: true, includeImage: !product.image } });
                    signal.throwIfAborted();
                    if ([404, 410].includes(response?.error?.status)) {
                        product.details = {};
                    } else if (response?.result && !response?.error) {
                        const { rank, publishedDate, publishedDateInt, image } = response.result;
                        product.details = { rank, publishedDate, publishedDateInt };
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

    async function scan(run, { fresh = false, mode = "search" } = {}) {
        if (running()) return;
        await navigator.locks.request(lock, { ifAvailable: true }, async lease => {
            if (!lease) throw new Error("A keyword run is already scanning in another dashboard.");
            active = fresh ? run : (await storage.get(prefix + run.id))[prefix + run.id];
            if (!active || (mode === "search" && active.done)) return render();
            if (mode === "search" && active.blocked) {
                active.blocked = false;
                active.failures = 0;
                active.error = "";
            }
            controller = new AbortController();
            job = mode;
            render();
            try {
                await save(active);
                await (mode === "details" ? collectDetails : collect)(active, controller.signal);
            } catch (error) {
                if (!controller.signal.aborted) throw error;
            } finally {
                job = undefined;
                controller = undefined;
                render();
            }
        });
    }

    async function init() {
        for (const id of ["market", "filter-market"]) {
            for (const [host, title] of Object.entries(markets)) $(id).add(new Option(title, host));
            $(id).value = us;
        }
        const state = await storage.get(null);
        filters = state[filterKey] || defaults;
        for (const [key, run] of Object.entries(state)) if (key.startsWith(prefix)) saved.set(run.id, run);
        chrome.storage.onChanged.addListener((changes, area) => {
            if (area !== "local") return;
            if (changes[filterKey]) {
                filters = changes[filterKey].newValue || defaults;
                showFilters();
            }
            if (running()) return;
            let changed = false;
            for (const [key, change] of Object.entries(changes)) {
                if (!key.startsWith(prefix) || !change.newValue) continue;
                const run = change.newValue;
                saved.set(run.id, run);
                if (active?.id === run.id) active = run;
                changed = true;
            }
            if (changed) render();
        });
        $("market").onchange = () => { showFilters(); if (!editing) $("filter-market").value = $("market").value; };
        $("cancel-edit").onclick = resetEdit;
        $("filter-form").onsubmit = handle(async () => {
            const name = $("filter-name").value.trim();
            if (!name) throw new Error("Enter a filter name.");
            const [key, value] = parseFilter($("filter-code").value);
            const market = $("filter-market").value;
            const filter = { id: editing || crypto.randomUUID(), name, code: key + "=" + value, market };
            searchUrl(market, "preview", 1, [filter]);
            await navigator.locks.request(filterKey, async () => {
                const current = (await storage.get(filterKey))[filterKey] || defaults;
                const updated = editing ? current.map(item => item.id === editing ? filter : item) : [...current, filter];
                await storage.set({ [filterKey]: updated });
            });
            resetEdit();
            alert("Filter saved.");
        });
        $("start").onsubmit = handle(async () => {
            const keywords = [...new Set($("keywords").value.split(/\r?\n/).map(term => term.trim()).filter(Boolean))];
            if (!keywords.length) throw new Error("Enter at least one keyword.");
            const from = $("from").valueAsNumber;
            const to = $("to").valueAsNumber;
            if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 1 || to < from) {
                throw new Error("Enter a valid page range.");
            }
            const market = $("market").value;
            const chosen = filters.filter(filter => filter.market === market && selections.has(filter.id));
            searchUrl(market, keywords[0], from, chosen);
            await scan({ id: crypto.randomUUID(), started: Date.now(), keywords, market, filters: chosen,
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
