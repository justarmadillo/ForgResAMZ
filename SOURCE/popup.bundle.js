(() => {
    const savedList = document.getElementById("saved-runs");
    const savedStatus = document.getElementById("saved-status");
    const retrySaved = document.getElementById("retry-saved");
    const settingsStatus = document.getElementById("settings-status");
    const research = document.getElementById("productorResearchEnabled");
    const darkMode = document.getElementById("productorDarkMode");
    const researchKey = "productor.merch.ResearchEnabled";
    const darkModeKey = "productor.merch.DarkMode";
    const collectionDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

    function showStatus(text) {
        savedStatus.textContent = text;
        savedStatus.hidden = !text;
    }

    function makeParagraph(className, text) {
        const paragraph = document.createElement("p");
        paragraph.className = className;
        paragraph.textContent = text;
        return paragraph;
    }

    function applyTheme(dark) {
        document.documentElement.dataset.theme = dark ? "dark" : "light";
    }

    function getPreference(item) {
        return chrome.runtime.sendMessage({ cmd: "getItemCallback", item });
    }

    function connectPreference(input, item, onChange = () => {}) {
        input.addEventListener("change", async () => {
            const value = input.checked;
            settingsStatus.hidden = true;
            input.disabled = true;
            onChange(value);
            try {
                const saved = await chrome.runtime.sendMessage({ cmd: "setItemCallback", item, data: String(value) });
                if (!saved) throw new Error("Setting could not be saved");
            } catch {
                input.checked = !value;
                onChange(input.checked);
                settingsStatus.textContent = "Couldn’t save this setting. Try again.";
                settingsStatus.hidden = false;
            } finally {
                input.disabled = false;
            }
        });
    }

    async function loadPreferences() {
        try {
            const [researchValue, darkValue] = await Promise.all([getPreference(researchKey), getPreference(darkModeKey)]);
            research.checked = researchValue !== "false";
            darkMode.checked = darkValue === "true";
            applyTheme(darkMode.checked);
            research.disabled = darkMode.disabled = false;
        } catch {
            settingsStatus.textContent = "Couldn’t load settings.";
            settingsStatus.hidden = false;
        }
    }

    function makeButton(label, className = "") {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = label;
        button.className = className;
        return button;
    }

    async function actOnRun(run, operation) {
        const deleting = operation === "delete";
        const failure = deleting ? "Couldn’t delete this saved run. Try again." : "Couldn’t open this saved run. Try again.";
        const buttons = savedList.querySelectorAll("button");
        buttons.forEach(button => { button.disabled = true; });
        showStatus("");
        try {
            const response = await chrome.runtime.sendMessage({
                cmd: "productorRangeCheckpoint",
                operation,
                id: run.id,
                key: run.key,
            });
            if (response?.result !== true) {
                showStatus(response?.error || failure);
                return;
            }
            if (deleting) await loadSavedRuns("Saved run deleted.");
            else showStatus(run.finished ? "Opened saved results." : "Opened saved research.");
        } catch {
            showStatus(failure);
        } finally {
            buttons.forEach(button => { button.disabled = false; });
        }
    }

    function renderErrorLog(run) {
        const log = globalThis.productorErrorLog.create({ onDelete: deleteError });
        const count = run.errorCount ?? 0;
        const retry = makeButton("Retry loading error log", "secondary");
        retry.hidden = true;
        log.element.append(retry);
        log.reset([], { count });
        let loading = false;
        let loaded = false;

        async function deleteError({ at, entryId }) {
            const response = await chrome.runtime.sendMessage({
                cmd: "productorRangeCheckpoint",
                operation: "deleteError",
                id: run.id,
                key: run.key,
                at,
                entryId,
            });
            if (response?.result !== true) throw new Error(response?.error || "Couldn’t delete this error. Try again.");
        }

        async function load() {
            if (loading || loaded) return;
            loading = true;
            retry.hidden = true;
            log.reset([], { count, status: "Loading error log…" });
            try {
                const response = await chrome.runtime.sendMessage({
                    cmd: "productorRangeCheckpoint",
                    operation: "reportErrors",
                    id: run.id,
                    key: run.key,
                });
                if (!Array.isArray(response?.result)) throw new Error(response?.error || "Couldn’t load this error log.");
                log.reset(response.result, {
                    historyUnavailable: response.result.length === 0 && run.errorCount == null,
                });
                loaded = true;
            } catch (error) {
                log.reset([], { count, status: error?.message || "Couldn’t load this error log." });
                retry.hidden = false;
            } finally {
                loading = false;
            }
        }

        retry.addEventListener("click", () => {
            log.element.querySelector("summary").focus();
            void load();
        });
        log.element.addEventListener("toggle", () => {
            if (log.element.open) void load();
        });
        return log.element;
    }

    function renderRun(run) {
        const url = new URL(run.key);
        const term = url.searchParams.get("k") || url.searchParams.get("field-keywords") ||
            url.searchParams.get("keywords") || "Amazon search";
        const marketplace = url.hostname.replace(/^(?:www|smile)\./i, "");
        const count = run.pagesSaved ?? Math.max(0, (run.nextPage ?? run.from) - run.from);
        const total = run.to - run.from + 1;
        const pages = run.from === run.to ? "Page " + run.from : "Pages " + run.from + "–" + run.to;
        const pagesSaved = `${count} ${count === 1 ? "page" : "pages"} saved`;
        let progress = `${count} of ${total} pages saved`;
        if (run.finished) progress = `Completed · ${pagesSaved}`;
        else if (run.lastPage || count === total) progress = `${pagesSaved} · listing details pending`;
        if (run.retry?.paused) progress = `Paused · ${run.retry.context} · ${pagesSaved}`;
        else if (run.retry) progress = `${run.retry.manual ? "Paused" : "Waiting to retry"} · ${run.retry.context} · Retry ${run.retry.failures} of 2 after ${collectionDate.format(run.retry.until)}`;

        const item = document.createElement("li");
        item.className = "saved-run";
        if (run.retry?.paused) item.classList.add("forger-scan-paused");
        const information = document.createElement("div");
        const title = makeParagraph("run-title", term);
        title.title = term;
        information.append(title, makeParagraph("run-meta", marketplace + " · " + pages), makeParagraph("run-progress", progress));
        const timestamp = (run.finished ? run.finishedAt : run.startedAt) || run.updatedAt;
        const datePrefix = run.finished ? "Collected" : run.startedAt ? "Collection started" : "Last saved";
        information.append(makeParagraph("run-progress", timestamp ? `${datePrefix} ${collectionDate.format(timestamp)}` : "Collection date unavailable"));

        const actions = document.createElement("div");
        actions.className = "run-actions";
        const open = makeButton(run.finished && !run.retry ? "View results" : "Resume");
        open.addEventListener("click", () => void actOnRun(run, "open"));
        const remove = makeButton("Delete", "secondary danger");
        remove.setAttribute("aria-expanded", "false");
        actions.append(open, remove);

        const confirmation = document.createElement("div");
        confirmation.className = "run-confirmation";
        confirmation.hidden = true;
        const confirm = makeButton("Delete run", "secondary danger");
        const cancel = makeButton("Cancel", "secondary");
        confirmation.append(makeParagraph("run-meta", "Delete this saved run?"), cancel, confirm);
        remove.addEventListener("click", () => {
            confirmation.hidden = !confirmation.hidden;
            remove.setAttribute("aria-expanded", String(!confirmation.hidden));
            if (!confirmation.hidden) cancel.focus();
        });
        cancel.addEventListener("click", () => {
            confirmation.hidden = true;
            remove.setAttribute("aria-expanded", "false");
            remove.focus();
        });
        confirm.addEventListener("click", () => void actOnRun(run, "delete"));
        item.append(information, actions, renderErrorLog(run), confirmation);
        return item;
    }

    async function loadSavedRuns(message = "") {
        savedList.hidden = true;
        retrySaved.hidden = true;
        showStatus("Loading saved research…");
        try {
            const response = await chrome.runtime.sendMessage({ cmd: "productorRangeCheckpoint", operation: "list" });
            if (!Array.isArray(response?.result)) throw new Error("Saved research could not be loaded");
            if (!response.result.length) {
                const empty = "Start a Page range scan on Amazon to save your research here.";
                showStatus(message ? `${message} ${empty}` : empty);
                return;
            }
            savedList.replaceChildren(...response.result.map(renderRun));
            savedList.hidden = false;
            showStatus(message);
        } catch {
            showStatus("Couldn’t load saved research.");
            retrySaved.hidden = false;
        }
    }

    connectPreference(research, researchKey);
    connectPreference(darkMode, darkModeKey, applyTheme);
    retrySaved.addEventListener("click", () => void loadSavedRuns());
    void loadPreferences();
    void loadSavedRuns();
})();
