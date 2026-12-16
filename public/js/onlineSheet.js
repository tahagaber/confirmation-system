// ==========================================
// Online Sheet — Group Schedule Feature
// Backed by Google Sheets API
// ==========================================

const ONLINE_SHEET_DEFAULT_URL = '';

// Arabic day names — matching what's written in column D
const DAY_NAMES    = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
const DAY_NAMES_AR = ['الأحد','الاثنين','الثلاثاء','الأربعاء','الخميس','الجمعة','السبت'];

// State
let _onlineSheetGroups = [];
let _onlineSheetActiveId = null;
let _onlineSheetCurrentFilter = 'today'; // 'today' | 'all' | 'custom'
let _onlineSheetDayFilter = '';
let _onlineSheetSearchQuery = '';

// Helper: Normalize Arabic text for resilient matching
function normalizeArabicDay(str) {
    if (!str) return '';
    return String(str)
        .trim()
        .replace(/[إأآا]/g, 'ا')
        .replace(/ة/g, 'ه')
        .replace(/ى/g, 'ي')
        .toLowerCase();
}

function getTodayArabicName() {
    const dayIdx = new Date().getDay();
    return DAY_NAMES_AR[dayIdx];
}

// ── Get current configured Sheet URL or ID ──
function getOnlineSheetUrl() {
    const input = document.getElementById('online-sheet-url-input');
    if (input && input.value.trim()) {
        return input.value.trim();
    }
    return localStorage.getItem('online_sheet_url') || '';
}

// ── On URL input change ──
function onOnlineSheetUrlChange() {
    const input = document.getElementById('online-sheet-url-input');
    if (!input) return;
    const url = input.value.trim();
    if (url) {
        localStorage.setItem('online_sheet_url', url);
    } else {
        localStorage.removeItem('online_sheet_url');
    }

    const checkerScheduleInput = document.getElementById('checker-schedule-url-input');
    if (checkerScheduleInput && checkerScheduleInput.value !== url) {
        checkerScheduleInput.value = url;
    }

    const openLink = document.getElementById('online-sheet-open-link');
    if (openLink) {
        openLink.href = url || '#';
        openLink.style.pointerEvents = url ? 'auto' : 'none';
        openLink.style.opacity = url ? '1' : '0.4';
    }

    if (url) {
        fetchOnlineSheetGroups();
    } else {
        _onlineSheetGroups = [];
        updateOnlineSheetCounts();
        applyOnlineSheetFilters();
        if (typeof renderCheckerGroupCards === 'function') renderCheckerGroupCards();
    }
}
window.onOnlineSheetUrlChange = onOnlineSheetUrlChange;

