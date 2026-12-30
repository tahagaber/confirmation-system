const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { google } = require('googleapis');
const state = require('../state');
const { extractSpreadsheetId, toAsciiDigits } = require('../utils/normalizers');
const { withSheetWriteLock, colIndexToLetter } = require('./googleSheets');

const EVENTS_TAB_NAME = 'Payment_Events';
const SUMMARY_TAB_NAME = 'Payment_Monthly_Summary';
const MAIN_HEADERS = ['name', 'time', 'date', 'type', 'cover', 'session'];

const ENGLISH_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const ENGLISH_MONTHS = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
];

function getCredentialsObject() {
    const credsPath = process.env.GOOGLE_APPLICATION_CREDENTIALS || 'service-account.json';
    const resolvedPath = path.resolve(state.ROOT_DIR, credsPath);
    if (!fs.existsSync(resolvedPath)) {
        throw new Error('Google Service Account JSON file not found on server.');
    }
    const raw = fs.readFileSync(resolvedPath, 'utf8');
    return { resolvedPath, json: JSON.parse(raw) };
}

function getServiceAccountEmail() {
    try {
        const { json } = getCredentialsObject();
        return json.client_email || '';
    } catch (_) {
        return '';
    }
}

function getPaymentSheetsClient() {
    const { resolvedPath } = getCredentialsObject();
    const auth = new google.auth.GoogleAuth({
        keyFile: resolvedPath,
        scopes: ['https://www.googleapis.com/auth/spreadsheets']
    });
    return google.sheets({ version: 'v4', auth });
}

function getSpreadsheetHashId(spreadsheetId) {
    return crypto.createHash('sha256').update(String(spreadsheetId)).digest('hex').slice(0, 16);
}

function emitPaymentUpdatePing(spreadsheetId) {
    if (state.io && spreadsheetId) {
        state.io.emit('payment-sheet-ping', { sheetHash: getSpreadsheetHashId(spreadsheetId) });
    }
}

// ──────────────────────────────────────────────
// Cairo Date & Time Helpers
// ──────────────────────────────────────────────
function getCairoNow(referenceDate = new Date()) {
    const fmt = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Africa/Cairo',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
    });
    const parts = {};
    for (const p of fmt.formatToParts(referenceDate)) {
        parts[p.type] = p.value;
    }
    const hourNum = Number(parts.hour) === 24 ? 0 : Number(parts.hour);
    const dateStr = `${parts.year}-${parts.month}-${parts.day}`;
    return {
        dateStr,
        hour: hourNum,
        minute: Number(parts.minute),
        timeStr: `${String(hourNum).padStart(2, '0')}:${parts.minute}`
    };
}

function parseYmdToUtcDate(ymd) {
    const [y, m, d] = ymd.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d));
}

function formatUtcDateToYmd(dateObj) {
    const y = dateObj.getUTCFullYear();
    const m = String(dateObj.getUTCMonth() + 1).padStart(2, '0');
    const d = String(dateObj.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function addDaysYmd(ymd, days) {
    const dt = parseYmdToUtcDate(ymd);
    dt.setUTCDate(dt.getUTCDate() + days);
    return formatUtcDateToYmd(dt);
}

function getWeekdayInfo(ymd) {
    const dt = parseYmdToUtcDate(ymd);
    const idx = dt.getUTCDay();
    return {
        dayIndex: idx,
        dayName: ENGLISH_DAYS[idx]
    };
}

function getWeekBoundsSaturdayToFriday(ymd) {
    const dt = parseYmdToUtcDate(ymd);
    const dayIdx = dt.getUTCDay(); // 0=Sun..6=Sat
    const daysSinceSaturday = (dayIdx + 1) % 7;
    const startYmd = addDaysYmd(ymd, -daysSinceSaturday);
    const endYmd = addDaysYmd(startYmd, 6);
    return { startYmd, endYmd };
}

function formatMonthLabel(ym) {
    const [y, m] = ym.split('-').map(Number);
    const enName = ENGLISH_MONTHS[m - 1] || ym;
    return `${enName} ${y} (${ym})`;
}

function isValidYmd(y, m, d) {
    if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const ARABIC_MONTH_MAP = {
    'يناير': 1,
    'فبراير': 2,
    'مارس': 3,
    'ابريل': 4, 'أبريل': 4, 'إبريل': 4,
    'مايو': 5,
    'يونيو': 6, 'يونيه': 6,
    'يوليو': 7, 'يوليه': 7,
    'اغسطس': 8, 'أغسطس': 8,
    'سبتمبر': 9,
    'اكتوبر': 10, 'أكتوبر': 10,
    'نوفمبر': 11,
    'ديسمبر': 12
};

// Parse date strings flexibly: YYYY-MM-DD, DD/MM/YYYY, Arabic Google Sheets dates ("الأربعاء, سبتمبر 30, 2026"), or English dates
function parseSheetDate(rawVal) {
    if (rawVal === undefined || rawVal === null) return '';
    if (typeof rawVal === 'number' && rawVal > 35000 && rawVal < 75000) {
        const dt = new Date(Date.UTC(1899, 11, 30) + Math.round(rawVal) * 86400000);
        return formatUtcDateToYmd(dt);
    }

    const s = toAsciiDigits(String(rawVal)).trim();
    if (!s) return '';

    // 1. YYYY-MM-DD or YYYY/MM/DD
    let m = s.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})$/);
    if (m) {
        const y = Number(m[1]);
        const mo = Number(m[2]);
        const d = Number(m[3]);
        if (isValidYmd(y, mo, d)) {
            return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        }
        return '';
    }

    // 2. DD/MM/YYYY or D/M/YYYY or D-M-YYYY (Egyptian default D/M/Y)
    m = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
    if (m) {
        let p1 = Number(m[1]);
        let p2 = Number(m[2]);
        let y = Number(m[3]);
        if (y < 100) y += 2000;

        let d = p1;
        let mo = p2;
        if (p2 > 12 && p1 <= 12) {
            mo = p1;
            d = p2;
        }
        if (isValidYmd(y, mo, d)) {
            return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        }
        return '';
    }

    // 3. Arabic textual Google Sheets dates e.g. "الأربعاء, سبتمبر 30, 2026" or "16 أكتوبر 2026"
    const normalizedAr = s
        .replace(/[،,]/g, ' ')
        .replace(/[أإآ]/g, 'ا')
        .replace(/\s+/g, ' ')
        .trim();
    const tokens = normalizedAr.split(' ');
    let foundMonth = 0;
    for (const tok of tokens) {
        const cleanTok = tok.trim();
        if (ARABIC_MONTH_MAP[cleanTok]) {
            foundMonth = ARABIC_MONTH_MAP[cleanTok];
            break;
        }
    }
    if (foundMonth > 0) {
        const yearMatch = normalizedAr.match(/\b(20\d{2})\b/);
        const nums = normalizedAr.match(/\b(\d{1,2})\b/g) || [];
        const dayNum = nums.map(Number).find(n => n >= 1 && n <= 31);
        const yearNum = yearMatch ? Number(yearMatch[1]) : 0;
        if (yearNum && dayNum && isValidYmd(yearNum, foundMonth, dayNum)) {
            return `${yearNum}-${String(foundMonth).padStart(2, '0')}-${String(dayNum).padStart(2, '0')}`;
        }
    }

    // 4. Fallback English textual dates (e.g. "Sep 30, 2026" or ISO timestamps)
    const parsed = new Date(s);
    if (!Number.isNaN(parsed.getTime())) {
        return formatUtcDateToYmd(new Date(Date.UTC(parsed.getFullYear(), parsed.getMonth(), parsed.getDate())));
    }
    return '';
}

