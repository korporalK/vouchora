/**
 * AutoFill Coupons - AI Popup Controller
 * Coordinates scraping text pipelines, Gemini API querying, editable review cards, and Google Sheets sync.
 */

document.addEventListener('DOMContentLoaded', async () => {
  // Navigation & Panels
  const tabButtons = document.querySelectorAll('.tab-btn');
  const tabPanels = document.querySelectorAll('.tab-panel');
  const activeList = document.getElementById('active-coupons-list');
  const historyList = document.getElementById('history-coupons-list');
  
  // Scraper & Headers
  const btnQuickScrape = document.getElementById('btn-quick-scrape');
  const currentPlatformTag = document.getElementById('current-platform-tag');
  const statusPulse = document.getElementById('status-pulse');
  
  // Forms & Filters
  const searchInput = document.getElementById('search-input');
  const btnRefresh = document.getElementById('btn-refresh');
  const addForm = document.getElementById('add-coupon-form');
  const settingsForm = document.getElementById('settings-form');
  const btnClearHistory = document.getElementById('btn-clear-history');
  
  // Review Overlay Panel
  const aiReviewPanel = document.getElementById('ai-review-panel');
  const aiReviewList = document.getElementById('ai-review-list');
  const btnCancelReview = document.getElementById('btn-cancel-review');
  const btnSaveReview = document.getElementById('btn-save-review');

  // Toasts
  const toast = document.getElementById('toast');
  const toastMessage = document.getElementById('toast-message');

  // App State Variables
  let currentActiveTab = null;
  let allCoupons = [];
  let credentials = { geminiKey: '', sheetUrl: '' };
  let pendingExtractedCoupons = []; // Holds items currently under review

  // 1. Initialize and Load Credentials
  credentials = await window.CouponUtils.getSettings();
  document.getElementById('set-gemini-key').value = credentials.geminiKey || '';
  document.getElementById('set-sheet-url').value = credentials.sheetUrl || '';
  document.getElementById('set-sync-token').value = credentials.syncToken || '';
  document.getElementById('set-show-bubble').checked = credentials.showSidebarBubble !== false;
  document.getElementById('set-theme-toggle').checked = credentials.theme !== 'light';

  // Apply theme globally inside popup body at startup
  applyTheme(credentials.theme);

  // Update online status in header based on Sheet URL presence
  updateOnlineStatus(credentials.sheetUrl);

  // Load contextual active tab
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tabs && tabs[0]) {
    currentActiveTab = tabs[0];
    const platformKey = window.CouponUtils.detectPlatform(currentActiveTab.url);
    
    if (platformKey === 'amazon' || platformKey === 'flipkart') {
      currentPlatformTag.textContent = `${platformKey.toUpperCase()} WALLET`;
    }
  }

  // 2. Perform initial background Google Sheets Sync
  await syncAndRender();

  // Listen for storage changes to reactively update popup list when background/sidebar updates data
  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      console.log('%c[Popup Storage Sync] Local storage change detected:', 'color: #8B5CF6; font-weight: bold;', changes);
      if (area === 'local') {
        if (changes['coupon_records']) {
          console.log('%c[Popup Storage Sync] Coupons updated! Re-rendering lists...', 'color: #10B981; font-weight: bold;');
          allCoupons = changes['coupon_records'].newValue || [];
          renderActiveCoupons();
          renderHistoryCoupons();
        }
        if (changes['extension_settings']) {
          console.log('%c[Popup Storage Sync] Settings updated! Re-applying theme...', 'color: #3B82F6; font-weight: bold;');
          credentials = changes['extension_settings'].newValue || {};
          applyTheme(credentials.theme);
          
          // Sync checkbox values to match
          const themeToggle = document.getElementById('set-theme-toggle');
          if (themeToggle) themeToggle.checked = credentials.theme !== 'light';
          const bubbleToggle = document.getElementById('set-show-bubble');
          if (bubbleToggle) bubbleToggle.checked = credentials.showSidebarBubble !== false;
        }
      }
    });
  }

  // Tab Navigation Handler
  tabButtons.forEach(btn => {
    btn.addEventListener('click', () => {
      const targetTab = btn.getAttribute('data-tab');
      
      tabButtons.forEach(b => b.classList.remove('active'));
      tabPanels.forEach(p => p.classList.remove('active'));
      
      btn.classList.add('active');
      document.getElementById(targetTab).classList.add('active');
    });
  });

  // Search input handler
  searchInput.addEventListener('input', renderActiveCoupons);

  // Toggle Sidebar Wallet manual trigger
  const btnToggleSidebar = document.getElementById('btn-toggle-sidebar');
  if (btnToggleSidebar) {
    btnToggleSidebar.addEventListener('click', async () => {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tabs && tabs[0]) {
        const tabId = tabs[0].id;
        chrome.tabs.sendMessage(tabId, { action: 'TOGGLE_SIDEBAR' }, async (res) => {
          if (chrome.runtime.lastError || !res || !res.success) {
            // Sidebar is not active or hasn't loaded. Attempt dynamic script injection.
            try {
              await chrome.scripting.executeScript({
                target: { tabId: tabId },
                files: ['utils.js', 'content/sidebar.js']
              });
              
              // Wait briefly for the script to initialize and render the shadow DOM
              setTimeout(() => {
                chrome.tabs.sendMessage(tabId, { action: 'TOGGLE_SIDEBAR' }, (secondRes) => {
                  if (chrome.runtime.lastError || !secondRes || !secondRes.success) {
                    showToast('Could not open sidebar wallet on this page.');
                  } else {
                    showToast(secondRes.isOpen ? 'Sidebar Wallet opened!' : 'Sidebar Wallet closed.');
                  }
                });
              }, 200);
            } catch (injectErr) {
              console.error('Dynamic sidebar injection failed:', injectErr);
              showToast('Could not open sidebar wallet on this page.');
            }
          } else {
            showToast(res.isOpen ? 'Sidebar Wallet opened!' : 'Sidebar Wallet closed.');
          }
        });
      }
    });
  }

  // Refresh Sync Button
  btnRefresh.addEventListener('click', async () => {
    btnRefresh.classList.add('spinning');
    showToast('Syncing with Google Sheets...');
    await syncAndRender(true);
    btnRefresh.classList.remove('spinning');
    showToast('Sync Completed!');
  });

  // Settings Save Form Handler
  settingsForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const geminiKey = document.getElementById('set-gemini-key').value.trim();
    const sheetUrl = document.getElementById('set-sheet-url').value.trim();
    const syncToken = document.getElementById('set-sync-token').value.trim();
    const showSidebarBubble = document.getElementById('set-show-bubble').checked;
    const theme = document.getElementById('set-theme-toggle').checked ? 'dark' : 'light';

    credentials = await window.CouponUtils.saveSettings({ geminiKey, sheetUrl, syncToken, showSidebarBubble, theme });
    updateOnlineStatus(sheetUrl);
    applyTheme(theme);
    showToast('Settings saved successfully!');
    
    btnRefresh.click(); // Trigger sync
  });

  // Manual Save Form Handler
  addForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    
    const code = document.getElementById('form-code').value.trim();
    const pin = document.getElementById('form-pin').value.trim();
    const value = document.getElementById('form-value').value.trim() || 'N/A';
    const platform = document.getElementById('form-platform').value.trim().toLowerCase();
    const expiry = document.getElementById('form-expiry').value;

    if (!code) return;

    const newCoupon = {
      code,
      pin,
      platform,
      value,
      expiryDate: expiry || '',
      status: 'unredeemed',
      sourceSite: currentActiveTab ? new URL(currentActiveTab.url).hostname : 'manual',
      dateAdded: Date.now()
    };

    showToast('Syncing manually added coupon...');
    allCoupons = await window.CouponUtils.saveCoupons([newCoupon]);
    
    addForm.reset();
    tabButtons[0].click(); // Go to Active Tab
    await syncAndRender(true);
    showToast('Coupon saved to Sheets!');
  });

  // Smart Scrape button click handler
  btnQuickScrape.addEventListener('click', async () => {
    if (!credentials.geminiKey) {
      showToast('Error: Please input a Gemini API Key in Settings first.');
      tabButtons[3].click(); // Switch to Settings tab
      return;
    }

    btnQuickScrape.disabled = true;
    btnQuickScrape.textContent = 'Extracting DOM...';
    
    try {

      // 1. Inject content/scraper.js into active tab
      await chrome.scripting.executeScript({
        target: { tabId: currentActiveTab.id },
        files: ['content/scraper.js']
      });

      // 2. Fetch cleaned page text from content scraper script
      chrome.tabs.sendMessage(currentActiveTab.id, { action: 'SCRAPE_COUPONS' }, async (response) => {
        if (chrome.runtime.lastError || !response || !response.success) {
          showToast('Failed to parse text from active tab.');
          resetScrapeButton();
          return;
        }

        btnQuickScrape.textContent = 'Analyzing with AI...';
        
        // 3. Send text to Gemini API for Structured Extraction
        const extracted = await extractCouponsViaAI(response.pageText, response.domain);
        
        resetScrapeButton();

        if (extracted && extracted.length > 0) {
          openReviewOverlay(extracted);
        } else {
          showToast('Gemini could not locate any coupons in this text.');
        }
      });

    } catch (err) {
      console.error(err);
      showToast('Scraping workflow failed.');
      resetScrapeButton();
    }
  });

  // Review Cancel
  btnCancelReview.addEventListener('click', () => {
    aiReviewPanel.classList.add('hidden');
    pendingExtractedCoupons = [];
  });

  // Review Save & Upload
  btnSaveReview.addEventListener('click', async () => {
    const finalCoupons = [];
    const cards = aiReviewList.querySelectorAll('.review-item-card');
    
    cards.forEach(card => {
      // Skip cards flagged as rejected/excluded
      if (card.classList.contains('rejected')) return;
      
      const id = card.getAttribute('data-id');
      const code = card.querySelector('.edit-code').value.trim();
      const pin = card.querySelector('.edit-pin').value.trim();
      const value = card.querySelector('.edit-val').value.trim();
      const platform = card.querySelector('.edit-platform').value.trim().toLowerCase() || 'generic';
      const expiryDate = card.querySelector('.edit-expiry').value;
      const sourceSite = card.querySelector('.edit-source').value.trim() || 'Gyftr';

      if (code) {
        finalCoupons.push({
          id,
          code,
          pin,
          value: value || 'N/A',
          platform,
          expiryDate,
          status: 'unredeemed',
          sourceSite,
          dateAdded: Date.now()
        });
      }
    });

    if (finalCoupons.length === 0) {
      showToast('No coupons selected to save.');
      aiReviewPanel.classList.add('hidden');
      return;
    }

    btnSaveReview.disabled = true;
    btnSaveReview.textContent = 'Syncing...';
    
    showToast(`Uploading ${finalCoupons.length} coupons to Google Sheets...`);
    
    // Save locally & upload to Sheets
    allCoupons = await window.CouponUtils.saveCoupons(finalCoupons);
    
    btnSaveReview.disabled = false;
    btnSaveReview.textContent = 'Sync to Google Sheets';
    aiReviewPanel.classList.add('hidden');
    
    await syncAndRender(true);
    showToast('Coupons synced successfully!');
  });

  // Clear History Handler
  btnClearHistory.addEventListener('click', async () => {
    if (confirm('Clear all historical entries from cache? (Google Sheet records will remain unchanged)')) {
      const activeOnly = allCoupons.filter(c => c.status === 'unredeemed');
      await window.CouponUtils.saveCouponsLocally(activeOnly);
      allCoupons = activeOnly;
      renderHistoryCoupons();
      showToast('History cache cleared.');
    }
  });

  // 3. Gemini API Extraction Core Logic
  async function extractCouponsViaAI(pageText, domain) {
    const apiKey = credentials.geminiKey;
    // Call Gemini 3.1 Flash Lite (highly responsive, efficient, and precise model for text parsing)
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent?key=${apiKey}`;

    const promptText = `
You are an expert structural data extraction assistant. Clean text from a coupon/voucher website page (domain: ${domain}) will be provided.
Analyze the text and extract all purchased or available digital coupon/voucher records.

For each coupon found, extract:
- Code: The actual claim, voucher, or coupon code string (exclude spacing, clean letters and numbers).
- PIN: The security PIN, password, or verification code associated with the voucher code. If none exists, return "".
- Value: The voucher currency amount or discount value (e.g., '₹500', '₹2,000', '$25', '10% OFF').
- Validity: The expiry date. If you find one, normalize it to standard 'YYYY-MM-DD' string format. If none, return "".
- Source: Infer the exact website or merchant name where it was purchased (e.g. 'Gyftr', 'Woohoo', or default to '${domain}' if not found).
- Target Platform: Infer the exact e-commerce platform/website this voucher is intended to be redeemed at by analyzing the description or title (e.g., if it says 'Amazon Pay' or 'Amazon Fresh', return 'amazon'; if 'Flipkart e-Gift Card', return 'flipkart'; if 'Zepto Pass', return 'zepto'; if 'Blinkit Grocery', return 'blinkit'; if 'Swiggy Money', return 'swiggy'; etc.). Return it in all-lowercase. Do NOT limit to a predefined list—infer the actual lowercase merchant name (or 'generic' if completely unknown).

Provide the output as a strict JSON array conforming to this schema (do NOT wrap it in markdown code blocks, do NOT write markdown wrapping):
[
  {
    "code": "string",
    "pin": "string",
    "value": "string",
    "expiryDate": "string",
    "sourceSite": "string",
    "platform": "string"
  }
]
`;

    try {
      const response = await window.CouponUtils.fetchWithRetry(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              role: 'user',
              parts: [
                { text: promptText },
                { text: `Here is the clean text from the website:\n\n${pageText}` }
              ]
            }
          ],
          generationConfig: {
            responseMimeType: 'application/json'
          }
        })
      });

      const data = await response.json();
      
      if (data.candidates && data.candidates[0].content.parts[0].text) {
        const jsonText = data.candidates[0].content.parts[0].text.trim();
        // Parse results safely
        return JSON.parse(jsonText);
      }
    } catch (e) {
      console.error('Gemini API extraction failed:', e);
      showToast('Gemini API Error. Please verify your API key.');
    }
    return [];
  }

  // 4. AI Verification Review Overlay Mounting
  function openReviewOverlay(coupons) {
    pendingExtractedCoupons = coupons;
    aiReviewList.innerHTML = '';
    
    coupons.forEach((c, idx) => {
      const id = 'c_review_' + idx + '_' + Date.now();
      const card = document.createElement('div');
      card.className = 'review-item-card';
      card.setAttribute('data-id', id);
      card.setAttribute('data-source', c.sourceSite || 'Gyftr');
      
      card.innerHTML = `
        <div class="review-card-row">
          <div class="review-field-group" style="flex: 2;">
            <label>Coupon Code</label>
            <input type="text" class="edit-code" value="${c.code || ''}" required>
          </div>
          <div class="review-field-group">
            <label>Security PIN</label>
            <input type="text" class="edit-pin" value="${c.pin || ''}" placeholder="None">
          </div>
        </div>
        
        <div class="review-card-row">
          <div class="review-field-group">
            <label>Value</label>
            <input type="text" class="edit-val" value="${c.value || 'N/A'}" placeholder="e.g. ₹500">
          </div>
          <div class="review-field-group">
            <label>Source Site</label>
            <input type="text" class="edit-source" value="${c.sourceSite || 'Gyftr'}" placeholder="e.g. Gyftr">
          </div>
          <div class="review-field-group">
            <label>Target Site</label>
            <input type="text" class="edit-platform" value="${c.platform || 'generic'}" placeholder="e.g. amazon">
          </div>
        </div>
        
        <div class="review-card-row" style="align-items: flex-end;">
          <div class="review-field-group" style="flex: 1.5;">
            <label>Expiry Date</label>
            <input type="date" class="edit-expiry" value="${c.expiryDate || ''}">
          </div>
          <button class="btn-reject-card" style="height: 33px; margin-bottom: 1px;">Exclude</button>
        </div>
      `;

      // Wire Exclude/Reject toggle button
      const btnReject = card.querySelector('.btn-reject-card');
      btnReject.addEventListener('click', () => {
        card.classList.toggle('rejected');
        if (card.classList.contains('rejected')) {
          btnReject.textContent = 'Include';
          btnReject.style.background = 'rgba(16, 185, 129, 0.08)';
          btnReject.style.color = 'var(--secondary)';
          btnReject.style.borderColor = 'rgba(16, 185, 129, 0.15)';
        } else {
          btnReject.textContent = 'Exclude';
          btnReject.style.background = '';
          btnReject.style.color = '';
          btnReject.style.borderColor = '';
        }
      });

      aiReviewList.appendChild(card);
    });

    aiReviewPanel.classList.remove('hidden');
  }

  // Visual helper
  function resetScrapeButton() {
    btnQuickScrape.disabled = false;
    btnQuickScrape.textContent = 'Scrape Page';
  }

  function updateOnlineStatus(sheetUrl) {
    if (sheetUrl) {
      statusPulse.className = 'pulse-dot online';
      currentPlatformTag.className = 'online';
      currentPlatformTag.textContent = 'ONLINE';
    } else {
      statusPulse.className = 'pulse-dot';
      currentPlatformTag.className = '';
      currentPlatformTag.textContent = 'OFFLINE';
    }
  }

  async function syncAndRender(force = false) {
    // 1. Instantly load and render offline cache (0ms perceived load time!)
    allCoupons = await window.CouponUtils.getCoupons();
    renderActiveCoupons();
    renderHistoryCoupons();

    // 2. Perform background sheets sync (respects 3-minute TTL unless forced)
    allCoupons = await window.CouponUtils.syncWithGoogleSheets('all', force);
    renderActiveCoupons();
    renderHistoryCoupons();
  }

  // 5. Domestic UI Rendering
  function renderActiveCoupons() {
    const query = searchInput.value.toLowerCase().trim();
    activeList.innerHTML = '';
    
    const filtered = allCoupons.filter(c => {
      if (c.status !== 'unredeemed') return false;
      return c.code.toLowerCase().includes(query) || 
             c.platform.toLowerCase().includes(query) ||
             c.value.toLowerCase().includes(query);
    });

    if (filtered.length === 0) {
      activeList.innerHTML = `
        <div class="empty-state">
          <div class="empty-icon">🎟️</div>
          <p>No active coupons found.</p>
          <span>Use 'Scrape Page' or configure Google Sheets sync.</span>
        </div>`;
      return;
    }

    filtered.forEach(c => {
      const card = document.createElement('div');
      card.className = `coupon-card ${c.platform}`;
      
      const pinTag = c.pin ? `<span class="coupon-pin-tag">PIN: ${c.pin}</span>` : '';
      const expiryStr = c.expiryDate ? `• Expires ${c.expiryDate}` : '';

      card.innerHTML = `
        <div class="coupon-info">
          <div class="coupon-row-top">
            <span class="platform-badge">${c.platform}</span>
            <span class="coupon-value">${c.value}</span>
            ${pinTag}
          </div>
          <div class="coupon-code-container">
            <span class="coupon-code">${c.code}</span>
          </div>
          <div class="coupon-meta">
            From ${c.sourceSite || 'manual'} ${expiryStr}
          </div>
        </div>
        <div class="coupon-actions">
          <button class="action-btn copy" title="Copy Code" data-code="${c.code}">
            <svg viewBox="0 0 24 24" fill="none" width="14" height="14" stroke="currentColor" stroke-width="2">
              <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
            </svg>
          </button>
          <button class="action-btn delete" title="Delete" data-id="${c.id}">
            <svg viewBox="0 0 24 24" fill="none" width="14" height="14" stroke="currentColor" stroke-width="2">
              <polyline points="3 6 5 6 21 6"></polyline>
              <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
            </svg>
          </button>
        </div>
      `;
      
      card.querySelector('.copy').addEventListener('click', (e) => {
        e.stopPropagation();
        navigator.clipboard.writeText(c.code);
        showToast('Code copied to clipboard!');
      });

      card.querySelector('.delete').addEventListener('click', async (e) => {
        e.stopPropagation();
        if (confirm('Delete this coupon from local view?')) {
          allCoupons = await window.CouponUtils.deleteCoupon(c.id);
          renderActiveCoupons();
        }
      });
      
      activeList.appendChild(card);
    });
  }

  function renderHistoryCoupons() {
    historyList.innerHTML = '';
    const filtered = allCoupons.filter(c => c.status !== 'unredeemed');

    if (filtered.length === 0) {
      historyList.innerHTML = `
        <div class="empty-state">
          <div class="empty-icon">📁</div>
          <p>No redeemed history.</p>
        </div>`;
      return;
    }

    filtered.forEach(c => {
      const card = document.createElement('div');
      card.className = `coupon-card ${c.platform} redeemed-card`;
      card.style.opacity = '0.5';
      
      const formattedDate = c.dateRedeemed ? new Date(c.dateRedeemed).toLocaleString() : 'N/A';

      card.innerHTML = `
        <div class="coupon-info">
          <div class="coupon-row-top">
            <span class="platform-badge">${c.platform}</span>
            <span class="platform-badge" style="background:rgba(16, 185, 129, 0.15); color:var(--secondary);">REDEEMED</span>
            <span class="coupon-value">${c.value}</span>
          </div>
          <div class="coupon-code-container">
            <span class="coupon-code" style="text-decoration: line-through;">${c.code}</span>
          </div>
          <div class="coupon-meta">
            Used on ${formattedDate}
          </div>
        </div>
      `;
      historyList.appendChild(card);
    });
  }



  // Toast System
  let toastTimeout = null;
  function showToast(msg) {
    if (toastTimeout) clearTimeout(toastTimeout);
    toastMessage.textContent = msg;
    toast.classList.remove('hidden');
    toastTimeout = setTimeout(() => {
      toast.classList.add('hidden');
    }, 2800);
  }

  // Theme application helper
  function applyTheme(theme) {
    if (theme === 'light') {
      document.documentElement.classList.add('light-theme');
    } else {
      document.documentElement.classList.remove('light-theme');
    }
  }
});
