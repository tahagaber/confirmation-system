// ==========================================
let isHidePresentOnly = false;

function toggleHidePresent(checked) {
    isHidePresentOnly = Boolean(checked);
    renderRecipientTable();
    updateKPIStats();
}
window.toggleHidePresent = toggleHidePresent;

function switchTableTab(tabName, btnElem) {
    activeTableTab = tabName;
    document.querySelectorAll('.tab-btn').forEach(b => {
        b.classList.remove('border-primary', 'text-primary', 'bg-primary/10', 'active');
        b.classList.add('border-outline-variant/20', 'text-on-surface-variant');
    });
    if (btnElem) {
        btnElem.classList.add('border-primary', 'text-primary', 'bg-primary/10', 'active');
        btnElem.classList.remove('border-outline-variant/20', 'text-on-surface-variant');
    }
    renderRecipientTable();
}

if (searchInput) {
    searchInput.addEventListener('input', (e) => {
        activeSearchQuery = e.target.value.toLowerCase().trim();
        renderRecipientTable();
        updateKPIStats();
    });
}

function getFilteredDataset() {
    if (!slicedBatchRecords) return [];
    return slicedBatchRecords.filter(rec => {
        // Attendance Hide Present Mode: If user checked "Hide Present", hide anyone who is Attending/Present so only Absent remain
        if (isHidePresentOnly && (rec.sheetStatus === 'Attending' || rec.sheetStatus === 'Present')) {
            return false;
        }

        // Tab filter
        if (activeTableTab === 'absent') {
            if (rec.sheetStatus !== 'Absent') return false;
        } else if (activeTableTab === 'present') {
            if (rec.sheetStatus !== 'Attending' && rec.sheetStatus !== 'Present') return false;
        } else if (activeTableTab === 'issues') {
            const isIssue = rec.status.includes('Failed') || rec.status.includes('Invalid') || rec.status.includes('Skipped') || rec.status.includes('No WhatsApp') || rec.sheetStatus === 'Issue';
            if (!isIssue) return false;
        } else if (activeTableTab === 'delivered') {
            if (!rec.status.includes('Sent')) return false;
        } else if (activeTableTab === 'pending') {
            if (rec.status.includes('Sent') || rec.status.includes('Failed') || rec.status.includes('Invalid')) return false;
        }

        // Search filter
        if (activeSearchQuery) {
            const nameMatch = String(rec.name || '').toLowerCase().includes(activeSearchQuery);
            const phoneMatch = String(rec.phone || '').toLowerCase().includes(activeSearchQuery);
            const commentMatch = String(rec.comment || '').toLowerCase().includes(activeSearchQuery);
            if (!nameMatch && !phoneMatch && !commentMatch) return false;
        }

        return true;
    });
}