function normalizeSessionType(rawVal) {
    if (!rawVal) return null;
    const s = String(rawVal).trim().toLowerCase();
    if (!s) return null;

    if (
        s === 'single' || s === 'single group' || s === 's' || s === '1' ||
        s.includes('single') || s.includes('سنجل') || s.includes('سينجل') || s.includes('فرد')
    ) {
        return { canonical: 'single', label: 'Single Group', rate: 200 };
    }
    if (
        s === 'merge' || s === 'merged' || s === 'merged groups' || s === 'merged group' || s === 'm' || s === '2' ||
        s.includes('merge') || s.includes('ميرج') || s.includes('مرج') || s.includes('دمج') || s.includes('مزدوج')
    ) {
        return { canonical: 'merge', label: 'Merged Groups', rate: 300 };
    }
    return null;
}

function buildGroupKey(row) {
    const cleanName = String(row.name || '').trim().toLowerCase().replace(/\s+/g, ' ');
    return `${cleanName}::${row.dateYmd}::${row.typeCanonical}`;
}

// ──────────────────────────────────────────────
// Google Sheet Structure & Tab Management
// ──────────────────────────────────────────────
function formatSheetAccessError(err) {
    const msg = err?.message || String(err);
    const email = getServiceAccountEmail();
    if (msg.includes('403') || msg.toLowerCase().includes('permission') || msg.includes('does not have permission')) {
        return `Server does not have access to this Google Sheet. Share it as Editor with:\n${email}`;
    }
    if (msg.includes('404') || msg.toLowerCase().includes('not found')) {
        return 'Google Sheet not found. Please check the URL or Spreadsheet ID.';
    }
    return msg;
}

async function getWorkbookMeta(sheets, spreadsheetId) {
    const meta = await sheets.spreadsheets.get({ spreadsheetId });
    const sheetsList = meta.data?.sheets || [];
    if (sheetsList.length === 0) {
        throw new Error('Google Sheet contains no tabs.');
    }
    return { meta: meta.data, sheetsList };
}

async function ensureTabExists(sheets, spreadsheetId, tabName, headers = []) {
    const { sheetsList } = await getWorkbookMeta(sheets, spreadsheetId);
    const existing = sheetsList.find(s => s.properties?.title === tabName);
    if (existing) {
        if (headers.length > 0) {
            const checkRes = await sheets.spreadsheets.values.get({
                spreadsheetId,
                range: `'${tabName}'!A1:${colIndexToLetter(headers.length - 1)}1`
            }).catch(() => null);
            const row0 = checkRes?.data?.values?.[0] || [];
            if (row0.length === 0) {
                await sheets.spreadsheets.values.update({
                    spreadsheetId,
                    range: `'${tabName}'!A1:${colIndexToLetter(headers.length - 1)}1`,
                    valueInputOption: 'USER_ENTERED',
                    requestBody: { values: [headers] }
                });
            }
        }
        return existing.properties;
    }

    const addRes = await sheets.spreadsheets.batchUpdate({
        spreadsheetId,
        requestBody: {
            requests: [{
                addSheet: {
                    properties: { title: tabName }
                }
            }]
        }
    });
    const newProps = addRes.data?.replies?.[0]?.addSheet?.properties || { title: tabName };

    if (headers.length > 0) {
        await sheets.spreadsheets.values.update({
            spreadsheetId,
            range: `'${tabName}'!A1:${colIndexToLetter(headers.length - 1)}1`,
            valueInputOption: 'USER_ENTERED',
            requestBody: { values: [headers] }
        });
    }
    return newProps;
}

