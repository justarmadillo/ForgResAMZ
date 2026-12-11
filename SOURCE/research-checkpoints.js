(() => {
    const command = "productorRangeCheckpoint";
    const popupUrl = chrome.runtime.getURL("popup.html");
    const researchEnabledKey = "productor.merch.ResearchEnabled";
    const tracking = ["page", "ref", "ref_", "qid", "sr", "sprefix", "crid", "dib", "dib_tag"];
    const resumeExpiry = 10 * 60 * 1000;
    const consuming = new Set();
    let connection;

    function searchKey(address) {
        if (!address) return;
        const url = new URL(address);
        if (url.protocol !== "https:" || !/^(?:www|smile)\.amazon\.(?:com|de|co\.uk|fr|it|es|ca|co\.jp|com\.au|com\.br|com\.mx|cn|in|nl)$/.test(url.hostname)) return;
        for (const parameter of tracking) url.searchParams.delete(parameter);
        url.searchParams.sort();
        url.hash = "";
        return url.href;
    }

    function database() {
        if (!connection) {
            connection = new Promise((resolve, reject) => {
                const request = indexedDB.open("productor-page-range", 2);
                request.onupgradeneeded = ({ oldVersion }) => {
                    const db = request.result;
                    if (oldVersion === 0) {
                        db.createObjectStore("runs", { keyPath: "key" });
                        db.createObjectStore("pages", { keyPath: ["key", "number"] });
                        db.createObjectStore("listings", { keyPath: ["key", "asin"] });
                    }
                    db.createObjectStore("errors", { keyPath: ["key", "at", "entryId"] });
                };
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(request.error);
            }).catch(error => {
                connection = undefined;
                throw error;
            });
        }
        return connection;
    }

    function resultOf(request) {
        return new Promise((resolve, reject) => {
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
    }

    function resumeKey(tabId) {
        return `productorRangeResume:${tabId}`;
    }

    async function consumeResume(tabId, key, id) {
        if (tabId == null || consuming.has(tabId)) return { result: false };
        consuming.add(tabId);
        try {
            const storageKey = resumeKey(tabId);
            const { [storageKey]: request } = await chrome.storage.session.get(storageKey);
            if (!request) return { result: false };
            const expired = request.expiresAt <= Date.now();
            if (expired || request.key === key) await chrome.storage.session.remove(storageKey);
            return { result: !expired && request.key === key && request.id === id };
        } finally {
            consuming.delete(tabId);
        }
    }

    async function handlePopup(message) {
        const { operation, key, id } = message;
        if (["delete", "reportErrors", "deleteError"].includes(operation)) {
            if (typeof key !== "string" || typeof id !== "string" || searchKey(key) !== key) return { error: "Invalid saved run." };
            const response = await handle(key, { ...message, operation: operation === "delete" ? "clear" : operation });
            if (response.stale) return { error: "This saved run changed. Reopen the popup to refresh the list." };
            return operation === "delete" ? { result: true } : response;
        }
        const db = await database();
        const runs = db.transaction("runs").objectStore("runs");
        if (operation === "list") {
            const saved = await resultOf(runs.getAll());
            return { result: saved.map(({ id, key, from, to, nextPage, lastPage, finished, startedAt, finishedAt, updatedAt, errorCount, retry }) => ({
                id, key, from, to, nextPage, lastPage, finished, startedAt, finishedAt, updatedAt, errorCount, retry, pagesSaved: nextPage - from,
            })).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)) };
        }

        const run = await resultOf(runs.get(key));
        if (!run || run.id !== id || searchKey(run.key) !== run.key) {
            return { error: "This saved scan changed. Reopen the popup to refresh the list." };
        }
        const { [researchEnabledKey]: enabled } = await chrome.storage.local.get(researchEnabledKey);
        if (String(enabled) === "false") return { error: "Enable research on Amazon pages in Settings to open this scan." };
        if (run.finished && !run.retry) {
            await chrome.tabs.create({ url: run.key });
            return { result: true };
        }

        // Arm the new tab before navigation so fast page loads can see the request.
        const tab = await chrome.tabs.create({ url: "about:blank", active: false });
        const storageKey = resumeKey(tab.id);
        try {
            await chrome.storage.session.set({ [storageKey]: { key: run.key, id, expiresAt: Date.now() + resumeExpiry } });
            await chrome.tabs.update(tab.id, { url: run.key, active: true });
        } catch (error) {
            await Promise.allSettled([chrome.storage.session.remove(storageKey), chrome.tabs.remove(tab.id)]);
            throw error;
        }
        return { result: true };
    }

    function savePage(pages, run, { number, records, fingerprint, last }) {
        pages.put({ key: run.key, number, records, fingerprint });
        run.nextPage += 1;
        run.updatedAt = Date.now();
        if (last) run.lastPage = number;
    }

    async function alertPaused(id, message) {
        let played = false;
        try {
            if (!(await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] })).length) {
                await chrome.offscreen.createDocument({ url: "offscreen.html", reasons: ["DOM_PARSER", "AUDIO_PLAYBACK"],
                    justification: "Parse product pages and play scan pause alerts" }).catch(error => {
                    if (!/single offscreen|already exists/i.test(error.message)) throw error;
                });
            }
            played = await chrome.runtime.sendMessage({ cmd: "forgerPlayPauseSound" }) === true;
        } catch { /* Use the system notification sound when audio is unavailable. */ }
        await chrome.notifications.create("forger-pause-" + id, { type: "basic", title: "Forger scan paused",
            message, iconUrl: chrome.runtime.getURL("assets/icons/icon128.png"), silent: played });
    }

    async function handle(key, message, tabId) {
        const db = await database();
        const { operation, id, lease } = message;
        const readOnly = ["read", "pages", "listings", "reportErrors"].includes(operation);
        const transaction = db.transaction(["runs", "pages", "listings", "errors"], readOnly ? "readonly" : "readwrite",
            readOnly ? {} : { durability: "strict" });
        const committed = new Promise((resolve, reject) => {
            transaction.oncomplete = resolve;
            transaction.onabort = () => reject(transaction.error || new Error("Checkpoint write aborted"));
        });
        // A failed request can reject before the transaction's abort event arrives.
        committed.catch(() => {});
        const runs = transaction.objectStore("runs");
        const pages = transaction.objectStore("pages");
        const listings = transaction.objectStore("listings");
        const errors = transaction.objectStore("errors");
        const rows = IDBKeyRange.bound([key], [key, []]);
        const run = await resultOf(runs.get(key));
        const targetChanged = message.expectedTo !== undefined && run?.to !== message.expectedTo;
        let result;
        let alert;

        if (operation === "read") {
            result = run && { ...run, activeInTab: !run.finished && tabId != null && run.activeTab === tabId,
                autoRetry: Boolean(run.retry && !run.retry.paused && !run.retry.manual &&
                tabId != null && tabId === run.retry.tabId) };
        } else if (operation === "start" && !targetChanged && (!message.expectedLease || run?.lease === message.expectedLease) &&
            (run?.id ?? null) === (message.expectedId ?? null)) {
            pages.delete(rows);
            listings.delete(rows);
            errors.delete(rows);
            const { from, to, keys, forceFresh, exclusionText = "", excludeNoBsr, randomCooldowns,
                skipSponsored = false, dateCutoff = "", resultsDateCutoff = "" } = message.plan;
            const startedAt = Date.now();
            result = { key, id, lease, activeTab: tabId, from, to, keys, forceFresh, exclusionText, randomCooldowns: randomCooldowns === true,
                skipSponsored, dateCutoff, resultsDateCutoff, excludeNoBsr: excludeNoBsr === true, nextPage: from, finished: false, startedAt, updatedAt: startedAt, errorCount: 0 };
            if (message.firstPage?.number === from) savePage(pages, result, message.firstPage);
            runs.put(result);
        } else if (run?.id !== id || !run) {
            return { stale: true };
        } else if (operation === "clear") {
            pages.delete(rows);
            listings.delete(rows);
            errors.delete(rows);
            runs.delete(key);
        } else if (operation === "reportErrors") {
            result = (await resultOf(errors.getAll(rows))).map(({ at, entryId, stage, context, message, stack }) => ({
                at, entryId, stage, context, message, stack,
            }));
        } else if (operation === "deleteError") {
            const { at, entryId } = message;
            if (!Number.isFinite(at) || typeof entryId !== "string" || !entryId) return { result: false };
            const errorKey = [key, at, entryId];
            if (await resultOf(errors.getKey(errorKey))) {
                errors.delete(errorKey);
                run.errorCount = Math.max(0, (run.errorCount || 0) - 1);
                runs.put(run);
            }
            result = true;
        } else if (operation === "exclusions" && typeof message.text === "string") {
            run.exclusionText = message.text;
            runs.put(run);
        } else if (operation === "resultFilters") {
            const { excludeNoBsr, resultsDateCutoff } = message;
            if (typeof excludeNoBsr === "boolean") run.excludeNoBsr = excludeNoBsr;
            if (typeof resultsDateCutoff === "string") run.resultsDateCutoff = resultsDateCutoff;
            runs.put(run);
        } else if (operation === "extend") {
            const { from, previousTo, to, keys, randomCooldowns } = message;
            if (!run.finished || run.lastPage || run.from !== from || run.to !== previousTo ||
                !Number.isSafeInteger(previousTo) || !Number.isSafeInteger(to) || to <= previousTo || run.nextPage !== previousTo + 1 ||
                typeof lease !== "string" || !lease || lease === run.lease || !Array.isArray(keys) || !Array.isArray(run.keys) ||
                keys.length !== run.keys.length || !run.keys.every((key, index) => key === keys[index])) return { stale: true };
            Object.assign(run, { to, lease, activeTab: tabId, completedThrough: previousTo, finished: false, updatedAt: Date.now() });
            delete run.finishedAt;
            if (typeof randomCooldowns === "boolean") run.randomCooldowns = randomCooldowns;
            runs.put(run);
            result = run;
        } else if (operation === "claim" || operation === "claimRefresh") {
            if (targetChanged || (message.expectedLease && run.lease !== message.expectedLease)) return { stale: true };
            if (!run.finished || operation === "claimRefresh") {
                run.lease = lease;
                run.activeTab = tabId;
                if (run.retry) {
                    run.retry.tabId = tabId;
                    run.retry.manual = false;
                }
                if (typeof message.randomCooldowns === "boolean") run.randomCooldowns = message.randomCooldowns;
                run.updatedAt = Date.now();
                runs.put(run);
            }
            result = run;
        } else if (operation === "pages") {
            const range = IDBKeyRange.bound([key, message.from], [key, message.to]);
            result = await resultOf(pages.getAll(range));
        } else if (operation === "listings") {
            const range = IDBKeyRange.bound([key, message.after || ""], [key, []], true);
            result = await resultOf(listings.getAll(range, 250));
        } else if (run.lease !== lease) {
            return { stale: true };
        } else if (operation === "retryState") {
            const retry = message.retry;
            if (retry && (!["page", "listing", "refresh", "navigation"].includes(retry.kind) || typeof retry.context !== "string" ||
                !Number.isInteger(retry.failures) || retry.failures < 1 || retry.failures > 3 ||
                !Number.isFinite(retry.until) || (run.finished && retry.kind !== "refresh"))) return { stale: true };
            if (retry?.paused && !run.retry?.paused) {
                const entry = message.entry;
                if (!entry || entry.stage !== "Paused" || typeof entry.message !== "string") return { stale: true };
                errors.add({ ...entry, key });
                run.errorCount = (run.errorCount || 0) + 1;
                alert = retry.context + ": " + entry.message;
            }
            run.retry = retry ? { ...retry, tabId } : undefined;
            if (retry?.paused) delete run.activeTab;
            runs.put(run);
        } else if (operation === "suspendRetry") {
            delete run.activeTab;
            if (run.retry) run.retry.manual = true;
            runs.put(run);
        } else if (operation === "extendActive") {
            const { previousTo, to } = message;
            if (run.lastPage) return { result: { error: "lastPage", to: run.to, lastPage: run.lastPage } };
            if (run.finished) return { result: { error: "finished", to: run.to } };
            if (run.to !== previousTo || !Number.isSafeInteger(previousTo) || !Number.isSafeInteger(to) || to <= previousTo) {
                return { result: { error: "invalidTarget", to: run.to } };
            }
            run.to = to;
            run.updatedAt = Date.now();
            runs.put(run);
            result = run;
        } else if (operation === "recordError") {
            const { at, entryId, stage, context, message: description, stack } = message.entry || {};
            if (!Number.isFinite(at) || typeof stage !== "string" || typeof description !== "string") return { stale: true };
            result = typeof entryId === "string" && entryId.length === 36 ? entryId : crypto.randomUUID();
            errors.add({ key, at, entryId: result, stage: stage.slice(0, 100),
                context: typeof context === "string" ? context.slice(0, 300) : undefined,
                message: description.slice(0, 2000), stack: typeof stack === "string" ? stack.slice(0, 8000) : undefined });
            run.errorCount = (run.errorCount || 0) + 1;
            runs.put(run);
        } else if (operation === "page" && run.nextPage === message.number) {
            if (run.retry?.kind === "page" && run.retry.item === message.number) delete run.retry;
            savePage(pages, run, message);
            runs.put(run);
        } else if (operation === "listing") {
            listings.put({ key, asin: message.asin, data: message.data });
            if (run.retry?.kind === "listing" && run.retry.item === message.asin) {
                delete run.retry;
                runs.put(run);
            }
        } else if (operation === "metrics" && ["history", "estimates"].includes(message.type)) {
            await Promise.all(Object.entries(message.data).map(async ([asin, data]) => {
                const listing = await resultOf(listings.get([key, asin]));
                if (listing) listings.put({ ...listing, [message.type]: data });
            }));
        } else if (operation === "finish") {
            if (targetChanged) return { stale: true };
            run.finished = true;
            delete run.activeTab;
            run.summary = message.summary;
            run.finishedAt = run.updatedAt = Date.now();
            runs.put(run);
            result = run.finishedAt;
        } else {
            return { stale: true };
        }
        await committed;
        if (alert) await alertPaused(id, alert).catch(() => {});
        return { result };
    }

    chrome.runtime.onMessage.addListener((message, sender, reply) => {
        if (message?.cmd !== command) return false;
        const { operation } = message;
        if (["list", "open", "delete"].includes(operation) ||
            (["reportErrors", "deleteError"].includes(operation) && sender.url === popupUrl)) {
            if (sender.id !== chrome.runtime.id || sender.url !== popupUrl) return false;
            const errors = {
                list: "Saved progress could not be loaded. Try reopening the popup.",
                open: "This Amazon search could not be opened. Try again.",
                delete: "This saved run could not be deleted. Try again.",
                reportErrors: "The error log could not be loaded. Try again.",
                deleteError: "Couldn’t delete this error. Try again.",
            };
            handlePopup(message).then(reply, () => reply({ error: errors[operation] }));
            return true;
        }
        if (sender.frameId !== 0) return false;
        const key = searchKey(sender.url);
        if (!key) return false;
        if (operation === "pauseAlert" && message.entry?.stage === "Paused") {
            alertPaused(message.entry.entryId, String(message.entry.context).slice(0, 150)).then(() => reply({}), () => reply({}));
            return true;
        }
        const request = operation === "consumeResume" ? consumeResume(sender.tab?.id, key, message.id) : handle(key, message, sender.tab?.id);
        request.then(reply, error => reply({ unavailable: true,
            error: { message: error?.message || String(error), stack: error?.stack } }));
        return true;
    });

    chrome.tabs.onRemoved.addListener(tabId => {
        chrome.storage.session.remove(resumeKey(tabId)).catch(() => {});
    });
})();
