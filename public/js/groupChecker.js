// =========================================================================
// GROUP MEMBER CHECKER & MISSING MEMBER INVITER MODULE
// =========================================================================

let _checkerWaGroups = [];
let _checkerGroupSource = 'schedule'; // 'schedule' | 'whatsapp'
let _checkerFilterMode = 'today'; // 'today' | 'all' | 'custom'
let _checkerDayFilter = '';
let _checkerSelectedGroup = null;
let _checkerLastResult = null;
let _checkerActiveResultTab = 'not_found';
let _checkerInviteDelayInterval = null;
let _checkerDelayEditedManually = false;

function extractWaInviteCodeClient(link) {
    if (!link) return '';
    const match = String(link).trim().match(/chat\.whatsapp\.com\/([a-zA-Z0-9_-]+)/i);
    return match ? match[1] : '';
}

function findMatchingWaGroup(scheduleGroup) {
    if (!scheduleGroup || !Array.isArray(_checkerWaGroups) || _checkerWaGroups.length === 0) return null;
    const code = extractWaInviteCodeClient(scheduleGroup.link);
    if (code) {
        const byCode = _checkerWaGroups.find(w => w.inviteCode && w.inviteCode === code);
        if (byCode) return byCode;
    }
    const targetName = normalizeArabicText(scheduleGroup.name || '');
    if (!targetName) return null;
    return (
        _checkerWaGroups.find(w => normalizeArabicText(w.name) === targetName) ||
        _checkerWaGroups.find(w => {
            const wn = normalizeArabicText(w.name);
            return wn && (wn.includes(targetName) || targetName.includes(wn));
        }) ||
        null
    );
}

function updateCheckerSheetPill() {
    const pill = document.getElementById('checker-sheet-pill');
    const summaryTitle = document.getElementById('checker-contacts-summary-title');
    const summarySub = document.getElementById('checker-contacts-summary-sub');
    const count = Array.isArray(allLoadedRecords) ? allLoadedRecords.length : 0;
    const hasSheetId = Boolean(currentSpreadsheetId);

    if (pill) {
        const dotClass = count > 0 ? 'bg-emerald-400' : (hasSheetId ? 'bg-cyan-400' : 'bg-amber-400');
        const label = count > 0
            ? `Primary Sheet: ${count} contacts${hasSheetId ? ` (${currentSpreadsheetId.slice(0, 8)}...)` : ''}`
            : (hasSheetId ? `Sheet Saved (${currentSpreadsheetId.slice(0, 8)}...)` : 'Primary Sheet: 0 contacts');
        pill.innerHTML = `<span class="w-2 h-2 rounded-full ${dotClass}"></span><span>${escapeHtml(label)}</span>`;
    }

    if (summaryTitle) {
        summaryTitle.textContent = count > 0
            ? `Primary Sheet Contacts: ${count} loaded`
            : (hasSheetId ? `Primary Sheet Ready (${currentSpreadsheetId.slice(0, 10)}...)` : 'Primary Sheet Contacts: 0 loaded');
    }

    if (summarySub) {
        summarySub.textContent = hasSheetId
            ? `Sheet ID: ${currentSpreadsheetId} (Range A:G) • Matches Phone, WA_LID, WA_Username & WA_Display_Name`
            : 'Uses the Sheet imported from the start (Range A:G) • Matches Phone, WA_LID, WA_Username & WA_Display_Name';
    }
}
window.updateCheckerSheetPill = updateCheckerSheetPill;

function toggleCheckerExtraBox(forceState) {
    const box = document.getElementById('checker-extra-box');
    const chevron = document.getElementById('checker-extra-chevron');
    if (!box) return;
    const show = typeof forceState === 'boolean' ? forceState : box.classList.contains('hidden');
    if (show) {
        box.classList.remove('hidden');
        if (chevron) chevron.textContent = 'do_not_disturb_on';
    } else {
        box.classList.add('hidden');
        if (chevron) chevron.textContent = 'add_circle';
    }
}
window.toggleCheckerExtraBox = toggleCheckerExtraBox;

function clearCheckerExtraInput() {
    const el = document.getElementById('checker-extra-input');
    const clearBtn = document.getElementById('btn-clear-checker-extra');
    if (el) el.value = '';
    if (clearBtn) clearBtn.classList.add('hidden');
    showToast('Cleared extra input.', 'info');
}
window.clearCheckerExtraInput = clearCheckerExtraInput;

document.getElementById('checker-extra-input')?.addEventListener('input', (e) => {
    const clearBtn = document.getElementById('btn-clear-checker-extra');
    if (clearBtn) {
        if ((e.target.value || '').trim()) clearBtn.classList.remove('hidden');
        else clearBtn.classList.add('hidden');
    }
});

async function syncPrimarySheetFromChecker() {
    if (spreadsheetIdInput && !spreadsheetIdInput.value.trim() && currentSpreadsheetId) {
        spreadsheetIdInput.value = currentSpreadsheetId;
    }
    const targetId = currentSpreadsheetId || (spreadsheetIdInput ? spreadsheetIdInput.value.trim() : '');
    if (!targetId) {
        if (typeof selectImportMode === 'function') selectImportMode('sheet');
        const modal = document.getElementById('import-modal');
        if (modal) modal.classList.remove('hidden');
        showToast('Import your Primary Google Sheet (Range A:G) first.', 'info');
        return;
    }

    const ok = await fetchGoogleSheetRecords();
    if (ok) {
        updateCheckerSheetPill();
        showToast(`Synced ${allLoadedRecords.length} contacts from Primary Sheet (A:G)!`, 'success');
    }
}
window.syncPrimarySheetFromChecker = syncPrimarySheetFromChecker;

function initGroupCheckerTab() {
    const todayAr = getTodayArabicName();
    const todayLabel = document.getElementById('checker-today-label');
    if (todayLabel) todayLabel.textContent = todayAr;

    const scheduleInput = document.getElementById('checker-schedule-url-input');
    const savedScheduleUrl = getOnlineSheetUrl();
    if (scheduleInput && savedScheduleUrl && !scheduleInput.value.trim()) {
        scheduleInput.value = savedScheduleUrl;
    }

    // Sync delay inputs with site throttle settings unless customized in this session
    const minEl = document.getElementById('checker-invite-min-delay');
    const maxEl = document.getElementById('checker-invite-max-delay');
    const syncBadge = document.getElementById('checker-delay-sync-label');
    const globalMin = parseInt(document.getElementById('delay-min')?.value, 10) || 8;
    const globalMax = Math.max(globalMin, parseInt(document.getElementById('delay-max')?.value, 10) || 16);

    if (!_checkerDelayEditedManually) {
        if (minEl) minEl.value = globalMin;
        if (maxEl) maxEl.value = globalMax;
    }
    if (syncBadge) {
        const restInfo = isBatchRestEnabled
            ? ` + Rest every ${document.getElementById('rest-frequency')?.value || 20}`
            : '';
        syncBadge.textContent = `Synced (${currentDelayMode === 'fixed' ? 'Fixed' : 'Random'}${restInfo})`;
    }

    updateCheckerSheetPill();
    renderCheckerGroupCards();

    if (_checkerWaGroups.length === 0) {
        refreshGroupCheckerGroups(false);
    }
}
window.initGroupCheckerTab = initGroupCheckerTab;

