globalThis.productorListingBefore = function (listing, cutoffTime) {
    const date = listing?.publishedDateInt;
    return date > 0 && date < cutoffTime;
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
