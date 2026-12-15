// Service worker: starts the selector, captures the tab, delegates OCR to the offscreen page.

chrome.action.onClicked.addListener(async (tab) => {
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
  } catch (e) {
    console.warn('Cannot run on this page (chrome:// pages and the Web Store are blocked):', e);
  }
});

async function ensureOffscreen() {
  const exists = await chrome.offscreen.hasDocument();
  if (exists) return;
  await chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['WORKERS'],
    justification: 'Run the Tesseract OCR web worker'
  });
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.target === 'offscreen' || msg.type !== 'snap-region') return;

  (async () => {
    try {
      console.log('[bg] capturing tab');
      const dataUrl = await chrome.tabs.captureVisibleTab(sender.tab.windowId, { format: 'png' });
      console.log('[bg] captured, creating offscreen');
      await ensureOffscreen();
      console.log('[bg] offscreen ready, sending OCR request');
      const result = await chrome.runtime.sendMessage({
        target: 'offscreen',
        type: 'ocr',
        dataUrl,
        rect: msg.rect,
        dpr: msg.dpr
      });
      console.log('[bg] OCR result', result);
      sendResponse(result || { ok: false, error: 'No response from OCR page (offscreen did not reply)' });
    } catch (e) {
      sendResponse({ ok: false, error: String(e) });
    }
  })();

  return true; // keep the channel open for the async response
});
