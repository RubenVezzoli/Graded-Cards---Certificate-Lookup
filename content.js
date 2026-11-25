// Cert Lookup Extension — Content Script (v3.2)
// Hover-activated universal detector for graded trading card slabs (PSA, CGC, BGS, TAG, PCA)
// Works across all websites: Google Images/Search, Facebook, Instagram, Reddit, X/Twitter, eBay, Cardmarket, Vinted, etc.

(function () {
  if (window.__CERT_LOOKUP_VERSION__ === "3.2") return;
  window.__CERT_LOOKUP_VERSION__ = "3.2";
  document.querySelectorAll("img[data-cert-observed]").forEach((img) => {
    delete img.dataset.certObserved;
    delete img.dataset.lastScannedUrl;
  });

  const scannedImages = new Map(); // scanUrl -> result
  const inFlightScans = new Map(); // scanUrl -> Promise<result>
  let autoScanEnabled = true; // Hover-scan enabled by default

  const GRADING_URLS = {
    psa: (cert) => `https://www.psacard.com/cert/${cert}/`,
    cgc: (cert) => `https://www.cgcgrading.com/certlookup/cards/${cert}/`,
    bgs: (cert) => `https://www.beckett.com/grading/card-lookup?item_id=${cert}&item_type=BGS`,
    tag: (cert) => `https://my.taggrading.com/card/${cert}`,
    pca: (cert) => `https://pca-grade.com/cert/${cert}`,
  };

  const COMPANY_NAMES = {
    psa: "PSA",
    cgc: "CGC Cards",
    bgs: "Beckett (BGS)",
    tag: "TAG Grading",
    pca: "PCA Grade",
  };

  const BADGE_LABELS = {
    psa: "PSA",
    cgc: "CGC",
    bgs: "BGS",
    tag: "TAG",
    pca: "PCA",
  };

  // Load user settings
  chrome.storage.local.get(["autoScanEnabled"], (data) => {
    if (typeof data.autoScanEnabled === "boolean") {
      autoScanEnabled = data.autoScanEnabled;
    }
  });

  chrome.storage.onChanged.addListener((changes) => {
    if (changes.autoScanEnabled) {
      autoScanEnabled = changes.autoScanEnabled.newValue;
    }
  });

  function isOneCharDeletion(shorter, longer) {
    if (!shorter || !longer || longer.length !== shorter.length + 1) return false;
    let i = 0;
    let j = 0;
    let diffs = 0;
    while (i < shorter.length && j < longer.length) {
      if (shorter[i] === longer[j]) {
        i++;
        j++;
      } else {
        diffs++;
        j++;
        if (diffs > 1) return false;
      }
    }
    return true;
  }

  // Normalizes, validates, and deduplicates certifications
  function normalizeCertResult(rawResult, hintCompany = null) {
    if (!rawResult || !rawResult.success) return null;

    const rawList =
      rawResult.certs && rawResult.certs.length > 0
        ? rawResult.certs
        : rawResult.certNumber
          ? [rawResult]
          : [];

    if (!rawList.length) return null;

    const dedupMap = new Map(); // coreKey -> normalizedCert

    for (const item of rawList) {
      if (!item || !item.certNumber) continue;
      let certNumber = String(item.certNumber).trim();
      let company = (item.company || hintCompany || "cgc").toLowerCase();

      if (company === "tag" && !/\d{6,}/.test(certNumber)) {
        continue;
      }
      if (!/\d{6,}/.test(certNumber)) {
        continue;
      }

      // Strip glued subgrade digits (e.g. "90016773995" -> "0016773995")
      const gluedBgsMatch = certNumber.match(/^\d{1,2}(00\d{8})$/);
      if (gluedBgsMatch) {
        certNumber = gluedBgsMatch[1];
        company = "bgs";
      }

      // Universal BGS rule: any 8-11 digit number starting with 00 or 01 is ALWAYS BGS (Beckett), never CGC or PSA
      if (/^\d{8,11}$/.test(certNumber) && (certNumber.startsWith("00") || certNumber.startsWith("01"))) {
        company = "bgs";
      } else if (/^[1-9]\d{9,12}$/.test(certNumber) && hintCompany !== "bgs") {
        company = "cgc";
      } else if (/^[1-9]\d{6,8}$/.test(certNumber) && company !== "bgs" && hintCompany !== "bgs") {
        company = "psa";
      } else if (company === "cgc" && hintCompany === "bgs" && certNumber.length <= 11) {
        company = "bgs";
      }

      // If BGS cert lost its leading "00" in one OCR pass (e.g. "20582250" -> "0020582250")
      if (company === "bgs" && /^\d{8,9}$/.test(certNumber)) {
        const stripped = certNumber.replace(/^0+/, "");
        if (stripped.length === 8 && (stripped.startsWith("1") || stripped.startsWith("2"))) {
          certNumber = "00" + stripped;
        }
      }

      const coreKey = /^\d+$/.test(certNumber) ? certNumber.replace(/^0+/, "") : certNumber.toUpperCase();
      if (!coreKey || coreKey.length < 6) continue;

      let skipShorter = false;
      for (const [existingKey] of dedupMap.entries()) {
        if (existingKey === coreKey) break;
        if (isOneCharDeletion(existingKey, coreKey)) {
          dedupMap.delete(existingKey);
          break;
        }
        if (isOneCharDeletion(coreKey, existingKey)) {
          skipShorter = true;
          break;
        }
      }
      if (skipShorter) continue;

      const existing = dedupMap.get(coreKey);
      if (existing) {
        if (certNumber.length > existing.certNumber.length || company === "bgs") {
          const bestCert = certNumber.length >= existing.certNumber.length ? certNumber : existing.certNumber;
          const bestComp = company === "bgs" || existing.company === "bgs" ? "bgs" : company;
          const urlFn = GRADING_URLS[bestComp] || GRADING_URLS.cgc;
          dedupMap.set(coreKey, {
            company: bestComp,
            companyName: COMPANY_NAMES[bestComp] || "Grading",
            badgeLabel: BADGE_LABELS[bestComp] || bestComp.toUpperCase(),
            certNumber: bestCert,
            url: urlFn(bestCert),
          });
        }
        continue;
      }

      const urlFn = GRADING_URLS[company] || GRADING_URLS.cgc;
      dedupMap.set(coreKey, {
        company,
        companyName: COMPANY_NAMES[company] || "Grading",
        badgeLabel: BADGE_LABELS[company] || company.toUpperCase(),
        certNumber,
        url: urlFn(certNumber),
      });
    }

    const certs = Array.from(dedupMap.values());
    if (!certs.length) return null;

    return {
      success: true,
      certs,
      company: certs[0].company,
      companyName: certs[0].companyName,
      badgeLabel: certs[0].badgeLabel,
      certNumber: certs[0].certNumber,
      url: certs[0].url,
    };
  }

  function isTinyPlaceholderDataUri(src) {
    if (!src) return true;
    if (src.includes("1x2.gif") || src.includes("s_1x2") || src.includes("spacer.gif")) return true;
    if (src.startsWith("data:")) {
      if (src.startsWith("data:image/gif") || src.startsWith("data:image/svg")) return true;
      return src.length < 1200;
    }
    return false;
  }

  // Determines whether an image could represent a trading card / slab
  function isCandidateImage(img) {
    if (!img) return false;

    // Skip tiny thumbnail strips on eBay /itm/ pages
    if (img.closest(".ux-image-grid, .ux-image-filmstrip, .x-photos-min-view__filmstrip")) {
      return false;
    }

    // Skip tiny user avatars / profile icons in navbars
    if (img.closest("[role='banner'], header nav") && (img.clientWidth || 0) < 90) {
      return false;
    }

    const cw = img.clientWidth;
    const ch = img.clientHeight;
    if (cw > 0 && ch > 0 && (cw < 80 || ch < 80)) {
      return false;
    }

    const w = img.naturalWidth || cw || img.width;
    const h = img.naturalHeight || ch || img.height;
    if (w < 80 || h < 80) return false;

    const ratio = w / h;
    if (ratio > 2.4 || ratio < 0.35) return false;

    return true;
  }

  function upscaleKnownMarketplaceUrl(url) {
    if (!url || typeof url !== "string") return url;
    if (url.includes("ebayimg.com")) {
      let highRes = url.replace("/thumbs/images/", "/images/");
      highRes = highRes.replace(/\/s-l\d+\.([a-z0-9]+)/i, (m, ext) => `/s-l1600.${ext}`);
      highRes = highRes.replace(/\/\$_\d+\.([a-z0-9]+)/i, (m, ext) => `/$_57.${ext}`);
      return highRes;
    }
    if (url.includes("vinted.net")) {
      return url.replace(/\/f\d+\//, "/f1600/");
    }
    return url;
  }

  // Resolves the optimal, highest-resolution scan URL across any website (Google Images, Facebook, Instagram, eBay, Vinted, etc.)
  function getOptimalScanUrl(img) {
    if (!img) return null;

    // 0. On Google Images, check if the parent <a> link carries the full-res ?imgurl=... parameter
    const parentLink = img.closest("a[href*='imgurl=']");
    if (parentLink && parentLink.href) {
      try {
        const u = new URL(parentLink.href, window.location.origin);
        const imgUrlParam = u.searchParams.get("imgurl");
        if (imgUrlParam && /^https?:\/\//i.test(imgUrlParam)) {
          return upscaleKnownMarketplaceUrl(imgUrlParam);
        }
      } catch (e) {
        // ignore
      }
    }

    let src =
      img.getAttribute("data-zoom-src") ||
      img.getAttribute("data-iurl") ||
      img.currentSrc ||
      img.src ||
      img.getAttribute("data-src") ||
      img.getAttribute("data-lazy-src") ||
      "";

    if (isTinyPlaceholderDataUri(src)) {
      src =
        img.getAttribute("data-src") ||
        img.getAttribute("data-lazy-src") ||
        img.getAttribute("data-zoom-src") ||
        img.getAttribute("data-iurl") ||
        (img.getAttribute("srcset") ? img.getAttribute("srcset").split(" ")[0] : "");
    }

    if (isTinyPlaceholderDataUri(src)) {
      return null;
    }

    // 1. eBay / Vinted high-res upscaling
    if (src.includes("ebayimg.com") || src.includes("vinted.net")) {
      return upscaleKnownMarketplaceUrl(src);
    }

    // 2. Generic: Pick largest candidate from srcset if available (Instagram, Facebook, responsive sites)
    if (img.srcset) {
      const candidates = img.srcset
        .split(",")
        .map((s) => s.trim().split(/\s+/))
        .filter((c) => c[0] && !isTinyPlaceholderDataUri(c[0]));
      const sorted = candidates.sort((a, b) => {
        const sizeA = parseInt(a[1]) || 0;
        const sizeB = parseInt(b[1]) || 0;
        return sizeB - sizeA;
      });
      if (sorted.length > 0 && sorted[0][0]) {
        return upscaleKnownMarketplaceUrl(sorted[0][0]);
      }
    }

    return src;
  }

  function detectCompanyAndCertFromText(text) {
    if (!text) return { hintCompany: null, directCert: null };
    const lower = text.toLowerCase();
    let hintCompany = null;

    const gradeMatch = lower.match(
      /\b(bgs|beckett|psa|cgc|csg|tag|pca)\s*(?:10|9\.5|9|8\.5|8|7\.5|7|6\.5|6|5|gem|mint|pristine|black\s*label)/i
    );
    if (gradeMatch) {
      const g = gradeMatch[1].toLowerCase();
      hintCompany = g === "beckett" ? "bgs" : g === "csg" ? "cgc" : g;
    } else {
      const companies = [
        { id: "bgs", idx: lower.search(/\b(bgs|beckett|bvg)\b/) },
        { id: "cgc", idx: lower.search(/\b(cgc|csg|certified guaranty)\b/) },
        { id: "psa", idx: lower.search(/\b(psa|professional sports authenticator)\b/) },
        { id: "tag", idx: lower.search(/\b(tag\s+grading|tag10)\b/) },
        { id: "pca", idx: lower.search(/\bpca\b/) },
      ].filter((c) => c.idx !== -1);
      companies.sort((a, b) => a.idx - b.idx);
      if (companies.length > 0) {
        hintCompany = companies[0].id;
      }
    }

    let directCert = null;
    const zeroZeroMatch = text.match(/\b(00\d{8})\b/);
    if (zeroZeroMatch) {
      hintCompany = "bgs";
      directCert = zeroZeroMatch[1];
    } else if (hintCompany === "cgc") {
      const m = text.match(/\b(?!00)\d{10,13}\b/);
      if (m) directCert = m[0];
    } else if (hintCompany === "psa") {
      const m = text.match(/\b(?!(?:19|20)\d{2}\b)(?!00)\d{7,9}\b/);
      if (m) directCert = m[0];
    } else if (hintCompany === "bgs") {
      const m = text.match(/\b\d{8,11}\b/);
      if (m) directCert = m[0];
    } else if (hintCompany === "tag") {
      const m = text.match(/\b([A-Z]\d{6,8}|\d{7,8})\b/i);
      if (m) directCert = m[1].toUpperCase();
    }

    return { hintCompany, directCert };
  }

  // Extracts contextual hints and direct cert numbers across eBay, Google Images, Facebook, Instagram, Cardmarket, Vinted, etc.
  function getListingContext(img) {
    const imgAltText = ((img.getAttribute("alt") || "") + " " + (img.getAttribute("title") || "")).trim();

    // 1. Check if inside a search result / product grid card / social media post / Google Images card
    const container = img.closest(
      ".s-item, .s-card, .su-card, .feed-grid__item, .new-item-box, .article-row, .product-row, [data-viewport], li.s-item, #Sva75c, [role='dialog'], article"
    );
    if (container) {
      const titleEl = container.querySelector(
        ".s-item__title, .s-card__title, .item-title, h3, h2, h1, [role='heading']"
      );
      const titleText = ((titleEl ? titleEl.textContent : "") + " " + imgAltText).trim();
      const { hintCompany, directCert } = detectCompanyAndCertFromText(titleText);
      const allowInlinePill = Boolean(
        titleEl && img.closest(".s-item, .s-card, .su-card, .feed-grid__item, .article-row, .product-row")
      );
      return {
        container,
        title: titleText,
        hintCompany,
        directCert,
        titleEl: allowInlinePill ? titleEl : null,
      };
    }

    // 2. Check if on an eBay /itm/ product detail page
    if (window.location.pathname.includes("/itm/")) {
      const mainTitleEl = document.querySelector(
        ".x-item-title__mainTitle, .x-item-title h1, h1[itemprop='name'], h1.it-ttl"
      );
      const title = (mainTitleEl ? mainTitleEl.textContent : document.title || "").trim();
      let { hintCompany, directCert } = detectCompanyAndCertFromText(title);

      const specificsEl = document.querySelector(
        ".x-about-this-item, .ux-layout-section-evo, #viTabs_0_is, .itemAttr"
      );
      if (specificsEl) {
        const specText = specificsEl.textContent || "";
        if (!hintCompany) {
          const specDetected = detectCompanyAndCertFromText(specText);
          if (specDetected.hintCompany) hintCompany = specDetected.hintCompany;
        }
        if (!directCert) {
          const certLabelMatch = specText.match(
            /(?:Certification Number|Cert Number|Cert #|Numero di certificazione|Certificazione)[\s:]*([A-Z0-9]{7,13})\b/i
          );
          if (certLabelMatch && /\d{6,}/.test(certLabelMatch[1])) {
            directCert = certLabelMatch[1];
          }
        }
      }

      const galleryContainer =
        img.closest(".ux-image-carousel-container, .ux-image-carousel, #PicturePanel") || img.parentElement;

      return {
        container: galleryContainer,
        title,
        hintCompany,
        directCert,
        titleEl: mainTitleEl,
      };
    }

    // 3. Fallback: inspect img alt/title text
    if (imgAltText) {
      const { hintCompany, directCert } = detectCompanyAndCertFromText(imgAltText);
      return { container: null, title: imgAltText, hintCompany, directCert, titleEl: null };
    }

    return { container: null, title: "", hintCompany: null, directCert: null, titleEl: null };
  }

  function ensureRelativeParent(img) {
    // 1. On eBay /itm/ main carousel, attach to the outer carousel container
    const carouselContainer = img.closest(".ux-image-carousel-container, .ux-image-carousel");
    if (carouselContainer) {
      const style = window.getComputedStyle(carouselContainer);
      if (style.position === "static") carouselContainer.style.position = "relative";
      carouselContainer.classList.add("cert-lookup-parent");
      return carouselContainer;
    }

    let parent = img.parentElement;
    if (!parent) return null;

    // 2. On Instagram, img is inside div._aagv which is covered by sibling overlay div._aagw.
    // Stepping up to parent.parentElement (div._aagu) places our badge ABOVE the _aagw click-blocker!
    if (
      parent.classList.contains("_aagv") ||
      (parent.nextElementSibling &&
        parent.nextElementSibling.tagName === "DIV" &&
        window.getComputedStyle(parent.nextElementSibling).position === "absolute" &&
        parent.parentElement)
    ) {
      parent = parent.parentElement;
    }

    const style = window.getComputedStyle(parent);
    if (style.position === "static") {
      parent.style.position = "relative";
    }
    if (style.display === "inline") {
      parent.style.display = "inline-block";
    }
    parent.classList.add("cert-lookup-parent");
    return parent;
  }

  function showScanningIndicator(img) {
    const parent = ensureRelativeParent(img);
    if (!parent) return null;
    if (parent.querySelector(".cert-lookup-badge-container")) return null;

    let indicator = parent.querySelector(".cert-lookup-scanning-pill");
    if (!indicator) {
      indicator = document.createElement("div");
      indicator.className = "cert-lookup-scanning-pill";
      const isStandaloneImageTab = parent === document.body && document.body.querySelectorAll("img").length === 1;
      if (isStandaloneImageTab) {
        indicator.style.cssText =
          "position: fixed !important; top: 18px !important; right: 18px !important; left: auto !important; z-index: 2147483647 !important;";
      }
      parent.appendChild(indicator);
    }
    indicator.classList.remove("is-miss");
    indicator.innerHTML = `<span>⏳</span><span>Scanning cert…</span>`;
    return indicator;
  }

  function clearScanningIndicator(img, showMissBriefly = false) {
    const parent = ensureRelativeParent(img);
    if (!parent) return;
    const indicator = parent.querySelector(".cert-lookup-scanning-pill");
    if (!indicator) return;
    if (showMissBriefly) {
      indicator.classList.add("is-miss");
      indicator.innerHTML = `<span>✕</span><span>No cert found</span>`;
      setTimeout(() => {
        if (indicator.parentElement) indicator.remove();
      }, 1200);
    } else {
      indicator.remove();
    }
  }

  // Attaches floating buttons on the card image and optionally inline pills near the listing title
  function attachBadge(img, rawCertData, container = null, titleEl = null, hintCompany = null) {
    if (!img || !rawCertData) return;
    const certData = normalizeCertResult(rawCertData, hintCompany);
    if (!certData || !certData.certs || !certData.certs.length) return;

    const parent = ensureRelativeParent(img);
    if (!parent) return;

    const existingIndicator = parent.querySelector(".cert-lookup-scanning-pill");
    if (existingIndicator) existingIndicator.remove();
    const existingContainer = parent.querySelector(".cert-lookup-badge-container");
    if (existingContainer) existingContainer.remove();
    const existingBadge = parent.querySelector(".cert-lookup-badge");
    if (existingBadge) existingBadge.remove();
    const existingTrigger = parent.querySelector(".cert-lookup-hover-trigger");
    if (existingTrigger) existingTrigger.remove();

    const certsList = certData.certs;
    const isStandaloneImageTab = parent === document.body && document.body.querySelectorAll("img").length === 1;

    // 1. Floating badges on card image
    const badgeContainer = document.createElement("div");
    badgeContainer.className = "cert-lookup-badge-container";
    if (isStandaloneImageTab) {
      badgeContainer.style.cssText =
        "position: fixed !important; top: 18px !important; right: 18px !important; left: auto !important; z-index: 2147483647 !important;";
    }

    for (const cert of certsList) {
      if (!cert.url) continue;
      const badge = document.createElement("button");
      badge.type = "button";
      badge.className = `cert-lookup-badge ${cert.company || "cgc"}`;
      badge.title = `Verified on ${cert.companyName || "Grading"} (#${cert.certNumber}) — Click to open official certificate`;

      badge.innerHTML = `
        <span class="cert-lookup-logo-tag">${cert.badgeLabel || "CERT"}</span>
        <span class="cert-lookup-num">#${cert.certNumber}</span>
        <span class="cert-lookup-icon">↗</span>
      `;

      const openCert = (e) => {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        window.open(cert.url, "_blank", "noopener,noreferrer");
      };

      const swallowEvent = (e) => {
        e.stopPropagation();
        e.stopImmediatePropagation();
      };

      badge.addEventListener("click", openCert, true);
      badge.addEventListener("mousedown", swallowEvent, true);
      badge.addEventListener("mouseup", swallowEvent, true);
      badge.addEventListener("pointerdown", swallowEvent, true);
      badge.addEventListener("pointerup", swallowEvent, true);

      badgeContainer.appendChild(badge);
    }

    parent.appendChild(badgeContainer);

    // 2. If inside a marketplace listing card or eBay /itm/ page, also insert inline pills right under the title
    if (titleEl && titleEl.parentElement) {
      const existingWrapper = titleEl.parentElement.querySelector(".cert-lookup-inline-wrapper");
      if (existingWrapper) existingWrapper.remove();
      const existingPills = titleEl.parentElement.querySelectorAll(".cert-lookup-inline-pill");
      existingPills.forEach((p) => p.remove());

      const pillWrapper = document.createElement("div");
      pillWrapper.className = "cert-lookup-inline-wrapper";

      for (const cert of certsList) {
        if (!cert.url) continue;
        const pill = document.createElement("button");
        pill.type = "button";
        pill.className = `cert-lookup-inline-pill ${cert.company || "cgc"}`;
        pill.title = `Open ${cert.companyName} #${cert.certNumber} certificate`;
        pill.innerHTML = `<span>🔍</span><span>${cert.badgeLabel} #${cert.certNumber}</span><span>↗</span>`;

        pill.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          window.open(cert.url, "_blank", "noopener,noreferrer");
        });
        pill.addEventListener("mousedown", (e) => e.stopPropagation());

        pillWrapper.appendChild(pill);
      }

      titleEl.insertAdjacentElement("afterend", pillWrapper);
    }
  }

  function attachHoverTrigger(img, hintCompany = null) {
    if (!img) return;
    const parent = ensureRelativeParent(img);
    if (!parent) return;

    if (parent.querySelector(".cert-lookup-badge") || parent.querySelector(".cert-lookup-hover-trigger")) {
      return;
    }

    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.className = "cert-lookup-hover-trigger";
    trigger.title = "Scan this image for PSA / CGC / BGS / TAG certifications";
    trigger.innerHTML = `<span>🔍</span><span>Check Cert</span>`;

    trigger.addEventListener("click", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      trigger.classList.add("is-scanning");
      trigger.innerHTML = `<span>⏳</span><span>Scanning…</span>`;

      const scanUrl = getOptimalScanUrl(img);
      const { container, titleEl } = getListingContext(img);
      const res = await scanImageWithFallback(scanUrl, hintCompany, img);
      if (res && res.success) {
        attachBadge(img, res, container, titleEl, hintCompany);
      } else {
        trigger.innerHTML = `<span>✕</span><span>No Cert</span>`;
        setTimeout(() => trigger.remove(), 2000);
      }
    });
    trigger.addEventListener("mousedown", (e) => e.stopPropagation());

    parent.appendChild(trigger);
  }

  function sendScanMessage(imageUrl, hintCompany = null) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage({ type: "SCAN_IMAGE", imageUrl, hintCompany }, (response) => {
        if (chrome.runtime.lastError || !response) {
          resolve({ success: false });
          return;
        }
        resolve(response);
      });
    });
  }

  // Converts a page-origin blob: URL or CORS-protected image into a data:image/jpeg URL inside the page context
  async function convertImageToDataUrl(img, scanUrl) {
    if (img && img.complete && img.naturalWidth > 0) {
      try {
        const canvas = document.createElement("canvas");
        const maxSide = 1500;
        let w = img.naturalWidth;
        let h = img.naturalHeight;
        if (Math.max(w, h) > maxSide) {
          const s = maxSide / Math.max(w, h);
          w = Math.round(w * s);
          h = Math.round(h * s);
        }
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, w, h);
        return canvas.toDataURL("image/jpeg", 0.92);
      } catch (e) {
        // Tainted canvas, fall through to page-context fetch
      }
    }

    if (scanUrl) {
      try {
        const resp = await fetch(scanUrl, { credentials: "include" });
        if (!resp.ok) return null;
        const blob = await resp.blob();
        return await new Promise((resolve) => {
          const reader = new FileReader();
          reader.onloadend = () => resolve(typeof reader.result === "string" ? reader.result : null);
          reader.onerror = () => resolve(null);
          reader.readAsDataURL(blob);
        });
      } catch (e) {
        return null;
      }
    }
    return null;
  }

  async function scanImageWithFallback(scanUrl, hintCompany = null, img = null) {
    if (!scanUrl) return null;
    if (scannedImages.has(scanUrl)) return scannedImages.get(scanUrl);
    if (inFlightScans.has(scanUrl)) return inFlightScans.get(scanUrl);

    const scanPromise = (async () => {
      try {
        let payloadUrl = scanUrl;
        if (scanUrl.startsWith("blob:")) {
          const converted = await convertImageToDataUrl(img, scanUrl);
          if (converted) payloadUrl = converted;
        }

        let rawRes = await sendScanMessage(payloadUrl, hintCompany);

        if ((!rawRes || (!rawRes.success && rawRes.error)) && !payloadUrl.startsWith("data:")) {
          const converted = await convertImageToDataUrl(img, scanUrl);
          if (converted) {
            rawRes = await sendScanMessage(converted, hintCompany);
          }
        }

        const normalized = normalizeCertResult(rawRes, hintCompany);
        const finalResult = normalized || { success: false };
        scannedImages.set(scanUrl, finalResult);
        return finalResult;
      } finally {
        inFlightScans.delete(scanUrl);
      }
    })();

    inFlightScans.set(scanUrl, scanPromise);
    return scanPromise;
  }

  // Triggered ONLY when the user hovers over a candidate card image
  async function handleImageHover(img) {
    if (!img || !isCandidateImage(img)) return;
    const scanUrl = getOptimalScanUrl(img);
    if (!scanUrl) return;

    const { container, hintCompany, directCert, titleEl } = getListingContext(img);

    // 1. Instant direct cert from listing title / item specifics if present
    if (directCert && hintCompany && GRADING_URLS[hintCompany]) {
      const directData = normalizeCertResult(
        {
          success: true,
          company: hintCompany,
          companyName: COMPANY_NAMES[hintCompany],
          badgeLabel: hintCompany.toUpperCase(),
          certNumber: directCert,
          url: GRADING_URLS[hintCompany](directCert),
          method: "listing_title",
        },
        hintCompany
      );
      if (directData) {
        scannedImages.set(scanUrl, directData);
        attachBadge(img, directData, container, titleEl, hintCompany);
        return;
      }
    }

    // 2. If already scanned for this exact URL, attach cached badge if successful
    if (scannedImages.has(scanUrl)) {
      const cached = scannedImages.get(scanUrl);
      if (cached && cached.success) {
        attachBadge(img, cached, container, titleEl, hintCompany);
      }
      return;
    }

    // 3. If hover-scan toggle is OFF, show manual "Check Cert" pill on hover
    if (!autoScanEnabled) {
      attachHoverTrigger(img, hintCompany);
      return;
    }

    // 4. Hover-scan is ON: scan this specific image immediately on hover!
    img.dataset.lastScannedUrl = scanUrl;
    showScanningIndicator(img);
    const result = await scanImageWithFallback(scanUrl, hintCompany, img);

    if (result && result.success) {
      attachBadge(img, result, container, titleEl, hintCompany);
    } else {
      clearScanningIndicator(img, true);
    }
  }

  function bindHoverListenerToImage(img) {
    if (!img || img.dataset.certObserved) return;
    img.dataset.certObserved = "1";

    img.addEventListener("mouseenter", () => {
      handleImageHover(img);
    });
  }

  function observeAllImages() {
    const images = document.querySelectorAll("img");
    images.forEach(bindHoverListenerToImage);
  }

  // Universal pointer-hover detector using elementsFromPoint
  // Ensures hover works even when websites (Instagram _aagw, Google Images, Facebook, eBay zoom) place transparent overlays over <img>
  let lastPointerCheck = 0;
  let lastHoveredImg = null;

  document.addEventListener(
    "pointermove",
    (e) => {
      const now = Date.now();
      if (now - lastPointerCheck < 120) return;
      lastPointerCheck = now;

      const elements = document.elementsFromPoint(e.clientX, e.clientY);
      let foundImg = null;
      for (const el of elements) {
        if (el.tagName === "IMG") {
          foundImg = el;
          break;
        }
      }

      if (foundImg && foundImg !== lastHoveredImg) {
        lastHoveredImg = foundImg;
        bindHoverListenerToImage(foundImg);
        handleImageHover(foundImg);
      } else if (!foundImg) {
        lastHoveredImg = null;
      }
    },
    { passive: true }
  );

  function showToast(text, duration = 3000) {
    const toast = document.createElement("div");
    toast.className = "cert-lookup-toast";
    toast.innerHTML = `<span>🔍</span><span>${text}</span>`;
    document.body.appendChild(toast);
    setTimeout(() => {
      toast.style.opacity = "0";
      toast.style.transform = "translateY(15px)";
      toast.style.transition = "all 0.25s ease";
      setTimeout(() => toast.remove(), 260);
    }, duration);
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === "NOTIFY_SCAN_FAILED") {
      showToast("No certification (PSA / CGC / BGS / TAG) detected on this image.");
    }
  });

  const mutationObserver = new MutationObserver((mutations) => {
    observeAllImages();
    for (const m of mutations) {
      if (
        m.type === "attributes" &&
        (m.attributeName === "src" ||
          m.attributeName === "srcset" ||
          m.attributeName === "data-src" ||
          m.attributeName === "data-zoom-src" ||
          m.attributeName === "data-iurl")
      ) {
        const target = m.target;
        // If the image currently under the user's cursor upgrades its src (e.g. Google Images side panel loading high-res), re-scan it!
        if (target && target.tagName === "IMG" && target === lastHoveredImg) {
          const newUrl = getOptimalScanUrl(target);
          if (newUrl && newUrl !== target.dataset.lastScannedUrl) {
            handleImageHover(target);
          }
        }
      }
    }
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      observeAllImages();
      mutationObserver.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["src", "srcset", "data-src", "data-zoom-src", "data-iurl"],
      });
    });
  } else {
    observeAllImages();
    mutationObserver.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["src", "srcset", "data-src", "data-zoom-src", "data-iurl"],
    });
  }
})();
