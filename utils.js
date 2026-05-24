/**
 * AutoFill Coupons - Shared Utility Library
 * Contained in utils.js to provide uniform data access for popup and content scripts.
 * Updated to support remote Google Sheets sync and Gemini API credentials.
 */

const STORAGE_KEYS = {
  COUPONS: 'coupon_records',
  SETTINGS: 'extension_settings',
  SELECTORS: 'platform_selectors'
};

const PLATFORM_CONFIGS = {
  amazon: {
    name: 'Amazon',
    domains: ['amazon.com', 'amazon.in', 'amazon.co.uk', 'amazon.ca', 'amazon.de', 'amazon.fr', 'amazon.co.jp'],
    selectors: [
      'input[name="ppw-claimCode"]',
      '#spc-gcpromoinput',
      '#gc-redemption-input',
      'input[placeholder*="Claim Code"]',
      'input[placeholder*="Gift Card"]',
      'input[id*="claimcode"]'
    ]
  },
  flipkart: {
    name: 'Flipkart',
    domains: ['flipkart.com'],
    selectors: [
      'input[placeholder*="Gift Card Number"]',
      'input[name="giftCardNumber"]',
      'input[placeholder*="Voucher Code"]',
      'input[id*="giftcard"]'
    ]
  }
};

/**
 * Generic fetch wrapper with retries and exponential backoff.
 * Catches transient network anomalies, rate limits (429), or server-side glitches (5xx).
 */
async function fetchWithRetry(url, options = {}, maxRetries = 3, initialDelay = 1000) {
  let delay = initialDelay;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const response = await fetch(url, options);
      
      // Check for rate limits or server-side transient errors
      if (response.status === 429 || (response.status >= 500 && response.status < 600)) {
        if (attempt === maxRetries) {
          return response; // No retries left, return what we have
        }
        console.warn(`[Retry Engine] Transient error ${response.status} on attempt ${attempt}. Retrying in ${delay}ms...`);
        await new Promise(resolve => setTimeout(resolve, delay));
        delay *= 2; // Exponential backoff
        continue;
      }
      return response;
    } catch (err) {
      if (attempt === maxRetries) {
        throw err; // Re-throw network anomalies if exhausted
      }
      console.warn(`[Retry Engine] Connection failed on attempt ${attempt}: ${err.message}. Retrying in ${delay}ms...`);
      await new Promise(resolve => setTimeout(resolve, delay));
      delay *= 2; // Exponential backoff
    }
  }
}


/**
 * Normalizes and detects the platform based on current URL
 */
function detectPlatform(urlString) {
  try {
    const url = new URL(urlString);
    const host = url.hostname.toLowerCase();
    
    for (const [key, config] of Object.entries(PLATFORM_CONFIGS)) {
      if (config.domains.some(domain => host.includes(domain))) {
        return key;
      }
    }
    
    const parts = host.replace('www.', '').split('.');
    return parts.length > 1 ? parts[parts.length - 2] : host;
  } catch (e) {
    return 'generic';
  }
}

/**
 * Get extension credentials and URLs
 */
function getSettings() {
  return new Promise((resolve) => {
    const defaultSettings = { geminiKey: '', sheetUrl: '', syncToken: '', showSidebarBubble: true, theme: 'dark' };
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
      const mock = localStorage.getItem(STORAGE_KEYS.SETTINGS);
      resolve(mock ? JSON.parse(mock) : defaultSettings);
      return;
    }
    
    chrome.storage.local.get([STORAGE_KEYS.SETTINGS], (result) => {
      resolve(result[STORAGE_KEYS.SETTINGS] || defaultSettings);
    });
  });
}

/**
 * Save extension credentials and URLs
 */
function saveSettings(settings) {
  return new Promise((resolve) => {
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
      localStorage.setItem(STORAGE_KEYS.SETTINGS, JSON.stringify(settings));
      resolve(settings);
      return;
    }
    
    chrome.storage.local.set({ [STORAGE_KEYS.SETTINGS]: settings }, () => {
      resolve(settings);
    });
  });
}