// ── Fetch all groups from the backend (reads Google Sheet dynamically) ──
async function fetchOnlineSheetGroups() {
    const container = document.getElementById('online-sheet-list');
    const fetchBtn = document.getElementById('btn-fetch-online-sheet');
    const url = getOnlineSheetUrl();

    // Update input, synced Checker schedule input, and link if needed
    const input = document.getElementById('online-sheet-url-input');
    if (input && url && input.value !== url) input.value = url;
    const checkerScheduleInput = document.getElementById('checker-schedule-url-input');
    if (checkerScheduleInput && url && checkerScheduleInput.value !== url) checkerScheduleInput.value = url;
    const openLink = document.getElementById('online-sheet-open-link');
    if (openLink) {
        openLink.href = url || '#';
        openLink.style.pointerEvents = url ? 'auto' : 'none';
        openLink.style.opacity = url ? '1' : '0.4';
    }

    if (!url) {
        if (container) {
            container.innerHTML = `
                <div class="col-span-full flex flex-col items-center justify-center gap-2 py-8 text-xs text-on-surface-variant opacity-70">
                    <span class="material-symbols-outlined text-[24px] text-violet-400 opacity-60">link</span>
                    <span>Please paste your Google Sheet link above and click "Load Groups"</span>
                </div>`;
        }
        return;
    }

    // Loading UI
    if (container) {
        container.innerHTML = `
            <div class="col-span-full flex flex-col items-center justify-center gap-2 py-10 text-xs text-on-surface-variant opacity-70">
                <span class="material-symbols-outlined text-[24px] text-violet-400 animate-spin">progress_activity</span>
                <span>Loading group schedules from Google Sheet...</span>
            </div>`;
    }
    if (fetchBtn) {
        fetchBtn.disabled = true;
        fetchBtn.classList.add('opacity-75');
    }

    try {
        const res = await fetch(`${socketServerUrl}/api/online-sheet/groups?sheetId=${encodeURIComponent(url)}`);
        const data = await res.json();
        if (!res.ok || data.error) throw new Error(data.error || 'Failed to fetch');

        _onlineSheetGroups = data.groups || [];

        // Update counts
        updateOnlineSheetCounts();

        // Apply active filter and render
        applyOnlineSheetFilters();
        if (typeof renderCheckerGroupCards === 'function') renderCheckerGroupCards();

        if (_onlineSheetGroups.length > 0) {
            addLog(`Online Sheet: Loaded ${_onlineSheetGroups.length} group(s) from Google Sheet.`, 'system');
            showToast(`✅ Loaded ${_onlineSheetGroups.length} group(s) from Sheet!`, 'success');
        } else {
            showToast('Sheet connected, but no groups recorded.', 'info');
        }
    } catch (err) {
        console.error('Online sheet fetch error:', err);
        if (container) {
            container.innerHTML = `
                <div class="col-span-full text-center text-xs text-rose-400 py-6 space-y-2 bg-rose-500/10 border border-rose-500/20 rounded-xl p-4">
                    <span class="material-symbols-outlined text-[24px] block mx-auto text-rose-400">error</span>
                    <div class="font-bold">Failed to load groups from Google Sheet</div>
                    <div class="text-[11px] text-on-surface-variant font-mono">${err.message}</div>
                    <button type="button" onclick="fetchOnlineSheetGroups()" class="mt-2 px-3 py-1 bg-violet-600 hover:bg-violet-500 text-white rounded-lg text-[11px] font-bold inline-flex items-center gap-1 transition-all">
                        <span class="material-symbols-outlined text-[13px]">sync</span> Retry
                    </button>
                </div>`;
        }
        showToast('Failed to load Sheet: ' + err.message, 'error');
    } finally {
        if (fetchBtn) {
            fetchBtn.disabled = false;
            fetchBtn.classList.remove('opacity-75');
        }
    }
}
window.fetchOnlineSheetGroups = fetchOnlineSheetGroups;

// ── Update counters & badges in the UI ──
function updateOnlineSheetCounts() {
    const todayAr = getTodayArabicName();
    const todayNorm = normalizeArabicDay(todayAr);

    const todayCount = _onlineSheetGroups.filter(g => {
        const dNorm = normalizeArabicDay(g.date);
        return dNorm === todayNorm || dNorm.includes(todayNorm);
    }).length;

    const totalCount = _onlineSheetGroups.length;

    const countBadge = document.getElementById('online-sheet-count-badge');
    if (countBadge) countBadge.textContent = `${totalCount} Groups`;

    const allCountBadge = document.getElementById('online-sheet-all-count');
    if (allCountBadge) allCountBadge.textContent = String(totalCount);

    const todayCountBadge = document.getElementById('online-sheet-today-count');
    if (todayCountBadge) todayCountBadge.textContent = String(todayCount);

    const todayLabel = document.getElementById('online-sheet-today-label');
    if (todayLabel) todayLabel.textContent = todayAr;
}

// ── Switch filter (today vs all) ──
function filterOnlineSheet(mode) {
    _onlineSheetCurrentFilter = mode;
    _onlineSheetDayFilter = '';

    const daySelect = document.getElementById('online-sheet-day-filter');
    if (daySelect) daySelect.value = '';

    // Update button states
    const btnToday = document.getElementById('btn-filter-today');
    const btnAll = document.getElementById('btn-filter-all');

    if (mode === 'today') {
        if (btnToday) {
            btnToday.className = 'flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/25 text-emerald-300 border border-emerald-500/50 text-xs font-bold transition-all shadow-sm ring-1 ring-emerald-500/30';
        }
        if (btnAll) {
            btnAll.className = 'flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-container hover:bg-surface-container-highest text-on-surface-variant border border-outline-variant/30 text-xs font-semibold transition-all';
        }
    } else {
        if (btnAll) {
            btnAll.className = 'flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-violet-500/25 text-violet-300 border border-violet-500/50 text-xs font-bold transition-all shadow-sm ring-1 ring-violet-500/30';
        }
        if (btnToday) {
            btnToday.className = 'flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-container hover:bg-surface-container-highest text-on-surface-variant border border-outline-variant/30 text-xs font-semibold transition-all';
        }
    }

    applyOnlineSheetFilters();
}
window.filterOnlineSheet = filterOnlineSheet;

