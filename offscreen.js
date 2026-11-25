// Cert Lookup Extension — Offscreen Document Processor (Engine v3.0)
// Features:
// 1. Integral-Image Soft Local Illumination Normalization (eliminates BGS metallic shadows, glare, and uneven room light)
// 2. Multi-Zone Adaptive Header Cropping (handles wide wall/desk margins and trims edge clutter)
// 3. Automatic High-Res Image URL Upscaling (s-l500 -> s-l1600)
// 4. Visual Case/Border Classifier + Strict PSA / BGS / CGC / TAG Disambiguation

const ENGINE_VERSION = "3.2";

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

const GRADING_COMPANIES = {
  cgc: {
    id: "cgc",
    name: "CGC Cards",
    badgeLabel: "CGC",
    color: "#0284c7",
    bgColor: "#0b192c",
    keywords: ["cgc", "guaranty", "csg", "certified guaranty", "cgc cards"],
    getUrl: (cert) => `https://www.cgcgrading.com/certlookup/cards/${cert}/`,
    isValidCert: (cert) => /^(?!00|01)\d{10,13}$/.test(cert),
  },
  psa: {
    id: "psa",
    name: "PSA",
    badgeLabel: "PSA",
    color: "#e11d48",
    bgColor: "#1c1917",
    keywords: ["psa", "dna", "authenticator", "collector universe", "psacard", "gem mt"],
    getUrl: (cert) => `https://www.psacard.com/cert/${cert}/`,
    isValidCert: (cert) => /^(?!00)\d{7,9}$/.test(cert),
  },
  bgs: {
    id: "bgs",
    name: "Beckett (BGS)",
    badgeLabel: "BGS",
    color: "#ca8a04",
    bgColor: "#1c1917",
    keywords: [
      "beckett",
      "bgs",
      "bvg",
      "bccg",
      "centering",
      "corners",
      "edges",
      "surface",
      "subgrade",
      "subgrades",
      "pristine",
      "ett®",
    ],
    getUrl: (cert) => `https://www.beckett.com/grading/card-lookup?item_id=${cert}&item_type=BGS`,
    isValidCert: (cert) => /^\d{8,11}$/.test(cert),
  },
  tag: {
    id: "tag",
    name: "TAG Grading",
    badgeLabel: "TAG",
    color: "#06b6d4",
    bgColor: "#090d16",
    keywords: ["tag grading", "taggrading", "technical authentication"],
    getUrl: (cert) => `https://my.taggrading.com/card/${cert}`,
    isValidCert: (cert) => /^[A-Z]?\d{6,9}$/i.test(cert) && /\d{6,}/.test(cert),
  },
  pca: {
    id: "pca",
    name: "PCA Grade",
    badgeLabel: "PCA",
    color: "#10b981",
    bgColor: "#064e3b",
    keywords: ["pca", "pca grade", "pcagrade"],
    getUrl: (cert) => `https://pca-grade.com/cert/${cert}`,
    isValidCert: (cert) => /^\d{6,10}$/.test(cert),
  },
};

let tesseractWorker = null;
let tesseractWorkerPromise = null;

async function getTesseractWorker() {
  if (tesseractWorker) return tesseractWorker;
  if (tesseractWorkerPromise) return tesseractWorkerPromise;

  tesseractWorkerPromise = (async () => {
    try {
      const worker = await Tesseract.createWorker("eng", 1, {
        workerPath: chrome.runtime.getURL("lib/worker.min.js"),
        corePath: chrome.runtime.getURL("lib/tesseract-core-lstm.wasm.js"),
        langPath: chrome.runtime.getURL("lib/lang-data"),
        gzip: true,
      });
      await worker.setParameters({
        tessedit_char_whitelist: "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-+./# ",
      });
      tesseractWorker = worker;
      return worker;
    } catch (e) {
      console.warn("Failed to initialize Tesseract worker:", e);
      tesseractWorkerPromise = null;
      return null;
    }
  })();

  return tesseractWorkerPromise;
}

// Automatically upgrades eBay / Vinted thumbnail URLs (e.g. s-l500.webp) to full high-res (s-l1600.webp)
function upgradeUrlToHighRes(url) {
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

// Loads an image from URL into an HTMLImageElement
function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = (e) => reject(new Error("Image load failed: " + (e?.message || "error")));
    img.src = url;
  });
}

