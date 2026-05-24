/**
 * AutoFill Coupons - Privileged Background Service Worker (v3.0)
 * Bypasses host-page CORS/CSP connection restrictions by executing sheets sync requests in a background context.
 */

// Load shared utility configurations and raw sync engines
importScripts('utils.js');

console.log('[Background Service Worker] Initialized and listening for secure API proxy events.');

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  const action = request.action;
  const sourceTab = sender.tab ? sender.tab.url : 'Popup Panel';
  
  console.log(`%c[Background Worker Message] Intercepted "${action}" request from: ${sourceTab}`, 'color: #3B82F6; font-weight: bold;');
  
  if (action === 'SYNC_WITH_SHEETS') {
    const status = request.status || 'all';
    const force = request.force || false;
    
    console.log(`[Background Service Worker] Intercepted SYNC_WITH_SHEETS. Status: ${status}, Force: ${force}`);
    
    // Call the raw implementation of syncWithGoogleSheets in background worker context
    syncWithGoogleSheets(status, force)
      .then(coupons => {
        sendResponse({ success: true, coupons });
      })
      .catch(err => {
        console.error('[Background Service Worker] Sync failed:', err);
        sendResponse({ success: false, error: err.message });
      });
      
    return true; // Keep runtime message channel open for asynchronous response
  }
  
  else if (action === 'SAVE_COUPONS') {
    const coupons = request.coupons || [];
    
    console.log(`[Background Service Worker] Intercepted SAVE_COUPONS. Item Count: ${coupons.length}`);
    
    saveCoupons(coupons)
      .then(updatedList => {
        sendResponse({ success: true, coupons: updatedList });
      })
      .catch(err => {
        console.error('[Background Service Worker] Save failed:', err);
        sendResponse({ success: false, error: err.message });
      });
      
    return true;
  }
  
  else if (action === 'MARK_COUPON_STATUS') {
    const id = request.id;
    const status = request.status;
    
    console.log(`[Background Service Worker] Intercepted MARK_COUPON_STATUS. Coupon ID: ${id}, Target Status: ${status}`);
    
    markCouponStatus(id, status)
      .then(result => {
        sendResponse({
          success: true,
          coupons: result.coupons,
          remoteSuccess: result.remoteSuccess,
          remoteMessage: result.remoteMessage
        });
      })
      .catch(err => {
        console.error('[Background Service Worker] Status update failed:', err);
        sendResponse({ success: false, error: err.message, remoteSuccess: false, remoteMessage: err.message });
      });
      
    return true;
  }
});
