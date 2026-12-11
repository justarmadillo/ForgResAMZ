(() => {
    const $ = id => document.getElementById(id);
    const number = new Intl.NumberFormat();
    const currency = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
    const pageSize = 100;
    const form = $("result-filters");
    const preview = $("image-preview");
    const previewImage = $("preview-image");
    const sort = $("result-sort");
    const keyword = $("result-keyword");
    const { exclusionTerms, isExcluded } = globalThis.productorKeywordSkips;

    let active;
    let skipped = new Set();
    let page = 0;
    let filtered = [];
    let fallbackImage;

    function text(tag, value) {
        const element = document.createElement(tag);
        element.textContent = value;
        return element;
    }

    function sortedRows(rows) {
        const query = $("find-product").value.normalize("NFKC").trim().toLowerCase();
        const excludes = exclusionTerms($("exclude-words").value);
        const cutoff = Date.parse($("result-date").value + "T00:00:00") || 0;
        const minimum = $("min-bought").valueAsNumber;
        const ranked = $("hide-unranked").checked || sort.value === "rocket";
        const hideSponsored = $("hide-sponsored").checked;
        const matched = keyword.value;
        const matches = rows.filter(product => {
            if (active?.price && Number.isSafeInteger(product.priceCents)) {
                const { min, max } = active.price;
                if ((min != null && product.priceCents < min) || (max != null && product.priceCents > max)) return false;
            }
            if (ranked && !(product.details?.rank > 0)) return false;
            if (hideSponsored && product.isAdvertising === true) return false;
            if (matched && !product.keywords.includes(matched)) return false;
            if (Number.isFinite(minimum) && (product.purchases?.count == null || product.purchases.count < minimum)) return false;
            if (globalThis.productorListingBefore(product.details, cutoff)) return false;
            if (query && !product.title.normalize("NFKC").toLowerCase().includes(query) &&
                !product.brand?.normalize("NFKC").toLowerCase().includes(query) &&
                !product.asin.toLowerCase().includes(query)) return false;
            return !isExcluded(product, excludes);
        });
        const sortValue = {
            rank: product => product.details?.rank || null,
            rocket: product => product.details?.publishedDateInt || null,
            date: product => product.details?.publishedDateInt || null,
            bought: product => product.purchases?.count ?? null,
        }[sort.value];
        if (sortValue) matches.sort((left, right) => {
            const a = sortValue(left);
            const b = sortValue(right);
            if (a === b) return 0;
            if (a == null) return 1;
            if (b == null) return -1;
            return sort.value === "rank" ? a - b : b - a;
        });
        return matches;
    }

    function showPreview(product, thumbnail) {
        fallbackImage = thumbnail;
        $("preview-title").textContent = globalThis.productorSearchPage.productLabel(product);
        $("preview-error").hidden = true;
        previewImage.hidden = false;
        previewImage.alt = product.title;
        previewImage.src = globalThis.productorSearchPage.amazonImageUrl(product.previewImage) || thumbnail;
        preview.showModal();
    }

    previewImage.addEventListener("error", () => {
        if (!preview.open) return;
        if (previewImage.getAttribute("src") !== fallbackImage) previewImage.src = fallbackImage;
        else {
            previewImage.hidden = true;
            $("preview-error").hidden = false;
        }
    });
    preview.addEventListener("close", () => previewImage.removeAttribute("src"));

    function missingThumbnail() {
        const placeholder = text("span", "No image");
        placeholder.className = "product-thumb thumb-missing";
        return placeholder;
    }

    function productCell(product) {
        const cell = document.createElement("td");
        const content = document.createElement("div");
        content.className = "product-cell";
        const thumbnail = globalThis.productorSearchPage.amazonImageUrl(product.image || product.previewImage);
        if (thumbnail) {
            const trigger = document.createElement("button");
            trigger.type = "button";
            trigger.className = "product-thumb";
            trigger.setAttribute("aria-label", "Preview image for " + product.title);
            const image = document.createElement("img");
            image.alt = "";
            image.loading = "lazy";
            image.decoding = "async";
            image.addEventListener("error", () => trigger.replaceWith(missingThumbnail()), { once: true });
            image.src = thumbnail;
            trigger.append(image);
            trigger.addEventListener("click", () => showPreview(product, thumbnail));
            content.append(trigger);
        } else {
            content.append(missingThumbnail());
        }
        const label = document.createElement("div");
        const link = text("a", product.title);
        link.href = product.url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        const asin = text("span", product.asin + (product.isAdvertising === true ? " · Sponsored" : ""));
        asin.className = "product-meta";
        const brand = text("span", product.brand || (product.details?.brandChecked ? "Brand unavailable" : "Brand not collected"));
        brand.className = "product-meta";
        label.append(link, brand, asin);
        content.append(label);
        cell.append(content);
        return cell;
    }

    function showPage() {
        const pages = Math.ceil(filtered.length / pageSize);
        page = Math.max(0, Math.min(page, pages - 1));
        const rows = document.createDocumentFragment();
        for (const product of filtered.slice(page * pageSize, (page + 1) * pageSize)) {
            const row = document.createElement("tr");
            const rank = product.details?.rank;
            const price = Number.isSafeInteger(product.priceCents) ? currency.format(product.priceCents / 100) : "—";
            const bsr = detailCell(rank > 0 ? number.format(rank) : "", product.details);
            const date = detailCell(product.details?.publishedDate, product.details);
            const purchases = text("td", product.purchases?.display || "—");
            if (product.purchases?.label) purchases.title = product.purchases.label;
            row.append(productCell(product), text("td", price), bsr, date, purchases, text("td", product.keywords.join(", ")));
            rows.append(row);
        }
        $("products").replaceChildren(rows);
        $("result-pages").hidden = pages <= 1;
        $("result-prev").disabled = page === 0;
        $("result-next").disabled = page >= pages - 1;
        $("result-page").textContent = "Page " + (page + 1) + " of " + pages;
    }

    function detailCell(value, details) {
        const cell = text("td", value || (details ? "—" : "…"));
        if (!details) cell.setAttribute("aria-label", "Pending listing details");
        return cell;
    }

    function refresh() {
        const rows = active ? Object.values(active.products).filter(product => !skipped.has(product.asin)) : [];
        filtered = sortedRows(rows);
        const count = number.format(rows.length);
        $("count").textContent = !active ? "" : filtered.length === rows.length ? count :
            number.format(filtered.length) + " of " + count;
        form.hidden = $("results-actions").hidden = !rows.length;
        $("export-results").disabled = !filtered.length;
        $("empty").hidden = Boolean(filtered.length);
        $("empty").textContent = rows.length ? "No products match the result filters." :
            skipped.size ? "All collected listings were skipped by keyword." : active ?
            "No products collected yet." : "Start a run or select a saved run to see products.";
        $("results").hidden = !filtered.length;
        showPage();
    }

    function render(run, skippedAsins = new Set()) {
        skipped = skippedAsins;
        if (active?.id !== run?.id) {
            page = 0;
            keyword.replaceChildren(new Option("All keywords", ""));
            for (const term of run?.keywords || []) keyword.add(new Option(term, term));
            form.reset();
        }
        active = run;
        refresh();
    }

    function csvCell(value) {
        const str = String(value ?? "");
        const safe = typeof value === "string" && /^(?:[\t\r\n]|\s*[=+\-@])/.test(str) ? "'" + str : str;
        return '"' + safe.replaceAll('"', '""') + '"';
    }

    $("export-results").onclick = () => {
        const lines = [["Title", "Brand", "ASIN", "Amazon URL", "Price (USD)", "BSR", "Date added", "Bought in past month", "Matched keywords"]];
        for (const product of filtered) {
            const price = Number.isSafeInteger(product.priceCents) ? (product.priceCents / 100).toFixed(2) : "";
            lines.push([product.title, product.brand, product.asin, product.url, price, product.details?.rank || "",
                product.details?.publishedDate, product.purchases?.display, product.keywords.join(", ")]);
        }
        const csv = lines.map(row => row.map(csvCell).join(",")).join("\r\n");
        const address = URL.createObjectURL(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }));
        const download = document.createElement("a");
        download.href = address;
        download.download = "forger-keyword-results-" + new Date(active.started).toISOString().slice(0, 10) + ".csv";
        download.click();
        setTimeout(() => URL.revokeObjectURL(address), 1000);
    };
    function resetPage() { page = 0; refresh(); }
    form.addEventListener("submit", event => event.preventDefault());
    form.addEventListener("input", resetPage);
    form.addEventListener("reset", () => queueMicrotask(resetPage));
    $("result-prev").onclick = () => { page--; showPage(); };
    $("result-next").onclick = () => { page++; showPage(); };

    globalThis.productorDashboardResults = { render };
})();
