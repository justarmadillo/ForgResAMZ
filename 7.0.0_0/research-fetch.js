globalThis.productorListingBefore = function (listing, cutoffTime) {
    const date = listing?.publishedDateInt;
    return date > 0 && date < cutoffTime;
};

globalThis.productorBrandName = function (value) {
    if (typeof value !== "string") return "";
    return value.replace(/\s+/g, " ").trim()
        .replace(/^(?:Brand|Marke|Marca|Marque|Merk|ブランド)\s*[:：]\s*/i, "")
        .replace(/^Visit the (.+) Store$/i, "$1")
        .replace(/^Besuche den (.+)-Store$/i, "$1")
        .trim();
};

globalThis.productorListingBrand = function (find) {
    const name = find("#productOverview .po-brand .po-break-word, #productOverview .po-brand .a-span9").first().text().trim() ||
        find("#bylineInfo:not(:has(.author))").first().text().trim() || find("#brand").first().text().trim() ||
        find("#brand img").first().attr("alt");
    return globalThis.productorBrandName(name);
};

globalThis.productorUSDPriceCents = function (text) {
    const amount = text?.trim().match(/^(?:US\s*\$|USD|\$)\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/i);
    if (!amount) return null;
    const cents = Number(amount[1].replaceAll(",", "")) * 100 + Number((amount[2] || "").padEnd(2, "0"));
    return Number.isSafeInteger(cents) ? cents : null;
};

globalThis.productorIsCurrentOffer = function (node) {
    for (let current = node; current; current = current.parentElement || current.parent) {
        const attribute = name => current.getAttribute?.(name) ?? current.attribs?.[name] ?? "";
        if (/(?:^|\s)a-text-price(?:\s|$)/.test(attribute("class")) || attribute("data-a-strike") === "true" ||
            /installment|payment[-_ ]?plan|monthly[-_ ]?payment|financing/i.test(
                [attribute("class"), attribute("id"), attribute("data-cy")].join(" "))) return false;
        const next = current.nextElementSibling || current.nextSibling || current.next;
        const label = next?.textContent ?? next?.data ?? next?.children?.[0]?.data ?? "";
        if (/^\s*(?:\/|per\s+)\s*(?:month|mo\b)/i.test(label)) return false;
    }
    return true;
};

globalThis.productorListingPriceCents = function (find) {
    const offer = '.a-price:not(.a-text-price):not([data-a-strike="true"]) .a-offscreen';
    for (const selector of [
        '.priceToPay:not([data-a-strike="true"]) .a-offscreen',
        '#corePrice_feature_div ' + offer,
        '#corePriceDisplay_desktop_feature_div ' + offer,
        '#corePriceDisplay_mobile_feature_div ' + offer,
        '#priceblock_dealprice', '#priceblock_saleprice', '#priceblock_ourprice', '#price_inside_buybox', '#newBuyBoxPrice',
    ]) {
        for (const node of find(selector).toArray()) {
            if (!globalThis.productorIsCurrentOffer(node)) continue;
            const cents = globalThis.productorUSDPriceCents(find(node).text());
            if (cents !== null) return cents;
        }
    }
    return null;
};

// Page-range scans own their retry budget. Each call makes one request.
globalThis.productorRangeFetch = async function (url, options) {
    const response = await fetch(url, options);
    const html = await response.text();
    if (/<form\b[^>]*action=["'][^"']*\/errors\/validateCaptcha|id=["']captchacharacters["']/i.test(html) ||
        /\/ap\/(?:signin|cvf)(?:\/|\?|$)/.test(response.url)) {
        throw Object.assign(new Error("Amazon requires verification"), { status: 403 });
    }
    if (!response.ok) {
        const error = new Error(`Amazon returned HTTP ${response.status}`);
        error.status = response.status;
        const delay = response.headers.get("Retry-After");
        if (delay) {
            const until = /^\d+$/.test(delay) ? Date.now() + Number(delay) * 1000 : Date.parse(delay);
            if (Number.isFinite(until)) error.retryAfter = until;
        }
        throw error;
    }
    if (!html.trim() || /(?:alt|title)=["'][^"']*dogs of amazon|<title>\s*(?:sorry!|service unavailable)|<img\b[^>]*src=["'][^"']*\/error\//i.test(html)) {
        throw new Error("Amazon returned an error page");
    }
    return html;
};