async function refreshGroupCheckerGroups(userInitiated = false) {
    try {
        const res = await fetch(`${socketServerUrl}/api/checker/groups`);
        const data = await res.json();
        if (res.ok && data.success) {
            _checkerWaGroups = Array.isArray(data.groups) ? data.groups : [];
            if (_checkerSelectedGroup) {
                const match = _checkerSelectedGroup.jid
                    ? _checkerWaGroups.find(w => w.id === _checkerSelectedGroup.jid)
                    : findMatchingWaGroup(_checkerSelectedGroup);
                if (match) {
                    _checkerSelectedGroup.jid = match.id;
                    _checkerSelectedGroup.memberCount = match.participantCount;
                    _checkerSelectedGroup.isAdmin = match.isAdmin;
                    updateCheckerSelectedGroupPreview();
                }
            }
            renderCheckerGroupCards();
            if (userInitiated) {
                showToast(`Refreshed ${_checkerWaGroups.length} WhatsApp group(s).`, 'success');
            }
        } else if (userInitiated && data.error) {
            showToast(data.error, 'warning');
        }
    } catch (err) {
        if (userInitiated) {
            showToast('Could not load WhatsApp groups: ' + err.message, 'error');
        }
    }

    if (userInitiated && getOnlineSheetUrl()) {
        fetchOnlineSheetGroups();
    }
}
window.refreshGroupCheckerGroups = refreshGroupCheckerGroups;

function switchCheckerGroupSource(source) {
    _checkerGroupSource = source === 'whatsapp' ? 'whatsapp' : 'schedule';

    const btnSched = document.getElementById('btn-checker-source-schedule');
    const btnWa = document.getElementById('btn-checker-source-wa');
    const urlRow = document.getElementById('checker-schedule-url-row');
    const filtersRow = document.getElementById('checker-schedule-filters');

    if (_checkerGroupSource === 'schedule') {
        if (btnSched) btnSched.className = 'px-3 py-1 rounded-lg text-[11px] font-bold bg-violet-600 text-white shadow-sm transition-all cursor-pointer flex items-center gap-1';
        if (btnWa) btnWa.className = 'px-3 py-1 rounded-lg text-[11px] font-semibold text-on-surface-variant hover:text-on-surface transition-all cursor-pointer flex items-center gap-1';
        if (urlRow) urlRow.classList.remove('hidden');
        if (filtersRow) filtersRow.classList.remove('hidden');
    } else {
        if (btnWa) btnWa.className = 'px-3 py-1 rounded-lg text-[11px] font-bold bg-emerald-600 text-white shadow-sm transition-all cursor-pointer flex items-center gap-1';
        if (btnSched) btnSched.className = 'px-3 py-1 rounded-lg text-[11px] font-semibold text-on-surface-variant hover:text-on-surface transition-all cursor-pointer flex items-center gap-1';
        if (urlRow) urlRow.classList.add('hidden');
        if (filtersRow) filtersRow.classList.add('hidden');
        if (_checkerWaGroups.length === 0) refreshGroupCheckerGroups(false);
    }

    renderCheckerGroupCards();
}
window.switchCheckerGroupSource = switchCheckerGroupSource;

function toggleCheckerAddGroupForm(forceState) {
    const form = document.getElementById('checker-add-group-form');
    if (!form) return;
    const shouldShow = typeof forceState === 'boolean' ? forceState : form.classList.contains('hidden');
    if (shouldShow) {
        form.classList.remove('hidden');
        const dayEl = document.getElementById('checker-add-group-day');
        if (dayEl) {
            const todayAr = getTodayArabicName();
            const matchOpt = Array.from(dayEl.options).find(opt => normalizeArabicDay(opt.value) === normalizeArabicDay(todayAr));
            if (matchOpt) dayEl.value = matchOpt.value;
        }
    } else {
        form.classList.add('hidden');
    }
}
window.toggleCheckerAddGroupForm = toggleCheckerAddGroupForm;

async function saveNewGroupToScheduleSheet() {
    const nameEl = document.getElementById('checker-add-group-name');
    const linkEl = document.getElementById('checker-add-group-link');
    const timeEl = document.getElementById('checker-add-group-time');
    const dayEl = document.getElementById('checker-add-group-day');
    const btn = document.getElementById('btn-checker-save-new-group');

    const name = nameEl ? nameEl.value.trim() : '';
    const link = linkEl ? linkEl.value.trim() : '';
    const time = timeEl ? timeEl.value.trim() : '';
    const date = dayEl ? dayEl.value.trim() : '';
    const sheetId = (document.getElementById('checker-schedule-url-input')?.value || '').trim() || getOnlineSheetUrl();

    if (!name || !link) {
        showToast('Enter both Group Name and WhatsApp Link.', 'warning');
        return;
    }

    if (btn) {
        btn.disabled = true;
        btn.textContent = '...';
    }

    try {
        const res = await fetch(`${socketServerUrl}/api/online-sheet/add`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sheetId, name, link, time, date })
        });
        const data = await res.json();
        if (!res.ok || data.error) throw new Error(data.error || 'Failed to add group.');

        if (nameEl) nameEl.value = '';
        if (linkEl) linkEl.value = '';
        if (timeEl) timeEl.value = '';
        toggleCheckerAddGroupForm(false);

        showToast(`Added "${name}" to Schedule Sheet & synced across tabs!`, 'success');
        addLog(`Schedule Sheet: Added "${name}" (${date} ${time})`, 'success');

        await fetchOnlineSheetGroups();
        switchCheckerGroupSource('schedule');
        if (_checkerFilterMode === 'today' && normalizeArabicDay(date) !== normalizeArabicDay(getTodayArabicName())) {
            filterCheckerGroups('all');
        }
    } catch (err) {
        showToast('Add Group failed: ' + err.message, 'error');
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.textContent = 'Save';
        }
    }
}
window.saveNewGroupToScheduleSheet = saveNewGroupToScheduleSheet;

function onCheckerScheduleUrlChange() {
    const checkerInput = document.getElementById('checker-schedule-url-input');
    if (!checkerInput) return;
    const url = checkerInput.value.trim();
    const mentionsInput = document.getElementById('online-sheet-url-input');
    if (mentionsInput) {
        mentionsInput.value = url;
        onOnlineSheetUrlChange();
    } else {
        if (url) localStorage.setItem('online_sheet_url', url);
        else localStorage.removeItem('online_sheet_url');
        fetchOnlineSheetGroups();
    }
}
window.onCheckerScheduleUrlChange = onCheckerScheduleUrlChange;

function loadCheckerScheduleUrl() {
    const checkerInput = document.getElementById('checker-schedule-url-input');
    const url = checkerInput ? checkerInput.value.trim() : getOnlineSheetUrl();
    if (!url) {
        showToast('Paste your Group Schedules Google Sheet link first.', 'warning');
        return;
    }
    localStorage.setItem('online_sheet_url', url);
    const mentionsInput = document.getElementById('online-sheet-url-input');
    if (mentionsInput) mentionsInput.value = url;
    fetchOnlineSheetGroups();
}
window.loadCheckerScheduleUrl = loadCheckerScheduleUrl;

function filterCheckerGroups(mode) {
    _checkerFilterMode = mode;
    _checkerDayFilter = '';
    const daySelect = document.getElementById('checker-day-filter');
    if (daySelect) daySelect.value = '';

    const btnToday = document.getElementById('btn-checker-filter-today');
    const btnAll = document.getElementById('btn-checker-filter-all');
    if (mode === 'today') {
        if (btnToday) btnToday.className = 'flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/25 text-emerald-300 border border-emerald-500/50 text-xs font-bold transition-all cursor-pointer';
        if (btnAll) btnAll.className = 'flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-container hover:bg-surface-container-highest text-on-surface-variant border border-outline-variant/30 text-xs font-semibold transition-all cursor-pointer';
    } else {
        if (btnAll) btnAll.className = 'flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-violet-500/25 text-violet-300 border border-violet-500/50 text-xs font-bold transition-all cursor-pointer';
        if (btnToday) btnToday.className = 'flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-container hover:bg-surface-container-highest text-on-surface-variant border border-outline-variant/30 text-xs font-semibold transition-all cursor-pointer';
    }

    renderCheckerGroupCards();
}
window.filterCheckerGroups = filterCheckerGroups;

