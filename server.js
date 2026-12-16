const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const dotenv = require('dotenv');
const { google } = require('googleapis');
const QRCode = require('qrcode');
const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcodeTerminal = require('qrcode-terminal');
const fs = require('fs');
const path = require('path');
const https = require('https');

dotenv.config();

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
    cors: {
        origin: '*',
        methods: ['GET', 'POST']
    }
});

const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Global state
let wwebStatus = 'disconnected'; // 'disconnected' | 'connecting' | 'qr' | 'ready'
let lastQrCode = '';
let currentJob = {
    isRunning: false,
    isPaused: false,
    spreadsheetId: '',
    range: '',
    messageTemplate: '',
    messageTemplates: [],
    rotationMode: false,
    safetyDelaySec: 8,
    minDelaySec: 8,
    maxDelaySec: 16,
    delayMode: 'random', // 'random' | 'fixed'
    useJitter: true,
    pauseAfterCount: 0,
    pauseDurationSec: 0,
    total: 0,
    sent: 0,
    failed: 0,
    skipped: 0,
    currentIndex: 0,
    list: []
};

let wwebClient;

function createWhatsAppClient() {
    console.log('System Taha: Initializing WhatsApp Web Client...');
    wwebStatus = 'connecting';
    io.emit('whatsapp-status', { status: 'connecting' });

    wwebClient = new Client({
        authStrategy: new LocalAuth(),
        webVersionCache: {
            type: 'remote',
            remotePath: 'https://raw.githubusercontent.com/wppconnect-team/wa-version/main/html/{version}.html'
        },
        puppeteer: {
            headless: true,
            args: [
                '--no-sandbox',
                '--disable-setuid-sandbox',
                '--disable-dev-shm-usage',
                '--disable-accelerated-2d-canvas',
                '--no-first-run',
                '--no-zygote',
                '--disable-gpu'
            ]
        }
    });

    // WhatsApp Events
    wwebClient.on('qr', async (qr) => {
        wwebStatus = 'qr';
        lastQrCode = qr;
        console.log('\n--- WhatsApp QR Code Received ---');
        console.log('Scan QR code to authenticate:');
        qrcodeTerminal.generate(qr, { small: true });
        console.log('---------------------------------\n');
        
        try {
            const qrDataUrl = await QRCode.toDataURL(qr, { width: 300, margin: 2 });
            io.emit('whatsapp-status', { status: 'qr', qr, qrDataUrl });
        } catch (err) {
            console.error('Failed to generate QR data URL:', err);
            io.emit('whatsapp-status', { status: 'qr', qr });
        }
    });

    wwebClient.on('ready', () => {
        wwebStatus = 'ready';
        lastQrCode = '';
        console.log('System Taha: WhatsApp Web Client is connected and ready!');
        io.emit('whatsapp-status', { status: 'ready' });
    });

    wwebClient.on('authenticated', () => {
        console.log('WhatsApp authenticated successfully.');
    });

    wwebClient.on('auth_failure', (msg) => {
        wwebStatus = 'disconnected';
        console.error('WhatsApp authentication failure:', msg);
        io.emit('whatsapp-status', { status: 'disconnected', error: msg });
    });

    wwebClient.on('disconnected', async (reason) => {
        wwebStatus = 'disconnected';
        console.log('WhatsApp client disconnected:', reason);
        io.emit('whatsapp-status', { status: 'disconnected', reason });

        // Auto-cleanup: remove stale lockfile left by Chromium/Puppeteer on hard disconnect
        const lockfilePath = path.join(__dirname, '.wwebjs_auth', 'session', 'lockfile');
        try {
            if (fs.existsSync(lockfilePath)) {
                fs.unlinkSync(lockfilePath);
                console.log('System Taha: Stale lockfile removed after disconnect.');
            }
        } catch (lockErr) {
            console.log('System Taha: Could not remove lockfile (non-critical):', lockErr.message);
        }
    });

    wwebClient.initialize().catch(err => {
        console.error('Failed to initialize WhatsApp client:', err.message);
        wwebStatus = 'disconnected';
        io.emit('whatsapp-status', { status: 'disconnected', error: err.message });

        // Auto-cleanup stale lockfile on init failure (EBUSY / EPERM errors)
        if (err.message && (err.message.includes('EBUSY') || err.message.includes('lockfile') || err.message.includes('EPERM'))) {
            const lockfilePath = path.join(__dirname, '.wwebjs_auth', 'session', 'lockfile');
            try {
                if (fs.existsSync(lockfilePath)) {
                    fs.unlinkSync(lockfilePath);
                    console.log('System Taha: Stale lockfile cleared on init failure.');
                }
            } catch (lockErr) {
                console.log('System Taha: Lockfile cleanup warning:', lockErr.message);
            }
        }

        console.log('System Taha: Scheduling re-initialization in 5 seconds...');
        setTimeout(() => {
            if (wwebStatus === 'disconnected') {
                createWhatsAppClient();
            }
        }, 5000);
    });
}

createWhatsAppClient();



// Helper: Get Google Sheets Client
function getSheetsClient() {
    const credsPath = process.env.GOOGLE_APPLICATION_CREDENTIALS || 'service-account.json';
    const resolvedPath = path.resolve(__dirname, credsPath);
    if (!fs.existsSync(resolvedPath)) {
        throw new Error(`Google Service Account JSON file not found.`);
    }
    const auth = new google.auth.GoogleAuth({
        keyFile: resolvedPath,
        scopes: ['https://www.googleapis.com/auth/spreadsheets'],
    });
    return google.sheets({ version: 'v4', auth });
}

// Fallback: Fetch Public Google Sheet via CSV
function fetchPublicSheetCsv(spreadsheetId) {
    return new Promise((resolve, reject) => {
        const url = `https://docs.google.com/spreadsheets/d/${spreadsheetId}/gviz/tq?tqx=out:csv`;
        https.get(url, (res) => {
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                return https.get(res.headers.location, (res2) => processCsvResponse(res2, resolve, reject));
            }
            processCsvResponse(res, resolve, reject);
        }).on('error', (err) => reject(err));
    });
}