// Header alias matcher — reads columns strictly by header name regardless of order
function mapPaymentHeaderColumns(headerRow) {
    const map = {};
    const aliases = {
        name: ['name', 'group', 'group name', 'الاسم', 'اسم الجروب', 'الجروب'],
        time: ['time', 'الوقت', 'الميعاد', 'الساعة'],
        date: ['date', 'start date', 'التاريخ', 'تاريخ البداية', 'تاريخ'],
        type: ['type', 'النوع', 'نوع الجروب', 'نوع'],
        cover: ['cover', 'كفر', 'الكفر', 'لمن', 'لمين'],
        session: ['session', 'sessions', 'السيشن', 'سيشن', 'رقم السيشن']
    };

    (headerRow || []).forEach((cell, idx) => {
        const clean = String(cell || '').trim().toLowerCase();
        if (!clean) return;
        for (const [canonical, list] of Object.entries(aliases)) {
            if (map[canonical] === undefined && (clean === canonical || list.includes(clean))) {
                map[canonical] = idx;
            }
        }
    });

    return map;
}

async function readMainTabAndEvents(sheets, spreadsheetId) {
    const { sheetsList } = await getWorkbookMeta(sheets, spreadsheetId);
    const mainTabTitle = sheetsList[0]?.properties?.title || 'Sheet1';
    const mainTabId = sheetsList[0]?.properties?.sheetId ?? null;
    const mainColCount = sheetsList[0]?.properties?.gridProperties?.columnCount || 26;

    const lastColLetter = colIndexToLetter(Math.max(mainColCount - 1, 10));
    const mainRes = await sheets.spreadsheets.values.get({
        spreadsheetId,
        range: `'${mainTabTitle}'!A:${lastColLetter}`
    });
    const mainRows = mainRes.data?.values || [];

    let headerRow = mainRows[0] || [];
    let colMap = mapPaymentHeaderColumns(headerRow);

    if (mainRows.length === 0) {
        await sheets.spreadsheets.values.update({
            spreadsheetId,
            range: `'${mainTabTitle}'!A1:F1`,
            valueInputOption: 'USER_ENTERED',
            requestBody: { values: [MAIN_HEADERS] }
        });
        headerRow = [...MAIN_HEADERS];
        colMap = mapPaymentHeaderColumns(headerRow);
    }

    const eventsTab = sheetsList.find(s => s.properties?.title === EVENTS_TAB_NAME);
    let eventRows = [];
    if (eventsTab) {
        const evRes = await sheets.spreadsheets.values.get({
            spreadsheetId,
            range: `'${EVENTS_TAB_NAME}'!A:H`
        });
        eventRows = evRes.data?.values || [];
    }

    return {
        sheetsList,
        mainTabTitle,
        mainTabId,
        mainColCount,
        headerRow,
        colMap,
        mainRows,
        eventRows
    };
}

function parseEventsMap(eventRows) {
    const map = new Map();
    if (!Array.isArray(eventRows) || eventRows.length <= 1) return map;

    const hdr = eventRows[0].map(c => String(c || '').trim().toLowerCase());
    const idxOf = (name, fallback) => {
        const i = hdr.indexOf(name);
        return i >= 0 ? i : fallback;
    };
    const iId = idxOf('event_id', 0);
    const iKey = idxOf('group_key', 1);
    const iGroupName = idxOf('group_name', 2);
    const iOccDate = idxOf('occurrence_date', 3);
    const iType = idxOf('event_type', 4);
    const iCovBy = idxOf('covered_by', 5);
    const iNotes = idxOf('notes', 6);
    const iUpdated = idxOf('updated_at', 7);

    for (let r = 1; r < eventRows.length; r++) {
        const row = eventRows[r];
        if (!row || row.length === 0) continue;
        const gKey = String(row[iKey] || '').trim();
        const occDate = parseSheetDate(row[iOccDate]);
        const evType = String(row[iType] || '').trim().toLowerCase();
        if (!gKey || !occDate || !evType || evType === 'normal') continue;

        map.set(`${gKey}__${occDate}`, {
            rowIndex: r + 1,
            eventId: String(row[iId] || '').trim(),
            groupKey: gKey,
            groupName: String(row[iGroupName] || '').trim(),
            occurrenceDate: occDate,
            eventType: evType, // 'cancelled' | 'covered_by_other'
            coveredBy: String(row[iCovBy] || '').trim(),
            notes: String(row[iNotes] || '').trim(),
            updatedAt: String(row[iUpdated] || '').trim()
        });
    }
    return map;
}

// ──────────────────────────────────────────────
// Core Calculation Engine
// ──────────────────────────────────────────────
function getOccurrenceTimeStatus(occYmd, cairoNow) {
    if (occYmd < cairoNow.dateStr) return 'done';
    if (occYmd > cairoNow.dateStr) return 'future';
    // Today in Cairo: 7 PM - 10 PM window -> before 22:00 is Pending, >= 22:00 is Done
    return cairoNow.hour >= 22 ? 'done' : 'pending';
}