function filterCheckerGroupsByDay(day) {
    _checkerDayFilter = (day || '').trim();
    if (_checkerDayFilter) {
        _checkerFilterMode = 'custom';
        const btnToday = document.getElementById('btn-checker-filter-today');
        const btnAll = document.getElementById('btn-checker-filter-all');
        if (btnToday) btnToday.className = 'flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-container hover:bg-surface-container-highest text-on-surface-variant border border-outline-variant/30 text-xs font-semibold transition-all cursor-pointer';
        if (btnAll) btnAll.className = 'flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-container hover:bg-surface-container-highest text-on-surface-variant border border-outline-variant/30 text-xs font-semibold transition-all cursor-pointer';
        renderCheckerGroupCards();
    } else {
        filterCheckerGroups('all');
    }
}
window.filterCheckerGroupsByDay = filterCheckerGroupsByDay;

function renderCheckerGroupCards() {
    const grid = document.getElementById('checker-groups-grid');
    const schedCountEl = document.getElementById('checker-schedule-source-count');
    const waCountEl = document.getElementById('checker-wa-source-count');
    const todayCountEl = document.getElementById('checker-today-count');
    const allCountEl = document.getElementById('checker-all-count');
    const todayLabel = document.getElementById('checker-today-label');

    const todayAr = getTodayArabicName();
    const todayNorm = normalizeArabicDay(todayAr);
    if (todayLabel) todayLabel.textContent = todayAr;

    const scheduleList = Array.isArray(_onlineSheetGroups) ? _onlineSheetGroups : [];
    const todayCount = scheduleList.filter(g => {
        const dNorm = normalizeArabicDay(g.date);
        return dNorm === todayNorm || dNorm.includes(todayNorm);
    }).length;

    if (schedCountEl) schedCountEl.textContent = String(scheduleList.length);
    if (waCountEl) waCountEl.textContent = String(_checkerWaGroups.length);
    if (todayCountEl) todayCountEl.textContent = String(todayCount);
    if (allCountEl) allCountEl.textContent = String(scheduleList.length);

    if (!grid) return;
    const query = (document.getElementById('checker-group-search')?.value || '').trim().toLowerCase();

    if (_checkerGroupSource === 'whatsapp') {
        let items = [..._checkerWaGroups].sort((a, b) => (b.participantCount || 0) - (a.participantCount || 0));
        if (query) {
            items = items.filter(g => String(g.name || '').toLowerCase().includes(query));
        }
        if (items.length === 0) {
            grid.innerHTML = `
                <div class="col-span-full flex flex-col items-center justify-center gap-2 py-8 text-xs text-on-surface-variant opacity-80">
                    <span class="material-symbols-outlined text-[24px] text-emerald-400">groups</span>
                    <span>${_checkerWaGroups.length === 0 ? 'Connect WhatsApp or click "Refresh Groups" to list joined WhatsApp groups.' : 'No WhatsApp groups match your search.'}</span>
                </div>`;
            return;
        }

        grid.innerHTML = items.map(g => {
            const isSelected = Boolean(_checkerSelectedGroup && _checkerSelectedGroup.jid === g.id);
            const encodedId = encodeURIComponent(g.id);
            return `
                <div onclick="selectCheckerGroupCard('whatsapp', decodeURIComponent('${encodedId}'))"
                    class="group relative p-3.5 rounded-2xl border transition-all duration-200 cursor-pointer
                        ${isSelected
                            ? 'bg-cyan-500/15 border-cyan-400 ring-1 ring-cyan-400/50 shadow-lg'
                            : 'bg-surface-container/70 hover:bg-surface-container border-outline-variant/30 hover:border-cyan-400/50'}">
                    <div class="flex items-start justify-between gap-2">
                        <div class="flex items-center gap-2 min-w-0">
                            <span class="w-8 h-8 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-300 flex-shrink-0">
                                <span class="material-symbols-outlined text-[16px]">groups</span>
                            </span>
                            <div class="font-bold text-xs text-on-surface truncate">${escapeHtml(g.name)}</div>
                        </div>
                        <div class="flex items-center gap-1 flex-shrink-0">
                            <span class="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                                ${g.participantCount} Members
                            </span>
                            ${g.isAdmin ? '<span class="text-[9px] font-mono font-bold px-1.5 py-0.5 rounded-full bg-violet-500/20 text-violet-300 border border-violet-500/30">ADMIN</span>' : ''}
                        </div>
                    </div>
                    <div class="flex items-center justify-between gap-2 mt-2.5 pt-2 border-t border-outline-variant/15 text-[10px] font-mono text-on-surface-variant">
                        <span class="truncate">${escapeHtml(g.id)}</span>
                        <span class="px-2 py-0.5 rounded-lg font-bold ${isSelected ? 'bg-cyan-500 text-on-primary' : 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/30'}">
                            ${isSelected ? 'Selected' : 'Check Group'}
                        </span>
                    </div>
                </div>`;
        }).join('');
        return;
    }

    // Schedule Sheet Cards
    let filtered = [...scheduleList];
    if (_checkerFilterMode === 'today') {
        filtered = filtered.filter(g => {
            const dNorm = normalizeArabicDay(g.date);
            return dNorm === todayNorm || dNorm.includes(todayNorm);
        });
    } else if (_checkerFilterMode === 'custom' && _checkerDayFilter) {
        const targetNorm = normalizeArabicDay(_checkerDayFilter);
        filtered = filtered.filter(g => {
            const dNorm = normalizeArabicDay(g.date);
            return dNorm === targetNorm || dNorm.includes(targetNorm);
        });
    }
    if (query) {
        filtered = filtered.filter(g =>
            String(g.name || '').toLowerCase().includes(query) ||
            String(g.date || '').toLowerCase().includes(query) ||
            String(g.time || '').toLowerCase().includes(query)
        );
    }

    if (filtered.length === 0) {
        const hasAny = scheduleList.length > 0;
        grid.innerHTML = `
            <div class="col-span-full flex flex-col items-center justify-center gap-2.5 py-8 text-xs text-on-surface-variant">
                <span class="material-symbols-outlined text-[24px] text-violet-400">event_busy</span>
                <span>${hasAny ? `No scheduled groups match this filter (Today: ${escapeHtml(todayAr)}).` : 'Paste your Group Schedules Google Sheet URL above and click Load Groups.'}</span>
                ${hasAny && _checkerFilterMode === 'today' ? `
                    <button type="button" onclick="filterCheckerGroups('all')" class="px-3.5 py-1.5 rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-xs font-bold cursor-pointer">
                        Show All ${scheduleList.length} Groups
                    </button>` : ''}
            </div>`;
        return;
    }

    grid.innerHTML = filtered.map((g, idx) => {
        const waMatch = findMatchingWaGroup(g);
        const origIdx = scheduleList.indexOf(g);
        const isToday = normalizeArabicDay(g.date) === todayNorm;
        const isSelected = Boolean(
            _checkerSelectedGroup &&
            ((g.link && _checkerSelectedGroup.link === g.link) ||
             (_checkerSelectedGroup.name === g.name && (!g.link || !_checkerSelectedGroup.link)))
        );
        const shortLink = String(g.link || '').replace(/^https?:\/\/chat\.whatsapp\.com\//i, '').slice(0, 16);
        const memberBadge = waMatch
            ? `<span class="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">${waMatch.participantCount} Members</span>`
            : `<span class="text-[10px] font-mono px-2 py-0.5 rounded-full bg-surface-container text-on-surface-variant border border-outline-variant/20">— Members</span>`;

        return `
            <div onclick="selectCheckerGroupCard('schedule', ${origIdx >= 0 ? origIdx : idx})"
                class="group relative p-3.5 rounded-2xl border transition-all duration-200 cursor-pointer
                    ${isSelected
                        ? 'bg-cyan-500/15 border-cyan-400 ring-1 ring-cyan-400/50 shadow-lg'
                        : isToday
                            ? 'bg-surface-container/75 hover:bg-surface-container border-emerald-500/30 hover:border-cyan-400/60'
                            : 'bg-surface-container/60 hover:bg-surface-container border-outline-variant/30 hover:border-violet-400/50'}">
                <div class="flex items-start justify-between gap-2">
                    <div class="flex items-center gap-2 min-w-0">
                        <span class="w-8 h-8 rounded-xl ${isToday ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' : 'bg-violet-500/15 text-violet-300 border-violet-500/30'} border flex items-center justify-center flex-shrink-0">
                            <span class="material-symbols-outlined text-[16px]">group</span>
                        </span>
                        <div class="font-bold text-xs text-on-surface truncate">${escapeHtml(g.name || 'Unnamed Group')}</div>
                    </div>
                    <div class="flex items-center gap-1 flex-shrink-0">
                        ${memberBadge}
                        ${isToday ? '<span class="text-[9px] font-mono font-bold px-1.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">TODAY</span>' : ''}
                    </div>
                </div>
                <div class="flex flex-wrap items-center gap-1.5 mt-2.5 pt-2 border-t border-outline-variant/15 text-[10px]">
                    <span class="px-2 py-0.5 rounded-lg bg-surface-container-highest/80 text-on-surface-variant border border-outline-variant/20 font-medium">${escapeHtml(g.date || '—')}</span>
                    <span class="px-2 py-0.5 rounded-lg bg-surface-container-highest/80 text-on-surface-variant border border-outline-variant/20 font-mono">${escapeHtml(g.time || '—')}</span>
                    ${waMatch?.isAdmin ? '<span class="px-1.5 py-0.5 rounded-lg bg-violet-500/20 text-violet-300 border border-violet-500/30 font-mono font-bold">ADMIN</span>' : ''}
                    <span class="ml-auto font-mono text-on-surface-variant/70 truncate max-w-[110px]" title="${escapeHtml(g.link || '')}">${escapeHtml(shortLink || 'No link')}</span>
                </div>
                <div class="flex items-center justify-between gap-2 mt-2 pt-2 border-t border-outline-variant/15">
                    <span class="px-2.5 py-1 rounded-lg text-[11px] font-bold ${isSelected ? 'bg-cyan-500 text-on-primary' : 'bg-violet-500/15 text-violet-300 border border-violet-500/30'}">
                        ${isSelected ? 'Selected Target' : 'Select for Check'}
                    </span>
                    <span class="text-[10px] font-mono text-on-surface-variant">${escapeHtml(g.link ? 'Invite Link Ready' : '')}</span>
                </div>
            </div>`;
    }).join('');
}
window.renderCheckerGroupCards = renderCheckerGroupCards;

function updateCheckerSelectedGroupPreview() {
    const nameEl = document.getElementById('checker-sel-group-name');
    const subEl = document.getElementById('checker-sel-group-sub');
    const badgeEl = document.getElementById('checker-sel-group-members-badge');
    const adminEl = document.getElementById('checker-sel-group-admin-badge');

    if (!_checkerSelectedGroup) {
        if (nameEl) nameEl.textContent = 'No group selected yet';
        if (subEl) subEl.textContent = 'Click any group card above or paste a link below';
        if (badgeEl) badgeEl.textContent = '— Members';
        if (adminEl) adminEl.classList.add('hidden');
        return;
    }

    if (nameEl) nameEl.textContent = _checkerSelectedGroup.name || 'Selected Group';
    if (subEl) {
        const details = [_checkerSelectedGroup.date, _checkerSelectedGroup.time, _checkerSelectedGroup.link || _checkerSelectedGroup.jid]
            .filter(Boolean).join(' • ');
        subEl.textContent = details || 'Ready for membership check';
    }
    if (badgeEl) {
        badgeEl.textContent = _checkerSelectedGroup.memberCount != null
            ? `${_checkerSelectedGroup.memberCount} Members`
            : '— Members';
    }
    if (adminEl) {
        if (_checkerSelectedGroup.isAdmin) adminEl.classList.remove('hidden');
        else adminEl.classList.add('hidden');
    }
}

function selectCheckerGroupCard(source, key) {
    if (source === 'whatsapp') {
        const wa = _checkerWaGroups.find(w => w.id === key);
        if (!wa) return;
        _checkerSelectedGroup = {
            source: 'whatsapp',
            jid: wa.id,
            name: wa.name,
            link: wa.inviteCode ? `https://chat.whatsapp.com/${wa.inviteCode}` : '',
            memberCount: wa.participantCount,
            isAdmin: wa.isAdmin
        };
    } else {
        const g = _onlineSheetGroups[Number(key)];
        if (!g) return;
        const waMatch = findMatchingWaGroup(g);
        _checkerSelectedGroup = {
            source: 'schedule',
            jid: waMatch ? waMatch.id : '',
            name: g.name || (waMatch ? waMatch.name : ''),
            link: g.link || '',
            time: g.time || '',
            date: g.date || '',
            memberCount: waMatch ? waMatch.participantCount : null,
            isAdmin: waMatch ? waMatch.isAdmin : false
        };
    }

    const manualInput = document.getElementById('checker-manual-group-input');
    if (manualInput) {
        manualInput.value = _checkerSelectedGroup.link || _checkerSelectedGroup.jid || _checkerSelectedGroup.name || '';
    }

    const inviteInput = document.getElementById('checker-invite-link');
    const linkBadge = document.getElementById('checker-invite-link-badge');
    if (inviteInput) {
        if (_checkerSelectedGroup.link) {
            inviteInput.value = _checkerSelectedGroup.link;
            if (linkBadge) {
                linkBadge.textContent = 'From Group Card';
                linkBadge.className = 'text-[9px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30';
            }
        } else {
            inviteInput.value = '';
            if (linkBadge) {
                linkBadge.textContent = 'Fetching...';
                linkBadge.className = 'text-[9px] font-mono px-2 py-0.5 rounded-full bg-surface-container text-on-surface-variant border border-outline-variant/30';
            }
            autoFetchCheckerInviteLink(true);
        }
    }

    // Also resolve live member count quietly if schedule group had no WA count yet
    if (_checkerSelectedGroup.memberCount == null) {
        autoFetchCheckerInviteLink(true);
    }

    updateCheckerSelectedGroupPreview();
    renderCheckerGroupCards();
    showToast(`Selected group: ${_checkerSelectedGroup.name}`, 'info');
}
window.selectCheckerGroupCard = selectCheckerGroupCard;

async function autoFetchCheckerInviteLink(silent = false) {
    const manualVal = (document.getElementById('checker-manual-group-input')?.value || '').trim();
    const payload = {
        jid: _checkerSelectedGroup?.jid || (manualVal.endsWith('@g.us') ? manualVal : ''),
        link: _checkerSelectedGroup?.link || (/chat\.whatsapp\.com/i.test(manualVal) ? manualVal : ''),
        name: _checkerSelectedGroup?.name || (!manualVal.endsWith('@g.us') && !/chat\.whatsapp\.com/i.test(manualVal) ? manualVal : '')
    };

    if (!payload.jid && !payload.link && !payload.name) {
        if (!silent) showToast('Select a group card or enter a group link first.', 'warning');
        return;
    }

    const inviteInput = document.getElementById('checker-invite-link');
    const linkBadge = document.getElementById('checker-invite-link-badge');

    try {
        const res = await fetch(`${socketServerUrl}/api/checker/group-invite`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.error || 'Could not resolve group.');

        if (_checkerSelectedGroup) {
            _checkerSelectedGroup.jid = data.group.jid || _checkerSelectedGroup.jid;
            _checkerSelectedGroup.memberCount = data.group.memberCount;
            _checkerSelectedGroup.isAdmin = Boolean(data.group.isAdmin);
            updateCheckerSelectedGroupPreview();
            renderCheckerGroupCards();
        }

        if (data.group.inviteLink) {
            if (inviteInput && (!silent || !inviteInput.value.trim())) {
                inviteInput.value = data.group.inviteLink;
            }
            if (linkBadge) {
                linkBadge.textContent = data.group.isAdmin ? 'Admin Auto-Fetched' : 'Resolved Link';
                linkBadge.className = 'text-[9px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30';
            }
            if (!silent) showToast('Group invite link fetched!', 'success');
        } else {
            if (linkBadge) {
                linkBadge.textContent = data.group.isAdmin ? 'No Link Available' : 'Not Admin (Paste Link)';
                linkBadge.className = 'text-[9px] font-mono px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30';
            }
            if (!silent) showToast('You are not an Admin in this group or invite link could not be fetched. Paste it manually.', 'warning');
        }
    } catch (err) {
        if (linkBadge) {
            linkBadge.textContent = 'Not Resolved';
            linkBadge.className = 'text-[9px] font-mono px-2 py-0.5 rounded-full bg-surface-container text-on-surface-variant border border-outline-variant/30';
        }
        if (!silent) showToast(err.message, 'error');
    }
}
window.autoFetchCheckerInviteLink = autoFetchCheckerInviteLink;

function insertCheckerInviteTag(tag) {
    const textarea = document.getElementById('checker-invite-message');
    if (!textarea) return;
    const start = textarea.selectionStart ?? textarea.value.length;
    const end = textarea.selectionEnd ?? textarea.value.length;
    const val = textarea.value;
    textarea.value = val.slice(0, start) + tag + val.slice(end);
    textarea.focus();
    const pos = start + tag.length;
    textarea.setSelectionRange(pos, pos);
}
window.insertCheckerInviteTag = insertCheckerInviteTag;

async function runGroupMemberCheck() {
    const manualVal = (document.getElementById('checker-manual-group-input')?.value || '').trim();
    const extraInput = (document.getElementById('checker-extra-input')?.value || '').trim();
    const btn = document.getElementById('btn-run-group-check');

    let groupTarget = null;
    if (_checkerSelectedGroup && (!manualVal || manualVal === _checkerSelectedGroup.link || manualVal === _checkerSelectedGroup.jid || manualVal === _checkerSelectedGroup.name)) {
        groupTarget = {
            jid: _checkerSelectedGroup.jid || '',
            link: _checkerSelectedGroup.link || '',
            name: _checkerSelectedGroup.name || ''
        };
    } else if (manualVal) {
        groupTarget = {
            jid: manualVal.endsWith('@g.us') ? manualVal : '',
            link: /chat\.whatsapp\.com/i.test(manualVal) ? manualVal : '',
            name: (!manualVal.endsWith('@g.us') && !/chat\.whatsapp\.com/i.test(manualVal)) ? manualVal : ''
        };
    }

    if (!groupTarget || (!groupTarget.jid && !groupTarget.link && !groupTarget.name)) {
        showToast('Choose a group card above or paste a WhatsApp group link first.', 'warning');
        return;
    }

    if ((!allLoadedRecords || allLoadedRecords.length === 0) && !currentSpreadsheetId && !extraInput) {
        showToast('Import your Primary Google Sheet (Range A:G) or enter numbers/usernames first.', 'warning');
        return;
    }

    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<span class="material-symbols-outlined text-[20px] animate-spin">progress_activity</span><span>Checking Group Members...</span>';
    }

    try {
        const res = await fetch(`${socketServerUrl}/api/checker/check`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                groupTarget,
                spreadsheetId: currentSpreadsheetId,
                contacts: allLoadedRecords,
                extraInput
            })
        });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.error || 'Group check failed.');

        _checkerLastResult = data;

        // Update selected group badge & auto-fill invite link if empty
        if (!_checkerSelectedGroup) {
            _checkerSelectedGroup = { source: 'manual', ...data.group };
        } else {
            _checkerSelectedGroup.jid = data.group.jid;
            _checkerSelectedGroup.name = data.group.name;
            _checkerSelectedGroup.memberCount = data.group.memberCount;
            _checkerSelectedGroup.isAdmin = data.group.isAdmin;
        }
        updateCheckerSelectedGroupPreview();

        const inviteInput = document.getElementById('checker-invite-link');
        const linkBadge = document.getElementById('checker-invite-link-badge');
        if (inviteInput && !inviteInput.value.trim() && data.group.inviteLink) {
            inviteInput.value = data.group.inviteLink;
            if (linkBadge) {
                linkBadge.textContent = 'Auto-Fetched';
                linkBadge.className = 'text-[9px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30';
            }
        }

        // Update Summary Banner & KPI Cards
        const s = data.summary || {};
        const banner = document.getElementById('checker-summary-banner');
        if (banner) banner.classList.remove('hidden');
        const setTxt = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = String(val); };

        setTxt('checker-res-group-name', s.groupName || data.group.name || '—');
        setTxt('checker-res-group-members', s.groupMemberCount ?? data.group.memberCount ?? 0);
        setTxt('checker-res-found-inline', s.foundCount ?? 0);
        setTxt('checker-res-notfound-inline', s.notFoundCount ?? 0);
        setTxt('checker-res-notincluded-inline', s.notIncludedCount ?? 0);

        setTxt('checker-kpi-total', s.totalChecked ?? 0);
        setTxt('checker-kpi-found', s.foundCount ?? 0);
        setTxt('checker-kpi-smart-sub', `${s.smartMatchedCount ?? 0} matched via LID / Username / Name`);
        setTxt('checker-kpi-not-found', s.notFoundCount ?? 0);
        setTxt('checker-kpi-not-included', s.notIncludedCount ?? 0);
        setTxt('checker-invite-missing-pill', `${s.notFoundCount ?? 0} Missing`);

        setTxt('checker-tab-count-not_found', data.notFound?.length || 0);
        setTxt('checker-tab-count-found', data.found?.length || 0);
        setTxt('checker-tab-count-not_included', data.notIncluded?.length || 0);
        setTxt('checker-tab-count-all', (data.found?.length || 0) + (data.notFound?.length || 0));

        // Not Included Warning Banner
        const warnBanner = document.getElementById('checker-not-included-banner');
        const warnText = document.getElementById('checker-not-included-banner-text');
        if (warnBanner) {
            if ((s.notIncludedCount || 0) > 0) {
                warnBanner.classList.remove('hidden');
                if (warnText) {
                    warnText.textContent = `⚠️ Warning: ${s.notIncludedCount} member(s) are already inside "${s.groupName}" but do NOT match anyone in your Primary Sheet.`;
                }
            } else {
                warnBanner.classList.add('hidden');
            }
        }

        switchCheckerResultTab('not_found');
        addLog(`Checked "${s.groupName}" (${s.groupMemberCount} members): ${s.foundCount} In Group, ${s.notFoundCount} Not Found, ${s.notIncludedCount} Not Included warning.`, 'success');
        showToast(`Check complete: ${s.foundCount} In Group • ${s.notFoundCount} Not Found${s.notIncludedCount ? ` • ⚠️ ${s.notIncludedCount} Not Included` : ''}`, 'success');
    } catch (err) {
        addLog(`Group Check Error: ${err.message}`, 'error');
        showToast(err.message, 'error');
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = '<span class="material-symbols-outlined text-[20px]">manage_search</span><span>Start Group Check</span>';
        }
    }
}
window.runGroupMemberCheck = runGroupMemberCheck;