// Generates a canvas rotated by 0°, 90°, 180°, or 270° scaled to optimal DPI
function createRotatedCanvas(img, angleDeg, maxDimension = 1500) {
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;

  let scale = 1;
  const maxSide = Math.max(w, h);
  if (maxSide > maxDimension) {
    scale = maxDimension / maxSide;
  } else if (maxSide < 900) {
    scale = Math.min(2.5, 1100 / maxSide);
  }

  const targetW = Math.round(w * scale);
  const targetH = Math.round(h * scale);

  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";

  if (angleDeg === 90 || angleDeg === 270) {
    canvas.width = targetH;
    canvas.height = targetW;
  } else {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((angleDeg * Math.PI) / 180);
  ctx.drawImage(img, -targetW / 2, -targetH / 2, targetW, targetH);
  return canvas;
}

// Analyzes visual header border colors (PSA vivid red border, CGC blue header bar)
// Avoids false-positive BGS gold triggers on warm-lit white PSA labels
function detectVisualSlabCompany(canvas, hasFrontBarcode = false) {
  try {
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const w = canvas.width;
    const h = canvas.height;
    if (w < 100 || h < 120) return null;

    const yStart = Math.floor(h * 0.04);
    const yEnd = Math.floor(h * 0.28);
    const headerH = yEnd - yStart;
    if (headerH < 10) return null;

    const imgData = ctx.getImageData(0, yStart, w, headerH).data;

    let redBorderPixels = 0;
    let blueHeaderPixels = 0;
    let totalSampled = 0;

    const stepX = Math.max(1, Math.floor(w / 100));
    const stepY = Math.max(1, Math.floor(headerH / 35));

    for (let y = 0; y < headerH; y += stepY) {
      const relY = y / headerH;
      for (let x = Math.floor(w * 0.10); x < Math.floor(w * 0.90); x += stepX) {
        const idx = (y * w + x) * 4;
        const r = imgData[idx];
        const g = imgData[idx + 1];
        const b = imgData[idx + 2];
        totalSampled++;

        // 1. PSA Red Border signature (handles both daylight and warm indoor lighting)
        if (r > 150 && r - g > 55 && r - b > 55 && r > g * 1.5) {
          redBorderPixels++;
        }

        // 2. CGC Blue Header bar signature
        if (relY < 0.45 && b > 110 && b - r > 35 && b - g > 10) {
          blueHeaderPixels++;
        }
      }
    }

    if (totalSampled === 0) return null;

    const redRatio = redBorderPixels / totalSampled;
    const blueRatio = blueHeaderPixels / totalSampled;

    if (redRatio > 0.032) {
      return "psa";
    }

    if (blueRatio > 0.06 && hasFrontBarcode) {
      return "cgc";
    }

    return null;
  } catch (e) {
    return null;
  }
}

// Integral-Image Soft Local Illumination Normalization
// Flattens dark metallic BGS shadows, plastic glare, and uneven wall/desk lighting into a uniform white background
// while preserving smooth anti-aliased grayscale glyph edges for Tesseract's LSTM neural network
function applySoftLocalNormalization(canvas, windowRatio = 0.09) {
  try {
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const w = canvas.width;
    const h = canvas.height;
    const imgData = ctx.getImageData(0, 0, w, h);
    const d = imgData.data;

    const gray = new Uint8Array(w * h);
    const integral = new Float64Array((w + 1) * (h + 1));

    for (let y = 0; y < h; y++) {
      let rowSum = 0;
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        const lum = Math.round(0.299 * d[idx] + 0.587 * d[idx + 1] + 0.114 * d[idx + 2]);
        gray[y * w + x] = lum;
        rowSum += lum;
        integral[(y + 1) * (w + 1) + (x + 1)] = integral[y * (w + 1) + (x + 1)] + rowSum;
      }
    }

    const radius = Math.max(14, Math.floor(Math.min(w, h) * windowRatio));

    for (let y = 0; y < h; y++) {
      const y1 = Math.max(0, y - radius);
      const y2 = Math.min(h - 1, y + radius);
      for (let x = 0; x < w; x++) {
        const x1 = Math.max(0, x - radius);
        const x2 = Math.min(w - 1, x + radius);
        const count = (x2 - x1 + 1) * (y2 - y1 + 1);
        const sum =
          integral[(y2 + 1) * (w + 1) + (x2 + 1)] -
          integral[y1 * (w + 1) + (x2 + 1)] -
          integral[(y2 + 1) * (w + 1) + x1] +
          integral[y1 * (w + 1) + x1];
        const localMean = Math.max(30, sum / count);
        const lum = gray[y * w + x];

        const ratio = lum / localMean;
        let val;
        if (ratio >= 0.94) {
          val = 255;
        } else if (ratio <= 0.55) {
          val = 0;
        } else {
          val = Math.round(((ratio - 0.55) / (0.94 - 0.55)) * 255);
        }

        const idx = (y * w + x) * 4;
        d[idx] = val;
        d[idx + 1] = val;
        d[idx + 2] = val;
      }
    }

    ctx.putImageData(imgData, 0, 0);
  } catch (e) {
    // Non-fatal
  }
}