function computePaymentDashboard({ mainRows, colMap, eventRows }, referenceNow = new Date()) {
    const cairoNow = getCairoNow(referenceNow);
    const currentWeek = getWeekBoundsSaturdayToFriday(cairoNow.dateStr);
    const eventsMap = parseEventsMap(eventRows);

    const missingHeaders = ['name', 'date', 'type'].filter(h => colMap[h] === undefined);

    const incompleteRows = [];
    const ownGroups = [];
    const coverRows = [];
    const cellRead = (row, colKey) => {
        const idx = colMap[colKey];
        return (idx !== undefined && row[idx] !== undefined) ? String(row[idx]).trim() : '';
    };

    if (missingHeaders.length === 0 && mainRows.length > 1) {
        for (let r = 1; r < mainRows.length; r++) {
            const row = mainRows[r] || [];
            const rawName = cellRead(row, 'name');
            const rawTime = cellRead(row, 'time');
            const rawDate = cellRead(row, 'date');
            const rawType = cellRead(row, 'type');
            const rawCover = cellRead(row, 'cover');
            const rawSession = cellRead(row, 'session');

            const hasAnyContent = [rawName, rawTime, rawDate, rawType, rawCover, rawSession].some(Boolean);
            if (!hasAnyContent) continue;

            const missingFields = [];
            if (!rawName) missingFields.push('name');
            const parsedDate = parseSheetDate(rawDate);
            if (!rawDate || !parsedDate) missingFields.push('date');
            const parsedType = normalizeSessionType(rawType);
            if (!rawType || !parsedType) missingFields.push('type');

            if (missingFields.length > 0) {
                incompleteRows.push({
                    sheetRowIndex: r + 1,
                    missingFields,
                    raw: {
                        name: rawName,
                        time: rawTime,
                        date: rawDate,
                        type: rawType,
                        cover: rawCover,
                        session: rawSession
                    }
                });
                continue;
            }

            const weekday = getWeekdayInfo(parsedDate);
            const baseItem = {
                sheetRowIndex: r + 1,
                name: rawName,
                time: rawTime || '19:00 - 22:00',
                dateYmd: parsedDate,
                rawDate,
                dayName: weekday.dayName,
                typeCanonical: parsedType.canonical,
                typeLabel: parsedType.label,
                rate: parsedType.rate,
                cover: rawCover,
                currentSessionCell: rawSession
            };

            if (rawCover) {
                coverRows.push(baseItem);
            } else {
                ownGroups.push({
                    ...baseItem,
                    groupKey: buildGroupKey(baseItem)
                });
            }
        }
    }

    const sessionCellUpdates = [];
    const monthlyMap = new Map();
    const ensureMonthBucket = (ym) => {
        if (!monthlyMap.has(ym)) {
            monthlyMap.set(ym, {
                month: ym,
                label: formatMonthLabel(ym),
                sessionsCount: 0,
                sessionsSingleCount: 0,
                sessionsMergeCount: 0,
                sessionsAmount: 0,
                coveredByOtherCount: 0,
                cancelledCount: 0,
                pendingCount: 0,
                upcomingCount: 0,
                upcomingSingleCount: 0,
                upcomingMergeCount: 0,
                upcomingAmount: 0,
                sessionsList: [],
                coversCount: 0,
                coversSingleCount: 0,
                coversMergeCount: 0,
                coversPendingCount: 0,
                coversUpcomingAmount: 0,
                coversAmount: 0,
                coversList: [],
                additionsCount: 0,
                additionsSingleCount: 0,
                additionsMergeCount: 0,
                additionsAmount: 0,
                additionsList: [],
                grandTotal: 0,
                expectedRemaining: 0,
                projectedTotal: 0
            });
        }
        return monthlyMap.get(ym);
    };

    const currentMonthYm = cairoNow.dateStr.slice(0, 7);
    ensureMonthBucket(currentMonthYm);

    let workedThisWeekCount = 0;
    let workedThisWeekOwn = 0;
    let workedThisWeekCover = 0;
    let pendingThisWeekCount = 0;
    let pendingTodayCount = 0;
    const weeklyItems = [];

    // 1. Evaluate each Own Group (10 sessions)
    const groupsSummary = ownGroups.map((g) => {
        const occurrences = [];
        let sessionNum = 1;
        let weekOffset = 0;
        const MAX_WEEKS = 60;

        while (sessionNum <= 10 && weekOffset < MAX_WEEKS) {
            const occDate = addDaysYmd(g.dateYmd, weekOffset * 7);
            const weekday = getWeekdayInfo(occDate);
            const ev = eventsMap.get(`${g.groupKey}__${occDate}`);
            const timeState = getOccurrenceTimeStatus(occDate, cairoNow);
            const isInCurrentWeek = occDate >= currentWeek.startYmd && occDate <= currentWeek.endYmd;
            const ym = occDate.slice(0, 7);

            if (ev && ev.eventType === 'cancelled') {
                occurrences.push({
                    occurrenceDate: occDate,
                    dayName: weekday.dayName,
                    sessionNumber: null,
                    status: 'cancelled',
                    isTimePassed: timeState === 'done',
                    eventType: 'cancelled',
                    coveredBy: '',
                    notes: ev.notes || '',
                    amount: 0,
                    isInCurrentWeek
                });
                if (timeState === 'done' || occDate <= cairoNow.dateStr) {
                    const mb = ensureMonthBucket(ym);
                    mb.cancelledCount++;
                    mb.sessionsList.push({
                        groupName: g.name,
                        groupKey: g.groupKey,
                        date: occDate,
                        dayName: weekday.dayName,
                        time: g.time,
                        typeLabel: g.typeLabel,
                        sessionNumber: null,
                        status: 'cancelled',
                        coveredBy: '',
                        amount: 0
                    });
                }
                weekOffset++;
                continue;
            }

            const isCoveredByOther = Boolean(ev && ev.eventType === 'covered_by_other');
            const isTimePassed = timeState === 'done';
            let status = 'upcoming';
            if (isCoveredByOther) {
                status = 'covered_by_other';
            } else if (isTimePassed) {
                status = 'done';
            } else if (timeState === 'pending' || isInCurrentWeek) {
                status = 'pending';
            }

            const earned = (status === 'done') ? g.rate : 0;

            occurrences.push({
                occurrenceDate: occDate,
                dayName: weekday.dayName,
                sessionNumber: sessionNum,
                status,
                isTimePassed,
                eventType: isCoveredByOther ? 'covered_by_other' : 'normal',
                coveredBy: ev?.coveredBy || '',
                notes: ev?.notes || '',
                amount: earned,
                isToday: occDate === cairoNow.dateStr,
                isInCurrentWeek
            });

            if (isInCurrentWeek) {
                if (status === 'done') {
                    workedThisWeekCount++;
                    workedThisWeekOwn++;
                    weeklyItems.push({
                        kind: 'own',
                        groupName: g.name,
                        date: occDate,
                        dayName: weekday.dayName,
                        time: g.time,
                        typeLabel: g.typeLabel,
                        sessionNumber: sessionNum,
                        status: 'done',
                        amount: earned
                    });
                } else if (status === 'pending') {
                    pendingThisWeekCount++;
                    if (occDate === cairoNow.dateStr) pendingTodayCount++;
                    weeklyItems.push({
                        kind: 'own',
                        groupName: g.name,
                        date: occDate,
                        dayName: weekday.dayName,
                        time: g.time,
                        typeLabel: g.typeLabel,
                        sessionNumber: sessionNum,
                        status: 'pending',
                        isCoveredByOther,
                        coveredBy: ev?.coveredBy || '',
                        amount: 0
                    });
                } else if (status === 'covered_by_other') {
                    weeklyItems.push({
                        kind: 'own',
                        groupName: g.name,
                        date: occDate,
                        dayName: weekday.dayName,
                        time: g.time,
                        typeLabel: g.typeLabel,
                        sessionNumber: sessionNum,
                        status: 'covered_by_other',
                        coveredBy: ev?.coveredBy || '',
                        amount: 0
                    });
                }
            }

            // Always record every non-cancelled session (done, covered_by_other, pending, upcoming) into its month
            const mb = ensureMonthBucket(ym);
            if (status === 'done') {
                mb.sessionsCount++;
                if (g.typeCanonical === 'merge') mb.sessionsMergeCount++;
                else mb.sessionsSingleCount++;
                mb.sessionsAmount += earned;
            } else if (status === 'covered_by_other' && isTimePassed) {
                mb.coveredByOtherCount++;
            } else if (status === 'pending' || status === 'upcoming') {
                if (status === 'pending') mb.pendingCount++;
                mb.upcomingCount++;
                if (g.typeCanonical === 'merge') mb.upcomingMergeCount++;
                else mb.upcomingSingleCount++;
                mb.upcomingAmount += g.rate;
            }
            mb.sessionsList.push({
                groupName: g.name,
                groupKey: g.groupKey,
                date: occDate,
                dayName: weekday.dayName,
                time: g.time,
                typeLabel: g.typeLabel,
                sessionNumber: sessionNum,
                status,
                coveredBy: ev?.coveredBy || '',
                amount: earned,
                expectedAmount: (status === 'pending' || status === 'upcoming') ? g.rate : earned
            });

            sessionNum++;
            weekOffset++;
        }

        const numberedOccurrences = occurrences.filter(o => o.sessionNumber !== null);
        const completedOccurrences = numberedOccurrences.filter(o =>
            o.status === 'done' || (o.status === 'covered_by_other' && o.isTimePassed)
        );
        const completedCount = completedOccurrences.length;
        const remainingCount = Math.max(0, 10 - completedCount);
        const isFinished = completedCount >= 10;

        const ADDITION_BONUS_EGP = 200;
        const firstSessionOcc = numberedOccurrences[0];
        const additionDate = firstSessionOcc ? firstSessionOcc.occurrenceDate : g.dateYmd;
        const additionMonth = additionDate.slice(0, 7);
        const addMb = ensureMonthBucket(additionMonth);
        addMb.additionsCount++;
        if (g.typeCanonical === 'merge') addMb.additionsMergeCount++;
        else addMb.additionsSingleCount++;
        addMb.additionsAmount += ADDITION_BONUS_EGP;
        addMb.additionsList.push({
            groupName: g.name,
            groupKey: g.groupKey,
            date: additionDate,
            startDate: g.dateYmd,
            typeLabel: g.typeLabel,
            amount: ADDITION_BONUS_EGP
        });

        const nextOcc = numberedOccurrences.find(o => o.status === 'pending' || o.status === 'upcoming') || null;
        const desiredSessionText = isFinished ? 'Completed (10/10)' : `${completedCount}/10`;
        if (g.currentSessionCell !== desiredSessionText) {
            sessionCellUpdates.push({
                sheetRowIndex: g.sheetRowIndex,
                newValue: desiredSessionText
            });
        }

        const earnedTotalForGroup = occurrences.reduce((acc, o) => acc + (o.amount || 0), 0);

        return {
            sheetRowIndex: g.sheetRowIndex,
            groupKey: g.groupKey,
            name: g.name,
            time: g.time,
            startDate: g.dateYmd,
            dayName: g.dayName,
            typeCanonical: g.typeCanonical,
            typeLabel: g.typeLabel,
            rate: g.rate,
            additionBonus: ADDITION_BONUS_EGP,
            additionMonth,
            completedCount,
            remainingCount,
            isFinished,
            sessionDisplay: desiredSessionText,
            earnedTotal: earnedTotalForGroup,
            nextSession: nextOcc
                ? {
                    sessionNumber: nextOcc.sessionNumber,
                    date: nextOcc.occurrenceDate,
                    dayName: nextOcc.dayName,
                    status: nextOcc.status
                }
                : null,
            occurrences
        };
    });

    // 2. Evaluate Cover Rows (when cover column has someone else's name)
    const coversSummary = coverRows.map((c) => {
        const timeState = getOccurrenceTimeStatus(c.dateYmd, cairoNow);
        const isInCurrentWeek = c.dateYmd >= currentWeek.startYmd && c.dateYmd <= currentWeek.endYmd;
        let status = 'upcoming';
        if (timeState === 'done') status = 'done';
        else if (timeState === 'pending' || isInCurrentWeek) status = 'pending';

        const earned = status === 'done' ? c.rate : 0;
        const ym = c.dateYmd.slice(0, 7);
        const mb = ensureMonthBucket(ym);

        if (status === 'done') {
            mb.coversCount++;
            if (c.typeCanonical === 'merge') mb.coversMergeCount++;
            else mb.coversSingleCount++;
            mb.coversAmount += earned;
        } else if (status === 'pending' || status === 'upcoming') {
            mb.coversPendingCount++;
            mb.coversUpcomingAmount += c.rate;
        }

        mb.coversList.push({
            sheetRowIndex: c.sheetRowIndex,
            groupName: c.name,
            coveredFor: c.cover,
            date: c.dateYmd,
            dayName: c.dayName,
            time: c.time,
            typeLabel: c.typeLabel,
            status,
            amount: earned,
            expectedAmount: (status === 'pending' || status === 'upcoming') ? c.rate : earned
        });

        if (isInCurrentWeek) {
            if (status === 'done') {
                workedThisWeekCount++;
                workedThisWeekCover++;
                weeklyItems.push({
                    kind: 'cover',
                    groupName: c.name,
                    coveredFor: c.cover,
                    date: c.dateYmd,
                    dayName: c.dayName,
                    time: c.time,
                    typeLabel: c.typeLabel,
                    sessionNumber: null,
                    status: 'done',
                    amount: earned
                });
            } else if (status === 'pending') {
                pendingThisWeekCount++;
                if (c.dateYmd === cairoNow.dateStr) pendingTodayCount++;
                weeklyItems.push({
                    kind: 'cover',
                    groupName: c.name,
                    coveredFor: c.cover,
                    date: c.dateYmd,
                    dayName: c.dayName,
                    time: c.time,
                    typeLabel: c.typeLabel,
                    sessionNumber: null,
                    status: 'pending',
                    amount: 0
                });
            }
        }

        if (c.currentSessionCell !== 'Cover') {
            sessionCellUpdates.push({
                sheetRowIndex: c.sheetRowIndex,
                newValue: 'Cover'
            });
        }

        return {
            sheetRowIndex: c.sheetRowIndex,
            name: c.name,
            coveredFor: c.cover,
            date: c.dateYmd,
            dayName: c.dayName,
            time: c.time,
            typeCanonical: c.typeCanonical,
            typeLabel: c.typeLabel,
            rate: c.rate,
            status,
            amount: earned
        };
    });

    const months = [...monthlyMap.values()]
        .map(m => {
            const grandTotal = m.sessionsAmount + m.coversAmount + m.additionsAmount;
            const expectedRemaining = m.upcomingAmount + m.coversUpcomingAmount;
            const projectedTotal = grandTotal + expectedRemaining;
            const monthKind = m.month > currentMonthYm ? 'future' : (m.month === currentMonthYm ? 'current' : 'past');
            return {
                ...m,
                monthKind,
                grandTotal,
                expectedRemaining,
                projectedTotal,
                sessionsList: m.sessionsList.sort((a, b) => a.date.localeCompare(b.date)),
                coversList: m.coversList.sort((a, b) => a.date.localeCompare(b.date)),
                additionsList: m.additionsList.sort((a, b) => a.date.localeCompare(b.date))
            };
        })
        .sort((a, b) => b.month.localeCompare(a.month));

    const futureProjectedTotal = months
        .filter(m => m.monthKind === 'future')
        .reduce((acc, m) => acc + m.projectedTotal, 0);
    const currentMonthObj = months.find(m => m.month === currentMonthYm) || null;

    weeklyItems.sort((a, b) => a.date.localeCompare(b.date));

    return {
        cairoNow,
        currentWeek,
        currentMonthYm,
        missingHeaders,
        incompleteRows,
        weekly: {
            workedCount: workedThisWeekCount,
            workedOwnCount: workedThisWeekOwn,
            workedCoverCount: workedThisWeekCover,
            pendingCount: pendingThisWeekCount,
            pendingTodayCount,
            items: weeklyItems
        },
        groups: groupsSummary,
        covers: coversSummary,
        months,
        forecast: {
            currentMonthEarned: currentMonthObj ? currentMonthObj.grandTotal : 0,
            currentMonthProjected: currentMonthObj ? currentMonthObj.projectedTotal : 0,
            futureMonthsTotal: futureProjectedTotal
        },
        sessionCellUpdates
    };
}

