// ============================================================================
// ABSENT & WHATSAPP GROUP MENTION CONTROLLER (Dedicated Tab)
// ============================================================================
let absentTabAllRecords = [];
let absentTabAttendingSet = new Set();
let absentTabInitialized = false;
let currentMentionFormatStyle = 'tag'; // 'tag' (@Phone (Name)) | 'name' (Name (@Phone))

// Normalize phone number to international Egyptian format (20xxxxxxxxxx)
function normalizeToIntlPhone(phone) {
    const raw = String(phone || '').replace(/\D/g, '');
    if (!raw) return '';
    if (raw.startsWith('01') && raw.length === 11) {
        return '20' + raw.slice(1);
    }
    if (raw.startsWith('1') && raw.length === 10) {
        return '20' + raw;
    }
    if (raw.startsWith('20') && raw.length === 12) {
        return raw;
    }
    return raw;
}

// Arabic text normalizer for accurate and tolerant name matching
function normalizeArabicText(str) {
    if (!str) return '';
    return String(str)
        .replace(/[\u064B-\u0652]/g, '') // remove tashkeel
        .replace(/[أإآ]/g, 'ا')          // normalize Alef
        .replace(/ى/g, 'ي')              // normalize Ya
        .replace(/ة/g, 'ه')              // normalize Ta Marbuta
        .replace(/[ؤئ]/g, 'ء')           // normalize Hamza
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .trim();
}

// Retrieve loaded records with fallback to avoid blank state
function getAvailableSheetRecords() {
    if (slicedBatchRecords && slicedBatchRecords.length > 0) {
        return slicedBatchRecords;
    }
    if (allLoadedRecords && allLoadedRecords.length > 0) {
        return allLoadedRecords;
    }
    return [
        { name: 'Dr. Ahmed', phone: '01025485279', sheetRowIndex: 2, sheetStatus: 'Absent', comment: '' },
        { name: 'Tasnim', phone: '01009202137', sheetRowIndex: 3, sheetStatus: 'Absent', comment: '' },
        { name: 'Taha', phone: '01276800187', sheetRowIndex: 4, sheetStatus: 'Absent', comment: '' }
    ];
}

// Helper to get stable identifier for a record
function getRecordKey(r) {
    if (!r) return Math.random().toString();
    if (r.sheetRowIndex !== undefined && r.sheetRowIndex !== null) {
        return `row_${r.sheetRowIndex}`;
    }
    const cleanPhone = String(r.phone || '').replace(/\D/g, '');
    if (cleanPhone) return `phone_${cleanPhone}`;
    return `name_${r.name}`;
}

// Initialize Absent Tab
function initAbsentTab(forceReload = false) {
    const linkInput = document.getElementById('absent-tab-group-link');
    const savedLink = localStorage.getItem('absent_tab_group_link') || '';
    
    // Auto-detect link from Sheet Col D (comment) if localStorage is empty
    let groupLink = savedLink;
    if (!groupLink) {
        const pool = getAvailableSheetRecords();
        const found = pool.find(r => r.comment && (r.comment.includes('chat.whatsapp.com') || r.comment.endsWith('@g.us')));
        if (found) {
            const match = found.comment.match(/https:\/\/chat\.whatsapp\.com\/[A-Za-z0-9_-]+/);
            groupLink = match ? match[0] : found.comment.trim();
        }
    }

    if (linkInput && (!linkInput.value || forceReload)) {
        linkInput.value = groupLink;
    }
    updateAbsentGroupLinkStatusBadge(linkInput ? linkInput.value : groupLink);

    if (!absentTabInitialized || forceReload || absentTabAllRecords.length === 0) {
        absentTabAllRecords = getAvailableSheetRecords().map(r => ({
            ...r,
            sheetStatus: 'Absent' // Everyone defaults to Absent
        }));
        absentTabAttendingSet.clear();
        absentTabInitialized = true;
    }

    renderAbsentTabList();
    updateAbsentTabMentionPreview();
}
window.initAbsentTab = initAbsentTab;

// Update Link Status Badge
function updateAbsentGroupLinkStatusBadge(link) {
    const badge = document.getElementById('absent-group-link-status');
    if (!badge) return;
    const clean = (link || '').trim();
    if (clean.includes('chat.whatsapp.com') || clean.endsWith('@g.us')) {
        badge.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-cyan-400 animate-pulse"></span><span>Ready / Linked</span>`;
        badge.className = 'text-[10px] font-mono font-bold text-cyan-300 bg-cyan-500/15 border border-cyan-500/30 px-2.5 py-0.5 rounded-full flex items-center gap-1';
    } else if (clean) {
        badge.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-amber-400"></span><span>Custom Target</span>`;
        badge.className = 'text-[10px] font-mono font-bold text-amber-300 bg-amber-500/15 border border-amber-500/30 px-2.5 py-0.5 rounded-full flex items-center gap-1';
    } else {
        badge.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-rose-400"></span><span>No Link Set</span>`;
        badge.className = 'text-[10px] font-mono font-bold text-rose-300 bg-rose-500/15 border border-rose-500/30 px-2.5 py-0.5 rounded-full flex items-center gap-1';
    }
}