// ── Filter by specific day ──
function filterOnlineSheetByDay(day) {
    _onlineSheetDayFilter = (day || '').trim();
    if (_onlineSheetDayFilter) {
        _onlineSheetCurrentFilter = 'custom';
        const btnToday = document.getElementById('btn-filter-today');
        const btnAll = document.getElementById('btn-filter-all');
        if (btnToday) btnToday.className = 'flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-container hover:bg-surface-container-highest text-on-surface-variant border border-outline-variant/30 text-xs font-semibold transition-all';
        if (btnAll) btnAll.className = 'flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-container hover:bg-surface-container-highest text-on-surface-variant border border-outline-variant/30 text-xs font-semibold transition-all';
    } else {
        filterOnlineSheet('all');
        return;
    }
    applyOnlineSheetFilters();
}
window.filterOnlineSheetByDay = filterOnlineSheetByDay;

// ── Live Search ──
function onOnlineSheetSearch(query) {
    _onlineSheetSearchQuery = (query || '').trim().toLowerCase();
    applyOnlineSheetFilters();
}
window.onOnlineSheetSearch = onOnlineSheetSearch;

// ── Apply all active filters ──
function applyOnlineSheetFilters() {
    const todayAr = getTodayArabicName();
    const todayNorm = normalizeArabicDay(todayAr);

    let filtered = [..._onlineSheetGroups];

    // Filter by mode / day
    if (_onlineSheetCurrentFilter === 'today') {
        filtered = filtered.filter(g => {
            const dNorm = normalizeArabicDay(g.date);
            return dNorm === todayNorm || dNorm.includes(todayNorm);
        });
    } else if (_onlineSheetCurrentFilter === 'custom' && _onlineSheetDayFilter) {
        const targetNorm = normalizeArabicDay(_onlineSheetDayFilter);
        filtered = filtered.filter(g => {
            const dNorm = normalizeArabicDay(g.date);
            return dNorm === targetNorm || dNorm.includes(targetNorm);
        });
    }

    // Filter by search query
    if (_onlineSheetSearchQuery) {
        filtered = filtered.filter(g => {
            const name = (g.name || '').toLowerCase();
            const date = (g.date || '').toLowerCase();
            const time = (g.time || '').toLowerCase();
            return name.includes(_onlineSheetSearchQuery) || date.includes(_onlineSheetSearchQuery) || time.includes(_onlineSheetSearchQuery);
        });
    }

    renderOnlineSheetList(filtered, _onlineSheetActiveId);
}

// ── Activate a group → load its link into the WA target input ──
function activateOnlineSheetGroup(id) {
    const group = _onlineSheetGroups.find(g => g.id === id);
    if (!group) return;

    _onlineSheetActiveId = id;

    // 1. Update the Target WhatsApp Group Link input
    const linkInput = document.getElementById('absent-tab-group-link');
    if (linkInput) {
        linkInput.value = group.link;
        if (typeof onAbsentTabGroupLinkChange === 'function') {
            onAbsentTabGroupLinkChange(group.link);
        }
    }

    // 2. Update globals and localStorage
    if (typeof activeWhatsAppGroupLink !== 'undefined') {
        activeWhatsAppGroupLink = group.link;
    }
    localStorage.setItem('absent_tab_group_link', group.link);

    if (typeof updateAbsentGroupLinkStatusBadge === 'function') {
        updateAbsentGroupLinkStatusBadge(group.link);
    }

    // 3. Update the active banner
    const banner = document.getElementById('online-sheet-active-banner');
    const bannerName = document.getElementById('online-sheet-active-name');
    if (banner && bannerName) {
        banner.classList.remove('hidden');
        bannerName.textContent = `${group.name}  •  ${group.date || ''}  ${group.time || ''}`;
    }

    showToast(`🎯 Target set to "${group.name}"!`, 'success');
    addLog(`Online Sheet: Activated "${group.name}" → ${group.link}`, 'system');

    // Re-render list to reflect active state
    applyOnlineSheetFilters();
}
window.activateOnlineSheetGroup = activateOnlineSheetGroup;

// ── Copy group invite link ──
function copyOnlineGroupLink(event, link) {
    if (event) event.stopPropagation();
    if (!link) return;
    navigator.clipboard.writeText(link).then(() => {
        showToast('Group link copied ✅', 'success');
    }).catch(() => {
        showToast('Failed to copy', 'warning');
    });
}
window.copyOnlineGroupLink = copyOnlineGroupLink;

