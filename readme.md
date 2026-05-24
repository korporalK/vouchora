# Vouchora: Setup & Complete User Guide

![Version](https://img.shields.io/badge/Release-1.0.0--beta-purple?style=for-the-badge)
![Status](https://img.shields.io/badge/status-active--beta-orange?style=for-the-badge)

Welcome to **Vouchora**—your premium, state-of-the-art serverless cloud voucher wallet, Gemini AI-powered text scraping engine, and Playwright-exact concurrent autofill dashboard (currently in **Release 1 Beta**).

This guide walks you through deploying your serverless Google Sheets backend database, configuring your local browser environment, recording checkout automation macros, and auto-filling coupons in batch sequences.

---

## System Architecture & Data Flow

Vouchora leverages a highly decoupled, serverless architecture to ensure instant loading times, Content Security Policy (CSP) immunity, and offline functionality:

```text
E-COMMERCE CHECKOUT DOM (Client Page)
   └── [Concurrently Autofills / Records Clicks] ──> SHADOW DOM SIDEBAR WALLET
                                                              │
                                                        (Storage Sync)
                                                              ▼
                                                     chrome.storage local (Local Cache)
                                                              ▲
                                                        (Storage Sync)
                                                              │
                                                     POPUP DASHBOARD 
                                                              │
                                                        (DOM Text Scrape)
                                                              ▼
                                                     Gemini 3.5 AI Parser (AI Extraction)
                                                              │
                                                        (Secure Sync)
                                                              ▼
                                                     Background Proxy Worker (CSP Bypasser)
                                                              │
                                                    (HTTPS GET/POST REST API)
                                                              ▼
                                                     Google Apps Script Web App (Serverless API)
                                                              │
                                                       (Persistent DB)
                                                              ▼
                                                     Your Google Sheet (Cloud Database)
```

---

## Part 1: Deployment & Google Apps Script Setup

Vouchora coordinates persistently with a private Google Sheet serving as your cloud database. To set this up, deploy a serverless Apps Script REST API gateway.

### Step 1: Deploy your Google Sheets REST API
1. Create a blank spreadsheet in [Google Sheets](https://sheets.google.com/).
2. Open the sheet and click **Extensions** > **Apps Script** in the top menu bar.
3. Delete any default template code in the editor, and copy-paste the entire contents of **[GoogleAppsScript.js](GoogleAppsScript.js)**.
4. Locate line 16 and define your secret `SYNC_TOKEN` passphrase:
   ```javascript
   const SYNC_TOKEN = "YourPrivatePassphrase";
   ```
5. Click the **Save (Disk icon)** at the top.
6. Click **Deploy** > **New Deployment** (top right). Select **Web app** (gear icon) and configure:
   * **Execute as:** `Me (your-email@gmail.com)`
   * **Who has access:** `Anyone` *(This is required to allow the background extension worker to make secure GET/POST requests).*
7. Click **Deploy**, authorize all required permissions, and **Copy the Web App URL** provided under the Web App section.

> [!IMPORTANT]
> The spreadsheet's first tab will automatically rename itself to `"Coupons"` upon the first sync and initialize headers: **ID, Code, PIN, Platform, Value, Expiry Date, Status, Source Site, Date Added, Date Redeemed**. Do NOT change these header names!

### Step 2: Configure the Browser Extension
1. Open the Vouchora popup dashboard by clicking its toolbar icon.
2. Click the **Settings** tab (gear icon).
3. Input your cloud and AI configurations:
   * **Gemini API Key:** Paste a free API key generated from [Google AI Studio](https://aistudio.google.com/app/apikey).
   * **Google Sheets Web App URL:** Paste the Web App URL copied during Step 1.
   * **Sheet Sync Token:** Paste your secret passphrase (`SYNC_TOKEN`).
4. Click **Save Configuration**. The header status dot will pulse a glowing green `ONLINE` indicator!

---

## Part 2: Playwright-Style Selector Engine

Vouchora implements a custom **Playwright-Style Accessibility Selector Engine** inside its Shadow DOM container. It calculates, ranks, and resolves form inputs using Playwright's exact core priorities.

### Selector Heuristics & Priority Matrix
When you map form fields, Vouchora evaluates the target element and automatically selects the highest-priority locator that guarantees uniqueness:

| Priority | Playwright Equivalent | Description & Match Criteria |
| :---: | :---: | :--- |
| **1** | `getByTestId()` | Matches attributes like `data-testid`, `data-test-id`, `data-qa`, `test-id`. |
| **2** | `getByRole()` | Standard ARIA role mapping (e.g. `textbox`, `button`, `checkbox`, `img`) + Accessible Name computation (handles `aria-label` overrides). |
| **3** | `getByLabel()` | Linked text label association (via `for="id"` or ancestral wrapping). |
| **4** | `getByPlaceholder()` | Matches structural input placeholder values. |
| **5** | `getByText()` | Matches inner text values on clickable tags or text nodes. |
| **6** | `getByAltText()` | Alternate text descriptors on image tags. |
| **7** | `getByTitle()` | Title attributes on non-semantic tags (like raw layout wrappers). |
| **8** | `#id` | Static unique IDs (dynamic frameworks IDs like `ember-12` or `ng-7` are filtered out). |
| **9** | `css` | A fully unique structural CSS path selector utilising parent-tree `:nth-of-type(n)` index offsets. |

> [!TIP]
> **Strict Uniqueness Guarantee:** During recording, candidate locators are immediately test-run. If a selector yields multiple matches (e.g., duplicate apply buttons with identical text), Vouchora **rejects the non-unique selector** and falls back down the list until it finds a unique structural path. This prevents auto-fill collisions.

### How to Map Web Fields:
1. Open the collapsible **Field Locators** panel inside the sidebar drawer.
2. Click **Record Checkout Flow**. The drawer collapses, and a floating **Top Status HUD Overlay** slides down to guide your actions.
3. Click sequentially on:
   * The **Voucher Code Input Box** (Purple dashed outline).
   * The **Security PIN Input Box** (Green dashed outline, or press **Skip** in HUD if none).
   * The **Apply / Redeem Button** (Purple dashed outline).
4. Vouchora automatically generates and validates a Playwright semantic locator blueprint for each, mapping them to standard selectors like `getByRole("textbox", { name: "Voucher PIN" })`!

---

## Part 3: Gemini AI Page Scraping & Wallet Sync

No more copy-pasting code and PIN elements individually from purchase dashboards! Vouchora uses AI-powered parsing to scrape multiple vouchers in one click.

### Method A: Extracting Vouchers via Gemini AI Scrape
1. Open your voucher provider order dashboard (e.g. Gyftr, Woohoo, or our simulated premium order playground **[voucher_hub.html](voucher_hub.html)**).
2. Open the Vouchora popup dashboard and click **🧠 AI Scrape Page**.
3. **Under the Hood:** Vouchora parses the text content on your active browser tab and feeds it securely to **Gemini 3.5 Flash** to extract the structure.
4. An **AI Review Card Overlay** slides open. You can edit any field directly, select alternate merchant platforms, and exclude specific coupons by toggling the green/red status button.
5. Click **Sync to Google Sheets** to save all accepted vouchers to your sheet database!

### Method B: Adding Vouchers Manually
Go to the **Add Manual** tab in the popup dashboard, input the Voucher Code, Value, Merchant, and Expiry Date, and click **Save to Google Sheet**.

---

## Part 4: Automated Sequential Batch Redemption

Vouchora features a state-of-the-art **Batch Redemption Engine** capable of concurrently processing and auto-filling vouchers in rapid succession, bypassing DOM isolation boundaries.

* **Deep Shadow DOM Piercing:** Vouchora recursively traverses open `shadowRoot` layers to resolve mapped form inputs seamlessly.
* **Iframe Gateway Compatibility:** Vouchora mounts independent scripting inside same-origin checkouts loaded from nested iframes.
* **Automatic Session Recovery:** If a coupon submission triggers a full page reload, Vouchora automatically catches the session recovery token from local storage upon reload, restoring your batch sequence exactly where you left off!

### How to Execute a Batch Sequence:
1. Map the page input fields using **Field Locators** (Part 2).
2. Check the selection checkbox next to each card in your wallet list (or check **Select All Vouchers**).
3. Click **Redeem Selected** at the bottom of the wallet.
4. Vouchora will autofill the first coupon. A **HUD overlay** shows a countdown timer.
5. Submit the coupon. The wallet asks you: *"Did this redeem successfully?"*:
   * Clicking **Yes, Redeemed** updates the status to `'redeemed'` in Google Sheets and proceeds to the next coupon.
   * You can pause, skip, or manually advance coupons on the fly.

---

## Part 5: Theme Engine & Accessibility Compliance

Vouchora features a state-of-the-art **Unified Dark & Light Theme Engine** equipped with beautiful HSL-balanced glassmorphism styles.

* **O(1) Variable Transitions:** Toggling the theme mode instantly shifts all colors across active Chrome tabs in real time with **zero page reloads**.
* **WCAG AA Legibility Compliance:** Badges automatically inherit a tailored dark-on-light text color in light theme mode. This ensures high-contrast (ratio > 4.5:1) legible text for light brand accents (like yellow or light-orange) against light backgrounds.

---

## Part 6: Troubleshooting & FAQs

#### Q: The popup dashboard shows an `OFFLINE` status in the header.
* **A**: Go to the Settings tab and verify that your Sheet URL begins with `https://script.google.com/macros/s/` and ends in `/exec`. Also ensure the sync token matches `SYNC_TOKEN` in your Apps Script code.

#### Q: How do I test the extension without buying anything?
* **A**: Use the built-in playgrounds! Load **[voucher_hub.html](voucher_hub.html)** to test AI scraping, and load **[mock_redeem_portal.html](mock_redeem_portal.html)** to test deep Shadow DOM mapping and same-origin iframe batch redemptions.

#### Q: A selector resolved to the wrong input on my page.
* **A**: Dynamic selectors can change. Simply open the locator configurations panel, click **Configure Locators**, and re-record the flow on the checkout page to re-compute unique semantic selector bindings.

---

### Enjoy using Vouchora! 🚀