function switchCheckerResultTab(tab) {
    _checkerActiveResultTab = tab;
    const styles = {
        not_found: 'px-3.5 py-1.5 rounded-xl text-xs font-bold bg-rose-500/20 text-rose-300 border border-rose-500/40 transition-all cursor-pointer',
        found: 'px-3.5 py-1.5 rounded-xl text-xs font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 transition-all cursor-pointer',
        not_included: 'px-3.5 py-1.5 rounded-xl text-xs font-bold bg-amber-500/20 text-amber-300 border border-amber-500/40 transition-all cursor-pointer',
        all: 'px-3.5 py-1.5 rounded-xl text-xs font-bold bg-cyan-500/20 text-cyan-300 border border-cyan-500/40 transition-all cursor-pointer'
    };
    const idleClass = 'px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-surface-container text-on-surface-variant border border-outline-variant/30 hover:text-on-surface transition-all cursor-pointer';

    ['not_found', 'found', 'not_included', 'all'].forEach(key => {
        const el = document.getElementById(`checker-tab-${key}`);
        if (el) el.className = key === tab ? styles[key] : idleClass;
    });

    renderCheckerResultsTable();
}
window.switchCheckerResultTab = switchCheckerResultTab;

function getCheckerRowsForCategory(category) {
    if (!_checkerLastResult) return [];
    if (category === 'found') return _checkerLastResult.found || [];
    if (category === 'not_included') return _checkerLastResult.notIncluded || [];
    if (category === 'all') return [...(_checkerLastResult.notFound || []), ...(_checkerLastResult.found || [])];
    return _checkerLastResult.notFound || [];
}