function renderRecipientTable() {
    if (!recipientTableBody) return;

    if (!slicedBatchRecords || slicedBatchRecords.length === 0) {
        recipientTableBody.innerHTML = `
            <tr>
                <td colspan="7" class="px-6 py-12 text-center text-on-surface-variant font-medium">
                    No contacts loaded. Click <strong class="text-primary cursor-pointer" onclick="document.getElementById('import-modal').classList.remove('hidden')">Import Contacts</strong> to load data.
                </td>
            </tr>
        `;
        if (displayedCountLabel) displayedCountLabel.textContent = '0 contacts loaded';
        if (issuesBadge) issuesBadge.textContent = 0;
        return;
    }

    const filtered = getFilteredDataset();

    if (displayedCountLabel) displayedCountLabel.textContent = `Showing ${filtered.length} of ${slicedBatchRecords.length} contacts`;

    // Calculate issues count for badge (including manual Issue status)
    const issuesCount = slicedBatchRecords.filter(r => r.status.includes('Failed') || r.status.includes('Invalid') || r.status.includes('Skipped') || r.status.includes('No WhatsApp') || r.sheetStatus === 'Issue').length;
    if (issuesBadge) issuesBadge.textContent = issuesCount;

    if (filtered.length === 0) {
        recipientTableBody.innerHTML = `
            <tr>
                <td colspan="7" class="px-6 py-8 text-center text-on-surface-variant font-medium">
                    No matching contacts for tab "${activeTableTab.toUpperCase()}" / search query "${activeSearchQuery}".
                </td>
            </tr>
        `;
        return;
    }

    recipientTableBody.innerHTML = filtered.map((item) => {
        let badgeStyle = 'bg-surface-container text-on-surface-variant border-outline-variant/30';
        let badgeIcon = 'hourglass_empty';

        if (item.status.includes('Sent')) {
            badgeStyle = 'bg-emerald-500/15 text-emerald-400 border-emerald-500/40 shadow-[0_0_10px_rgba(78,222,163,0.15)] font-bold';
            badgeIcon = 'check_circle';
        } else if (item.status.includes('No WhatsApp') || item.status.includes('Invalid')) {
            badgeStyle = 'bg-rose-500/20 text-rose-300 border-rose-500/40 font-extrabold shadow-[0_0_10px_rgba(244,63,94,0.2)]';
            badgeIcon = 'warning';
        } else if (item.status.includes('Failed')) {
            badgeStyle = 'bg-rose-500/20 text-rose-400 border-rose-500/30 font-bold';
            badgeIcon = 'error';
        } else if (item.status.includes('Skipped')) {
            badgeStyle = 'bg-purple-500/15 text-purple-300 border-purple-500/40 font-semibold';
            badgeIcon = 'content_copy';
        }

        const isIssue = item.status.includes('No WhatsApp') || item.status.includes('Failed') || item.status.includes('Invalid') || item.sheetStatus === 'Issue';
        const isGroupItem = Boolean(item.isGroup || (item.phone && (item.phone.includes('chat.whatsapp.com') || item.phone.endsWith('@g.us'))));

        const firstLetter = (item.name && item.name.trim()) ? item.name.trim().charAt(0).toUpperCase() : '?';
        const avatarBg = isIssue 
            ? 'bg-gradient-to-tr from-rose-500/30 to-red-600/30 border-rose-500/40 text-rose-300'
            : (isGroupItem 
                ? 'bg-gradient-to-tr from-cyan-500/30 to-blue-600/30 border-cyan-500/40 text-cyan-300 shadow-[0_0_10px_rgba(6,182,212,0.15)]'
                : 'bg-gradient-to-tr from-emerald-500/20 to-teal-500/30 border-emerald-500/30 text-emerald-400');

        const avatarIcon = isGroupItem 
            ? `<span class="material-symbols-outlined text-[18px]">groups</span>` 
            : firstLetter;

        const typeBadge = isGroupItem 
            ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-extrabold rounded-full bg-cyan-500/20 text-cyan-300 border border-cyan-500/40 uppercase tracking-wider">
                <span class="material-symbols-outlined text-[12px]">groups</span> Group
               </span>` 
            : '';

        const phoneIcon = isGroupItem ? 'groups' : 'call';
        const phoneIconColor = isGroupItem ? 'text-cyan-400 opacity-90' : 'opacity-60';

        let selectColor = 'bg-surface-container/70 border-outline-variant/30 text-on-surface';
        if (item.sheetStatus === 'Attending' || item.sheetStatus === 'Present') selectColor = 'bg-emerald-500/10 border-emerald-500/40 text-emerald-400 font-bold';
        else if (item.sheetStatus === 'Absent') selectColor = 'bg-rose-500/20 border-rose-500/50 text-rose-300 font-bold';
        else if (item.sheetStatus === 'No Response') selectColor = 'bg-amber-500/10 border-amber-500/40 text-amber-400 font-bold';
        else if (item.sheetStatus === 'Excused') selectColor = 'bg-indigo-500/10 border-indigo-500/40 text-indigo-300 font-bold';
        else if (item.sheetStatus === 'Issue') selectColor = 'bg-rose-500/20 border-rose-500/50 text-rose-400 font-extrabold animate-pulse';

        const isCommentGroupLink = Boolean(item.comment && (item.comment.includes('chat.whatsapp.com') || item.comment.endsWith('@g.us')));

        // Message Pattern Badge for Cyclic Rotation
        let patternBadge = '';
        if (currentTemplateMode === 'rotating' && rotatingTemplates && rotatingTemplates.length > 0) {
            const tNum = item.templateNum || 1;
            const colors = [
                'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
                'bg-cyan-500/15 text-cyan-400 border-cyan-500/30',
                'bg-indigo-500/15 text-indigo-400 border-indigo-500/30',
                'bg-amber-500/15 text-amber-400 border-amber-500/30',
                'bg-purple-500/15 text-purple-400 border-purple-500/30'
            ];
            const colorClass = colors[(tNum - 1) % colors.length];
            if (item.status && item.status.includes('Sent')) {
                patternBadge = `<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10px] font-bold ${colorClass} font-mono shadow-sm" title="Template dispatched"><span class="material-symbols-outlined text-[12px]">done_all</span>Message #${tNum}</span>`;
            } else {
                patternBadge = `<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10px] font-bold ${colorClass} font-mono"><span class="w-1.5 h-1.5 rounded-full bg-current"></span>Message #${tNum}</span>`;
            }
        } else {
            patternBadge = `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] bg-surface-container text-on-surface-variant border border-outline-variant/30 font-mono">Single Template</span>`;
        }

        return `
            <tr class="hover:bg-surface-container-highest/30 transition-all duration-200 border-b border-outline-variant/10 ${isIssue ? 'bg-rose-950/20 border-l-4 border-l-rose-500' : (isGroupItem ? 'bg-cyan-950/10 border-l-2 border-l-cyan-500/40' : '')}">
                <td class="px-5 py-4 font-mono font-extrabold text-on-surface-variant/80 text-xs">#${item.sheetRowIndex}</td>
                <td class="px-5 py-4">
                    <div class="flex items-center gap-3">
                        <div class="w-9 h-9 rounded-full border ${avatarBg} flex items-center justify-center font-bold text-sm flex-shrink-0 shadow-sm">
                            ${avatarIcon}
                        </div>
                        <div class="flex flex-col">
                            <span class="font-bold text-on-surface text-sm tracking-tight flex items-center gap-2">
                                ${item.name}
                                ${typeBadge}
                            </span>
                            <span class="font-mono text-[11px] text-on-surface-variant/80 flex items-center gap-1 mt-0.5 truncate max-w-[220px]" title="${item.phone}">
                                <span class="material-symbols-outlined text-[13px] ${phoneIconColor}">${phoneIcon}</span> ${item.phone}
                            </span>
                        </div>
                    </div>
                </td>
                <td class="px-5 py-4 text-center">
                    ${patternBadge}
                </td>
                <td class="px-5 py-4 text-center">
                    <span class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-[10px] tracking-wide uppercase ${badgeStyle}">
                        <span class="material-symbols-outlined text-[14px]">${badgeIcon}</span> ${item.status}
                    </span>
                </td>
                <td class="px-5 py-4">
                    <div class="flex flex-col gap-1.5 min-w-[170px]">
                        <!-- Quick Attendance Buttons: Present vs Absent -->
                        <div class="flex items-center gap-1.5">
                            <button type="button" onclick="markAttendance(${item.sheetRowIndex}, 'Present')" 
                                class="flex-1 flex items-center justify-center gap-1 py-1 px-2 rounded-lg text-[11px] font-bold transition-all ${(item.sheetStatus === 'Attending' || item.sheetStatus === 'Present') ? 'bg-emerald-500 text-white shadow-sm shadow-emerald-500/30' : 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 hover:bg-emerald-500/20'}" 
                                title="Mark as Present (Attending)">
                                <span class="material-symbols-outlined text-[13px]">check_circle</span>
                                <span>Present</span>
                            </button>
                            <button type="button" onclick="markAttendance(${item.sheetRowIndex}, 'Absent')" 
                                class="flex-1 flex items-center justify-center gap-1 py-1 px-2 rounded-lg text-[11px] font-bold transition-all ${item.sheetStatus === 'Absent' ? 'bg-rose-500 text-white shadow-sm shadow-rose-500/30' : 'bg-rose-500/10 text-rose-400 border border-rose-500/30 hover:bg-rose-500/20'}" 
                                title="Mark as Absent">
                                <span class="material-symbols-outlined text-[13px]">cancel</span>
                                <span>Absent</span>
                            </button>
                        </div>
                        
                        <!-- Dropdown Status selector for additional states -->
                        <select onchange="updateRowSheetStatus(${item.sheetRowIndex}, this.value)" class="${selectColor} text-[11px] py-1 px-2 rounded-lg border outline-none cursor-pointer transition-all hover:brightness-110">
                            <option value="Attending" ${(item.sheetStatus === 'Attending' || item.sheetStatus === 'Present') ? 'selected' : ''}>✓ Attending</option>
                            <option value="Absent" ${item.sheetStatus === 'Absent' ? 'selected' : ''}>❌ Absent</option>
                            <option value="No Response" ${item.sheetStatus === 'No Response' ? 'selected' : ''}>⏳ No Response</option>
                            <option value="Excused" ${item.sheetStatus === 'Excused' ? 'selected' : ''}>✉ Excused</option>
                            <option value="Issue" ${item.sheetStatus === 'Issue' ? 'selected' : ''}>⚠ Issue / Invalid</option>
                        </select>
                    </div>
                </td>
                <td class="px-5 py-4">
                    <div class="flex flex-col gap-1 min-w-[210px]">
                        <div class="relative flex items-center">
                            <span class="material-symbols-outlined absolute left-2.5 text-on-surface-variant/60 text-[16px] pointer-events-none">${isCommentGroupLink ? 'groups' : 'edit_note'}</span>
                            <input type="text" value="${item.comment || ''}" placeholder="Add note or WhatsApp Group Link..." onchange="updateRowComment(${item.sheetRowIndex}, this.value)" class="w-full bg-surface-container/60 border ${isCommentGroupLink ? 'border-cyan-500/40 text-cyan-300' : 'border-outline-variant/30 text-on-surface'} pl-8 pr-3 py-1.5 rounded-xl text-xs focus:border-primary focus:ring-1 focus:ring-primary/40 focus:bg-surface-container-highest/60 outline-none transition-all">
                        </div>
                        ${isCommentGroupLink ? `
                            <div class="flex items-center gap-1 text-[10px] text-cyan-400 font-mono">
                                <span class="material-symbols-outlined text-[12px]">link</span>
                                <span class="truncate">WhatsApp Group Link Active</span>
                            </div>
                        ` : ''}
                    </div>
                </td>
                <td class="px-5 py-4 text-right">
                    <div class="flex items-center justify-end gap-2">
                        <button onclick="syncRowToSheet(${item.sheetRowIndex})" class="flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-surface-container hover:bg-primary/10 hover:border-primary/40 border border-outline-variant/30 text-on-surface-variant hover:text-primary transition-all text-xs font-semibold" title="Sync Status & Comment to Google Sheet">
                            <span class="material-symbols-outlined text-[16px]">cloud_upload</span>
                            <span>Sync</span>
                        </button>
                    </div>
                </td>
            </tr>
        `;
    }).join('');

    const mirror = document.getElementById('contacts-table-mirror');
    const originalTable = document.getElementById('recipient-table');
    if (mirror && originalTable && !document.getElementById('view-contacts').classList.contains('hidden')) {
        mirror.innerHTML = originalTable.outerHTML;
    }

    updateAttendanceUIStats();
}