// Group link change listener in UI
function onAbsentTabGroupLinkChange(val) {
    const clean = (val || '').trim();
    localStorage.setItem('absent_tab_group_link', clean);
    updateAbsentGroupLinkStatusBadge(clean);
}
window.onAbsentTabGroupLinkChange = onAbsentTabGroupLinkChange;

// Test open group link
function testOpenGroupLink() {
    const linkInput = document.getElementById('absent-tab-group-link');
    const link = linkInput ? linkInput.value.trim() : '';
    if (!link) {
        showToast('Please enter or paste the WhatsApp Group link first.', 'warning');
        if (linkInput) linkInput.focus();
        return;
    }
    if (link.startsWith('http://') || link.startsWith('https://')) {
        window.open(link, '_blank');
    } else {
        showToast('Invalid URL. Link should start with https://chat.whatsapp.com/', 'warning');
    }
}
window.testOpenGroupLink = testOpenGroupLink;

// Toggle Mention Format Style
function setMentionFormatStyle(style) {
    currentMentionFormatStyle = style;
    const btnTag = document.getElementById('btn-mention-style-tag');
    const btnName = document.getElementById('btn-mention-style-name');

    if (style === 'tag') {
        if (btnTag) {
            btnTag.className = 'px-2.5 py-1.5 rounded-lg text-xs font-bold transition-all bg-primary text-on-primary shadow-sm';
        }
        if (btnName) {
            btnName.className = 'px-2.5 py-1.5 rounded-lg text-xs font-bold transition-all bg-surface-container text-on-surface hover:bg-surface-container-highest';
        }
    } else {
        if (btnName) {
            btnName.className = 'px-2.5 py-1.5 rounded-lg text-xs font-bold transition-all bg-primary text-on-primary shadow-sm';
        }
        if (btnTag) {
            btnTag.className = 'px-2.5 py-1.5 rounded-lg text-xs font-bold transition-all bg-surface-container text-on-surface hover:bg-surface-container-highest';
        }
    }

    updateAbsentTabMentionPreview();
}
window.setMentionFormatStyle = setMentionFormatStyle;

