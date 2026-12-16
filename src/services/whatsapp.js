const fs = require('fs');
const path = require('path');
const QRCode = require('qrcode');
const qrcodeTerminal = require('qrcode-terminal');
const { Client, LocalAuth } = require('whatsapp-web.js');
const state = require('../state');
const {
    normalizePhoneDigits,
    normalizePhoneNumber,
    normalizeUsername,
    normalizeLidValue,
    normalizeGroupTitle,
    extractInviteCodeFromLink
} = require('../utils/normalizers');

function createWhatsAppClient() {
    console.log('System Taha: Initializing WhatsApp Web Client...');
    state.wwebStatus = 'connecting';
    state.io.emit('whatsapp-status', { status: 'connecting' });

    state.wwebClient = new Client({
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
    state.wwebClient.on('qr', async (qr) => {
        state.wwebStatus = 'qr';
        state.lastQrCode = qr;
        console.log('\n--- WhatsApp QR Code Received ---');
        console.log('Scan QR code to authenticate:');
        qrcodeTerminal.generate(qr, { small: true });
        console.log('---------------------------------\n');
        
        try {
            const qrDataUrl = await QRCode.toDataURL(qr, { width: 300, margin: 2 });
            state.io.emit('whatsapp-status', { status: 'qr', qr, qrDataUrl });
        } catch (err) {
            console.error('Failed to generate QR data URL:', err);
            state.io.emit('whatsapp-status', { status: 'qr', qr });
        }
    });

    state.wwebClient.on('ready', () => {
        state.wwebStatus = 'ready';
        state.lastQrCode = '';
        console.log('System Taha: WhatsApp Web Client is connected and ready!');
        state.io.emit('whatsapp-status', { status: 'ready' });
    });

    state.wwebClient.on('authenticated', () => {
        console.log('WhatsApp authenticated successfully.');
    });

    state.wwebClient.on('auth_failure', (msg) => {
        state.wwebStatus = 'disconnected';
        console.error('WhatsApp authentication failure:', msg);
        state.io.emit('whatsapp-status', { status: 'disconnected', error: msg });
    });

    state.wwebClient.on('disconnected', async (reason) => {
        state.wwebStatus = 'disconnected';
        console.log('WhatsApp client disconnected:', reason);
        state.io.emit('whatsapp-status', { status: 'disconnected', reason });

        // Auto-cleanup: remove stale lockfile left by Chromium/Puppeteer on hard disconnect
        const lockfilePath = path.join(state.ROOT_DIR, '.wwebjs_auth', 'session', 'lockfile');
        try {
            if (fs.existsSync(lockfilePath)) {
                fs.unlinkSync(lockfilePath);
                console.log('System Taha: Stale lockfile removed after disconnect.');
            }
        } catch (lockErr) {
            console.log('System Taha: Could not remove lockfile (non-critical):', lockErr.message);
        }
    });

    state.wwebClient.initialize().catch(err => {
        console.error('Failed to initialize WhatsApp client:', err.message);
        state.wwebStatus = 'disconnected';
        state.io.emit('whatsapp-status', { status: 'disconnected', error: err.message });

        // Auto-cleanup stale lockfile on init failure (EBUSY / EPERM errors)
        if (err.message && (err.message.includes('EBUSY') || err.message.includes('lockfile') || err.message.includes('EPERM'))) {
            const lockfilePath = path.join(state.ROOT_DIR, '.wwebjs_auth', 'session', 'lockfile');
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
            if (state.wwebStatus === 'disconnected') {
                createWhatsAppClient();
            }
        }, 5000);
    });
}


// Helper: Fetch WhatsApp contact metadata (username, LID, phone, display name) safely
async function getWhatsAppUserMetadata(jid) {
    const result = { username: '', lid: '', pn: '', displayName: '' };
    if (!state.wwebClient || state.wwebStatus !== 'ready' || !jid || String(jid).endsWith('@g.us')) {
        return result;
    }

    try {
        if (state.wwebClient.pupPage) {
            const evaluated = await state.wwebClient.pupPage.evaluate(async (userId) => {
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
        if (!result.lid && typeof state.wwebClient.getContactLidAndPhone === 'function') {
            const pair = await state.wwebClient.getContactLidAndPhone([jid]);
            if (Array.isArray(pair) && pair[0]) {
                if (pair[0].lid) result.lid = pair[0].lid;
                if (!result.pn && pair[0].pn) result.pn = pair[0].pn;
            }
        }
    } catch (_) {}

    try {
        if (!result.displayName && typeof state.wwebClient.getContactById === 'function') {
            const c = await state.wwebClient.getContactById(jid).catch(() => null);
            if (c) {
                result.displayName = c.pushname || c.verifiedName || c.name || c.shortName || '';
            }
            if (!result.displayName && result.lid && result.lid !== jid) {
                const cLid = await state.wwebClient.getContactById(result.lid).catch(() => null);
                if (cLid) {
                    result.displayName = cLid.pushname || cLid.verifiedName || cLid.name || cLid.shortName || '';
                }
            }
        }
        if (!result.displayName && typeof state.wwebClient.getChatById === 'function') {
            const ch = await state.wwebClient.getChatById(jid).catch(() => null);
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

// Fast batched metadata resolver (single pupPage.evaluate roundtrip, parallel Promise.allSettled)
async function getWhatsAppUsersMetadataBatch(jids) {
    const outMap = new Map();
    if (!state.wwebClient || state.wwebStatus !== 'ready' || !state.wwebClient.pupPage || !Array.isArray(jids) || jids.length === 0) {
        return outMap;
    }

    const uniqueJids = [...new Set(jids.map(j => String(j || '').trim()).filter(j => j && !j.endsWith('@g.us')))];
    if (uniqueJids.length === 0) return outMap;

    const BATCH_LIMIT = Math.min(uniqueJids.length, 45);
    const targetJids = uniqueJids.slice(0, BATCH_LIMIT);

    try {
        const evaluatedList = await state.wwebClient.pupPage.evaluate(async (idList) => {
            const WidFactory = window.require('WAWebWidFactory');
            const Collections = window.require('WAWebCollections');
            const ContactCol = Collections.Contact;
            const ChatCol = Collections.Chat;
            const BizCol = Collections.BusinessProfile;
            let ApiContact = null;
            let ContactGetters = null;
            try { ApiContact = window.require('WAWebApiContact'); } catch (_) {}
            try { ContactGetters = window.require('WAWebContactGetters'); } catch (_) {}

            const isPlaceholder = (val) => {
                const s = String(val || '').trim().toLowerCase();
                return !s || s === 'unknown user' || s === 'unknown' || s === '~' || /^\+?\d[\d\s-]+$/.test(s);
            };

            const resolveOne = async (userId) => {
                const out = { key: userId, username: '', lid: '', pn: '', displayName: '', savedName: '' };
                try {
                    const wid = WidFactory.createWid(userId);
                    let lidWid = wid.server === 'lid' ? wid : null;
                    let phoneWid = wid.server !== 'lid' ? wid : null;

                    if (ApiContact) {
                        try {
                            if (!lidWid && typeof ApiContact.getCurrentLid === 'function') lidWid = ApiContact.getCurrentLid(wid);
                            if (!phoneWid && typeof ApiContact.getPhoneNumber === 'function') phoneWid = ApiContact.getPhoneNumber(wid);
                        } catch (_) {}
                    }

                    const cands = [phoneWid, wid, lidWid].filter(Boolean);
                    if (ApiContact && typeof ApiContact.getAlternateUserWid === 'function') {
                        try {
                            const alt = ApiContact.getAlternateUserWid(wid);
                            if (alt) cands.push(alt);
                        } catch (_) {}
                    }

                    const readContact = (c) => {
                        if (!c) return;
                        if (!out.pn && c.phoneNumber && c.phoneNumber.server !== 'lid') {
                            out.pn = c.phoneNumber._serialized || '';
                        }
                        if (!out.lid && c.id && c.id.server === 'lid') {
                            out.lid = c.id._serialized || '';
                        }
                        try {
                            if (!out.username) {
                                const u = (ContactGetters && typeof ContactGetters.getUsername === 'function' ? ContactGetters.getUsername(c) : '') ||
                                          c.username || c.__x_username || '';
                                if (u) out.username = String(u).replace(/^@+/, '').trim();
                            }
                        } catch (_) {}
                        try {
                            if (!out.savedName) {
                                const sn = (ContactGetters && typeof ContactGetters.getName === 'function' ? ContactGetters.getName(c) : '') ||
                                           c.name ||
                                           (ContactGetters && typeof ContactGetters.getShortName === 'function' ? ContactGetters.getShortName(c) : '') ||
                                           c.shortName || '';
                                if (!isPlaceholder(sn)) out.savedName = String(sn).trim();
                            }
                        } catch (_) {}
                        try {
                            if (!out.displayName) {
                                const pn = (ContactGetters && typeof ContactGetters.getPushname === 'function' ? ContactGetters.getPushname(c) : '') ||
                                           (ContactGetters && typeof ContactGetters.getVerifiedName === 'function' ? ContactGetters.getVerifiedName(c) : '') ||
                                           c.pushname || c.verifiedName || c.formattedName || '';
                                if (!isPlaceholder(pn)) out.displayName = String(pn).trim();
                            }
                        } catch (_) {}
                    };

                    // 1. Synchronous in-memory checks first
                    for (const cw of cands) {
                        const c = ContactCol.get(cw);
                        if (c) readContact(c);
                        if (ChatCol) {
                            const ch = ChatCol.get(cw);
                            if (ch) {
                                if (ch.contact) readContact(ch.contact);
                                const t = ch.formattedTitle || ch.name || '';
                                if (!out.displayName && !isPlaceholder(t)) out.displayName = String(t).trim();
                            }
                        }
                        if (BizCol && !out.displayName) {
                            const bp = BizCol.get(cw);
                            const bn = bp?.verifiedName || bp?.profileOptions?.name || '';
                            if (!isPlaceholder(bn)) out.displayName = String(bn).trim();
                        }
                    }

                    // 2. If still missing displayName/savedName, query Contact.find with short timeout
                    if (!out.displayName && !out.savedName && typeof ContactCol.find === 'function') {
                        const findPromise = (async () => {
                            for (const cw of cands) {
                                const foundC = await ContactCol.find(cw).catch(() => null);
                                if (foundC) {
                                    readContact(foundC);
                                    if ((foundC.isBusiness || foundC.isEnterprise) && BizCol && typeof BizCol.find === 'function' && !out.displayName) {
                                        const bp = await BizCol.find(cw).catch(() => null);
                                        const bn = bp?.verifiedName || bp?.profileOptions?.name || '';
                                        if (!isPlaceholder(bn)) out.displayName = String(bn).trim();
                                    }
                                    if (out.displayName || out.savedName) break;
                                }
                            }
                        })();
                        await Promise.race([findPromise, new Promise(r => setTimeout(r, 1500))]);
                    }

                    if (!out.lid && lidWid?._serialized) out.lid = lidWid._serialized;
                    if (!out.pn && phoneWid?._serialized) out.pn = phoneWid._serialized;
                    if (!out.displayName && out.savedName) out.displayName = out.savedName;
                } catch (_) {}
                return out;
            };

            const CHUNK = 15;
            const results = [];
            for (let i = 0; i < idList.length; i += CHUNK) {
                const slice = idList.slice(i, i + CHUNK);
                const settled = await Promise.allSettled(slice.map(id => resolveOne(id)));
                for (const s of settled) {
                    if (s.status === 'fulfilled' && s.value) results.push(s.value);
                }
            }
            return results;
        }, targetJids);

        if (Array.isArray(evaluatedList)) {
            for (const item of evaluatedList) {
                if (item && item.key) outMap.set(item.key, item);
            }
        }
    } catch (err) {
        console.log('[WA Batch Metadata Warning]', err.message);
    }

    return outMap;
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
                if (state.wwebClient && typeof state.wwebClient.getInviteInfo === 'function') {
                    try {
                        const inviteInfo = await state.wwebClient.getInviteInfo(inviteCode);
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
                if (state.wwebClient && typeof state.wwebClient.acceptInvite === 'function') {
                    try {
                        const groupId = await state.wwebClient.acceptInvite(inviteCode);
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
                if (state.wwebClient && typeof state.wwebClient.getChats === 'function') {
                    try {
                        const chats = await state.wwebClient.getChats();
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


async function safeListJoinedWhatsAppGroups() {
    if (!state.wwebClient || state.wwebStatus !== 'ready' || !state.wwebClient.pupPage) return [];
    return await state.wwebClient.pupPage.evaluate(() => {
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


async function resolveGroupAndFetchMembers({ jid, link, name }) {
    if (!state.wwebClient || state.wwebStatus !== 'ready' || !state.wwebClient.pupPage) {
        throw new Error('WhatsApp client is not connected.');
    }

    let targetJid = (jid && String(jid).trim().endsWith('@g.us')) ? String(jid).trim() : '';
    const inviteCode = extractInviteCodeFromLink(link);

    // 1. Try resolving invite link via getInviteInfo or joined groups
    if (!targetJid && inviteCode) {
        if (typeof state.wwebClient.getInviteInfo === 'function') {
            try {
                const info = await state.wwebClient.getInviteInfo(inviteCode);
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
            targetJid = await state.wwebClient.pupPage.evaluate(async (codeToMatch) => {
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
    const groupData = await state.wwebClient.pupPage.evaluate(async (groupId) => {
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
        let chat = Collections.Chat.get(groupWid);
        try {
            const GroupQueryJob = window.require('WAWebGroupQueryJob');
            if (GroupQueryJob && typeof GroupQueryJob.queryAndUpdateGroupMetadataById === 'function') {
                await Promise.race([
                    GroupQueryJob.queryAndUpdateGroupMetadataById({ id: groupId }).catch(() => {}),
                    new Promise(r => setTimeout(r, 4000))
                ]);
            }
        } catch (_) {}

        chat = Collections.Chat.get(groupWid);
        if (!chat || !chat.groupMetadata) {
            try {
                const gmCol = Collections.GroupMetadata || Collections.WAWebGroupMetadataCollection;
                if (gmCol && typeof gmCol.update === 'function') {
                    await gmCol.update(groupWid).catch(() => {});
                }
            } catch (_) {}
            chat = Collections.Chat.get(groupWid);
        }
        if (!chat && typeof Collections.Chat.find === 'function') {
            chat = await Collections.Chat.find(groupWid).catch(() => null);
        }
        if (!chat || !chat.groupMetadata) {
            return { error: 'Group chat was not found in your WhatsApp account. Please join the group first.' };
        }

        const gm = chat.groupMetadata;
        const groupName = chat.formattedTitle || chat.name || gm.subject || groupId;

        const isPlaceholderName = (v) => {
            const s = String(v || '').trim().toLowerCase();
            return !s || s === 'unknown user' || s === 'unknown' || s === '~' || /^\+?\d[\d\s-]+$/.test(s);
        };

        // Pre-index recent group chat message notifyNames (instant in-memory lookup for unsaved members!)
        const msgNameByKey = new Map();
        try {
            const msgsArr = chat.msgs && typeof chat.msgs.getModelsArray === 'function'
                ? chat.msgs.getModelsArray()
                : (Array.isArray(chat.msgs?._models) ? chat.msgs._models : []);
            for (let mIdx = msgsArr.length - 1; mIdx >= 0; mIdx--) {
                const m = msgsArr[mIdx];
                if (!m) continue;
                const senderWid = m.author || m.sender || (!m.id?.fromMe ? m.from : null);
                const sSer = senderWid?._serialized || (typeof senderWid === 'string' ? senderWid : '');
                const sUser = senderWid?.user || (sSer ? sSer.split('@')[0] : '');
                const cand = m.notifyName || m.senderObj?.pushname || m.senderObj?.verifiedName || m.senderObj?.name || '';
                if (!isPlaceholderName(cand)) {
                    const cleanName = String(cand).trim();
                    if (sSer && !msgNameByKey.has(sSer)) msgNameByKey.set(sSer, cleanName);
                    if (sUser && !msgNameByKey.has(sUser)) msgNameByKey.set(sUser, cleanName);
                }
            }
        } catch (_) {}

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
        const ChatCol = Collections.Chat;
        const BizCol = Collections.BusinessProfile;
        const needAsyncFindList = [];

        const readContactIntoFields = (c, state) => {
            if (!c) return;
            try {
                if (c.isMe || (ContactGetters && typeof ContactGetters.getIsMe === 'function' && ContactGetters.getIsMe(c))) {
                    state.isMe = true;
                }
            } catch (_) {}
            if (!state.phoneRaw && c.phoneNumber && c.phoneNumber.server !== 'lid') {
                state.phoneRaw = c.phoneNumber.user || '';
            }
            if (!state.lidSerialized && c.id && c.id.server === 'lid') {
                state.lidSerialized = c.id._serialized || '';
            }
            try {
                if (!state.username) {
                    const u = (ContactGetters && typeof ContactGetters.getUsername === 'function' ? ContactGetters.getUsername(c) : '') ||
                              c.username || c.__x_username || (typeof c.serialize === 'function' ? c.serialize().username : '') || '';
                    if (u) state.username = String(u).replace(/^@+/, '').trim();
                }
            } catch (_) {}
            try {
                if (!state.savedName) {
                    const sn = (ContactGetters && typeof ContactGetters.getName === 'function' ? ContactGetters.getName(c) : '') ||
                               c.name ||
                               (ContactGetters && typeof ContactGetters.getShortName === 'function' ? ContactGetters.getShortName(c) : '') ||
                               c.shortName || '';
                    if (!isPlaceholderName(sn)) state.savedName = String(sn).trim();
                }
            } catch (_) {}
            try {
                if (!state.displayName) {
                    const dn = (ContactGetters && typeof ContactGetters.getPushname === 'function' ? ContactGetters.getPushname(c) : '') ||
                               (ContactGetters && typeof ContactGetters.getVerifiedName === 'function' ? ContactGetters.getVerifiedName(c) : '') ||
                               c.pushname || c.verifiedName || c.formattedName || '';
                    if (!isPlaceholderName(dn)) state.displayName = String(dn).trim();
                }
            } catch (_) {}
        };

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

                const state = {
                    phoneRaw: (phoneWid && phoneWid.server !== 'lid') ? (phoneWid.user || '') : '',
                    lidSerialized: lidWid?._serialized || '',
                    username: '',
                    savedName: '',
                    displayName: '',
                    isMe: Boolean(
                        rawId === mePn || rawId === meLid ||
                        (pUser && (pUser === mePnUser || pUser === meLidUser)) ||
                        ((phoneWid?.user || '') && mePnUser && phoneWid.user === mePnUser) ||
                        (lidWid?.user && meLidUser && lidWid.user === meLidUser)
                    )
                };

                const rawParticipantName = String(p.pushname || p.displayName || p.name || '').trim();
                if (!isPlaceholderName(rawParticipantName)) state.displayName = rawParticipantName;

                const contactWids = [phoneWid, pWidObj, lidWid].filter(Boolean);
                if (ApiContact && typeof ApiContact.getAlternateUserWid === 'function') {
                    try {
                        const alt = ApiContact.getAlternateUserWid(pWidObj);
                        if (alt) contactWids.push(alt);
                    } catch (_) {}
                }

                // Fast synchronous in-memory check (ContactCol + ChatCol + BizCol + group msgs notifyName)
                for (const cw of contactWids) {
                    const c = ContactCol.get(cw);
                    if (c) readContactIntoFields(c, state);

                    if (ChatCol) {
                        const ch = ChatCol.get(cw);
                        if (ch) {
                            if (ch.contact) readContactIntoFields(ch.contact, state);
                            const chTitle = ch.formattedTitle || ch.name || '';
                            if (!state.displayName && !isPlaceholderName(chTitle)) state.displayName = String(chTitle).trim();
                        }
                    }

                    if (BizCol && !state.displayName) {
                        const bp = BizCol.get(cw);
                        const bn = bp?.verifiedName || bp?.profileOptions?.name || '';
                        if (!isPlaceholderName(bn)) state.displayName = String(bn).trim();
                    }
                }

                // Fallback to group messages notifyName in memory
                if (!state.displayName && msgNameByKey.size > 0) {
                    const lookupKeys = [
                        rawId,
                        pUser,
                        state.lidSerialized,
                        state.lidSerialized ? state.lidSerialized.split('@')[0] : '',
                        state.phoneRaw ? `${state.phoneRaw}@c.us` : '',
                        state.phoneRaw
                    ].filter(Boolean);
                    for (const lk of lookupKeys) {
                        if (msgNameByKey.has(lk)) {
                            state.displayName = msgNameByKey.get(lk);
                            break;
                        }
                    }
                }

                const pIsAdmin = Boolean(p.isAdmin || p.isSuperAdmin);
                if (state.isMe && pIsAdmin) isAdmin = true;

                const entry = {
                    rawId,
                    lid: state.lidSerialized,
                    phoneRaw: state.phoneRaw,
                    username: state.username,
                    savedName: state.savedName,
                    displayName: state.displayName || state.savedName,
                    isAdmin: pIsAdmin,
                    isMe: state.isMe
                };
                participants.push(entry);

                if (!state.isMe && (!entry.displayName || !entry.phoneRaw) && contactWids.length > 0) {
                    needAsyncFindList.push({ entry, contactWids, state });
                }
            } catch (_) {}
        }

        // Parallel Contact.find only for members still missing displayName or phoneRaw (capped at 2.5s total)
        if (needAsyncFindList.length > 0 && typeof ContactCol.find === 'function') {
            const hydrateMissing = async () => {
                const CHUNK = 15;
                for (let s = 0; s < Math.min(needAsyncFindList.length, 45); s += CHUNK) {
                    const slice = needAsyncFindList.slice(s, s + CHUNK);
                    await Promise.allSettled(slice.map(async ({ entry, contactWids, state }) => {
                        for (const cw of contactWids) {
                            const foundC = await ContactCol.find(cw).catch(() => null);
                            if (foundC) {
                                readContactIntoFields(foundC, state);
                                if (state.phoneRaw && !entry.phoneRaw) entry.phoneRaw = state.phoneRaw;
                                if (state.lidSerialized && !entry.lid) entry.lid = state.lidSerialized;
                                if (state.username && !entry.username) entry.username = state.username;
                                if (state.savedName && !entry.savedName) entry.savedName = state.savedName;
                                if (state.displayName || state.savedName) {
                                    entry.displayName = state.displayName || state.savedName;
                                    break;
                                }
                            }
                        }
                    }));
                }
            };
            await Promise.race([hydrateMissing(), new Promise(r => setTimeout(r, 2500))]);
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

    const myPhoneDigits = normalizePhoneDigits(state.wwebClient.info?.wid?.user || '');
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

module.exports = {
    createWhatsAppClient,
    getWhatsAppUserMetadata,
    getWhatsAppUsersMetadataBatch,
    resolveTargetJid,
    safeListJoinedWhatsAppGroups,
    resolveGroupAndFetchMembers
};