// Quick Attendance Marker: Present (Attending) vs Absent
function markAttendance(sheetRowIndex, status) {
    const target = slicedBatchRecords.find(r => r.sheetRowIndex === sheetRowIndex);
    if (!target) return;

    const newStatus = (status === 'Present' || status === 'Attending') ? 'Attending' : 'Absent';
    target.sheetStatus = newStatus;

    if (allLoadedRecords) {
        const mainTarget = allLoadedRecords.find(r => r.sheetRowIndex === sheetRowIndex);
        if (mainTarget) mainTarget.sheetStatus = newStatus;
    }

    // Sync status to Google Sheet (Col C in English)
    syncRowToSheet(sheetRowIndex);

    updateAttendanceUIStats();
    updateKPIStats();
    updateChartsRealtime();

    if (isHidePresentOnly && newStatus === 'Attending') {
        showToast(`Row #${sheetRowIndex} marked Present & removed from view (Attending)`, 'info');
    } else {
        showToast(`Row #${sheetRowIndex} marked as: ${newStatus}`, newStatus === 'Absent' ? 'error' : 'success');
    }

    renderRecipientTable();
}
window.markAttendance = markAttendance;

// Handle Sheet Status update & Syncing to Google Sheet
function updateRowSheetStatus(sheetRowIndex, newStatus) {
    const target = slicedBatchRecords.find(r => r.sheetRowIndex === sheetRowIndex);
    if (target) {
        target.sheetStatus = newStatus;
        if (allLoadedRecords) {
            const mainTarget = allLoadedRecords.find(r => r.sheetRowIndex === sheetRowIndex);
            if (mainTarget) mainTarget.sheetStatus = newStatus;
        }
        updateAttendanceUIStats();
        updateKPIStats();
        updateChartsRealtime();
        syncRowToSheet(sheetRowIndex);
        showToast(`Updated Row #${sheetRowIndex} status to: ${newStatus}`, newStatus === 'Issue' ? 'error' : 'info');
        renderRecipientTable();
    }
}