// ──────────────────────────────────────────────
// Sheet Write Helpers
// ──────────────────────────────────────────────
async function syncSessionCellsToMainTab(sheets, spreadsheetId, mainTabTitle, colMap, updates) {
    if (!updates || updates.length === 0 || colMap.session === undefined) return;
    const colLetter = colIndexToLetter(colMap.session);
    const data = updates.map(u => ({
        range: `'${mainTabTitle}'!${colLetter}${u.sheetRowIndex}`,
        values: [[u.newValue]]
    }));
    await sheets.spreadsheets.values.batchUpdate({
        spreadsheetId,
        requestBody: {
            valueInputOption: 'USER_ENTERED',
            data
        }
    });
}

async function syncMonthlySummaryTab(sheets, spreadsheetId, sheetsList, months) {
    const existingTab = sheetsList.find(s => s.properties?.title === SUMMARY_TAB_NAME);
    const headers = ['Month', 'Label', 'Status', 'Done_Sessions', 'Sessions_Pay', 'Upcoming_Sessions', 'Expected_Remaining', 'My_Covers', 'Covers_Pay', 'WA_Group_Additions', 'Additions_Pay', 'Earned_Total', 'Projected_Total'];
    if (!existingTab) {
        await ensureTabExists(sheets, spreadsheetId, SUMMARY_TAB_NAME, headers);
    }
    const rows = [
        headers,
        ...months.map(m => [
            m.month,
            m.label,
            m.monthKind,
            m.sessionsCount,
            m.sessionsAmount,
            m.upcomingCount,
            m.expectedRemaining,
            m.coversCount,
            m.coversAmount,
            m.additionsCount,
            m.additionsAmount,
            m.grandTotal,
            m.projectedTotal
        ])
    ];

    const curRes = await sheets.spreadsheets.values.get({
        spreadsheetId,
        range: `'${SUMMARY_TAB_NAME}'!A:M`
    }).catch(() => null);
    const curStr = JSON.stringify(curRes?.data?.values || []);
    const nextStr = JSON.stringify(rows.map(r => r.map(String)));
    if (curStr === nextStr) return;

    await sheets.spreadsheets.values.clear({
        spreadsheetId,
        range: `'${SUMMARY_TAB_NAME}'!A:M`
    });
    await sheets.spreadsheets.values.update({
        spreadsheetId,
        range: `'${SUMMARY_TAB_NAME}'!A1:M${rows.length}`,
        valueInputOption: 'USER_ENTERED',
        requestBody: { values: rows }
    });
}

