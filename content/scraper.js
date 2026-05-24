/**
 * AutoFill Coupons - Smart AI Content Scraper (v2.0 - Simplified)
 * Injected on demand to extract and clean DOM text for AI processing.
 * Extracts the full page context (excluding scripts, styles, and heavy tags) 
 * for robust Gemini parsing.
 */

(function () {
  if (window.hasCouponScraperInjected) {
    setupListener();
    return;
  }
  window.hasCouponScraperInjected = true;
  setupListener();

  function setupListener() {
    chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
      if (request.action === 'SCRAPE_COUPONS') {
        try {
          const pageData = performCleanTextExtraction();
          sendResponse({ 
            success: true, 
            pageText: pageData.text,
            url: window.location.href,
            domain: window.location.hostname,
            title: document.title
          });
        } catch (err) {
          sendResponse({ success: false, message: `Scraper Clean Error: ${err.message}` });
        }
      }
      return true; // Keep channel open
    });
  }

  /**
   * Retrieves the raw page text payload without filtering anything.
   * Let the Gemini AI handle the complete raw DOM innerText context on its end.
   * @returns {Object} Complete raw page text
   */
  function performCleanTextExtraction() {
    const rawText = document.body.innerText || document.body.textContent || '';
    
    // Highlight the scanning sequence overlay
    showScanningEffect();

    return {
      text: rawText.trim()
    };
  }

  /**
   * Triggers a subtle scanning overlay on screen
   */
  function showScanningEffect() {
    const overlay = document.createElement('div');
    overlay.style.position = 'fixed';
    overlay.style.top = '0';
    overlay.style.left = '0';
    overlay.style.width = '100vw';
    overlay.style.height = '100vh';
    overlay.style.background = 'rgba(139, 92, 246, 0.08)';
    overlay.style.backdropFilter = 'blur(1px)';
    overlay.style.zIndex = '99999999';
    overlay.style.pointerEvents = 'none';
    overlay.style.transition = 'opacity 0.6s ease';
    overlay.style.opacity = '1';
    
    const scannerBar = document.createElement('div');
    scannerBar.style.position = 'absolute';
    scannerBar.style.top = '0';
    scannerBar.style.left = '0';
    scannerBar.style.width = '100%';
    scannerBar.style.height = '4px';
    scannerBar.style.background = 'linear-gradient(90deg, transparent, #8B5CF6, transparent)';
    scannerBar.style.boxShadow = '0 0 10px #8B5CF6';
    scannerBar.style.transition = 'top 1.2s cubic-bezier(0.4, 0, 0.2, 1)';
    overlay.appendChild(scannerBar);
    
    document.body.appendChild(overlay);
    
    setTimeout(() => {
      scannerBar.style.top = '100%';
    }, 100);
    
    setTimeout(() => {
      overlay.style.opacity = '0';
      setTimeout(() => overlay.remove(), 600);
    }, 1500);
  }
})();
