/**
 * AutoFill Coupons - Secure Google Apps Script Backend (v2.0)
 * 
 * Paste this script into your Google Sheet:
 * 1. Open your Google Sheet.
 * 2. Click Extensions > Apps Script.
 * 3. Delete any default code and paste this code.
 * 4. Configure your secure SYNC_TOKEN in line 16.
 * 5. Click Deploy > New Deployment.
 * 6. Select type: "Web app" (Execute as: "Me", Access: "Anyone").
 * 7. Deploy and copy the Web App URL.
 */

// Define your secure secret token (passphrase) here!
// Make sure this matches the token you input in the Extension settings.
const SYNC_TOKEN = "CHANGE_ME_SECRET_TOKEN";

const HEADERS = ['ID', 'Code', 'PIN', 'Value', 'Validity', 'Source', 'Target', 'Status', 'Date Added', 'Date Redeemed'];

/**
 * Helper to target the Coupons sheet specifically.
 * Guarantees writes target the right tab even if you have other sheets active or open.
 */
function getCouponsSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  return ss.getSheetByName("Coupons") || ss.getSheets()[0];
}

/**
 * Handles incoming POST requests to write or update coupon data.
 */
function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    // Wait for lock up to 30 seconds to prevent race conditions during concurrent writes
    lock.waitLock(30000);
  } catch (lockErr) {
    return createJsonResponse({ success: false, message: 'Conflict: Database is busy. Please try again.' }, 503);
  }

  try {
    const sheet = getCouponsSheet();
    initializeSheet(sheet);
    
    // Parse payload
    const payload = JSON.parse(e.postData.contents);
    const action = payload.action;
    
    // Verify SyncToken
    const clientToken = payload.token || e.parameter.token;
    if (!clientToken || clientToken !== SYNC_TOKEN) {
      return createJsonResponse({ success: false, message: 'Unauthorized: Invalid or missing Sheet Sync Token.' }, 401);
    }
    
    if (action === 'save') {
      const newCoupons = payload.coupons || [];
      let savedCount = 0;
      const processedKeys = new Set();
      
      newCoupons.forEach(coupon => {
        if (!coupon.code) return;
        const cleanCode = coupon.code.trim().toLowerCase();
        const cleanPin = (coupon.pin || '').toString().trim().toLowerCase();
        const compositeKey = cleanCode + '|' + cleanPin;
        
        // Prevent duplicate vouchers by checking local loop keys AND spreadsheet records
        if (!processedKeys.has(compositeKey) && findRowByCodeAndPin(sheet, coupon.code, coupon.pin) === -1) {
          processedKeys.add(compositeKey);
          sheet.appendRow([
            coupon.id || 'c_' + Math.random().toString(36).substr(2, 9) + '_' + Date.now(),
            coupon.code.trim(),
            coupon.pin ? coupon.pin.trim() : '',
            coupon.value || 'N/A',
            coupon.expiryDate || '',
            coupon.sourceSite || '',
            coupon.platform || 'generic',
            coupon.status || 'unredeemed',
            new Date(),
            '' // Date Redeemed empty initially
          ]);
          
          // Force Google Sheets to flush memory and write rows immediately,
          // ensuring subsequent loop findRowByCodeAndPin calls are accurate!
          SpreadsheetApp.flush();
          savedCount++;
        }
      });
      
      return createJsonResponse({ success: true, message: `Successfully saved ${savedCount} new coupons.`, savedCount });
    } 
    
    else if (action === 'updateStatus') {
      const id = payload.id;
      const status = payload.status;
      
      if (!id || !status) {
        return createJsonResponse({ success: false, message: 'Missing ID or Status parameters.' }, 400);
      }
      
      const rowIndex = findRowById(sheet, id);
      if (rowIndex > -1) {
        sheet.getRange(rowIndex, 8).setValue(status);
        
        if (status === 'redeemed') {
          sheet.getRange(rowIndex, 10).setValue(new Date());
        } else {
          sheet.getRange(rowIndex, 10).setValue('');
        }
        
        SpreadsheetApp.flush();
        return createJsonResponse({ success: true, message: `Coupon ${id} updated to ${status}.` });
      } else {
        return createJsonResponse({ success: false, message: `Coupon with ID ${id} not found.` }, 404);
      }
    }
    
    return createJsonResponse({ success: false, message: `Unknown action: ${action}` }, 400);
    
  } catch (err) {
    return createJsonResponse({ success: false, message: `Error: ${err.toString()}` }, 500);
  } finally {
    try {
      lock.releaseLock();
    } catch (releaseErr) {}
  }
}

/**
 * Handles incoming GET requests to fetch coupon records.
 * Supports status filtering (?status=unredeemed|redeemed|expired|all). Defaults to unredeemed.
 * Also supports robust CORS/redirect updateStatus fallback triggers.
 */