function renderCheckerResultsTable() {
    const tbody = document.getElementById('checker-results-tbody');
    if (!tbody) return;

    if (!_checkerLastResult) {
        tbody.innerHTML = `
            <tr>
                <td colspan="7" class="px-6 py-12 text-center text-on-surface-variant font-medium">
                    Select a group card above and click <strong class="text-primary">Start Group Check</strong> to compare your Sheet contacts with WhatsApp group members.
                </td>
            </tr>`;
        return;
    }

    const q = (document.getElementById('checker-search-input')?.value || '').trim().toLowerCase();
    const rawList = getCheckerRowsForCategory(_checkerActiveResultTab);
    const rows = rawList
        .map((r, origIdx) => ({ ...r, _origIdx: origIdx }))
        .filter(r => {
            if (!q) return true;
            return (
                String(r.name || '').toLowerCase().includes(q) ||
                String(r.phone || '').toLowerCase().includes(q) ||
                String(r.normalizedPhone || '').toLowerCase().includes(q) ||
                String(r.displayIdentifier || '').toLowerCase().includes(q) ||
                String(r.waUsername || '').toLowerCase().includes(q) ||
                String(r.waLid || '').toLowerCase().includes(q) ||
                String(r.groupName || '').toLowerCase().includes(q)
            );
        });

    if (rows.length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="7" class="px-6 py-10 text-center text-on-surface-variant font-medium">
                    No matching contacts in this list.
                </td>
            </tr>`;
        return;
    }

    const grpName = _checkerLastResult.group?.name || '';

    tbody.innerHTML = rows.map((r, viewIdx) => {
        const displayPhone = r.normalizedPhone || r.phone || r.displayIdentifier || '—';
        const rowBadge = r.sheetRowIndex ? `Row #${r.sheetRowIndex}` : `#${viewIdx + 1}`;
        const unameHtml = r.waUsername
            ? `<span class="inline-flex items-center px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 font-mono text-[10px]">@${escapeHtml(r.waUsername)}</span>`
            : '';
        const dispHtml = r.waDisplayName
            ? `<div class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/25 text-[10px] font-medium" title="WhatsApp Display Name">${escapeHtml(r.waDisplayName)}</div>`
            : '';
        const lidHtml = r.waLid
            ? `<div class="text-[10px] font-mono text-violet-300/90 truncate max-w-[180px]" title="${escapeHtml(r.waLid)}">${escapeHtml(r.waLid)}</div>`
            : '<div class="text-[10px] text-on-surface-variant/40 font-mono">No LID cached</div>';
        const identBlockHtml = `<div class="flex flex-wrap items-center gap-1">${unameHtml}${dispHtml}${(!unameHtml && !dispHtml) ? '<span class="text-on-surface-variant/40 text-[10px]">—</span>' : ''}</div>${lidHtml}`;

        let statusBadge = '';
        if (r.status === 'Found') {
            const matchTag = r.matchedBy ? ` (${r.matchedBy})` : '';
            statusBadge = `<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-bold text-[10px]">In Group${escapeHtml(matchTag)}</span>`;
        } else if (r.status === 'Not Included in Sheet') {
            statusBadge = `<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/40 font-bold text-[10px]">⚠️ Not Included</span>`;
        } else {
            statusBadge = `<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-rose-500/15 text-rose-300 border border-rose-500/30 font-bold text-[10px]">Not Found</span>`;
        }

        const inviteHtml = r.status === 'Not Included in Sheet'
            ? `<span class="text-[10px] text-amber-300/80 font-mono">${r.isAdmin ? 'Group Admin' : 'Unlisted'}</span>`
            : (r.inviteSent === 'Sent'
                ? `<span class="inline-flex flex-col items-center"><span class="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[10px] font-bold">Sent</span><span class="text-[9px] font-mono text-on-surface-variant/70 mt-0.5">${escapeHtml(r.inviteSentAt || '')}</span></span>`
                : `<span class="text-[10px] text-on-surface-variant/60 font-mono">${escapeHtml(r.inviteSent || 'Pending')}</span>`);

        return `
            <tr class="hover:bg-surface-container/40 transition-colors">
                <td class="px-4 py-3 font-mono text-[11px] text-on-surface-variant whitespace-nowrap">${escapeHtml(rowBadge)}</td>
                <td class="px-4 py-3">
                    <div class="font-bold text-on-surface text-xs">${escapeHtml(r.name || '—')}</div>
                    <div class="font-mono text-[11px] text-on-surface-variant mt-0.5">${escapeHtml(displayPhone)}</div>
                </td>
                <td class="px-4 py-3 space-y-1">${identBlockHtml}</td>
                <td class="px-4 py-3 text-xs text-cyan-300 font-semibold">${escapeHtml(r.groupName || grpName)}</td>
                <td class="px-4 py-3 text-center">${statusBadge}</td>
                <td class="px-4 py-3 text-center">${inviteHtml}</td>
                <td class="px-4 py-3 text-right">
                    <button type="button" onclick="copyCheckerSingleRow('${_checkerActiveResultTab}', ${r._origIdx})"
                        class="px-2.5 py-1 rounded-lg bg-surface-container hover:bg-primary/20 hover:text-primary border border-outline-variant/30 text-[10px] font-bold inline-flex items-center gap-1 transition-all cursor-pointer"
                        title="Copy Name + Phone + Group">
                        <span class="material-symbols-outlined text-[13px]">content_copy</span>
                        <span>Copy</span>
                    </button>
                </td>
            </tr>`;
    }).join('');
}
window.renderCheckerResultsTable = renderCheckerResultsTable;