// Enhances contrast and applies unsharp-mask sharpening to recover blurry, low-quality, or reflective photos
function applyAutoLevelsAndSharpen(canvas) {
  try {
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const w = canvas.width;
    const h = canvas.height;
    const imgData = ctx.getImageData(0, 0, w, h);
    const d = imgData.data;

    let minLum = 255;
    let maxLum = 0;
    const lums = new Uint8Array(w * h);

    for (let i = 0, j = 0; i < d.length; i += 4, j++) {
      const lum = Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
      lums[j] = lum;
      if (lum < minLum) minLum = lum;
      if (lum > maxLum) maxLum = lum;
    }

    const range = Math.max(20, maxLum - minLum);

    for (let i = 0, j = 0; i < d.length; i += 4, j++) {
      let norm = Math.round(((lums[j] - minLum) / range) * 255);
      norm = Math.max(0, Math.min(255, norm));
      const enhanced = norm < 128 ? (norm * norm) / 128 : 255 - ((255 - norm) * (255 - norm)) / 128;
      d[i] = enhanced;
      d[i + 1] = enhanced;
      d[i + 2] = enhanced;
    }

    const copy = new Uint8ClampedArray(d);
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const idx = (y * w + x) * 4;
        const center = copy[idx];
        const up = copy[((y - 1) * w + x) * 4];
        const down = copy[((y + 1) * w + x) * 4];
        const left = copy[(y * w + (x - 1)) * 4];
        const right = copy[(y * w + (x + 1)) * 4];

        const sharpened = Math.max(0, Math.min(255, 5 * center - up - down - left - right));
        d[idx] = sharpened;
        d[idx + 1] = sharpened;
        d[idx + 2] = sharpened;
      }
    }

    ctx.putImageData(imgData, 0, 0);
  } catch (e) {
    // Non-fatal
  }
}