function processCsvResponse(res, resolve, reject) {
    let data = '';
    res.on('data', chunk => data += chunk);
    res.on('end', () => {
        if (res.statusCode !== 200) {
            return reject(new Error('Cannot access Google Sheet. Make sure sheet permission is set to "Anyone with the link can view".'));
        }
        const lines = data.split('\n');
        const rows = lines.map(line => {
            return line.split(/,(?=(?:[^\"]*\"[^\"]*\")*[^\"]*$)/).map(cell => cell.replace(/^"|"$/g, '').trim());
        });
        resolve(rows);
    });
}

// Track active primary Google Sheet ID across sessions/requests
let activePrimarySpreadsheetId = (process.env.DEFAULT_SPREADSHEET_ID && !process.env.DEFAULT_SPREADSHEET_ID.includes('your-google-spreadsheet-id'))
    ? extractSpreadsheetId(process.env.DEFAULT_SPREADSHEET_ID)
    : '';

// Convert Arabic-Indic / Eastern Arabic numerals to ASCII digits
function toAsciiDigits(str) {
    if (!str) return '';
    return String(str)
        .replace(/[\u0660-\u0669]/g, ch => String(ch.charCodeAt(0) - 0x0660))
        .replace(/[\u06F0-\u06F9]/g, ch => String(ch.charCodeAt(0) - 0x06F0));
}

// Helper: Normalize Egyptian/International Phone Digits (without @c.us suffix)
function normalizePhoneDigits(phone) {
    if (!phone) return '';
    let cleaned = toAsciiDigits(phone).replace(/\D/g, '');
    if (cleaned.length === 0) return '';

    if (cleaned.startsWith('00')) {
        cleaned = cleaned.slice(2);
    }
    if (cleaned.startsWith('2001') && cleaned.length === 13) {
        cleaned = '20' + cleaned.slice(3);
    } else if (cleaned.startsWith('01') && cleaned.length === 11) {
        cleaned = '2' + cleaned;
    } else if (cleaned.startsWith('1') && cleaned.length === 10) {
        cleaned = '20' + cleaned;
    }

    return cleaned;
}

// Helper: Normalize Egyptian/International Phone Numbers
function normalizePhoneNumber(phone) {
    const cleaned = normalizePhoneDigits(phone);
    if (!cleaned) return null;
    return cleaned + '@c.us';
}

function normalizeUsername(val) {
    if (!val) return '';
    return String(val).trim().replace(/^@+/, '').toLowerCase();
}

function normalizeDisplayNameForMatch(val) {
    if (!val) return '';
    return toAsciiDigits(String(val))
        .replace(/[\u{1F000}-\u{1FAFF}\u2600-\u27BF~•★☆♥❤✨🔥✅❌⚠️]+/gu, ' ')
        .replace(/[\u064B-\u065F\u0670]/g, '')
        .replace(/[أإآٱ]/g, 'ا')
        .replace(/ة/g, 'ه')
        .replace(/ى/g, 'ي')
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
}

function normalizeLidValue(val) {
    if (!val) return { serialized: '', user: '' };
    const raw = String(val).trim().toLowerCase();
    if (!raw) return { serialized: '', user: '' };
    if (raw.endsWith('@lid')) {
        return { serialized: raw, user: raw.replace(/@lid$/, '') };
    }
    const digits = raw.replace(/\D/g, '');
    if (!digits) return { serialized: raw, user: raw };
    return { serialized: `${digits}@lid`, user: digits };
}

function formatLocalTimestamp(date = new Date()) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function resolveEffectiveSpreadsheetId(candidate) {
    const cleaned = extractSpreadsheetId(candidate);
    if (cleaned && cleaned !== 'Custom Batch List' && cleaned !== 'N/A' && !cleaned.includes('your-google-spreadsheet-id')) {
        return cleaned;
    }
    return activePrimarySpreadsheetId || '';
}

// Helper: Fetch WhatsApp contact metadata (username, LID, phone, display name) safely
async function getWhatsAppUserMetadata(jid) {
    const result = { username: '', lid: '', pn: '', displayName: '' };
    if (!wwebClient || wwebStatus !== 'ready' || !jid || String(jid).endsWith('@g.us')) {
        return result;
    }

    try {
        if (wwebClient.pupPage) {
            const evaluated = await wwebClient.pupPage.evaluate(async (userId) => {
                const out = { username: '', lid: '', pn: '', displayName: '' };
                try {
                    const WidFactory = window.require('WAWebWidFactory');
                    const Collections = window.require('WAWebCollections');
                    const ContactCol = Collections.Contact;
                    const wid = WidFactory.createWid(userId);

                    let lidWid = null;
                    let phoneWid = null;

                    if (window.WWebJS && typeof window.WWebJS.enforceLidAndPnRetrieval === 'function') {
                        try {
                            const retrieved = await window.WWebJS.enforceLidAndPnRetrieval(userId);
                            lidWid = retrieved?.lid || null;
                            phoneWid = retrieved?.phone || null;
                        } catch (_) {}
                    }

                    try {
                        const ApiContact = window.require('WAWebApiContact');
                        if (!lidWid && wid.server !== 'lid' && typeof ApiContact.getCurrentLid === 'function') {
                            lidWid = ApiContact.getCurrentLid(wid);
                        }
                        if (!lidWid && wid.server === 'lid') lidWid = wid;
                        if (!phoneWid && wid.server === 'lid' && typeof ApiContact.getPhoneNumber === 'function') {
                            phoneWid = ApiContact.getPhoneNumber(wid);
                        }
                        if (!phoneWid && wid.server !== 'lid') phoneWid = wid;
                        if (typeof ApiContact.getAlternateUserWid === 'function') {
                            const alt = ApiContact.getAlternateUserWid(wid);
                            if (alt && alt.server === 'lid' && !lidWid) lidWid = alt;
                            if (alt && alt.server !== 'lid' && !phoneWid) phoneWid = alt;
                        }
                    } catch (_) {}

                    out.lid = lidWid?._serialized || '';
                    out.pn = phoneWid?._serialized || '';

                    let ContactGetters = null;
                    try { ContactGetters = window.require('WAWebContactGetters'); } catch (_) {}

                    const isPlaceholderDisplayName = (val) => {
                        const s = String(val || '').trim().toLowerCase();
                        return !s || s === 'unknown user' || s === 'unknown' || s === '~' || /^\+?\d[\d\s-]+$/.test(s);
                    };

                    const readContactFields = (c) => {
                        if (!c) return;
                        let uname = '';
                        let dname = '';
                        try {
                            if (ContactGetters && typeof ContactGetters.getUsername === 'function') {
                                uname = ContactGetters.getUsername(c) || '';
                            }
                            if (!uname) {
                                uname = c.username || c.__x_username || (typeof c.serialize === 'function' ? c.serialize().username : '') || '';
                            }
                        } catch (_) {}

                        try {
                            if (ContactGetters && typeof ContactGetters.getPushname === 'function') {
                                const pn = ContactGetters.getPushname(c) || '';
                                if (!isPlaceholderDisplayName(pn)) dname = pn;
                            }
                            if (!dname && ContactGetters && typeof ContactGetters.getVerifiedName === 'function') {
                                const vn = ContactGetters.getVerifiedName(c) || '';
                                if (!isPlaceholderDisplayName(vn)) dname = vn;
                            }
                            if (!dname && ContactGetters && typeof ContactGetters.getName === 'function') {
                                const nm = ContactGetters.getName(c) || '';
                                if (!isPlaceholderDisplayName(nm)) dname = nm;
                            }
                            if (!dname) {
                                const ser = (typeof c.serialize === 'function') ? c.serialize() : null;
                                const cand = [
                                    c.pushname, c.verifiedName, c.formattedName, c.name, c.shortName,
                                    ser?.pushname, ser?.verifiedName, ser?.formattedName, ser?.name, ser?.shortName
                                ].find(v => !isPlaceholderDisplayName(v));
                                if (cand) dname = cand;
                            }
                        } catch (_) {}

                        if (!out.username && uname) out.username = String(uname).trim();
                        if (!out.displayName && dname) out.displayName = String(dname).trim();
                    };

                    const candidates = [wid, phoneWid, lidWid].filter(Boolean);
                    for (const candidateWid of candidates) {
                        let c = ContactCol.get(candidateWid);
                        if (!c && typeof ContactCol.find === 'function') {
                            c = await ContactCol.find(candidateWid).catch(() => null);
                        }
                        readContactFields(c);
                        if ((!out.displayName || !out.username) && typeof ContactCol.find === 'function') {
                            const refreshed = await ContactCol.find(candidateWid).catch(() => null);
                            if (refreshed && refreshed !== c) readContactFields(refreshed);
                        }
                        if (!out.displayName && Collections.Chat) {
                            const chatObj = Collections.Chat.get(candidateWid);
                            if (chatObj) {
                                if (chatObj.contact) readContactFields(chatObj.contact);
                                const chatTitle = chatObj.formattedTitle || chatObj.name || '';
                                if (!out.displayName && chatTitle && !/^\+?\d[\d\s-]+$/.test(chatTitle)) {
                                    out.displayName = String(chatTitle).trim();
                                }
                            }
                        }
                    }
                } catch (_) {}
                return out;
            }, jid);

            if (evaluated) {
                result.username = evaluated.username || '';
                result.lid = evaluated.lid || '';
                result.pn = evaluated.pn || '';
                result.displayName = evaluated.displayName || '';
            }
        }
    } catch (err) {
        console.log('[WA Metadata] pupPage fallback:', err.message);
    }

    // Fallback via standard whatsapp-web.js public methods
    try {
        if (!result.lid && typeof wwebClient.getContactLidAndPhone === 'function') {
            const pair = await wwebClient.getContactLidAndPhone([jid]);
            if (Array.isArray(pair) && pair[0]) {
                if (pair[0].lid) result.lid = pair[0].lid;
                if (!result.pn && pair[0].pn) result.pn = pair[0].pn;
            }
        }
    } catch (_) {}

    try {
        if (!result.displayName && typeof wwebClient.getContactById === 'function') {
            const c = await wwebClient.getContactById(jid).catch(() => null);
            if (c) {
                result.displayName = c.pushname || c.verifiedName || c.name || c.shortName || '';
            }
            if (!result.displayName && result.lid && result.lid !== jid) {
                const cLid = await wwebClient.getContactById(result.lid).catch(() => null);
                if (cLid) {
                    result.displayName = cLid.pushname || cLid.verifiedName || cLid.name || cLid.shortName || '';
                }
            }
        }
        if (!result.displayName && typeof wwebClient.getChatById === 'function') {
            const ch = await wwebClient.getChatById(jid).catch(() => null);
            if (ch && ch.name && !/^\+?\d[\d\s-]+$/.test(ch.name)) {
                result.displayName = String(ch.name).trim();
            }
        }
    } catch (_) {}

    if (result.username) {
        result.username = result.username.replace(/^@+/, '');
    }
    return result;
}

// ──────────────────────────────────────────────
// Google Sheets Tracking Column Helpers
// ──────────────────────────────────────────────
const sheetWriteQueues = new Map();

function withSheetWriteLock(spreadsheetId, task) {
    const key = spreadsheetId || 'default';
    const prev = sheetWriteQueues.get(key) || Promise.resolve();
    const next = prev.then(() => task(), () => task());
    sheetWriteQueues.set(key, next.catch(() => {}));
    return next;
}

function colIndexToLetter(colIdx) {
    let n = colIdx + 1;
    let letter = '';
    while (n > 0) {
        const rem = (n - 1) % 26;
        letter = String.fromCharCode(65 + rem) + letter;
        n = Math.floor((n - 1) / 26);
    }
    return letter;
}

function detectSheetColumnsFromRows(rows) {
    const headerRow = (rows && rows.length > 0 && Array.isArray(rows[0])) ? rows[0] : [];
    const headerMap = {};
    headerRow.forEach((cell, idx) => {
        const key = String(cell || '').trim().toLowerCase();
        if (key && headerMap[key] === undefined) {
            headerMap[key] = idx;
        }
    });

    const firstRow = rows && rows.length > 0 ? rows[0] : [];
    const hasPhoneInRow0 = normalizePhoneDigits(firstRow[0]).length >= 8 || normalizePhoneDigits(firstRow[1]).length >= 8;
    const isRow0Header = rows && rows.length > 0 && !hasPhoneInRow0 && (
        isNaN(firstRow[1]) ||
        String(firstRow[0] || '').toLowerCase().includes('name') ||
        String(firstRow[0] || '').includes('اسم') ||
        String(firstRow[1] || '').toLowerCase().includes('phone') ||
        String(firstRow[1] || '').includes('رقم') ||
        headerMap['wa_username'] !== undefined ||
        headerMap['wa_lid'] !== undefined
    );
    const startIdx = (rows && rows.length > 1 && isRow0Header) ? 1 : 0;

    let nameColIdx = 0;
    let phoneColIdx = 1;

    if (isRow0Header) {
        const phoneHeaderIdx = headerRow.findIndex(h => {
            const s = String(h || '').trim().toLowerCase();
            return s === 'phone' || s === 'mobile' || s === 'tel' || s.includes('phone') || s.includes('رقم') || s.includes('هاتف') || s.includes('موبايل') || s.includes('تليفون');
        });
        const nameHeaderIdx = headerRow.findIndex(h => {
            const s = String(h || '').trim().toLowerCase();
            return s === 'name' || s === 'full name' || s === 'student' || s.includes('الاسم') || s.includes('اسم');
        });
        if (phoneHeaderIdx !== -1) phoneColIdx = phoneHeaderIdx;
        if (nameHeaderIdx !== -1 && nameHeaderIdx !== phoneColIdx) nameColIdx = nameHeaderIdx;
    }

    if (rows && rows.length > startIdx && phoneColIdx === 1 && nameColIdx === 0) {
        const sampleRow = rows[startIdx];
        const valA = normalizePhoneDigits(sampleRow[0]);
        const valB = normalizePhoneDigits(sampleRow[1]);
        const isAOrBGroup = isGroupTarget(sampleRow[0]) || isGroupTarget(sampleRow[1]);
        if (!isAOrBGroup && valA.length >= 8 && valB.length < 8) {
            phoneColIdx = 0;
            nameColIdx = 1;
        }
    }

    return { isRow0Header, startIdx, nameColIdx, phoneColIdx, headerRow, headerMap };
}

async function readSheetRowsPreferServiceAccount(rawSpreadsheetId) {
    const spreadsheetId = extractSpreadsheetId(rawSpreadsheetId);
    if (!spreadsheetId) return { rows: [], sheetTitle: 'Sheet1', sheetId: null, columnCount: 26, writable: false };

    try {
        const sheets = getSheetsClient();
        const meta = await sheets.spreadsheets.get({ spreadsheetId });
        const firstSheet = meta.data?.sheets?.[0];
        const sheetTitle = firstSheet?.properties?.title || 'Sheet1';
        const sheetId = firstSheet?.properties?.sheetId ?? null;
        const columnCount = firstSheet?.properties?.gridProperties?.columnCount || 26;
        const lastCol = colIndexToLetter(Math.max(columnCount - 1, 25));
        const response = await sheets.spreadsheets.values.get({
            spreadsheetId,
            range: `'${sheetTitle}'!A:${lastCol}`
        });
        return {
            rows: response.data?.values || [],
            sheetTitle,
            sheetId,
            columnCount,
            writable: true,
            sheets
        };
    } catch (saErr) {
        console.log('[Sheet Reader] Service Account read fallback to CSV:', saErr.message);
        const rows = await fetchRowsAnyWay(spreadsheetId);
        return { rows, sheetTitle: 'Sheet1', sheetId: null, columnCount: 26, writable: false, sheets: null };
    }
}

async function updateContactTrackingInSheet({ spreadsheetId: rawId, phone, sheetRowIndex, fields }) {
    const spreadsheetId = resolveEffectiveSpreadsheetId(rawId);
    if (!spreadsheetId || !fields || Object.keys(fields).length === 0) {
        return { updated: false, reason: 'no_spreadsheet_or_fields' };
    }

    return withSheetWriteLock(spreadsheetId, async () => {
        try {
            const ctx = await readSheetRowsPreferServiceAccount(spreadsheetId);
            if (!ctx.writable || !ctx.sheets) {
                return { updated: false, reason: 'sheet_not_writable' };
            }

            const { rows, sheetTitle, sheetId, columnCount, sheets } = ctx;
            const { headerRow, headerMap, phoneColIdx, startIdx } = detectSheetColumnsFromRows(rows);
            const neededCols = Object.keys(fields);

            // Ensure tracking columns exist in Row 1 starting after any existing columns (at least Col E, and never overwriting A:G data)
            let maxOccupiedCol = Math.max(headerRow.length, 4);
            const scanLimit = Math.min(rows.length, 30);
            for (let r = 0; r < scanLimit; r++) {
                const rowArr = rows[r] || [];
                for (let c = rowArr.length - 1; c >= maxOccupiedCol; c--) {
                    if (rowArr[c] !== undefined && String(rowArr[c]).trim() !== '') {
                        maxOccupiedCol = c + 1;
                        break;
                    }
                }
            }
            let nextColIdx = maxOccupiedCol;
            const colIndices = {};
            const headerUpdates = [];

            for (const colName of neededCols) {
                const lowerKey = colName.toLowerCase();
                if (headerMap[lowerKey] !== undefined) {
                    colIndices[colName] = headerMap[lowerKey];
                } else {
                    colIndices[colName] = nextColIdx;
                    headerMap[lowerKey] = nextColIdx;
                    headerUpdates.push({ colIdx: nextColIdx, colName });
                    nextColIdx++;
                }
            }

            // Expand sheet columns if needed
            if (nextColIdx > columnCount && sheetId !== null) {
                await sheets.spreadsheets.batchUpdate({
                    spreadsheetId,
                    requestBody: {
                        requests: [{
                            appendDimension: {
                                sheetId,
                                dimension: 'COLUMNS',
                                length: nextColIdx - columnCount
                            }
                        }]
                    }
                });
            }

            const batchData = [];
            for (const hu of headerUpdates) {
                const colLetter = colIndexToLetter(hu.colIdx);
                batchData.push({
                    range: `'${sheetTitle}'!${colLetter}1`,
                    values: [[hu.colName]]
                });
            }

            // Find matching row(s) by sheetRowIndex + phone verification, or by normalized phone
            const targetDigits = normalizePhoneDigits(phone);
            const matchedRows = [];

            const phonesMatch = (aDigits, bDigits) => {
                if (!aDigits || !bDigits) return false;
                if (aDigits === bDigits) return true;
                if (aDigits.length >= 10 && bDigits.length >= 10) {
                    return aDigits.slice(-10) === bDigits.slice(-10);
                }
                return false;
            };

            if (sheetRowIndex && Number.isInteger(Number(sheetRowIndex))) {
                const rIdx = Number(sheetRowIndex);
                if (rIdx >= 1 && rIdx <= rows.length) {
                    const row = rows[rIdx - 1] || [];
                    const rowDigits = normalizePhoneDigits(row[phoneColIdx]);
                    if (!targetDigits || phonesMatch(rowDigits, targetDigits)) {
                        matchedRows.push(rIdx);
                    }
                }
            }

            if (matchedRows.length === 0 && targetDigits) {
                for (let i = startIdx; i < rows.length; i++) {
                    const row = rows[i] || [];
                    const rowDigits = normalizePhoneDigits(row[phoneColIdx]);
                    if (phonesMatch(rowDigits, targetDigits)) {
                        matchedRows.push(i + 1);
                    }
                }
            }

            if (matchedRows.length === 0) {
                // Still write headers if any were created, then return
                if (batchData.length > 0) {
                    await sheets.spreadsheets.values.batchUpdate({
                        spreadsheetId,
                        requestBody: { valueInputOption: 'USER_ENTERED', data: batchData }
                    });
                }
                return { updated: false, reason: 'row_not_found' };
            }

            const preserveIfEmptyCols = new Set(['WA_Username', 'WA_LID', 'WA_Display_Name']);
            for (const rowNum of matchedRows) {
                const existingRow = rows[rowNum - 1] || [];
                for (const colName of neededCols) {
                    const val = fields[colName];
                    const cIdx = colIndices[colName];
                    const existingVal = existingRow[cIdx] !== undefined ? String(existingRow[cIdx]).trim() : '';

                    // Don't erase previously captured WA_Username / WA_LID / WA_Display_Name if transient lookup returned empty
                    if (preserveIfEmptyCols.has(colName) && (!val || String(val).trim() === '') && existingVal !== '') {
                        continue;
                    }
                    if (val === undefined || val === null) continue;

                    const colLetter = colIndexToLetter(cIdx);
                    batchData.push({
                        range: `'${sheetTitle}'!${colLetter}${rowNum}`,
                        values: [[String(val)]]
                    });
                }
            }

            if (batchData.length > 0) {
                await sheets.spreadsheets.values.batchUpdate({
                    spreadsheetId,
                    requestBody: { valueInputOption: 'USER_ENTERED', data: batchData }
                });
                io.emit('sheet-tracking-updated', {
                    spreadsheetId,
                    phone: targetDigits || phone || '',
                    matchedRows,
                    fields
                });
            }

            return { updated: true, matchedRows, fields };
        } catch (err) {
            console.log('[Sheet Tracking Warning]', err.message);
            return { updated: false, error: err.message };
        }
    });
}

// Helper: Check if input target is a WhatsApp Group (Link or JID)
function isGroupTarget(phone) {
    if (!phone) return false;
    const str = String(phone).trim();
    return str.includes('chat.whatsapp.com') || str.endsWith('@g.us');
}

// Helper: Resolve Target JID (Supports individual numbers and Group Links / Group JIDs)
async function resolveTargetJid(phone) {
    if (!phone) return null;
    let input = String(phone).trim();

    // 1. If it's a WhatsApp Group Link
    if (input.includes('chat.whatsapp.com')) {
        try {
            const cleanInput = input.split('?')[0].split('#')[0].trim();
            const match = cleanInput.match(/chat\.whatsapp\.com\/([a-zA-Z0-9_-]+)/);
            const inviteCode = match ? match[1] : cleanInput.split('chat.whatsapp.com/')[1].split('/')[0];

            if (inviteCode) {
                console.log(`[Group Resolver] Attempting to resolve invite code: "${inviteCode}"...`);

                // Try 1: getInviteInfo
                if (wwebClient && typeof wwebClient.getInviteInfo === 'function') {
                    try {
                        const inviteInfo = await wwebClient.getInviteInfo(inviteCode);
                        console.log('[Group Resolver] getInviteInfo output:', inviteInfo);
                        if (inviteInfo) {
                            if (typeof inviteInfo === 'string' && inviteInfo.includes('@g.us')) {
                                return inviteInfo.endsWith('@g.us') ? inviteInfo : `${inviteInfo}@g.us`;
                            }
                            if (typeof inviteInfo.id === 'string') {
                                return inviteInfo.id.endsWith('@g.us') ? inviteInfo.id : `${inviteInfo.id}@g.us`;
                            }
                            if (inviteInfo.id && inviteInfo.id._serialized) {
                                return inviteInfo.id._serialized;
                            }
                            if (inviteInfo.id && inviteInfo.id.user) {
                                return `${inviteInfo.id.user}@g.us`;
                            }
                            if (inviteInfo.gid) {
                                const gidStr = typeof inviteInfo.gid === 'string' ? inviteInfo.gid : inviteInfo.gid.user;
                                return gidStr.endsWith('@g.us') ? gidStr : `${gidStr}@g.us`;
                            }
                        }
                    } catch (inviteErr) {
                        console.log('[Group Resolver] getInviteInfo warning:', inviteErr.message);
                    }
                }

                // Try 2: acceptInvite
                if (wwebClient && typeof wwebClient.acceptInvite === 'function') {
                    try {
                        const groupId = await wwebClient.acceptInvite(inviteCode);
                        console.log('[Group Resolver] acceptInvite output:', groupId);
                        if (groupId) {
                            if (typeof groupId === 'string') {
                                return groupId.endsWith('@g.us') ? groupId : `${groupId}@g.us`;
                            }
                            if (groupId._serialized) return groupId._serialized;
                            if (groupId.user) return `${groupId.user}@g.us`;
                        }
                    } catch (acceptErr) {
                        console.log('[Group Resolver] acceptInvite warning:', acceptErr.message);
                    }
                }

                // Try 3: Search existing joined group chats in WhatsApp client
                if (wwebClient && typeof wwebClient.getChats === 'function') {
                    try {
                        const chats = await wwebClient.getChats();
                        const groups = chats.filter(c => c.isGroup);
                        console.log(`[Group Resolver] Searching across ${groups.length} active group chats...`);
                        
                        for (const group of groups) {
                            if (!group || !group.id) continue;
                            const groupJid = group.id._serialized || `${group.id.user}@g.us`;

                            if (typeof group.getInviteCode === 'function') {
                                try {
                                    const code = await group.getInviteCode();
                                    if (code === inviteCode) {
                                        console.log('[Group Resolver] Matched group invite code via getInviteCode():', groupJid);
                                        return groupJid;
                                    }
                                } catch (e) {}
                            }
                        }
                    } catch (chatErr) {
                        console.log('[Group Resolver] getChats search warning:', chatErr.message);
                    }
                }
            }
        } catch (err) {
            console.error('Error resolving group invite link:', err.message);
        }
    }

    // 2. If it's already a Group JID (e.g., 120363048593849302@g.us)
    if (input.endsWith('@g.us')) {
        return input;
    }

    // 3. Fallback to standard individual phone normalization
    return normalizePhoneNumber(input);
}

// Helper: Extract Spreadsheet ID from URL or return raw ID
function extractSpreadsheetId(val) {
    if (!val) return '';
    const match = String(val).match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
    return match ? match[1] : String(val).trim();
}

// Helper: Fetch Rows (Fast Public CSV first, Service Account fallback)
async function fetchRowsAnyWay(rawSpreadsheetId, range) {
    const spreadsheetId = extractSpreadsheetId(rawSpreadsheetId);
    if (!spreadsheetId) return [];
    try {
        const rows = await fetchPublicSheetCsv(spreadsheetId);
        if (rows && rows.length > 0) return rows;
    } catch (e) {
        console.log('Public CSV fetch failed, falling back to Service Account...', e.message);
    }
    try {
        const sheets = getSheetsClient();
        let sheetTitle = 'Sheet1';
        try {
            const meta = await sheets.spreadsheets.get({ spreadsheetId });
            if (meta.data && meta.data.sheets && meta.data.sheets.length > 0) {
                sheetTitle = meta.data.sheets[0].properties.title;
            }
        } catch (mErr) {}

        const targetRange = range || `'${sheetTitle}'!A:Z`;
        const response = await sheets.spreadsheets.values.get({ spreadsheetId, range: targetRange });
        if (response.data.values && response.data.values.length > 0) {
            return response.data.values;
        }
    } catch (e) {
        console.log('Service Account fetch failed:', e.message);
    }
    return [];
}

// Background Bulk Messaging Loop
async function runBulkSender() {
    let activeSendCount = 0; // Tracks sequence of valid recipients for rotating templates

    while (currentJob.isRunning) {
        if (currentJob.isPaused) {
            await new Promise(resolve => setTimeout(resolve, 1000));
            continue;
        }

        if (currentJob.currentIndex >= currentJob.list.length) {
            currentJob.isRunning = false;
            console.log('System Taha: Batch messaging completed successfully.');
            io.emit('job-status', { type: 'complete', job: currentJob });
            break;
        }

        const item = currentJob.list[currentJob.currentIndex];

        // Skip logic (Duplicate phone, duplicate name, or invalid)
        if (item.status.startsWith('Skipped')) {
            currentJob.skipped++;
            currentJob.currentIndex++;
            io.emit('job-status', { type: 'progress', job: currentJob, log: `Skipping Contact #${item.sheetRowIndex} (${item.name}): ${item.status}` });
            continue;
        }

        if (wwebStatus !== 'ready') {
            currentJob.isPaused = true;
            io.emit('job-status', { type: 'paused', job: currentJob, log: 'WhatsApp client disconnected. Batch paused automatically.' });
            continue;
        }

        const isGroup = item.isGroup || isGroupTarget(item.phone);

        // Determine message template to use (Cyclic / Round-Robin rotation or Single template)
        let rawTemplate = currentJob.messageTemplate || '';
        let templateIndex = 0;
        if (currentJob.rotationMode && Array.isArray(currentJob.messageTemplates) && currentJob.messageTemplates.length > 0) {
            templateIndex = activeSendCount % currentJob.messageTemplates.length;
            rawTemplate = currentJob.messageTemplates[templateIndex];
        }
        item.templateIndex = templateIndex;
        item.templateNum = templateIndex + 1;

        const patternTag = currentJob.rotationMode ? `[Message #${item.templateNum}] ` : '';
        console.log(`Sending message ${patternTag}to ${isGroup ? 'Group: ' : ''}${item.name} (${item.phone})...`);
        io.emit('job-status', { 
            type: 'progress', 
            job: currentJob, 
            log: `Sending ${patternTag}to ${isGroup ? 'Group: ' : ''}${item.name} (#${item.sheetRowIndex})...` 
        });

        let wwebJid = null;
        if (isGroup) {
            wwebJid = await resolveTargetJid(item.phone);
        } else {
            wwebJid = normalizePhoneNumber(item.phone);
        }

        if (!wwebJid) {
            item.status = isGroup ? 'Failed (Invalid Group Link)' : 'Failed (Invalid Phone)';
            currentJob.failed++;
            currentJob.currentIndex++;
            activeSendCount++; // Advance rotation rhythm
            io.emit('job-status', { type: 'progress', job: currentJob, log: `Contact #${item.sheetRowIndex}: Invalid ${isGroup ? 'group link' : 'phone number'}.` });
            continue;
        }

        try {
            // Support Spintax {Hello|Hi|Greetings} and template variables
            let personalizedMessage = parseSpintax(rawTemplate);
            personalizedMessage = personalizedMessage.replace(/{name}/gi, item.name || 'Customer');
            personalizedMessage = personalizedMessage.replace(/{phone}/gi, item.phone || '');
            personalizedMessage = personalizedMessage.replace(/{date}/gi, new Date().toLocaleDateString('en-US'));
            personalizedMessage = personalizedMessage.replace(/{time}/gi, new Date().toLocaleTimeString('en-US'));
            
            // Check if target is registered on WhatsApp (Only for individual chats, NOT groups)
            let isRegistered = true;
            if (!wwebJid.endsWith('@g.us')) {
                try {
                    if (typeof wwebClient.isRegisteredUser === 'function') {
                        isRegistered = await wwebClient.isRegisteredUser(wwebJid);
                    }
                } catch (regErr) {
                    console.log('User registration check skipped:', regErr.message);
                }
            }

            if (!isRegistered) {
                item.status = 'Failed (No WhatsApp)';
                currentJob.failed++;
                console.log(`Contact ${item.name} (${item.phone}) is not registered on WhatsApp.`);
                io.emit('job-status', { type: 'progress', job: currentJob, log: `❌ ${item.name} (${item.phone}): Number not registered on WhatsApp!` });
            } else {
                await wwebClient.sendMessage(wwebJid, personalizedMessage);
                item.status = 'Sent';
                item.sentMessage = personalizedMessage;
                currentJob.sent++;

                // Enrich WhatsApp user data and save to primary Google Sheet (for individual DMs)
                if (!wwebJid.endsWith('@g.us')) {
                    try {
                        const waMeta = await getWhatsAppUserMetadata(wwebJid);
                        item.waUsername = waMeta.username || item.waUsername || '';
                        item.waLid = waMeta.lid || item.waLid || '';
                        item.waDisplayName = waMeta.displayName || item.waDisplayName || '';
                        const effSheetId = resolveEffectiveSpreadsheetId(currentJob.spreadsheetId);
                        if (effSheetId) {
                            await updateContactTrackingInSheet({
                                spreadsheetId: effSheetId,
                                phone: item.phone,
                                sheetRowIndex: item.sheetRowIndex,
                                fields: {
                                    WA_Username: waMeta.username || '',
                                    WA_LID: waMeta.lid || '',
                                    WA_Display_Name: waMeta.displayName || ''
                                }
                            });
                        }
                    } catch (trackErr) {
                        console.log('[Bulk Sender Sheet Tracking Warning]', trackErr.message);
                    }
                }

                console.log(`Successfully sent ${patternTag}to ${isGroup ? 'Group: ' : ''}${item.name}`);
                io.emit('job-status', { 
                    type: 'progress', 
                    job: currentJob, 
                    log: `✅ Successfully sent ${patternTag}to ${isGroup ? 'Group: ' : ''}${item.name} (${item.phone})` 
                });
            }
        } catch (error) {
            console.error(`Error sending message to ${item.name}:`, error.message);
            item.status = `Failed (${error.message.includes('not registered') ? 'No WhatsApp' : error.message})`;
            currentJob.failed++;
            io.emit('job-status', { type: 'progress', job: currentJob, log: `❌ Failed to send to ${item.name}: ${error.message}` });
        }

        activeSendCount++;
        currentJob.currentIndex++;

        // Anti-spam Safety Delay between messages
        if (currentJob.currentIndex < currentJob.list.length && currentJob.isRunning && !currentJob.isPaused) {
            let delaySeconds = 8;
            let isBreak = false;
            let breakText = '';

            // 1. Periodic Batch Rest Break (Anti-Ban safeguard)
            if (currentJob.pauseAfterCount > 0 && currentJob.pauseDurationSec > 0 && currentJob.sent > 0 && (currentJob.sent % currentJob.pauseAfterCount === 0)) {
                delaySeconds = currentJob.pauseDurationSec;
                isBreak = true;
                breakText = `☕ Periodic safety pause (${delaySeconds}s) to protect account after sending ${currentJob.sent} messages`;
                console.log(`[Anti-Spam Break] ${breakText}`);
                io.emit('job-status', { 
                    type: 'delay', 
                    delaySeconds, 
                    isBreak: true, 
                    breakText, 
                    job: currentJob 
                });
            } 
            // 2. Random Delay Range Mode (Min to Max seconds)
            else if (currentJob.delayMode === 'random' || (currentJob.minDelaySec && currentJob.maxDelaySec)) {
                const min = Math.min(Number(currentJob.minDelaySec) || 5, Number(currentJob.maxDelaySec) || 16);
                const max = Math.max(Number(currentJob.minDelaySec) || 5, Number(currentJob.maxDelaySec) || 16);
                delaySeconds = Math.floor(Math.random() * (max - min + 1)) + min;
                console.log(`Safety Delay: Waiting ${delaySeconds} seconds (Random Range: ${min}-${max}s)...`);
                io.emit('job-status', { 
                    type: 'delay', 
                    delaySeconds, 
                    minDelay: min, 
                    maxDelay: max, 
                    job: currentJob 
                });
            } 
            // 3. Fixed Delay Mode (+ optional jitter)
            else {
                const baseDelay = Number(currentJob.safetyDelaySec) || 8;
                const jitter = currentJob.useJitter ? Math.floor(Math.random() * 3) : 0;
                delaySeconds = baseDelay + jitter;
                console.log(`Safety Delay: Waiting ${delaySeconds} seconds...`);
                io.emit('job-status', { type: 'delay', delaySeconds, job: currentJob });
            }

            for (let d = 0; d < delaySeconds; d++) {
                if (!currentJob.isRunning || currentJob.isPaused) break;
                await new Promise(resolve => setTimeout(resolve, 1000));
            }
        }
    }
}

// Helper: Parse Spintax {Option 1|Option 2|Option 3}
function parseSpintax(text) {
    if (!text) return '';
    return text.replace(/\{([^{}]+)\}/g, (match, choices) => {
        const options = choices.split('|');
        if (options.length > 1) {
            return options[Math.floor(Math.random() * options.length)].trim();
        }
        return match;
    });
}

// REST Endpoint: Update Google Sheet Status & Comment
app.post('/api/update-sheet-record', async (req, res) => {
    const { spreadsheetId, sheetRowIndex, status, comment } = req.body;
    if (!spreadsheetId || !sheetRowIndex) {
        return res.status(400).json({ error: 'spreadsheetId and sheetRowIndex are required.' });
    }
    const cleanId = extractSpreadsheetId(spreadsheetId);
    if (cleanId) activePrimarySpreadsheetId = cleanId;

    // Update in memory currentJob list if active
    if (currentJob && currentJob.list) {
        const target = currentJob.list.find(i => i.sheetRowIndex === parseInt(sheetRowIndex, 10));
        if (target) {
            if (status) target.status = status;
            if (comment !== undefined) target.comment = comment;
        }
    }

    try {
        const sheets = getSheetsClient();
        let targetRange = `C${sheetRowIndex}:D${sheetRowIndex}`;

        try {
            const meta = await sheets.spreadsheets.get({ spreadsheetId });
            if (meta.data && meta.data.sheets && meta.data.sheets.length > 0) {
                const sheetTitle = meta.data.sheets[0].properties.title;
                targetRange = `'${sheetTitle}'!C${sheetRowIndex}:D${sheetRowIndex}`;
            }
        } catch (mErr) {
            console.log('Sheet metadata fetch fallback:', mErr.message);
        }

        try {
            await sheets.spreadsheets.values.update({
                spreadsheetId,
                range: targetRange,
                valueInputOption: 'USER_ENTERED',
                requestBody: {
                    values: [[status || '', comment || '']]
                }
            });
        } catch (firstErr) {
            console.log(`First update attempt (${targetRange}) failed:`, firstErr.message, '. Retrying with un-prefixed range...');
            // Fallback: Retry with simple range without sheet title prefix
            const simpleRange = `C${sheetRowIndex}:D${sheetRowIndex}`;
            await sheets.spreadsheets.values.update({
                spreadsheetId,
                range: simpleRange,
                valueInputOption: 'USER_ENTERED',
                requestBody: {
                    values: [[status || '', comment || '']]
                }
            });
            targetRange = simpleRange;
        }

        console.log(`Updated Sheet Row #${sheetRowIndex} (${targetRange}): Status="${status}", Comment="${comment}"`);
        res.json({ success: true, message: `Sheet Row #${sheetRowIndex} updated successfully.` });
    } catch (error) {
        console.log('Google Sheet update error / fallback:', error.message);
        if (error.message && (error.message.includes('does not have permission') || error.message.includes('403'))) {
            return res.status(403).json({
                success: false,
                error: 'Google Sheet permission required: Click Share in your sheet and set to "Anyone with the link can Edit", or add confirmation@calls-502909.iam.gserviceaccount.com as Editor.'
            });
        }
        res.json({ success: true, warning: 'Updated locally in app state.' });
    }
});

// REST Endpoint: Send Single Test Message
app.post('/api/send-single-message', async (req, res) => {
    const { phone, name, message, spreadsheetId } = req.body;
    if (!phone || !message) {
        return res.status(400).json({ error: 'Phone number/Group link and message text are required.' });
    }
    if (wwebStatus !== 'ready') {
        return res.status(400).json({ error: 'WhatsApp client is not connected.' });
    }

    const isGroup = isGroupTarget(phone);
    let wwebJid = null;
    if (isGroup) {
        wwebJid = await resolveTargetJid(phone);
    } else {
        wwebJid = normalizePhoneNumber(phone);
    }

    if (!wwebJid) {
        return res.status(400).json({ error: `Invalid ${isGroup ? 'group link' : 'phone number'} format.` });
    }

    try {
        let textToSend = parseSpintax(message);
        textToSend = textToSend.replace(/{name}/gi, name || 'Customer');
        
        await wwebClient.sendMessage(wwebJid, textToSend);
        console.log(`Single message sent to ${isGroup ? 'Group' : 'Phone'} (${phone})`);

        let waMeta = null;
        if (!isGroup && !wwebJid.endsWith('@g.us')) {
            try {
                waMeta = await getWhatsAppUserMetadata(wwebJid);
                const effSheetId = resolveEffectiveSpreadsheetId(spreadsheetId);
                if (effSheetId) {
                    await updateContactTrackingInSheet({
                        spreadsheetId: effSheetId,
                        phone,
                        fields: {
                            WA_Username: waMeta.username || '',
                            WA_LID: waMeta.lid || '',
                            WA_Display_Name: waMeta.displayName || ''
                        }
                    });
                }
            } catch (trackErr) {
                console.log('[Single DM Sheet Tracking Warning]', trackErr.message);
            }
        }

        res.json({ success: true, message: `Test message sent successfully to ${isGroup ? 'Group' : phone}`, meta: waMeta });
    } catch (err) {
        console.error(`Single message failed for ${phone}:`, err.message);
        res.status(500).json({ error: `Failed to send message: ${err.message}` });
    }
});

// REST Endpoint: Send Group Mention for Absent Members
app.post('/api/send-group-mention', async (req, res) => {
    const { groupTarget, message, absentList } = req.body;
    if (!groupTarget || !message) {
        return res.status(400).json({ error: 'Group link/target and message text are required.' });
    }
    if (wwebStatus !== 'ready') {
        return res.status(400).json({ error: 'WhatsApp client is not connected. Scan QR code first.' });
    }

    try {
        const groupJid = await resolveTargetJid(groupTarget);
        if (!groupJid) {
            return res.status(400).json({ error: 'Could not resolve WhatsApp group from link: ' + groupTarget });
        }

        let finalMessage = String(message);
        const mentionJids = [];
        const seenMentionJids = new Set();

        let resolvedGroup = null;
        try {
            resolvedGroup = await resolveGroupAndFetchMembers({ jid: groupJid });
        } catch (grpErr) {
            console.log('[Absent Mention] resolveGroupAndFetchMembers warning:', grpErr.message);
        }

        const participants = resolvedGroup?.participants || [];
        const isLidGroup = Boolean(resolvedGroup?.isLidAddressingMode) || participants.some(p => p.rawId?.endsWith('@lid'));

        // Resolve PN<->LID on unresolved group participants
        if (participants.length > 0 && typeof wwebClient.getContactLidAndPhone === 'function') {
            const unresolvedIdxs = [];
            participants.forEach((p, idx) => {
                if ((!p.phone && p.cleanLid?.serialized) || (p.phone && !p.cleanLid?.serialized)) {
                    unresolvedIdxs.push(idx);
                }
            });
            for (let start = 0; start < Math.min(unresolvedIdxs.length, 120); start += 15) {
                const chunkIdxs = unresolvedIdxs.slice(start, start + 15);
                const chunkIds = chunkIdxs.map(idx => {
                    const p = participants[idx];
                    return (!p.phone && p.cleanLid?.serialized) ? p.cleanLid.serialized : `${p.phone}@c.us`;
                });
                try {
                    const pairs = await wwebClient.getContactLidAndPhone(chunkIds);
                    if (Array.isArray(pairs)) {
                        pairs.forEach((pair, pIdx) => {
                            const targetP = participants[chunkIdxs[pIdx]];
                            if (!targetP || !pair) return;
                            if (!targetP.phone && pair.pn) {
                                const digits = normalizePhoneDigits(String(pair.pn).replace(/@.+$/, ''));
                                if (digits) targetP.phone = digits;
                            }
                            if (!targetP.cleanLid?.serialized && pair.lid) {
                                targetP.lid = pair.lid;
                                targetP.cleanLid = normalizeLidValue(pair.lid);
                            }
                        });
                    }
                } catch (_) {}
            }
        }

        const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

        if (Array.isArray(absentList) && absentList.length > 0) {
            // Batch-resolve LIDs for absent phone numbers in case group is LID-addressed
            const liveLidByPhone = new Map();
            if (isLidGroup && typeof wwebClient.getContactLidAndPhone === 'function') {
                const jidsToLookup = absentList
                    .map(it => normalizePhoneDigits(it.phone))
                    .filter(Boolean)
                    .map(d => `${d}@c.us`);
                for (let s = 0; s < jidsToLookup.length; s += 15) {
                    const chunk = jidsToLookup.slice(s, s + 15);
                    try {
                        const pairs = await wwebClient.getContactLidAndPhone(chunk);
                        if (Array.isArray(pairs)) {
                            pairs.forEach((pair, idx) => {
                                const d = chunk[idx].replace(/@c\.us$/, '');
                                if (pair && pair.lid) {
                                    liveLidByPhone.set(d, normalizeLidValue(pair.lid).serialized);
                                }
                            });
                        }
                    } catch (_) {}
                }
            }

            for (const item of absentList) {
                const rawPhone = String(item.phone || '').trim();
                const intlPhone = normalizePhoneDigits(rawPhone);
                const itemLid = normalizeLidValue(item.waLid);
                const itemUname = normalizeUsername(item.waUsername);
                const itemDisp = normalizeDisplayNameForMatch(item.waDisplayName || item.name);

                // Match against group participants by Phone -> WA_LID -> WA_Username -> Display Name
                let matched = participants.find(p => {
                    if (intlPhone && p.phone) {
                        if (p.phone === intlPhone) return true;
                        if (p.phone.length >= 10 && intlPhone.length >= 10 && p.phone.slice(-10) === intlPhone.slice(-10)) {
                            if (p.phone.startsWith('20') && intlPhone.startsWith('20')) return true;
                        }
                    }
                    return false;
                });

                if (!matched && itemLid.serialized) {
                    matched = participants.find(p =>
                        (p.cleanLid?.serialized && p.cleanLid.serialized === itemLid.serialized) ||
                        (p.cleanLid?.user && p.cleanLid.user === itemLid.user)
                    );
                }

                if (!matched && itemUname) {
                    matched = participants.find(p => p.cleanUsername && p.cleanUsername === itemUname);
                }

                if (!matched && itemDisp && itemDisp.length >= 4) {
                    const dispMatches = participants.filter(p => !p.isMe && normalizeDisplayNameForMatch(p.displayName) === itemDisp);
                    if (dispMatches.length === 1) matched = dispMatches[0];
                }

                let targetMentionJid = '';
                if (matched) {
                    if (isLidGroup || String(matched.rawId || '').endsWith('@lid')) {
                        targetMentionJid = matched.cleanLid?.serialized || (String(matched.rawId || '').endsWith('@lid') ? matched.rawId : '') || liveLidByPhone.get(intlPhone) || (matched.phone ? `${matched.phone}@c.us` : matched.rawId);
                    } else {
                        targetMentionJid = matched.phone ? `${matched.phone}@c.us` : (matched.rawId || '');
                    }
                } else if (intlPhone) {
                    targetMentionJid = (isLidGroup && (itemLid.serialized || liveLidByPhone.get(intlPhone)))
                        ? (itemLid.serialized || liveLidByPhone.get(intlPhone))
                        : `${intlPhone}@c.us`;
                } else if (itemLid.serialized) {
                    targetMentionJid = itemLid.serialized;
                }

                if (!targetMentionJid) continue;

                const mentionUserPart = targetMentionJid.split('@')[0];
                if (!seenMentionJids.has(targetMentionJid)) {
                    seenMentionJids.add(targetMentionJid);
                    mentionJids.push(targetMentionJid);
                }

                // Rewrite @<phone> (or @<name>) in the message text to @<mentionUserPart> so WhatsApp binds the mention tag in LID-mode groups
                const tokensToReplace = new Set();
                if (intlPhone) tokensToReplace.add(intlPhone);
                if (rawPhone) {
                    tokensToReplace.add(rawPhone.replace(/^@+/, ''));
                    const rawDigits = rawPhone.replace(/\D/g, '');
                    if (rawDigits) tokensToReplace.add(rawDigits);
                }
                for (const tok of tokensToReplace) {
                    if (!tok || tok === mentionUserPart) continue;
                    const re = new RegExp(`@${escapeRegex(tok)}(?![0-9])`, 'g');
                    finalMessage = finalMessage.replace(re, `@${mentionUserPart}`);
                }
                if (item.name && finalMessage.includes(`@${item.name}`)) {
                    const reName = new RegExp(`@${escapeRegex(item.name)}`, 'g');
                    finalMessage = finalMessage.replace(reName, `@${mentionUserPart}`);
                }
            }
        }

        const options = mentionJids.length > 0 ? { mentions: mentionJids } : {};
        console.log(`[Absent Mention] Dispatching to group ${groupJid} (LID mode: ${isLidGroup}) with ${mentionJids.length} string JID mentions...`);
        await wwebClient.sendMessage(groupJid, finalMessage, options);
        console.log(`[Absent Mention] Successfully sent attendance mention report to group ${groupJid}`);
        res.json({ success: true, count: mentionJids.length, message: 'Mention message sent to WhatsApp group successfully!' });
    } catch (err) {
        console.error('Failed to send group mention:', err.message);
        res.status(500).json({ error: 'Failed to send group mention: ' + err.message });
    }
});

// State for Private Absent Sending
let isPrivateAbsentJobRunning = false;
let cancelPrivateAbsent = false;

// REST Endpoint: Cancel Private Messages to Absent List
app.post('/api/cancel-private-absent', (req, res) => {
    cancelPrivateAbsent = true;
    res.json({ success: true, message: 'Private messaging cancellation requested.' });
});

// REST Endpoint: Send Private Messages to Absent List (with delay)
app.post('/api/send-private-absent', async (req, res) => {
    const { absentList, messageTemplate, minDelaySec, maxDelaySec, spreadsheetId } = req.body;
    if (!absentList || !Array.isArray(absentList) || absentList.length === 0) {
        return res.status(400).json({ error: 'absentList is required and must be a non-empty array.' });
    }
    if (!messageTemplate) {
        return res.status(400).json({ error: 'messageTemplate is required.' });
    }
    if (wwebStatus !== 'ready') {
        return res.status(400).json({ error: 'WhatsApp client is not connected. Scan QR code first.' });
    }
    if (isPrivateAbsentJobRunning) {
        return res.status(400).json({ error: 'Another private messaging batch is already in progress.' });
    }

    const effSheetId = resolveEffectiveSpreadsheetId(spreadsheetId);
    if (effSheetId) activePrimarySpreadsheetId = effSheetId;

    const minD = Math.max(3, Number(minDelaySec) || 8);
    const maxD = Math.max(minD, Number(maxDelaySec) || 16);

    isPrivateAbsentJobRunning = true;
    cancelPrivateAbsent = false;

    // Run in background — respond immediately so UI doesn't hang
    res.json({ success: true, message: `Private messaging started for ${absentList.length} absent members. Check the system log for live progress.` });

    // Background async loop
    (async () => {
        let sent = 0, failed = 0;
        try {
            for (let i = 0; i < absentList.length; i++) {
                if (cancelPrivateAbsent) {
                    console.log('[Private Absent] Cancelled by user.');
                    io.emit('private-absent-progress', { index: i, total: absentList.length, status: 'cancelled', sent, failed });
                    break;
                }

                const person = absentList[i];
                const wwebJid = normalizePhoneNumber(person.phone);
                if (!wwebJid) {
                    console.log(`[Private Absent] Skipping ${person.name}: invalid phone.`);
                    io.emit('private-absent-progress', { index: i, total: absentList.length, name: person.name, status: 'skipped', sent, failed });
                    continue;
                }

                // Personalize message
                let msg = parseSpintax(messageTemplate);
                msg = msg.replace(/{name}/gi, person.name || 'Student');
                msg = msg.replace(/{phone}/gi, person.phone || '');
                msg = msg.replace(/{date}/gi, new Date().toLocaleDateString('en-US'));
                msg = msg.replace(/{time}/gi, new Date().toLocaleTimeString('en-US'));

                try {
                    // Check registration
                    let isReg = true;
                    try {
                        if (typeof wwebClient.isRegisteredUser === 'function') {
                            isReg = await wwebClient.isRegisteredUser(wwebJid);
                        }
                    } catch (_) {}

                    if (!isReg) {
                        console.log(`[Private Absent] ${person.name}: No WhatsApp account.`);
                        failed++;
                        io.emit('private-absent-progress', { index: i, total: absentList.length, name: person.name, status: 'no_whatsapp', sent, failed });
                    } else {
                        await wwebClient.sendMessage(wwebJid, msg);
                        sent++;

                        let waMeta = { username: '', lid: '', displayName: '' };
                        try {
                            waMeta = await getWhatsAppUserMetadata(wwebJid);
                            if (effSheetId) {
                                await updateContactTrackingInSheet({
                                    spreadsheetId: effSheetId,
                                    phone: person.phone,
                                    sheetRowIndex: person.sheetRowIndex,
                                    fields: {
                                        WA_Username: waMeta.username || '',
                                        WA_LID: waMeta.lid || '',
                                        WA_Display_Name: waMeta.displayName || ''
                                    }
                                });
                            }
                        } catch (trackErr) {
                            console.log('[Private Absent Sheet Tracking Warning]', trackErr.message);
                        }

                        console.log(`[Private Absent] ✅ Sent to ${person.name} (${person.phone})`);
                        io.emit('private-absent-progress', {
                            index: i,
                            total: absentList.length,
                            name: person.name,
                            phone: person.phone,
                            sheetRowIndex: person.sheetRowIndex,
                            status: 'sent',
                            sent,
                            failed,
                            meta: waMeta
                        });
                    }
                } catch (err) {
                    failed++;
                    console.error(`[Private Absent] ❌ Failed ${person.name}: ${err.message}`);
                    io.emit('private-absent-progress', { index: i, total: absentList.length, name: person.name, status: 'failed', error: err.message, sent, failed });
                }

                // Delay between messages (skip after last)
                if (i < absentList.length - 1 && !cancelPrivateAbsent) {
                    const delaySec = Math.floor(Math.random() * (maxD - minD + 1)) + minD;
                    console.log(`[Private Absent] Waiting ${delaySec}s before next message...`);
                    io.emit('private-absent-progress', { index: i, total: absentList.length, name: person.name, status: 'delay', delaySec, sent, failed });
                    for (let d = 0; d < delaySec; d++) {
                        if (cancelPrivateAbsent) break;
                        await new Promise(resolve => setTimeout(resolve, 1000));
                    }
                }
            }
        } finally {
            isPrivateAbsentJobRunning = false;
        }

        if (!cancelPrivateAbsent) {
            console.log(`[Private Absent] Done. Sent: ${sent}, Failed: ${failed}`);
            io.emit('private-absent-progress', { index: absentList.length, total: absentList.length, status: 'complete', sent, failed });
        }
    })();
});

// REST Endpoint: Batch Update Attendance to Google Sheet
app.post('/api/batch-update-attendance', async (req, res) => {
    const { spreadsheetId, updates } = req.body;
    if (!spreadsheetId || !Array.isArray(updates) || updates.length === 0) {
        return res.status(400).json({ error: 'spreadsheetId and updates array are required.' });
    }
    const cleanId = extractSpreadsheetId(spreadsheetId);
    if (cleanId) activePrimarySpreadsheetId = cleanId;

    try {
        const sheets = getSheetsClient();
        let sheetTitle = '';
        try {
            const meta = await sheets.spreadsheets.get({ spreadsheetId });
            if (meta.data && meta.data.sheets && meta.data.sheets.length > 0) {
                sheetTitle = meta.data.sheets[0].properties.title;
            }
        } catch (mErr) {
            console.log('Sheet title fetch fallback:', mErr.message);
        }

        const data = updates.map(u => {
            const r = parseInt(u.sheetRowIndex, 10);
            const range = sheetTitle ? `'${sheetTitle}'!C${r}` : `C${r}`;
            return {
                range,
                values: [[u.status || 'Attending']]
            };
        });

        await sheets.spreadsheets.values.batchUpdate({
            spreadsheetId,
            requestBody: {
                valueInputOption: 'USER_ENTERED',
                data
            }
        });

        res.json({ success: true, count: updates.length });
    } catch (err) {
        console.error('Batch attendance update error:', err.message);
        res.json({ success: true, warning: 'Updated locally. Sheet error: ' + err.message });
    }
});

// REST Endpoint: Logout / Reset WhatsApp Session
app.post('/api/logout-whatsapp', async (req, res) => {
    try {
        wwebStatus = 'disconnected';
        io.emit('whatsapp-status', { status: 'disconnected', reason: 'User requested session logout' });
        
        try {
            await wwebClient.logout();
        } catch (e) {
            console.log('Client logout warning:', e.message);
        }

        console.log('Resetting WhatsApp client session...');
        wwebStatus = 'connecting';
        io.emit('whatsapp-status', { status: 'connecting' });
        
        setTimeout(() => {
            wwebClient.initialize().catch(err => {
                console.error('Failed to re-initialize WhatsApp client:', err);
                wwebStatus = 'disconnected';
                io.emit('whatsapp-status', { status: 'disconnected', error: err.message });
            });
        }, 2000);

        res.json({ success: true, message: 'WhatsApp session reset initialized. New QR code incoming...' });
    } catch (err) {
        res.status(500).json({ error: err.message || 'Failed to logout WhatsApp session.' });
    }
});

// REST Endpoints
app.get('/api/status', (req, res) => {
    res.json({ whatsapp: wwebStatus, job: currentJob });
});

// REST Endpoint: Get User's Joined WhatsApp Groups
app.get('/api/groups', async (req, res) => {
    if (wwebStatus !== 'ready') {
        return res.status(400).json({ error: 'WhatsApp client is not connected.' });
    }

    try {
        const chats = await wwebClient.getChats();
        const groups = chats
            .filter(chat => chat.isGroup)
            .map(group => ({
                id: group.id._serialized,
                name: group.name
            }));

        res.json({ success: true, groups });
    } catch (err) {
        res.status(500).json({ error: 'Failed to fetch WhatsApp groups: ' + err.message });
    }
});

// REST Endpoint: Preview Sheet
app.post('/api/preview-sheet', async (req, res) => {
    const { spreadsheetId, range } = req.body;
    if (!spreadsheetId) {
        return res.status(400).json({ error: 'Spreadsheet URL or ID is required.' });
    }

    try {
        const cleanId = extractSpreadsheetId(spreadsheetId);
        if (cleanId) activePrimarySpreadsheetId = cleanId;

        const trimmedRange = (range || '').trim().toUpperCase();
        const isDefaultSimpleRange = !trimmedRange || trimmedRange === 'A:D' || trimmedRange === 'A:G' || trimmedRange === 'A:Z';
        const effectiveRange = isDefaultSimpleRange ? '' : range;
        const saCtx = await readSheetRowsPreferServiceAccount(cleanId);
        const rows = (saCtx && saCtx.rows && saCtx.rows.length > 0 && isDefaultSimpleRange)
            ? saCtx.rows
            : await fetchRowsAnyWay(cleanId, effectiveRange);
        if (!rows || rows.length === 0) {
            return res.json({ records: [] });
        }

        const { startIdx, nameColIdx, phoneColIdx, headerMap } = detectSheetColumnsFromRows(rows);
        const trackingColSet = new Set([
            headerMap['wa_username'],
            headerMap['wa_lid'],
            headerMap['wa_display_name'],
            headerMap['dm_last_sent_at'],
            headerMap['invite_sent'],
            headerMap['invite_sent_at']
        ].filter(idx => idx !== undefined));

        const records = [];
        const seenPhones = new Set();
        const seenNames = new Set();

        for (let i = startIdx; i < rows.length; i++) {
            const row = rows[i];
            if (!row || row.length === 0) continue;

            let name = '';
            let phone = '';
            let isGroup = false;

            const col0Val = row[0] ? String(row[0]).trim() : '';
            const col1Val = row[1] ? String(row[1]).trim() : '';
            const hasPrimaryPhone = normalizePhoneDigits(col0Val).length >= 8 || normalizePhoneDigits(col1Val).length >= 8;
            const scanLimit = hasPrimaryPhone ? 2 : Math.min(row.length, 7);

            // 1. Scan primary columns (skipping tracking metadata columns) for WhatsApp group link
            for (let c = 0; c < scanLimit; c++) {
                if (trackingColSet.has(c)) continue;
                const cellVal = row[c] ? String(row[c]).trim() : '';
                if (isGroupTarget(cellVal)) {
                    phone = cellVal;
                    isGroup = true;
                    for (let n = 0; n < Math.min(row.length, 7); n++) {
                        if (n !== c && !trackingColSet.has(n) && row[n]) {
                            const possibleName = String(row[n]).trim();
                            if (possibleName && !isGroupTarget(possibleName) && possibleName !== 'Attending' && possibleName !== 'Pending' && possibleName !== 'No Response' && possibleName !== 'Issue') {
                                name = possibleName;
                                break;
                            }
                        }
                    }
                    break;
                }
            }

            // 2. If no group link found in primary cells, use column indices
            if (!phone) {
                let colA = row[0] ? String(row[0]).trim() : '';
                let colB = row[1] ? String(row[1]).trim() : '';

                if (!colA && !colB) continue;

                name = row[nameColIdx] ? String(row[nameColIdx]).trim() : 'Customer';
                phone = row[phoneColIdx] ? String(row[phoneColIdx]).trim() : '';

                if (!phone && isGroupTarget(name)) {
                    phone = name;
                    name = 'WhatsApp Group';
                    isGroup = true;
                }
            }

            if (!phone) continue;

            if (isGroup || isGroupTarget(phone)) {
                isGroup = true;
                if (!name || name === 'Customer') {
                    name = 'WhatsApp Group';
                }
            }

            let rowStatus = 'Pending';
            const wwebJid = isGroup ? phone : normalizePhoneNumber(phone);
            const normName = name.toLowerCase();

            if (!wwebJid) {
                rowStatus = isGroup ? 'Invalid Group Link' : 'Invalid Phone';
            } else if (seenPhones.has(wwebJid)) {
                rowStatus = isGroup ? 'Skipped (Duplicate Group)' : 'Skipped (Duplicate Phone)';
            } else if (seenNames.has(normName) && normName !== 'customer' && normName !== 'dear customer' && normName !== 'whatsapp group') {
                rowStatus = 'Skipped (Duplicate Name)';
            } else {
                seenPhones.add(wwebJid);
                if (normName) seenNames.add(normName);
            }

            const rawStatus = row[2] ? String(row[2]).trim() : '';
            const rawComment = row[3] ? String(row[3]).trim() : '';

            const getTrackingVal = (colKey) => {
                const idx = headerMap[colKey];
                return (idx !== undefined && row[idx] !== undefined) ? String(row[idx]).trim() : '';
            };

            records.push({
                name,
                phone,
                isGroup,
                status: rowStatus,
                sheetStatus: rawStatus || 'Attending',
                comment: rawComment || '',
                sheetRowIndex: i + 1,
                waUsername: getTrackingVal('wa_username'),
                waLid: getTrackingVal('wa_lid'),
                waDisplayName: getTrackingVal('wa_display_name'),
                inviteSent: getTrackingVal('invite_sent'),
                inviteSentAt: getTrackingVal('invite_sent_at')
            });
        }

        res.json({ records, spreadsheetId: cleanId });
    } catch (error) {
        console.error('Error fetching sheets data:', error);
        res.status(500).json({ error: error.message || 'Failed to parse Google Sheet.' });
    }
});

// REST Endpoint: Send Custom List (Excel upload / Manual text / Sliced range)
app.post('/api/send-custom-list', async (req, res) => {
    const { 
        records, 
        messageTemplate, 
        messageTemplates, 
        rotationMode, 
        safetyDelaySec, 
        minDelaySec, 
        maxDelaySec, 
        delayMode, 
        pauseAfterCount, 
        pauseDurationSec, 
        useJitter,
        groupName,
        spreadsheetId
    } = req.body;

    if (!records || !records.length) {
        return res.status(400).json({ error: 'Contact list is required.' });
    }

    // Process templates (Both single and multiple rotation)
    let processedTemplates = [];
    if (Array.isArray(messageTemplates) && messageTemplates.length > 0) {
        processedTemplates = messageTemplates.map(t => String(t || '').trim()).filter(t => t.length > 0);
    }
    const singleTemplate = String(messageTemplate || '').trim();

    if (processedTemplates.length === 0 && !singleTemplate) {
        return res.status(400).json({ error: 'Message template is required.' });
    }

    const isRotating = Boolean(rotationMode && processedTemplates.length > 0);
    const activeTemplates = isRotating ? processedTemplates : [singleTemplate || processedTemplates[0] || ''];

    if (wwebStatus !== 'ready') {
        return res.status(400).json({ error: 'WhatsApp client is not connected. Scan QR code first.' });
    }

    if (currentJob.isRunning) {
        return res.status(400).json({ error: 'A batch sending job is already active.' });
    }

    const list = [];
    const seenPhones = new Set();
    const seenNames = new Set();
    let assignIdx = 0;
    const resolvedGroupName = groupName ? String(groupName).trim() : 'Default Group';

    records.forEach((rec) => {
        const name = rec.name ? String(rec.name).trim() : 'Customer';
        const phone = rec.phone ? String(rec.phone).trim() : '';
        if (!phone) return;

        const isGroup = isGroupTarget(phone) || Boolean(rec.isGroup);
        const wwebJid = isGroup ? phone : normalizePhoneNumber(phone);
        const normName = name.toLowerCase();
        let status = 'Pending';

        if (!wwebJid) {
            status = isGroup ? 'Failed (Invalid Group Link)' : 'Failed (Invalid Phone)';
        } else if (seenPhones.has(wwebJid)) {
            status = isGroup ? 'Skipped (Duplicate Group)' : 'Skipped (Duplicate Phone)';
        } else if (seenNames.has(normName) && normName !== 'customer' && normName !== 'dear customer' && normName !== 'whatsapp group') {
            status = 'Skipped (Duplicate Name)';
        } else {
            seenPhones.add(wwebJid);
            if (normName) seenNames.add(normName);
        }

        let templateNum = 1;
        if (isRotating && !status.startsWith('Skipped')) {
            templateNum = (assignIdx % activeTemplates.length) + 1;
            assignIdx++;
        }

        list.push({
            name,
            phone,
            isGroup,
            status,
            templateNum,
            groupName: rec.groupName ? String(rec.groupName).trim() : resolvedGroupName,
            sheetStatus: rec.sheetStatus || 'Attending',
            comment: rec.comment || '',
            sheetRowIndex: rec.sheetRowIndex || (list.length + 1)
        });
    });

    currentJob = {
        isRunning: true,
        isPaused: false,
        groupName: resolvedGroupName,
        spreadsheetId: resolveEffectiveSpreadsheetId(spreadsheetId) || 'Custom Batch List',
        range: 'N/A',
        messageTemplate: singleTemplate || activeTemplates[0],
        messageTemplates: activeTemplates,
        rotationMode: isRotating,
        safetyDelaySec: parseInt(safetyDelaySec, 10) || 8,
        minDelaySec: parseInt(minDelaySec, 10) || 8,
        maxDelaySec: parseInt(maxDelaySec, 10) || 16,
        delayMode: delayMode || (minDelaySec && maxDelaySec ? 'random' : 'fixed'),
        pauseAfterCount: parseInt(pauseAfterCount, 10) || 0,
        pauseDurationSec: parseInt(pauseDurationSec, 10) || 0,
        useJitter: useJitter !== undefined ? Boolean(useJitter) : true,
        total: list.length,
        sent: 0,
        failed: list.filter(item => item.status.startsWith('Failed')).length,
        skipped: list.filter(item => item.status.startsWith('Skipped')).length,
        currentIndex: 0,
        list
    };

    runBulkSender();
    io.emit('job-status', { type: 'start', job: currentJob });
    res.json({ success: true, job: currentJob });
});

// ──────────────────────────────────────────────
// Online Sheet — Group Schedule Endpoints
// Columns: A=name  B=link  C=time  D=date (Arabic day name)
// ──────────────────────────────────────────────
const ONLINE_SHEET_ID = process.env.DEFAULT_SPREADSHEET_ID || '';

// Fetch groups from Google Sheet (GET or POST)
async function handleGetOnlineSheetGroups(req, res) {
    try {
        const rawId = req.query.sheetId || req.query.spreadsheetId || req.body?.sheetId || req.body?.spreadsheetId || ONLINE_SHEET_ID;
        const sheetId = extractSpreadsheetId(rawId);
        if (!sheetId) {
            return res.status(400).json({ error: 'Please enter a valid Google Sheet link or ID.' });
        }
        const rows = await fetchRowsAnyWay(sheetId);
        if (!rows || rows.length === 0) return res.json({ success: true, groups: [], sheetId });

        // Detect and skip header row if first cell or second cell looks like a header
        const firstCell = String(rows[0][0] || '').trim().toLowerCase();
        const secondCell = String(rows[0][1] || '').trim().toLowerCase();
        const hasHeader = ['name', 'اسم', 'group name', 'group', 'الاسم', 'اسم الجروب'].includes(firstCell) ||
                          secondCell.includes('link') || secondCell.includes('لينك');
        const startIdx = hasHeader ? 1 : 0;

        const groups = rows.slice(startIdx)
            .filter(row => row && (String(row[0] || '').trim() || String(row[1] || '').trim()))
            .map((row, i) => ({
                id: `row_${startIdx + i + 1}`,
                rowIndex: startIdx + i + 1,
                name: String(row[0] || '').trim() || `Group ${startIdx + i + 1}`,
                link: String(row[1] || '').trim(),
                time: String(row[2] || '').trim(),
                date: String(row[3] || '').trim()  // Arabic day name e.g. الجمعة
            }));

        res.json({ success: true, groups, sheetId, total: groups.length });
    } catch (err) {
        console.error('[Online Sheet] Fetch error:', err.message);
        res.status(500).json({ error: 'Failed to fetch online sheet: ' + err.message });
    }
}

app.get('/api/online-sheet/groups', handleGetOnlineSheetGroups);
app.post('/api/online-sheet/groups', handleGetOnlineSheetGroups);

// POST /api/online-sheet/add  — append a new group row to the sheet (optional)
app.post('/api/online-sheet/add', async (req, res) => {
    const { name, link, time, date } = req.body;
    const rawSheetId = req.body.sheetId || req.body.spreadsheetId || ONLINE_SHEET_ID;
    const sheetId = extractSpreadsheetId(rawSheetId) || ONLINE_SHEET_ID;

    if (!name || !link) {
        return res.status(400).json({ error: 'name and link are required.' });
    }

    try {
        const sheets = getSheetsClient();

        // Get sheet tab title
        let sheetTitle = 'Sheet1';
        try {
            const meta = await sheets.spreadsheets.get({ spreadsheetId: sheetId });
            if (meta.data?.sheets?.[0]?.properties?.title) {
                sheetTitle = meta.data.sheets[0].properties.title;
            }
        } catch (e) {
            console.log('[Online Sheet] Could not get sheet title, using default:', e.message);
        }

        await sheets.spreadsheets.values.append({
            spreadsheetId: sheetId,
            range: `'${sheetTitle}'!A:D`,
            valueInputOption: 'USER_ENTERED',
            requestBody: { values: [[name, link, time || '', date || '']] }
        });

        res.json({ success: true, message: `Group "${name}" added to Online Sheet.` });
    } catch (err) {
        console.error('[Online Sheet] Write error:', err.message);
        res.status(500).json({
            error: 'Cannot write to sheet. Share it with the service account as Editor: ' + err.message
        });
    }
});

// ──────────────────────────────────────────────
// Group Member Checker & Missing Member Inviter
// ──────────────────────────────────────────────
let isCheckerInviteJobRunning = false;
let cancelCheckerInvite = false;

function normalizeGroupTitle(str) {
    if (!str) return '';
    return String(str)
        .replace(/[\u064B-\u0652]/g, '')
        .replace(/[أإآ]/g, 'ا')
        .replace(/ة/g, 'ه')
        .replace(/ى/g, 'ي')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
}

async function safeListJoinedWhatsAppGroups() {
    if (!wwebClient || wwebStatus !== 'ready' || !wwebClient.pupPage) return [];
    return await wwebClient.pupPage.evaluate(() => {
        const list = [];
        try {
            const Collections = window.require('WAWebCollections');
            const { getMaybeMeLidUser, getMaybeMePnUser } = window.require('WAWebUserPrefsMeUser');
            const mePn = getMaybeMePnUser()?.user || '';
            const meLid = getMaybeMeLidUser()?.user || '';
            const chats = Collections.Chat.getModelsArray();

            for (const chat of chats) {
                try {
                    const isGrp = Boolean(chat.isGroup || chat.id?.server === 'g.us' || chat.groupMetadata);
                    if (!isGrp || !chat.id) continue;

                    const gm = chat.groupMetadata;
                    let participants = [];
                    if (gm?.participants) {
                        if (typeof gm.participants.getModelsArray === 'function') {
                            participants = gm.participants.getModelsArray();
                        } else if (Array.isArray(gm.participants._models)) {
                            participants = gm.participants._models;
                        }
                    }

                    let isAdmin = false;
                    try {
                        if (gm && typeof gm.iAmAdmin === 'function') {
                            isAdmin = Boolean(gm.iAmAdmin());
                        }
                    } catch (_) {}

                    if (!isAdmin && participants.length > 0) {
                        isAdmin = participants.some(p => {
                            const u = p?.id?.user || '';
                            return (u === mePn || u === meLid) && Boolean(p.isAdmin || p.isSuperAdmin);
                        });
                    }

                    list.push({
                        id: chat.id._serialized,
                        name: chat.formattedTitle || chat.name || gm?.subject || chat.id.user || 'Unnamed Group',
                        participantCount: participants.length || 0,
                        isAdmin,
                        inviteCode: gm?.inviteCode || ''
                    });
                } catch (_) {}
            }
        } catch (err) {
            console.error('[safeListJoinedWhatsAppGroups]', err);
        }
        return list;
    });
}

function extractInviteCodeFromLink(link) {
    if (!link) return '';
    const str = String(link).trim();
    const match = str.match(/chat\.whatsapp\.com\/([a-zA-Z0-9_-]+)/);
    return match ? match[1] : '';
}

async function resolveGroupAndFetchMembers({ jid, link, name }) {
    if (!wwebClient || wwebStatus !== 'ready' || !wwebClient.pupPage) {
        throw new Error('WhatsApp client is not connected.');
    }

    let targetJid = (jid && String(jid).trim().endsWith('@g.us')) ? String(jid).trim() : '';
    const inviteCode = extractInviteCodeFromLink(link);

    // 1. Try resolving invite link via getInviteInfo or joined groups
    if (!targetJid && inviteCode) {
        if (typeof wwebClient.getInviteInfo === 'function') {
            try {
                const info = await wwebClient.getInviteInfo(inviteCode);
                if (info) {
                    if (typeof info === 'string' && info.includes('@g.us')) targetJid = info;
                    else if (typeof info.id === 'string' && info.id.includes('@g.us')) targetJid = info.id;
                    else if (info.id?._serialized) targetJid = info.id._serialized;
                    else if (info.id?.user) targetJid = `${info.id.user}@g.us`;
                    else if (info.gid?._serialized) targetJid = info.gid._serialized;
                    else if (info.gid?.user) targetJid = `${info.gid.user}@g.us`;
                }
            } catch (e) {
                console.log('[Checker] getInviteInfo warning:', e.message);
            }
        }

        // Check joined groups by cached inviteCode or live fetchMexGroupInviteCode (for admin groups)
        if (!targetJid) {
            targetJid = await wwebClient.pupPage.evaluate(async (codeToMatch) => {
                try {
                    const Collections = window.require('WAWebCollections');
                    const chats = Collections.Chat.getModelsArray();
                    let InviteJob = null;
                    try { InviteJob = window.require('WAWebMexFetchGroupInviteCodeJob'); } catch (_) {}

                    for (const chat of chats) {
                        const isGrp = Boolean(chat.isGroup || chat.id?.server === 'g.us' || chat.groupMetadata);
                        if (!isGrp || !chat.id) continue;
                        if (chat.groupMetadata?.inviteCode === codeToMatch) {
                            return chat.id._serialized;
                        }
                    }

                    if (InviteJob && typeof InviteJob.fetchMexGroupInviteCode === 'function') {
                        for (const chat of chats) {
                            const isGrp = Boolean(chat.isGroup || chat.id?.server === 'g.us' || chat.groupMetadata);
                            if (!isGrp || !chat.id) continue;
                            try {
                                const isAdm = typeof chat.groupMetadata?.iAmAdmin === 'function' ? chat.groupMetadata.iAmAdmin() : false;
                                if (!isAdm) continue;
                                const res = await InviteJob.fetchMexGroupInviteCode(chat.id._serialized);
                                const fetchedCode = res?.code || res;
                                if (fetchedCode === codeToMatch) {
                                    return chat.id._serialized;
                                }
                            } catch (_) {}
                        }
                    }
                } catch (_) {}
                return '';
            }, inviteCode);
        }
    }

    // 2. Fallback: match by normalized group name among joined WhatsApp groups
    if (!targetJid && name) {
        const joined = await safeListJoinedWhatsAppGroups();
        const targetNorm = normalizeGroupTitle(name);
        if (targetNorm) {
            const exact = joined.find(g => normalizeGroupTitle(g.name) === targetNorm);
            if (exact) {
                targetJid = exact.id;
            } else {
                const partialMatches = joined.filter(g => {
                    const gn = normalizeGroupTitle(g.name);
                    return gn && (gn.includes(targetNorm) || targetNorm.includes(gn));
                });
                if (partialMatches.length === 1) {
                    targetJid = partialMatches[0].id;
                }
            }
        }
    }

    if (!targetJid) {
        throw new Error('Could not find this WhatsApp group on your connected account. Make sure this WhatsApp account is a member of the group.');
    }

    // 3. Refresh group metadata and extract full participants + admin/invite info
    const groupData = await wwebClient.pupPage.evaluate(async (groupId) => {
        const WidFactory = window.require('WAWebWidFactory');
        const Collections = window.require('WAWebCollections');
        const { getMaybeMeLidUser, getMaybeMePnUser } = window.require('WAWebUserPrefsMeUser');
        const mePn = getMaybeMePnUser()?._serialized || '';
        const meLid = getMaybeMeLidUser()?._serialized || '';
        const mePnUser = getMaybeMePnUser()?.user || '';
        const meLidUser = getMaybeMeLidUser()?.user || '';

        let ApiContact = null;
        let ContactGetters = null;
        let LidMigration = null;
        try { ApiContact = window.require('WAWebApiContact'); } catch (_) {}
        try { ContactGetters = window.require('WAWebContactGetters'); } catch (_) {}
        try { LidMigration = window.require('WAWebLidMigrationUtils'); } catch (_) {}

        const groupWid = WidFactory.createWid(groupId);
        try {
            const GroupQueryJob = window.require('WAWebGroupQueryJob');
            if (GroupQueryJob && typeof GroupQueryJob.queryAndUpdateGroupMetadataById === 'function') {
                await GroupQueryJob.queryAndUpdateGroupMetadataById({ id: groupId }).catch(() => {});
            }
        } catch (_) {}
        try {
            const gmCol = Collections.GroupMetadata || Collections.WAWebGroupMetadataCollection;
            if (gmCol && typeof gmCol.update === 'function') {
                await gmCol.update(groupWid).catch(() => {});
            }
        } catch (_) {}

        let chat = Collections.Chat.get(groupWid);
        if (!chat && typeof Collections.Chat.find === 'function') {
            chat = await Collections.Chat.find(groupWid).catch(() => null);
        }
        if (!chat || !chat.groupMetadata) {
            return { error: 'Group chat was not found in your WhatsApp account. Please join the group first.' };
        }

        const gm = chat.groupMetadata;
        const groupName = chat.formattedTitle || chat.name || gm.subject || groupId;

        let rawParticipants = [];
        if (gm.participants) {
            if (typeof gm.participants.getModelsArray === 'function') {
                rawParticipants = gm.participants.getModelsArray();
            } else if (typeof gm.participants.serialize === 'function') {
                rawParticipants = gm.participants.serialize();
            } else if (Array.isArray(gm.participants._models)) {
                rawParticipants = gm.participants._models;
            }
        }

        let isAdmin = false;
        try {
            if (typeof gm.iAmAdmin === 'function') isAdmin = Boolean(gm.iAmAdmin());
        } catch (_) {}

        let inviteCode = gm.inviteCode || '';
        if (isAdmin && !inviteCode) {
            try {
                const res = await window.require('WAWebMexFetchGroupInviteCodeJob').fetchMexGroupInviteCode(groupId);
                inviteCode = (res?.code || res || '');
            } catch (_) {}
        }

        const participants = [];
        const ContactCol = Collections.Contact;

        for (const p of rawParticipants) {
            try {
                const pWidObj = p.id?._serialized ? p.id : (p.id ? WidFactory.createWid(p.id) : null);
                if (!pWidObj) continue;

                const rawId = pWidObj._serialized;
                const pUser = pWidObj.user || '';
                const isLidWid = pWidObj.server === 'lid';

                let lidWid = isLidWid ? pWidObj : null;
                let phoneWid = !isLidWid ? pWidObj : null;

                if (!lidWid && p.lid) {
                    try {
                        const lCand = p.lid._serialized ? p.lid : WidFactory.createWid(p.lid);
                        if (lCand) lidWid = lCand;
                    } catch (_) {}
                }
                if (!lidWid && ApiContact && typeof ApiContact.getCurrentLid === 'function') {
                    try { lidWid = ApiContact.getCurrentLid(pWidObj); } catch (_) {}
                }
                if (!lidWid && LidMigration && typeof LidMigration.toLid === 'function') {
                    try {
                        const lCand = LidMigration.toLid(pWidObj);
                        if (lCand) lidWid = lCand;
                    } catch (_) {}
                }
                if (p.phoneNumber) {
                    try {
                        const pnCandidate = p.phoneNumber._serialized ? p.phoneNumber : WidFactory.createWid(p.phoneNumber);
                        if (pnCandidate && pnCandidate.server !== 'lid') phoneWid = pnCandidate;
                    } catch (_) {}
                }
                if (!phoneWid && isLidWid && ApiContact && typeof ApiContact.getPhoneNumber === 'function') {
                    try {
                        const pnCandidate = ApiContact.getPhoneNumber(pWidObj);
                        if (pnCandidate && pnCandidate.server !== 'lid') phoneWid = pnCandidate;
                    } catch (_) {}
                }
                if (!phoneWid && isLidWid && LidMigration && typeof LidMigration.toPn === 'function') {
                    try {
                        const pnCandidate = LidMigration.toPn(pWidObj);
                        if (pnCandidate && pnCandidate.server !== 'lid') phoneWid = pnCandidate;
                    } catch (_) {}
                }

                let phoneRaw = (phoneWid && phoneWid.server !== 'lid') ? (phoneWid.user || '') : '';
                let username = '';
                let displayName = '';
                let savedName = '';
                const isPlaceholderName = (v) => {
                    const s = String(v || '').trim().toLowerCase();
                    return !s || s === 'unknown user' || s === 'unknown' || s === '~' || /^\+?\d[\d\s-]+$/.test(s);
                };
                const rawParticipantName = String(p.pushname || p.displayName || p.name || '').trim();
                if (!isPlaceholderName(rawParticipantName)) displayName = rawParticipantName;

                let isMe = Boolean(
                    rawId === mePn || rawId === meLid ||
                    (pUser && (pUser === mePnUser || pUser === meLidUser)) ||
                    (phoneRaw && mePnUser && phoneRaw === mePnUser) ||
                    (lidWid?.user && meLidUser && lidWid.user === meLidUser)
                );

                const contactWids = [phoneWid, pWidObj, lidWid].filter(Boolean);
                if (ApiContact && typeof ApiContact.getAlternateUserWid === 'function') {
                    try {
                        const alt = ApiContact.getAlternateUserWid(pWidObj);
                        if (alt) contactWids.push(alt);
                    } catch (_) {}
                }

                for (const cw of contactWids) {
                    let c = ContactCol.get(cw);
                    if (!c && typeof ContactCol.find === 'function') {
                        c = await ContactCol.find(cw).catch(() => null);
                    }
                    if (!c) continue;
                    try {
                        if (c.isMe || (ContactGetters && typeof ContactGetters.getIsMe === 'function' && ContactGetters.getIsMe(c))) {
                            isMe = true;
                        }
                    } catch (_) {}
                    if (!phoneRaw && c.phoneNumber && c.phoneNumber.server !== 'lid') {
                        phoneRaw = c.phoneNumber.user || '';
                    }
                    if (!lidWid && c.id && c.id.server === 'lid') {
                        lidWid = c.id;
                    }
                    try {
                        if (!username) {
                            const u = (ContactGetters && typeof ContactGetters.getUsername === 'function' ? ContactGetters.getUsername(c) : '') ||
                                      c.username || c.__x_username || (typeof c.serialize === 'function' ? c.serialize().username : '') || '';
                            if (u) username = String(u).replace(/^@+/, '').trim();
                        }
                    } catch (_) {}
                    try {
                        if (!savedName) {
                            const sn = (ContactGetters && typeof ContactGetters.getName === 'function' ? ContactGetters.getName(c) : '') ||
                                       c.name ||
                                       (ContactGetters && typeof ContactGetters.getShortName === 'function' ? ContactGetters.getShortName(c) : '') ||
                                       c.shortName || '';
                            if (!isPlaceholderName(sn)) savedName = String(sn).trim();
                        }
                    } catch (_) {}
                    try {
                        if (!displayName) {
                            const dn = (ContactGetters && typeof ContactGetters.getPushname === 'function' ? ContactGetters.getPushname(c) : '') ||
                                       (ContactGetters && typeof ContactGetters.getVerifiedName === 'function' ? ContactGetters.getVerifiedName(c) : '') ||
                                       c.pushname || c.verifiedName || c.formattedName || '';
                            if (!isPlaceholderName(dn)) displayName = String(dn).trim();
                        }
                    } catch (_) {}
                }

                if (!displayName && savedName) displayName = savedName;

                const pIsAdmin = Boolean(p.isAdmin || p.isSuperAdmin);
                if (isMe && pIsAdmin) isAdmin = true;

                participants.push({
                    rawId,
                    lid: lidWid?._serialized || '',
                    phoneRaw,
                    username,
                    savedName,
                    displayName,
                    isAdmin: pIsAdmin,
                    isMe
                });
            } catch (_) {}
        }

        return {
            jid: chat.id._serialized,
            name: groupName,
            memberCount: participants.length,
            isAdmin,
            isLidAddressingMode: Boolean(gm.isLidAddressingMode),
            inviteCode: typeof inviteCode === 'string' ? inviteCode : '',
            participants
        };
    }, targetJid);

    if (!groupData || groupData.error) {
        throw new Error(groupData?.error || 'Could not retrieve group details.');
    }

    const myPhoneDigits = normalizePhoneDigits(wwebClient.info?.wid?.user || '');
    const participants = (groupData.participants || []).map(p => {
        const normPhone = normalizePhoneDigits(p.phoneRaw);
        const isSelf = Boolean(p.isMe || (myPhoneDigits && normPhone && normPhone === myPhoneDigits));
        return {
            ...p,
            isMe: isSelf,
            phone: normPhone,
            cleanUsername: normalizeUsername(p.username),
            cleanLid: normalizeLidValue(p.lid)
        };
    });

    const finalInviteLink = groupData.inviteCode
        ? `https://chat.whatsapp.com/${groupData.inviteCode}`
        : (link && String(link).includes('chat.whatsapp.com/') ? String(link).trim() : '');

    return {
        jid: groupData.jid,
        name: groupData.name,
        memberCount: participants.length,
        isAdmin: Boolean(groupData.isAdmin),
        isLidAddressingMode: Boolean(groupData.isLidAddressingMode),
        inviteLink: finalInviteLink,
        participants
    };
}

// GET /api/checker/groups — Safe list of joined WhatsApp groups with member counts
app.get('/api/checker/groups', async (req, res) => {
    if (wwebStatus !== 'ready') {
        return res.status(400).json({ error: 'WhatsApp client is not connected.' });
    }
    try {
        const groups = await safeListJoinedWhatsAppGroups();
        res.json({ success: true, groups });
    } catch (err) {
        console.error('[Checker Groups Error]', err.message);
        res.status(500).json({ error: 'Failed to load WhatsApp groups: ' + err.message });
    }
});

// POST /api/checker/group-invite — Resolve a single group's member count, admin status & auto-fetch invite link
app.post('/api/checker/group-invite', async (req, res) => {
    if (wwebStatus !== 'ready') {
        return res.status(400).json({ error: 'WhatsApp client is not connected.' });
    }
    const { jid, link, name } = req.body || {};
    try {
        const group = await resolveGroupAndFetchMembers({ jid, link, name });
        res.json({
            success: true,
            group: {
                jid: group.jid,
                name: group.name,
                memberCount: group.memberCount,
                isAdmin: group.isAdmin,
                inviteLink: group.inviteLink
            }
        });
    } catch (err) {
        res.status(400).json({ error: err.message });
    }
});

// POST /api/checker/check — Check Primary Sheet + optional extra contacts against selected WhatsApp group
app.post('/api/checker/check', async (req, res) => {
    if (wwebStatus !== 'ready') {
        return res.status(400).json({ error: 'WhatsApp client is not connected. Scan QR code first.' });
    }

    const { groupTarget, spreadsheetId, contacts: frontendContacts, extraInput } = req.body || {};
    if (!groupTarget || (!groupTarget.jid && !groupTarget.link && !groupTarget.name)) {
        return res.status(400).json({ error: 'Please select or enter a WhatsApp group to check.' });
    }

    try {
        const group = await resolveGroupAndFetchMembers(groupTarget);
        const effSheetId = resolveEffectiveSpreadsheetId(spreadsheetId);
        if (effSheetId) activePrimarySpreadsheetId = effSheetId;

        // 1. Load contacts from Primary Google Sheet (live read) and/or frontend records
        const checkContacts = [];
        const seenKeys = new Set();

        const buildNormalizedContact = (raw, source = 'sheet') => {
            const rawPhone = String(raw.phone || '').trim();
            const rawName = String(raw.name || '').trim();
            if (isGroupTarget(rawPhone)) return null;

            const normPhone = normalizePhoneDigits(rawPhone);
            const cleanUname = (raw.waUsername && !/\s/.test(String(raw.waUsername).trim()))
                ? normalizeUsername(raw.waUsername)
                : '';
            const lidObj = normalizeLidValue(raw.waLid);
            const normDisp = normalizeDisplayNameForMatch(raw.waDisplayName || rawName);

            // Deduplicate check list cleanly
            const key = normPhone
                ? `p:${normPhone}`
                : (cleanUname
                    ? `u:${cleanUname}`
                    : (lidObj.serialized
                        ? `l:${lidObj.serialized}`
                        : (normDisp ? `n:${normDisp}` : '')));
            if (!key || seenKeys.has(key)) return null;
            seenKeys.add(key);

            return {
                name: rawName || (cleanUname ? `@${cleanUname}` : (normPhone || 'Contact')),
                phone: rawPhone,
                normalizedPhone: normPhone,
                waUsername: cleanUname,
                waLid: lidObj.serialized,
                waDisplayName: String(raw.waDisplayName || '').trim(),
                inviteSent: String(raw.inviteSent || '').trim(),
                inviteSentAt: String(raw.inviteSentAt || '').trim(),
                sheetRowIndex: raw.sheetRowIndex || null,
                source
            };
        };

        // Map frontendContacts by row index / normalized phone for merging local unsynced fields
        const localMergeByPhone = new Map();
        if (Array.isArray(frontendContacts)) {
            for (const fc of frontendContacts) {
                const np = normalizePhoneDigits(fc.phone);
                if (np) localMergeByPhone.set(np, fc);
            }
        }

        if (effSheetId) {
            const sheetCtx = await readSheetRowsPreferServiceAccount(effSheetId);
            const rows = sheetCtx.rows || [];
            if (rows.length > 0) {
                const { startIdx, nameColIdx, phoneColIdx, headerMap } = detectSheetColumnsFromRows(rows);
                const getCol = (row, key) => {
                    const idx = headerMap[key];
                    return (idx !== undefined && row[idx] !== undefined) ? String(row[idx]).trim() : '';
                };

                for (let i = startIdx; i < rows.length; i++) {
                    const row = rows[i];
                    if (!row) continue;
                    const rawName = row[nameColIdx] ? String(row[nameColIdx]).trim() : '';
                    const rawPhone = row[phoneColIdx] ? String(row[phoneColIdx]).trim() : '';
                    if (!rawPhone || isGroupTarget(rawPhone)) continue;

                    const normPhone = normalizePhoneDigits(rawPhone);
                    const localMatch = normPhone ? localMergeByPhone.get(normPhone) : null;

                    const item = buildNormalizedContact({
                        name: rawName || localMatch?.name || 'Customer',
                        phone: rawPhone,
                        waUsername: getCol(row, 'wa_username') || localMatch?.waUsername || '',
                        waLid: getCol(row, 'wa_lid') || localMatch?.waLid || '',
                        waDisplayName: getCol(row, 'wa_display_name') || localMatch?.waDisplayName || '',
                        inviteSent: getCol(row, 'invite_sent') || localMatch?.inviteSent || '',
                        inviteSentAt: getCol(row, 'invite_sent_at') || localMatch?.inviteSentAt || '',
                        sheetRowIndex: i + 1
                    }, 'sheet');
                    if (item) checkContacts.push(item);
                }
            }
        }

        // If sheet wasn't read (e.g., Excel/Paste contacts), load from frontendContacts
        if (checkContacts.length === 0 && Array.isArray(frontendContacts)) {
            for (const fc of frontendContacts) {
                const item = buildNormalizedContact(fc, 'sheet');
                if (item) checkContacts.push(item);
            }
        }

        // 2. Parse optional extra numbers or @usernames (avoid duplicating Sheet contacts or treating names with spaces as usernames)
        if (extraInput && String(extraInput).trim()) {
            const existingNamesSet = new Set();
            checkContacts.forEach(c => {
                const n1 = normalizeDisplayNameForMatch(c.name);
                const n2 = normalizeDisplayNameForMatch(c.waDisplayName);
                if (n1) existingNamesSet.add(n1);
                if (n2) existingNamesSet.add(n2);
            });

            const lines = String(extraInput).split(/\r?\n/);
            for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed) continue;

                const parts = trimmed.split(/[,;\t]/).map(s => s.trim()).filter(Boolean);
                let rawName = '';
                let rawTarget = trimmed;
                if (parts.length >= 2) {
                    const p0Digits = normalizePhoneDigits(parts[0]);
                    const p1Digits = normalizePhoneDigits(parts[1]);
                    if (p1Digits.length >= 7 || (parts[1].startsWith('@') && !/\s/.test(parts[1]))) {
                        rawName = parts[0];
                        rawTarget = parts[1];
                    } else if (p0Digits.length >= 7 || (parts[0].startsWith('@') && !/\s/.test(parts[0]))) {
                        rawTarget = parts[0];
                        rawName = parts[1];
                    }
                }

                const digits = normalizePhoneDigits(rawTarget);
                const noSpaces = !/\s/.test(rawTarget);
                const isExplicitUsername = rawTarget.startsWith('@') && noSpaces && rawTarget.length > 1;
                const isHandleWithoutAt = noSpaces && /^[a-zA-Z0-9._]{3,35}$/.test(rawTarget) && digits.length < 7;
                const isUsernameEntry = isExplicitUsername || isHandleWithoutAt;

                if (digits.length < 7 && !isUsernameEntry) {
                    // Plain name pasted into extra box: if already covered by Primary Sheet, skip duplicating!
                    const normExtraName = normalizeDisplayNameForMatch(rawName || rawTarget);
                    if (!normExtraName || existingNamesSet.has(normExtraName)) continue;

                    const item = buildNormalizedContact({
                        name: rawName || rawTarget,
                        phone: '',
                        waUsername: '',
                        waDisplayName: '',
                        sheetRowIndex: null
                    }, 'extra');
                    if (item) {
                        existingNamesSet.add(normExtraName);
                        checkContacts.push(item);
                    }
                    continue;
                }

                const item = buildNormalizedContact({
                    name: rawName || (isUsernameEntry ? rawTarget : digits),
                    phone: isUsernameEntry ? '' : rawTarget,
                    waUsername: isUsernameEntry ? rawTarget : '',
                    sheetRowIndex: null
                }, 'extra');
                if (item) checkContacts.push(item);
            }
        }

        if (checkContacts.length === 0) {
            return res.status(400).json({ error: 'No contacts found to check. Please load your Primary Sheet or paste numbers/usernames.' });
        }

        // 3. Resolve hidden-phone @lid participants & missing LIDs/metadata on participants
        const participants = group.participants;
        if (typeof wwebClient.getContactLidAndPhone === 'function') {
            const unresolvedPartIdxs = [];
            participants.forEach((p, idx) => {
                if ((!p.phone && p.cleanLid.serialized) || (p.phone && !p.cleanLid.serialized)) {
                    unresolvedPartIdxs.push(idx);
                }
            });
            const MAX_LIVE_PARTICIPANT_LIDS = Math.min(unresolvedPartIdxs.length, 150);
            for (let start = 0; start < MAX_LIVE_PARTICIPANT_LIDS; start += 15) {
                const chunkIdxs = unresolvedPartIdxs.slice(start, start + 15);
                const chunkIds = chunkIdxs.map(idx => {
                    const p = participants[idx];
                    return (!p.phone && p.cleanLid.serialized) ? p.cleanLid.serialized : `${p.phone}@c.us`;
                });
                try {
                    const pairs = await wwebClient.getContactLidAndPhone(chunkIds);
                    if (Array.isArray(pairs)) {
                        pairs.forEach((pair, pIdx) => {
                            const targetP = participants[chunkIdxs[pIdx]];
                            if (!targetP || !pair) return;
                            if (!targetP.phone && pair.pn) {
                                const digits = normalizePhoneDigits(String(pair.pn).replace(/@.+$/, ''));
                                if (digits) targetP.phone = digits;
                            }
                            if (!targetP.cleanLid.serialized && pair.lid) {
                                targetP.lid = pair.lid;
                                targetP.cleanLid = normalizeLidValue(pair.lid);
                            }
                        });
                    }
                } catch (_) {}
            }
        }

        // Hydrate username / displayName for any participant still missing them (e.g. unresolved @lid members)
        const needMetaPartIdxs = [];
        participants.forEach((p, idx) => {
            if (!p.isMe && (!p.cleanUsername || !p.displayName)) {
                needMetaPartIdxs.push(idx);
            }
        });
        for (let i = 0; i < Math.min(needMetaPartIdxs.length, 35); i++) {
            const p = participants[needMetaPartIdxs[i]];
            const lookupJid = p.phone ? `${p.phone}@c.us` : (p.cleanLid.serialized || p.rawId);
            if (!lookupJid) continue;
            try {
                const pMeta = await getWhatsAppUserMetadata(lookupJid);
                if (!p.cleanUsername && pMeta.username) {
                    p.username = pMeta.username;
                    p.cleanUsername = normalizeUsername(pMeta.username);
                }
                if (!p.displayName && pMeta.displayName) {
                    p.displayName = pMeta.displayName;
                }
                if (!p.cleanLid.serialized && pMeta.lid) {
                    p.lid = pMeta.lid;
                    p.cleanLid = normalizeLidValue(pMeta.lid);
                }
                if (!p.phone && pMeta.pn) {
                    const digits = normalizePhoneDigits(String(pMeta.pn).replace(/@.+$/, ''));
                    if (digits) p.phone = digits;
                }
            } catch (_) {}
        }

        const byPhone = new Map();
        const byPhoneTail10 = new Map();
        const byLid = new Map();
        const byUsername = new Map();

        participants.forEach((p, idx) => {
            if (p.phone) {
                if (!byPhone.has(p.phone)) byPhone.set(p.phone, idx);
                if (p.phone.length >= 10) {
                    const tail = p.phone.slice(-10);
                    if (!byPhoneTail10.has(tail)) byPhoneTail10.set(tail, idx);
                }
            }
            if (p.cleanLid.serialized) {
                if (!byLid.has(p.cleanLid.serialized)) byLid.set(p.cleanLid.serialized, idx);
            }
            if (p.cleanLid.user) {
                if (!byLid.has(p.cleanLid.user)) byLid.set(p.cleanLid.user, idx);
            }
            if (p.cleanUsername) {
                if (!byUsername.has(p.cleanUsername)) byUsername.set(p.cleanUsername, idx);
            }
        });

        // First matching pass: Phone, WA_LID, WA_Username
        const findGroupParticipantMatch = (c) => {
            if (c.normalizedPhone) {
                if (byPhone.has(c.normalizedPhone)) {
                    return { idx: byPhone.get(c.normalizedPhone), matchedBy: 'Phone' };
                }
                if (c.normalizedPhone.length >= 10 && byPhoneTail10.has(c.normalizedPhone.slice(-10))) {
                    const candidateIdx = byPhoneTail10.get(c.normalizedPhone.slice(-10));
                    const pPhone = participants[candidateIdx].phone;
                    if (pPhone === c.normalizedPhone || (pPhone.startsWith('20') && c.normalizedPhone.startsWith('20'))) {
                        return { idx: candidateIdx, matchedBy: 'Phone' };
                    }
                }
            }
            if (c.waLid) {
                const lidNorm = normalizeLidValue(c.waLid);
                if (lidNorm.serialized && byLid.has(lidNorm.serialized)) {
                    return { idx: byLid.get(lidNorm.serialized), matchedBy: 'WA_LID' };
                }
                if (lidNorm.user && byLid.has(lidNorm.user)) {
                    return { idx: byLid.get(lidNorm.user), matchedBy: 'WA_LID' };
                }
            }
            if (c.waUsername && byUsername.has(c.waUsername)) {
                return { idx: byUsername.get(c.waUsername), matchedBy: 'WA_Username' };
            }
            return null;
        };

        const matches = checkContacts.map(c => findGroupParticipantMatch(c));

        // Second smart pass: resolve live LID/Username/DisplayName for still-unmatched contacts with phone numbers
        if (typeof wwebClient.getContactLidAndPhone === 'function') {
            const unmatchedIndices = [];
            checkContacts.forEach((c, i) => {
                if (!matches[i] && c.normalizedPhone) {
                    unmatchedIndices.push(i);
                }
            });

            const CHUNK_SIZE = 15;
            for (let start = 0; start < unmatchedIndices.length; start += CHUNK_SIZE) {
                const chunkIdxs = unmatchedIndices.slice(start, start + CHUNK_SIZE);
                const chunkJids = chunkIdxs.map(idx => `${checkContacts[idx].normalizedPhone}@c.us`);
                try {
                    const resolvedPairs = await wwebClient.getContactLidAndPhone(chunkJids);
                    if (Array.isArray(resolvedPairs)) {
                        resolvedPairs.forEach((pair, pIdx) => {
                            const contactIdx = chunkIdxs[pIdx];
                            if (pair && pair.lid) {
                                const lidNorm = normalizeLidValue(pair.lid);
                                if (!checkContacts[contactIdx].waLid) {
                                    checkContacts[contactIdx].waLid = lidNorm.serialized;
                                }
                                if (!matches[contactIdx]) {
                                    if (lidNorm.serialized && byLid.has(lidNorm.serialized)) {
                                        matches[contactIdx] = { idx: byLid.get(lidNorm.serialized), matchedBy: 'WA_LID' };
                                    } else if (lidNorm.user && byLid.has(lidNorm.user)) {
                                        matches[contactIdx] = { idx: byLid.get(lidNorm.user), matchedBy: 'WA_LID' };
                                    }
                                }
                            }
                        });
                    }
                } catch (lidErr) {
                    console.log('[Checker] Live LID batch lookup warning:', lidErr.message);
                }
            }
        }

        // Enrich up to 35 still-unmatched contacts via getWhatsAppUserMetadata (gets latest WA_Username / WA_LID / WA_Display_Name)
        const remainingForMeta = [];
        checkContacts.forEach((c, i) => {
            if (!matches[i] && (c.normalizedPhone || c.waLid)) {
                remainingForMeta.push(i);
            }
        });
        for (let i = 0; i < Math.min(remainingForMeta.length, 35); i++) {
            const contactIdx = remainingForMeta[i];
            const c = checkContacts[contactIdx];
            const jidToQuery = c.normalizedPhone ? `${c.normalizedPhone}@c.us` : c.waLid;
            try {
                const meta = await getWhatsAppUserMetadata(jidToQuery);
                if (meta.username && !c.waUsername) c.waUsername = normalizeUsername(meta.username);
                if (meta.lid && !c.waLid) c.waLid = normalizeLidValue(meta.lid).serialized;
                if (meta.displayName && !c.waDisplayName) c.waDisplayName = meta.displayName;
                const retry = findGroupParticipantMatch(c);
                if (retry) matches[contactIdx] = retry;
            } catch (_) {}
        }

        // Third smart pass: match remaining unmatched contacts via WA_Display_Name (and unique multi-word Sheet Name) against remaining unmatched group participants
        const claimedParticipants = new Set(matches.filter(Boolean).map(m => m.idx));
        const unmatchedParticipantsByDisp = new Map();
        participants.forEach((p, idx) => {
            if (claimedParticipants.has(idx) || p.isMe) return;
            const normDn = normalizeDisplayNameForMatch(p.displayName);
            if (!normDn || normDn.length < 3) return;
            if (!unmatchedParticipantsByDisp.has(normDn)) unmatchedParticipantsByDisp.set(normDn, []);
            unmatchedParticipantsByDisp.get(normDn).push(idx);
        });

        checkContacts.forEach((c, i) => {
            if (matches[i]) return;
            const normWaDn = normalizeDisplayNameForMatch(c.waDisplayName);
            if (normWaDn && normWaDn.length >= 3) {
                const candList = (unmatchedParticipantsByDisp.get(normWaDn) || []).filter(idx => !claimedParticipants.has(idx));
                if (candList.length === 1) {
                    claimedParticipants.add(candList[0]);
                    matches[i] = { idx: candList[0], matchedBy: 'WA_Display_Name' };
                    return;
                }
            }
            // Also check multi-word Sheet Name when unique
            const normSheetName = normalizeDisplayNameForMatch(c.name);
            const wordCount = normSheetName ? normSheetName.split(' ').filter(Boolean).length : 0;
            if (normSheetName && wordCount >= 2 && normSheetName.length >= 6) {
                const candList = (unmatchedParticipantsByDisp.get(normSheetName) || []).filter(idx => !claimedParticipants.has(idx));
                if (candList.length === 1) {
                    claimedParticipants.add(candList[0]);
                    matches[i] = { idx: candList[0], matchedBy: 'Display_Name' };
                }
            }
        });

        // Build final Found, Not Found, and Not Included lists
        const found = [];
        const notFound = [];
        const matchedParticipantIndices = new Set();

        checkContacts.forEach((c, i) => {
            const m = matches[i];
            if (m) {
                matchedParticipantIndices.add(m.idx);
                const gp = participants[m.idx];
                const resolvedUname = c.waUsername || gp.username || '';
                const resolvedLid = c.waLid || gp.lid || '';
                const resolvedDisp = c.waDisplayName || gp.displayName || '';
                found.push({
                    ...c,
                    groupName: group.name,
                    status: 'Found',
                    matchedBy: m.matchedBy,
                    waUsername: resolvedUname,
                    waLid: resolvedLid,
                    waDisplayName: resolvedDisp
                });

                // Backfill missing WA_Display_Name / WA_LID / WA_Username into the Sheet if newly discovered
                if (effSheetId && c.source === 'sheet' && (
                    (!c.waDisplayName && resolvedDisp) ||
                    (!c.waLid && resolvedLid) ||
                    (!c.waUsername && resolvedUname)
                )) {
                    updateContactTrackingInSheet({
                        spreadsheetId: effSheetId,
                        phone: c.phone,
                        sheetRowIndex: c.sheetRowIndex,
                        fields: {
                            WA_Username: resolvedUname,
                            WA_LID: resolvedLid,
                            WA_Display_Name: resolvedDisp
                        }
                    }).catch(() => {});
                }
            } else {
                notFound.push({
                    ...c,
                    groupName: group.name,
                    status: 'Not Found',
                    matchedBy: ''
                });
            }
        });

        // 4. Warning list: members inside WhatsApp group who are NOT included in the Sheet
        const myPhoneDigits = normalizePhoneDigits(wwebClient.info?.wid?.user || '');
        const notIncluded = [];
        participants.forEach((p, idx) => {
            const isSelfAfterResolve = Boolean(p.isMe || (myPhoneDigits && p.phone && p.phone === myPhoneDigits));
            if (matchedParticipantIndices.has(idx) || isSelfAfterResolve) return;
            const displayIdentifier = p.phone || p.lid || p.rawId;
            const bestName = p.savedName || p.displayName || (p.username ? `@${p.username}` : 'Unknown Member');
            notIncluded.push({
                name: bestName,
                phone: p.phone || '',
                displayIdentifier,
                waUsername: p.username || '',
                waLid: p.lid || '',
                waDisplayName: p.displayName || p.savedName || '',
                isAdmin: Boolean(p.isAdmin),
                groupName: group.name,
                status: 'Not Included in Sheet'
            });
        });

        const smartMatchedCount = found.filter(f =>
            f.matchedBy === 'WA_LID' ||
            f.matchedBy === 'WA_Username' ||
            f.matchedBy === 'WA_Display_Name' ||
            f.matchedBy === 'Display_Name'
        ).length;

        res.json({
            success: true,
            group: {
                jid: group.jid,
                name: group.name,
                memberCount: group.memberCount,
                isAdmin: group.isAdmin,
                inviteLink: group.inviteLink
            },
            summary: {
                groupName: group.name,
                groupMemberCount: group.memberCount,
                totalChecked: checkContacts.length,
                foundCount: found.length,
                notFoundCount: notFound.length,
                notIncludedCount: notIncluded.length,
                smartMatchedCount
            },
            found,
            notFound,
            notIncluded
        });
    } catch (err) {
        console.error('[Checker Check Error]', err.message);
        res.status(400).json({ error: err.message || 'Failed to check group members.' });
    }
});

// POST /api/checker/cancel-invites
app.post('/api/checker/cancel-invites', (req, res) => {
    cancelCheckerInvite = true;
    res.json({ success: true, message: 'Invite messaging stop requested.' });
});

// POST /api/checker/send-invites — Send group link via private DM to Not Found members with delay & Sheet tracking
app.post('/api/checker/send-invites', async (req, res) => {
    const {
        targets,
        messageTemplate,
        inviteLink,
        groupName,
        spreadsheetId,
        delayMode,
        minDelaySec,
        maxDelaySec,
        safetyDelaySec,
        useJitter,
        pauseAfterCount,
        pauseDurationSec
    } = req.body || {};

    if (!targets || !Array.isArray(targets) || targets.length === 0) {
        return res.status(400).json({ error: 'No missing members to send invites to.' });
    }
    if (!messageTemplate && !inviteLink) {
        return res.status(400).json({ error: 'Please write an invitation message or provide the group link.' });
    }
    if (wwebStatus !== 'ready') {
        return res.status(400).json({ error: 'WhatsApp client is not connected. Scan QR code first.' });
    }
    if (isCheckerInviteJobRunning) {
        return res.status(400).json({ error: 'Another invite dispatch job is already running.' });
    }

    const effSheetId = resolveEffectiveSpreadsheetId(spreadsheetId);
    if (effSheetId) activePrimarySpreadsheetId = effSheetId;

    const minD = Math.max(3, Number(minDelaySec) || 8);
    const maxD = Math.max(minD, Number(maxDelaySec) || 16);
    const fixedD = Math.max(3, Number(safetyDelaySec) || 8);
    const restAfter = Math.max(0, Number(pauseAfterCount) || 0);
    const restDur = Math.max(0, Number(pauseDurationSec) || 0);
    const mode = delayMode === 'fixed' ? 'fixed' : 'random';
    const jitter = useJitter !== undefined ? Boolean(useJitter) : true;

    isCheckerInviteJobRunning = true;
    cancelCheckerInvite = false;

    res.json({
        success: true,
        message: `Sending group invites privately to ${targets.length} member(s). Check live progress below.`
    });

    (async () => {
        let sent = 0;
        let failed = 0;
        try {
            for (let i = 0; i < targets.length; i++) {
                if (cancelCheckerInvite) {
                    console.log('[Checker Invites] Cancelled by user.');
                    io.emit('checker-invite-progress', { index: i, total: targets.length, status: 'cancelled', sent, failed });
                    break;
                }

                const person = targets[i];
                let wwebJid = normalizePhoneNumber(person.phone);
                if (!wwebJid && person.waLid && String(person.waLid).includes('@lid')) {
                    wwebJid = String(person.waLid).trim();
                }

                if (!wwebJid) {
                    failed++;
                    io.emit('checker-invite-progress', {
                        index: i,
                        total: targets.length,
                        name: person.name,
                        phone: person.phone,
                        sheetRowIndex: person.sheetRowIndex,
                        status: 'skipped',
                        sent,
                        failed
                    });
                    continue;
                }

                // Personalize invite message
                const rawTmpl = messageTemplate || 'مرحباً {name}، نرجو الانضمام إلى جروب {group} عبر الرابط التالي:\n{link}';
                let msg = parseSpintax(rawTmpl);
                msg = msg.replace(/{name}/gi, person.name || 'Customer');
                msg = msg.replace(/{phone}/gi, person.phone || '');
                msg = msg.replace(/{group}/gi, groupName || 'Group');
                msg = msg.replace(/{date}/gi, new Date().toLocaleDateString('en-US'));
                msg = msg.replace(/{time}/gi, new Date().toLocaleTimeString('en-US'));

                const cleanLink = String(inviteLink || '').trim();
                if (/{link}/i.test(msg)) {
                    msg = msg.replace(/{link}/gi, cleanLink);
                } else if (cleanLink && !msg.includes(cleanLink)) {
                    msg = `${msg.trim()}\n${cleanLink}`;
                }

                try {
                    let isReg = true;
                    if (wwebJid.endsWith('@c.us') && typeof wwebClient.isRegisteredUser === 'function') {
                        try { isReg = await wwebClient.isRegisteredUser(wwebJid); } catch (_) {}
                    }

                    if (!isReg) {
                        failed++;
                        console.log(`[Checker Invites] ${person.name}: No WhatsApp account.`);
                        io.emit('checker-invite-progress', {
                            index: i,
                            total: targets.length,
                            name: person.name,
                            phone: person.phone,
                            sheetRowIndex: person.sheetRowIndex,
                            status: 'no_whatsapp',
                            sent,
                            failed
                        });
                    } else {
                        await wwebClient.sendMessage(wwebJid, msg);
                        sent++;

                        const sentAt = formatLocalTimestamp();
                        let waMeta = { username: '', lid: '', displayName: '' };
                        try {
                            waMeta = await getWhatsAppUserMetadata(wwebJid);
                            if (effSheetId) {
                                await updateContactTrackingInSheet({
                                    spreadsheetId: effSheetId,
                                    phone: person.phone,
                                    sheetRowIndex: person.sheetRowIndex,
                                    fields: {
                                        WA_Username: waMeta.username || person.waUsername || '',
                                        WA_LID: waMeta.lid || person.waLid || '',
                                        WA_Display_Name: waMeta.displayName || person.waDisplayName || '',
                                        Invite_Sent: 'Sent',
                                        Invite_Sent_At: sentAt
                                    }
                                });
                            }
                        } catch (trackErr) {
                            console.log('[Checker Invites Sheet Tracking Warning]', trackErr.message);
                        }

                        console.log(`[Checker Invites] ✅ Invited ${person.name} (${person.phone})`);
                        io.emit('checker-invite-progress', {
                            index: i,
                            total: targets.length,
                            name: person.name,
                            phone: person.phone,
                            normalizedPhone: person.normalizedPhone,
                            sheetRowIndex: person.sheetRowIndex,
                            status: 'sent',
                            sent,
                            failed,
                            meta: waMeta,
                            inviteSent: 'Sent',
                            inviteSentAt: sentAt
                        });
                    }
                } catch (err) {
                    failed++;
                    console.error(`[Checker Invites] ❌ Failed ${person.name}: ${err.message}`);
                    io.emit('checker-invite-progress', {
                        index: i,
                        total: targets.length,
                        name: person.name,
                        phone: person.phone,
                        sheetRowIndex: person.sheetRowIndex,
                        status: 'failed',
                        error: err.message,
                        sent,
                        failed
                    });
                }

                // Delay matching the app's anti-ban delay rules
                if (i < targets.length - 1 && !cancelCheckerInvite) {
                    let delaySec = minD;
                    let isBreak = false;
                    if (restAfter > 0 && restDur > 0 && sent > 0 && (sent % restAfter === 0)) {
                        delaySec = restDur;
                        isBreak = true;
                    } else if (mode === 'fixed') {
                        delaySec = fixedD + (jitter ? Math.floor(Math.random() * 3) : 0);
                    } else {
                        delaySec = Math.floor(Math.random() * (maxD - minD + 1)) + minD;
                    }

                    console.log(`[Checker Invites] Waiting ${delaySec}s before next invite...`);
                    io.emit('checker-invite-progress', {
                        index: i,
                        total: targets.length,
                        name: person.name,
                        status: 'delay',
                        delaySec,
                        isBreak,
                        sent,
                        failed
                    });

                    for (let d = 0; d < delaySec; d++) {
                        if (cancelCheckerInvite) break;
                        await new Promise(resolve => setTimeout(resolve, 1000));
                    }
                }
            }
        } finally {
            isCheckerInviteJobRunning = false;
        }

        if (!cancelCheckerInvite) {
            console.log(`[Checker Invites] Done. Sent: ${sent}, Failed: ${failed}`);
            io.emit('checker-invite-progress', {
                index: targets.length,
                total: targets.length,
                status: 'complete',
                sent,
                failed
            });
        }
    })();
});

// Global Error Handler

app.use((err, req, res, next) => {
    console.error('Unhandled express error:', err);
    res.status(500).json({ error: err.message || 'Server error occurred.' });
});

// Socket.io Events
io.on('connection', async (socket) => {
    if (wwebStatus === 'qr' && lastQrCode) {
        try {
            const qrDataUrl = await QRCode.toDataURL(lastQrCode, { width: 300, margin: 2 });
            socket.emit('whatsapp-status', { status: wwebStatus, qr: lastQrCode, qrDataUrl });
        } catch (err) {
            socket.emit('whatsapp-status', { status: wwebStatus, qr: lastQrCode });
        }
    } else {
        socket.emit('whatsapp-status', { status: wwebStatus, qr: lastQrCode });
    }
    socket.emit('job-status', { type: 'sync', job: currentJob });

    socket.on('control-job', (action) => {
        if (!currentJob.isRunning) return;

        if (action === 'pause') {
            currentJob.isPaused = true;
            io.emit('job-status', { type: 'paused', job: currentJob, log: '⏸️ Batch job paused by user.' });
        } else if (action === 'resume') {
            currentJob.isPaused = false;
            io.emit('job-status', { type: 'resume', job: currentJob, log: '▶️ Batch job resumed by user.' });
        } else if (action === 'stop') {
            currentJob.isRunning = false;
            io.emit('job-status', { type: 'stopped', job: currentJob, log: '⏹️ Batch job stopped by user.' });
        }
    });
});

// Run Server
server.listen(PORT, () => {
    console.log(`\n${'='.repeat(54)}`);
    console.log(`🚀 System Taha: WhatsApp Sender Pro`);
    console.log(`   Dashboard: http://localhost:${PORT}`);
    console.log(`${'='.repeat(54)}\n`);
});