let commentDebounceTimer = null;
function updateRowComment(sheetRowIndex, newComment) {
    const target = slicedBatchRecords.find(r => r.sheetRowIndex === sheetRowIndex);
    if (target) {
        target.comment = newComment;
        if (allLoadedRecords) {
            const mainTarget = allLoadedRecords.find(r => r.sheetRowIndex === sheetRowIndex);
            if (mainTarget) mainTarget.comment = newComment;
        }

        // If the comment contains a WhatsApp group link, auto-activate it
        const trimmed = String(newComment || '').trim();
        if (trimmed.includes('chat.whatsapp.com') || trimmed.endsWith('@g.us')) {
            activeWhatsAppGroupLink = trimmed;
            const input = document.getElementById('attendance-group-link');
            if (input) input.value = trimmed;
            const badge = document.getElementById('group-link-detect-badge');
            if (badge) badge.classList.remove('hidden');
        }

        clearTimeout(commentDebounceTimer);
        commentDebounceTimer = setTimeout(() => {
            syncRowToSheet(sheetRowIndex);
        }, 600);
    }
}

// Attendance Summary Counts
function updateAttendanceUIStats() {
    const records = (slicedBatchRecords && slicedBatchRecords.length > 0) ? slicedBatchRecords : (allLoadedRecords || []);
    const total = records.length;
    const present = records.filter(r => r.sheetStatus === 'Attending' || r.sheetStatus === 'Present').length;
    const absent = records.filter(r => r.sheetStatus === 'Absent').length;

    const totalEl = document.getElementById('att-summary-total');
    const presentEl = document.getElementById('att-summary-present');
    const absentEl = document.getElementById('att-summary-absent');
    const absentHeaderEl = document.getElementById('absent-header-count');
    const absentBadgeEl = document.getElementById('absent-badge');
    const presentBadgeEl = document.getElementById('present-badge');

    if (totalEl) totalEl.textContent = total;
    if (presentEl) presentEl.textContent = present;
    if (absentEl) absentEl.textContent = absent;
    if (absentHeaderEl) absentHeaderEl.textContent = absent;
    if (absentBadgeEl) absentBadgeEl.textContent = absent;
    if (presentBadgeEl) presentBadgeEl.textContent = present;
}
window.updateAttendanceUIStats = updateAttendanceUIStats;