// Render Absent List & Present List (Clean English UI)
function renderAbsentTabList() {
    const absentContainer = document.getElementById('absent-members-container');
    const presentContainer = document.getElementById('present-members-container');

    const absentList = absentTabAllRecords.filter(r => !absentTabAttendingSet.has(getRecordKey(r)));
    const presentList = absentTabAllRecords.filter(r => absentTabAttendingSet.has(getRecordKey(r)));

    // Update Counts
    const absentCountEl = document.getElementById('absent-tab-count');
    const activeAbsentListCountEl = document.getElementById('active-absent-list-count');
    const presentCountEl = document.getElementById('present-tab-count');
    const accordionPresentCountEl = document.getElementById('accordion-present-count');
    const privateTabBadge = document.getElementById('private-tab-badge');
    const privatePill = document.getElementById('private-absent-recipient-pill');

    if (absentCountEl) absentCountEl.textContent = absentList.length;
    if (activeAbsentListCountEl) activeAbsentListCountEl.textContent = absentList.length;
    if (presentCountEl) presentCountEl.textContent = presentList.length;
    if (accordionPresentCountEl) accordionPresentCountEl.textContent = presentList.length;
    if (privateTabBadge) privateTabBadge.textContent = absentList.length;
    if (privatePill) privatePill.textContent = `${absentList.length} Absent`;

    // Render Active Absent Container
    if (absentContainer) {
        if (absentList.length === 0) {
            absentContainer.innerHTML = `
                <div class="p-10 text-center space-y-2">
                    <div class="w-12 h-12 mx-auto rounded-full bg-emerald-500/15 text-emerald-400 flex items-center justify-center">
                        <span class="material-symbols-outlined text-[28px]">task_alt</span>
                    </div>
                    <div class="font-bold text-sm text-on-surface">All members marked Present! 🎉</div>
                    <p class="text-xs text-on-surface-variant">There are no remaining absent contacts to mention in the group.</p>
                </div>
            `;
        } else {
            absentContainer.innerHTML = absentList.map((person, idx) => {
                const key = getRecordKey(person);
                const safeName = (person.name || 'Member').trim();
                const intlPhone = normalizeToIntlPhone(person.phone);
                const rowLabel = person.sheetRowIndex ? `Row #${person.sheetRowIndex}` : 'Manual';

                return `
                    <div class="p-3.5 px-4 flex items-center justify-between gap-3 hover:bg-surface-container/40 transition-colors group">
                        <div class="flex items-center gap-3 min-w-0">
                            <span class="w-6 h-6 rounded-full bg-surface-container-highest flex items-center justify-center text-[11px] font-mono font-bold text-on-surface-variant flex-shrink-0">
                                ${idx + 1}
                            </span>
                            <div class="w-8 h-8 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 flex items-center justify-center font-bold text-xs flex-shrink-0">
                                ${safeName.charAt(0).toUpperCase() || '?'}
                            </div>
                            <div class="min-w-0">
                                <div class="font-bold text-xs text-on-surface truncate flex items-center gap-2">
                                    <span>${safeName}</span>
                                    <span class="text-[9px] font-mono font-bold px-1.5 py-0.2 rounded bg-rose-500/15 text-rose-400 border border-rose-500/30">ABSENT</span>
                                </div>
                                <div class="text-[10px] text-on-surface-variant font-mono truncate flex items-center gap-2 mt-0.5">
                                    <span>+${intlPhone || person.phone || 'No Phone'}</span>
                                    <span class="text-outline-variant">•</span>
                                    <span>${rowLabel}</span>
                                </div>
                            </div>
                        </div>

                        <!-- Mark Present Button (Immediately vanishes person from active view) -->
                        <button type="button" 
                            onclick="markPersonPresentInTab('${key}')" 
                            class="flex-shrink-0 px-3.5 py-1.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500 text-emerald-300 hover:text-white border border-emerald-500/30 hover:border-emerald-500 font-bold text-xs flex items-center gap-1.5 shadow-sm transition-all hover:scale-105 active:scale-95 cursor-pointer"
                            title="Mark present (removes immediately from absent list)">
                            <span class="material-symbols-outlined text-[15px]">check</span>
                            <span>Present</span>
                        </button>
                    </div>
                `;
            }).join('');
        }
    }

    // Render Present Container
    if (presentContainer) {
        if (presentList.length === 0) {
            presentContainer.innerHTML = `
                <div class="p-4 text-center text-xs text-on-surface-variant font-medium">
                    No members marked present yet. Everyone is absent by default.
                </div>
            `;
        } else {
            presentContainer.innerHTML = presentList.map((person, idx) => {
                const key = getRecordKey(person);
                const safeName = (person.name || 'Member').trim();
                const intlPhone = normalizeToIntlPhone(person.phone);

                return `
                    <div class="p-2.5 px-3 rounded-xl bg-surface-container/60 border border-emerald-500/20 flex items-center justify-between gap-3 text-xs">
                        <div class="flex items-center gap-2.5 min-w-0">
                            <span class="material-symbols-outlined text-emerald-400 text-[18px]">check_circle</span>
                            <div class="min-w-0">
                                <span class="font-bold text-on-surface truncate">${safeName}</span>
                                <span class="text-[10px] text-on-surface-variant font-mono mr-2">(+${intlPhone})</span>
                            </div>
                        </div>

                        <!-- Undo / Return to Absent Button -->
                        <button type="button" 
                            onclick="returnPersonToAbsentTab('${key}')" 
                            class="px-2.5 py-1 rounded-lg bg-surface-container hover:bg-rose-500/20 text-on-surface-variant hover:text-rose-300 border border-outline-variant/30 text-[10px] font-bold flex items-center gap-1 transition-all"
                            title="Undo attendance and return to absent list">
                            <span class="material-symbols-outlined text-[13px]">undo</span>
                            <span>Undo</span>
                        </button>
                    </div>
                `;
            }).join('');
        }
    }

    updateAbsentTabMentionPreview();
}
window.renderAbsentTabList = renderAbsentTabList;

// Mark Person as Present -> Immediately vanishes from active view
function markPersonPresentInTab(key) {
    if (!key) return;
    absentTabAttendingSet.add(key);

    const person = absentTabAllRecords.find(r => getRecordKey(r) === key);
    if (person) {
        person.sheetStatus = 'Attending';
        if (slicedBatchRecords && slicedBatchRecords.length > 0) {
            const batchMatch = slicedBatchRecords.find(r => getRecordKey(r) === key);
            if (batchMatch) {
                batchMatch.sheetStatus = 'Attending';
                if (batchMatch.sheetRowIndex) {
                    syncRowToSheet(batchMatch.sheetRowIndex);
                }
            }
        }
        showToast(`Marked "${person.name}" as Present. Removed from absent list.`, 'success');
    }

    renderAbsentTabList();
}
window.markPersonPresentInTab = markPersonPresentInTab;