/**
 * Fetches all coupons from chrome.storage.local
 */
function getCoupons() {
  return new Promise((resolve) => {
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
      const mock = localStorage.getItem(STORAGE_KEYS.COUPONS);
      resolve(mock ? JSON.parse(mock) : []);
      return;
    }
    
    chrome.storage.local.get([STORAGE_KEYS.COUPONS], (result) => {
      resolve(result[STORAGE_KEYS.COUPONS] || []);
    });
  });
}

/**
 * Saves a list of coupons locally (caches them)
 */
function saveCouponsLocally(coupons) {
  return new Promise((resolve) => {
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
      localStorage.setItem(STORAGE_KEYS.COUPONS, JSON.stringify(coupons));
      resolve(coupons);
      return;
    }
    
    chrome.storage.local.set({ [STORAGE_KEYS.COUPONS]: coupons }, () => {
      resolve(coupons);
    });
  });
}

/**
 * Synchronizes local cache with the remote Google Sheet
 */
/**
 * Helper to fetch the last sync timestamp
 */
function getLastSyncTime() {
  return new Promise((resolve) => {
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
      const mock = localStorage.getItem('last_sync_timestamp');
      resolve(mock ? parseInt(mock, 10) : 0);
      return;
    }
    chrome.storage.local.get(['last_sync_timestamp'], (result) => {
      resolve(result['last_sync_timestamp'] || 0);
    });
  });
}

/**
 * Helper to save the last sync timestamp
 */
function saveLastSyncTime(timestamp) {
  return new Promise((resolve) => {
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
      localStorage.setItem('last_sync_timestamp', timestamp.toString());
      resolve();
      return;
    }
    chrome.storage.local.set({ 'last_sync_timestamp': timestamp }, () => {
      resolve();
    });
  });
}

/**
 * Synchronizes local cache with the remote Google Sheet (Smart Cache Engine)
 */
async function syncWithGoogleSheets(status = 'all', force = false) {
  if (typeof window !== 'undefined') {
    // Client-side: Delegate sheets fetch to background Service Worker (CSP safe)
    return new Promise((resolve) => {
      chrome.runtime.sendMessage({
        action: 'SYNC_WITH_SHEETS',
        status,
        force
      }, (response) => {
        if (chrome.runtime.lastError) {
          console.warn('[Utils Client] Background sync error, using local cache:', chrome.runtime.lastError);
          getCoupons().then(resolve);
        } else if (response && response.success) {
          resolve(response.coupons);
        } else {
          getCoupons().then(resolve);
        }
      });
    });
  }

  // Raw sync implementation inside background worker
  const settings = await getSettings();
  if (!settings.sheetUrl) {
    return await getCoupons(); // Fallback to local cache if no sheet URL is set
  }

  // Smart Cache Engine: return local cache immediately if sync occurred less than 3 minutes ago
  if (!force) {
    const lastSync = await getLastSyncTime();
    const cacheTTL = 3 * 60 * 1000; // 3 minutes expiration time
    if (Date.now() - lastSync < cacheTTL) {
      console.log(`[Cache Engine] Returning fresh local coupon cache (expires in ${Math.round((cacheTTL - (Date.now() - lastSync)) / 1000)}s)`);
      return await getCoupons();
    }
  }

  try {
    // 1. Fetch remote coupons with token verification and status filtering
    const url = new URL(settings.sheetUrl);
    url.searchParams.append('token', settings.syncToken || '');
    url.searchParams.append('status', status);
    
    const response = await fetchWithRetry(url.toString());
    const result = await response.json();
    
    if (result.success && result.coupons) {
      // Update local cache with remote list
      await saveCouponsLocally(result.coupons);
      await saveLastSyncTime(Date.now());
      return result.coupons;
    }
  } catch (err) {
    console.error('Failed to sync with Google Sheets, using offline cache:', err);
  }
  return await getCoupons();
}

/**
 * Saves new coupons (both locally and uploads them to the Google Sheet)
 */