// ── Render the groups list in the UI ──
function renderOnlineSheetList(list, activeId) {
    const container = document.getElementById('online-sheet-list');
    if (!container) return;

    const todayAr = getTodayArabicName();
    const todayNorm = normalizeArabicDay(todayAr);

    if (!list || list.length === 0) {
        const isFilterActive = _onlineSheetCurrentFilter === 'today' || _onlineSheetDayFilter || _onlineSheetSearchQuery;
        container.innerHTML = `
            <div class="col-span-full text-center text-xs text-on-surface-variant py-8 opacity-75 space-y-2 bg-surface-container/20 border border-outline-variant/20 rounded-xl p-5">
                <span class="material-symbols-outlined text-[28px] block mx-auto text-violet-400/60">inbox</span>
                <div class="font-bold text-on-surface">
                    ${_onlineSheetCurrentFilter === 'today' ? `No groups scheduled for ${todayAr}` : 'No groups matching your search'}
                </div>
                <div class="text-[11px] text-on-surface-variant">
                    ${isFilterActive ? 'Try selecting "All" or verify the data in your Google Sheet.' : 'Make sure data exists in columns A, B, C, and D.'}
                </div>
                ${isFilterActive ? `
                    <button type="button" onclick="filterOnlineSheet('all')" class="mt-2 px-3 py-1.5 rounded-lg bg-violet-600/20 hover:bg-violet-600/30 text-violet-300 border border-violet-500/30 text-xs font-bold transition-all">
                        Show All Groups (${_onlineSheetGroups.length})
                    </button>
                ` : ''}
            </div>`;
        return;
    }

    container.innerHTML = list.map(g => {
        const dNorm = normalizeArabicDay(g.date);
        const isToday  = dNorm === todayNorm || dNorm.includes(todayNorm);
        const isActive = g.id === (_onlineSheetActiveId);
        const timeDisplay = g.time || '--:--';
        const dayDisplay = g.date || '—';
        const safeId = String(g.id).replace(/'/g, '');
        const safeLink = (g.link || '');
        const shortLink = safeLink.replace('https://chat.whatsapp.com/', '');
        const trimmedShortLink = shortLink.length > 18 ? shortLink.substring(0, 18) + '…' : shortLink;

        return `
            <div class="group relative flex flex-col justify-between p-3.5 rounded-2xl border transition-all duration-200 cursor-pointer select-none
                ${isActive
                    ? 'bg-gradient-to-br from-violet-950/60 to-violet-900/30 border-violet-400 ring-2 ring-violet-500/50 shadow-lg shadow-violet-950/40'
                    : isToday
                        ? 'bg-gradient-to-br from-emerald-950/30 via-surface-container/60 to-surface-container/40 border-emerald-500/40 hover:border-emerald-400/70 hover:shadow-md'
                        : 'bg-surface-container/40 border-outline-variant/30 hover:bg-surface-container/70 hover:border-violet-500/40 hover:shadow-sm'}"
                onclick="activateOnlineSheetGroup('${safeId}')">

                <!-- Top Row: Name & Badges -->
                <div class="flex items-start justify-between gap-2">
                    <div class="flex items-center gap-2 min-w-0 flex-1">
                        <span class="p-1.5 rounded-xl flex-shrink-0
                            ${isActive ? 'bg-violet-500/30 text-violet-200' : isToday ? 'bg-emerald-500/20 text-emerald-300' : 'bg-surface-container-highest text-on-surface-variant'}">
                            <span class="material-symbols-outlined text-[16px] block">group</span>
                        </span>
                        <div class="min-w-0">
                            <div class="font-bold text-xs text-on-surface truncate flex items-center gap-1.5" title="${g.name}">
                                <span>${g.name}</span>
                            </div>
                        </div>
                    </div>

                    <!-- Badges -->
                    <div class="flex items-center gap-1 flex-shrink-0">
                        ${isToday ? `
                            <span class="text-[9px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 flex items-center gap-0.5 shadow-sm">
                                <span class="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span>
                                TODAY
                            </span>
                        ` : ''}
                        ${isActive ? `
                            <span class="text-[9px] font-bold px-2 py-0.5 rounded-full bg-violet-500/30 text-violet-200 border border-violet-400/60 flex items-center gap-0.5">
                                <span class="material-symbols-outlined text-[11px]">check_circle</span>
                                Target
                            </span>
                        ` : ''}
                    </div>
                </div>

                <!-- Middle Row: Day, Time & Link Preview -->
                <div class="flex flex-wrap items-center gap-1.5 mt-2.5 pt-2 border-t border-outline-variant/15 text-[11px]">
                    <!-- Day Pill (Kept in Arabic as requested) -->
                    <span class="px-2 py-0.5 rounded-lg font-medium flex items-center gap-1
                        ${isToday ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30' : 'bg-surface-container-highest/80 text-on-surface-variant border border-outline-variant/20'}">
                        <span class="material-symbols-outlined text-[12px]">calendar_today</span>
                        <span>${dayDisplay}</span>
                    </span>

                    <!-- Time Pill -->
                    <span class="px-2 py-0.5 rounded-lg font-mono font-medium flex items-center gap-1 bg-surface-container-highest/80 text-on-surface-variant border border-outline-variant/20">
                        <span class="material-symbols-outlined text-[12px]">schedule</span>
                        <span>${timeDisplay}</span>
                    </span>

                    <!-- Short Link Pill -->
                    <span class="ml-auto text-[10px] font-mono text-on-surface-variant/70 truncate max-w-[120px]" title="${safeLink}">
                        ${trimmedShortLink}
                    </span>
                </div>

                <!-- Bottom Row: Action Buttons -->
                <div class="flex items-center justify-between gap-2 mt-2 pt-2 border-t border-outline-variant/15">
                    <button type="button"
                        class="px-2.5 py-1 rounded-lg text-[11px] font-bold flex items-center gap-1 transition-all
                            ${isActive
                                ? 'bg-violet-500 text-white shadow-sm'
                                : 'bg-violet-500/15 hover:bg-violet-500/25 text-violet-300 border border-violet-500/30'}">
                        <span class="material-symbols-outlined text-[13px]">${isActive ? 'check' : 'touch_app'}</span>
                        <span>${isActive ? 'Selected' : 'Set as Target'}</span>
                    </button>

                    <div class="flex items-center gap-1" onclick="event.stopPropagation()">
                        <!-- Copy Link -->
                        <button type="button"
                            onclick="copyOnlineGroupLink(event, '${safeLink}')"
                            class="p-1 rounded-lg bg-surface-container hover:bg-surface-container-highest text-on-surface-variant hover:text-on-surface border border-outline-variant/20 transition-all"
                            title="Copy invite link">
                            <span class="material-symbols-outlined text-[13px]">content_copy</span>
                        </button>

                        <!-- Open in WhatsApp -->
                        <button type="button"
                            onclick="event.stopPropagation(); window.open('${safeLink}', '_blank')"
                            class="p-1 rounded-lg bg-surface-container hover:bg-surface-container-highest text-cyan-400 hover:text-cyan-300 border border-outline-variant/20 transition-all"
                            title="Open group in WhatsApp">
                            <span class="material-symbols-outlined text-[13px]">open_in_new</span>
                        </button>
                    </div>
                </div>
            </div>`;
    }).join('');
}
window.renderOnlineSheetList = renderOnlineSheetList;

// ── Initialize on tab open or DOM ready ──
function initOnlineSheet() {
    const savedUrl = localStorage.getItem('online_sheet_url') || ONLINE_SHEET_DEFAULT_URL;
    const input = document.getElementById('online-sheet-url-input');
    if (input) input.value = savedUrl;

    const openLink = document.getElementById('online-sheet-open-link');
    if (openLink) {
        openLink.href = savedUrl || '#';
        openLink.style.pointerEvents = savedUrl ? 'auto' : 'none';
        openLink.style.opacity = savedUrl ? '1' : '0.4';
    }

    const todayAr = getTodayArabicName();
    const todayLabel = document.getElementById('online-sheet-today-label');
    if (todayLabel) todayLabel.textContent = todayAr;

    if (savedUrl) {
        fetchOnlineSheetGroups();
    } else {
        const container = document.getElementById('online-sheet-list');
        if (container) {
            container.innerHTML = `
                <div class="col-span-full flex flex-col items-center justify-center gap-2 py-8 text-xs text-on-surface-variant opacity-70">
                    <span class="material-symbols-outlined text-[24px] text-violet-400 opacity-60">link</span>
                    <span>Paste your Google Sheet link above and click "Load Groups" to display class schedules</span>
                </div>`;
        }
    }
}
window.initOnlineSheet = initOnlineSheet;

