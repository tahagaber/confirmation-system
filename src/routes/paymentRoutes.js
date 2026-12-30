const express = require('express');
const {
    EVENTS_TAB_NAME,
    extractSpreadsheetId,
    getServiceAccountEmail,
    getPaymentSheetsClient,
    formatSheetAccessError,
    getSpreadsheetHashId,
    emitPaymentUpdatePing,
    parseSheetDate,
    normalizeSessionType,
    ensureTabExists,
    getFullPaymentSummary,
    appendRowByHeaders,
    updateIncompleteRowByHeaders,
    upsertPaymentEvent,
    renderPaymentPdfBuffer
} = require('../services/paymentService');

const router = express.Router();

// Public config: returns ONLY the Service Account email (no hardcoded sheets)
router.get('/api/payment/config', (req, res) => {
    const email = getServiceAccountEmail();
    res.json({
        success: true,
        serviceAccountEmail: email
    });
});

// Connect to user's private Google Sheet
router.post('/api/payment/connect', async (req, res) => {
    const { sheetUrl, spreadsheetId: rawId } = req.body || {};
    const spreadsheetId = extractSpreadsheetId(rawId || sheetUrl);

    if (!spreadsheetId) {
        return res.status(400).json({ error: 'Please enter a valid Google Sheet URL or ID.' });
    }

    try {
        const sheets = getPaymentSheetsClient();
        await ensureTabExists(sheets, spreadsheetId, EVENTS_TAB_NAME, [
            'event_id', 'group_key', 'group_name', 'occurrence_date', 'event_type', 'covered_by', 'notes', 'updated_at'
        ]);
        const summary = await getFullPaymentSummary(sheets, spreadsheetId);

        res.json({
            success: true,
            spreadsheetId,
            sheetHash: getSpreadsheetHashId(spreadsheetId),
            summary
        });
    } catch (err) {
        console.error('[Payment Connect Error]', err.message);
        res.status(400).json({ error: formatSheetAccessError(err) });
    }
});

// Validate spreadsheetId on each payment request
function requirePaymentSheet(req, res, next) {
    const rawId = req.body?.spreadsheetId || req.body?.sheetUrl || req.headers['x-payment-sheet'];
    const spreadsheetId = extractSpreadsheetId(rawId);

    if (!spreadsheetId) {
        return res.status(400).json({ error: 'Missing Google Sheet URL or ID.', code: 'NO_SHEET' });
    }

    try {
        req.paymentSheets = getPaymentSheetsClient();
        req.paymentSpreadsheetId = spreadsheetId;
        next();
    } catch (err) {
        res.status(500).json({ error: formatSheetAccessError(err) });
    }
}

// Get full computed Payment dashboard + sync Main session column & Monthly tab
router.post('/api/payment/summary', requirePaymentSheet, async (req, res) => {
    try {
        const summary = await getFullPaymentSummary(req.paymentSheets, req.paymentSpreadsheetId);
        res.json({
            success: true,
            spreadsheetId: req.paymentSpreadsheetId,
            sheetHash: getSpreadsheetHashId(req.paymentSpreadsheetId),
            summary
        });
    } catch (err) {
        console.error('[Payment Summary Error]', err.message);
        res.status(500).json({ error: formatSheetAccessError(err) });
    }
});

// Add new own group (cover is empty) -> auto-grants one-time addition bonus in first session's month
router.post('/api/payment/add-group', requirePaymentSheet, async (req, res) => {
    const { name, date, type, time } = req.body || {};
    const cleanName = String(name || '').trim();
    const parsedDate = parseSheetDate(date);
    const parsedType = normalizeSessionType(type);

    if (!cleanName || !parsedDate || !parsedType) {
        return res.status(400).json({ error: 'Group Name, Start Date, and Type (Single or Merge) are required.' });
    }

    try {
        await appendRowByHeaders(req.paymentSheets, req.paymentSpreadsheetId, {
            name: cleanName,
            time: String(time || '').trim() || '19:00 - 22:00',
            date: parsedDate,
            type: parsedType.label,
            cover: '',
            session: '0/10'
        });

        const summary = await getFullPaymentSummary(req.paymentSheets, req.paymentSpreadsheetId);
        emitPaymentUpdatePing(req.paymentSpreadsheetId);
        res.json({ success: true, summary });
    } catch (err) {
        console.error('[Payment Add Group Error]', err.message);
        res.status(500).json({ error: formatSheetAccessError(err) });
    }
});