// Return Person back to Absent list
function returnPersonToAbsentTab(key) {
    if (!key) return;
    absentTabAttendingSet.delete(key);

    const person = absentTabAllRecords.find(r => getRecordKey(r) === key);
    if (person) {
        person.sheetStatus = 'Absent';
        if (slicedBatchRecords && slicedBatchRecords.length > 0) {
            const batchMatch = slicedBatchRecords.find(r => getRecordKey(r) === key);
            if (batchMatch) {
                batchMatch.sheetStatus = 'Absent';
                if (batchMatch.sheetRowIndex) {
                    syncRowToSheet(batchMatch.sheetRowIndex);
                }
            }
        }
        showToast(`Returned "${person.name}" to Absent list.`, 'info');
    }

    renderAbsentTabList();
}
window.returnPersonToAbsentTab = returnPersonToAbsentTab;

// Mark All in Tab
function markAllAbsentTab(allPresent) {
    if (allPresent) {
        absentTabAllRecords.forEach(r => {
            absentTabAttendingSet.add(getRecordKey(r));
            r.sheetStatus = 'Attending';
        });
        showToast('Marked all members as Present.', 'success');
    } else {
        absentTabAttendingSet.clear();
        absentTabAllRecords.forEach(r => {
            r.sheetStatus = 'Absent';
        });
        showToast('Reset all members back to Absent.', 'info');
    }
    renderAbsentTabList();
}
window.markAllAbsentTab = markAllAbsentTab;

// Toggle Present Accordion
function togglePresentAccordion() {
    const container = document.getElementById('present-members-container');
    const chevron = document.getElementById('accordion-present-chevron');
    if (!container) return;
    const isHidden = container.classList.contains('hidden');
    if (isHidden) {
        container.classList.remove('hidden');
        if (chevron) chevron.style.transform = 'rotate(180deg)';
    } else {
        container.classList.add('hidden');
        if (chevron) chevron.style.transform = 'rotate(0deg)';
    }
}
window.togglePresentAccordion = togglePresentAccordion;

// Match and Filter Absent Names from Textarea
function matchAndFilterAbsentNames() {
    const textarea = document.getElementById('manual-absent-names-textarea');
    const rawInput = textarea ? textarea.value.trim() : '';
    const pool = getAvailableSheetRecords();

    if (!rawInput) {
        absentTabAllRecords = pool.map(r => ({ ...r, sheetStatus: 'Absent' }));
        absentTabAttendingSet.clear();
        renderAbsentTabList();
        showToast('Reloaded all sheet contacts into absent list.', 'info');
        return;
    }

    const rawNames = rawInput
        .split(/[\n,;]+/)
        .map(s => s.trim())
        .filter(s => s.length > 0);

    if (rawNames.length === 0) {
        showToast('Please type at least one name to filter.', 'warning');
        return;
    }

    const matchedRecords = [];
    let matchCount = 0;

    rawNames.forEach(rawName => {
        const normInput = normalizeArabicText(rawName);
        const rawDigits = rawName.replace(/\D/g, '');

        // Search in loaded sheet records
        const found = pool.find(rec => {
            const normRec = normalizeArabicText(rec.name || '');
            const recPhone = String(rec.phone || '').replace(/\D/g, '');
            if (rawDigits && (recPhone.includes(rawDigits) || rawDigits.includes(recPhone))) return true;
            if (!normRec || !normInput) return false;
            return normRec.includes(normInput) || normInput.includes(normRec);
        });

        if (found) {
            matchCount++;
            matchedRecords.push({
                ...found,
                sheetStatus: 'Absent'
            });
        } else {
            matchedRecords.push({
                name: rawName,
                phone: rawDigits || 'Manual',
                sheetRowIndex: null,
                sheetStatus: 'Absent',
                comment: ''
            });
        }
    });

    absentTabAllRecords = matchedRecords;
    absentTabAttendingSet.clear();
    renderAbsentTabList();

    addLog(`Matched ${matchCount} of ${rawNames.length} names from Google Sheet for Absent List`, 'system');
    showToast(`Matched ${matchCount} of ${rawNames.length} names from sheet!`, 'success');
}
window.matchAndFilterAbsentNames = matchAndFilterAbsentNames;