async function ensureMainHeadersExist(sheets, spreadsheetId, mainTabTitle, headerRow, colMap) {
    const missing = MAIN_HEADERS.filter(h => colMap[h] === undefined);
    if (missing.length === 0) return { headerRow, colMap };

    let nextIdx = headerRow.length;
    const batchData = [];
    for (const h of missing) {
        const colLetter = colIndexToLetter(nextIdx);
        colMap[h] = nextIdx;
        headerRow[nextIdx] = h;
        batchData.push({
            range: `'${mainTabTitle}'!${colLetter}1`,
            values: [[h]]
        });
        nextIdx++;
    }
    if (batchData.length > 0) {
        await sheets.spreadsheets.values.batchUpdate({
            spreadsheetId,
            requestBody: { valueInputOption: 'USER_ENTERED', data: batchData }
        });
    }
    return { headerRow, colMap };
}

async function appendRowByHeaders(sheets, spreadsheetId, { name, time, date, type, cover, session }) {
    return withSheetWriteLock(spreadsheetId, async () => {
        const ctx = await readMainTabAndEvents(sheets, spreadsheetId);
        const { mainTabTitle } = ctx;
        const { colMap } = await ensureMainHeadersExist(sheets, spreadsheetId, mainTabTitle, ctx.headerRow, ctx.colMap);

        const maxColIdx = Math.max(...Object.values(colMap));
        const newRow = new Array(maxColIdx + 1).fill('');
        if (colMap.name !== undefined) newRow[colMap.name] = name;
        if (colMap.time !== undefined) newRow[colMap.time] = time || '19:00 - 22:00';
        if (colMap.date !== undefined) newRow[colMap.date] = date;
        if (colMap.type !== undefined) newRow[colMap.type] = type;
        if (colMap.cover !== undefined) newRow[colMap.cover] = cover || '';
        if (colMap.session !== undefined) newRow[colMap.session] = session || '';

        const lastLetter = colIndexToLetter(maxColIdx);
        await sheets.spreadsheets.values.append({
            spreadsheetId,
            range: `'${mainTabTitle}'!A:${lastLetter}`,
            valueInputOption: 'USER_ENTERED',
            requestBody: { values: [newRow] }
        });
    });
}

