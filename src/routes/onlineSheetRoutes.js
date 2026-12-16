const express = require('express');
const state = require('../state');
const { extractSpreadsheetId } = require('../utils/normalizers');
const { getSheetsClient, fetchRowsAnyWay } = require('../services/googleSheets');

const router = express.Router();
const ONLINE_SHEET_ID = state.ONLINE_SHEET_ID;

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

router.get('/api/online-sheet/groups', handleGetOnlineSheetGroups);
router.post('/api/online-sheet/groups', handleGetOnlineSheetGroups);

// POST /api/online-sheet/add  — append a new group row to the sheet (optional)
router.post('/api/online-sheet/add', async (req, res) => {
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


module.exports = router;