// Build the final WhatsApp mention message text
function getAbsentTabMessageText() {
    const absentList = absentTabAllRecords.filter(r => !absentTabAttendingSet.has(getRecordKey(r)));
    const footerInput = document.getElementById('absent-message-footer-input');
    const footerNote = footerInput ? footerInput.value.trim() : 'فينكم يا شباب مستنيكم تدخلو عشان الغياب';

    if (absentList.length === 0) {
        return `🎉 All members are present today!\n\n_Generated via System Taha_`;
    }

    // Format lines:
    // When using WhatsApp Web API with mentions, WhatsApp requires the phone number prefixed with '@':
    // Example: 1 - @201025485279 (Dr. Ahmed)
    const lines = absentList.map((person, idx) => {
        const cleanName = (person.name || 'Member').trim();
        const intlPhone = normalizeToIntlPhone(person.phone);

        if (currentMentionFormatStyle === 'name') {
            return intlPhone 
                ? `${idx + 1} - ${cleanName} (@${intlPhone})`
                : `${idx + 1} - @${cleanName}`;
        } else {
            // Default 'tag' style: @Phone (Name)
            return intlPhone 
                ? `${idx + 1} - @${intlPhone} (${cleanName})`
                : `${idx + 1} - @${cleanName}`;
        }
    });

    if (footerNote) {
        lines.push('');
        lines.push(footerNote);
    }

    return lines.join('\n');
}

// Update the live preview box in the UI
function updateAbsentTabMentionPreview() {
    const previewBox = document.getElementById('absent-message-preview-box');
    if (!previewBox) return;
    previewBox.textContent = getAbsentTabMessageText();
}
window.updateAbsentTabMentionPreview = updateAbsentTabMentionPreview;

// Copy Mention Message to Clipboard
function copyAbsentTabMessageText() {
    const text = getAbsentTabMessageText();
    navigator.clipboard.writeText(text).then(() => {
        showToast('Mention message copied to clipboard!', 'success');
    }).catch(() => {
        const textarea = document.createElement('textarea');
        textarea.value = text;
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
        showToast('Mention message copied to clipboard!', 'success');
    });
}
window.copyAbsentTabMessageText = copyAbsentTabMessageText;

// Open WhatsApp Group directly
function openAbsentTabWhatsAppWeb() {
    const linkInput = document.getElementById('absent-tab-group-link');
    const link = linkInput ? linkInput.value.trim() : '';
    if (!link) {
        showToast('Please enter WhatsApp group link first.', 'warning');
        if (linkInput) linkInput.focus();
        return;
    }

    copyAbsentTabMessageText();
    if (link.startsWith('http://') || link.startsWith('https://')) {
        window.open(link, '_blank');
        showToast('Opened group link! Message copied to clipboard.', 'success');
    } else {
        showToast('Invalid WhatsApp group link.', 'error');
    }
}
window.openAbsentTabWhatsAppWeb = openAbsentTabWhatsAppWeb;

// Direct Send Mention to WhatsApp Group
async function sendAbsentTabMentionDirect() {
    const linkInput = document.getElementById('absent-tab-group-link');
    const groupTarget = linkInput ? linkInput.value.trim() : '';
    const absentList = absentTabAllRecords.filter(r => !absentTabAttendingSet.has(getRecordKey(r)));
    const message = getAbsentTabMessageText();

    if (!groupTarget) {
        showToast('Please enter or paste the WhatsApp Group link in the field above.', 'error');
        if (linkInput) linkInput.focus();
        return;
    }

    if (absentList.length === 0) {
        showToast('No absent members to mention. All members are marked Present!', 'info');
        return;
    }

    const btn = document.getElementById('btn-send-absent-tab-group');
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = `<span class="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin mr-2"></span> Dispatching to Group...`;
    }

    addLog(`Dispatching absent mention report to group: ${groupTarget}...`, 'system');

    try {
        const response = await fetch(`${socketServerUrl}/api/send-group-mention`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                groupTarget,
                message,
                absentList
            })
        });

        const data = await response.json();
        if (!response.ok || data.error) {
            throw new Error(data.error || 'Failed to dispatch group mention.');
        }

        addLog(`✅ Successfully dispatched attendance mention to WhatsApp group! (${data.count || absentList.length} tags resolved)`, 'success');
        showToast(`Sent mention message to WhatsApp group successfully! (${absentList.length} absent tagged)`, 'success');

        // Batch update Google Sheet status to Absent for remaining and Attending for present
        if (currentSpreadsheetId) {
            const updates = [];
            absentTabAllRecords.forEach(r => {
                if (r.sheetRowIndex) {
                    const isAttending = absentTabAttendingSet.has(getRecordKey(r));
                    updates.push({
                        sheetRowIndex: r.sheetRowIndex,
                        status: isAttending ? 'Attending' : 'Absent'
                    });
                }
            });

            if (updates.length > 0) {
                fetch(`${socketServerUrl}/api/batch-update-attendance`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        spreadsheetId: currentSpreadsheetId,
                        updates
                    })
                }).then(res => res.json()).then(resData => {
                    if (resData.success) {
                        addLog(`Synced ${updates.length} attendance statuses to Google Sheet (Col C).`, 'success');
                    }
                }).catch(e => console.warn('Background sheet sync warning:', e.message));
            }
        }
    } catch (err) {
        console.error('Group mention error:', err);
        addLog(`❌ Group mention error: ${err.message}`, 'error');
        showToast(`Group mention error: ${err.message}`, 'error');
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = `<span class="material-symbols-outlined text-[18px]">send</span><span>Send Group Mention Now</span>`;
        }
    }
}
window.sendAbsentTabMentionDirect = sendAbsentTabMentionDirect;