function formatCheckerRowCopyText(row, fallbackGroup) {
    const name = row.name || '—';
    const idStr = row.normalizedPhone || row.phone || row.displayIdentifier || (row.waUsername ? `@${row.waUsername}` : row.waLid) || '—';
    const grp = row.groupName || fallbackGroup || 'Group';
    return `${name} - ${idStr} - ${grp}`;
}

function copyCheckerSingleRow(category, origIdx) {
    const list = getCheckerRowsForCategory(category);
    const row = list[origIdx];
    if (!row) return;
    const text = formatCheckerRowCopyText(row, _checkerLastResult?.group?.name);
    navigator.clipboard.writeText(text).then(() => {
        showToast(`Copied: ${text}`, 'success');
    }).catch(() => {
        showToast('Clipboard copy failed.', 'error');
    });
}
window.copyCheckerSingleRow = copyCheckerSingleRow;

function copyCheckerList(type) {
    const list = getCheckerRowsForCategory(type);
    if (!list || list.length === 0) {
        showToast('Nothing to copy in this list.', 'warning');
        return;
    }
    const grp = _checkerLastResult?.group?.name || '';
    const text = list.map(r => formatCheckerRowCopyText(r, grp)).join('\n');
    navigator.clipboard.writeText(text).then(() => {
        showToast(`Copied ${list.length} item(s) (Name + Phone + Group)!`, 'success');
    }).catch(() => {
        showToast('Clipboard copy failed.', 'error');
    });
}
window.copyCheckerList = copyCheckerList;

function copyCheckerPhonesOnly(type) {
    const list = getCheckerRowsForCategory(type);
    const phones = list
        .map(r => r.normalizedPhone || r.phone || r.displayIdentifier || '')
        .filter(Boolean);
    if (phones.length === 0) {
        showToast('No phone numbers available in this list.', 'warning');
        return;
    }
    navigator.clipboard.writeText(phones.join('\n')).then(() => {
        showToast(`Copied ${phones.length} phone number(s)!`, 'success');
    }).catch(() => {
        showToast('Clipboard copy failed.', 'error');
    });
}
window.copyCheckerPhonesOnly = copyCheckerPhonesOnly;

