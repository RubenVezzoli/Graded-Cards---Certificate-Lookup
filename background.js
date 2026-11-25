// Cert Lookup Extension — Background Service Worker (v3.2)
// Orchestrates Offscreen Document for Barcode/OCR, Context Menus, Tab Re-injection, and Storage

const RECENT_CERTS_KEY = "recentCertLookups";
const MAX_RECENT = 30;

let creatingOffscreenPromise = null;
let offscreenInitializedVersion = false;

async function ensureOffscreenDocument() {
  if (chrome.offscreen && chrome.offscreen.hasDocument) {
    const hasDoc = await chrome.offscreen.hasDocument();
    if (hasDoc) {
      if (offscreenInitializedVersion) return;
      try {
        await chrome.offscreen.closeDocument();
      } catch (e) {
        // ignore
      }
    }
  }
  if (creatingOffscreenPromise) {
    await creatingOffscreenPromise;
    return;
  }
  creatingOffscreenPromise = chrome.offscreen.createDocument({
    url: "offscreen.html?v=3.2",
    reasons: ["BLOBS", "DOM_PARSER"],
    justification: "Analyze trading card slab images for barcodes, visual case signatures, and cert numbers",
  });
  await creatingOffscreenPromise;
  offscreenInitializedVersion = true;
  creatingOffscreenPromise = null;
}

async function saveRecentLookup(certData) {
  if (!certData) return;
  const list = certData.certs && certData.certs.length > 0 ? certData.certs : [certData];
  try {
    const data = await chrome.storage.local.get([RECENT_CERTS_KEY]);
    let recents = (data && data[RECENT_CERTS_KEY]) || [];
    for (const item of list) {
      if (!item || !item.certNumber) continue;
      recents = recents.filter((r) => r.certNumber !== item.certNumber);
      recents.unshift({
        ...item,
        timestamp: Date.now(),
      });
    }
    if (recents.length > MAX_RECENT) recents.length = MAX_RECENT;
    await chrome.storage.local.set({ [RECENT_CERTS_KEY]: recents });
  } catch (e) {
    // Non-fatal
  }
}

// Re-injects content.css and content.js into already-open HTTP/HTTPS tabs on install/reload
async function reinjectOpenTabs() {
  if (!chrome.scripting || !chrome.tabs) return;
  try {
    const tabs = await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });
    for (const tab of tabs) {
      if (!tab.id) continue;
      try {
        await chrome.scripting.insertCSS({
          target: { tabId: tab.id },
          files: ["content.css"],
        });
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          files: ["content.js"],
        });
      } catch (e) {
        // Restricted tab (e.g. Chrome Web Store), ignore
      }
    }
  } catch (e) {
    // ignore
  }
}

// Context Menu: "Verify Card Certification (PSA / CGC / BGS / TAG)"
chrome.runtime.onInstalled.addListener(async () => {
  try {
    if (chrome.offscreen && (await chrome.offscreen.hasDocument())) {
      await chrome.offscreen.closeDocument();
    }
  } catch (e) {
    // ignore
  }
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "lookup-cert-image",
      title: "🔍 Verify Card Certification (PSA / CGC / BGS / TAG)",
      contexts: ["image"],
    });
  });
  await reinjectOpenTabs();
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === "lookup-cert-image" && info.srcUrl) {
    await ensureOffscreenDocument();
    chrome.runtime.sendMessage(
      { type: "SCAN_IMAGE_OFFSCREEN", imageUrl: info.srcUrl },
      async (result) => {
        if (chrome.runtime.lastError) return;
        if (result && result.success) {
          saveRecentLookup(result);
          const certsList = result.certs && result.certs.length > 0 ? result.certs : [result];
          for (const c of certsList) {
            if (c.url) chrome.tabs.create({ url: c.url });
          }
        } else {
          if (tab && tab.id) {
            chrome.tabs
              .sendMessage(tab.id, {
                type: "NOTIFY_SCAN_FAILED",
                imageUrl: info.srcUrl,
              })
              .catch(() => {});
          }
        }
      }
    );
  }
});

// Runtime messages listener from content scripts and popup
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === "SCAN_IMAGE") {
    (async () => {
      try {
        await ensureOffscreenDocument();
        chrome.runtime.sendMessage(
          {
            type: "SCAN_IMAGE_OFFSCREEN",
            imageUrl: msg.imageUrl,
            hintCompany: msg.hintCompany || null,
          },
          (res) => {
            if (chrome.runtime.lastError) {
              sendResponse({ success: false, error: chrome.runtime.lastError.message });
              return;
            }
            if (res && res.success) {
              saveRecentLookup(res);
            }
            sendResponse(res || { success: false });
          }
        );
      } catch (err) {
        sendResponse({ success: false, error: err.message || String(err) });
      }
    })();
    return true;
  }

  if (msg.type === "SAVE_RECENT_LOOKUP") {
    saveRecentLookup(msg.payload).then(() => sendResponse({ success: true }));
    return true;
  }

  if (msg.type === "GET_RECENT_LOOKUPS") {
    chrome.storage.local.get([RECENT_CERTS_KEY], (data) => {
      sendResponse((data && data[RECENT_CERTS_KEY]) || []);
    });
    return true;
  }

  if (msg.type === "CLEAR_RECENT_LOOKUPS") {
    chrome.storage.local.set({ [RECENT_CERTS_KEY]: [] }, () => {
      sendResponse([]);
    });
    return true;
  }
});