async function saveCoupons(newCoupons) {
  if (typeof window !== 'undefined') {
    // Client-side: Delegate coupon save/sync to background Service Worker (CSP safe)
    return new Promise((resolve) => {
      chrome.runtime.sendMessage({
        action: 'SAVE_COUPONS',
        coupons: newCoupons
      }, (response) => {
        if (chrome.runtime.lastError) {
          console.error('[Utils Client] Background save error:', chrome.runtime.lastError);
          resolve([]);
        } else if (response && response.success) {
          resolve(response.coupons);
        } else {
          resolve([]);
        }
      });
    });
  }

  // Raw save implementation inside background worker
  const existing = await getCoupons();
  const processedCoupons = [];
  
  newCoupons.forEach(newC => {
    const existingIndex = existing.findIndex(c => {
      const matchCode = (c.code || '').trim().toLowerCase() === (newC.code || '').trim().toLowerCase();
      const matchPin = (c.pin || '').trim().toLowerCase() === (newC.pin || '').trim().toLowerCase();
      return matchCode && matchPin;
    });
    
    const couponData = {
      id: newC.id || 'c_' + Math.random().toString(36).substr(2, 9) + '_' + Date.now(),
      code: newC.code.trim(),
      pin: newC.pin ? newC.pin.trim() : '',
      platform: newC.platform || detectPlatform(typeof window !== 'undefined' ? window.location.href : 'generic'),
      value: newC.value || 'N/A',
      status: newC.status || 'unredeemed',
      sourceSite: newC.sourceSite || '',
      dateAdded: newC.dateAdded || Date.now(),
      dateRedeemed: newC.dateRedeemed || null,
      expiryDate: newC.expiryDate || ''
    };
    
    if (existingIndex > -1) {
      existing[existingIndex] = {
        ...existing[existingIndex],
        ...couponData,
        status: newC.status || existing[existingIndex].status
      };
    } else {
      existing.push(couponData);
    }
    processedCoupons.push(couponData);
  });

  // Save to local cache first
  await saveCouponsLocally(existing);

  // Sync to remote Google Sheet in the background
  const settings = await getSettings();
  if (settings.sheetUrl && processedCoupons.length > 0) {
    try {
      const response = await fetchWithRetry(settings.sheetUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save',
          token: settings.syncToken || '',
          coupons: processedCoupons
        })
      });
      const result = await response.json();
      if (result.success) {
        // Trigger full sync to match backend generated details - Bypassing cache to heal temporary IDs
        return await syncWithGoogleSheets('all', true);
      }
    } catch (err) {
      console.error('Failed to save to Google Sheets:', err);
    }
  }

  return existing;
}

/**
 * Marks coupon status (locally and updates Google Sheets)
 */