// ── Send Private WhatsApp Messages to each absent member individually ──
async function sendPrivateMessagesToAbsent() {
    const absentList = absentTabAllRecords.filter(r => !absentTabAttendingSet.has(getRecordKey(r)));
    const templateInput = document.getElementById('private-absent-message-input');
    const messageTemplate = templateInput ? templateInput.value.trim() : '';
    const minDelaySec = parseInt(document.getElementById('private-absent-min-delay')?.value || '8', 10);
    const maxDelaySec = parseInt(document.getElementById('private-absent-max-delay')?.value || '16', 10);

    if (!messageTemplate) {
        showToast('Please write a message template first.', 'warning');
        if (templateInput) templateInput.focus();
        return;
    }
    if (absentList.length === 0) {
        showToast('No absent members to message. All members are marked Present!', 'info');
        return;
    }

    const btn = document.getElementById('btn-send-private-absent');
    const cancelBtn = document.getElementById('btn-cancel-private-absent');
    const progressWrap = document.getElementById('private-absent-progress-wrap');
    const progressBar = document.getElementById('private-absent-progress-bar');
    const progressLabel = document.getElementById('private-absent-progress-label');
    const progressCount = document.getElementById('private-absent-progress-count');
    const statusDot = document.getElementById('private-absent-status-dot');

    if (btn) { btn.disabled = true; btn.style.display = 'none'; }
    if (cancelBtn) { cancelBtn.classList.remove('hidden'); }
    if (progressWrap) progressWrap.classList.remove('hidden');
    if (statusDot) statusDot.classList.remove('hidden');
    if (progressBar) progressBar.style.width = '0%';
    if (progressLabel) progressLabel.textContent = 'Connecting to server...';
    if (progressCount) progressCount.textContent = `0 / ${absentList.length}`;

    addLog(`📩 Starting private messages to ${absentList.length} absent members (delay: ${minDelaySec}–${maxDelaySec}s)...`, 'system');

    try {
        const response = await fetch(`${socketServerUrl}/api/send-private-absent`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ absentList, messageTemplate, minDelaySec, maxDelaySec, spreadsheetId: currentSpreadsheetId })
        });

        if (response.status === 404) {
            throw new Error('Please restart the server terminal: Press Ctrl+C in terminal and run "npm start" to load the new private messaging update.');
        }

        const data = await response.json();
        if (!response.ok || data.error) throw new Error(data.error || 'Failed to start private messaging.');
        addLog(`✅ ${data.message}`, 'success');
        showToast(data.message, 'success');
        if (progressLabel) progressLabel.textContent = 'Preparing queue...';
    } catch (err) {
        addLog(`❌ Private message error: ${err.message}`, 'error');
        showToast(`Error: ${err.message}`, 'error');
        if (btn) { btn.disabled = false; btn.style.display = 'flex'; }
        if (cancelBtn) { cancelBtn.classList.add('hidden'); }
        if (statusDot) statusDot.classList.add('hidden');
        if (progressLabel) progressLabel.textContent = `Error: ${err.message}`;
    }
}
window.sendPrivateMessagesToAbsent = sendPrivateMessagesToAbsent;

// Cancel Private Messages
async function cancelPrivateAbsentMessages() {
    const cancelBtn = document.getElementById('btn-cancel-private-absent');
    if (cancelBtn) { cancelBtn.disabled = true; cancelBtn.textContent = 'Stopping...'; }
    addLog('Requesting stop for private messaging...', 'warning');
    try {
        await fetch(`${socketServerUrl}/api/cancel-private-absent`, { method: 'POST' });
        showToast('Private messaging stop requested.', 'info');
    } catch (e) {
        console.error('Cancel request error:', e);
    }
}
window.cancelPrivateAbsentMessages = cancelPrivateAbsentMessages;

// Live Countdown Ticker for Private Absent Messages (Confirmation System Style)
let privateAbsentCountdownInterval = null;

