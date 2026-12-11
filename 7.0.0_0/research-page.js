(() => {
    const cardSelector = '.s-result-item[data-asin][data-component-type="s-search-result"], .s-result-item[data-asin].s-result-card-for-container';
    const titleHeading = 'h2:not(.s-line-clamp-1, [data-cy="brand-recipe"] h2)';
    const purchaseBadges = [
        /^(.+) bought in (?:the )?past month$/i,
        /^(.+) mal im letzten monat gekauft$/i,
        /^plus de (.+) achetés? au cours du mois dernier$/i,
        /^(.+) acquistat[ie] nel mese scorso$/i,
        /^(.+) comprad[oa]s el mes pasado$/i,
        /^mais de (.+) comprad[oa]s no mês passado$/i,
        /^過去1か月で\s*(.+?)\s*点以上購入されました$/,
    ];
    const purchaseUnits = { k: 1_000, mil: 1_000, m: 1_000_000, 万: 10_000 };
    const rankFormatter = new Intl.NumberFormat();

    function pastMonthPurchases(card) {
        for (const badge of card.querySelectorAll('.a-color-secondary, [data-cy*="social-proof"]')) {
            if (badge.closest(cardSelector) !== card) continue;
            for (const label of [badge.textContent, badge.getAttribute("aria-label")]) {
                const text = label?.normalize("NFKC").replace(/\s+/g, " ").trim();
                if (!text) continue;
                for (const pattern of purchaseBadges) {
                    const count = pattern.exec(text)?.[1];
                    const amount = count?.match(/^(\d+(?:[., ]\d+)*)\s*(mil|k|m|万)?\s*\+?$/i);
                    if (!amount) continue;
                    const unit = amount[2]?.toLowerCase();
                    const digits = amount[1].replace(/ /g, "");
                    const value = unit ? Number(digits.replace(",", ".")) * purchaseUnits[unit] : Number(digits.replace(/[.,]/g, ""));
                    if (Number.isFinite(value)) {
                        const minimum = count.includes("+") || /^(?:plus de |mais de |過去)/i.test(text);
                        return { count: value, display: `${rankFormatter.format(value)}${minimum ? "+" : ""}`, label: text };
                    }
                }
            }
        }
        return null;
    }

    function amazonImageUrl(source) {
        const url = source?.trim();
        if (!/^(?:https:)?\/\/(?:[a-z0-9-]+\.)*(?:media-amazon\.com|ssl-images-amazon\.com)\//i.test(url || "")) return;
        return url.startsWith("//") ? `https:${url}` : url;
    }

    function listingImages(thumb) {
        if (!thumb) return {};
        const candidates = [thumb.getAttribute("srcset"), thumb.getAttribute("data-srcset")]
            .flatMap(srcset => Array.from((srcset || "").matchAll(/(?:^|,)\s*(\S+)\s+(\d+(?:\.\d+)?)(w|x)(?=\s|,|$)/gi), match => ({
                url: amazonImageUrl(match[1]), size: Number(match[2]) * (match[3].toLowerCase() === "x" ? 320 : 1),
            })))
            .filter(candidate => candidate.url)
            .sort((a, b) => a.size - b.size);
        const image = amazonImageUrl(thumb.getAttribute("src")) || amazonImageUrl(thumb.getAttribute("data-src")) || candidates[0]?.url;
        return { image, previewImage: candidates.at(-1)?.url || image };
    }

    function isSponsored(card) {
        return card.matches('[data-component-type="sp-sponsored-result"]') ||
            Boolean(card.querySelector('[data-component-type="sp-sponsored-result"], .s-sponsored-header'));
    }

    function searchPriceCents(card) {
        const recipe = card.querySelector('[data-cy="price-recipe"]') || card;
        const offers = new Set();
        for (const offer of recipe.querySelectorAll('.a-price:not(.a-text-price):not([data-a-strike="true"])')) {
            if (offer.closest(cardSelector) !== card || !globalThis.productorIsCurrentOffer(offer)) continue;
            const label = offer.querySelector(".a-offscreen")?.textContent;
            const symbol = offer.querySelector(".a-price-symbol")?.textContent;
            const whole = offer.querySelector(".a-price-whole")?.textContent.trim().replace(/\.$/, "");
            const fraction = offer.querySelector(".a-price-fraction")?.textContent.trim();
            const price = globalThis.productorUSDPriceCents(label || (symbol && whole ?
                symbol + whole + (fraction ? "." + fraction : "") : ""));
            if (price !== null) offers.add(price);
        }
        return offers.size === 1 ? offers.values().next().value : null;
    }

    function listingTitle(card, asin, image = card.querySelector("img.s-image")) {
        const titleArea = card.querySelector('[data-cy="title-recipe"]') || card;
        const linkedTitle = titleArea.querySelector(`a[href] > ${titleHeading}[aria-label], ${titleHeading}[aria-label] a[href]`) ||
            titleArea.querySelector(`a[href] > ${titleHeading}, ${titleHeading} a[href]`);
        const heading = linkedTitle?.closest("h2") ||
            titleArea.querySelector(`${titleHeading}:is([aria-label], .a-text-normal)`);
        const title = heading?.getAttribute("aria-label")?.trim() || linkedTitle?.textContent.trim() || heading?.textContent.trim();
        if (title) return title;
        if (image?.alt?.trim()) return image.alt.trim();

        // Older cards can have a plain title heading. Modern cards also use headings for brands.
        if (titleArea === card) {
            const headings = card.querySelectorAll(titleHeading);
            if (headings.length === 1) return headings[0].textContent.trim() || asin;
        }
        return asin;
    }

    function listingBrand(card, title, image = card.querySelector("img.s-image")) {
        const label = card.querySelector('[data-cy="brand-recipe"]') ||
            card.querySelector('[data-cy="title-recipe"] h2.s-line-clamp-1, .a-row.a-color-secondary h2.s-line-clamp-1');
        if (label && label.closest(cardSelector) === card) {
            const brand = globalThis.productorBrandName(label.textContent);
            if (brand && brand !== title) return brand;
        }

        // Some cards omit the brand heading but repeat the brand before the full title
        // in the image description and at the start of the product URL.
        const alt = image?.alt?.trim().split(" | ", 1)[0];
        if (!alt?.endsWith(" " + title)) return "";
        const prefix = alt.slice(0, -title.length - 1);
        const href = card.querySelector('[data-cy="title-recipe"] a[href*="/dp/"]')?.getAttribute("href");
        const slug = href?.split("/dp/", 1)[0].split("/").at(-1);
        return /^[\p{L}\p{N}]+$/u.test(prefix) && slug?.toLowerCase().startsWith(prefix.toLowerCase() + "-") ? prefix : "";
    }

    function productLabel({ title, brand }) {
        return brand ? `${title} · ${brand}` : title;
    }

    function parseSearchPage(html, searchUrl, sourcePage) {
        const template = document.createElement("template");
        template.innerHTML = html;
        if (template.content.querySelector('#captchacharacters, form[action*="/errors/validateCaptcha"]')) {
            throw new Error("Amazon returned a CAPTCHA challenge");
        }
        const resultLists = [...template.content.querySelectorAll(".s-result-list")];
        const results = resultLists.find(list => list.querySelector(cardSelector)) || template.content;
        const records = [];
        const isUS = new URL(searchUrl).hostname === "www.amazon.com";
        for (const [position, card] of [...results.querySelectorAll(cardSelector)].entries()) {
            const asin = card.dataset.asin?.toUpperCase();
            const link = card.querySelector('h2 a, a.s-access-detail-page, a');
            if (!/^[A-Z0-9]{10}$/.test(asin || "") || link?.getAttribute("href")?.includes("primevideo.")) continue;
            const thumb = card.querySelector('img.s-image[data-image-latency="s-product-image"]') || card.querySelector("img.s-image");
            const title = listingTitle(card, asin, thumb);
            const brand = listingBrand(card, title, thumb);
            const isAdvertising = isSponsored(card);
            records.push({ asin, title, brand, ...listingImages(thumb), sourcePage, position, isAdvertising, purchases: pastMonthPurchases(card),
                priceCents: isUS ? searchPriceCents(card) : null, url: new URL(`/dp/${asin}/`, searchUrl).href });
        }
        const selectedPage = Number(template.content.querySelector(".s-pagination-selected")?.textContent.trim());
        const last = !!template.content.querySelector('.s-pagination-next.s-pagination-disabled, .s-pagination-next[aria-disabled="true"]');
        const noResults = !records.length && (Boolean(template.content.querySelector(".s-no-results, [data-component-type='s-no-results']")) ||
            /\bno results for\b/i.test(template.content.querySelector(".s-main-slot")?.textContent || ""));
        return { records, selectedPage, last, noResults };
    }

    globalThis.productorSearchPage = { cardSelector, pastMonthPurchases, parseSearchPage, isSponsored, amazonImageUrl,
        listingTitle, listingBrand, productLabel };
})();