// Scans for barcodes using native BarcodeDetector across all formats (returns array)
async function scanNativeBarcodes(canvasOrImg) {
  if (typeof BarcodeDetector === "undefined") return [];
  const results = [];
  try {
    const detector = new BarcodeDetector({
      formats: ["code_128", "code_39", "qr_code", "data_matrix"],
    });
    const detected = await detector.detect(canvasOrImg);
    if (!detected || !detected.length) return [];

    for (const b of detected) {
      const val = String(b.rawValue || "").trim();
      if (!val) continue;

      // 1. QR Code / URL lookups
      const tagUrlMatch = val.match(/(?:taggrading\.com\/(?:card|lookup)\/|tag#)([A-Za-z0-9]+)/i);
      if (tagUrlMatch) {
        results.push({
          company: "tag",
          certNumber: tagUrlMatch[1].toUpperCase(),
          method: "native_qr",
          raw: val,
        });
        continue;
      }

      const cgcUrlMatch = val.match(/cgcgrading\.com\/certlookup\/(?:cards\/)?(\d+)/i);
      if (cgcUrlMatch) {
        results.push({
          company: "cgc",
          certNumber: cgcUrlMatch[1],
          method: "native_qr",
          raw: val,
        });
        continue;
      }

      const psaUrlMatch = val.match(/psacard\.com\/cert\/(\d+)/i);
      if (psaUrlMatch) {
        results.push({
          company: "psa",
          certNumber: psaUrlMatch[1],
          method: "native_qr",
          raw: val,
        });
        continue;
      }

      const bgsUrlMatch = val.match(/beckett\.com\/.*item_id=(\d+)/i);
      if (bgsUrlMatch) {
        results.push({
          company: "bgs",
          certNumber: bgsUrlMatch[1],
          method: "native_qr",
          raw: val,
        });
        continue;
      }

      // 2. Linear barcodes (Code 128 / Code 39) — Note: EAN-13 excluded to avoid reading sleeve boxes in background
      const digitsOnly = val.replace(/\D/g, "");

      if (digitsOnly.length >= 8 && digitsOnly.length <= 11 && (digitsOnly.startsWith("00") || digitsOnly.startsWith("01"))) {
        results.push({
          company: "bgs",
          certNumber: digitsOnly,
          method: "native_barcode",
          raw: val,
        });
      } else if (GRADING_COMPANIES.cgc.isValidCert(digitsOnly)) {
        results.push({
          company: "cgc",
          certNumber: digitsOnly,
          method: "native_barcode",
          raw: val,
        });
      } else if (GRADING_COMPANIES.psa.isValidCert(digitsOnly)) {
        results.push({
          company: "psa",
          certNumber: digitsOnly,
          method: "native_barcode",
          raw: val,
        });
      }
    }
  } catch (e) {
    // ignore
  }
  return results;
}

// Scans for barcodes using ZXing library fallback
function scanZxingBarcodes(canvas) {
  if (typeof ZXing === "undefined" || !canvas) return [];
  const results = [];
  try {
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return [];
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const u8 = new Uint8ClampedArray(imgData.data.buffer);
    const luminanceSource = new ZXing.RGBLuminanceSource(u8, canvas.width, canvas.height);
    const binaryBitmap = new ZXing.BinaryBitmap(new ZXing.HybridBinarizer(luminanceSource));

    const reader = new ZXing.MultiFormatReader();
    const hints = new Map();
    hints.set(ZXing.DecodeHintType.POSSIBLE_FORMATS, [
      ZXing.BarcodeFormat.CODE_128,
      ZXing.BarcodeFormat.CODE_39,
      ZXing.BarcodeFormat.QR_CODE,
    ]);
    hints.set(ZXing.DecodeHintType.TRY_HARDER, true);

    const result = reader.decode(binaryBitmap, hints);
    if (result && result.getText()) {
      const val = result.getText().trim();

      const tagUrlMatch = val.match(/(?:taggrading\.com\/(?:card|lookup)\/|tag#)([A-Za-z0-9]+)/i);
      if (tagUrlMatch) {
        results.push({
          company: "tag",
          certNumber: tagUrlMatch[1].toUpperCase(),
          method: "zxing_qr",
          raw: val,
        });
      } else {
        const digitsOnly = val.replace(/\D/g, "");
        if (digitsOnly.length >= 8 && digitsOnly.length <= 11 && (digitsOnly.startsWith("00") || digitsOnly.startsWith("01"))) {
          results.push({ company: "bgs", certNumber: digitsOnly, method: "zxing_barcode", raw: val });
        } else if (digitsOnly.length >= 10 && digitsOnly.length <= 13) {
          results.push({ company: "cgc", certNumber: digitsOnly, method: "zxing_barcode", raw: val });
        } else if (digitsOnly.length >= 7 && digitsOnly.length <= 9) {
          results.push({ company: "psa", certNumber: digitsOnly, method: "zxing_barcode", raw: val });
        }
      }
    }
  } catch (e) {
    // ZXing throws if not found
  }
  return results;
}

// Extracts ALL certifications found in OCR text (handles multi-card layouts, PSA, CGC, BGS, TAG)
function extractAllCertsFromText(text, hintCompany = null, visualCompany = null) {
  if (!text) return [];

  // Normalize common OCR misreadings of leading zeros on metallic / reflective labels (e.g. OO16773995 -> 0016773995)
  const normalizedText = text
    .replace(/\b[O0oQ]{2,}(\d{6,10})\b/g, "00$1")
    .replace(/\b[O0oQ](\d{7,10})\b/g, "0$1")
    .replace(/\b(00\d*)[lI|](\d+)\b/g, "$11$2");

  const lines = normalizedText.split("\n").map((l) => l.trim()).filter(Boolean);
  const foundMap = new Map(); // coreNumericKey -> certObj

  // Note: docHasBgsText ONLY checks actual OCR text or explicit listing hintCompany, NEVER visual color alone
  const docHasBgsText =
    /\bbeckett\b|\bbgs\b|\bbvg\b|\bbccg\b|\bcentering\b|\bcorners\b|\bsurface\b|\bedges\b|\bsubgrade\b|\bpristine\b|ett®/i.test(
      normalizedText
    ) || hintCompany === "bgs";

  const docHasPsa =
    /\bpsa\b|\bpsacard\b|\bgem\s*mt\b/i.test(normalizedText) ||
    hintCompany === "psa" ||
    visualCompany === "psa";

  const docHasTag =
    /\btag\s*grading\b|\btaggrading\b/i.test(normalizedText) ||
    hintCompany === "tag";

  const docHasCgc =
    /\bcgc\b|\bguaranty\b|\bcsg\b/i.test(normalizedText) ||
    hintCompany === "cgc" ||
    visualCompany === "cgc";

  function addCert(company, rawCertNumber, confidence = "medium") {
    if (!rawCertNumber) return;
    let certNumber = String(rawCertNumber).trim();
    let resolvedCompany = company;

    // 1. Strip glued subgrade digits (e.g. "90016773995" or "860018356313" -> "0016773995" / "0018356313")
    const gluedBgsMatch = certNumber.match(/^\d{1,2}(00\d{8})$/);
    if (gluedBgsMatch) {
      certNumber = gluedBgsMatch[1];
      resolvedCompany = "bgs";
    }

    // 2. Universal BGS rule: any 8-11 digit number starting with 00 or 01 is ALWAYS BGS (Beckett), never CGC or PSA
    if (/^\d{8,11}$/.test(certNumber) && (certNumber.startsWith("00") || certNumber.startsWith("01"))) {
      resolvedCompany = "bgs";
    } else if (/^[1-9]\d{9,12}$/.test(certNumber) && !docHasBgsText) {
      // Any 10-13 digit number starting with 1-9 (e.g. 6046759053, 6167676195) is CGC
      resolvedCompany = "cgc";
    } else if (/^[1-9]\d{6,8}$/.test(certNumber) && !docHasBgsText) {
      // Any 7-9 digit number starting with 1-9 (e.g. 52726276, 173510730) is PSA unless explicit BGS text is present
      resolvedCompany = "psa";
    }

    // 3. If this is a BGS cert of 8 or 9 digits starting with 1 or 2 where OCR dropped the leading "00", pad to 10 digits
    if (resolvedCompany === "bgs" && /^\d{8,9}$/.test(certNumber)) {
      const stripped = certNumber.replace(/^0+/, "");
      if (stripped.length === 8 && (stripped.startsWith("1") || stripped.startsWith("2"))) {
        certNumber = "00" + stripped;
      }
    }

    // 4. Reject invalid TAG certs that do not contain at least 6 digits
    if (resolvedCompany === "tag" && !/\d{6,}/.test(certNumber)) {
      return;
    }

    // 5. Deduplicate by core numeric value
    const coreKey = /^\d+$/.test(certNumber) ? certNumber.replace(/^0+/, "") : certNumber.toUpperCase();
    if (!coreKey || coreKey.length < 6) return;

    const existing = foundMap.get(coreKey);
    if (existing) {
      if (certNumber.length > existing.certNumber.length || resolvedCompany === "bgs") {
        const bestCert = certNumber.length >= existing.certNumber.length ? certNumber : existing.certNumber;
        const bestComp = resolvedCompany === "bgs" || existing.company === "bgs" ? "bgs" : resolvedCompany;
        const compConfig = GRADING_COMPANIES[bestComp] || GRADING_COMPANIES.cgc;
        foundMap.set(coreKey, {
          company: compConfig.id,
          companyName: compConfig.name,
          badgeLabel: compConfig.badgeLabel,
          color: compConfig.color,
          bgColor: compConfig.bgColor,
          certNumber: bestCert,
          url: compConfig.getUrl(bestCert),
          confidence: "high",
          method: "ocr",
        });
      }
      return;
    }

    const compConfig = GRADING_COMPANIES[resolvedCompany] || GRADING_COMPANIES.cgc;
    foundMap.set(coreKey, {
      company: compConfig.id,
      companyName: compConfig.name,
      badgeLabel: compConfig.badgeLabel,
      color: compConfig.color,
      bgColor: compConfig.bgColor,
      certNumber: certNumber,
      url: compConfig.getUrl(certNumber),
      confidence,
      method: "ocr",
    });
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const windowText = lines.slice(Math.max(0, i - 3), Math.min(lines.length, i + 4)).join(" ").toLowerCase();

    // 1. 10 to 13 digits (BGS / CGC) — using non-digit boundaries so trailing/leading OCR noise letters don't block match
    const tenPlusMatches = line.match(/(?<!\d)\d{10,13}(?!\d)/g);
    if (tenPlusMatches) {
      for (const num of tenPlusMatches) {
        const isBgs =
          num.startsWith("00") ||
          num.startsWith("01") ||
          /^\d{1,2}00\d{8}$/.test(num) ||
          (docHasBgsText && num.length <= 11 && !docHasCgc);
        addCert(isBgs ? "bgs" : "cgc", num, "high");
      }
    }

    // 2. 7 to 9 digits (PSA / BGS)
    const shortMatches = line.match(/(?<![0-9#])\d{7,9}(?!\d)/g);
    if (shortMatches) {
      for (const num of shortMatches) {
        if (num.length === 4) continue;
        if (num.startsWith("00") || num.startsWith("01") || (docHasBgsText && !docHasPsa && num.length >= 8)) {
          addCert("bgs", num, "high");
        } else {
          addCert("psa", num, windowText.includes("psa") || docHasPsa ? "high" : "medium");
        }
      }
    }

    // 2b. Spaced serial numbers (only when no contiguous serial matched on this line)
    if (!tenPlusMatches && !shortMatches) {
      const spacedMatches = line.match(/(?<!\d)(?:\d[\s.-]?){8,12}\d(?!\d)/g);
      if (spacedMatches) {
        for (const rawSpaced of spacedMatches) {
          const cleaned = rawSpaced.replace(/[\s.-]/g, "");
          if (cleaned.length >= 8 && cleaned.length <= 13) {
            if (cleaned.startsWith("00") || cleaned.startsWith("01") || (docHasBgsText && !docHasCgc && cleaned.length <= 11)) {
              addCert("bgs", cleaned, "high");
            } else if (cleaned.length >= 10 && cleaned.length <= 13) {
              addCert("cgc", cleaned, "high");
            } else if (cleaned.length >= 7 && cleaned.length <= 9) {
              addCert("psa", cleaned, docHasPsa ? "high" : "medium");
            }
          }
        }
      }
    }

    // 3. TAG Certs: ONLY when TAG is present
    if (docHasTag) {
      const tagMatches = line.match(/\b([A-Z]?\d{6,8})\b/i);
      if (tagMatches && !/^O0/i.test(tagMatches[1])) {
        addCert("tag", tagMatches[1].toUpperCase(), "high");
      }
    }

    // 4. BGS Beckett serials labeled e.g. "Serial: 0012345678" or "NO. 12345678"
    if (docHasBgsText) {
      const bgsLabeled = line.match(/(?:SERIAL|NO\.?|#)[\s:#]*(\d{8,11})(?!\d)/i);
      if (bgsLabeled) {
        addCert("bgs", bgsLabeled[1], "high");
      }
    }
  }

  return Array.from(foundMap.values());
}

// Helper to crop a region from canvas with high-DPI scaling
function createRegionCropCanvas(sourceCanvas, rx, ry, rw, rh, targetWidth = 1000) {
  const x = Math.max(0, Math.floor(sourceCanvas.width * rx));
  const y = Math.max(0, Math.floor(sourceCanvas.height * ry));
  const w = Math.min(sourceCanvas.width - x, Math.floor(sourceCanvas.width * rw));
  const h = Math.min(sourceCanvas.height - y, Math.floor(sourceCanvas.height * rh));

  const out = document.createElement("canvas");
  const scale = Math.max(1.2, Math.min(3.2, targetWidth / Math.max(1, w)));
  out.width = Math.floor(w * scale);
  out.height = Math.floor(h * scale);

  const ctx = out.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(sourceCanvas, x, y, w, h, 0, 0, out.width, out.height);
  return out;
}

// Master image scanner function
async function processImage(rawImageUrl, hintCompany = null) {
  if (!rawImageUrl) return { success: false, reason: "no_url", engineVersion: ENGINE_VERSION };

  const imageUrl = upgradeUrlToHighRes(rawImageUrl);

  try {
    let blobUrl = null;
    let imgSourceUrl = imageUrl;

    if (imageUrl.startsWith("http://") || imageUrl.startsWith("https://")) {
      try {
        let response = await fetch(imageUrl);
        if (!response.ok && imageUrl !== rawImageUrl) {
          response = await fetch(rawImageUrl);
        }
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const blob = await response.blob();
        blobUrl = URL.createObjectURL(blob);
        imgSourceUrl = blobUrl;
      } catch (err) {
        imgSourceUrl = rawImageUrl;
      }
    }

    const img = await loadImage(imgSourceUrl);
    if (blobUrl) {
      URL.revokeObjectURL(blobUrl);
    }

    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;

    if (w < 60 || h < 60) {
      return { success: false, reason: "too_small", engineVersion: ENGINE_VERSION };
    }

    const allFoundCerts = new Map(); // coreKey -> certData
    let detectedAngle = null;
    let hasFrontBarcode = false;

    function registerCert(c, fallbackVisualCompany = null) {
      if (!c || !c.certNumber) return;
      let certNumber = String(c.certNumber).trim();
      let company = c.company || fallbackVisualCompany || hintCompany || "cgc";

      // Strip glued subgrade digits (e.g. "90016773995" -> "0016773995")
      const gluedBgsMatch = certNumber.match(/^\d{1,2}(00\d{8})$/);
      if (gluedBgsMatch) {
        certNumber = gluedBgsMatch[1];
        company = "bgs";
      }

      // Enforce strict prefix/length rules
      if (/^\d{8,11}$/.test(certNumber) && (certNumber.startsWith("00") || certNumber.startsWith("01"))) {
        company = "bgs";
      } else if (/^[1-9]\d{9,12}$/.test(certNumber) && hintCompany !== "bgs") {
        company = "cgc";
      } else if (/^[1-9]\d{6,8}$/.test(certNumber) && company !== "bgs") {
        company = "psa";
      }

      if (company === "bgs" && /^\d{8,9}$/.test(certNumber)) {
        const stripped = certNumber.replace(/^0+/, "");
        if (stripped.length === 8 && (stripped.startsWith("1") || stripped.startsWith("2"))) {
          certNumber = "00" + stripped;
        }
      }

      if (company === "tag" && !/\d{6,}/.test(certNumber)) {
        return;
      }

      const coreKey = /^\d+$/.test(certNumber) ? certNumber.replace(/^0+/, "") : certNumber.toUpperCase();
      if (!coreKey || coreKey.length < 6) return;

      // Check if this 8-10 digit cert is the complete version of an earlier 7-digit partial OCR read (or vice-versa)
      for (const [existingKey] of allFoundCerts.entries()) {
        if (existingKey === coreKey) break;
        if (isOneCharDeletion(existingKey, coreKey)) {
          allFoundCerts.delete(existingKey);
          break;
        }
        if (isOneCharDeletion(coreKey, existingKey)) {
          return;
        }
      }

      const existing = allFoundCerts.get(coreKey);
      if (existing) {
        if (certNumber.length > existing.certNumber.length || company === "bgs") {
          const bestCert = certNumber.length >= existing.certNumber.length ? certNumber : existing.certNumber;
          const bestComp = company === "bgs" || existing.company === "bgs" ? "bgs" : company;
          const compConfig = GRADING_COMPANIES[bestComp] || GRADING_COMPANIES.cgc;
          allFoundCerts.set(coreKey, {
            company: compConfig.id,
            companyName: compConfig.name,
            badgeLabel: compConfig.badgeLabel,
            color: compConfig.color,
            bgColor: compConfig.bgColor,
            certNumber: bestCert,
            url: compConfig.getUrl(bestCert),
            method: c.method || existing.method || "ocr",
          });
        }
        return;
      }

      const compConfig = GRADING_COMPANIES[company] || GRADING_COMPANIES.cgc;
      allFoundCerts.set(coreKey, {
        company: compConfig.id,
        companyName: compConfig.name,
        badgeLabel: compConfig.badgeLabel,
        color: compConfig.color,
        bgColor: compConfig.bgColor,
        certNumber: certNumber,
        url: compConfig.getUrl(certNumber),
        method: c.method || "ocr",
      });
    }

    // Step 1: Multi-Angle Barcode Scanning (0°, 270°, 90°, 180°)
    const barcodeAngles = [0, 270, 90, 180];
    for (const angle of barcodeAngles) {
      const canvas = angle === 0 ? null : createRotatedCanvas(img, angle);
      const target = canvas || img;

      const nativeResults = await scanNativeBarcodes(target);
      for (const res of nativeResults) {
        hasFrontBarcode = true;
        registerCert(res);
        if (detectedAngle === null) detectedAngle = angle;
      }

      if (canvas) {
        const zxingResults = scanZxingBarcodes(canvas);
        for (const res of zxingResults) {
          hasFrontBarcode = true;
          registerCert(res);
          if (detectedAngle === null) detectedAngle = angle;
        }
      }
    }

    // Step 2: Multi-Zone OCR + Soft Local Illumination Normalization with Tesseract.js
    const worker = await getTesseractWorker();
    if (worker) {
      const shouldCheckRotated = w >= h * 0.90 || Boolean(hintCompany);
      const ocrAngles =
        detectedAngle !== null
          ? [detectedAngle]
          : shouldCheckRotated
            ? [0, 270, 90, 180]
            : [0];
      const isPreCroppedBanner = w > h * 1.45;

      for (const angle of ocrAngles) {
        const canvas = createRotatedCanvas(img, angle, 1500);

        if (isPreCroppedBanner && angle === 0) {
          const ocrDirect = await worker.recognize(canvas);
          const certsDirect = extractAllCertsFromText(ocrDirect?.data?.text || "", hintCompany, null);
          for (const c of certsDirect) registerCert(c);
          if (allFoundCerts.size === 0) {
            applySoftLocalNormalization(canvas, 0.09);
            const ocrDirectSoft = await worker.recognize(canvas);
            const certsDirectSoft = extractAllCertsFromText(ocrDirectSoft?.data?.text || "", hintCompany, null);
            for (const c of certsDirectSoft) registerCert(c);
          }
          if (allFoundCerts.size > 0) break;
        }

        const visualCompany = detectVisualSlabCompany(canvas, hasFrontBarcode);
        const effectiveHint = hintCompany || visualCompany;

        // PASS A1: Right-Side Label Crop (x: 38%-88%, y: 6%-32%) — Raw
        // Trims off far-right background clutter (x > 88%, e.g. speaker grilles) while covering slabs with top margins
        const brCanvas = createRegionCropCanvas(canvas, 0.38, 0.06, 0.50, 0.26, 1050);
        const ocrResBR = await worker.recognize(brCanvas);
        const textBR = ocrResBR?.data?.text || "";
        const certsBR = extractAllCertsFromText(textBR, effectiveHint, visualCompany);
        for (const c of certsBR) {
          registerCert(c, visualCompany);
        }

        // PASS A2: Right-Side Label Crop with Soft Local Illumination Normalization
        // Neutralizes dark metallic BGS silver/gold shadows and bright wall margins (e.g. Sabrina's Alakazam BGS 8.5)
        let textBRSoft = "";
        if (allFoundCerts.size === 0) {
          applySoftLocalNormalization(brCanvas, 0.09);
          const ocrResBRSoft = await worker.recognize(brCanvas);
          textBRSoft = ocrResBRSoft?.data?.text || "";
          const certsBRSoft = extractAllCertsFromText(textBRSoft, effectiveHint, visualCompany);
          for (const c of certsBRSoft) {
            registerCert(c, visualCompany);
          }
        }

        const hasEightPlusDigitCert = () =>
          Array.from(allFoundCerts.values()).some((c) => c.certNumber && c.certNumber.length >= 8);

        // PASS A3: Centered Full Header Crop (x: 12%-88%, y: 4%-33%) — Raw + Soft Local Normalization
        // Runs if no cert was found OR if PASS A1 only found a 7-digit read (in case 1 digit was dropped on a low-res margin image)
        let textHeader = "";
        if (!hasEightPlusDigitCert()) {
          const headerCanvas = createRegionCropCanvas(canvas, 0.08, 0.03, 0.84, 0.29, 1300);
          const ocrResHeader = await worker.recognize(headerCanvas);
          textHeader = ocrResHeader?.data?.text || "";
          const certsHeader = extractAllCertsFromText(textHeader, effectiveHint, visualCompany);
          for (const c of certsHeader) {
            registerCert(c, visualCompany);
          }

          if (allFoundCerts.size === 0) {
            applySoftLocalNormalization(headerCanvas, 0.09);
            const ocrResHeaderSoft = await worker.recognize(headerCanvas);
            const textHeaderSoft = ocrResHeaderSoft?.data?.text || "";
            textHeader += "\n" + textHeaderSoft;
            const certsHeaderSoft = extractAllCertsFromText(textHeaderSoft, effectiveHint, visualCompany);
            for (const c of certsHeaderSoft) {
              registerCert(c, visualCompany);
            }
          }
        }

        // PASS A4: Edge-to-Edge Wide Header Crop (x: 4%-96%, y: 3%-28%) for close-up crops
        if (allFoundCerts.size === 0 && angle === 0) {
          const wideCanvas = createRegionCropCanvas(canvas, 0.04, 0.03, 0.92, 0.25, 1300);
          const ocrResWide = await worker.recognize(wideCanvas);
          const textWide = ocrResWide?.data?.text || "";
          textHeader += "\n" + textWide;
          const certsWide = extractAllCertsFromText(textWide, effectiveHint, visualCompany);
          for (const c of certsWide) {
            registerCert(c, visualCompany);
          }

          if (allFoundCerts.size === 0) {
            applyAutoLevelsAndSharpen(wideCanvas);
            const ocrResWideSharp = await worker.recognize(wideCanvas);
            const certsWideSharp = extractAllCertsFromText(ocrResWideSharp?.data?.text || "", effectiveHint, visualCompany);
            for (const c of certsWideSharp) {
              registerCert(c, visualCompany);
            }
          }
        }

        const combinedHeaderText = (textBR + "\n" + textBRSoft + "\n" + textHeader).toLowerCase();
        const looksLikeSlab =
          Boolean(effectiveHint) ||
          /\b(cgc|psa|bgs|beckett|mint|gem|pristine|centering|corners|surface|edges|guaranty|pokemon|199\d|20\d\d)\b/i.test(
            combinedHeaderText
          ) ||
          (combinedHeaderText.match(/\d/g) || []).length >= 5;

        // PASS B: Full-frame OCR on rotated image (vital for multiple cards in one photo!)
        if ((allFoundCerts.size === 0 && looksLikeSlab) || w > h) {
          const ocrResFull = await worker.recognize(canvas);
          const textFull = ocrResFull?.data?.text || "";
          const certsFull = extractAllCertsFromText(textFull, effectiveHint, visualCompany);
          for (const c of certsFull) {
            registerCert(c, visualCompany);
          }
        }

        if (allFoundCerts.size > 0) {
          break;
        }
      }
    }

    const certsList = Array.from(allFoundCerts.values());
    if (certsList.length > 0) {
      return {
        success: true,
        engineVersion: ENGINE_VERSION,
        certs: certsList,
        company: certsList[0].company,
        companyName: certsList[0].companyName,
        badgeLabel: certsList[0].badgeLabel,
        color: certsList[0].color,
        bgColor: certsList[0].bgColor,
        certNumber: certsList[0].certNumber,
        url: certsList[0].url,
        method: certsList[0].method,
      };
    }

    return { success: false, reason: "not_a_graded_slab", engineVersion: ENGINE_VERSION };
  } catch (err) {
    return { success: false, error: err.message || String(err), engineVersion: ENGINE_VERSION };
  }
}

// Listen for messages from background script
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === "SCAN_IMAGE_OFFSCREEN") {
    processImage(msg.imageUrl, msg.hintCompany).then((result) => {
      sendResponse(result);
    });
    return true;
  }
});