async function markCouponStatus(id, status) {
  if (typeof window !== 'undefined') {
    // Client-side: Delegate status update to background Service Worker (CSP safe)
    return new Promise((resolve) => {
      chrome.runtime.sendMessage({
        action: 'MARK_COUPON_STATUS',
        id,
        status
      }, (response) => {
        if (chrome.runtime.lastError) {
          console.error('[Utils Client] Background status update error:', chrome.runtime.lastError);
          resolve({ coupons: [], remoteSuccess: false, remoteMessage: chrome.runtime.lastError.message });
        } else if (response && response.success) {
          resolve({
            coupons: response.coupons,
            remoteSuccess: response.remoteSuccess,
            remoteMessage: response.remoteMessage
          });
        } else {
          resolve({ coupons: [], remoteSuccess: false, remoteMessage: response?.remoteMessage || 'Background worker error.' });
        }
      });
    });
  }

  // Raw status update implementation inside background worker
  const coupons = await getCoupons();
  const index = coupons.findIndex(c => c.id === id);
  let remoteSuccess = false;
  let remoteMessage = '';
  
  if (index > -1) {
    coupons[index].status = status;
    coupons[index].dateRedeemed = status === 'redeemed' ? Date.now() : null;
    
    await saveCouponsLocally(coupons);
    
    // Sync status change to remote sheets via robust GET request (CORS/Redirect safe)
    const settings = await getSettings();
    if (settings.sheetUrl) {
      try {
        const url = new URL(settings.sheetUrl);
        url.searchParams.append('action', 'updateStatus');
        url.searchParams.append('token', settings.syncToken || '');
        url.searchParams.append('id', id);
        url.searchParams.append('status', status);
        
        console.log(`[Background Worker] Sending status update: id=${id}, status=${status}`);
        const response = await fetchWithRetry(url.toString(), { method: 'GET' });
        
        // Parse and verify the response from Google Apps Script
        try {
          const text = await response.text();
          console.log('[Background Worker] Raw sheet response:', text);
          const result = JSON.parse(text);
          if (result.success) {
            remoteSuccess = true;
            remoteMessage = result.message || 'Sheet updated.';
            console.log('[Background Worker] ✅ Sheet status update succeeded:', result.message);
          } else {
            remoteMessage = result.message || 'Unknown sheet error.';
            console.error('[Background Worker] ❌ Sheet status update rejected:', result.message);
            // Rollback local change since remote failed
            coupons[index].status = 'unredeemed';
            coupons[index].dateRedeemed = null;
            await saveCouponsLocally(coupons);
          }
        } catch (parseErr) {
          remoteMessage = 'Could not parse sheet response.';
          console.error('[Background Worker] ❌ Response parse failed:', parseErr);
          // Rollback local change
          coupons[index].status = 'unredeemed';
          coupons[index].dateRedeemed = null;
          await saveCouponsLocally(coupons);
        }
      } catch (err) {
        remoteMessage = `Network error: ${err.message}`;
        console.error('[Background Worker] ❌ Failed to update status on Google Sheets:', err);
        // Rollback local change since remote failed
        coupons[index].status = 'unredeemed';
        coupons[index].dateRedeemed = null;
        await saveCouponsLocally(coupons);
      }
    } else {
      remoteMessage = 'No Sheet URL configured.';
    }
  } else {
    remoteMessage = `Coupon ID "${id}" not found in local cache.`;
    console.warn('[Background Worker] Coupon not found locally:', id);
  }
  return { coupons, remoteSuccess, remoteMessage };
}

/**
 * Deletes coupon locally (Local utility only)
 */
async function deleteCoupon(id) {
  const coupons = await getCoupons();
  const filtered = coupons.filter(c => c.id !== id);
  await saveCouponsLocally(filtered);
  return filtered;
}

/**
 * Fetches saved platform-to-CSS-selector mappings
 * @returns {Promise<Object>} Object containing platform as keys and CSS selector paths as values
 */
function getPlatformSelectors() {
  return new Promise((resolve) => {
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
      const mock = localStorage.getItem(STORAGE_KEYS.SELECTORS);
      resolve(mock ? JSON.parse(mock) : {});
      return;
    }
    
    chrome.storage.local.get([STORAGE_KEYS.SELECTORS], (result) => {
      resolve(result[STORAGE_KEYS.SELECTORS] || {});
    });
  });
}

/**
 * Saves a custom CSS selector path mapped to a specific platform
 * @param {string} platform 
 * @param {string} selector 
 * @returns {Promise<Object>} The updated selectors object
 */
async function savePlatformSelector(platform, selector) {
  const selectors = await getPlatformSelectors();
  selectors[platform] = selector;
  
  return new Promise((resolve) => {
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
      localStorage.setItem(STORAGE_KEYS.SELECTORS, JSON.stringify(selectors));
      resolve(selectors);
      return;
    }
    
    chrome.storage.local.set({ [STORAGE_KEYS.SELECTORS]: selectors }, () => {
      resolve(selectors);
    });
  });
}

const CouponUtils = {
  detectPlatform,
  getSettings,
  saveSettings,
  getCoupons,
  saveCoupons,
  markCouponStatus,
  deleteCoupon,
  syncWithGoogleSheets,
  getPlatformSelectors,
  savePlatformSelector,
  fetchWithRetry,
  PLATFORM_CONFIGS
};

if (typeof window !== 'undefined') {
  window.CouponUtils = CouponUtils;
} else if (typeof self !== 'undefined') {
  self.CouponUtils = CouponUtils;
}