function startPrivateAbsentCountdown(seconds, name) {
    if (privateAbsentCountdownInterval) clearInterval(privateAbsentCountdownInterval);
    let remaining = seconds;
    const timerEl = document.getElementById('private-absent-countdown-timer');
    const tickEl = document.getElementById('private-absent-delay-tick');
    const patternEl = document.getElementById('private-absent-delay-pattern');
    const labelEl = document.getElementById('private-absent-progress-label');

    if (timerEl) timerEl.textContent = `00:${remaining < 10 ? '0' + remaining : remaining}s`;
    if (patternEl) patternEl.textContent = `Anti-Ban Delay (${seconds}s)`;
    if (labelEl && name) labelEl.textContent = `Waiting for next contact...`;

    privateAbsentCountdownInterval = setInterval(() => {
        remaining--;
        if (remaining <= 0) {
            clearInterval(privateAbsentCountdownInterval);
            privateAbsentCountdownInterval = null;
            if (timerEl) timerEl.textContent = '00:00s';
            if (tickEl) tickEl.style.width = '100%';
        } else {
            if (timerEl) timerEl.textContent = `00:${remaining < 10 ? '0' + remaining : remaining}s`;
            const pct = Math.round(((seconds - remaining) / seconds) * 100);
            if (tickEl) tickEl.style.width = `${pct}%`;
        }
    }, 1000);
}

// ── Handle live progress updates for private absent messages ──
socket.on('private-absent-progress', (data) => {
    const progressWrap = document.getElementById('private-absent-progress-wrap');
    const progressBar = document.getElementById('private-absent-progress-bar');
    const progressLabel = document.getElementById('private-absent-progress-label');
    const progressCount = document.getElementById('private-absent-progress-count');
    const btn = document.getElementById('btn-send-private-absent');
    const cancelBtn = document.getElementById('btn-cancel-private-absent');
    const statusDot = document.getElementById('private-absent-status-dot');
    const timerEl = document.getElementById('private-absent-countdown-timer');
    const tickEl = document.getElementById('private-absent-delay-tick');
    const pctEl = document.getElementById('private-absent-progress-pct');

    const pct = data.total > 0 ? Math.round(((data.index + 1) / data.total) * 100) : 0;
    if (progressBar) progressBar.style.width = `${Math.min(pct, 100)}%`;
    if (progressCount) progressCount.textContent = `${Math.min(data.index + 1, data.total)} / ${data.total}`;
    if (pctEl) pctEl.textContent = `${Math.min(pct, 100)}%`;

    if (data.status === 'sent') {
        if (privateAbsentCountdownInterval) clearInterval(privateAbsentCountdownInterval);
        if (timerEl) timerEl.textContent = '00:00s';
        if (progressLabel) progressLabel.textContent = `✅ Sent to ${data.name}`;
        if (data.meta) {
            const updateMeta = (arr) => {
                if (!Array.isArray(arr)) return;
                const match = arr.find(r => (data.sheetRowIndex && r.sheetRowIndex === data.sheetRowIndex) || (data.phone && r.phone === data.phone));
                if (match) {
                    if (data.meta.username) match.waUsername = data.meta.username;
                    if (data.meta.lid) match.waLid = data.meta.lid;
                    if (data.meta.displayName) match.waDisplayName = data.meta.displayName;
                }
            };
            updateMeta(allLoadedRecords);
            updateMeta(slicedBatchRecords);
            updateMeta(absentTabAllRecords);
        }
        addLog(`✅ [Private] Sent to ${data.name}`, 'success');
    } else if (data.status === 'no_whatsapp') {
        if (privateAbsentCountdownInterval) clearInterval(privateAbsentCountdownInterval);
        if (timerEl) timerEl.textContent = '00:00s';
        if (progressLabel) progressLabel.textContent = `⚠️ No WhatsApp: ${data.name}`;
        addLog(`⚠️ [Private] ${data.name}: No WhatsApp account`, 'warning');
    } else if (data.status === 'failed') {
        if (privateAbsentCountdownInterval) clearInterval(privateAbsentCountdownInterval);
        if (timerEl) timerEl.textContent = '00:00s';
        if (progressLabel) progressLabel.textContent = `❌ Failed: ${data.name}`;
        addLog(`❌ [Private] Failed to send to ${data.name}: ${data.error || ''}`, 'error');
    } else if (data.status === 'delay') {
        startPrivateAbsentCountdown(data.delaySec, data.name);
    } else if (data.status === 'skipped') {
        if (progressLabel) progressLabel.textContent = `⏭️ Skipped (invalid phone): ${data.name}`;
        addLog(`⏭️ [Private] Skipped ${data.name}: invalid phone`, 'warning');
    } else if (data.status === 'cancelled') {
        if (privateAbsentCountdownInterval) clearInterval(privateAbsentCountdownInterval);
        if (timerEl) timerEl.textContent = '00:00s';
        if (progressLabel) progressLabel.textContent = `⏹️ Cancelled. Sent: ${data.sent} | Failed: ${data.failed}`;
        if (btn) { btn.disabled = false; btn.style.display = 'flex'; }
        if (cancelBtn) { cancelBtn.classList.add('hidden'); cancelBtn.disabled = false; cancelBtn.innerHTML = `<span class="material-symbols-outlined text-[16px]">stop_circle</span><span>Stop Sending</span>`; }
        if (statusDot) statusDot.classList.add('hidden');
        addLog(`⏹️ Private messaging stopped by user. Sent: ${data.sent}, Failed: ${data.failed}`, 'warning');
        showToast(`Private messaging stopped. (Sent: ${data.sent})`, 'info');
    } else if (data.status === 'complete') {
        if (privateAbsentCountdownInterval) clearInterval(privateAbsentCountdownInterval);
        if (timerEl) timerEl.textContent = '00:00s';
        if (tickEl) tickEl.style.width = '100%';
        if (progressBar) progressBar.style.width = '100%';
        if (pctEl) pctEl.textContent = '100%';
        if (progressLabel) progressLabel.textContent = `✅ Done! Sent: ${data.sent} | Failed: ${data.failed}`;
        if (progressCount) progressCount.textContent = `${data.total} / ${data.total}`;
        if (btn) { btn.disabled = false; btn.style.display = 'flex'; }
        if (cancelBtn) { cancelBtn.classList.add('hidden'); cancelBtn.disabled = false; cancelBtn.innerHTML = `<span class="material-symbols-outlined text-[16px]">stop_circle</span><span>Stop Sending</span>`; }
        if (statusDot) statusDot.classList.add('hidden');
        addLog(`✅ Private messaging complete — Sent: ${data.sent}, Failed: ${data.failed}`, 'success');
        showToast(`Private messages done! Sent: ${data.sent}, Failed: ${data.failed}`, 'success');
    }
});