// WhatsApp Group Link Management
let activeWhatsAppGroupLink = '';

function onGroupLinkChange(val) {
    activeWhatsAppGroupLink = String(val || '').trim();
    const badge = document.getElementById('group-link-detect-badge');
    if (badge) {
        if (activeWhatsAppGroupLink.includes('chat.whatsapp.com') || activeWhatsAppGroupLink.endsWith('@g.us')) {
            badge.classList.remove('hidden');
        } else {
            badge.classList.add('hidden');
        }
    }
}
window.onGroupLinkChange = onGroupLinkChange;

function detectGroupLinkFromRecords(records) {
    if (!records || records.length === 0) return;
    for (const r of records) {
        const comm = String(r.comment || '').trim();
        if (comm.includes('chat.whatsapp.com') || comm.endsWith('@g.us')) {
            activeWhatsAppGroupLink = comm;
            const input = document.getElementById('attendance-group-link');
            if (input) input.value = comm;
            const badge = document.getElementById('group-link-detect-badge');
            if (badge) badge.classList.remove('hidden');
            break;
        }
    }
}

// ==========================================
// Absent Members Group Mention Workflow
// ==========================================
function openAbsentMentionModal() {
    const records = (slicedBatchRecords && slicedBatchRecords.length > 0) ? slicedBatchRecords : (allLoadedRecords || []);
    const absentMembers = records.filter(r => r.sheetStatus === 'Absent');

    const modal = document.getElementById('absent-mention-modal');
    if (!modal) return;

    const targetInput = document.getElementById('mention-group-target');
    if (targetInput) {
        if (!activeWhatsAppGroupLink) detectGroupLinkFromRecords(records);
        targetInput.value = activeWhatsAppGroupLink || '';
    }

    const countEl = document.getElementById('modal-absent-count');
    if (countEl) countEl.textContent = absentMembers.length;

    const pillsEl = document.getElementById('modal-absent-pills');
    if (pillsEl) {
        if (absentMembers.length === 0) {
            pillsEl.innerHTML = `<span class="text-xs text-on-surface-variant/80 italic p-1">No members are currently marked "Absent". Click "Absent" button on any contact in the table to add them here.</span>`;
        } else {
            pillsEl.innerHTML = absentMembers.map(m => `
                <span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs font-semibold">
                    <span class="material-symbols-outlined text-[13px]">person</span>
                    <span>${m.name}</span>
                </span>
            `).join('');
        }
    }

    regenerateMentionMessage('ar');
    modal.classList.remove('hidden');
}
window.openAbsentMentionModal = openAbsentMentionModal;

