# Graded Cards - Certificate Lookup 🔍

**Graded Cards - Certificate Lookup** is an open-source Google Chrome Extension (Manifest V3) that detects graded trading card slabs (**PSA**, **CGC Cards**, **Beckett / BGS**, **TAG Grading**, **PCA Grade**) **on hover** across **any website** — including **Google Images**, **eBay**, **Instagram**, **Facebook**, **Cardmarket**, **Vinted**, **Reddit**, **X/Twitter**, and standalone image tabs.

All barcode, QR code, and OCR recognition runs **100% locally in your browser** via WebAssembly (`Tesseract.js` + `ZXing` + Chrome `BarcodeDetector`). No images or browsing data are ever sent to external servers.

---

## 🌟 Key Features

1. **Instant On-Hover Detection (Zero Background Lag)**:
   * Activates **only when you hover your mouse over a card image** — zero background CPU usage while browsing.
   * Displays a subtle `⏳ Scanning cert…` indicator on the hovered card and transforms it within ~0.5–1.2 seconds into a clickable, color-coded verification badge (`PSA #70578270 ↗`, `BGS #0018356313 ↗`, `CGC #6046759053 ↗`, etc.).
   * Works seamlessly even through transparent image overlays on **Instagram**, **Google Images**, **Facebook**, and **eBay**.

2. **Works on Any Website & Image Format**:
   * **Google Images & Search**: Supports inline `data:image/jpeg;base64` previews, side-panel high-res upgrades, and `?imgurl=` full-resolution links.
   * **Instagram & Facebook**: Automatically handles `blob:` URLs, `srcset` high-DPI candidates, and signed CDN images (`cdninstagram.com`, `fbcdn.net`).
   * **eBay & Vinted**: Automatically upscales low-resolution thumbnails (`/s-l500.webp` → `/s-l1600.webp`) before running barcode & OCR analysis.

3. **Multi-Orientation (0°, 90°, 180°, 270°) & Multi-Slab Support**:
   * Detects cards whether they are vertical, horizontal (rotated 90° or 270°), or upside-down (180°).
   * If a single photo contains multiple graded cards, it extracts **every unique certification number** and renders a vertical stack of clickable badges for each slab.

4. **Advanced Vision & OCR Engine (v3.2)**:
   * **Multi-Engine Barcode & QR Scanner**: Combines Chrome's native `BarcodeDetector` (Code-128, Code-39, QR Code) with a local `ZXing` fallback.
   * **Soft Local Illumination Normalization**: Uses a 2D integral image to flatten dark brushed-silver/gold **Beckett (BGS)** metallic labels and bright wall margins while preserving smooth anti-aliased glyph edges for `Tesseract.js` LSTM recognition.
   * **Smart Company Disambiguation**:
     * 🔴 **PSA**: 7–9 digit certifications (e.g., `#52726276`, `#70578270`, `#173510730`) + red border signature.
     * 🟡 **Beckett (BGS)**: 10-digit `00`/`01`-prefixed serial numbers (e.g., `#0018356313`, `#0016773995`) + Beckett subgrade layout detection.
     * 🔵 **CGC Cards**: 10–13 digit certifications (e.g., `#6046759053`) + blue header signature.
     * 💎 **TAG Grading**: QR code and alphanumeric TAG serial lookup.

---

## 📁 Supported Grading Companies

* **PSA**: `https://www.psacard.com/cert/{certNumber}/`
* **Beckett (BGS)**: `https://www.beckett.com/grading/card-lookup?item_id={certNumber}&item_type=BGS`
* **CGC Cards**: `https://www.cgcgrading.com/certlookup/cards/{certNumber}/`
* **TAG Grading**: `https://my.taggrading.com/card/{certNumber}`
* **PCA Grade**: `https://pca-grade.com/cert/{certNumber}`

---

## 🚀 Installation (Developer Mode)

1. Clone or download this repository.
2. Open Google Chrome and navigate to `chrome://extensions/`.
3. Enable **"Developer mode"** in the top-right corner.
4. Click **"Load unpacked"** and select the repository folder.
5. Hover your mouse over any graded card image on any website to verify its certificate!

---

## 🔒 Privacy

* **100% Local Processing**: All barcode decoding and OCR text recognition run locally inside your browser's Offscreen Document using bundled WebAssembly libraries (`lib/tesseract.min.js`, `lib/tesseract-core-lstm.wasm`, `lib/zxing.min.js`).
* **Zero Telemetry**: No analytics, no tracking scripts, and no external API calls. Recent lookups are stored exclusively in your local `chrome.storage.local` and can be cleared at any time from the popup.

---

## 📄 License

Released under the [MIT License](LICENSE).