// "I Covered Here" — Add cover session (counts once on exact date, 200/300, no 10-session count, no addition bonus)
router.post('/api/payment/add-cover', requirePaymentSheet, async (req, res) => {
    const { name, cover, date, type, time } = req.body || {};
    const cleanName = String(name || '').trim();
    const cleanCover = String(cover || '').trim();
    const parsedDate = parseSheetDate(date);
    const parsedType = normalizeSessionType(type);

    if (!cleanName || !cleanCover || !parsedDate || !parsedType) {
        return res.status(400).json({ error: 'Group Name, Covered For, Date, and Type are required.' });
    }

    try {
        await appendRowByHeaders(req.paymentSheets, req.paymentSpreadsheetId, {
            name: cleanName,
            time: String(time || '').trim() || '19:00 - 22:00',
            date: parsedDate,
            type: parsedType.label,
            cover: cleanCover,
            session: 'Cover'
        });

        const summary = await getFullPaymentSummary(req.paymentSheets, req.paymentSpreadsheetId);
        emitPaymentUpdatePing(req.paymentSpreadsheetId);
        res.json({ success: true, summary });
    } catch (err) {
        console.error('[Payment Add Cover Error]', err.message);
        res.status(500).json({ error: formatSheetAccessError(err) });
    }
});

// Complete an incomplete Sheet row (missing name, date, or type) directly from UI
router.post('/api/payment/complete-row', requirePaymentSheet, async (req, res) => {
    const { sheetRowIndex, name, date, type, time, cover } = req.body || {};
    const cleanName = String(name || '').trim();
    const parsedDate = parseSheetDate(date);
    const parsedType = normalizeSessionType(type);

    if (!sheetRowIndex || !cleanName || !parsedDate || !parsedType) {
        return res.status(400).json({ error: 'Please provide valid Name, Date, and Type to complete this row.' });
    }

    try {
        await updateIncompleteRowByHeaders(req.paymentSheets, req.paymentSpreadsheetId, Number(sheetRowIndex), {
            name: cleanName,
            date: parsedDate,
            type: parsedType.label,
            time,
            cover
        });

        const summary = await getFullPaymentSummary(req.paymentSheets, req.paymentSpreadsheetId);
        emitPaymentUpdatePing(req.paymentSpreadsheetId);
        res.json({ success: true, summary });
    } catch (err) {
        console.error('[Payment Complete Row Error]', err.message);
        res.status(500).json({ error: formatSheetAccessError(err) });
    }
});

// Set/Clear session occurrence event: normal | cancelled | covered_by_other
router.post('/api/payment/event', requirePaymentSheet, async (req, res) => {
    const { groupKey, groupName, occurrenceDate, eventType, coveredBy, notes } = req.body || {};
    const cleanDate = parseSheetDate(occurrenceDate);
    const cleanType = String(eventType || 'normal').trim().toLowerCase();

    if (!groupKey || !cleanDate || !['normal', 'cancelled', 'covered_by_other'].includes(cleanType)) {
        return res.status(400).json({ error: 'Invalid or incomplete session event payload.' });
    }
    if (cleanType === 'covered_by_other' && !String(coveredBy || '').trim()) {
        return res.status(400).json({ error: 'Please enter the name of who covered for you.' });
    }

    try {
        await upsertPaymentEvent(req.paymentSheets, req.paymentSpreadsheetId, {
            groupKey,
            groupName,
            occurrenceDate: cleanDate,
            eventType: cleanType,
            coveredBy: cleanType === 'covered_by_other' ? String(coveredBy).trim() : '',
            notes: String(notes || '').trim()
        });

        const summary = await getFullPaymentSummary(req.paymentSheets, req.paymentSpreadsheetId);
        emitPaymentUpdatePing(req.paymentSpreadsheetId);
        res.json({ success: true, summary });
    } catch (err) {
        console.error('[Payment Event Error]', err.message);
        res.status(500).json({ error: formatSheetAccessError(err) });
    }
});

// Download Payment Report as a real .pdf file via headless Chromium
router.post('/api/payment/pdf', express.json({ limit: '5mb' }), async (req, res) => {
    const { html, filename } = req.body || {};
    if (!html || typeof html !== 'string' || html.length < 50) {
        return res.status(400).json({ error: 'Invalid PDF HTML payload.' });
    }
    const safeName = String(filename || 'Payment_Report.pdf')
        .replace(/[^a-zA-Z0-9._-]/g, '_')
        .replace(/_+/g, '_');
    const finalName = safeName.toLowerCase().endsWith('.pdf') ? safeName : `${safeName}.pdf`;

    try {
        const pdfBuffer = await renderPaymentPdfBuffer(html);
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="${finalName}"`);
        res.setHeader('Content-Length', pdfBuffer.length);
        return res.send(pdfBuffer);
    } catch (err) {
        console.error('[Payment PDF Export Error]', err.message);
        return res.status(500).json({ error: 'Failed to generate PDF file: ' + err.message });
    }
});

module.exports = router;
