/**
 * AutoFill Coupons - Smart Configuration Sidebar Widget (v2.0)
 * Injected into checkout pages using Shadow DOM.
 * Upgraded features:
 * 1. Playwright-style Semantic & Accessibility Locator Engine.
 * 2. Multi-Field Locator Mapping Mode (Code input mapped in purple, PIN input mapped in green sequentially).
 * 3. Top Status HUD Overlay showing active instructions during configuration states.
 * 4. Concurrent dual-field auto-filling.
 */

(function () {
  if (window.hasCouponSidebarInjected) return;
  window.hasCouponSidebarInjected = true;

  // Widget States
  let currentPlatform = 'generic';         
  let selectedPlatformFilter = null;  
  let couponsList = [];
  let isSyncing = true;
  let sortField = 'expiry'; // 'expiry' | 'value'
  let sortOrder = 'asc';    // 'asc' | 'desc'
  let isLocatorConfigExpanded = false; // Collapsed by default to give maximum room!
  let shadowRoot = null;
  let customTargetInput = null;
  
  // Dynamic Macro Step Recorder States
  let isRecordingSteps = false;
  let recordedSteps = [];
  let isEditingMapping = false;
  let selectedCoupons = new Set();
  
  // HUD event handlers for drag cleanup
  let hudMouseMoveHandler = null;
  let hudMouseUpHandler = null;
  
  // Batch Execution Engine States
  let activeBatch = {
    isRunning: false,
    couponIds: [],
    currentIndex: 0,
    autoAdvance: true,
    platform: 'generic'
  };
  let batchLogs = [];
  let troubleshootResolve = null;
  let activeCountdownTimer = null;
  let countdownSeconds = 4;
  let verifResolve = null;
  let isBatchPaused = false;
  let batchStatus = 'idle';

  // Flag to ensure the toggle message listener is only bound once
  let isMessageListenerBound = false;

  init();

  async function init() {
    currentPlatform = window.CouponUtils.detectPlatform(window.location.href);
    selectedPlatformFilter = null;
    isSyncing = true;

    // 1. Listen for manual drawer toggles from the popup script IMMEDIATELY
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage && !isMessageListenerBound) {
      chrome.runtime.onMessage.addListener(handleToggleMessage);
      isMessageListenerBound = true;
    }

    // 2. Listen for storage changes to reactively share state with popup/background
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener((changes, area) => {
        console.log(`%c[Sidebar Sync Context: ${window.location.hostname}] Storage changed in area "${area}":`, 'color: #8B5CF6; font-weight: bold;', changes);
        if (area === 'local') {
          let shouldRerender = false;
          if (changes['coupon_records']) {
            console.log(`%c[Sidebar Sync Context: ${window.location.hostname}] 🎟️ Coupon cache updated!`, 'color: #10B981; font-weight: bold;');
            couponsList = changes['coupon_records'].newValue || [];
            shouldRerender = true;
          }
          if (changes['extension_settings']) {
            console.log(`%c[Sidebar Sync Context: ${window.location.hostname}] ⚙️ Extension settings updated!`, 'color: #3B82F6; font-weight: bold;');
            const newSettings = changes['extension_settings'].newValue || {};
            const drawer = shadowRoot ? shadowRoot.querySelector('.sidebar-drawer') : null;
            if (drawer) {
              if (newSettings.theme === 'light') {
                drawer.classList.add('light-theme');
              } else {
                drawer.classList.remove('light-theme');
              }
            }
            shouldRerender = true;
          }
          if (shouldRerender) {
            renderWidget();
          }
        }
      });
    }

    // Render initial state (Syncing...)
    await renderWidget();

    // 3. Sync with Google Sheets in the background to avoid blocking the drawer!
    try {
      couponsList = await window.CouponUtils.syncWithGoogleSheets();
    } catch (e) {
      console.error('Background sheet sync failed:', e);
      // Offline fallback
      couponsList = await window.CouponUtils.getCoupons();
    } finally {
      isSyncing = false;

      // Smart selection logic
      const platformsInCoupons = new Set(
        couponsList
          .filter(c => c.status === 'unredeemed' && c.platform)
          .map(c => c.platform.trim().toLowerCase())
      );
      
      const normalizedCurrentPlatform = currentPlatform ? currentPlatform.trim().toLowerCase() : '';
      if (normalizedCurrentPlatform && platformsInCoupons.has(normalizedCurrentPlatform)) {
        selectedPlatformFilter = normalizedCurrentPlatform;
      } else {
        selectedPlatformFilter = 'all';
      }

      await renderWidget();

      // Check for reload recovery session
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        chrome.storage.local.get(['vouchora_active_batch'], async (res) => {
          const storedBatch = res['vouchora_active_batch'];
          if (storedBatch && storedBatch.isRunning && storedBatch.platform === currentPlatform) {
            console.log('%c[Vouchora Recovery] Active batch session detected! Restoring sequence...', 'color: #8B5CF6; font-weight: bold;', storedBatch);
            activeBatch = storedBatch;
            isLocatorConfigExpanded = true;
            
            // Force drawer open
            const drawer = shadowRoot ? shadowRoot.querySelector('.sidebar-drawer') : null;
            if (drawer) drawer.classList.add('open');
            
            // Log restoring message
            logBatchMessage('🔄 System recovery: Restoring previous batch sequence...');
            
            // Resume Sequential Engine!
            runBatchRedemption();
          }
        });
      }
    }
  }

  function handleToggleMessage(request, sender, sendResponse) {
    if (request.action === 'TOGGLE_SIDEBAR') {
      const drawer = shadowRoot.querySelector('.sidebar-drawer');
      if (drawer) {
        drawer.classList.toggle('open');
        sendResponse({ success: true, isOpen: drawer.classList.contains('open') });
      } else {
        sendResponse({ success: false });
      }
    }
    return true;
  }

  /**
   * PLAYWRIGHT-STYLE SEMANTIC LOCATOR GENERATOR
   */
  function querySelectorAllDeep(selector, root = document) {
    let elements = Array.from(root.querySelectorAll(selector));
    
    const findShadowElements = (node) => {
      const shadow = node._shadowRoot || node.shadowRoot;
      if (shadow) {
        const shadowElements = shadow.querySelectorAll(selector);
        elements.push(...Array.from(shadowElements));
        
        // Recursively inspect nested shadow roots
        Array.from(shadow.querySelectorAll('*')).forEach(findShadowElements);
      }
    };
    
    Array.from(root.querySelectorAll('*')).forEach(findShadowElements);
    return elements;
  }

  function querySelectorDeep(selector, root = document) {
    const matches = querySelectorAllDeep(selector, root);
    return matches.length > 0 ? matches[0] : null;
  }

  function getComposedTarget(e) {
    if (e.detail && e.detail.composedTarget) {
      return e.detail.composedTarget;
    }
    if (typeof e.composedPath === 'function') {
      const path = e.composedPath();
      return path.length > 0 ? path[0] : e.target;
    }
    return e.target;
  }
  function isDynamicId(id) {
    if (!id) return true;
    const clean = id.trim();
    const dynamicPatterns = [
      /^\d+$/,                                 
      /^[a-zA-Z]+-\d+$/,                       
      /-\d+$/,                                 
      /:[a-zA-Z0-9_-]+:/,                      
      /^ember/,                                
      /^ng-/,                                  
      /^vue-/,                                 
      /^__/,                                   
      /[a-f0-9]{8}-[a-f0-9]{4}/                
    ];
    return dynamicPatterns.some(pattern => pattern.test(clean));
  }

  // Get implicit role of an element based on tag/attributes
  function getImplicitRole(el) {
    const tagName = el.tagName.toLowerCase();
    if (tagName === 'button') return 'button';
    if (tagName === 'a') {
      return el.hasAttribute('href') ? 'link' : 'generic';
    }
    if (tagName === 'input') {
      const type = (el.getAttribute('type') || 'text').toLowerCase();
      if (['button', 'submit', 'reset'].includes(type)) return 'button';
      if (type === 'checkbox') return 'checkbox';
      if (type === 'radio') return 'radio';
      if (['text', 'password', 'email', 'url', 'tel', 'number', 'search'].includes(type)) return 'textbox';
      return 'generic';
    }
    if (tagName === 'textarea') return 'textbox';
    if (tagName === 'select') return 'combobox';
    if (tagName === 'img') return 'img';
    if (/^h[1-6]$/.test(tagName)) return 'heading';
    if (tagName === 'form') return 'form';
    if (tagName === 'nav') return 'navigation';
    if (tagName === 'main') return 'main';
    return el.getAttribute('role') || 'generic';
  }

  // Get computed accessible name of an element
  function getAccessibleName(el) {
    // 1. aria-labelledby
    const labelledby = el.getAttribute('aria-labelledby');
    if (labelledby) {
      const labelEl = querySelectorDeep(`#${labelledby.trim()}`);
      if (labelEl) {
        const text = labelEl.innerText || labelEl.textContent;
        if (text && text.trim()) return text.trim();
      }
    }

    // 2. aria-label
    const ariaLabel = el.getAttribute('aria-label');
    if (ariaLabel && ariaLabel.trim()) return ariaLabel.trim();

    // 3. Alt text (for images or input image type)
    const tagName = el.tagName.toLowerCase();
    if (tagName === 'img' || (tagName === 'input' && el.getAttribute('type') === 'image')) {
      const alt = el.getAttribute('alt');
      if (alt && alt.trim()) return alt.trim();
    }

    // 4. Form label association (for inputs/textareas/selects)
    if (['input', 'textarea', 'select'].includes(tagName)) {
      if (el.id) {
        const matchingLabel = querySelectorDeep(`label[for="${el.id.trim()}"]`);
        if (matchingLabel) {
          const text = matchingLabel.innerText || matchingLabel.textContent;
          if (text && text.trim()) return text.trim();
        }
      }
      const parentLabel = el.closest('label');
      if (parentLabel) {
        const text = parentLabel.innerText || parentLabel.textContent;
        if (text && text.trim()) return text.trim();
      }
      // Fallback to placeholder if no label is present
      const placeholder = el.getAttribute('placeholder');
      if (placeholder && placeholder.trim()) return placeholder.trim();
    }

    // 5. Buttons, links, headings: use inner text
    if (['button', 'a', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'].includes(tagName) || el.getAttribute('role') === 'button') {
      const text = el.innerText || el.textContent;
      if (text && text.trim()) return text.trim();
    }

    // 6. Title attribute
    const title = el.getAttribute('title');
    if (title && title.trim()) return title.trim();

    return '';
  }

  // Deep-resolve all elements matching a given Playwright selector blueprint
  function resolveAllSemanticLocators(blueprint) {
    if (!blueprint || !blueprint.type) return [];
    try {
      if (blueprint.type === 'testId') {
        const attrVal = blueprint.value;
        const selector = `[data-testid="${attrVal}"],[data-test-id="${attrVal}"],[data-qa="${attrVal}"],[test-id="${attrVal}"]`;
        return querySelectorAllDeep(selector).filter(isElementVisible);
      }

      if (blueprint.type === 'role') {
        const role = blueprint.role;
        const queryName = blueprint.name.toLowerCase().trim().replace(/\s+/g, ' ');
        const elements = querySelectorAllDeep('*').filter(el => {
          if (!isElementVisible(el)) return false;
          const elRole = getImplicitRole(el);
          if (elRole !== role) return false;
          const elName = getAccessibleName(el).toLowerCase().trim().replace(/\s+/g, ' ');
          return elName === queryName || elName.includes(queryName);
        });
        return elements;
      }

      if (blueprint.type === 'label') {
        const queryVal = blueprint.value.toLowerCase();
        const labels = querySelectorAllDeep('label');
        const elements = [];
        for (const label of labels) {
          const text = (label.innerText || label.textContent || '').toLowerCase();
          if (text.includes(queryVal)) {
            if (label.htmlFor) {
              const el = querySelectorDeep(`#${label.htmlFor}`);
              if (el && isElementVisible(el)) elements.push(el);
            }
            const nestedInput = label.querySelector('input, textarea, select');
            if (nestedInput && isElementVisible(nestedInput)) elements.push(nestedInput);
          }
        }
        return elements;
      }

      if (blueprint.type === 'placeholder') {
        const inputs = querySelectorAllDeep('input, textarea');
        return inputs.filter(input => {
          const ph = (input.placeholder || '').trim().toLowerCase();
          return ph === blueprint.value.toLowerCase() && isElementVisible(input);
        });
      }

      if (blueprint.type === 'text') {
        const queryVal = blueprint.value.toLowerCase().trim().replace(/\s+/g, ' ');
        const elements = querySelectorAllDeep('button, input[type="button"], input[type="submit"], input[type="text"], input[type="search"], a, [role="button"], span, div, p, label');
        return elements.filter(el => {
          const text = (el.innerText || el.textContent || el.value || '').toLowerCase().trim().replace(/\s+/g, ' ');
          return (text === queryVal || text.includes(queryVal)) && isElementVisible(el);
        });
      }

      if (blueprint.type === 'altText') {
        const elements = querySelectorAllDeep('img, input[type="image"]');
        return elements.filter(el => {
          const alt = (el.getAttribute('alt') || '').trim().toLowerCase();
          return alt === blueprint.value.toLowerCase() && isElementVisible(el);
        });
      }

      if (blueprint.type === 'title') {
        const elements = querySelectorAllDeep('*');
        return elements.filter(el => {
          const title = (el.getAttribute('title') || '').trim().toLowerCase();
          return title === blueprint.value.toLowerCase() && isElementVisible(el);
        });
      }

      if (blueprint.type === 'id') {
        const el = querySelectorDeep(`#${blueprint.value}`);
        return el && isElementVisible(el) ? [el] : [];
      }

      if (blueprint.type === 'css') {
        const el = querySelectorDeep(blueprint.value);
        return el && isElementVisible(el) ? [el] : [];
      }

    } catch (err) {
      console.error('All selector resolve exception:', err);
    }
    return [];
  }

  function generateSemanticLocator(el) {
    if (!(el instanceof Element)) return null;

    // Strict uniqueness verifier: a locator is accepted ONLY if it resolves to exactly 1 unique element (this element)
    const isUnique = (candidate) => {
      const matches = resolveAllSemanticLocators(candidate);
      return matches.length === 1 && matches[0] === el;
    };

    // 1. getByTestId
    const testIdAttrs = ['data-testid', 'data-test-id', 'data-qa', 'test-id'];
    for (const attr of testIdAttrs) {
      const val = el.getAttribute(attr);
      if (val && val.trim()) {
        const cleanVal = val.trim();
        const candidate = { type: 'testId', value: cleanVal, selectorText: `getByTestId("${cleanVal}")` };
        if (isUnique(candidate)) return candidate;
      }
    }

    // 2. getByRole
    const role = getImplicitRole(el);
    if (role && role !== 'generic') {
      const name = getAccessibleName(el);
      if (name && name.trim()) {
        const cleanName = name.trim().replace(/"/g, '\\"').replace(/\s+/g, ' ');
        if (cleanName.length > 1 && cleanName.length < 50) {
          const candidate = { 
            type: 'role', 
            role: role, 
            name: cleanName, 
            selectorText: `getByRole("${role}", { name: "${cleanName}" })` 
          };
          if (isUnique(candidate)) return candidate;
        }
      }
    }

    // 3. getByLabel
    let labelText = '';
    if (el.id) {
      const matchingLabel = querySelectorDeep(`label[for="${el.id.trim()}"]`);
      if (matchingLabel && (matchingLabel.innerText || matchingLabel.textContent).trim()) {
        labelText = (matchingLabel.innerText || matchingLabel.textContent).trim();
      }
    }
    if (!labelText) {
      const parentLabel = el.closest('label');
      if (parentLabel && (parentLabel.innerText || parentLabel.textContent).trim()) {
        labelText = (parentLabel.innerText || parentLabel.textContent).trim();
      }
    }
    if (labelText) {
      const cleanLabel = labelText.replace(/[:*]/g, '').trim().replace(/"/g, '\\"').replace(/\s+/g, ' ');
      if (cleanLabel.length > 2 && cleanLabel.length < 50) {
        const candidate = { type: 'label', value: cleanLabel, selectorText: `getByLabel("${cleanLabel}")` };
        if (isUnique(candidate)) return candidate;
      }
    }

    // 4. getByPlaceholder
    const placeholder = el.getAttribute('placeholder');
    if (placeholder && placeholder.trim()) {
      const cleanPlaceholder = placeholder.trim().replace(/"/g, '\\"');
      const candidate = { type: 'placeholder', value: cleanPlaceholder, selectorText: `getByPlaceholder("${cleanPlaceholder}")` };
      if (isUnique(candidate)) return candidate;
    }

    // 5. getByText
    const tagName = el.tagName.toLowerCase();
    const isClickableOrTextNode = ['button', 'a', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'span', 'p', 'label'].includes(tagName) || el.getAttribute('role') === 'button' || el.classList.contains('btn') || el.classList.contains('button');
    if (isClickableOrTextNode) {
      const textVal = (el.innerText || el.textContent || el.value || '').trim();
      if (textVal && textVal.length > 1 && textVal.length < 50) {
        const cleanText = textVal.replace(/"/g, '\\"').replace(/\s+/g, ' ');
        const candidate = { type: 'text', value: cleanText, selectorText: `getByText("${cleanText}")` };
        if (isUnique(candidate)) return candidate;
      }
    }

    // 6. getByAltText
    const alt = el.getAttribute('alt');
    if (alt && alt.trim()) {
      const cleanAlt = alt.trim().replace(/"/g, '\\"');
      const candidate = { type: 'altText', value: cleanAlt, selectorText: `getByAltText("${cleanAlt}")` };
      if (isUnique(candidate)) return candidate;
    }

    // 7. getByTitle
    const title = el.getAttribute('title');
    if (title && title.trim()) {
      const cleanTitle = title.trim().replace(/"/g, '\\"');
      const candidate = { type: 'title', value: cleanTitle, selectorText: `getByTitle("${cleanTitle}")` };
      if (isUnique(candidate)) return candidate;
    }

    // 8. Unique static ID (if unique and not dynamic)
    if (el.id && !isDynamicId(el.id)) {
      const cleanId = el.id.trim();
      const candidate = { type: 'id', value: cleanId, selectorText: `#${cleanId}` };
      if (isUnique(candidate)) return candidate;
    }

    // 9. Structured CSS selector fallback (guaranteed to be unique by tree index mapping)
    const cssPath = generateCSSSelector(el);
    return { type: 'css', value: cssPath, selectorText: cssPath };
  }

  function resolveSemanticLocator(blueprint) {
    const matches = resolveAllSemanticLocators(blueprint);
    return matches.length > 0 ? matches[0] : null;
  }

  function generateCSSSelector(el) {
    const path = [];
    while (el && el.nodeType === Node.ELEMENT_NODE) {
      let selector = el.nodeName.toLowerCase();
      if (el.id) {
        selector += '#' + el.id.trim();
        path.unshift(selector);
        break;
      } else {
        let sibling = el;
        let nth = 1;
        while (sibling = sibling.previousElementSibling) {
          if (sibling.nodeName.toLowerCase() === el.nodeName.toLowerCase()) {
            nth++;
          }
        }
        if (nth > 1) {
          selector += `:nth-of-type(${nth})`;
        }
      }
      path.unshift(selector);
      el = el.parentNode;
    }
    return path.join(' > ');
  }

  /**
   * Mounts the Shadow DOM Widget
   */
  async function renderWidget() {
    let rootContainer = document.getElementById('coupon-autofill-extension-root');
    let wasDrawerOpen = false;
    let savedScrollTop = 0;
    let wasBatchBarVisible = false;
    let isReusingDrawer = false;
    
    if (rootContainer) {
      shadowRoot = rootContainer.shadowRoot;
      const oldDrawer = shadowRoot ? shadowRoot.querySelector('.sidebar-drawer') : null;
      if (oldDrawer && oldDrawer.classList.contains('open')) {
        wasDrawerOpen = true;
      }
      const oldBody = shadowRoot ? shadowRoot.querySelector('.drawer-body') : null;
      if (oldBody) {
        savedScrollTop = oldBody.scrollTop;
      }
      const oldBatchBar = shadowRoot ? shadowRoot.querySelector('.batch-action-bar') : null;
      if (oldBatchBar) {
        wasBatchBarVisible = true;
      }
      
      // Keep the style sheet and launcher elements permanently to avoid style recalculation flashing
      if (shadowRoot && shadowRoot.querySelector('style') && shadowRoot.querySelector('.floating-trigger') && oldDrawer) {
        isReusingDrawer = true;
      } else if (shadowRoot) {
        // Clear shadow root elements only if some crucial element is missing
        shadowRoot.innerHTML = '';
      }
    } else {
      rootContainer = document.createElement('div');
      rootContainer.id = 'coupon-autofill-extension-root';
      document.body.appendChild(rootContainer);
      shadowRoot = rootContainer.attachShadow({ mode: 'open' });
    }

    const settings = await window.CouponUtils.getSettings();

    const styles = `
      :host {
        all: initial;
        font-family: 'Plus Jakarta Sans', system-ui, -apple-system, sans-serif;
      }
      
      .floating-trigger {
        position: fixed;
        bottom: 80px;
        right: 24px;
        width: 56px;
        height: 56px;
        border-radius: 50%;
        background: linear-gradient(135deg, #8B5CF6 0%, #6366F1 100%);
        box-shadow: 0 4px 20px rgba(139, 92, 246, 0.4), inset 0 1px 1px rgba(255,255,255,0.2);
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
        z-index: 999999;
        transition: all 0.3s cubic-bezier(0.175, 0.885, 0.32, 1.275);
        color: #FFF;
      }
      
      .floating-trigger:hover {
        transform: scale(1.1) rotate(5deg);
        box-shadow: 0 8px 30px rgba(139, 92, 246, 0.6);
      }
      
      .floating-trigger svg {
        width: 24px;
        height: 24px;
      }
      
      .badge-count {
        position: absolute;
        top: -2px;
        right: -2px;
        background: #EF4444;
        color: white;
        border-radius: 50%;
        font-size: 10px;
        font-weight: 700;
        width: 20px;
        height: 20px;
        display: flex;
        align-items: center;
        justify-content: center;
        border: 2px solid #FFF;
      }
      
      .sidebar-drawer {
        --bg-drawer: rgba(11, 10, 17, 0.85);
        --color-text-main: #F3F4F6;
        --color-text-muted: #6B7280;
        --color-text-accent: #C4B5FD;
        --color-text-secondary: #9CA3AF;
        
        --bg-card: rgba(20, 18, 31, 0.6);
        --border-card: rgba(138, 92, 246, 0.12);
        --color-val: #FFF;
        --color-code: #E0E7FF;
        
        --bg-btn-outline: rgba(255, 255, 255, 0.03);
        --border-btn-outline: rgba(255, 255, 255, 0.1);
        --color-btn-outline: #9CA3AF;
        
        --bg-btn-active: rgba(139, 92, 246, 0.15);
        --border-btn-active: #8B5CF6;
        --color-btn-active: #FFF;
        
        --bg-picker-tool: rgba(30, 27, 75, 0.2);
        --border-picker-tool: rgba(139, 92, 246, 0.25);
        --bg-picker-row: rgba(20, 18, 31, 0.5);
        --border-picker-row: rgba(255, 255, 255, 0.03);
        
        --bg-base-select: #14121F;
        --border-select: rgba(138, 92, 246, 0.2);
        --bg-btn-hover: rgba(255, 255, 255, 0.08);
        --bg-toast: #1E1B4B;
        --border-toast: #8B5CF6;

        position: fixed;
        top: 0;
        right: -340px;
        width: 320px;
        height: 100vh;
        background: var(--bg-drawer);
        backdrop-filter: blur(20px);
        -webkit-backdrop-filter: blur(20px);
        border-left: 1px solid rgba(138, 92, 246, 0.2);
        box-shadow: -10px 0 30px rgba(0, 0, 0, 0.5);
        z-index: 9999999;
        transition: right 0.4s cubic-bezier(0.16, 1, 0.3, 1);
        display: flex;
        flex-direction: column;
        color: var(--color-text-main);
      }
      
      .sidebar-drawer.open {
        right: 0;
      }
      
      .sidebar-drawer.no-transition {
        transition: none !important;
      }
      
      .drawer-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 20px;
        border-bottom: 1px solid rgba(138, 92, 246, 0.15);
        background: linear-gradient(180deg, rgba(139, 92, 246, 0.08) 0%, rgba(0,0,0,0) 100%);
      }
      
      .brand-title {
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 16px;
        font-weight: 700;
        background: linear-gradient(90deg, #FFF 0%, #C4B5FD 100%);
        -webkit-background-clip: text;
        -webkit-text-fill-color: transparent;
      }
      
      .header-actions {
        display: flex;
        align-items: center;
        gap: 4px;
      }

      .refresh-btn, .close-btn {
        background: none;
        border: none;
        color: #9CA3AF;
        cursor: pointer;
        padding: 6px;
        border-radius: 50%;
        display: flex;
        align-items: center;
        justify-content: center;
        transition: all 0.2s;
      }
      
      .refresh-btn:hover, .close-btn:hover {
        background: rgba(255, 255, 255, 0.08);
        color: #FFF;
      }

      .refresh-btn.spinning svg {
        animation: spin 0.8s linear infinite;
      }

      @keyframes spin {
        from { transform: rotate(0deg); }
        to { transform: rotate(360deg); }
      }
      
      .drawer-body {
        flex: 1;
        overflow-y: auto;
        padding: 16px;
        display: flex;
        flex-direction: column;
        gap: 12px;
      }
      
      .platform-context {
        display: flex;
        flex-direction: column;
        gap: 6px;
        background: rgba(139, 92, 246, 0.08);
        border: 1px solid rgba(139, 92, 246, 0.15);
        border-radius: 10px;
        padding: 10px 12px;
      }
      
      .platform-context select {
        width: 100%;
        background-color: var(--bg-base-select);
        border: 1px solid var(--border-select);
        border-radius: 6px;
        padding: 6px 10px;
        color: var(--color-text-main);
        font-family: inherit;
        font-size: 12px;
        outline: none;
        cursor: pointer;
      }
      
      /* Platform Brand Accents */
      .coupon-card.amazon {
        --platform-accent: #FF9900;
        --platform-accent-glow: rgba(255, 153, 0, 0.12);
        --platform-accent-text: #B35000;
      }
      .coupon-card.amazonfresh {
        --platform-accent: #10B981;
        --platform-accent-glow: rgba(16, 185, 129, 0.12);
        --platform-accent-text: #047857;
      }
      .coupon-card.flipkart {
        --platform-accent: #2874F0;
        --platform-accent-glow: rgba(40, 116, 240, 0.12);
        --platform-accent-text: #1E40AF;
      }
      .coupon-card.zepto {
        --platform-accent: #7C3AED;
        --platform-accent-glow: rgba(124, 58, 237, 0.12);
        --platform-accent-text: #5B21B6;
      }
      .coupon-card.blinkit {
        --platform-accent: #EAB308;
        --platform-accent-glow: rgba(234, 179, 8, 0.12);
        --platform-accent-text: #854D0E;
      }
      .coupon-card.swiggy {
        --platform-accent: #FC8019;
        --platform-accent-glow: rgba(252, 128, 25, 0.12);
        --platform-accent-text: #C2410C;
      }
      .coupon-card.myntra {
        --platform-accent: #FF3F6C;
        --platform-accent-glow: rgba(255, 63, 108, 0.12);
        --platform-accent-text: #C2185B;
      }
      .coupon-card.nykaa {
        --platform-accent: #FC2779;
        --platform-accent-glow: rgba(252, 39, 121, 0.12);
        --platform-accent-text: #B91C56;
      }
      .coupon-card.ajio {
        --platform-accent: #2F4F4F;
        --platform-accent-glow: rgba(47, 79, 79, 0.12);
        --platform-accent-text: #1E293B;
      }
      .coupon-card.bigbasket {
        --platform-accent: #84C225;
        --platform-accent-glow: rgba(132, 194, 37, 0.12);
        --platform-accent-text: #3F700B;
      }
      .coupon-card.bookmyshow {
        --platform-accent: #DF183C;
        --platform-accent-glow: rgba(223, 24, 60, 0.12);
        --platform-accent-text: #A81232;
      }
      .coupon-card.makemytrip {
        --platform-accent: #0D62AD;
        --platform-accent-glow: rgba(13, 98, 173, 0.12);
        --platform-accent-text: #0B467D;
      }
      .coupon-card.uber {
        --platform-accent: #111827;
        --platform-accent-glow: rgba(17, 24, 39, 0.12);
        --platform-accent-text: #111827;
      }
      .coupon-card.ola {
        --platform-accent: #A6C307;
        --platform-accent-glow: rgba(166, 195, 7, 0.12);
        --platform-accent-text: #526E05;
      }
      .coupon-card.dominos {
        --platform-accent: #006491;
        --platform-accent-glow: rgba(0, 100, 145, 0.12);
        --platform-accent-text: #004D70;
      }
      .coupon-card.starbucks {
        --platform-accent: #00704A;
        --platform-accent-glow: rgba(0, 112, 74, 0.12);
        --platform-accent-text: #005035;
      }
      .coupon-card.croma {
        --platform-accent: #007E7A;
        --platform-accent-glow: rgba(0, 126, 122, 0.12);
        --platform-accent-text: #005B58;
      }
      .coupon-card.reliancedigital {
        --platform-accent: #005B9C;
        --platform-accent-glow: rgba(0, 91, 156, 0.12);
        --platform-accent-text: #004481;
      }
      .coupon-card.decathlon {
        --platform-accent: #0082C3;
        --platform-accent-glow: rgba(0, 130, 195, 0.12);
        --platform-accent-text: #005A87;
      }
      .coupon-card.tatacliq {
        --platform-accent: #E72065;
        --platform-accent-glow: rgba(231, 32, 101, 0.12);
        --platform-accent-text: #A81143;
      }
      .coupon-card.generic {
        --platform-accent: #8B5CF6;
        --platform-accent-glow: rgba(139, 92, 246, 0.12);
        --platform-accent-text: #8B5CF6;
      }

      .coupon-card {
        /* Default brand accent variables for unstyled platforms */
        --platform-accent: #8B5CF6;
        --platform-accent-glow: rgba(139, 92, 246, 0.12);
        --platform-accent-text: #8B5CF6;

        background: var(--bg-card);
        border: 1px solid var(--border-card);
        border-radius: 12px;
        padding: 14px;
        display: flex;
        flex-direction: column;
        gap: 8px;
        position: relative;
        transition: all 0.25s ease;
        overflow: hidden;
      }
      
      .coupon-card::before {
        content: '';
        position: absolute;
        left: 0;
        top: 0;
        height: 100%;
        width: 3px;
        background: var(--platform-accent);
      }
      
      .coupon-card:hover {
        border-color: var(--platform-accent);
        transform: translateY(-1px);
        box-shadow: 0 4px 15px var(--platform-accent-glow);
      }

      .coupon-card .btn-primary {
        background: var(--platform-accent);
        color: white;
        box-shadow: 0 2px 8px var(--platform-accent-glow);
      }

      .coupon-card .btn-primary:hover {
        background: var(--platform-accent);
        opacity: 0.92;
        box-shadow: 0 4px 12px var(--platform-accent-glow);
      }
      
      .coupon-header {
        display: flex;
        justify-content: space-between;
        align-items: center;
      }
      
      .coupon-val {
        font-size: 13px;
        font-weight: 700;
        color: var(--color-val);
      }
      
      .coupon-source {
        font-size: 9.5px;
        color: var(--color-text-secondary);
      }
      
      .coupon-code-box {
        background: rgba(0, 0, 0, 0.3);
        border: 1px solid rgba(255, 255, 255, 0.05);
        border-radius: 6px;
        padding: 8px 10px;
        font-family: monospace;
        font-size: 13px;
        font-weight: 700;
        letter-spacing: 0.5px;
        color: var(--color-code);
        display: flex;
        justify-content: space-between;
        align-items: center;
      }

      .pin-box {
        display: flex;
        justify-content: space-between;
        align-items: center;
        background: rgba(16, 185, 129, 0.06);
        border: 1px solid rgba(16, 185, 129, 0.12);
        border-radius: 6px;
        padding: 6px 10px;
        font-family: monospace;
        font-size: 11px;
        color: #10B981;
      }
      
      .btn-icon-only {
        background: none;
        border: none;
        color: #9CA3AF;
        cursor: pointer;
        padding: 2px;
        border-radius: 4px;
        display: flex;
        align-items: center;
      }
      
      .btn-icon-only:hover {
        color: #FFF;
        background: rgba(255,255,255,0.06);
      }
      
      .card-actions {
        display: flex;
        gap: 8px;
        margin-top: 4px;
      }
      
      .btn {
        flex: 1;
        font-family: inherit;
        font-size: 11px;
        font-weight: 600;
        padding: 8px 12px;
        border-radius: 6px;
        border: none;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 4px;
        transition: all 0.2s;
      }
      
      .btn-primary {
        background: #8B5CF6;
        color: white;
      }
      .btn-primary:hover {
        background: #7C3AED;
      }
      
      .btn-outline {
        background: var(--bg-btn-outline);
        color: var(--color-btn-outline);
        border: 1px solid var(--border-btn-outline);
      }
      .btn-outline:hover {
        background: rgba(255,255,255,0.1);
        color: #FFF;
      }

      .redeem-prompt-overlay {
        display: none;
        background: rgba(245, 158, 11, 0.06);
        border: 1px dashed rgba(245, 158, 11, 0.25);
        border-radius: 8px;
        padding: 10px;
        margin-top: 6px;
        box-sizing: border-box;
        animation: slideInPrompt 0.2s ease-out;
      }
      
      .coupon-card.prompt-active .card-actions {
        display: none;
      }
      
      .coupon-card.prompt-active .redeem-prompt-overlay {
        display: block;
      }
      
      @keyframes slideInPrompt {
        from { opacity: 0; transform: translateY(4px); }
        to { opacity: 1; transform: translateY(0); }
      }
      
      .picker-tool {
        background: var(--bg-picker-tool);
        border: 1px solid var(--border-picker-tool);
        border-radius: 12px;
        padding: 14px;
        display: flex;
        flex-direction: column;
        gap: 12px;
        box-shadow: 0 4px 20px rgba(0, 0, 0, 0.3), inset 0 1px 1px rgba(255, 255, 255, 0.05);
      }
      
      .picker-title-row {
        display: flex;
        align-items: center;
        gap: 8px;
        font-size: 11px;
        font-weight: 700;
        color: #C4B5FD;
        text-transform: uppercase;
        letter-spacing: 0.5px;
        transition: color 0.2s ease;
      }
      
      .picker-title-row:hover {
        color: #FFF !important;
      }

      .picker-title-row svg {
        color: #8B5CF6;
        filter: drop-shadow(0 0 4px rgba(139, 92, 246, 0.4));
      }
      
      .picker-status-card {
        display: flex;
        flex-direction: column;
        gap: 8px;
        width: 100%;
      }

      .picker-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        background: var(--bg-picker-row);
        border: 1px solid var(--border-picker-row);
        border-radius: 8px;
        padding: 8px 12px;
        transition: all 0.2s ease;
        box-sizing: border-box;
      }

      .picker-row:hover {
        background: rgba(20, 18, 31, 0.75);
        border-color: rgba(139, 92, 246, 0.15);
      }

      .picker-row-info {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
        flex: 1;
      }

      .picker-row-info svg {
        width: 14px;
        height: 14px;
        color: #A78BFA;
        flex-shrink: 0;
      }

      .picker-row-details {
        display: flex;
        flex-direction: column;
        min-width: 0;
        text-align: left;
      }

      .picker-field-name {
        font-size: 10.5px;
        font-weight: 600;
        color: #E5E7EB;
      }

      .picker-field-selector {
        font-size: 9px;
        font-family: monospace;
        color: #A78BFA;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        max-width: 140px;
        margin-top: 1px;
      }

      /* Premium Pill Badges */
      .badge-status {
        font-size: 8px;
        font-weight: 700;
        text-transform: uppercase;
        padding: 3px 7px;
        border-radius: 6px;
        display: inline-flex;
        align-items: center;
        gap: 4px;
        flex-shrink: 0;
      }

      .badge-status.mapped {
        background: rgba(16, 185, 129, 0.1);
        color: #10B981;
        border: 1px solid rgba(16, 185, 129, 0.2);
      }

      .badge-status.unmapped {
        background: rgba(239, 68, 68, 0.08);
        color: #EF4444;
        border: 1px solid rgba(239, 68, 68, 0.15);
      }

      .badge-status.optional {
        background: rgba(255, 255, 255, 0.04);
        color: #9CA3AF;
        border: 1px solid rgba(255, 255, 255, 0.08);
      }
      
      .badge-status-dot {
        width: 4px;
        height: 4px;
        border-radius: 50%;
        background-color: currentColor;
      }

      .btn-configure {
        background: linear-gradient(135deg, rgba(139, 92, 246, 0.1) 0%, rgba(99, 102, 241, 0.1) 100%);
        border: 1px solid rgba(139, 92, 246, 0.3);
        color: #C4B5FD;
        font-weight: 700;
        letter-spacing: 0.3px;
        font-size: 11px;
        padding: 8px 12px;
        border-radius: 8px;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        transition: all 0.25s ease;
      }

      .btn-configure:hover {
        background: linear-gradient(135deg, rgba(139, 92, 246, 0.2) 0%, rgba(99, 102, 241, 0.2) 100%);
        border-color: #8B5CF6;
        color: #FFF;
        box-shadow: 0 0 10px rgba(139, 92, 246, 0.2);
      }
      
      .empty-state {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        padding: 40px 10px;
        text-align: center;
      }
      
      .empty-icon {
        font-size: 28px;
        margin-bottom: 10px;
      }
      
      .empty-text {
        font-size: 12px;
        font-weight: 600;
        color: #9CA3AF;
      }
      
      .empty-subtext {
        font-size: 10px;
        color: #6B7280;
        margin-top: 4px;
      }
      
      .toast {
        position: absolute;
        bottom: 20px;
        left: 20px;
        right: 20px;
        background: var(--bg-toast);
        border: 1px solid var(--border-toast);
        color: var(--color-text-main);
        padding: 8px 12px;
        border-radius: 8px;
        font-size: 11px;
        font-weight: 600;
        text-align: center;
        box-shadow: 0 4px 12px rgba(0,0,0,0.3);
        z-index: 10000;
        opacity: 0;
        transform: translateY(10px);
        transition: all 0.3s cubic-bezier(0.175, 0.885, 0.32, 1.275);
      }
      
      .toast.show {
        opacity: 1;
        transform: translateY(0);
      }

      /* LIGHT THEME DESIGN OVERRIDES (Premium Glassmorphism - Cross-Browser Compatible) */
      .sidebar-drawer.light-theme {
        --bg-drawer: rgba(243, 244, 246, 0.95);
        --color-text-main: #1F2937;
        --color-text-muted: #5F6368;
        --color-text-accent: #6D28D9;
        --color-text-secondary: #374151;
        
        --bg-card: #FFFFFF;
        --border-card: rgba(139, 92, 246, 0.2);
        --color-val: #1F2937;
        --color-code: #4338CA;
        
        --bg-btn-outline: rgba(0, 0, 0, 0.02);
        --border-btn-outline: rgba(0, 0, 0, 0.08);
        --color-btn-outline: #4B5563;
        
        --bg-btn-active: #8B5CF6;
        --border-btn-active: #7C3AED;
        --color-btn-active: #FFF;
        
        --bg-picker-tool: rgba(139, 92, 246, 0.04);
        --border-picker-tool: rgba(139, 92, 246, 0.15);
        --bg-picker-row: #FFFFFF;
        --border-picker-row: rgba(0, 0, 0, 0.04);
        
        --bg-base-select: #FFFFFF;
        --border-select: rgba(138, 92, 246, 0.15);
        --bg-btn-hover: rgba(0, 0, 0, 0.04);
        --bg-toast: #FFFFFF;
        --border-toast: #8B5CF6;
        
        border-left: 1px solid rgba(139, 92, 246, 0.2);
        box-shadow: -10px 0 30px rgba(0, 0, 0, 0.05);
      }

      .sidebar-drawer.light-theme .brand-title {
        background: linear-gradient(90deg, #1F2937 0%, #6D28D9 100%);
        -webkit-background-clip: text;
        -webkit-text-fill-color: transparent;
      }

      .sidebar-drawer.light-theme .close-btn,
      .sidebar-drawer.light-theme .refresh-btn {
        color: #4B5563;
      }

      .sidebar-drawer.light-theme .close-btn:hover,
      .sidebar-drawer.light-theme .refresh-btn:hover {
        background: rgba(0, 0, 0, 0.04);
        color: #1F2937;
      }

      .sidebar-drawer.light-theme .coupon-card {
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.04);
      }

      .sidebar-drawer.light-theme .coupon-card:hover {
        border-color: rgba(139, 92, 246, 0.3);
        box-shadow: 0 6px 16px rgba(139, 92, 246, 0.08);
      }

      .sidebar-drawer.light-theme .picker-row:hover {
        background: rgba(0, 0, 0, 0.01);
        border-color: rgba(139, 92, 246, 0.15);
      }

      .sidebar-drawer.light-theme .picker-field-selector {
        color: #6D28D9;
      }

      .sidebar-drawer.light-theme .picker-tool {
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.03);
      }

      .sidebar-drawer.light-theme .btn-configure {
        color: var(--color-text-accent) !important;
        border-color: rgba(139, 92, 246, 0.25) !important;
      }
      .sidebar-drawer.light-theme .btn-configure:hover {
        background: rgba(139, 92, 246, 0.06) !important;
        color: var(--color-text-accent) !important;
        border-color: #8B5CF6 !important;
        box-shadow: 0 0 8px rgba(139, 92, 246, 0.1) !important;
      }

      /* Dynamic Sorting Buttons Overrides */
      .sidebar-drawer.light-theme #btn-sort-expiry,
      .sidebar-drawer.light-theme #btn-sort-value {
        background: rgba(0, 0, 0, 0.02) !important;
        border-color: rgba(0, 0, 0, 0.08) !important;
        color: var(--color-text-secondary) !important;
      }
      .sidebar-drawer.light-theme #btn-sort-expiry:hover,
      .sidebar-drawer.light-theme #btn-sort-value:hover {
        background: rgba(0, 0, 0, 0.05) !important;
        color: var(--color-text-main) !important;
      }
      .sidebar-drawer.light-theme #btn-sort-expiry[style*="#8B5CF6"],
      .sidebar-drawer.light-theme #btn-sort-value[style*="#8B5CF6"] {
        background: var(--bg-btn-active) !important;
        border-color: var(--border-btn-active) !important;
        color: var(--color-btn-active) !important;
      }

      /* Redeem Confirmation Overlay Overrides */
      .sidebar-drawer.light-theme .redeem-prompt-overlay div {
        color: #1F2937 !important;
      }

      /* Platform Context Selector Text Overrides */
      .sidebar-drawer.light-theme .platform-context span {
        color: var(--color-text-secondary) !important;
      }
      .sidebar-drawer.light-theme .platform-context span:first-child {
        color: var(--color-text-accent) !important;
      }

      /* Empty State Text Overrides */
      .sidebar-drawer.light-theme .empty-text {
        color: var(--color-text-secondary) !important;
      }
      .sidebar-drawer.light-theme .empty-subtext {
        color: var(--color-text-muted) !important;
      }

      /* Picker Title Accent Override */
      .sidebar-drawer.light-theme .picker-title-row {
        color: var(--color-text-accent) !important;
      }
      .sidebar-drawer.light-theme .picker-field-name {
        color: var(--color-text-main) !important;
      }

      /* Coupon Card Code & PIN boxes overrides */
      .sidebar-drawer.light-theme .coupon-code-box {
        background: rgba(67, 56, 202, 0.05) !important;
        border-color: rgba(67, 56, 202, 0.12) !important;
        color: #4338CA !important;
      }
      .sidebar-drawer.light-theme .coupon-code-box .copy-code,
      .sidebar-drawer.light-theme .pin-box .pin-copy {
        color: var(--color-text-secondary) !important;
      }
      .sidebar-drawer.light-theme .coupon-code-box .copy-code:hover,
      .sidebar-drawer.light-theme .pin-box .pin-copy:hover {
        color: var(--color-text-main) !important;
        background: rgba(0, 0, 0, 0.05) !important;
      }
      .sidebar-drawer.light-theme .pin-box {
        background: rgba(4, 120, 87, 0.06) !important;
        border-color: rgba(4, 120, 87, 0.12) !important;
        color: #047857 !important;
      }

      .sidebar-drawer.light-theme .toast {
        background: #FFFFFF;
        border-color: #8B5CF6;
        color: #1F2937;
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.05);
      }
      .sidebar-drawer.light-theme .batch-log-screen {
        background: rgba(255, 255, 255, 0.75) !important;
        border: 1px solid rgba(138, 92, 246, 0.2) !important;
        box-shadow: inset 0 2px 8px rgba(0, 0, 0, 0.05), 0 2px 10px rgba(0, 0, 0, 0.03) !important;
      }
      .sidebar-drawer.light-theme .batch-action-bar {
        background: rgba(255, 255, 255, 0.95) !important;
        border: 1px solid rgba(138, 92, 246, 0.2) !important;
        box-shadow: 0 8px 32px rgba(0, 0, 0, 0.08), 0 0 15px rgba(139, 92, 246, 0.05) !important;
      }
      .sidebar-drawer.light-theme .console-log-text {
        color: #374151;
      }
      .sidebar-drawer.light-theme .console-log-time {
        color: rgba(109, 40, 217, 0.65);
      }

      /* Custom Batch Redemption and Recording Styles */
      .vouchora-recording-badge {
        transition: transform 0.2s cubic-bezier(0.175, 0.885, 0.32, 1.275);
        animation: badgeBounce 0.3s cubic-bezier(0.175, 0.885, 0.32, 1.275);
      }
      @keyframes badgeBounce {
        from { transform: scale(0.3); opacity: 0; }
        to { transform: scale(1); opacity: 1; }
      }
      .coupon-card {
        padding-left: 36px !important;
      }
      .coupon-card-checkbox-container {
        position: absolute;
        left: 10px;
        top: 14px;
        z-index: 5;
        display: flex;
        align-items: center;
        justify-content: center;
      }
      .coupon-select-checkbox {
        width: 16px;
        height: 16px;
        accent-color: #8B5CF6;
        cursor: pointer;
        border-radius: 4px;
        border: 1px solid rgba(255,255,255,0.15);
        background: rgba(0,0,0,0.3);
        transition: transform 0.15s ease;
      }
      .coupon-select-checkbox:hover {
        transform: scale(1.1);
      }
      .batch-action-bar {
        position: sticky;
        bottom: 12px;
        margin: 0 12px 12px 12px;
        background: rgba(20, 18, 31, 0.95);
        backdrop-filter: blur(20px);
        border: 1px solid rgba(138, 92, 246, 0.25);
        border-radius: 20px;
        padding: 12px 16px;
        display: flex;
        gap: 8px;
        z-index: 1000;
        box-sizing: border-box;
        box-shadow: 0 8px 32px rgba(0, 0, 0, 0.5), 0 0 15px rgba(139, 92, 246, 0.1);
        animation: slideUpActionBar 0.25s cubic-bezier(0.16, 1, 0.3, 1);
      }
      .batch-action-bar.no-animate {
        animation: none !important;
      }
      @keyframes slideUpActionBar {
        from { transform: translateY(100%); }
        to { transform: translateY(0); }
      }
      .batch-hud {
        display: flex;
        flex-direction: column;
        gap: 14px;
        height: 100%;
        box-sizing: border-box;
      }
      .batch-progress-container {
        box-shadow: 0 4px 15px rgba(0,0,0,0.2);
      }
      .batch-verify, .batch-troubleshoot {
        animation: slideInComponent 0.25s cubic-bezier(0.16, 1, 0.3, 1);
      }
      @keyframes slideInComponent {
        from { opacity: 0; transform: translateY(6px); }
        to { opacity: 1; transform: translateY(0); }
      }
      .premium-spinner {
        animation: premiumRotate 2s linear infinite;
        width: 38px;
        height: 38px;
      }
      .premium-spinner .path {
        stroke-linecap: round;
        animation: premiumDash 1.5s ease-in-out infinite;
      }
      @keyframes premiumRotate {
        100% {
          transform: rotate(360deg);
        }
      }
      @keyframes premiumDash {
        0% {
          stroke-dasharray: 1, 150;
          stroke-dashoffset: 0;
        }
        50% {
          stroke-dasharray: 90, 150;
          stroke-dashoffset: -35;
        }
        100% {
          stroke-dasharray: 90, 150;
          stroke-dashoffset: -124;
        }
      }
      .batch-log-screen {
        font-family: Consolas, Monaco, 'Andale Mono', 'Ubuntu Mono', monospace;
        scrollbar-width: thin;
        scrollbar-color: rgba(139, 92, 246, 0.2) transparent;
        background: rgba(13, 11, 22, 0.65) !important;
        border: 1px solid rgba(138, 92, 246, 0.15) !important;
        border-radius: 12px !important;
        box-shadow: inset 0 2px 10px rgba(0, 0, 0, 0.4), 0 4px 20px rgba(0, 0, 0, 0.15) !important;
        padding: 12px !important;
        backdrop-filter: blur(10px);
        -webkit-backdrop-filter: blur(10px);
      }
      .batch-log-screen::-webkit-scrollbar {
        width: 4px;
      }
      .batch-log-screen::-webkit-scrollbar-thumb {
        background: rgba(139, 92, 246, 0.3);
        border-radius: 2px;
      }
      .console-log-row {
        display: flex;
        align-items: flex-start;
        gap: 8px;
        line-height: 1.5;
        margin-bottom: 4px;
        font-size: 10px;
        animation: consoleFadeIn 0.2s ease-out;
      }
      @keyframes consoleFadeIn {
        from { opacity: 0; transform: translateY(2px); }
        to { opacity: 1; transform: translateY(0); }
      }
      .console-log-time {
        color: rgba(196, 181, 253, 0.4);
        font-weight: 500;
        flex-shrink: 0;
        user-select: none;
      }
      .console-log-text {
        color: #E2E8F0;
        word-break: break-all;
      }
      .console-log-text.success {
        color: #34D399;
      }
      .console-log-text.error {
        color: #FB7185;
      }
      .console-log-text.info {
        color: #818CF8;
      }
    `;

    let styleElement = shadowRoot.querySelector('style');
    if (!styleElement) {
      styleElement = document.createElement('style');
      styleElement.textContent = styles;
      shadowRoot.appendChild(styleElement);
    }

    const matchedCoupons = couponsList.filter(c => 
      c.status === 'unredeemed' && 
      (selectedPlatformFilter === 'all' 
        ? true 
        : (c.platform && c.platform.trim().toLowerCase() === (selectedPlatformFilter || '').trim().toLowerCase()))
    );

    // Apply sorting based on user selection (Expiry or Value, with asc/desc direction)
    const sortedCoupons = [...matchedCoupons];
    sortedCoupons.sort((a, b) => {
      if (sortField === 'expiry') {
        const dateA = a.expiryDate ? new Date(a.expiryDate) : null;
        const dateB = b.expiryDate ? new Date(b.expiryDate) : null;
        
        // Push null expiry dates to the end in both directions
        if (!dateA && !dateB) return 0;
        if (!dateA) return 1;
        if (!dateB) return -1;
        
        const diff = dateA.getTime() - dateB.getTime();
        return sortOrder === 'asc' ? diff : -diff;
      } else if (sortField === 'value') {
        // Parse numerical value from string e.g. "₹1,000" -> 1000, "$10" -> 10
        const parseVal = (str) => {
          if (!str) return 0;
          const clean = str.replace(/[^\d]/g, '');
          return clean ? parseFloat(clean) : 0;
        };
        const valA = parseVal(a.value);
        const valB = parseVal(b.value);
        
        const diff = valA - valB;
        return sortOrder === 'asc' ? diff : -diff;
      }
      return 0;
    });
    const countBadge = matchedCoupons.length > 0 && !isSyncing ? `<div class="badge-count">${matchedCoupons.length}</div>` : '';
    
    let launcher, drawer;
    
    if (isReusingDrawer) {
      launcher = shadowRoot.querySelector('.floating-trigger');
      drawer = shadowRoot.querySelector('.sidebar-drawer');
      
      // Update launcher inner HTML (refresh count badge)
      launcher.innerHTML = `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"></path>
        </svg>
        ${countBadge}
      `;
      if (settings.showSidebarBubble === false) {
        launcher.style.display = 'none';
      } else {
        launcher.style.display = 'flex';
      }
      
      // Update drawer theme
      if (settings.theme === 'light') {
        drawer.classList.add('light-theme');
      } else {
        drawer.classList.remove('light-theme');
      }
    } else {
      // Create new launcher
      launcher = document.createElement('div');
      launcher.className = 'floating-trigger';
      launcher.innerHTML = `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"></path>
        </svg>
        ${countBadge}
      `;
      
      if (settings.showSidebarBubble === false) {
        launcher.style.display = 'none';
      }
      
      shadowRoot.appendChild(launcher);

      // Create new drawer
      drawer = document.createElement('div');
      drawer.className = 'sidebar-drawer';
      if (settings.theme === 'light') {
        drawer.classList.add('light-theme');
      }
    }
    
    // Fetch stored selectors
    const savedBlueprints = await window.CouponUtils.getPlatformSelectors();
    const platformSteps = savedBlueprints[currentPlatform] || [];

    let selectorDesc = '';
    
    if (isEditingMapping) {
      // Mapping Edit Mode!
      let stepsHtml = '';
      recordedSteps.forEach((step, idx) => {
        stepsHtml += `
          <div class="picker-row" style="flex-direction: column; gap: 8px; align-items: stretch; margin-bottom: 8px; border: 1px solid var(--border-picker-tool); background: var(--bg-picker-row); padding: 10px; border-radius: 8px; box-shadow: 0 2px 6px rgba(0,0,0,0.02);">
            <div style="display:flex; justify-content:space-between; align-items:center; width: 100%;">
              <span style="font-size:11px; font-weight:700; color: var(--color-text-accent);">Step ${idx + 1}</span>
              <button class="btn-icon-only btn-delete-step" data-idx="${idx}" style="color:#EF4444; padding: 2px; background:transparent; border:none; cursor:pointer;" title="Delete Step">
                <svg viewBox="0 0 24 24" fill="none" width="12" height="12" stroke="currentColor" stroke-width="2">
                  <polyline points="3 6 5 6 21 6"></polyline>
                  <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
                </svg>
              </button>
            </div>
            
            <div style="font-size: 9.5px; font-family: monospace; color: var(--color-text-main); background: var(--bg-btn-outline); border: 1px solid var(--border-btn-outline); padding: 6px 8px; border-radius: 6px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: left;" title="${step.locator.selectorText}">
              ${step.locator.selectorText}
            </div>
            
            <div style="display:flex; gap:6px; align-items:center; width: 100%;">
              <span style="font-size:10.5px; color: var(--color-text-secondary); font-weight: 500;">Action:</span>
              <select class="step-action-select" data-idx="${idx}" style="flex:1; background: var(--bg-base-select); border: 1px solid var(--border-select); border-radius: 6px; padding: 6px; color: var(--color-text-main); font-size:10.5px; outline:none; cursor: pointer; font-family: inherit;">
                <option value="fill_code" ${step.action === 'fill_code' ? 'selected' : ''}>Fill Code</option>
                <option value="fill_pin" ${step.action === 'fill_pin' ? 'selected' : ''}>Fill PIN</option>
                <option value="click" ${step.action === 'click' ? 'selected' : ''}>Click</option>
              </select>
            </div>
          </div>
        `;
      });
      
      selectorDesc = `
        <div style="display:flex; flex-direction:column; gap:8px; width:100%;">
          <div style="font-size:10px; font-weight:700; color:#F59E0B; text-transform:uppercase; margin-bottom:4px; text-align:left;">Map Actions to Steps</div>
          ${stepsHtml}
          <div style="display:flex; gap:6px; margin-top:8px;">
            <button class="btn btn-primary" id="btn-save-mapping" style="flex:1; font-size:10px; padding:6px 10px;">Save Steps</button>
            <button class="btn btn-outline" id="btn-cancel-mapping" style="flex:1; font-size:10px; padding:6px 10px;">Cancel</button>
          </div>
        </div>
      `;
    } else {
      // Standard View: Show saved steps summary
      if (platformSteps.length === 0) {
        selectorDesc = `
          <div style="text-align:center; padding:12px; font-size:11px; color: var(--color-text-muted); border:1px dashed var(--border-picker-tool); border-radius:8px; width: 100%; box-sizing: border-box; background: var(--bg-picker-tool);">
            No recorded steps for ${currentPlatform.toUpperCase()}. Click below to record checkout steps.
          </div>
        `;
      } else {
        let stepsSummaryHtml = '';
        platformSteps.forEach((step, idx) => {
          let actionLabel = '';
          let dotColor = '#9CA3AF';
          if (step.action === 'fill_code') {
            actionLabel = 'Fill Code';
            dotColor = '#8B5CF6';
          } else if (step.action === 'fill_pin') {
            actionLabel = 'Fill PIN';
            dotColor = '#10B981';
          } else if (step.action === 'click') {
            actionLabel = 'Click';
            dotColor = '#F59E0B';
          }
          
          stepsSummaryHtml += `
            <div class="picker-row" style="padding: 6px 10px; margin-bottom: 6px; width: 100%; box-sizing: border-box;">
              <div class="picker-row-info">
                <span style="font-size:9.5px; font-weight:700; color: var(--color-text-accent); margin-right:4px;">#${idx + 1}</span>
                <div class="picker-row-details" style="text-align: left;">
                  <span class="picker-field-name" style="font-size:10.5px;">${actionLabel}</span>
                  <span class="picker-field-selector" style="font-size:8px; max-width:140px;" title="${step.locator.selectorText}">${step.locator.selectorText}</span>
                </div>
              </div>
              <span class="badge-status" style="border-color: ${dotColor}; color: ${dotColor}; background: var(--bg-btn-outline); font-size: 8px; padding: 2px 5px; border-radius: 4px;">
                Mapped
              </span>
            </div>
          `;
        });
        
        selectorDesc = `
          <div style="display:flex; flex-direction:column; width:100%;">
            ${stepsSummaryHtml}
          </div>
        `;
      }
    }

    let couponCardsHtml = '';
    if (isSyncing) {
      couponCardsHtml = `
        <div class="empty-state">
          <div class="empty-icon" style="display: flex; justify-content: center; margin-bottom: 16px;">
            <svg class="premium-spinner" viewBox="0 0 50 50">
              <defs>
                <linearGradient id="spinner-grad" x1="0%" y1="0%" x2="100%" y2="100%">
                  <stop offset="0%" stop-color="#8B5CF6" />
                  <stop offset="100%" stop-color="#6366F1" />
                </linearGradient>
              </defs>
              <circle class="path" cx="25" cy="25" r="20" fill="none" stroke="url(#spinner-grad)" stroke-width="4.5" stroke-linecap="round"></circle>
            </svg>
          </div>
          <div class="empty-text">Syncing active coupons...</div>
          <div class="empty-subtext">Fetching latest coupon database from your Google Sheet.</div>
        </div>
      `;
    } else if (matchedCoupons.length === 0) {
      const displayFilterName = selectedPlatformFilter ? selectedPlatformFilter.toUpperCase() : 'selected platform';
      couponCardsHtml = `
        <div class="empty-state">
          <div class="empty-icon">🎟️</div>
          <div class="empty-text">No active vouchers</div>
          <div class="empty-subtext">No unredeemed vouchers synced for ${displayFilterName}. Select another platform above or check your Google Sheet.</div>
        </div>
      `;
    } else {
      sortedCoupons.forEach(c => {
        const pinHtml = c.pin 
          ? `
          <div class="pin-box">
            <span>PIN: ${c.pin}</span>
            <button class="btn-icon-only pin-copy" data-pin="${c.pin}">
              <svg viewBox="0 0 24 24" fill="none" width="10" height="10" stroke="currentColor" stroke-width="2">
                <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
              </svg>
            </button>
          </div>
          ` 
          : '';

        couponCardsHtml += `
          <div class="coupon-card ${c.platform ? c.platform.trim().toLowerCase() : 'generic'}" id="card-${c.id}">
            <div class="coupon-card-checkbox-container">
              <input type="checkbox" class="coupon-select-checkbox" data-id="${c.id}" ${selectedCoupons.has(c.id) ? 'checked' : ''}>
            </div>
            <div class="coupon-header">
              <span class="coupon-val">${c.value}</span>
              <span class="coupon-source">${c.expiryDate ? 'Exp: ' + c.expiryDate : 'No Expiry'}</span>
            </div>
            <div class="coupon-code-box">
              <span>${c.code}</span>
              <button class="btn-icon-only copy-code" data-code="${c.code}">
                <svg viewBox="0 0 24 24" fill="none" width="12" height="12" stroke="currentColor" stroke-width="2">
                  <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
                  <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
                </svg>
              </button>
            </div>
            ${pinHtml}
            <div class="card-actions">
              <button class="btn btn-primary btn-fill" data-id="${c.id}" data-code="${c.code}" data-pin="${c.pin || ''}">Auto-Fill</button>
              <button class="btn btn-outline btn-redeemed" data-id="${c.id}">Redeemed</button>
            </div>
            <div class="redeem-prompt-overlay">
              <div style="font-size:10px; font-weight:700; color:#F59E0B; margin-bottom:4px; text-transform:uppercase; letter-spacing:0.5px; display:flex; align-items:center; gap:4px;">
                <svg viewBox="0 0 24 24" fill="none" width="10" height="10" stroke="currentColor" stroke-width="2.5">
                  <circle cx="12" cy="12" r="10"/>
                  <line x1="12" y1="8" x2="12" y2="12"/>
                  <line x1="12" y1="16" x2="12.01" y2="16"/>
                </svg>
                Confirm Redemption
              </div>
              <div style="font-size:10px; color:#D1D5DB; margin-bottom:8px; line-height:1.3;">Did the voucher redeem successfully?</div>
              <div style="display:flex; gap:6px;">
                <button class="btn btn-yes" data-id="${c.id}" style="background:#10B981; color:white; font-size:10px; padding:6px 10px;">Yes, Redeemed</button>
                <button class="btn btn-outline btn-no" data-id="${c.id}" style="font-size:10px; padding:6px 10px;">No</button>
              </div>
            </div>
          </div>
        `;
      });
    }

    // Collect all unique, non-empty platform values in active coupons
    const platformsInCoupons = new Set(
      couponsList
        .filter(c => c.status === 'unredeemed' && c.platform)
        .map(c => c.platform.trim().toLowerCase())
    );
    
    // Always guarantee baseline options are included
    platformsInCoupons.add('amazon');
    platformsInCoupons.add('flipkart');
    platformsInCoupons.add('generic');
    
    // Proactively guarantee currently active page and selected filters exist in dropdown options list
    if (currentPlatform) platformsInCoupons.add(currentPlatform.trim().toLowerCase());
    if (selectedPlatformFilter && selectedPlatformFilter !== 'all') {
      platformsInCoupons.add(selectedPlatformFilter.trim().toLowerCase());
    }
    
    // Generate dropdown options markup dynamically
    let selectOptionsMarkup = '';
    
    if (isSyncing && !selectedPlatformFilter) {
      selectOptionsMarkup += `<option value="" disabled selected>Syncing platforms...</option>`;
    }
    
    const isAllSelected = selectedPlatformFilter === 'all' ? 'selected' : '';
    selectOptionsMarkup += `<option value="all" ${isAllSelected}>All Platforms</option>`;

    Array.from(platformsInCoupons).sort().forEach(platform => {
      const displayName = platform === 'generic' ? 'Other' : platform.charAt(0).toUpperCase() + platform.slice(1);
      const isSelected = selectedPlatformFilter === platform ? 'selected' : '';
      selectOptionsMarkup += `<option value="${platform}" ${isSelected}>${displayName} Vouchers</option>`;
    });

    const detectionTag = selectedPlatformFilter === 'all'
      ? 'All Vouchers'
      : (currentPlatform === selectedPlatformFilter 
        ? `Auto-Detected (${currentPlatform.toUpperCase()})` 
        : `Manual Override`);

    let drawerBodyHtml = '';
    
    if (activeBatch.isRunning) {
      // BATCH HUD MODE!
      const totalCoupons = activeBatch.couponIds.length;
      const currentIndex = activeBatch.currentIndex;
      const progressPercent = Math.round((currentIndex / totalCoupons) * 100);
      
      const currentCouponId = activeBatch.couponIds[currentIndex];
      const currentCoupon = couponsList.find(c => c.id === currentCouponId) || { code: 'N/A', value: 'N/A' };
      
      let logLinesHtml = '';
      batchLogs.forEach(line => {
        logLinesHtml += renderLogLineToHtml(line);
      });
      
      const isFailed = (batchStatus === 'failed');
      const isVerifying = (batchStatus === 'verifying');
      
      // Determine what element failed
      let failedStepName = 'Element';
      let failedStepSelectorText = '';
      if (isFailed && activeBatch.steps && activeBatch.steps[activeBatch.failedStepIdx]) {
        const step = activeBatch.steps[activeBatch.failedStepIdx];
        if (step.action === 'fill_code') failedStepName = 'Voucher Code Input';
        else if (step.action === 'fill_pin') failedStepName = 'Security PIN Input';
        else if (step.action === 'click') failedStepName = 'Redeem/Apply Button';
        failedStepSelectorText = step.locator.selectorText;
      }

      drawerBodyHtml = `
        <div class="batch-hud">
          <div style="text-align: center; margin-bottom: 4px;">
            <div style="font-size: 10px; font-weight: 700; color: #8B5CF6; text-transform: uppercase; letter-spacing: 0.5px;">Sequential Auto-Redeem</div>
            <div style="font-size: 14px; font-weight: 700; color: #FFF; margin-top: 2px;">Batch in Progress</div>
            <div style="font-size: 9px; color: #6B7280; margin-top: 2px;">Platform: ${currentPlatform.toUpperCase()}</div>
          </div>
          
          <div class="batch-progress-container" style="background: rgba(20, 18, 31, 0.4); border: 1px solid rgba(138, 92, 246, 0.15); border-radius: 12px; padding: 14px; text-align: center;">
            <div style="display: flex; justify-content: space-between; font-size: 11px; font-weight: 600; color: #E5E7EB; margin-bottom: 6px;">
              <span>Vouchers Redeemed</span>
              <span>${currentIndex} of ${totalCoupons}</span>
            </div>
            <div style="width: 100%; height: 6px; background: rgba(255,255,255,0.05); border-radius: 3px; overflow: hidden; margin-bottom: 8px;">
              <div style="width: ${progressPercent}%; height: 100%; background: linear-gradient(90deg, #8B5CF6 0%, #10B981 100%); border-radius: 3px; transition: width 0.3s ease;"></div>
            </div>
            <div style="font-size: 10.5px; font-weight: 700; color: #A78BFA; text-align: left; background: rgba(0,0,0,0.2); padding: 6px 10px; border-radius: 6px; border: 1px solid rgba(255,255,255,0.02); display: flex; justify-content: space-between;">
              <span style="font-family: monospace; color:#FFF;">${currentCoupon.code}</span>
              <span style="color: #10B981;">${currentCoupon.value}</span>
            </div>
          </div>
          
          <div style="font-size: 9px; font-weight: 700; color: #6B7280; text-transform: uppercase; margin-bottom: -6px; text-align: left;">Live Console Logs</div>
          <div class="batch-log-screen" id="batch-console-log-box" style="height: 120px; overflow-y: auto; display: flex; flex-direction: column; gap: 4px; text-align: left;">
            ${logLinesHtml}
          </div>
          
          <!-- Troubleshooting Controls -->
          ${isFailed ? `
          <div class="batch-troubleshoot" style="background: rgba(239, 68, 68, 0.06); border: 1px dashed rgba(239, 68, 68, 0.2); border-radius: 10px; padding: 10px; display: flex; flex-direction: column; gap: 8px;">
            <div style="font-size: 9.5px; font-weight: 700; color: #EF4444; text-transform: uppercase; display: flex; align-items: center; gap: 4px; text-align: left;">
              ⚠️ Step Failed: ${failedStepName}
            </div>
            <div style="font-size: 9px; color: #9CA3AF; line-height: 1.35; text-align: left;">
              Locator not found on web page: <br>
              <span style="font-family: monospace; color: #EF4444; background: rgba(0,0,0,0.2); padding: 2px 4px; border-radius: 3px; display: block; margin-top: 3px; word-break: break-all; font-size: 8px;">${failedStepSelectorText}</span>
            </div>
            <div style="display: flex; flex-wrap: wrap; gap: 4px; margin-top: 2px;">
              <button class="btn" id="btn-batch-retry" style="flex: 1; min-width: 60px; background: #8B5CF6; color: white; padding: 5px; font-size: 9px; border-radius: 4px;">Retry</button>
              <button class="btn btn-outline" id="btn-batch-manual-resume" style="flex: 1.8; min-width: 100px; color: #10B981; border-color: rgba(16, 185, 129, 0.2); padding: 5px; font-size: 9px; border-radius: 4px;" title="Manually complete this action on page, then click this to resume">Manual Done & Resume</button>
              <button class="btn btn-outline" id="btn-batch-skip-step" style="flex: 1; min-width: 60px; padding: 5px; font-size: 9px; border-radius: 4px;">Skip Step</button>
              <button class="btn btn-outline" id="btn-batch-skip-coupon" style="flex: 1; min-width: 60px; padding: 5px; font-size: 9px; border-radius: 4px; border-color: rgba(239, 68, 68, 0.2); color: #EF4444;">Skip GC</button>
            </div>
          </div>
          ` : ''}
          
          <!-- Verification Console -->
          ${isVerifying ? `
          <div class="batch-verify" style="background: rgba(245, 158, 11, 0.05); border: 1px dashed rgba(245, 158, 11, 0.2); border-radius: 10px; padding: 10px; text-align: center;">
            <div style="font-size: 9.5px; font-weight: 700; color: #F59E0B; text-transform: uppercase; margin-bottom: 2px;">
              Verify Redemption
            </div>
            <div style="font-size: 9px; color: #D1D5DB; margin-bottom: 6px; line-height: 1.3;">
              Did the voucher redeem successfully on the webpage?
            </div>
            <div style="display: flex; gap: 6px; justify-content: center; margin-bottom: 6px;">
              <button class="btn" id="btn-batch-success" style="background: #10B981; color: white; padding: 5px 12px; font-size: 9px; border-radius: 4px;">✅ Yes, Success</button>
              <button class="btn btn-outline" id="btn-batch-failed" style="color: #EF4444; border-color: rgba(239, 68, 68, 0.2); padding: 5px 12px; font-size: 9px; border-radius: 4px;">❌ No, Failed</button>
            </div>
            ${activeBatch.autoAdvance ? `
            <div style="font-size: 8.5px; color: #9CA3AF;">
              Auto-advancing in <span id="vouchora-countdown-seconds" style="font-weight: 700; color: #F59E0B;">${countdownSeconds}s</span>...
            </div>
            ` : `
            <div style="font-size: 8.5px; color: #9CA3AF;">Auto-advance paused. Waiting for manual answer.</div>
            `}
          </div>
          ` : ''}
          
          <!-- Global Batch Controls -->
          <div style="display: flex; gap: 6px; margin-top: auto; padding-top: 10px; border-top: 1px solid rgba(255,255,255,0.04);">
            <button class="btn btn-outline" id="btn-batch-pause" style="flex: 1; padding: 6px; font-size: 10px; border-radius: 4px; display: flex; align-items: center; justify-content: center; gap: 4px;">
              ${isBatchPaused ? '▶️ Resume Batch' : '⏸️ Pause Batch'}
            </button>
            <button class="btn btn-outline" id="btn-batch-stop" style="flex: 1; padding: 6px; font-size: 10px; border-radius: 4px; border-color: rgba(239,68,68,0.2); color: #EF4444; display: flex; align-items: center; justify-content: center; gap: 4px;">
              🛑 Stop Batch
            </button>
          </div>
          
          <div style="display: flex; justify-content: space-between; align-items: center; font-size: 8.5px; color: #6B7280; margin-top: -2px;">
            <span>Vouchora Sequential Engine</span>
            <label style="display: flex; align-items: center; gap: 3px; cursor: pointer; user-select: none;">
              <input type="checkbox" id="chk-batch-autoadvance" ${activeBatch.autoAdvance ? 'checked' : ''} style="accent-color: #8B5CF6; cursor: pointer; width: 10px; height: 10px;">
              Auto-Advance
            </label>
          </div>
        </div>
      `;
    } else {
      // STANDARD LIST VIEW
      const allMatchedIds = matchedCoupons.map(c => c.id);
      const isAllSelected = allMatchedIds.length > 0 && allMatchedIds.every(id => selectedCoupons.has(id));
      
      const batchActionBarHtml = selectedCoupons.size > 0 
        ? `
        <div class="batch-action-bar ${wasBatchBarVisible ? 'no-animate' : ''}">
          <button class="btn btn-primary" id="btn-redeem-batch" style="flex: 1.8; background: linear-gradient(135deg, #8B5CF6 0%, #6366F1 100%); font-size: 11px; padding: 10px; border-radius: 12px;">
            🚀 Redeem Selected (${selectedCoupons.size})
          </button>
          <button class="btn btn-outline" id="btn-clear-selection" style="flex: 1; font-size: 11px; padding: 10px; border-radius: 12px;">
            Clear
          </button>
        </div>
        ` 
        : '';
        
      const locatorCardBodyHtml = `
        <div id="locator-card-body" style="display: ${isLocatorConfigExpanded ? 'flex' : 'none'}; flex-direction: column; gap: 10px; width: 100%; margin-top: 10px; box-sizing: border-box;">
          <div id="lbl-picker-desc" style="width: 100%;">
            ${selectorDesc}
          </div>
          ${!isEditingMapping ? `
          <button class="btn btn-configure" id="btn-pick-input" style="width:100%; margin-top:4px; border-color: var(--color-text-accent); color: var(--color-text-accent); background: transparent;">
            🎥 Record Checkout Flow
          </button>
          ` : ''}
        </div>
      `;

      drawerBodyHtml = `
        <!-- Platform override dropdown -->
        <div class="platform-context">
          <div style="display:flex; justify-content:space-between; align-items:center; font-size:10px; font-weight:600; text-transform:uppercase;">
            <span style="color:#C4B5FD;">Voucher Platform</span>
            <span style="color:#9CA3AF; font-size:9px; text-transform:none;">${detectionTag}</span>
          </div>
          <select id="wallet-platform-filter">
            ${selectOptionsMarkup}
          </select>
        </div>
        
        <!-- Multi-Field Custom Selector HUD Card -->
        <div class="picker-tool">
          <div class="picker-title-row" id="toggle-locator-card" style="cursor:pointer; display:flex; justify-content:space-between; align-items:center; width:100%; user-select:none;">
            <div style="display:flex; align-items:center; gap:8px;">
              <svg viewBox="0 0 24 24" fill="none" width="14" height="14" stroke="currentColor" stroke-width="2.5">
                <circle cx="12" cy="12" r="10"/>
                <circle cx="12" cy="12" r="6"/>
                <circle cx="12" cy="12" r="2"/>
              </svg>
              Field Locators (${currentPlatform.toUpperCase()})
            </div>
            <svg id="chevron-locator-card" viewBox="0 0 24 24" fill="none" width="12" height="12" stroke="currentColor" stroke-width="2.5" style="transition: transform 0.2s ease; ${isLocatorConfigExpanded ? 'transform: rotate(180deg);' : ''}">
              <polyline points="6 9 12 15 18 9"></polyline>
            </svg>
          </div>
          ${locatorCardBodyHtml}
        </div>
        
        <!-- Available coupons section header -->
        <div style="font-size: 10px; font-weight:700; text-transform:uppercase; color:#6B7280; margin-top:8px; display:flex; justify-content:space-between; align-items:center;">
          <span>Available Coupons</span>
        </div>
        
        <!-- Sorting Controls Row -->
        <div class="sort-context" style="display:flex; gap:8px; align-items:center; margin-bottom:4px;">
          <span style="font-size:9px; font-weight:700; text-transform:uppercase; color:#6B7280; flex-shrink:0;">Sort By:</span>
          <button class="btn btn-outline" id="btn-sort-expiry" style="flex:1; padding:4px 8px; font-size:9.5px; border-radius:6px; display:flex; align-items:center; justify-content:center; gap:4px; height:24px; cursor:pointer; background: ${sortField === 'expiry' ? 'rgba(139,92,246,0.15)' : 'rgba(255,255,255,0.03)'}; border-color: ${sortField === 'expiry' ? '#8B5CF6' : 'rgba(255,255,255,0.1)'}; color: ${sortField === 'expiry' ? '#FFF' : '#9CA3AF'};">
            📅 Expiry ${sortField === 'expiry' ? (sortOrder === 'asc' ? '▲' : '▼') : ''}
          </button>
          <button class="btn btn-outline" id="btn-sort-value" style="flex:1; padding:4px 8px; font-size:9.5px; border-radius:6px; display:flex; align-items:center; justify-content:center; gap:4px; height:24px; cursor:pointer; background: ${sortField === 'value' ? 'rgba(139,92,246,0.15)' : 'rgba(255,255,255,0.03)'}; border-color: ${sortField === 'value' ? '#8B5CF6' : 'rgba(255,255,255,0.1)'}; color: ${sortField === 'value' ? '#FFF' : '#9CA3AF'};">
            💰 Value ${sortField === 'value' ? (sortOrder === 'asc' ? '▲' : '▼') : ''}
          </button>
        </div>
        
        ${matchedCoupons.length > 0 ? `
        <div class="batch-select-header" style="display: flex; justify-content: space-between; align-items: center; padding: 4px 6px; border-radius: 6px; background: rgba(255,255,255,0.02); border: 1px solid rgba(255,255,255,0.04); margin-bottom: 6px;">
          <label style="display: flex; align-items: center; gap: 8px; font-size: 10px; font-weight: 700; color: #9CA3AF; cursor: pointer; user-select: none; width: 100%; text-align: left;">
            <input type="checkbox" id="chk-select-all" class="coupon-select-checkbox" style="accent-color: #8B5CF6; cursor: pointer; width:14px; height:14px;" ${isAllSelected ? 'checked' : ''}>
            Select All Vouchers (${matchedCoupons.length})
          </label>
        </div>
        ` : ''}

        <div class="coupons-list" style="display:flex; flex-direction:column; gap:10px; padding-bottom: ${selectedCoupons.size > 0 ? '60px' : '10px'};">
          ${couponCardsHtml}
        </div>
        
        ${batchActionBarHtml}
      `;
    }

    if (isReusingDrawer) {
      const drawerBody = drawer.querySelector('.drawer-body');
      if (drawerBody) {
        drawerBody.innerHTML = drawerBodyHtml;
      }
    } else {
      drawer.innerHTML = `
        <div class="drawer-header">
          <div class="brand-title">
            <svg viewBox="0 0 24 24" fill="none" width="18" height="18" stroke="currentColor" stroke-width="2">
              <rect x="3" y="6" width="18" height="12" rx="3" stroke-width="2"/>
              <circle cx="12" cy="12" r="2"/>
            </svg>
            Vouchora
          </div>
          <div class="header-actions">
            <button class="refresh-btn" id="btn-refresh-drawer" title="Refresh from Google Sheets">
              <svg viewBox="0 0 24 24" fill="none" width="16" height="16" stroke="currentColor" stroke-width="2">
                <path d="M1 4v6h6"></path>
                <path d="M23 20v-6h-6"></path>
                <path d="M20.49 9A9 9 0 0 0 5.64 5.64L1 10"></path>
                <path d="M3.51 15A9 9 0 0 0 18.36 18.36L23 14"></path>
              </svg>
            </button>
            <button class="close-btn" id="btn-close-drawer">
              <svg viewBox="0 0 24 24" fill="none" width="16" height="16" stroke="currentColor" stroke-width="2">
                <line x1="18" y1="6" x2="6" y2="18"></line>
                <line x1="6" y1="6" x2="18" y2="18"></line>
              </svg>
            </button>
          </div>
        </div>
        
        <div class="drawer-body">
          ${drawerBodyHtml}
        </div>
        
        <div class="toast" id="drawer-toast">Copied to clipboard!</div>
      `;
      
      if (wasDrawerOpen) {
        drawer.classList.add('open', 'no-transition');
      }
      
      shadowRoot.appendChild(drawer);
      
      // Remove the no-transition class to allow future transitions (like close)
      if (wasDrawerOpen) {
        requestAnimationFrame(() => {
          setTimeout(() => {
            drawer.classList.remove('no-transition');
          }, 50);
        });
      }
    }
    
    // Restore scroll position both synchronously and asynchronously to completely bypass browser reflow races
    const newBody = drawer.querySelector('.drawer-body');
    if (newBody && savedScrollTop > 0) {
      newBody.scrollTop = savedScrollTop;
      setTimeout(() => {
        newBody.scrollTop = savedScrollTop;
      }, 0);
      setTimeout(() => {
        newBody.scrollTop = savedScrollTop;
      }, 50);
    }

    if (!isReusingDrawer) {
      // Event connections
      launcher.addEventListener('click', () => {
        drawer.classList.toggle('open');
      });

      drawer.querySelector('#btn-close-drawer').addEventListener('click', () => {
        drawer.classList.remove('open');
      });

      // Refresh button: Force re-sync from Google Sheets
      drawer.querySelector('#btn-refresh-drawer').addEventListener('click', async () => {
        const refreshBtn = drawer.querySelector('#btn-refresh-drawer');
        refreshBtn.classList.add('spinning');
        triggerToast('Refreshing from Google Sheets...');
        try {
          isSyncing = true;
          await renderWidget();
          shadowRoot.querySelector('.sidebar-drawer').classList.add('open');

          couponsList = await window.CouponUtils.syncWithGoogleSheets('all', true);
          
          isSyncing = false;
          // Re-run smart selection logic
          const platformsInCoupons = new Set(
            couponsList
              .filter(c => c.status === 'unredeemed' && c.platform)
              .map(c => c.platform.trim().toLowerCase())
            );
          const normalizedCurrentPlatform = currentPlatform ? currentPlatform.trim().toLowerCase() : '';
          if (normalizedCurrentPlatform && platformsInCoupons.has(normalizedCurrentPlatform)) {
            selectedPlatformFilter = normalizedCurrentPlatform;
          } else {
            selectedPlatformFilter = 'all';
          }

          await renderWidget();
          shadowRoot.querySelector('.sidebar-drawer').classList.add('open');
          triggerToast('✅ Coupons refreshed from sheet.');
        } catch (err) {
          isSyncing = false;
          triggerToast(`❌ Refresh failed: ${err.message}`);
          await renderWidget();
          shadowRoot.querySelector('.sidebar-drawer').classList.add('open');
        }
      });
    }

    const selectFilter = drawer.querySelector('#wallet-platform-filter');
    if (selectFilter) {
      selectFilter.addEventListener('change', async (e) => {
        selectedPlatformFilter = e.target.value;
        await renderWidget();
        shadowRoot.querySelector('.sidebar-drawer').classList.add('open');
      });
    }

    // Toggle collapsible locator card
    const toggleHeader = drawer.querySelector('#toggle-locator-card');
    if (toggleHeader) {
      toggleHeader.addEventListener('click', async () => {
        isLocatorConfigExpanded = !isLocatorConfigExpanded;
        await renderWidget();
        shadowRoot.querySelector('.sidebar-drawer').classList.add('open');
      });
    }

    // Sort Expiry Button
    const btnSortExpiry = drawer.querySelector('#btn-sort-expiry');
    if (btnSortExpiry) {
      btnSortExpiry.addEventListener('click', async () => {
        if (sortField === 'expiry') {
          sortOrder = sortOrder === 'asc' ? 'desc' : 'asc';
        } else {
          sortField = 'expiry';
          sortOrder = 'asc';
        }
        await renderWidget();
        shadowRoot.querySelector('.sidebar-drawer').classList.add('open');
      });
    }

    // Sort Value Button
    const btnSortValue = drawer.querySelector('#btn-sort-value');
    if (btnSortValue) {
      btnSortValue.addEventListener('click', async () => {
        if (sortField === 'value') {
          sortOrder = sortOrder === 'asc' ? 'desc' : 'asc';
        } else {
          sortField = 'value';
          sortOrder = 'asc';
        }
        await renderWidget();
        shadowRoot.querySelector('.sidebar-drawer').classList.add('open');
      });
    }

    // Copy Voucher Code
    shadowRoot.querySelectorAll('.copy-code').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const code = e.currentTarget.getAttribute('data-code');
        navigator.clipboard.writeText(code);
        triggerToast('Voucher code copied!');
      });
    });

    // Copy PIN Code
    shadowRoot.querySelectorAll('.pin-copy').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const pin = e.currentTarget.getAttribute('data-pin');
        navigator.clipboard.writeText(pin);
        triggerToast('PIN code copied!');
      });
    });

    // Individual Coupon Auto-Fill Trigger
    shadowRoot.querySelectorAll('.btn-fill').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        const code = e.currentTarget.getAttribute('data-code');
        const pin = e.currentTarget.getAttribute('data-pin');
        const id = e.currentTarget.getAttribute('data-id');
        
        triggerToast('Resolving locators & filling...');
        const success = await executeSingleAutofill(code, pin, platformSteps);
        
        if (success === true) {
          triggerToast(pin ? 'Auto-filled claim code & PIN!' : 'Auto-filled voucher code!');
          
          // Trigger interactive redemption confirmation prompt on this card
          const card = shadowRoot.querySelector(`#card-${id}`);
          if (card) {
            shadowRoot.querySelectorAll('.coupon-card').forEach(el => el.classList.remove('prompt-active'));
            card.classList.add('prompt-active');
          }
        } else if (success === 'NO_SELECTOR') {
          triggerToast('⚠️ Locators missing. Click "Record Checkout Flow" first.');
        } else {
          triggerToast('❌ Autofill failed! Re-record selectors or complete manually.');
        }
      });
    });

    // Yes, Redeemed inside prompt overlay
    shadowRoot.querySelectorAll('.redeem-prompt-overlay .btn-yes').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        const id = e.currentTarget.getAttribute('data-id');
        const card = shadowRoot.querySelector(`#card-${id}`);
        
        if (card) {
          card.style.opacity = '0';
          card.style.transform = 'translateX(50px)';
          setTimeout(() => card.remove(), 250);
        }
        
        triggerToast('Syncing redemption to sheets...');
        const result = await window.CouponUtils.markCouponStatus(id, 'redeemed');
        
        if (result.remoteSuccess) {
          triggerToast('✅ Sheet updated — coupon marked as redeemed.');
        } else {
          triggerToast(`❌ Sheet sync failed: ${result.remoteMessage}`);
        }
        
        couponsList = await window.CouponUtils.getCoupons();
        await renderWidget();
      });
    });

    // No, keep active inside prompt overlay
    shadowRoot.querySelectorAll('.redeem-prompt-overlay .btn-no').forEach(btn => {
      btn.addEventListener('click', (e) => {
        const id = e.currentTarget.getAttribute('data-id');
        const card = shadowRoot.querySelector(`#card-${id}`);
        if (card) {
          card.classList.remove('prompt-active');
        }
      });
    });

    // Status synchronization back to sheets
    shadowRoot.querySelectorAll('.btn-redeemed').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        const id = e.currentTarget.getAttribute('data-id');
        const card = shadowRoot.querySelector(`#card-${id}`);
        
        if (card) {
          card.style.opacity = '0';
          card.style.transform = 'translateX(50px)';
          setTimeout(() => card.remove(), 250);
        }
        
        triggerToast('Syncing redemption to sheets...');
        const result = await window.CouponUtils.markCouponStatus(id, 'redeemed');
        
        if (result.remoteSuccess) {
          triggerToast('✅ Sheet updated — coupon marked as redeemed.');
        } else {
          triggerToast(`❌ Sheet sync failed: ${result.remoteMessage}`);
        }
        
        couponsList = await window.CouponUtils.getCoupons();
        await renderWidget();
      });
    });

    // Coupon Selection Checkboxes
    shadowRoot.querySelectorAll('.coupon-select-checkbox').forEach(cb => {
      cb.addEventListener('change', async (e) => {
        const id = e.target.getAttribute('data-id');
        if (e.target.checked) {
          selectedCoupons.add(id);
        } else {
          selectedCoupons.delete(id);
        }
        await renderWidget();
        shadowRoot.querySelector('.sidebar-drawer').classList.add('open');
      });
    });

    // Select All Checkbox Handler
    const chkSelectAll = drawer.querySelector('#chk-select-all');
    if (chkSelectAll) {
      chkSelectAll.addEventListener('change', async (e) => {
        const allMatchedIds = matchedCoupons.map(c => c.id);
        if (e.target.checked) {
          allMatchedIds.forEach(id => selectedCoupons.add(id));
        } else {
          allMatchedIds.forEach(id => selectedCoupons.delete(id));
        }
        await renderWidget();
        shadowRoot.querySelector('.sidebar-drawer').classList.add('open');
      });
    }

    // Clear Selection Button
    const btnClearSelection = drawer.querySelector('#btn-clear-selection');
    if (btnClearSelection) {
      btnClearSelection.addEventListener('click', async () => {
        selectedCoupons.clear();
        await renderWidget();
        shadowRoot.querySelector('.sidebar-drawer').classList.add('open');
      });
    }

    // Start Batch Redemption Trigger
    const btnRedeemBatch = drawer.querySelector('#btn-redeem-batch');
    if (btnRedeemBatch) {
      btnRedeemBatch.addEventListener('click', () => {
        const savedSteps = platformSteps;
        const hasCodeAction = savedSteps.some(s => s.action === 'fill_code');
        
        if (savedSteps.length === 0 || !hasCodeAction) {
          alert(`⚠️ Field locators must be recorded and have at least one "Fill Code" action assigned to allow automated batch redemption!`);
          return;
        }

        // Initialize Batch Session
        activeBatch = {
          isRunning: true,
          couponIds: Array.from(selectedCoupons),
          currentIndex: 0,
          autoAdvance: true,
          platform: currentPlatform,
          steps: savedSteps
        };
        batchLogs = [];
        batchStatus = 'processing';
        isBatchPaused = false;
        
        saveActiveBatchToStorage();
        runBatchRedemption();
      });
    }

    // Action Selection Dropdown Listeners
    shadowRoot.querySelectorAll('.step-action-select').forEach(sel => {
      sel.addEventListener('change', (e) => {
        const idx = parseInt(e.target.getAttribute('data-idx'), 10);
        recordedSteps[idx].action = e.target.value;
      });
    });

    // Delete Step Listener
    shadowRoot.querySelectorAll('.btn-delete-step').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        const idx = parseInt(e.currentTarget.getAttribute('data-idx'), 10);
        recordedSteps.splice(idx, 1);
        await renderWidget();
        shadowRoot.querySelector('.sidebar-drawer').classList.add('open');
      });
    });

    // Save Step Configurations
    const btnSaveMapping = drawer.querySelector('#btn-save-mapping');
    if (btnSaveMapping) {
      btnSaveMapping.addEventListener('click', async () => {
        if (recordedSteps.length === 0) {
          alert('Cannot save an empty sequence.');
          return;
        }
        
        const hasCode = recordedSteps.some(s => s.action === 'fill_code');
        if (!hasCode) {
          alert('You must assign at least one "Fill Code" action to a step.');
          return;
        }

        await window.CouponUtils.savePlatformSelector(currentPlatform, recordedSteps);
        
        isEditingMapping = false;
        recordedSteps = [];
        triggerToast('✅ Sequence saved successfully!');
        
        await renderWidget();
        shadowRoot.querySelector('.sidebar-drawer').classList.add('open');
      });
    }

    // Cancel / Discard Recording
    const btnCancelMapping = drawer.querySelector('#btn-cancel-mapping');
    if (btnCancelMapping) {
      btnCancelMapping.addEventListener('click', async () => {
        isEditingMapping = false;
        recordedSteps = [];
        await renderWidget();
        shadowRoot.querySelector('.sidebar-drawer').classList.add('open');
      });
    }

    // Record checkout steps launcher
    const pickerBtn = drawer.querySelector('#btn-pick-input');
    if (pickerBtn) {
      pickerBtn.addEventListener('click', () => {
        isRecordingSteps = true;
        recordedSteps = [];
        drawer.classList.remove('open'); // Close drawer to clear viewport
        
        createHUDOverlay('🎥 Click sequentially on Claim Code input, PIN input, Apply button, etc. Captured: 0');
        enableFieldPickingMode();
      });
    }

    // BATCH HUD CONTROLLERS
    if (activeBatch.isRunning) {
      const btnPause = drawer.querySelector('#btn-batch-pause');
      if (btnPause) {
        btnPause.addEventListener('click', () => {
          isBatchPaused = !isBatchPaused;
          if (!isBatchPaused) {
            logBatchMessage('▶️ Batch resumed by user.');
            runBatchRedemption();
          } else {
            logBatchMessage('⏸️ Batch paused by user.');
            if (activeCountdownTimer) {
              clearInterval(activeCountdownTimer);
              activeCountdownTimer = null;
            }
          }
          renderWidget();
        });
      }

      const btnStop = drawer.querySelector('#btn-batch-stop');
      if (btnStop) {
        btnStop.addEventListener('click', () => {
          logBatchMessage('🛑 Batch sequence aborted.');
          stopBatchExecution();
        });
      }

      const chkAuto = drawer.querySelector('#chk-batch-autoadvance');
      if (chkAuto) {
        chkAuto.addEventListener('change', (e) => {
          activeBatch.autoAdvance = e.target.checked;
          saveActiveBatchToStorage();
          if (!activeBatch.autoAdvance && activeCountdownTimer) {
            clearInterval(activeCountdownTimer);
            activeCountdownTimer = null;
          }
          renderWidget();
        });
      }

      // Troubleshooting actions
      const btnRetry = drawer.querySelector('#btn-batch-retry');
      if (btnRetry) {
        btnRetry.addEventListener('click', () => {
          if (troubleshootResolve) {
            troubleshootResolve('retry');
            troubleshootResolve = null;
          }
        });
      }

      const btnManualDone = drawer.querySelector('#btn-batch-manual-resume');
      if (btnManualDone) {
        btnManualDone.addEventListener('click', () => {
          if (troubleshootResolve) {
            troubleshootResolve('resume_manual');
            troubleshootResolve = null;
          }
        });
      }

      const btnSkipStep = drawer.querySelector('#btn-batch-skip-step');
      if (btnSkipStep) {
        btnSkipStep.addEventListener('click', () => {
          if (troubleshootResolve) {
            troubleshootResolve('skip_step');
            troubleshootResolve = null;
          }
        });
      }

      const btnSkipCoupon = drawer.querySelector('#btn-batch-skip-coupon');
      if (btnSkipCoupon) {
        btnSkipCoupon.addEventListener('click', () => {
          if (troubleshootResolve) {
            troubleshootResolve('skip_coupon');
            troubleshootResolve = null;
          }
        });
      }

      // Verification actions
      const btnSuccess = drawer.querySelector('#btn-batch-success');
      if (btnSuccess) {
        btnSuccess.addEventListener('click', () => {
          if (verifResolve) {
            verifResolve('success');
            verifResolve = null;
          }
        });
      }

      const btnFailed = drawer.querySelector('#btn-batch-failed');
      if (btnFailed) {
        btnFailed.addEventListener('click', () => {
          if (verifResolve) {
            verifResolve('failed');
            verifResolve = null;
          }
        });
      }

      // Auto scroll console log box
      const consoleBox = drawer.querySelector('#batch-console-log-box');
      if (consoleBox) {
        consoleBox.scrollTop = consoleBox.scrollHeight;
      }
    }

    function triggerToast(msg) {
      const toast = shadowRoot.querySelector('#drawer-toast');
      if (toast) {
        toast.textContent = msg;
        toast.classList.add('show');
        setTimeout(() => {
          toast.classList.remove('show');
        }, 2800);
      }
    }
  }

  function renderLogLineToHtml(line) {
    const match = line.match(/^\[(\d{2}:\d{2}:\d{2})\]\s*(.*)$/);
    if (!match) {
      return `<div class="console-log-row"><span class="console-log-text">${line}</span></div>`;
    }
    
    const time = match[1];
    const text = match[2];
    let typeClass = '';
    
    if (text.includes('✅') || text.toLowerCase().includes('success') || text.toLowerCase().includes('completed') || text.toLowerCase().includes('verified')) {
      typeClass = 'success';
    } else if (text.includes('❌') || text.includes('⚠️') || text.toLowerCase().includes('failed') || text.toLowerCase().includes('error') || text.toLowerCase().includes('aborted')) {
      typeClass = 'error';
    } else if (text.includes('ℹ️') || text.includes('Starting') || text.includes('▶️') || text.includes('⏸️') || text.includes('🔄') || text.includes('🛑')) {
      typeClass = 'info';
    }
    
    return `
      <div class="console-log-row">
        <span class="console-log-time">[${time}]</span>
        <span class="console-log-text ${typeClass}">${text}</span>
      </div>
    `.trim();
  }

  /**
   * Helper to write batch activity logs
   */
  function logBatchMessage(msg) {
    const now = new Date();
    const timeStr = `${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}:${now.getSeconds().toString().padStart(2, '0')}`;
    const logLine = `[${timeStr}] ${msg}`;
    batchLogs.push(logLine);
    if (batchLogs.length > 25) batchLogs.shift();
    console.log(`%c[Vouchora Engine] ${logLine}`, 'color: #10B981;');
    
    // Partial live DOM update of the console log if batch is active
    if (shadowRoot) {
      const consoleBox = shadowRoot.querySelector('#batch-console-log-box');
      if (consoleBox) {
        const html = renderLogLineToHtml(logLine);
        const tempDiv = document.createElement('div');
        tempDiv.innerHTML = html;
        const rowNode = tempDiv.firstElementChild;
        consoleBox.appendChild(rowNode);
        consoleBox.scrollTop = consoleBox.scrollHeight;
      }
    }
  }

  function saveActiveBatchToStorage() {
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      chrome.storage.local.set({ 'vouchora_active_batch': activeBatch });
    }
  }

  function clearActiveBatchFromStorage() {
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      chrome.storage.local.remove(['vouchora_active_batch']);
    }
  }

  /**
   * Shuts down and cleans up batch runs
   */
  function stopBatchExecution() {
    activeBatch.isRunning = false;
    clearActiveBatchFromStorage();
    if (activeCountdownTimer) {
      clearInterval(activeCountdownTimer);
      activeCountdownTimer = null;
    }
    batchStatus = 'idle';
    troubleshootResolve = null;
    verifResolve = null;
    renderWidget();
  }

  /**
   * Performs an individual coupon autofill sequence using mapped custom steps
   */
  async function executeSingleAutofill(code, pin, steps) {
    if (steps.length === 0) return 'NO_SELECTOR';
    
    try {
      for (const step of steps) {
        const el = resolveSemanticLocator(step.locator);
        if (!el) continue;

        if (step.action === 'fill_code') {
          await simulateHumanTyping(el, code);
        } else if (step.action === 'fill_pin') {
          if (pin) await simulateHumanTyping(el, pin);
        } else if (step.action === 'click') {
          await simulateHumanClick(el);
        }
        await new Promise(resolve => setTimeout(resolve, 400));
      }
      return true;
    } catch (err) {
      console.error('Single fill failure:', err);
    }
    return false;
  }

  /**
   * BATCH SEQUENTIAL REDEMPTION ENGINE
   */
  async function runBatchRedemption() {
    const steps = activeBatch.steps;
    
    while (activeBatch.isRunning && activeBatch.currentIndex < activeBatch.couponIds.length) {
      if (isBatchPaused) return; // Yield and wait for resume toggle

      const couponId = activeBatch.couponIds[activeBatch.currentIndex];
      const coupon = couponsList.find(c => c.id === couponId);
      
      if (!coupon) {
        logBatchMessage(`❌ Coupon details for ID "${couponId}" not found in storage. Skipping.`);
        activeBatch.currentIndex++;
        saveActiveBatchToStorage();
        await renderWidget();
        continue;
      }

      logBatchMessage(`🎟️ Starting voucher: ${coupon.code} (${coupon.value})`);
      batchStatus = 'processing';
      await renderWidget();
      
      let couponRedeemedFlag = true;

      // Sequentially execute steps
      for (let sIdx = 0; sIdx < steps.length; sIdx++) {
        if (!activeBatch.isRunning || isBatchPaused) return;

        const step = steps[sIdx];
        let el = null;
        let retryStep = true;
        
        while (retryStep) {
          el = resolveSemanticLocator(step.locator);
          if (el) {
            retryStep = false;
          } else {
            // Check if pin step and coupon has no pin -> skip error!
            if (step.action === 'fill_pin' && !coupon.pin) {
              logBatchMessage(`ℹ️ Skipping Step ${sIdx + 1} (No PIN on this card).`);
              retryStep = false;
              continue;
            }

            // Target step failed to resolve -> Launch interactive recovery mode!
            logBatchMessage(`⚠️ Step ${sIdx + 1} failed to resolve: "${step.locator.selectorText}"`);
            
            activeBatch.failedStepIdx = sIdx;
            batchStatus = 'failed';
            await renderWidget();
            
            // Wait for user troubleshooting resolution
            const userChoice = await new Promise(resolve => {
              troubleshootResolve = resolve;
            });

            if (userChoice === 'retry') {
              logBatchMessage(`🔄 Retrying Step ${sIdx + 1}...`);
              // Loops back to scan element again
            } else if (userChoice === 'resume_manual') {
              logBatchMessage(`✅ User performed action manually. Resuming...`);
              retryStep = false;
            } else if (userChoice === 'skip_step') {
              logBatchMessage(`⏭️ Skipping Step ${sIdx + 1}.`);
              retryStep = false;
            } else if (userChoice === 'skip_coupon') {
              logBatchMessage(`⏭️ Skipping entire coupon.`);
              couponRedeemedFlag = false;
              retryStep = false;
              sIdx = steps.length; // Breaks step loop
            } else if (userChoice === 'stop_batch') {
              stopBatchExecution();
              return;
            }
          }
        }

        if (!couponRedeemedFlag) break; // Exited coupon early
        if (!el) continue; // Skipped step

        // Execute dynamic action with human-like interactions
        if (step.action === 'fill_code') {
          logBatchMessage(`✍️ Typing Voucher Code...`);
          await simulateHumanTyping(el, coupon.code);
        } else if (step.action === 'fill_pin') {
          if (coupon.pin) {
            logBatchMessage(`✍️ Typing Security PIN...`);
            await simulateHumanTyping(el, coupon.pin);
          } else {
            logBatchMessage(`Skipped PIN (blank)`);
          }
        } else if (step.action === 'click') {
          logBatchMessage(`🚀 Clicking Apply button...`);
          await simulateHumanClick(el);
        }

        // Stability delay between steps (500ms - 800ms)
        await new Promise(resolve => setTimeout(resolve, 500 + Math.random() * 300));
      }

      if (!activeBatch.isRunning) return;

      if (couponRedeemedFlag) {
        // Step sequence complete. Enter Verification mode!
        batchStatus = 'verifying';
        countdownSeconds = 4;
        await renderWidget();

        // Run auto-advance countdown if enabled
        if (activeBatch.autoAdvance) {
          activeCountdownTimer = setInterval(async () => {
            countdownSeconds--;
            if (countdownSeconds <= 0) {
              clearInterval(activeCountdownTimer);
              activeCountdownTimer = null;
              if (verifResolve) {
                verifResolve('success');
                verifResolve = null;
              }
            } else {
              if (shadowRoot) {
                const countdownEl = shadowRoot.querySelector('#vouchora-countdown-seconds');
                if (countdownEl) {
                  countdownEl.innerText = `${countdownSeconds}s`;
                } else {
                  await renderWidget();
                }
              } else {
                await renderWidget();
              }
            }
          }, 1000);
        }

        // Wait for manual action or auto-advance countdown resolution
        const verifResult = await new Promise(resolve => {
          verifResolve = resolve;
        });

        if (activeCountdownTimer) {
          clearInterval(activeCountdownTimer);
          activeCountdownTimer = null;
        }

        if (verifResult === 'success') {
          logBatchMessage(`✅ Redemption verified successfully! Marking coupon as redeemed...`);
          
          const result = await window.CouponUtils.markCouponStatus(couponId, 'redeemed');
          if (result.remoteSuccess) {
            logBatchMessage(`✅ Sheet sync completed!`);
          } else {
            logBatchMessage(`⚠️ Sheet sync failed: ${result.remoteMessage}`);
          }
          
          couponsList = await window.CouponUtils.getCoupons();
        } else {
          logBatchMessage(`❌ Redemption failed or skipped by user. Skipping marking.`);
        }
      }

      // Advance index
      activeBatch.currentIndex++;
      saveActiveBatchToStorage();
      await renderWidget();
      
      // Delay before next voucher to simulate human pacing
      await new Promise(resolve => setTimeout(resolve, 1000 + Math.random() * 500));
    }

    // Sequential batch finished!
    logBatchMessage(`🎉 All selected coupons have been processed successfully!`);
    await new Promise(resolve => setTimeout(resolve, 1500));
    
    selectedCoupons.clear();
    stopBatchExecution();
  }

  /**
   * Emulates realistic typing character by character, triggering frontend state frameworks
   */
  async function simulateHumanTyping(el, text) {
    el.focus();
    
    // Bypass React / modern framework prototype value setters
    const nativeInputValueSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    const nativeTextAreaValueSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
    const setter = el.tagName.toLowerCase() === 'textarea' ? nativeTextAreaValueSetter : nativeInputValueSetter;
    
    if (setter) {
      setter.call(el, '');
    } else {
      el.value = '';
    }
    
    el.dispatchEvent(new Event('focus', { bubbles: true, composed: true }));
    
    for (let i = 0; i < text.length; i++) {
      const char = text[i];
      
      const keydown = new KeyboardEvent('keydown', { key: char, charCode: char.charCodeAt(0), keyCode: char.charCodeAt(0), bubbles: true, composed: true });
      el.dispatchEvent(keydown);
      
      let currentValue = el.value + char;
      if (setter) {
        setter.call(el, currentValue);
      } else {
        el.value = currentValue;
      }
      
      el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      
      const keyup = new KeyboardEvent('keyup', { key: char, charCode: char.charCodeAt(0), keyCode: char.charCodeAt(0), bubbles: true, composed: true });
      el.dispatchEvent(keyup);
      
      // Type speed interval (35ms - 75ms)
      await new Promise(resolve => setTimeout(resolve, 35 + Math.random() * 40));
    }
    
    el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    el.dispatchEvent(new Event('blur', { bubbles: true, composed: true }));
  }

  /**
   * Emulates realistic click with visual outline flashing
   */
  async function simulateHumanClick(el) {
    const origOutline = el.style.outline;
    const origOffset = el.style.outlineOffset;
    
    // Highlight element orange
    el.style.outline = '3px solid #F59E0B';
    el.style.outlineOffset = '2px';
    el.focus();
    
    // Mouse hold delay
    await new Promise(resolve => setTimeout(resolve, 100 + Math.random() * 150));
    
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, composed: true, view: window }));
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, composed: true, view: window }));
    
    if (typeof el.click === 'function') {
      el.click();
    } else {
      const clickableParent = el.closest('button, a, [role="button"], [onclick]');
      if (clickableParent && typeof clickableParent.click === 'function') {
        clickableParent.click();
      }
    }
    
    setTimeout(() => {
      el.style.outline = origOutline;
      el.style.outlineOffset = origOffset;
    }, 1200);
  }

  /**
   * Floating Instruction HUD overlays
   */
  function createHUDOverlay(msg) {
    const oldHUD = document.getElementById('coupon-picker-hud-overlay');
    if (oldHUD) oldHUD.remove();

    const hud = document.createElement('div');
    hud.id = 'coupon-picker-hud-overlay';
    hud.style.position = 'fixed';
    hud.style.top = '16px';
    hud.style.left = '50%';
    hud.style.transform = 'translateX(-50%)';
    hud.style.background = 'rgba(11, 10, 17, 0.95)';
    hud.style.backdropFilter = 'blur(10px)';
    hud.style.border = '1px solid #8B5CF6';
    hud.style.borderRadius = '30px';
    hud.style.padding = '10px 24px';
    hud.style.color = '#EEF2F6';
    hud.style.fontSize = '12px';
    hud.style.fontWeight = '600';
    hud.style.zIndex = '2147483647';
    hud.style.boxShadow = '0 10px 25px rgba(0,0,0,0.5)';
    hud.style.display = 'flex';
    hud.style.alignItems = 'center';
    hud.style.gap = '14px';
    hud.style.whiteSpace = 'nowrap';
    hud.style.transition = 'border-color 0.3s ease, box-shadow 0.3s ease';
    hud.style.cursor = 'grab';
    hud.style.userSelect = 'none';

    // Finish Actions
    const finishBtn = document.createElement('button');
    finishBtn.innerText = 'Finish';
    finishBtn.style.background = '#8B5CF6';
    finishBtn.style.border = 'none';
    finishBtn.style.borderRadius = '20px';
    finishBtn.style.padding = '5px 16px';
    finishBtn.style.color = '#FFF';
    finishBtn.style.fontSize = '11px';
    finishBtn.style.fontWeight = '700';
    finishBtn.style.cursor = 'pointer';
    finishBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      handlePickerFinish();
    });

    // Skip/Escape Actions
    const skipBtn = document.createElement('button');
    skipBtn.innerText = 'Cancel';
    skipBtn.style.background = 'rgba(255,255,255,0.08)';
    skipBtn.style.border = '1px solid rgba(255,255,255,0.15)';
    skipBtn.style.borderRadius = '20px';
    skipBtn.style.padding = '5px 14px';
    skipBtn.style.color = '#FFF';
    skipBtn.style.fontSize = '10px';
    skipBtn.style.cursor = 'pointer';
    skipBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      handlePickerCancel();
    });

    hud.appendChild(finishBtn);
    hud.appendChild(skipBtn);
    document.body.appendChild(hud);

    // Draggable Implementation
    let isDraggingHUD = false;
    let hudOffsetX = 0;
    let hudOffsetY = 0;

    hud.addEventListener('mousedown', (e) => {
      // Avoid dragging when clicking action buttons
      if (e.target.tagName === 'BUTTON' || e.target.tagName === 'A' || e.target.closest('button')) return;
      
      isDraggingHUD = true;
      hud.style.cursor = 'grabbing';
      
      const rect = hud.getBoundingClientRect();
      hud.style.left = `${rect.left}px`;
      hud.style.top = `${rect.top}px`;
      hud.style.transform = 'none'; // Clear translate Centering for linear offsets
      
      hudOffsetX = e.clientX - rect.left;
      hudOffsetY = e.clientY - rect.top;
      
      e.preventDefault();
    });

    hudMouseMoveHandler = (e) => {
      if (!isDraggingHUD) return;
      hud.style.left = `${e.clientX - hudOffsetX}px`;
      hud.style.top = `${e.clientY - hudOffsetY}px`;
    };

    hudMouseUpHandler = () => {
      if (isDraggingHUD) {
        isDraggingHUD = false;
        hud.style.cursor = 'grab';
      }
    };

    document.addEventListener('mousemove', hudMouseMoveHandler);
    document.addEventListener('mouseup', hudMouseUpHandler);
    
    // Store message element inside
    const msgSpan = document.createElement('span');
    msgSpan.id = 'hud-msg-text';
    msgSpan.innerText = msg;
    hud.insertBefore(msgSpan, finishBtn);

    window.addEventListener('keydown', handleEscPress);
  }

  function updateHUDOverlay(msg) {
    const hud = document.getElementById('coupon-picker-hud-overlay');
    if (hud) {
      const text = hud.querySelector('#hud-msg-text');
      if (text) text.innerText = msg;
    }
  }

  function removeHUDOverlay() {
    const hud = document.getElementById('coupon-picker-hud-overlay');
    if (hud) hud.remove();
    window.removeEventListener('keydown', handleEscPress);
    if (hudMouseMoveHandler) {
      document.removeEventListener('mousemove', hudMouseMoveHandler);
      hudMouseMoveHandler = null;
    }
    if (hudMouseUpHandler) {
      document.removeEventListener('mouseup', hudMouseUpHandler);
      hudMouseUpHandler = null;
    }
  }

  function handleEscPress(e) {
    if (e.key === 'Escape') {
      handlePickerCancel();
    } else if (e.key === 'Enter') {
      handlePickerFinish();
    }
  }

  /**
   * Commits recorded sequence to action mapping mode
   */
  async function handlePickerFinish() {
    disableFieldPickingMode();
    removeHUDOverlay();
    clearVisualBadges();
    
    isRecordingSteps = false;
    
    if (recordedSteps.length > 0) {
      isEditingMapping = true;
      isLocatorConfigExpanded = true;
    }

    await renderWidget();
    
    const drawer = shadowRoot ? shadowRoot.querySelector('.sidebar-drawer') : null;
    if (drawer) drawer.classList.add('open');
  }

  /**
   * Discards recorded checkout sequence
   */
  async function handlePickerCancel() {
    disableFieldPickingMode();
    removeHUDOverlay();
    clearVisualBadges();
    
    isRecordingSteps = false;
    recordedSteps = [];
    isEditingMapping = false;

    await renderWidget();
    
    const drawer = shadowRoot ? shadowRoot.querySelector('.sidebar-drawer') : null;
    if (drawer) drawer.classList.add('open');
  }

  function isElementVisible(el) {
    const rect = el.getBoundingClientRect();
    return (
      rect.width > 0 &&
      rect.height > 0 &&
      window.getComputedStyle(el).display !== 'none' &&
      window.getComputedStyle(el).visibility !== 'hidden'
    );
  }

  // Interactive mouse outlines and badger overlays
  let activeVisualBadges = [];
  let lastHoveredInput = null;

  function drawElementBadge(el, number) {
    const rect = el.getBoundingClientRect();
    const scrollLeft = window.pageXOffset || document.documentElement.scrollLeft;
    const scrollTop = window.pageYOffset || document.documentElement.scrollTop;

    const badge = document.createElement('div');
    badge.className = 'vouchora-recording-badge';
    badge.style.position = 'absolute';
    badge.style.top = `${rect.top + scrollTop - 10}px`;
    badge.style.left = `${rect.left + scrollLeft - 10}px`;
    badge.style.width = '24px';
    badge.style.height = '24px';
    badge.style.borderRadius = '50%';
    badge.style.background = '#8B5CF6';
    badge.style.color = '#FFF';
    badge.style.display = 'flex';
    badge.style.alignItems = 'center';
    badge.style.justifyContent = 'center';
    badge.style.fontSize = '12px';
    badge.style.fontWeight = 'bold';
    badge.style.zIndex = '2147483647';
    badge.style.boxShadow = '0 2px 8px rgba(139, 92, 246, 0.5)';
    badge.style.border = '2px solid #FFF';
    badge.style.pointerEvents = 'none';
    badge.innerText = number;

    document.body.appendChild(badge);
    activeVisualBadges.push(badge);

    // Apply outline outline on captured element
    const origOutline = el.style.outline;
    const origOffset = el.style.outlineOffset;
    el.style.outline = '2px dashed #8B5CF6';
    el.style.outlineOffset = '2px';

    activeVisualBadges.push({
      cleanup: () => {
        el.style.outline = origOutline;
        el.style.outlineOffset = origOffset;
      }
    });
  }

  function clearVisualBadges() {
    activeVisualBadges.forEach(item => {
      if (item instanceof Element) {
        item.remove();
      } else if (item && typeof item.cleanup === 'function') {
        item.cleanup();
      }
    });
    activeVisualBadges = [];
  }

  function handleInputHover(e) {
    if (!isRecordingSteps) return;
    const el = getComposedTarget(e);
    if (el && el !== document.body && el !== document.documentElement && !el.closest('#coupon-autofill-extension-root') && !el.closest('#coupon-picker-hud-overlay')) {
      if (lastHoveredInput && lastHoveredInput !== el) {
        lastHoveredInput.style.outline = '';
        lastHoveredInput.style.outlineOffset = '';
        lastHoveredInput.style.cursor = '';
      }
      el.style.cursor = 'crosshair';
      el.style.outline = `2px dashed #8B5CF6`;
      el.style.outlineOffset = '2px';
      lastHoveredInput = el;
    }
  }

  function handleInputOut(e) {
    if (!isRecordingSteps) return;
    const el = getComposedTarget(e);
    if (el && el !== document.body && el !== document.documentElement && !el.closest('#coupon-autofill-extension-root') && !el.closest('#coupon-picker-hud-overlay')) {
      el.style.outline = '';
      el.style.outlineOffset = '';
      el.style.cursor = '';
      if (lastHoveredInput === el) {
        lastHoveredInput = null;
      }
    }
  }

  async function handleInputClick(e) {
    if (!isRecordingSteps) return;
    const el = getComposedTarget(e);
    if (el && el !== document.body && el !== document.documentElement && !el.closest('#coupon-autofill-extension-root') && !el.closest('#coupon-picker-hud-overlay')) {
      e.preventDefault();
      e.stopPropagation();
      
      const locator = generateSemanticLocator(el);
      if (locator) {
        const stepNum = recordedSteps.length + 1;
        
        // Infer action: inputs default to fill_code (first input) or fill_pin (subsequent inputs), buttons default to click
        let inferredAction = 'click';
        if (el.tagName.toLowerCase() === 'input') {
          const hasCodeStep = recordedSteps.some(s => s.action === 'fill_code');
          inferredAction = hasCodeStep ? 'fill_pin' : 'fill_code';
        }
        
        recordedSteps.push({
          id: 'step_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5),
          locator: locator,
          action: inferredAction
        });
        
        drawElementBadge(el, stepNum);
        updateHUDOverlay(`🎥 Click sequentially on Claim Code input, PIN input, Apply button, etc. Captured: ${stepNum}`);
      }
    }
  }

  function enableFieldPickingMode() {
    document.addEventListener('mouseover', handleInputHover, true);
    document.addEventListener('mouseout', handleInputOut, true);
    document.addEventListener('click', handleInputClick, true);
  }

  function disableFieldPickingMode() {
    document.removeEventListener('mouseover', handleInputHover, true);
    document.removeEventListener('mouseout', handleInputOut, true);
    document.removeEventListener('click', handleInputClick, true);
    
    if (lastHoveredInput) {
      lastHoveredInput.style.outline = '';
      lastHoveredInput.style.outlineOffset = '';
      lastHoveredInput.style.cursor = '';
    }
  }
})();
