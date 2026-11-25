// Cert Lookup Extension — Popup Controller (v3.2)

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

document.addEventListener("DOMContentLoaded", () => {
  const form = document.getElementById("lookupForm");
  const companySelect = document.getElementById("companySelect");
  const certInput = document.getElementById("certInput");
  const autoScanToggle = document.getElementById("autoScanToggle");
  const recentList = document.getElementById("recentList");
  const emptyHistoryMsg = document.getElementById("emptyHistoryMsg");
  const clearHistoryBtn = document.getElementById("clearHistoryBtn");

  // Load hover-scan setting
  chrome.storage.local.get(["autoScanEnabled"], (data) => {
    if (typeof data.autoScanEnabled === "boolean") {
      autoScanToggle.checked = data.autoScanEnabled;
    }
  });

  autoScanToggle.addEventListener("change", () => {
    chrome.storage.local.set({ autoScanEnabled: autoScanToggle.checked });
  });

  // Handle direct lookup form
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const rawVal = certInput.value.trim();
    const company = companySelect.value || "psa";

    // Format cert value (alphanumeric for TAG, digits for others)
    let certNumber = rawVal;
    if (company === "tag") {
      certNumber = rawVal.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
    } else {
      certNumber = rawVal.replace(/\D/g, "");
    }
    if (!certNumber) return;

    const getUrl = GRADING_URLS[company] || GRADING_URLS.psa;
    const url = getUrl(certNumber);

    // Save to recents
    chrome.runtime.sendMessage({
      type: "SAVE_RECENT_LOOKUP",
      payload: {
        company,
        companyName: COMPANY_NAMES[company],
        badgeLabel: company.toUpperCase(),
        certNumber,
        url,
        timestamp: Date.now(),
      },
    });

    // Open verification page in new tab
    chrome.tabs.create({ url });
  });

  // Render recent lookups
  function renderRecents(recents) {
    if (!recents || !recents.length) {
      recentList.innerHTML = "";
      recentList.appendChild(emptyHistoryMsg);
      return;
    }

    recentList.innerHTML = recents
      .map((item) => {
        const comp = item.company || "cgc";
        const label = item.badgeLabel || comp.toUpperCase();
        return `
          <a href="${item.url}" target="_blank" class="recent-item" title="Open ${item.companyName || label} certificate">
            <div class="recent-left">
              <span class="recent-tag ${comp}">${label}</span>
              <span class="recent-cert">#${item.certNumber}</span>
            </div>
            <span class="recent-arrow">↗</span>
          </a>
        `;
      })
      .join("");
  }

  function loadRecents() {
    chrome.runtime.sendMessage({ type: "GET_RECENT_LOOKUPS" }, (recents) => {
      if (chrome.runtime.lastError) return;
      renderRecents(recents);
    });
  }

  clearHistoryBtn.addEventListener("click", () => {
    chrome.runtime.sendMessage({ type: "CLEAR_RECENT_LOOKUPS" }, () => {
      renderRecents([]);
    });
  });

  loadRecents();
});
