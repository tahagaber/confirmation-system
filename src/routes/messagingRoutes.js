const express = require('express');
const state = require('../state');
const {
    normalizePhoneDigits,
    normalizePhoneNumber,
    normalizeUsername,
    normalizeDisplayNameForMatch,
    normalizeLidValue,
    formatLocalTimestamp,
    resolveEffectiveSpreadsheetId,
    isGroupTarget,
    extractSpreadsheetId,
    parseSpintax
} = require('../utils/normalizers');
const {
    getSheetsClient,
    detectSheetColumnsFromRows,
    readSheetRowsPreferServiceAccount,
    updateContactTrackingInSheet,
    fetchRowsAnyWay
} = require('../services/googleSheets');
const {
    getWhatsAppUserMetadata,
    resolveTargetJid,
    resolveGroupAndFetchMembers
} = require('../services/whatsapp');
const { runBulkSender } = require('../services/bulkSender');

const router = express.Router();

// REST Endpoint: Update Google Sheet Status & Comment
router.post('/api/update-sheet-record', async (req, res) => {
    const { spreadsheetId, sheetRowIndex, status, comment } = req.body;
    if (!spreadsheetId || !sheetRowIndex) {
        return res.status(400).json({ error: 'spreadsheetId and sheetRowIndex are required.' });
    }
    const cleanId = extractSpreadsheetId(spreadsheetId);
    if (cleanId) state.activePrimarySpreadsheetId = cleanId;

    // Update in memory state.currentJob list if active
    if (state.currentJob && state.currentJob.list) {
        const target = state.currentJob.list.find(i => i.sheetRowIndex === parseInt(sheetRowIndex, 10));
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
router.post('/api/send-single-message', async (req, res) => {
    const { phone, name, message, spreadsheetId } = req.body;
    if (!phone || !message) {
        return res.status(400).json({ error: 'Phone number/Group link and message text are required.' });
    }
    if (state.wwebStatus !== 'ready') {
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
        
        await state.wwebClient.sendMessage(wwebJid, textToSend);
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
router.post('/api/send-group-mention', async (req, res) => {
    const { groupTarget, message, absentList } = req.body;
    if (!groupTarget || !message) {
        return res.status(400).json({ error: 'Group link/target and message text are required.' });
    }
    if (state.wwebStatus !== 'ready') {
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
        if (participants.length > 0 && typeof state.wwebClient.getContactLidAndPhone === 'function') {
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
                    const pairs = await state.wwebClient.getContactLidAndPhone(chunkIds);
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
            if (isLidGroup && typeof state.wwebClient.getContactLidAndPhone === 'function') {
                const jidsToLookup = absentList
                    .map(it => normalizePhoneDigits(it.phone))
                    .filter(Boolean)
                    .map(d => `${d}@c.us`);
                for (let s = 0; s < jidsToLookup.length; s += 15) {
                    const chunk = jidsToLookup.slice(s, s + 15);
                    try {
                        const pairs = await state.wwebClient.getContactLidAndPhone(chunk);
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
        await state.wwebClient.sendMessage(groupJid, finalMessage, options);
        console.log(`[Absent Mention] Successfully sent attendance mention report to group ${groupJid}`);
        res.json({ success: true, count: mentionJids.length, message: 'Mention message sent to WhatsApp group successfully!' });
    } catch (err) {
        console.error('Failed to send group mention:', err.message);
        res.status(500).json({ error: 'Failed to send group mention: ' + err.message });
    }
});


// REST Endpoint: Cancel Private Messages to Absent List
router.post('/api/cancel-private-absent', (req, res) => {
    state.cancelPrivateAbsent = true;
    res.json({ success: true, message: 'Private messaging cancellation requested.' });
});

// REST Endpoint: Send Private Messages to Absent List (with delay)
router.post('/api/send-private-absent', async (req, res) => {
    const { absentList, messageTemplate, minDelaySec, maxDelaySec, spreadsheetId } = req.body;
    if (!absentList || !Array.isArray(absentList) || absentList.length === 0) {
        return res.status(400).json({ error: 'absentList is required and must be a non-empty array.' });
    }
    if (!messageTemplate) {
        return res.status(400).json({ error: 'messageTemplate is required.' });
    }
    if (state.wwebStatus !== 'ready') {
        return res.status(400).json({ error: 'WhatsApp client is not connected. Scan QR code first.' });
    }
    if (state.isPrivateAbsentJobRunning) {
        return res.status(400).json({ error: 'Another private messaging batch is already in progress.' });
    }

    const effSheetId = resolveEffectiveSpreadsheetId(spreadsheetId);
    if (effSheetId) state.activePrimarySpreadsheetId = effSheetId;

    const minD = Math.max(3, Number(minDelaySec) || 8);
    const maxD = Math.max(minD, Number(maxDelaySec) || 16);

    state.isPrivateAbsentJobRunning = true;
    state.cancelPrivateAbsent = false;

    // Run in background — respond immediately so UI doesn't hang
    res.json({ success: true, message: `Private messaging started for ${absentList.length} absent members. Check the system log for live progress.` });

    // Background async loop
    (async () => {
        let sent = 0, failed = 0;
        try {
            for (let i = 0; i < absentList.length; i++) {
                if (state.cancelPrivateAbsent) {
                    console.log('[Private Absent] Cancelled by user.');
                    state.io.emit('private-absent-progress', { index: i, total: absentList.length, status: 'cancelled', sent, failed });
                    break;
                }

                const person = absentList[i];
                const wwebJid = normalizePhoneNumber(person.phone);
                if (!wwebJid) {
                    console.log(`[Private Absent] Skipping ${person.name}: invalid phone.`);
                    state.io.emit('private-absent-progress', { index: i, total: absentList.length, name: person.name, status: 'skipped', sent, failed });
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
                        if (typeof state.wwebClient.isRegisteredUser === 'function') {
                            isReg = await state.wwebClient.isRegisteredUser(wwebJid);
                        }
                    } catch (_) {}

                    if (!isReg) {
                        console.log(`[Private Absent] ${person.name}: No WhatsApp account.`);
                        failed++;
                        state.io.emit('private-absent-progress', { index: i, total: absentList.length, name: person.name, status: 'no_whatsapp', sent, failed });
                    } else {
                        await state.wwebClient.sendMessage(wwebJid, msg);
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
                        state.io.emit('private-absent-progress', {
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
                    state.io.emit('private-absent-progress', { index: i, total: absentList.length, name: person.name, status: 'failed', error: err.message, sent, failed });
                }

                // Delay between messages (skip after last)
                if (i < absentList.length - 1 && !state.cancelPrivateAbsent) {
                    const delaySec = Math.floor(Math.random() * (maxD - minD + 1)) + minD;
                    console.log(`[Private Absent] Waiting ${delaySec}s before next message...`);
                    state.io.emit('private-absent-progress', { index: i, total: absentList.length, name: person.name, status: 'delay', delaySec, sent, failed });
                    for (let d = 0; d < delaySec; d++) {
                        if (state.cancelPrivateAbsent) break;
                        await new Promise(resolve => setTimeout(resolve, 1000));
                    }
                }
            }
        } finally {
            state.isPrivateAbsentJobRunning = false;
        }

        if (!state.cancelPrivateAbsent) {
            console.log(`[Private Absent] Done. Sent: ${sent}, Failed: ${failed}`);
            state.io.emit('private-absent-progress', { index: absentList.length, total: absentList.length, status: 'complete', sent, failed });
        }
    })();
});

// REST Endpoint: Batch Update Attendance to Google Sheet
router.post('/api/batch-update-attendance', async (req, res) => {
    const { spreadsheetId, updates } = req.body;
    if (!spreadsheetId || !Array.isArray(updates) || updates.length === 0) {
        return res.status(400).json({ error: 'spreadsheetId and updates array are required.' });
    }
    const cleanId = extractSpreadsheetId(spreadsheetId);
    if (cleanId) state.activePrimarySpreadsheetId = cleanId;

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
router.post('/api/logout-whatsapp', async (req, res) => {
    try {
        state.wwebStatus = 'disconnected';
        state.io.emit('whatsapp-status', { status: 'disconnected', reason: 'User requested session logout' });
        
        try {
            await state.wwebClient.logout();
        } catch (e) {
            console.log('Client logout warning:', e.message);
        }

        console.log('Resetting WhatsApp client session...');
        state.wwebStatus = 'connecting';
        state.io.emit('whatsapp-status', { status: 'connecting' });
        
        setTimeout(() => {
            state.wwebClient.initialize().catch(err => {
                console.error('Failed to re-initialize WhatsApp client:', err);
                state.wwebStatus = 'disconnected';
                state.io.emit('whatsapp-status', { status: 'disconnected', error: err.message });
            });
        }, 2000);

        res.json({ success: true, message: 'WhatsApp session reset initialized. New QR code incoming...' });
    } catch (err) {
        res.status(500).json({ error: err.message || 'Failed to logout WhatsApp session.' });
    }
});

// REST Endpoints
router.get('/api/status', (req, res) => {
    res.json({ whatsapp: state.wwebStatus, job: state.currentJob });
});

// REST Endpoint: Get User's Joined WhatsApp Groups
router.get('/api/groups', async (req, res) => {
    if (state.wwebStatus !== 'ready') {
        return res.status(400).json({ error: 'WhatsApp client is not connected.' });
    }

    try {
        const chats = await state.wwebClient.getChats();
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
router.post('/api/preview-sheet', async (req, res) => {
    const { spreadsheetId, range } = req.body;
    if (!spreadsheetId) {
        return res.status(400).json({ error: 'Spreadsheet URL or ID is required.' });
    }

    try {
        const cleanId = extractSpreadsheetId(spreadsheetId);
        if (cleanId) state.activePrimarySpreadsheetId = cleanId;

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
router.post('/api/send-custom-list', async (req, res) => {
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

    if (state.wwebStatus !== 'ready') {
        return res.status(400).json({ error: 'WhatsApp client is not connected. Scan QR code first.' });
    }

    if (state.currentJob.isRunning) {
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

    state.currentJob = {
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
    state.io.emit('job-status', { type: 'start', job: state.currentJob });
    res.json({ success: true, job: state.currentJob });
});


module.exports = router;