// Refresh Data from Sheet
function refreshAbsentTabData() {
    absentTabInitialized = false;
    const textarea = document.getElementById('manual-absent-names-textarea');
    if (textarea) textarea.value = '';
    initAbsentTab(true);
    showToast('Attendance data refreshed from Sheet.', 'success');
}
window.refreshAbsentTabData = refreshAbsentTabData;

// Switch between Group Mention and Private Messages action panels
function switchAbsentActionTab(mode) {
    const btnGroup = document.getElementById('btn-absent-mode-group');
    const btnPrivate = document.getElementById('btn-absent-mode-private');
    const panelGroup = document.getElementById('panel-group-mention');
    const panelPrivate = document.getElementById('panel-private-messages');

    if (mode === 'private') {
        if (btnGroup) {
            btnGroup.className = 'flex-1 py-2 px-3 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-2 text-on-surface-variant hover:text-emerald-300 hover:bg-surface-container cursor-pointer';
        }
        if (btnPrivate) {
            btnPrivate.className = 'flex-1 py-2 px-3 rounded-xl text-xs font-black transition-all flex items-center justify-center gap-2 bg-gradient-to-r from-rose-500 to-pink-500 text-white shadow-md cursor-pointer';
        }
        if (panelGroup) panelGroup.classList.add('hidden');
        if (panelPrivate) panelPrivate.classList.remove('hidden');
    } else {
        if (btnGroup) {
            btnGroup.className = 'flex-1 py-2 px-3 rounded-xl text-xs font-black transition-all flex items-center justify-center gap-2 bg-gradient-to-r from-emerald-500 to-teal-500 text-on-primary shadow-md cursor-pointer';
        }
        if (btnPrivate) {
            btnPrivate.className = 'flex-1 py-2 px-3 rounded-xl text-xs font-bold transition-all flex items-center justify-center gap-2 text-on-surface-variant hover:text-rose-300 hover:bg-surface-container cursor-pointer';
        }
        if (panelGroup) panelGroup.classList.remove('hidden');
        if (panelPrivate) panelPrivate.classList.add('hidden');
    }
}
window.switchAbsentActionTab = switchAbsentActionTab;

// Helper: Insert variable tag into private message textarea
function insertPrivateTag(tag) {
    const textarea = document.getElementById('private-absent-message-input');
    if (!textarea) return;
    const start = textarea.selectionStart || 0;
    const end = textarea.selectionEnd || 0;
    const text = textarea.value;
    textarea.value = text.substring(0, start) + tag + text.substring(end);
    textarea.focus();
    textarea.selectionStart = textarea.selectionEnd = start + tag.length;
}
window.insertPrivateTag = insertPrivateTag;


