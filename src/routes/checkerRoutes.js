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
    parseSpintax
} = require('../utils/normalizers');
const {
    detectSheetColumnsFromRows,
    readSheetRowsPreferServiceAccount,
    updateContactTrackingInSheet
} = require('../services/googleSheets');
const {
    getWhatsAppUsersMetadataBatch,
    getWhatsAppUserMetadata,
    safeListJoinedWhatsAppGroups,
    resolveGroupAndFetchMembers
} = require('../services/whatsapp');

const router = express.Router();

router.get('/api/checker/groups', async (req, res) => {
    if (state.wwebStatus !== 'ready') {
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
router.post('/api/checker/group-invite', async (req, res) => {
    if (state.wwebStatus !== 'ready') {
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
router.post('/api/checker/check', async (req, res) => {
    if (state.wwebStatus !== 'ready') {
        return res.status(400).json({ error: 'WhatsApp client is not connected. Scan QR code first.' });
    }

    const { groupTarget, spreadsheetId, contacts: frontendContacts, extraInput } = req.body || {};
    if (!groupTarget || (!groupTarget.jid && !groupTarget.link && !groupTarget.name)) {
        return res.status(400).json({ error: 'Please select or enter a WhatsApp group to check.' });
    }

    try {
        const group = await resolveGroupAndFetchMembers(groupTarget);
        const effSheetId = resolveEffectiveSpreadsheetId(spreadsheetId);
        if (effSheetId) state.activePrimarySpreadsheetId = effSheetId;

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

        // Build Multi-Key Lookup Indexes and resolve hidden-phone @lid participants (without redundant slow sequential roundtrips)
        const participants = group.participants;
        if (typeof state.wwebClient.getContactLidAndPhone === 'function') {
            const unresolvedPartIdxs = [];
            participants.forEach((p, idx) => {
                if ((!p.phone && p.cleanLid.serialized) || (p.phone && !p.cleanLid.serialized)) {
                    unresolvedPartIdxs.push(idx);
                }
            });
            const MAX_LIVE_PARTICIPANT_LIDS = Math.min(unresolvedPartIdxs.length, 150);
            for (let start = 0; start < MAX_LIVE_PARTICIPANT_LIDS; start += 25) {
                const chunkIdxs = unresolvedPartIdxs.slice(start, start + 25);
                const chunkIds = chunkIdxs.map(idx => {
                    const p = participants[idx];
                    return (!p.phone && p.cleanLid.serialized) ? p.cleanLid.serialized : `${p.phone}@c.us`;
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
                            if (!targetP.cleanLid.serialized && pair.lid) {
                                targetP.lid = pair.lid;
                                targetP.cleanLid = normalizeLidValue(pair.lid);
                            }
                        });
                    }
                } catch (_) {}
            }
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

        // Second smart pass: batch resolve LIDs for still-unmatched contacts with phone numbers
        if (typeof state.wwebClient.getContactLidAndPhone === 'function') {
            const unmatchedIndices = [];
            checkContacts.forEach((c, i) => {
                if (!matches[i] && c.normalizedPhone) {
                    unmatchedIndices.push(i);
                }
            });

            const CHUNK_SIZE = 25;
            for (let start = 0; start < unmatchedIndices.length; start += CHUNK_SIZE) {
                const chunkIdxs = unmatchedIndices.slice(start, start + CHUNK_SIZE);
                const chunkJids = chunkIdxs.map(idx => `${checkContacts[idx].normalizedPhone}@c.us`);
                try {
                    const resolvedPairs = await state.wwebClient.getContactLidAndPhone(chunkJids);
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

        // Single fast parallel batch hydration for ONLY:
        // (a) unmatched participants missing a display/saved name, and
        // (b) unmatched sheet contacts missing LID/Username/DisplayName
        const matchedSoFar = new Set(matches.filter(Boolean).map(m => m.idx));
        const partJidsToHydrate = [];
        const partIdxByJid = new Map();
        participants.forEach((p, idx) => {
            if (p.isMe || matchedSoFar.has(idx)) return;
            if (!p.savedName && !p.displayName) {
                const jid = p.phone ? `${p.phone}@c.us` : (p.cleanLid.serialized || p.rawId);
                if (jid) {
                    partJidsToHydrate.push(jid);
                    partIdxByJid.set(jid, idx);
                }
            }
        });

        const contactJidsToHydrate = [];
        const contactIdxByJid = new Map();
        checkContacts.forEach((c, i) => {
            if (!matches[i] && (c.normalizedPhone || c.waLid) && (!c.waDisplayName || !c.waLid || !c.waUsername)) {
                const jid = c.normalizedPhone ? `${c.normalizedPhone}@c.us` : c.waLid;
                if (jid) {
                    contactJidsToHydrate.push(jid);
                    contactIdxByJid.set(jid, i);
                }
            }
        });

        const combinedBatchJids = [...partJidsToHydrate, ...contactJidsToHydrate];
        if (combinedBatchJids.length > 0) {
            const batchMetaMap = await getWhatsAppUsersMetadataBatch(combinedBatchJids);
            for (const [jid, idx] of partIdxByJid.entries()) {
                const meta = batchMetaMap.get(jid);
                if (!meta) continue;
                const p = participants[idx];
                if (meta.savedName && !p.savedName) p.savedName = meta.savedName;
                if (meta.displayName && !p.displayName) p.displayName = meta.displayName;
                if (meta.username && !p.cleanUsername) {
                    p.username = meta.username;
                    p.cleanUsername = normalizeUsername(meta.username);
                }
                if (meta.lid && !p.cleanLid.serialized) {
                    p.lid = meta.lid;
                    p.cleanLid = normalizeLidValue(meta.lid);
                }
                if (meta.pn && !p.phone) {
                    const digits = normalizePhoneDigits(String(meta.pn).replace(/@.+$/, ''));
                    if (digits) p.phone = digits;
                }
            }
            for (const [jid, contactIdx] of contactIdxByJid.entries()) {
                const meta = batchMetaMap.get(jid);
                if (!meta) continue;
                const c = checkContacts[contactIdx];
                if (meta.username && !c.waUsername) c.waUsername = normalizeUsername(meta.username);
                if (meta.lid && !c.waLid) c.waLid = normalizeLidValue(meta.lid).serialized;
                if (meta.displayName && !c.waDisplayName) c.waDisplayName = meta.displayName;
                const retry = findGroupParticipantMatch(c);
                if (retry) matches[contactIdx] = retry;
            }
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
        const myPhoneDigits = normalizePhoneDigits(state.wwebClient.info?.wid?.user || '');
        const notIncluded = [];
        participants.forEach((p, idx) => {
            const isSelfAfterResolve = Boolean(p.isMe || (myPhoneDigits && p.phone && p.phone === myPhoneDigits));
            if (matchedParticipantIndices.has(idx) || isSelfAfterResolve) return;
            const displayIdentifier = p.phone || p.lid || p.rawId;
            const fallbackLabel = p.username ? `@${p.username}` : (p.phone ? `+${p.phone}` : (p.lid || p.rawId || 'WhatsApp Contact'));
            const bestName = p.savedName || p.displayName || fallbackLabel;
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
router.post('/api/checker/cancel-invites', (req, res) => {
    state.cancelCheckerInvite = true;
    res.json({ success: true, message: 'Invite messaging stop requested.' });
});

// POST /api/checker/send-invites — Send group link via private DM to Not Found members with delay & Sheet tracking
router.post('/api/checker/send-invites', async (req, res) => {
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
    if (state.wwebStatus !== 'ready') {
        return res.status(400).json({ error: 'WhatsApp client is not connected. Scan QR code first.' });
    }
    if (state.isCheckerInviteJobRunning) {
        return res.status(400).json({ error: 'Another invite dispatch job is already running.' });
    }

    const effSheetId = resolveEffectiveSpreadsheetId(spreadsheetId);
    if (effSheetId) state.activePrimarySpreadsheetId = effSheetId;

    const minD = Math.max(3, Number(minDelaySec) || 8);
    const maxD = Math.max(minD, Number(maxDelaySec) || 16);
    const fixedD = Math.max(3, Number(safetyDelaySec) || 8);
    const restAfter = Math.max(0, Number(pauseAfterCount) || 0);
    const restDur = Math.max(0, Number(pauseDurationSec) || 0);
    const mode = delayMode === 'fixed' ? 'fixed' : 'random';
    const jitter = useJitter !== undefined ? Boolean(useJitter) : true;

    state.isCheckerInviteJobRunning = true;
    state.cancelCheckerInvite = false;

    res.json({
        success: true,
        message: `Sending group invites privately to ${targets.length} member(s). Check live progress below.`
    });

    (async () => {
        let sent = 0;
        let failed = 0;
        try {
            for (let i = 0; i < targets.length; i++) {
                if (state.cancelCheckerInvite) {
                    console.log('[Checker Invites] Cancelled by user.');
                    state.io.emit('checker-invite-progress', { index: i, total: targets.length, status: 'cancelled', sent, failed });
                    break;
                }

                const person = targets[i];
                let wwebJid = normalizePhoneNumber(person.phone);
                if (!wwebJid && person.waLid && String(person.waLid).includes('@lid')) {
                    wwebJid = String(person.waLid).trim();
                }

                if (!wwebJid) {
                    failed++;
                    state.io.emit('checker-invite-progress', {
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
                    if (wwebJid.endsWith('@c.us') && typeof state.wwebClient.isRegisteredUser === 'function') {
                        try { isReg = await state.wwebClient.isRegisteredUser(wwebJid); } catch (_) {}
                    }

                    if (!isReg) {
                        failed++;
                        console.log(`[Checker Invites] ${person.name}: No WhatsApp account.`);
                        state.io.emit('checker-invite-progress', {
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
                        await state.wwebClient.sendMessage(wwebJid, msg);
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
                        state.io.emit('checker-invite-progress', {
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
                    state.io.emit('checker-invite-progress', {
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
                if (i < targets.length - 1 && !state.cancelCheckerInvite) {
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
                    state.io.emit('checker-invite-progress', {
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
                        if (state.cancelCheckerInvite) break;
                        await new Promise(resolve => setTimeout(resolve, 1000));
                    }
                }
            }
        } finally {
            state.isCheckerInviteJobRunning = false;
        }

        if (!state.cancelCheckerInvite) {
            console.log(`[Checker Invites] Done. Sent: ${sent}, Failed: ${failed}`);
            state.io.emit('checker-invite-progress', {
                index: targets.length,
                total: targets.length,
                status: 'complete',
                sent,
                failed
            });
        }
    })();
});


module.exports = router;