async function updateIncompleteRowByHeaders(sheets, spreadsheetId, sheetRowIndex, { name, date, type, time, cover }) {
    return withSheetWriteLock(spreadsheetId, async () => {
        const ctx = await readMainTabAndEvents(sheets, spreadsheetId);
        const { mainTabTitle } = ctx;
        const { colMap } = await ensureMainHeadersExist(sheets, spreadsheetId, mainTabTitle, ctx.headerRow, ctx.colMap);

        const batchData = [];
        const pushCell = (colKey, val) => {
            if (val === undefined || colMap[colKey] === undefined) return;
            const colLetter = colIndexToLetter(colMap[colKey]);
            batchData.push({
                range: `'${mainTabTitle}'!${colLetter}${sheetRowIndex}`,
                values: [[String(val)]]
            });
        };

        pushCell('name', name);
        pushCell('date', date);
        pushCell('type', type);
        if (time !== undefined && String(time).trim()) pushCell('time', time);
        if (cover !== undefined) pushCell('cover', cover);

        if (batchData.length > 0) {
            await sheets.spreadsheets.values.batchUpdate({
                spreadsheetId,
                requestBody: { valueInputOption: 'USER_ENTERED', data: batchData }
            });
        }
    });
}

async function upsertPaymentEvent(sheets, spreadsheetId, { groupKey, groupName, occurrenceDate, eventType, coveredBy, notes }) {
    return withSheetWriteLock(spreadsheetId, async () => {
        const evHeaders = ['event_id', 'group_key', 'group_name', 'occurrence_date', 'event_type', 'covered_by', 'notes', 'updated_at'];
        await ensureTabExists(sheets, spreadsheetId, EVENTS_TAB_NAME, evHeaders);

        const res = await sheets.spreadsheets.values.get({
            spreadsheetId,
            range: `'${EVENTS_TAB_NAME}'!A:H`
        });
        const rows = res.data?.values || [];
        const existingIdx = rows.findIndex((r, idx) =>
            idx > 0 &&
            String(r[1] || '').trim() === groupKey &&
            parseSheetDate(r[3]) === occurrenceDate
        );

        const nowIso = new Date().toISOString();
        const eventId = `${getSpreadsheetHashId(spreadsheetId).slice(0, 6)}_${occurrenceDate}_${Date.now()}`;
        const cleanType = String(eventType || 'normal').trim().toLowerCase();

        if (cleanType === 'normal') {
            if (existingIdx > 0) {
                await sheets.spreadsheets.values.clear({
                    spreadsheetId,
                    range: `'${EVENTS_TAB_NAME}'!A${existingIdx + 1}:H${existingIdx + 1}`
                });
            }
            return;
        }

        const rowValues = [
            existingIdx > 0 ? (rows[existingIdx][0] || eventId) : eventId,
            groupKey,
            groupName || '',
            occurrenceDate,
            cleanType,
            coveredBy || '',
            notes || '',
            nowIso
        ];

        if (existingIdx > 0) {
            await sheets.spreadsheets.values.update({
                spreadsheetId,
                range: `'${EVENTS_TAB_NAME}'!A${existingIdx + 1}:H${existingIdx + 1}`,
                valueInputOption: 'USER_ENTERED',
                requestBody: { values: [rowValues] }
            });
        } else {
            await sheets.spreadsheets.values.append({
                spreadsheetId,
                range: `'${EVENTS_TAB_NAME}'!A:H`,
                valueInputOption: 'USER_ENTERED',
                requestBody: { values: [rowValues] }
            });
        }
    });
}