function exportCheckerResultsToExcel() {
    if (!_checkerLastResult) {
        showToast('Run a group check first before exporting.', 'warning');
        return;
    }
    if (typeof XLSX === 'undefined') {
        showToast('Excel library not loaded.', 'error');
        return;
    }
    const grpName = _checkerLastResult.group?.name || 'Group';
    const mapRow = (r) => ({
        'Row': r.sheetRowIndex || '',
        'Name': r.name || '',
        'Phone': r.normalizedPhone || r.phone || r.displayIdentifier || '',
        'Group': r.groupName || grpName,
        'Status': r.status || '',
        'Matched By': r.matchedBy || '',
        'WA_Username': r.waUsername ? `@${r.waUsername}` : '',
        'WA_LID': r.waLid || '',
        'WA_Display_Name': r.waDisplayName || '',
        'Invite_Sent': r.inviteSent || '',
        'Invite_Sent_At': r.inviteSentAt || ''
    });

    const wb = XLSX.utils.book_new();
    const s = _checkerLastResult.summary || {};
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([{
        'Checked Group': s.groupName || grpName,
        'Group Members': s.groupMemberCount || 0,
        'Total Checked': s.totalChecked || 0,
        'In Group (Found)': s.foundCount || 0,
        'Smart Matched (LID/Username)': s.smartMatchedCount || 0,
        'Not Found (Missing)': s.notFoundCount || 0,
        'Not Included in Sheet (Warning)': s.notIncludedCount || 0
    }]), 'Summary');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet((_checkerLastResult.notFound || []).map(mapRow)), 'Not Found');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet((_checkerLastResult.found || []).map(mapRow)), 'In Group');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet((_checkerLastResult.notIncluded || []).map(mapRow)), 'Not Included Warning');

    const safeFileName = grpName.replace(/[^a-zA-Z0-9_\-\u0600-\u06FF]+/g, '_').slice(0, 40) || 'group_check';
    XLSX.writeFile(wb, `group_check_${safeFileName}_${Date.now()}.xlsx`);
    addLog(`Exported Group Check Excel report for "${grpName}".`, 'success');
}
window.exportCheckerResultsToExcel = exportCheckerResultsToExcel;

function formatCheckerTimerText(sec) {
    const mins = Math.floor(sec / 60);
    const secs = sec % 60;
    return `${mins < 10 ? '0' + mins : mins}:${secs < 10 ? '0' + secs : secs}s`;
}

function startCheckerInviteCountdown(seconds, name, isBreak = false) {
    if (_checkerInviteDelayInterval) clearInterval(_checkerInviteDelayInterval);
    let remaining = Number(seconds) || 0;
    const timerEl = document.getElementById('checker-invite-countdown-timer');
    const tickEl = document.getElementById('checker-invite-delay-tick');
    const patternEl = document.getElementById('checker-invite-delay-pattern');
    const labelEl = document.getElementById('checker-invite-progress-label');

    if (timerEl) timerEl.textContent = formatCheckerTimerText(remaining);
    if (tickEl) tickEl.style.width = '0%';
    if (patternEl) patternEl.textContent = isBreak ? `Batch Rest (${seconds}s)` : `Anti-Ban Delay (${seconds}s)`;
    if (labelEl) labelEl.textContent = isBreak ? 'Taking batch safety rest...' : `Waiting after ${name || 'contact'}...`;

    _checkerInviteDelayInterval = setInterval(() => {
        remaining--;
        if (remaining <= 0) {
            clearInterval(_checkerInviteDelayInterval);
            _checkerInviteDelayInterval = null;
            if (timerEl) timerEl.textContent = '00:00s';
            if (tickEl) tickEl.style.width = '100%';
        } else {
            if (timerEl) timerEl.textContent = formatCheckerTimerText(remaining);
            const pct = Math.round(((seconds - remaining) / Math.max(1, seconds)) * 100);
            if (tickEl) tickEl.style.width = `${pct}%`;
        }
    }, 1000);
}

async function sendCheckerInvitesToMissing() {
    if (!_checkerLastResult || !Array.isArray(_checkerLastResult.notFound) || _checkerLastResult.notFound.length === 0) {
        showToast('Run Group Check first — there are no missing members to invite.', 'warning');
        return;
    }

    const skipAlready = Boolean(document.getElementById('checker-skip-already-invited')?.checked);
    let targets = _checkerLastResult.notFound.filter(c => Boolean(c.normalizedPhone || c.phone || c.waLid));
    if (skipAlready) {
        targets = targets.filter(c => String(c.inviteSent || '').toLowerCase() !== 'sent');
    }

    if (targets.length === 0) {
        showToast(skipAlready ? 'All missing members have already been marked Invite_Sent.' : 'No reachable phone numbers or LIDs in Not Found list.', 'warning');
        return;
    }

    const inviteLink = (document.getElementById('checker-invite-link')?.value || '').trim();
    const messageTemplate = (document.getElementById('checker-invite-message')?.value || '').trim();
    if (!inviteLink && !messageTemplate) {
        showToast('Enter an invitation message or group link.', 'warning');
        return;
    }
    if (/{link}/i.test(messageTemplate) && !inviteLink) {
        showToast('Please enter or auto-fetch the Group Invite Link first.', 'warning');
        return;
    }

    const minDelaySec = Math.max(3, parseInt(document.getElementById('checker-invite-min-delay')?.value, 10) || 8);
    const maxDelaySec = Math.max(minDelaySec, parseInt(document.getElementById('checker-invite-max-delay')?.value, 10) || 16);
    const safetyDelaySec = parseInt(safetyDelayInput ? safetyDelayInput.value : minDelaySec, 10) || minDelaySec;
    const restDuration = isBatchRestEnabled ? (parseInt(document.getElementById('rest-duration')?.value, 10) || 60) : 0;
    const restFrequency = isBatchRestEnabled ? (parseInt(document.getElementById('rest-frequency')?.value, 10) || 20) : 0;
    const useJitter = document.getElementById('toggle-jitter')?.checked ?? true;

    const btnSend = document.getElementById('btn-checker-send-invites');
    const btnCancel = document.getElementById('btn-checker-cancel-invites');
    const wrap = document.getElementById('checker-invite-progress-wrap');
    const bar = document.getElementById('checker-invite-progress-bar');
    const countEl = document.getElementById('checker-invite-progress-count');
    const pctEl = document.getElementById('checker-invite-progress-pct');
    const labelEl = document.getElementById('checker-invite-progress-label');

    if (btnSend) btnSend.disabled = true;
    if (btnCancel) btnCancel.classList.remove('hidden');
    if (wrap) wrap.classList.remove('hidden');
    if (bar) bar.style.width = '0%';
    if (countEl) countEl.textContent = `0 / ${targets.length}`;
    if (pctEl) pctEl.textContent = '0%';
    if (labelEl) labelEl.textContent = `Starting private invites (${targets.length})...`;

    try {
        const res = await fetch(`${socketServerUrl}/api/checker/send-invites`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                targets,
                messageTemplate,
                inviteLink,
                groupName: _checkerLastResult.group?.name || _checkerSelectedGroup?.name || 'Group',
                spreadsheetId: currentSpreadsheetId,
                delayMode: currentDelayMode,
                minDelaySec,
                maxDelaySec,
                safetyDelaySec,
                useJitter,
                pauseAfterCount: restFrequency,
                pauseDurationSec: restDuration
            })
        });
        const data = await res.json();
        if (!res.ok || data.error) throw new Error(data.error || 'Failed to start invites.');
        showToast(data.message || `Sending ${targets.length} group invite(s)...`, 'info');
        addLog(`[Checker Invites] Started sending to ${targets.length} missing contact(s).`, 'system');
    } catch (err) {
        if (btnSend) btnSend.disabled = false;
        if (btnCancel) btnCancel.classList.add('hidden');
        showToast(err.message, 'error');
        addLog(`[Checker Invites Error] ${err.message}`, 'error');
    }
}
window.sendCheckerInvitesToMissing = sendCheckerInvitesToMissing;