function closeAbsentMentionModal() {
    const modal = document.getElementById('absent-mention-modal');
    if (modal) modal.classList.add('hidden');
}
window.closeAbsentMentionModal = closeAbsentMentionModal;

function regenerateMentionMessage(lang) {
    const records = (slicedBatchRecords && slicedBatchRecords.length > 0) ? slicedBatchRecords : (allLoadedRecords || []);
    const absentMembers = records.filter(r => r.sheetStatus === 'Absent');
    const groupName = getActiveGroupName();
    const textarea = document.getElementById('modal-mention-textarea');
    if (!textarea) return;

    const mentionsList = absentMembers.length > 0 
        ? absentMembers.map(m => `@${m.name}`).join('  ')
        : '@Member1 @Member2';

    let msg = '';
    if (lang === 'ar') {
        msg = [
            `📋 *تقرير الحضور والغياب — ${groupName}*`,
            ``,
            `❌ *الأعضاء الغائبين (Absent Members):*`,
            mentionsList,
            ``,
            `📌 *برجاء توضيح سبب عدم الحضور اليوم.*`,
            ``,
            `_تم الإرسال عبر نظام System Taha_`
        ].join('\n');
    } else {
        msg = [
            `📋 *Attendance Report — ${groupName}*`,
            ``,
            `❌ *Absent Members:*`,
            mentionsList,
            ``,
            `📌 *Please let us know why you could not attend today's session.*`,
            ``,
            `_Sent via System Taha Dispatch System_`
        ].join('\n');
    }

    textarea.value = msg;
}
window.regenerateMentionMessage = regenerateMentionMessage;