async function getFullPaymentSummary(sheets, spreadsheetId) {
    const ctx = await readMainTabAndEvents(sheets, spreadsheetId);
    const summary = computePaymentDashboard(ctx);

    await withSheetWriteLock(spreadsheetId, async () => {
        if (summary.sessionCellUpdates.length > 0) {
            await syncSessionCellsToMainTab(sheets, spreadsheetId, ctx.mainTabTitle, ctx.colMap, summary.sessionCellUpdates);
        }
        await syncMonthlySummaryTab(sheets, spreadsheetId, ctx.sheetsList, summary.months);
    });

    return {
        ...summary,
        mainTabTitle: ctx.mainTabTitle
    };
}

async function renderPaymentPdfBuffer(html) {
    const puppeteer = require('puppeteer');
    const browser = await puppeteer.launch({
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox']
    });
    try {
        const page = await browser.newPage();
        await page.setJavaScriptEnabled(false);
        await page.setContent(String(html || ''), { waitUntil: 'load' });
        const pdf = await page.pdf({
            format: 'A4',
            printBackground: true,
            margin: { top: '12mm', right: '12mm', bottom: '12mm', left: '12mm' }
        });
        return Buffer.from(pdf);
    } finally {
        await browser.close().catch(() => {});
    }
}

module.exports = {
    EVENTS_TAB_NAME,
    SUMMARY_TAB_NAME,
    MAIN_HEADERS,
    extractSpreadsheetId,
    getServiceAccountEmail,
    getPaymentSheetsClient,
    formatSheetAccessError,
    getSpreadsheetHashId,
    emitPaymentUpdatePing,
    parseSheetDate,
    normalizeSessionType,
    getCairoNow,
    computePaymentDashboard,
    ensureTabExists,
    getFullPaymentSummary,
    appendRowByHeaders,
    updateIncompleteRowByHeaders,
    upsertPaymentEvent,
    renderPaymentPdfBuffer
};
