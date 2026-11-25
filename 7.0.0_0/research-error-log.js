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
            stage,
            context,
            message: typeof message === "string" && message.trim() ? message : "Unknown error",
            stack: typeof error?.stack === "string" ? error.stack : undefined,
        };
    }

    function create() {
        const details = element("details", "productor-error-log");
        const summary = element("summary", "");
        const statusLine = element("p", "productor-error-log-status");
        statusLine.setAttribute("role", "status");
        const list = element("ol", "productor-error-log-entries");
        details.append(summary, statusLine, list);
        let count = 0;
        let explicitStatus = false;

        function updateSummary() {
            summary.textContent = `Error log (${count})`;
        }

        function reset(entries = [], { historyUnavailable = false, count: total = entries.length, status = "" } = {}) {
            count = total;
            explicitStatus = Boolean(status);
            updateSummary();
            list.replaceChildren(...entries.map(renderEntry));
            list.hidden = !entries.length;
            statusLine.textContent = status || (historyUnavailable ? "Error history unavailable for this run." : "No errors recorded.");
            statusLine.hidden = !status && !historyUnavailable && Boolean(entries.length);
        }

        function append(entry) {
            count += 1;
            updateSummary();
            list.append(renderEntry(entry));
            list.hidden = false;
            statusLine.hidden = !explicitStatus;
        }

        reset();
        return { element: details, reset, append };
    }

    globalThis.productorErrorLog = { create, entry };
})();