async function sendAbsentMentionViaWebClient() {
    const targetInput = document.getElementById('mention-group-target');
    const textarea = document.getElementById('modal-mention-textarea');
    const groupTarget = targetInput ? targetInput.value.trim() : '';
    const message = textarea ? textarea.value.trim() : '';

    if (!groupTarget) {
        showToast('Please enter or paste the WhatsApp Group Link (e.g. https://chat.whatsapp.com/...)', 'error');
        if (targetInput) targetInput.focus();
        return;
    }
    if (!message) {
        showToast('Please enter a message to send.', 'error');
        return;
    }

    const records = (slicedBatchRecords && slicedBatchRecords.length > 0) ? slicedBatchRecords : (allLoadedRecords || []);
    const absentList = records.filter(r => r.sheetStatus === 'Absent');

    const btn = document.getElementById('btn-send-group-mention');
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = `<span class="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></span> Sending...`;
    }

    addLog(`Sending attendance mention report to WhatsApp group: ${groupTarget}...`, 'system');

    try {
        let response = await fetch(`${socketServerUrl}/api/send-group-mention`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                groupTarget,
                message,
                absentList
            })
        });

        // Fallback to /api/send-single-message if server was not restarted yet
        if (response.status === 404) {
            response = await fetch(`${socketServerUrl}/api/send-single-message`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    phone: groupTarget,
                    name: 'Attendance Notice',
                    message
                })
            });
        }

        const data = await response.json();
        if (!response.ok || data.error) {
            throw new Error(data.error || 'Failed to dispatch group mention.');
        }

        addLog(`✅ Successfully sent attendance mention report to WhatsApp group!`, 'success');
        showToast('Attendance mention report sent to WhatsApp group successfully!', 'success');
        closeAbsentMentionModal();
    } catch (err) {
        console.error(err);
        addLog(`❌ Group mention error: ${err.message}`, 'error');
        showToast(`Group mention error: ${err.message}`, 'error');
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = `<span class="material-symbols-outlined text-[16px]">send</span><span>Send to Group Now</span>`;
        }
    }
}
window.sendAbsentMentionViaWebClient = sendAbsentMentionViaWebClient;

function openAbsentMentionInWhatsApp() {
    const targetInput = document.getElementById('mention-group-target');
    const textarea = document.getElementById('modal-mention-textarea');
    const groupTarget = targetInput ? targetInput.value.trim() : '';
    const message = textarea ? textarea.value.trim() : '';

    if (groupTarget.includes('chat.whatsapp.com')) {
        copyAbsentMentionMessage();
        window.open(groupTarget, '_blank');
        showToast('Opened WhatsApp group link! Message copied to clipboard.', 'success');
    } else {
        const encoded = encodeURIComponent(message);
        window.open(`https://api.whatsapp.com/send?text=${encoded}`, '_blank');
    }
}
window.openAbsentMentionInWhatsApp = openAbsentMentionInWhatsApp;

function copyAbsentMentionMessage() {
    const textarea = document.getElementById('modal-mention-textarea');
    if (!textarea) return;
    navigator.clipboard.writeText(textarea.value).then(() => {
        showToast('Mention message copied to clipboard!', 'success');
    }).catch(() => {
        textarea.select();
        document.execCommand('copy');
        showToast('Mention message copied to clipboard!', 'success');
    });
}
window.copyAbsentMentionMessage = copyAbsentMentionMessage;

// ==========================================
// Google Contacts vCard (.vcf) Export
