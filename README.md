<div align="center">

# System Taha

### Enterprise WhatsApp Confirmation & Messaging Engine

[![Node.js](https://img.shields.io/badge/Node.js-v16+-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![WhatsApp](https://img.shields.io/badge/WhatsApp_Web.js-1.34-25D366?style=for-the-badge&logo=whatsapp&logoColor=white)](https://github.com/pedroslopez/whatsapp-web.js)
[![Socket.io](https://img.shields.io/badge/Socket.io-4.7-010101?style=for-the-badge&logo=socketdotio&logoColor=white)](https://socket.io)
[![Google Sheets](https://img.shields.io/badge/Google_Sheets_API-v4-34A853?style=for-the-badge&logo=googlesheets&logoColor=white)](https://developers.google.com/sheets/api)
[![License](https://img.shields.io/badge/License-Proprietary-1a1a2e?style=for-the-badge)](#license)

<br />

A production-grade, real-time WhatsApp bulk messaging and confirmation system with a premium executive dashboard, live Google Sheets synchronization, and intelligent anti-spam protection.

<br />

---

</div>

## ✨ Overview

**System Taha** is a full-stack messaging automation platform that connects directly to WhatsApp Web via Puppeteer, enabling businesses to send personalized bulk messages with real-time delivery tracking, automatic contact deduplication, and bidirectional Google Sheets synchronization — all from an elegant dark-themed dashboard.

<br />

## 🏗️ Architecture & Tech Stack

| Layer | Technology | Purpose |
|:---|:---|:---|
| **Runtime** | Node.js (v16+) | Server-side JavaScript engine |
| **Framework** | Express 4.x | REST API & static file serving |
| **Real-Time** | Socket.io 4.7 | WebSocket-based live event streaming |
| **WhatsApp** | whatsapp-web.js + Puppeteer | Headless Chrome WhatsApp Web automation |
| **Data Source** | Google Sheets API v4 | Cloud-based recipient list management |
| **Auth Persistence** | LocalAuth (Multi-Device) | Session persistence across restarts |
| **Frontend** | Vanilla JS (ES6+), HTML5, CSS3 | Executive dark-slate design system |

<br />

## 📁 Project Structure

```
confirmation-system/
│
├── server.js                        # App entry point (Express, Socket.io & WhatsApp startup)
├── src/                             # Modular backend architecture
│   ├── state.js                     # Shared runtime state, Express app, Socket.io instance
│   ├── utils/
│   │   └── normalizers.js           # Phone/Arabic normalization, LID/Username & Spintax helpers
│   ├── services/
│   │   ├── googleSheets.js          # Google Sheets API v4 client, read/write lock, tracking sync
│   │   ├── whatsapp.js              # WhatsApp Web client, fast batch metadata, group resolver
│   │   └── bulkSender.js            # Confirmation System background queue & anti-ban pacing
│   └── routes/
│       ├── messagingRoutes.js       # Bulk send, single test, group @mentions, private absent DMs
│       ├── onlineSheetRoutes.js     # Group Schedules Sheet read & append endpoints
│       └── checkerRoutes.js         # Group Member Checker, Not Included warnings & missing invites
├── .env                             # Environment variables (PORT, API keys)
│
├── public/                          # Client-side dashboard
│   ├── index.html                   # Dashboard layout & UI components
│   ├── style.css                    # Executive Slate & Emerald design system
│   └── js/                          # Modular frontend scripts (loaded in order by index.html)
│       ├── core.js                  # Socket connection, shared state, templates, delays, tabs
│       ├── importSync.js            # Import modal, Excel/Paste/Sheets fetch, real-time auto-sync
│       ├── recipientsTable.js       # Recipient table, inline sheet sync, Absent Mention modal
│       ├── dashboardAndSocket.js    # KPIs, SVG charts, audit table, live socket job updates
│       ├── absentTab.js             # Absent & Group Mention tab + Private Absent DM sender
│       ├── onlineSheet.js           # Google Sheet — Group Schedules cards & filters
│       ├── groupChecker.js          # Group Member Checker & Missing Member Inviter UI
│       └── bootstrap.js             # App startup & DOM initialization
│
├── google-apps-script/              # Standalone Google Sheet sidebar (optional)
│   ├── Code.gs                      # Apps Script backend handler
│   └── Index.html                   # Apps Script sidebar interface
│
├── calls-502909-*.json              # Google Cloud Service Account credentials
├── vercel.json                      # Vercel deployment configuration
├── render.yaml                      # Render.com deployment blueprint
├── firebase.json                    # Firebase Hosting configuration
├── package.json                     # Dependencies & npm scripts
└── .gitignore                       # Exclusion rules (auth cache, node_modules, .env)
```

<br />

## ⚡ Quick Start

### Prerequisites

- **Node.js** v16 or higher — [Download](https://nodejs.org)
- **Google Chrome** installed (required by Puppeteer for WhatsApp Web)

### Installation

```bash
# Clone the repository
git clone https://github.com/tahagaber/confirmation-system.git
cd confirmation-system

# Install dependencies
npm install
```

### Launch

```bash
npm start
```

The server initializes the WhatsApp Web Puppeteer client and starts listening at:

```
🚀 http://localhost:3000
```

<br />

## 📱 WhatsApp Authentication

1. Open `http://localhost:3000` in your browser.
2. A **QR code** will appear on the dashboard header.
3. On your phone: **WhatsApp → Settings → Linked Devices → Link a Device**.
4. Scan the QR code displayed on the dashboard.
5. The status indicator transitions to **Connected & Authenticated**.

> **Note:** Session data is persisted in `.wwebjs_auth/` for automatic reconnection on server restarts. Delete this directory to force a fresh QR code.

<br />

## 🔑 Core Features

### 📥 Multi-Source Contact Ingestion
- **Google Sheets** — Paste any public or shared Google Sheet URL. The system auto-extracts the Spreadsheet ID and dynamically resolves the sheet tab name (supports multilingual tab names like `Table_1`).
- **Excel / CSV Upload** — Drag & drop `.xlsx` or `.csv` files directly into the browser.
- **Manual Text Input** — Paste raw `Name, Phone` pairs or plain phone numbers.

### 🔄 Bidirectional Google Sheets Sync (`Range A:G` + Tracking)
- **Read (`A:G`):** Imports your Primary Sheet using default Range `A:G` (Name, Phone, Status, Comments/Links, plus preserved columns) and loads cached WhatsApp tracking columns if present.
- **Auto WhatsApp Metadata Capture on Private DMs:** Whenever any private DM is dispatched (from Confirmation System, Private Absent DMs, Test Single Message, or Checker Invites), the backend resolves and saves **`WA_Username`**, **`WA_LID`**, and **`WA_Display_Name`** directly to dedicated tracking columns in your Primary Google Sheet without overwriting `A:G`.
- **Write-Back Sync:** Every status change, comment, or group invitation (`Invite_Sent`, `Invite_Sent_At`) is synced back to the Google Sheet in real-time via the Google Sheets API v4 (using a serialized write queue).
- **Smart Range Resolution:** Automatically detects the active sheet tab name — no hardcoded `Sheet1` assumptions. Includes headerless phone-first detection and dual-layer retry fallback for maximum reliability.
- **Batch Attendance Sync:** Supports bulk-updating attendance statuses across hundreds of rows in a single batch request.

### 📅 Online Group Scheduling & Class Management
- **Connected Schedule Sheet:** Syncs live with class/group schedules directly from Google Sheets (`A: Name`, `B: Link/JID`, `C: Time`, `D: Day/Date`) and shares state between **Absent & Group Mention** and **Group Member Checker**.
- **Smart Day Filter:** Real-time filtering by day of week (e.g., `الجمعة`, `السبت`, etc.) and instant group selection.
- **Add New Groups:** Append new groups directly to the Schedule Google Sheet from either tab and immediately sync across the UI.
- **Dynamic Group Messaging:** Send broadcast announcements directly to groups using invite links or `@g.us` JIDs.

### 👥 Attendance Manager, Private Absent DMs & WhatsApp Mentions
- **Interactive Attendance Modal & Absent Tab:** Review attendees per group, filter by status, and toggle attendance (`Attending` / `Absent`).
- **One-Click Sheet Sync:** Push all attendance updates back to Column C of the Google Sheet with one click.
- **Private Absent Messages + Live Countdown:** Segmented switcher between **Group Mention** and **Private Messages**, supporting personalized variables (`{name}`, `{date}`, `{time}`), anti-ban delay pacing, live countdown timer card, and stop/cancel control.
- **Smart WhatsApp Group Mentions (`@mention`):** Formats phone numbers into international format, queries WhatsApp group participants, resolves JIDs, and posts an alert message in the group tagging every absent member directly.

### 🕵️‍♂️ Group Member Checker & Missing Member Inviter (`NEW`)
- **Synced Group Selector Cards:** Displays all schedule groups from **Google Sheet — Group Schedules** (with Today/Day filters, search, `+ Add Group` sync, plus live WhatsApp member count & `ADMIN` badge), with an optional toggle to browse all joined WhatsApp groups.
- **Reuses Imported Primary Sheet (`A:G`) + Phone Normalization:** Automatically reads your already-imported Sheet contacts and normalizes local/Arabic numbers (`01xxxxxxxxx` / `٠١٠...` → `201xxxxxxxxx`). Includes a collapsible extra box for additional numbers or `@usernames` not in the Sheet (with duplicate-name protection).
- **Multi-Signal Smart Matching:** Checks WhatsApp group participants using **Phone → `WA_LID` → `WA_Username` → live LID/metadata lookup → `WA_Display_Name` / unique full Name**, preventing false "Not Found" flags when members hide their numbers behind LID privacy or `@username`.
- **`⚠️ Not Included` Warning Detection:** Detects people who are already inside the WhatsApp group but do not match anyone in your Primary Sheet, surfacing a dedicated warning banner and filter tab.
- **One-Click Copy & Excel Export:** Copy `Name - Phone - Group` per row or per category (`Not Found`, `In Group`, `Not Included`, `All`), copy missing phones only, or export a multi-sheet `.xlsx` report.
- **Missing Member Invite Dispatcher:** Auto-fetches the group invite link (when you are group Admin or from the schedule card), lets you customize `{name}`, `{group}`, `{link}` messages, sends private invites using your site's anti-ban delay & batch-rest settings with a live countdown card, and logs **`Invite_Sent`** + **`Invite_Sent_At`** back to Google Sheets.

### 🧹 Dual Deduplication Engine
- **Phone Deduplication** — Detects and skips repeated phone numbers.
- **Name Deduplication** — Flags duplicate recipient names (excluding generic terms like "Customer").

### 📊 Live Analytics Dashboard
- **KPI Cards** — Total contacts, sent count, failed count, and skip rate — all updating in real-time via WebSocket.
- **Response Distribution Chart** — SVG-based donut chart visualizing delivery outcomes.
- **Peak Messaging Hours** — Animated line chart tracking message throughput over time with emerald-themed data nodes.
- **Dispatch Control Panel** — Live countdown timer, batch progress ring, and next-dispatch countdown.

### 🛡️ Anti-Spam & Throttle Engine
- **Configurable Safety Delay** — Default `8 seconds` between messages with random jitter (±2s) to simulate human behavior.
- **Speed Mode Selector** — Choose from `Stealth`, `Normal`, `Fast`, or `Turbo` presets with visual feedback.
- **Batch Range Slicing** — Process contacts in configurable sub-batches (e.g., #1–15, then #16–30) to minimize spam detection risk.
- **Template Rotation** — Cycle through multiple message variants to prevent pattern detection by anti-spam filters.

### ✍️ Message Personalization
- **Template Variables** — Use `{name}` in your message template for per-contact personalization.
- **Spintax Support** — Write `{Hello|Hi|Greetings}` and the engine randomly rotates variants per message to avoid pattern detection.

### 🔍 Contact Table Features
- **Live Search & Filter** — Instant filtering across names, phone numbers, and notes.
- **Inline Status Editing** — Change sheet status (Attending / No Response / Issue) directly from the table dropdown — syncs to Google Sheet instantly.
- **Inline Comment Editing** — Type notes directly in the table with debounced auto-sync — no focus loss while typing.
- **Per-Row Sync Button** — Force-sync any individual row to Google Sheets on demand.

<br />

## 🌐 Deployment Options

### Option A: Local Development (Default)
```bash
npm start
# Dashboard available at http://localhost:3000
```

### Option B: Public Tunnel (LocalTunnel)
Share your local server with remote team members without cloud hosting:
```bash
npx localtunnel --port 3000
# Generates a public HTTPS URL (e.g., https://xxxx-xxxx.loca.lt)
```

### Option C: Hybrid (Vercel Frontend + Local Backend)
1. Deploy the repository to **Vercel** (frontend auto-deploys from `public/`).
2. Open the Vercel app URL.
3. Enter your local backend URL (or tunnel URL) in the **Backend Server** input field and click **Connect**.

### Option D: Cloud Deployment (Render.com)
The project includes a pre-configured `render.yaml`:
1. Connect the GitHub repository to [Render.com](https://render.com).
2. Select **Web Service** → Node environment.
3. Build command: `npm install`
4. Start command: `node server.js`

### Option E: Firebase Hosting
```bash
npm run login:firebase
npm run deploy:firebase
```

<br />

## 🔐 Google Sheets API Configuration

For **write-back sync** (updating status & comments from the dashboard to Google Sheets), the connected Google Sheet must grant edit access to the service account:

**Option 1 — Open Access:**
> Share the Google Sheet → General Access → **Anyone with the link → Editor**

**Option 2 — Service Account Only:**
> Share the Google Sheet with:
> ```
> confirmation@calls-502909.iam.gserviceaccount.com
> ```
> Set role to **Editor**.

The service account credentials file (`calls-502909-*.json`) is referenced automatically by `server.js`.

<br />

## 🔧 Troubleshooting

| Issue | Solution |
|:---|:---|
| **QR code not appearing** | Delete `.wwebjs_auth/` and `.wwebjs_cache/` directories, then restart the server. |
| **Port 3000 already in use** | Kill existing Node processes: `Stop-Process -Name node -Force` (Windows) or `killall node` (macOS/Linux), then restart. |
| **Google Sheet permission error** | Ensure the sheet is shared with the service account email as Editor (see above). |
| **`Unable to parse range`** | The system auto-resolves sheet tab names. Ensure the Range field in the import modal is set to `A:G` (not `Sheet1!A:G`). |
| **WhatsApp disconnects mid-batch** | The batch auto-pauses and resumes when reconnected. Check your phone's internet connection. |

<br />

## 📜 API Endpoints

| Method | Endpoint | Description |
|:---|:---|:---|
| `GET` | `/api/status` | Returns WhatsApp connection status & current job state |
| `POST` | `/api/preview-sheet` | Fetches and parses records from a Google Sheet |
| `POST` | `/api/send-custom-list` | Starts a bulk messaging batch with provided contacts |
| `POST` | `/api/send-single-message` | Sends a one-off test message to a single number |
| `POST` | `/api/send-group-message` | Sends a message directly to a WhatsApp group via link or JID |
| `POST` | `/api/send-group-mention` | Sends an announcement tagging/mentioning specific attendees (e.g. absent members) |
| `POST` | `/api/send-private-absent` | Sends personalized 1-on-1 private messages to absent members with delay pacing |
| `POST` | `/api/cancel-private-absent` | Stops an active Private Absent DM dispatch job |
| `POST` | `/api/batch-update-attendance` | Batch updates attendance status in Google Sheets (Col C) |
| `GET` / `POST` | `/api/online-sheet/groups` | Fetches group schedule (Name, Link, Time, Day) from Google Sheet |
| `POST` | `/api/online-sheet/add` | Appends a new group to the online schedule Google Sheet |
| `GET` | `/api/checker/groups` | Lists joined WhatsApp groups with member counts and Admin status |
| `POST` | `/api/checker/group-invite` | Resolves group metadata, member count, Admin flag, and invite link |
| `POST` | `/api/checker/check` | Compares Primary Sheet (`A:G`) + extra entries against group participants (`Phone`, `WA_LID`, `WA_Username`, `WA_Display_Name`) & detects `Not Included` members |
| `POST` | `/api/checker/send-invites` | Dispatches private group invites to Missing members with anti-ban delay and writes `Invite_Sent` / `Invite_Sent_At` |
| `POST` | `/api/checker/cancel-invites` | Stops an active Checker Invite dispatch job |
| `POST` | `/api/update-sheet-record` | Syncs status & comment back to a Google Sheet row |
| `POST` | `/api/logout-whatsapp` | Resets WhatsApp session and generates a new QR code |

<br />

## 📝 Recent Changelog

- **Group Member Checker & Missing Member Inviter (`#view-group-checker`)**: Added a dedicated sidebar tab to audit WhatsApp group membership directly against the imported Primary Google Sheet (`Range A:G`).
- **Auto WhatsApp Identifier Tracking**: Private DMs (`Confirmation System`, `Private Absent`, `Single Test`, and `Checker Invites`) now capture **`WA_Username`**, **`WA_LID`**, and **`WA_Display_Name`** into dynamic tracking columns after existing Sheet data (with `DM_Last_Sent_At` removed per user preference).
- **Multi-Signal Group Matching & `Not Included` Warning**: Enhanced participant resolution (`GroupMetadata.update`, `Contact.find`, `getContactLidAndPhone`, `enforceLidAndPnRetrieval`) and matching across **Phone → `WA_LID` → `WA_Username` → `WA_Display_Name` / Name**, alongside a **`⚠️ Not Included`** warning tab/banner for unlisted group members and copy helpers (`Name - Phone - Group`).
- **Synced Group Schedules Cards**: Mirrored `Google Sheet — Group Schedules` cards inside Group Member Checker with two-way URL/sheet sync, `+ Add Group`, day filtering, and collapsible `Optional Extra` input with duplicate-name protection.
- **LID-Mode Group `@mention` Fix**: Updated `/api/send-group-mention` to resolve `isLidAddressingMode: true` groups, rewrite `@phone` tokens to matched `@lid` IDs, and pass string JIDs in `options.mentions` so mentions highlight and notify recipients reliably.
- **Real-Time Sheet Auto-Sync**: Auto-loads the saved Primary Sheet on startup, polls silently every 12 seconds without disrupting typing or active dispatches, and pushes live `sheet-tracking-updated` events over Socket.io.
- **Fast All-Member Name Resolution**: Excludes own WhatsApp account reliably from `Not Included`, extracts saved contact names + public pushnames/chat notifyNames in parallel (`getWhatsAppUsersMetadataBatch`), and eliminates `"Unknown Member"` fallbacks.
- **Modular Codebase Refactor**: Split monolithic `server.js` into `src/` (`state.js`, `utils/normalizers.js`, `services/*`, `routes/*`) and `public/app.js` into focused `public/js/*` modules for cleaner analysis and maintenance.

<br />

## 🧑‍💻 Environment Variables

Create a `.env` file in the project root:

```env
PORT=3000
GOOGLE_SERVICE_ACCOUNT_PATH=./calls-502909-980003b5787d.json
```

<br />

## 📄 License

**Proprietary** — System Taha © 2026. All rights reserved.

Built & maintained by [Taha Gaber](https://github.com/tahagaber).
