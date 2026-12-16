const state = require('../state');
const {
    resolveEffectiveSpreadsheetId,
    isGroupTarget,
    parseSpintax
} = require('../utils/normalizers');
const { updateContactTrackingInSheet } = require('./googleSheets');
const {
    getWhatsAppUserMetadata,
    resolveTargetJid
} = require('./whatsapp');

// Background Bulk Messaging Loop
async function runBulkSender() {
    let activeSendCount = 0; // Tracks sequence of valid recipients for rotating templates

    while (state.currentJob.isRunning) {
        if (state.currentJob.isPaused) {
            await new Promise(resolve => setTimeout(resolve, 1000));
            continue;
        }

        if (state.currentJob.currentIndex >= state.currentJob.list.length) {
            state.currentJob.isRunning = false;
            console.log('System Taha: Batch messaging completed successfully.');
            state.io.emit('job-status', { type: 'complete', job: state.currentJob });
            break;
        }

        const item = state.currentJob.list[state.currentJob.currentIndex];

        // Skip logic (Duplicate phone, duplicate name, or invalid)
        if (item.status.startsWith('Skipped')) {
            state.currentJob.skipped++;
            state.currentJob.currentIndex++;
            state.io.emit('job-status', { type: 'progress', job: state.currentJob, log: `Skipping Contact #${item.sheetRowIndex} (${item.name}): ${item.status}` });
            continue;
        }

        if (state.wwebStatus !== 'ready') {
            state.currentJob.isPaused = true;
            state.io.emit('job-status', { type: 'paused', job: state.currentJob, log: 'WhatsApp client disconnected. Batch paused automatically.' });
            continue;
        }

        const isGroup = item.isGroup || isGroupTarget(item.phone);

        // Determine message template to use (Cyclic / Round-Robin rotation or Single template)
        let rawTemplate = state.currentJob.messageTemplate || '';
        let templateIndex = 0;
        if (state.currentJob.rotationMode && Array.isArray(state.currentJob.messageTemplates) && state.currentJob.messageTemplates.length > 0) {
            templateIndex = activeSendCount % state.currentJob.messageTemplates.length;
            rawTemplate = state.currentJob.messageTemplates[templateIndex];
        }
        item.templateIndex = templateIndex;
        item.templateNum = templateIndex + 1;

        const patternTag = state.currentJob.rotationMode ? `[Message #${item.templateNum}] ` : '';
        console.log(`Sending message ${patternTag}to ${isGroup ? 'Group: ' : ''}${item.name} (${item.phone})...`);
        state.io.emit('job-status', { 
            type: 'progress', 
            job: state.currentJob, 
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
            state.currentJob.failed++;
            state.currentJob.currentIndex++;
            activeSendCount++; // Advance rotation rhythm
            state.io.emit('job-status', { type: 'progress', job: state.currentJob, log: `Contact #${item.sheetRowIndex}: Invalid ${isGroup ? 'group link' : 'phone number'}.` });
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
                    if (typeof state.wwebClient.isRegisteredUser === 'function') {
                        isRegistered = await state.wwebClient.isRegisteredUser(wwebJid);
                    }
                } catch (regErr) {
                    console.log('User registration check skipped:', regErr.message);
                }
            }

            if (!isRegistered) {
                item.status = 'Failed (No WhatsApp)';
                state.currentJob.failed++;
                console.log(`Contact ${item.name} (${item.phone}) is not registered on WhatsApp.`);
                state.io.emit('job-status', { type: 'progress', job: state.currentJob, log: `❌ ${item.name} (${item.phone}): Number not registered on WhatsApp!` });
            } else {
                await state.wwebClient.sendMessage(wwebJid, personalizedMessage);
                item.status = 'Sent';
                item.sentMessage = personalizedMessage;
                state.currentJob.sent++;

                // Enrich WhatsApp user data and save to primary Google Sheet (for individual DMs)
                if (!wwebJid.endsWith('@g.us')) {
                    try {
                        const waMeta = await getWhatsAppUserMetadata(wwebJid);
                        item.waUsername = waMeta.username || item.waUsername || '';
                        item.waLid = waMeta.lid || item.waLid || '';
                        item.waDisplayName = waMeta.displayName || item.waDisplayName || '';
                        const effSheetId = resolveEffectiveSpreadsheetId(state.currentJob.spreadsheetId);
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
                state.io.emit('job-status', { 
                    type: 'progress', 
                    job: state.currentJob, 
                    log: `✅ Successfully sent ${patternTag}to ${isGroup ? 'Group: ' : ''}${item.name} (${item.phone})` 
                });
            }
        } catch (error) {
            console.error(`Error sending message to ${item.name}:`, error.message);
            item.status = `Failed (${error.message.includes('not registered') ? 'No WhatsApp' : error.message})`;
            state.currentJob.failed++;
            state.io.emit('job-status', { type: 'progress', job: state.currentJob, log: `❌ Failed to send to ${item.name}: ${error.message}` });
        }

        activeSendCount++;
        state.currentJob.currentIndex++;

        // Anti-spam Safety Delay between messages
        if (state.currentJob.currentIndex < state.currentJob.list.length && state.currentJob.isRunning && !state.currentJob.isPaused) {
            let delaySeconds = 8;
            let isBreak = false;
            let breakText = '';

            // 1. Periodic Batch Rest Break (Anti-Ban safeguard)
            if (state.currentJob.pauseAfterCount > 0 && state.currentJob.pauseDurationSec > 0 && state.currentJob.sent > 0 && (state.currentJob.sent % state.currentJob.pauseAfterCount === 0)) {
                delaySeconds = state.currentJob.pauseDurationSec;
                isBreak = true;
                breakText = `☕ Periodic safety pause (${delaySeconds}s) to protect account after sending ${state.currentJob.sent} messages`;
                console.log(`[Anti-Spam Break] ${breakText}`);
                state.io.emit('job-status', { 
                    type: 'delay', 
                    delaySeconds, 
                    isBreak: true, 
                    breakText, 
                    job: state.currentJob 
                });
            } 
            // 2. Random Delay Range Mode (Min to Max seconds)
            else if (state.currentJob.delayMode === 'random' || (state.currentJob.minDelaySec && state.currentJob.maxDelaySec)) {
                const min = Math.min(Number(state.currentJob.minDelaySec) || 5, Number(state.currentJob.maxDelaySec) || 16);
                const max = Math.max(Number(state.currentJob.minDelaySec) || 5, Number(state.currentJob.maxDelaySec) || 16);
                delaySeconds = Math.floor(Math.random() * (max - min + 1)) + min;
                console.log(`Safety Delay: Waiting ${delaySeconds} seconds (Random Range: ${min}-${max}s)...`);
                state.io.emit('job-status', { 
                    type: 'delay', 
                    delaySeconds, 
                    minDelay: min, 
                    maxDelay: max, 
                    job: state.currentJob 
                });
            } 
            // 3. Fixed Delay Mode (+ optional jitter)
            else {
                const baseDelay = Number(state.currentJob.safetyDelaySec) || 8;
                const jitter = state.currentJob.useJitter ? Math.floor(Math.random() * 3) : 0;
                delaySeconds = baseDelay + jitter;
                console.log(`Safety Delay: Waiting ${delaySeconds} seconds...`);
                state.io.emit('job-status', { type: 'delay', delaySeconds, job: state.currentJob });
            }

            for (let d = 0; d < delaySeconds; d++) {
                if (!state.currentJob.isRunning || state.currentJob.isPaused) break;
                await new Promise(resolve => setTimeout(resolve, 1000));
            }
        }
    }
}


module.exports = { runBulkSender };