async function cancelCheckerInvites() {
    try {
        await fetch(`${socketServerUrl}/api/checker/cancel-invites`, { method: 'POST' });
        showToast('Invite dispatch stop requested.', 'info');
    } catch (err) {
        console.error('Cancel checker invites error:', err);
    }
}
window.cancelCheckerInvites = cancelCheckerInvites;

// Track manual changes on checker invite delays so initGroupCheckerTab doesn't overwrite user edits in this session
document.getElementById('checker-invite-min-delay')?.addEventListener('input', () => { _checkerDelayEditedManually = true; });
document.getElementById('checker-invite-max-delay')?.addEventListener('input', () => { _checkerDelayEditedManually = true; });
document.getElementById('checker-manual-group-input')?.addEventListener('input', (e) => {
    const val = (e.target.value || '').trim();
    if (_checkerSelectedGroup && val !== _checkerSelectedGroup.link && val !== _checkerSelectedGroup.jid && val !== _checkerSelectedGroup.name) {
        _checkerSelectedGroup = null;
        renderCheckerGroupCards();
    }
});

// Live Socket.io updates for Missing Member Invite dispatch
socket.on('checker-invite-progress', (data) => {
    const wrap = document.getElementById('checker-invite-progress-wrap');
    const bar = document.getElementById('checker-invite-progress-bar');
    const countEl = document.getElementById('checker-invite-progress-count');
    const pctEl = document.getElementById('checker-invite-progress-pct');
    const labelEl = document.getElementById('checker-invite-progress-label');
    const timerEl = document.getElementById('checker-invite-countdown-timer');
    const btnSend = document.getElementById('btn-checker-send-invites');
    const btnCancel = document.getElementById('btn-checker-cancel-invites');

    if (wrap) wrap.classList.remove('hidden');
    const total = Math.max(1, Number(data.total) || 1);
    const doneCount = data.status === 'complete' ? total : Math.min((Number(data.index) || 0) + (data.status === 'delay' ? 1 : (data.status === 'cancelled' ? 0 : 1)), total);
    const pct = Math.round((doneCount / total) * 100);

    if (bar && data.status !== 'cancelled') bar.style.width = `${Math.min(pct, 100)}%`;
    if (countEl && data.status !== 'cancelled') countEl.textContent = `${doneCount} / ${data.total || total}`;
    if (pctEl && data.status !== 'cancelled') pctEl.textContent = `${Math.min(pct, 100)}%`;

    if (data.status === 'sent') {
        if (_checkerInviteDelayInterval) clearInterval(_checkerInviteDelayInterval);
        if (timerEl) timerEl.textContent = '00:00s';
        if (labelEl) labelEl.textContent = `✅ Invited ${data.name}`;

        const syncArrays = [
            _checkerLastResult?.notFound,
            allLoadedRecords,
            slicedBatchRecords,
            absentTabAllRecords
        ];
        syncArrays.forEach(arr => {
            if (!Array.isArray(arr)) return;
            const match = arr.find(r =>
                (data.sheetRowIndex && r.sheetRowIndex === data.sheetRowIndex) ||
                (data.normalizedPhone && r.normalizedPhone === data.normalizedPhone) ||
                (data.phone && r.phone === data.phone)
            );
            if (match) {
                match.inviteSent = data.inviteSent || 'Sent';
                match.inviteSentAt = data.inviteSentAt || '';
                if (data.meta?.username) match.waUsername = data.meta.username;
                if (data.meta?.lid) match.waLid = data.meta.lid;
                if (data.meta?.displayName) match.waDisplayName = data.meta.displayName;
            }
        });
        renderCheckerResultsTable();
        addLog(`[Checker Invites] ✅ Sent link to ${data.name}`, 'success');
    } else if (data.status === 'no_whatsapp') {
        if (_checkerInviteDelayInterval) clearInterval(_checkerInviteDelayInterval);
        if (timerEl) timerEl.textContent = '00:00s';
        if (labelEl) labelEl.textContent = `⚠️ No WhatsApp: ${data.name}`;
        addLog(`[Checker Invites] ⚠️ ${data.name}: No WhatsApp account`, 'warning');
    } else if (data.status === 'failed') {
        if (_checkerInviteDelayInterval) clearInterval(_checkerInviteDelayInterval);
        if (timerEl) timerEl.textContent = '00:00s';
        if (labelEl) labelEl.textContent = `❌ Failed: ${data.name}`;
        addLog(`[Checker Invites] ❌ ${data.name}: ${data.error || ''}`, 'error');
    } else if (data.status === 'delay') {
        startCheckerInviteCountdown(data.delaySec, data.name, Boolean(data.isBreak));
    } else if (data.status === 'cancelled') {
        if (_checkerInviteDelayInterval) clearInterval(_checkerInviteDelayInterval);
        if (timerEl) timerEl.textContent = '00:00s';
        if (labelEl) labelEl.textContent = `⏹️ Stopped. Sent: ${data.sent} | Failed: ${data.failed}`;
        if (btnSend) btnSend.disabled = false;
        if (btnCancel) btnCancel.classList.add('hidden');
        showToast(`Group invites stopped (Sent: ${data.sent}, Failed: ${data.failed})`, 'info');
    } else if (data.status === 'complete') {
        if (_checkerInviteDelayInterval) clearInterval(_checkerInviteDelayInterval);
        if (timerEl) timerEl.textContent = '00:00s';
        if (bar) bar.style.width = '100%';
        if (pctEl) pctEl.textContent = '100%';
        if (labelEl) labelEl.textContent = `🎉 Done! Sent: ${data.sent} | Failed: ${data.failed}`;
        if (btnSend) btnSend.disabled = false;
        if (btnCancel) btnCancel.classList.add('hidden');
        showToast(`Group invites completed! Sent: ${data.sent}, Failed: ${data.failed}`, 'success');
        addLog(`[Checker Invites] Complete — Sent: ${data.sent}, Failed: ${data.failed}`, 'success');
    }
});

// Real-time Sheet tracking sync (WA_Username, WA_LID, WA_Display_Name, Invite_Sent)
socket.on('sheet-tracking-updated', (payload) => {
    if (!payload || !payload.fields) return;
    const f = payload.fields;
    const rowsSet = new Set(Array.isArray(payload.matchedRows) ? payload.matchedRows : []);
    const tail = payload.phone ? String(payload.phone).replace(/\D/g, '').slice(-10) : '';

    const applyUpdate = (arr) => {
        if (!Array.isArray(arr)) return;
        arr.forEach(r => {
            const rowHit = r.sheetRowIndex && rowsSet.has(r.sheetRowIndex);
            const rTail = r.phone ? String(r.phone).replace(/\D/g, '').slice(-10) : '';
            const phoneHit = tail && rTail && tail === rTail;
            if (!rowHit && !phoneHit) return;

            if (f.WA_Username) r.waUsername = f.WA_Username;
            if (f.WA_LID) r.waLid = f.WA_LID;
            if (f.WA_Display_Name) r.waDisplayName = f.WA_Display_Name;
            if (f.Invite_Sent) r.inviteSent = f.Invite_Sent;
            if (f.Invite_Sent_At) r.inviteSentAt = f.Invite_Sent_At;
        });
    };

    applyUpdate(allLoadedRecords);
    applyUpdate(slicedBatchRecords);
    applyUpdate(absentTabAllRecords);
    if (_checkerLastResult) {
        applyUpdate(_checkerLastResult.found);
        applyUpdate(_checkerLastResult.notFound);
        if (typeof renderCheckerResultsTable === 'function') renderCheckerResultsTable();
    }
    if (typeof updateCheckerSheetPill === 'function') updateCheckerSheetPill();
});

