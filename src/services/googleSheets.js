const { google } = require('googleapis');
const fs = require('fs');
const path = require('path');
const https = require('https');
const state = require('../state');
const {
    normalizePhoneDigits,
    resolveEffectiveSpreadsheetId,
    isGroupTarget,
    extractSpreadsheetId
} = require('../utils/normalizers');

// Helper: Get Google Sheets Client
function getSheetsClient() {
    const credsPath = process.env.GOOGLE_APPLICATION_CREDENTIALS || 'service-account.json';
    const resolvedPath = path.resolve(state.ROOT_DIR, credsPath);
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
                state.io.emit('sheet-tracking-updated', {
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


module.exports = {
    getSheetsClient,
    fetchPublicSheetCsv,
    withSheetWriteLock,
    colIndexToLetter,
    detectSheetColumnsFromRows,
    readSheetRowsPreferServiceAccount,
    updateContactTrackingInSheet,
    fetchRowsAnyWay
};
