(() => {
    const timestamp = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });

    function element(tag, className, text = "") {
        const node = document.createElement(tag);
        node.className = className;
        node.textContent = text;
        return node;
    }

    function renderEntry(entry) {
        const row = element("li", "productor-error-log-entry");
        if (entry.stage === "Paused") row.classList.add("forger-scan-paused");
        const date = new Date(entry.at);
        const time = element("time", "");
        if (Number.isFinite(date.getTime())) {
            time.dateTime = date.toISOString();
            time.textContent = timestamp.format(date);
        }
        const context = [entry.stage, entry.context].filter(Boolean).join(" · ");
        const meta = element("p", "productor-error-log-meta");
        if (time.textContent) meta.append(time, context ? " · " : "");
        meta.append(context);
        const message = element("p", "productor-error-log-message", entry.message);
        row.append(meta, message);
        if (entry.stack) {
            const stack = element("details", "productor-error-log-stack");
            stack.append(element("summary", "", "Technical details"), element("pre", "", entry.stack));
            row.append(stack);
        }
        return row;
    }

    function entry(stage, error, context) {
        const message = error?.message ?? error;
        return {
            at: Date.now(),
            entryId: crypto.randomUUID(),
            stage,
            context,
            message: typeof message === "string" && message.trim() ? message : "Unknown error",
            stack: typeof error?.stack === "string" ? error.stack : undefined,
        };
    }

    function create({ onDelete } = {}) {
        const details = element("details", "productor-error-log");
        const summary = element("summary", "");
        const statusLine = element("p", "productor-error-log-status");
        statusLine.setAttribute("role", "status");
        const list = element("ol", "productor-error-log-entries");
        details.append(summary, statusLine, list);
        let count = 0;
        let historyUnavailable = false;
        let status = "";
        let rows = new Map();

        function updateSummary() {
            summary.textContent = `Error log (${count})`;
        }

        function setStatus(text = "") {
            status = text;
            statusLine.textContent = status || (historyUnavailable ? "Error history unavailable for this run." : "No errors recorded.");
            statusLine.hidden = !status && !historyUnavailable && Boolean(rows.size);
        }

        function createRow(entry) {
            const row = renderEntry(entry);
            const remove = element("button", "productor-error-log-delete", "Delete error");
            remove.type = "button";
            const failure = element("p", "productor-error-log-delete-status");
            failure.setAttribute("role", "alert");
            failure.hidden = true;
            row.append(remove, failure);
            remove.addEventListener("click", async () => {
                const hadFocus = document.activeElement === remove;
                const shouldRestoreFocus = () => hadFocus && (document.activeElement === remove || document.activeElement === document.body);
                remove.disabled = true;
                failure.hidden = true;
                try {
                    await onDelete?.(entry);
                } catch (error) {
                    failure.textContent = error?.message || "Couldn’t delete this error. Try again.";
                    failure.hidden = false;
                    remove.disabled = false;
                    if (shouldRestoreFocus()) remove.focus();
                    return;
                }
                if (rows.get(entry.entryId) !== row) return;
                const restoreFocus = shouldRestoreFocus();
                const neighbor = row.nextElementSibling || row.previousElementSibling;
                rows.delete(entry.entryId);
                row.remove();
                count -= 1;
                updateSummary();
                list.hidden = !rows.size;
                setStatus(status);
                if (restoreFocus) (neighbor?.querySelector(".productor-error-log-delete:not(:disabled)") || summary).focus();
            });
            return row;
        }

        function reset(entries = [], options = {}) {
            const { count: total = entries.length, status: text } = options;
            count = total;
            historyUnavailable = Boolean(options.historyUnavailable);
            rows = new Map(entries.map(entry => [entry.entryId, rows.get(entry.entryId) || createRow(entry)]));
            list.replaceChildren(...rows.values());
            list.hidden = !rows.size;
            updateSummary();
            setStatus(text);
        }

        function append(entry) {
            count += 1;
            updateSummary();
            const row = createRow(entry);
            rows.set(entry.entryId, row);
            list.append(row);
            list.hidden = false;
            historyUnavailable = false;
            setStatus(status);
        }

        reset();
        return { element: details, reset, append, setStatus };
    }

    globalThis.productorErrorLog = { create, entry };
})();