function doGet(e) {
  try {
    const sheet = getCouponsSheet();
    initializeSheet(sheet);
    
    // Verify SyncToken
    const clientToken = e.parameter.token;
    if (!clientToken || clientToken !== SYNC_TOKEN) {
      return createJsonResponse({ success: false, message: 'Unauthorized: Invalid or missing Sheet Sync Token.' }, 401);
    }
    
    // Handle updateStatus via GET parameters (failsafe redirect/CORS support)
    const action = e.parameter.action;
    if (action === 'updateStatus') {
      const id = e.parameter.id;
      const status = e.parameter.status;
      
      if (!id || !status) {
        return createJsonResponse({ success: false, message: 'Missing ID or Status parameters.' }, 400);
      }
      
      const lock = LockService.getScriptLock();
      try {
        lock.waitLock(30000);
      } catch (lockErr) {
        return createJsonResponse({ success: false, message: 'Conflict: Database is busy. Please try again.' }, 503);
      }
      
      try {
        const rowIndex = findRowById(sheet, id);
        if (rowIndex > -1) {
          sheet.getRange(rowIndex, 8).setValue(status);
          
          if (status === 'redeemed') {
            sheet.getRange(rowIndex, 10).setValue(new Date());
          } else {
            sheet.getRange(rowIndex, 10).setValue('');
          }
          
          SpreadsheetApp.flush();
          return createJsonResponse({ success: true, message: `Coupon ${id} updated to ${status}.` });
        } else {
          return createJsonResponse({ success: false, message: `Coupon with ID ${id} not found.` }, 404);
        }
      } finally {
        try {
          lock.releaseLock();
        } catch (releaseErr) {}
      }
    }
    
    // Server-side filtering
    // Default to 'unredeemed' to optimize payload bandwidth. Pass ?status=all to load full history.
    const filterStatus = e.parameter.status || 'unredeemed'; 
    
    const rows = sheet.getDataRange().getValues();
    const coupons = [];
    
    // Skip headers (row index 0)
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      let id = r[0].toString().trim();
      
      // Auto-heal empty IDs for manually-created rows in Sheet UI
      if (!id) {
        id = 'c_auto_' + Math.random().toString(36).substr(2, 9) + '_' + Date.now();
        sheet.getRange(i + 1, 1).setValue(id);
      }

      const couponStatus = r[7].toString();
      
      // Match status filter
      if (filterStatus !== 'all' && couponStatus !== filterStatus) {
        continue;
      }
      
      let expiryStr = r[4];
      if (expiryStr instanceof Date) {
        expiryStr = expiryStr.toISOString().split('T')[0];
      }
      
      coupons.push({
        id: id,
        code: r[1].toString(),
        pin: r[2].toString(),
        value: r[3].toString(),
        expiryDate: expiryStr.toString(),
        sourceSite: r[5].toString(),
        platform: r[6].toString(),
        status: couponStatus,
        dateAdded: r[8] instanceof Date ? r[8].getTime() : null,
        dateRedeemed: r[9] instanceof Date ? r[9].getTime() : null
      });
    }
    
    return createJsonResponse({ success: true, coupons });
    
  } catch (err) {
    return createJsonResponse({ success: false, message: `Error: ${err.toString()}` }, 500);
  }
}

/**
 * Initializes sheet with headers if empty.
 * Automatically names the sheet "Coupons" for target identification integrity.
 */
function initializeSheet(sheet) {
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(HEADERS);
    sheet.getRange(1, 1, 1, HEADERS.length).setFontWeight('bold');
    try {
      sheet.setName("Coupons");
    } catch(err) {}
  }
}

/**
 * Helper to find a row index by Coupon Code and PIN (composite uniqueness check)
 */
function findRowByCodeAndPin(sheet, code, pin) {
  const data = sheet.getDataRange().getValues();
  const cleanCode = (code || '').toString().trim().toLowerCase();
  const cleanPin = (pin || '').toString().trim().toLowerCase();
  
  for (let i = 1; i < data.length; i++) {
    const rowCode = data[i][1].toString().trim().toLowerCase();
    const rowPin = data[i][2].toString().trim().toLowerCase();
    if (rowCode === cleanCode && rowPin === cleanPin) {
      return i + 1;
    }
  }
  return -1;
}

/**
 * Helper to find a row index by Unique Coupon ID
 */
function findRowById(sheet, id) {
  const data = sheet.getDataRange().getValues();
  const cleanId = id.toString().trim();
  for (let i = 1; i < data.length; i++) {
    if (data[i][0].toString().trim() === cleanId) {
      return i + 1;
    }
  }
  return -1;
}

/**
 * Helper to create JSON response headers for browser/cors compatibility
 * Apps script doGet/doPost does not natively support HTTP Status codes on createTextOutput.
 * So we include a status property in the JSON payload representing the HTTP code, 
 * which client-side handlers can check!
 */
function createJsonResponse(data, statusCode) {
  const responseData = {
    ...data,
    status: statusCode || 200
  };
  return ContentService.createTextOutput(JSON.stringify(responseData))
    .setMimeType(ContentService.MimeType.JSON);
}
