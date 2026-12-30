// =========================================================================
// PAYMENT & SESSIONS SALARY MODULE (Isolated from Other Tabs)
// =========================================================================

const PAYMENT_STORAGE_URL_KEY = 'payment_sheet_url';
const PAYMENT_STORAGE_HASH_KEY = 'payment_sheet_hash';

let _paymentServiceEmail = '';
let _paymentSummary = null;
let _paymentSelectedMonth = '';
let _paymentMonthDetailTab = 'sessions'; // 'sessions' | 'covers' | 'additions'
let _paymentMonthsFilter = 'all'; // 'all' | 'future' | 'current' | 'past'
let _paymentActivityFilter = 'all'; // 'all' | 'covers' | 'additions'
let _paymentActivityScope = 'all'; // 'all' | 'month'
let _paymentSyncTimer = null;
let _paymentClockTimer = null;
let _paymentSyncInFlight = false;
let _paymentPendingCoverTarget = null;

function getSavedPaymentSession() {
    try {
        return {
            sheetUrl: localStorage.getItem(PAYMENT_STORAGE_URL_KEY) || '',
            sheetHash: localStorage.getItem(PAYMENT_STORAGE_HASH_KEY) || ''
        };
    } catch (_) {
        return { sheetUrl: '', sheetHash: '' };
    }
}

function savePaymentSession(sheetUrl, sheetHash) {
    try {
        localStorage.setItem(PAYMENT_STORAGE_URL_KEY, sheetUrl);
        if (sheetHash) localStorage.setItem(PAYMENT_STORAGE_HASH_KEY, sheetHash);
    } catch (_) {}
}

function clearPaymentSession() {
    try {
        localStorage.removeItem(PAYMENT_STORAGE_URL_KEY);
        localStorage.removeItem(PAYMENT_STORAGE_HASH_KEY);
    } catch (_) {}
    _paymentSummary = null;
    _paymentSelectedMonth = '';
}

async function parseJsonSafe(res) {
    const text = await res.text();
    try {
        return JSON.parse(text);
    } catch (_) {
        if (text.trim().startsWith('<')) {
            throw new Error('Payment API endpoint returned HTML instead of JSON. Please restart the Node server (npm start) and refresh.');
        }
        throw new Error('Unexpected response from server.');
    }
}

async function fetchPaymentConfig() {
    const emailEl = document.getElementById('payment-sa-email');
    try {
        const res = await fetch(`${socketServerUrl}/api/payment/config`);
        const data = await parseJsonSafe(res);
        if (data.success && data.serviceAccountEmail) {
            _paymentServiceEmail = data.serviceAccountEmail;
            if (emailEl) emailEl.textContent = _paymentServiceEmail;
        } else if (emailEl) {
            emailEl.textContent = 'Service Account not configured on server.';
        }
    } catch (err) {
        if (emailEl) emailEl.textContent = err.message || 'Could not load Service Account email.';
    }
}

function copyPaymentServiceAccountEmail() {
    if (!_paymentServiceEmail) {
        showToast('Service Account email is not loaded yet.', 'warning');
        return;
    }
    navigator.clipboard.writeText(_paymentServiceEmail).then(() => {
        showToast('Service Account email copied!', 'success');
    }).catch(() => {
        showToast('Failed to copy to clipboard.', 'error');
    });
}
window.copyPaymentServiceAccountEmail = copyPaymentServiceAccountEmail;

function showPaymentAuthView(errorMsg = '') {
    const authPanel = document.getElementById('payment-auth-panel');
    const dashPanel = document.getElementById('payment-dashboard-panel');
    const errBox = document.getElementById('payment-auth-error');

    if (authPanel) authPanel.classList.remove('hidden');
    if (dashPanel) dashPanel.classList.add('hidden');
    if (errBox) {
        if (errorMsg) {
            errBox.textContent = errorMsg;
            errBox.classList.remove('hidden');
        } else {
            errBox.classList.add('hidden');
            errBox.textContent = '';
        }
    }
}

function showPaymentDashboardView() {
    const authPanel = document.getElementById('payment-auth-panel');
    const dashPanel = document.getElementById('payment-dashboard-panel');
    if (authPanel) authPanel.classList.add('hidden');
    if (dashPanel) dashPanel.classList.remove('hidden');
}

function updateCairoClockDisplay() {
    const el = document.getElementById('payment-cairo-clock-badge');
    if (!el) return;
    try {
        const nowStr = new Intl.DateTimeFormat('en-GB', {
            timeZone: 'Africa/Cairo',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: true
        }).format(new Date());
        el.textContent = `Cairo: ${nowStr}`;
    } catch (_) {}
}

function initPaymentTab() {
    fetchPaymentConfig();
    updateCairoClockDisplay();
    if (!_paymentClockTimer) {
        _paymentClockTimer = setInterval(updateCairoClockDisplay, 1000);
    }

    const session = getSavedPaymentSession();
    const urlInput = document.getElementById('payment-sheet-url-input');

    if (session.sheetUrl) {
        showPaymentDashboardView();
        refreshPaymentDashboard(true);
        startPaymentAutoSync();
    } else {
        if (urlInput) urlInput.value = '';
        showPaymentAuthView();
    }
}
window.initPaymentTab = initPaymentTab;

async function connectPaymentSheet() {
    const urlInput = document.getElementById('payment-sheet-url-input');
    const btn = document.getElementById('btn-payment-connect');
    const errBox = document.getElementById('payment-auth-error');

    const sheetUrl = urlInput ? urlInput.value.trim() : '';
    if (errBox) { errBox.classList.add('hidden'); errBox.textContent = ''; }

    if (!sheetUrl) {
        showPaymentAuthView('Please enter a valid Google Sheet URL or ID.');
        return;
    }

    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<span class="material-symbols-outlined text-[18px] animate-spin">progress_activity</span><span>Connecting Sheet...</span>';
    }

    try {
        const res = await fetch(`${socketServerUrl}/api/payment/connect`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sheetUrl })
        });
        const data = await parseJsonSafe(res);
        if (!res.ok || !data.success) {
            throw new Error(data.error || 'Failed to connect Google Sheet.');
        }

        savePaymentSession(sheetUrl, data.sheetHash);
        _paymentSummary = data.summary;
        _paymentSelectedMonth = _paymentSummary?.currentMonthYm || (_paymentSummary?.months?.[0]?.month || '');
        showPaymentDashboardView();
        renderPaymentDashboard();
        startPaymentAutoSync();

        showToast('Payment Sheet connected successfully!', 'success');
    } catch (err) {
        showPaymentAuthView(err.message);
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = '<span class="material-symbols-outlined text-[18px]">login</span><span>Connect Sheet &amp; Open Tracker</span>';
        }
    }
}
window.connectPaymentSheet = connectPaymentSheet;

function logoutPaymentSheet() {
    clearPaymentSession();
    const urlInput = document.getElementById('payment-sheet-url-input');
    if (urlInput) urlInput.value = '';
    showPaymentAuthView();
    showToast('Sheet link cleared from this browser.', 'info');
}
window.logoutPaymentSheet = logoutPaymentSheet;

async function paymentSheetFetch(endpoint, payload = {}) {
    const session = getSavedPaymentSession();
    if (!session.sheetUrl) {
        showPaymentAuthView('Please connect your Google Sheet first.');
        throw new Error('No Sheet');
    }

    const res = await fetch(`${socketServerUrl}${endpoint}`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'x-payment-sheet': session.sheetUrl
        },
        body: JSON.stringify({
            spreadsheetId: session.sheetUrl,
            ...payload
        })
    });

    const data = await parseJsonSafe(res);
    if (!res.ok || !data.success) {
        throw new Error(data.error || 'Server error while reading Sheet.');
    }
    return data;
}

async function refreshPaymentDashboard(silent = false) {
    const session = getSavedPaymentSession();
    if (!session.sheetUrl) return;
    if (_paymentSyncInFlight && silent) return;
    _paymentSyncInFlight = true;

    const btn = document.getElementById('btn-payment-refresh');
    if (btn && !silent) btn.classList.add('opacity-60');

    try {
        const data = await paymentSheetFetch('/api/payment/summary');
        _paymentSummary = data.summary;
        if (data.sheetHash) {
            savePaymentSession(session.sheetUrl, data.sheetHash);
        }
        renderPaymentDashboard();
        if (!silent) showToast('Payment dashboard synced with Google Sheet!', 'success');
    } catch (err) {
        if (!silent && err.message !== 'No Sheet') {
            showToast(err.message, 'error');
        }
    } finally {
        _paymentSyncInFlight = false;
        if (btn) btn.classList.remove('opacity-60');
    }
}
window.refreshPaymentDashboard = refreshPaymentDashboard;

function startPaymentAutoSync() {
    if (_paymentSyncTimer) return;
    _paymentSyncTimer = setInterval(() => {
        if (document.visibilityState !== 'visible') return;
        const view = document.getElementById('view-payment');
        if (!view || view.classList.contains('hidden')) return;
        const session = getSavedPaymentSession();
        if (!session.sheetUrl) return;
        const activeTag = document.activeElement?.tagName;
        if (activeTag === 'INPUT' || activeTag === 'SELECT' || activeTag === 'TEXTAREA') return;

        refreshPaymentDashboard(true);
    }, 15000);
}

// ──────────────────────────────────────────────
// Rendering Logic (100% English)
// ──────────────────────────────────────────────
function formatEgp(val) {
    return `${Number(val || 0).toLocaleString('en-US')} EGP`;
}

// Compute safe Single Group / Merged Groups counts so UI never displays undefined
function getSafeMonthStats(m, currentMonthYm) {
    const isMergeLabel = (t) => String(t || '').toLowerCase().includes('merge') || String(t || '').includes('ميرج');
    const sessList = Array.isArray(m.sessionsList) ? m.sessionsList : [];
    const covList = Array.isArray(m.coversList) ? m.coversList : [];
    const addList = Array.isArray(m.additionsList) ? m.additionsList : [];

    const doneSess = sessList.filter(s => s.status === 'done');
    const upcomingSess = sessList.filter(s => s.status === 'pending' || s.status === 'upcoming');
    const doneCov = covList.filter(c => c.status === 'done');
    const upcomingCov = covList.filter(c => c.status === 'pending' || c.status === 'upcoming');

    const monthKind = m.monthKind || (m.month > currentMonthYm ? 'future' : (m.month === currentMonthYm ? 'current' : 'past'));

    const sessionsSingleCount = m.sessionsSingleCount ?? doneSess.filter(s => !isMergeLabel(s.typeLabel)).length;
    const sessionsMergeCount = m.sessionsMergeCount ?? doneSess.filter(s => isMergeLabel(s.typeLabel)).length;
    const upcomingCount = m.upcomingCount ?? upcomingSess.length;
    const upcomingSingleCount = m.upcomingSingleCount ?? upcomingSess.filter(s => !isMergeLabel(s.typeLabel)).length;
    const upcomingMergeCount = m.upcomingMergeCount ?? upcomingSess.filter(s => isMergeLabel(s.typeLabel)).length;

    const coversSingleCount = m.coversSingleCount ?? doneCov.filter(c => !isMergeLabel(c.typeLabel)).length;
    const coversMergeCount = m.coversMergeCount ?? doneCov.filter(c => isMergeLabel(c.typeLabel)).length;
    const coversPendingCount = m.coversPendingCount ?? upcomingCov.length;

    const additionsSingleCount = m.additionsSingleCount ?? addList.filter(a => !isMergeLabel(a.typeLabel)).length;
    const additionsMergeCount = m.additionsMergeCount ?? addList.filter(a => isMergeLabel(a.typeLabel)).length;

    const expectedRemaining = m.expectedRemaining ?? (
        upcomingSess.reduce((acc, s) => acc + (isMergeLabel(s.typeLabel) ? 300 : 200), 0) +
        upcomingCov.reduce((acc, c) => acc + (isMergeLabel(c.typeLabel) ? 300 : 200), 0)
    );
    const upcomingAmount = m.upcomingAmount ?? upcomingSess.reduce((acc, s) => acc + (isMergeLabel(s.typeLabel) ? 300 : 200), 0);
    const grandTotal = m.grandTotal ?? ((m.sessionsAmount || 0) + (m.coversAmount || 0) + (m.additionsAmount || 0));
    const projectedTotal = m.projectedTotal ?? (grandTotal + expectedRemaining);

    return {
        ...m,
        monthKind,
        sessionsSingleCount,
        sessionsMergeCount,
        upcomingCount,
        upcomingSingleCount,
        upcomingMergeCount,
        upcomingAmount,
        coversSingleCount,
        coversMergeCount,
        coversPendingCount,
        additionsSingleCount,
        additionsMergeCount,
        expectedRemaining,
        grandTotal,
        projectedTotal
    };
}

function renderPaymentDashboard() {
    if (!_paymentSummary) return;
    const s = _paymentSummary;
    const session = getSavedPaymentSession();
    const curYm = s.currentMonthYm || (s.cairoNow?.dateStr || '').slice(0, 7);
    const normalizedMonths = (s.months || []).map(m => getSafeMonthStats(m, curYm));
    s._normalizedMonths = normalizedMonths;

    const sub = document.getElementById('payment-sheet-subtitle');
    if (sub) {
        sub.textContent = `Tab: ${s.mainTabTitle || 'Sheet1'} • 7–10 PM Cairo Cutoff • Last Check: ${s.cairoNow?.dateStr || ''} ${s.cairoNow?.timeStr || ''}`;
    }

    const openLink = document.getElementById('payment-open-sheet-link');
    if (openLink) {
        const sid = session.sheetUrl.includes('http')
            ? session.sheetUrl
            : `https://docs.google.com/spreadsheets/d/${session.sheetUrl}/edit`;
        openLink.href = sid;
    }

    const missingHdrEl = document.getElementById('payment-missing-headers-alert');
    if (missingHdrEl) {
        if (Array.isArray(s.missingHeaders) && s.missingHeaders.length > 0) {
            missingHdrEl.innerHTML = `<strong>Missing Headers:</strong> Required headers not found in Row 1: <code class="font-mono font-bold">${escapeHtml(s.missingHeaders.join(', '))}</code>. Expected: <code class="font-mono">name, time, date, type, cover, session</code>.`;
            missingHdrEl.classList.remove('hidden');
        } else {
            missingHdrEl.classList.add('hidden');
        }
    }

    renderIncompletePaymentRows(s.incompleteRows || []);

    // Total Worked Sessions across all months (Own + Covers Done)
    const allWorkedSingle = normalizedMonths.reduce((acc, m) => acc + m.sessionsSingleCount + m.coversSingleCount, 0);
    const allWorkedMerge = normalizedMonths.reduce((acc, m) => acc + m.sessionsMergeCount + m.coversMergeCount, 0);
    const allWorkedTotal = allWorkedSingle + allWorkedMerge;

    const w = s.weekly || { workedCount: 0, workedOwnCount: 0, workedCoverCount: 0, pendingCount: 0, pendingTodayCount: 0, items: [] };
    const futureMonths = normalizedMonths.filter(m => m.monthKind === 'future');
    const futureTotal = futureMonths.reduce((acc, m) => acc + m.projectedTotal, 0);

    const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = String(v); };

    setTxt('payment-kpi-total-worked', `${allWorkedTotal} Sessions`);
    setTxt('payment-kpi-total-worked-sub', `${allWorkedSingle} Single Group • ${allWorkedMerge} Merged Groups`);

    setTxt('payment-kpi-week-worked', `${w.workedCount} Done`);
    setTxt('payment-kpi-week-pending-sub', `${w.pendingCount} Pending` + (w.pendingTodayCount > 0 ? ` (${w.pendingTodayCount} today)` : ' (after 10 PM Cairo)'));

    setTxt('payment-kpi-future-total', formatEgp(futureTotal));
    setTxt('payment-kpi-future-sub', futureMonths.length > 0 ? `${futureMonths.map(m => m.label.split(' ')[0]).join(', ')} (${futureMonths.length} mo)` : 'No upcoming months scheduled');

    const wkLabel = document.getElementById('payment-week-range-label');
    if (wkLabel && s.currentWeek) {
        wkLabel.textContent = `${s.currentWeek.startYmd} → ${s.currentWeek.endYmd}`;
    }
    renderPaymentWeeklyList(w.items || []);

    renderPaymentMonthSelector(normalizedMonths, curYm);
    renderPaymentAllMonthsTable(normalizedMonths);
    renderSelectedMonthLedger();
    renderPaymentActivityLog();
}

function setPaymentMonthsFilter(filter) {
    _paymentMonthsFilter = filter;
    ['all', 'future', 'current', 'past'].forEach(k => {
        const btn = document.getElementById(`pmf-${k}`);
        if (btn) {
            btn.className = k === filter
                ? 'px-2.5 py-1 rounded-lg text-[11px] font-bold bg-primary text-on-primary cursor-pointer'
                : 'px-2.5 py-1 rounded-lg text-[11px] font-semibold text-on-surface-variant cursor-pointer';
        }
    });
    const months = _paymentSummary?._normalizedMonths || [];
    renderPaymentAllMonthsTable(months);

    // Automatically select the first visible month in the chosen filter if current selection is hidden
    const visible = months.filter(m => _paymentMonthsFilter === 'all' || m.monthKind === _paymentMonthsFilter);
    if (visible.length > 0 && !visible.some(m => m.month === _paymentSelectedMonth)) {
        const target = _paymentMonthsFilter === 'future'
            ? [...visible].sort((a, b) => a.month.localeCompare(b.month))[0]
            : visible[0];
        onPaymentMonthChange(target.month);
    }
}
window.setPaymentMonthsFilter = setPaymentMonthsFilter;

function renderPaymentAllMonthsTable(months) {
    const tbody = document.getElementById('payment-all-months-tbody');
    const allTimeEl = document.getElementById('payment-alltime-total');
    const grandAllTime = (months || []).reduce((acc, m) => acc + (m.grandTotal || 0), 0);
    if (allTimeEl) allTimeEl.textContent = formatEgp(grandAllTime);

    if (!tbody) return;
    let filtered = (months || []).filter(m => _paymentMonthsFilter === 'all' || m.monthKind === _paymentMonthsFilter);
    if (filtered.length === 0) {
        tbody.innerHTML = `<tr><td colspan="5" class="px-3 py-6 text-center text-on-surface-variant">No months match this filter.</td></tr>`;
        return;
    }

    const sorted = [...filtered].sort((a, b) =>
        _paymentMonthsFilter === 'future' ? a.month.localeCompare(b.month) : b.month.localeCompare(a.month)
    );
    tbody.innerHTML = sorted.map(m => {
        const isSelected = m.month === _paymentSelectedMonth;
        const isFuture = m.monthKind === 'future';
        const isCurrent = m.monthKind === 'current';

        const tag = isFuture
            ? '<span class="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30 text-[9px] font-mono">UPCOMING</span>'
            : (isCurrent ? '<span class="px-1.5 py-0.5 rounded bg-cyan-500/20 text-cyan-300 border border-cyan-500/30 text-[9px] font-mono">CURRENT</span>' : '');

        const sessTitle = isFuture
            ? `${m.upcomingCount} scheduled (${formatEgp(m.upcomingAmount)})`
            : `${m.sessionsCount} worked (${formatEgp(m.sessionsAmount)})`;
        const sessSub = isFuture
            ? `${m.upcomingSingleCount} Single Group • ${m.upcomingMergeCount} Merged Groups`
            : `${m.sessionsSingleCount} Single Group • ${m.sessionsMergeCount} Merged Groups` + (m.upcomingCount ? ` • +${m.upcomingCount} left (${formatEgp(m.upcomingAmount)})` : '');

        const covTitle = `${m.coversCount} worked (${formatEgp(m.coversAmount)})`;
        const covSub = `${m.coversSingleCount} Single Group • ${m.coversMergeCount} Merged Groups` + (m.coversPendingCount ? ` • ${m.coversPendingCount} pending` : '');

        const addTitle = `${m.additionsCount} groups (${formatEgp(m.additionsAmount)})`;
        const addSub = m.additionsCount > 0 ? `${m.additionsSingleCount} Single Group • ${m.additionsMergeCount} Merged Groups` : 'No new groups';

        const totalHtml = isFuture
            ? `<div class="font-black text-amber-300">${formatEgp(m.projectedTotal)}</div><div class="text-[10px] text-on-surface-variant">Expected Salary</div>`
            : (isCurrent && m.expectedRemaining > 0
                ? `<div class="font-black text-cyan-300">${formatEgp(m.grandTotal)}</div><div class="text-[10px] text-amber-300">Projected: ${formatEgp(m.projectedTotal)}</div>`
                : `<div class="font-black text-white">${formatEgp(m.grandTotal)}</div>`);

        return `
            <tr onclick="onPaymentMonthChange('${escapeHtml(m.month)}')"
                class="cursor-pointer transition-colors ${isSelected ? 'bg-cyan-500/10' : 'hover:bg-surface-container/50'}">
                <td class="px-3 py-3 font-bold text-on-surface whitespace-nowrap">
                    <div class="flex items-center gap-1.5">
                        ${isSelected ? '<span class="w-2 h-2 rounded-full bg-cyan-400"></span>' : ''}
                        <span>${escapeHtml(m.label)}</span>
                        ${tag}
                    </div>
                </td>
                <td class="px-3 py-3">
                    <div class="font-mono font-bold text-emerald-300">${escapeHtml(sessTitle)}</div>
                    <div class="text-[10px] font-mono text-on-surface-variant">${escapeHtml(sessSub)}</div>
                </td>
                <td class="px-3 py-3">
                    <div class="font-mono font-bold text-violet-300">${escapeHtml(covTitle)}</div>
                    <div class="text-[10px] font-mono text-on-surface-variant">${escapeHtml(covSub)}</div>
                </td>
                <td class="px-3 py-3">
                    <div class="font-mono font-bold text-amber-300">${escapeHtml(addTitle)}</div>
                    <div class="text-[10px] font-mono text-on-surface-variant">${escapeHtml(addSub)}</div>
                </td>
                <td class="px-3 py-3 text-right font-mono text-sm whitespace-nowrap">${totalHtml}</td>
            </tr>`;
    }).join('');
}
window.renderPaymentAllMonthsTable = renderPaymentAllMonthsTable;

function renderIncompletePaymentRows(incompleteRows) {
    const panel = document.getElementById('payment-incomplete-panel');
    const countEl = document.getElementById('payment-incomplete-count');
    const listEl = document.getElementById('payment-incomplete-list');
    if (!panel || !listEl) return;

    if (!incompleteRows || incompleteRows.length === 0) {
        panel.classList.add('hidden');
        listEl.innerHTML = '';
        return;
    }

    panel.classList.remove('hidden');
    if (countEl) countEl.textContent = String(incompleteRows.length);

    listEl.innerHTML = incompleteRows.map(item => {
        const r = item.sheetRowIndex;
        const missingBadge = item.missingFields.map(f => `<code class="px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 font-mono">${escapeHtml(f)}</code>`).join(' ');
        const typeLower = String(item.raw.type || '').toLowerCase();
        const isMerge = typeLower.includes('merge') || typeLower.includes('ميرج');
        const isSingle = typeLower.includes('single') || typeLower.includes('سنجل');
        return `
            <div class="p-3.5 rounded-2xl bg-surface-container/90 border border-amber-500/30 space-y-2">
                <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span class="font-bold text-amber-200">Row #${r} — Missing: ${missingBadge}</span>
                    <span class="text-[10px] font-mono text-on-surface-variant">Excluded from salary until completed</span>
                </div>
                <div class="grid grid-cols-1 sm:grid-cols-12 gap-2 text-xs">
                    <input type="text" id="inc-name-${r}" value="${escapeHtml(item.raw.name)}" placeholder="Group Name (name)"
                        class="sm:col-span-4 bg-surface-container-low border border-outline-variant/40 px-3 py-1.5 rounded-xl text-on-surface outline-none focus:border-amber-400" />
                    <input type="date" id="inc-date-${r}" value="${escapeHtml(item.raw.date)}"
                        class="sm:col-span-3 bg-surface-container-low border border-outline-variant/40 px-3 py-1.5 rounded-xl text-on-surface font-mono outline-none focus:border-amber-400" />
                    <select id="inc-type-${r}" class="sm:col-span-3 bg-surface-container-low border border-outline-variant/40 px-2.5 py-1.5 rounded-xl text-on-surface outline-none focus:border-amber-400">
                        <option value="">Select Type...</option>
                        <option value="Single" ${isSingle ? 'selected' : ''}>Single (200 EGP)</option>
                        <option value="Merge" ${isMerge ? 'selected' : ''}>Merge (300 EGP)</option>
                    </select>
                    <button type="button" onclick="saveIncompletePaymentRow(${r})"
                        class="sm:col-span-2 px-3 py-1.5 rounded-xl bg-amber-500 hover:brightness-110 text-on-primary font-bold cursor-pointer">
                        Save
                    </button>
                </div>
            </div>`;
    }).join('');
}

async function saveIncompletePaymentRow(rowIndex) {
    const name = document.getElementById(`inc-name-${rowIndex}`)?.value.trim() || '';
    const date = document.getElementById(`inc-date-${rowIndex}`)?.value.trim() || '';
    const type = document.getElementById(`inc-type-${rowIndex}`)?.value.trim() || '';

    if (!name || !date || !type) {
        showToast('Please fill Name, Date, and Type first.', 'warning');
        return;
    }

    try {
        const data = await paymentSheetFetch('/api/payment/complete-row', {
            sheetRowIndex: rowIndex,
            name,
            date,
            type
        });
        _paymentSummary = data.summary;
        renderPaymentDashboard();
        showToast(`Row #${rowIndex} saved and added to calculations!`, 'success');
    } catch (err) {
        showToast(err.message, 'error');
    }
}
window.saveIncompletePaymentRow = saveIncompletePaymentRow;

function renderPaymentWeeklyList(items) {
    const container = document.getElementById('payment-weekly-list');
    if (!container) return;

    if (!items || items.length === 0) {
        container.innerHTML = `<div class="py-8 text-center text-on-surface-variant opacity-70">No sessions scheduled for this week.</div>`;
        return;
    }

    container.innerHTML = items.map(it => {
        let badge = '';
        if (it.status === 'done') {
            badge = `<span class="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-bold text-[10px]">Done (+${it.amount} EGP)</span>`;
        } else if (it.status === 'covered_by_other') {
            badge = `<span class="px-2 py-0.5 rounded-full bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 font-bold text-[10px]">Covered by ${escapeHtml(it.coveredBy || 'Other')} (0 EGP)</span>`;
        } else {
            badge = `<span class="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30 font-bold text-[10px]">Pending</span>`;
        }

        const kindTag = it.kind === 'cover'
            ? `<span class="px-1.5 py-0.5 rounded bg-violet-500/20 text-violet-300 text-[10px] font-bold">Cover for ${escapeHtml(it.coveredFor)}</span>`
            : `<span class="px-1.5 py-0.5 rounded bg-primary/15 text-primary text-[10px] font-mono">Session ${it.sessionNumber}/10</span>`;

        return `
            <div class="p-3 rounded-2xl bg-surface-container/70 border border-outline-variant/25 flex items-center justify-between gap-2">
                <div class="min-w-0 space-y-1">
                    <div class="flex flex-wrap items-center gap-1.5">
                        <span class="font-bold text-on-surface truncate">${escapeHtml(it.groupName)}</span>
                        ${kindTag}
                    </div>
                    <div class="text-[10px] font-mono text-on-surface-variant flex flex-wrap items-center gap-2">
                        <span>${escapeHtml(it.dayName)} (${escapeHtml(it.date)})</span>
                        <span>• ${escapeHtml(it.time)}</span>
                        <span>• ${escapeHtml(it.typeLabel)}</span>
                    </div>
                </div>
                <div class="flex-shrink-0">${badge}</div>
            </div>`;
    }).join('');
}

function renderPaymentMonthSelector(months, currentMonthYm) {
    const select = document.getElementById('payment-month-select');
    const topSelect = document.getElementById('payment-top-month-filter');
    if (!months || months.length === 0) {
        if (select) select.innerHTML = '<option value="">No Data</option>';
        if (topSelect) topSelect.innerHTML = '<option value="">Jump to month...</option>';
        return;
    }

    if (!_paymentSelectedMonth || !months.some(m => m.month === _paymentSelectedMonth)) {
        _paymentSelectedMonth = months.some(m => m.month === currentMonthYm) ? currentMonthYm : months[0].month;
    }

    const optsHtml = months.map(m => {
        const tag = m.monthKind === 'future' ? '[UPCOMING] ' : (m.monthKind === 'current' ? '[CURRENT] ' : '');
        const amt = m.monthKind === 'future' ? `${m.projectedTotal} EGP (Expected)` : `${m.grandTotal} EGP`;
        return `<option value="${escapeHtml(m.month)}" ${m.month === _paymentSelectedMonth ? 'selected' : ''}>${tag}${escapeHtml(m.label)} — ${amt}</option>`;
    }).join('');
    if (select) select.innerHTML = optsHtml;
    if (topSelect) topSelect.innerHTML = `<option value="">Filter by Month...</option>` + optsHtml;
}

function onPaymentMonthChange(ym) {
    _paymentSelectedMonth = ym;
    const select = document.getElementById('payment-month-select');
    const topSelect = document.getElementById('payment-top-month-filter');
    if (select && select.value !== ym) select.value = ym;
    if (topSelect && topSelect.value !== ym) topSelect.value = ym;
    renderPaymentAllMonthsTable(_paymentSummary?._normalizedMonths || _paymentSummary?.months || []);
    renderSelectedMonthLedger();
    if (_paymentActivityScope === 'month') renderPaymentActivityLog();
}
window.onPaymentMonthChange = onPaymentMonthChange;

function stepPaymentMonth(delta) {
    const months = _paymentSummary?._normalizedMonths || _paymentSummary?.months || [];
    if (months.length === 0) return;
    const curIdx = months.findIndex(m => m.month === _paymentSelectedMonth);
    const nextIdx = Math.min(Math.max(curIdx + delta, 0), months.length - 1);
    onPaymentMonthChange(months[nextIdx].month);
}
window.stepPaymentMonth = stepPaymentMonth;

function switchPaymentMonthTab(tab) {
    _paymentMonthDetailTab = tab;
    const activeMap = {
        sessions: 'px-3 py-1.5 rounded-xl text-xs font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 cursor-pointer',
        covers: 'px-3 py-1.5 rounded-xl text-xs font-bold bg-violet-500/20 text-violet-300 border border-violet-500/40 cursor-pointer',
        additions: 'px-3 py-1.5 rounded-xl text-xs font-bold bg-amber-500/20 text-amber-300 border border-amber-500/40 cursor-pointer'
    };
    const idleClass = 'px-3 py-1.5 rounded-xl text-xs font-semibold bg-surface-container text-on-surface-variant border border-outline-variant/30 cursor-pointer';
    ['sessions', 'covers', 'additions'].forEach(k => {
        const btn = document.getElementById(`pm-tab-${k}`);
        if (btn) btn.className = k === tab ? activeMap[k] : idleClass;
    });
    renderSelectedMonthLedger();
}
window.switchPaymentMonthTab = switchPaymentMonthTab;

function renderSelectedMonthLedger() {
    const months = _paymentSummary?._normalizedMonths || _paymentSummary?.months || [];
    const m = months.find(x => x.month === _paymentSelectedMonth) || months[0];

    const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = String(v); };
    if (!m) {
        setTxt('payment-kpi-month-total', '0 EGP');
        setTxt('pm-grand-total', '0 EGP');
        return;
    }

    const isFuture = m.monthKind === 'future';
    const workedCountInMonth = (m.sessionsCount || 0) + (m.coversCount || 0);
    setTxt('payment-kpi-month-total', formatEgp(isFuture ? m.projectedTotal : m.grandTotal));
    setTxt('payment-kpi-month-sub', isFuture
        ? `${m.label}: ${m.upcomingCount} Scheduled (${m.upcomingSingleCount} Single / ${m.upcomingMergeCount} Merged)`
        : `${m.label}: ${workedCountInMonth} Worked` + (m.expectedRemaining > 0 ? ` • Projected ${formatEgp(m.projectedTotal)}` : ''));

    setTxt('pm-sessions-count', isFuture ? m.upcomingCount : m.sessionsCount);
    setTxt('pm-sessions-amount', formatEgp(isFuture ? m.upcomingAmount : m.sessionsAmount));
    setTxt('pm-covers-count', m.coversCount);
    setTxt('pm-covers-amount', formatEgp(m.coversAmount));
    setTxt('pm-additions-count', m.additionsCount);
    setTxt('pm-additions-amount', formatEgp(m.additionsAmount));
    setTxt('pm-total-label', isFuture ? 'Expected' : 'Earned Total');
    setTxt('pm-grand-total', formatEgp(isFuture ? m.projectedTotal : m.grandTotal));

    const singleCount = isFuture ? (m.upcomingSingleCount || 0) : ((m.sessionsSingleCount || 0) + (m.coversSingleCount || 0));
    const mergeCount = isFuture ? (m.upcomingMergeCount || 0) : ((m.sessionsMergeCount || 0) + (m.coversMergeCount || 0));
    setTxt('pm-type-single-badge', `Single Group: ${singleCount}`);
    setTxt('pm-type-merge-badge', `Merged Groups: ${mergeCount}`);

    const listEl = document.getElementById('pm-detail-list');
    if (!listEl) return;

    if (_paymentMonthDetailTab === 'covers') {
        const items = m.coversList || [];
        if (items.length === 0) {
            listEl.innerHTML = `<div class="py-6 text-center text-on-surface-variant opacity-70">No cover sessions recorded in this month.</div>`;
            return;
        }
        listEl.innerHTML = items.map(c => {
            const st = c.status === 'done'
                ? `<span class="text-emerald-300 font-bold">+${c.amount} EGP</span>`
                : `<span class="text-amber-300 font-bold">Pending (0 EGP)</span>`;
            return `
                <div class="p-3 rounded-xl bg-surface-container/70 border border-outline-variant/25 flex items-center justify-between gap-2">
                    <div>
                        <div class="font-bold text-on-surface">${escapeHtml(c.groupName)} <span class="text-violet-300 text-[11px]">← Covered for ${escapeHtml(c.coveredFor)}</span></div>
                        <div class="text-[10px] font-mono text-on-surface-variant">${escapeHtml(c.dayName)} (${escapeHtml(c.date)}) • ${escapeHtml(c.typeLabel)}</div>
                    </div>
                    <div class="font-mono text-xs">${st}</div>
                </div>`;
        }).join('');
        return;
    }

    if (_paymentMonthDetailTab === 'additions') {
        const items = m.additionsList || [];
        if (items.length === 0) {
            listEl.innerHTML = `<div class="py-6 text-center text-on-surface-variant opacity-70">No new groups added in this month.</div>`;
            return;
        }
        listEl.innerHTML = items.map(a => `
            <div class="p-3 rounded-xl bg-surface-container/70 border border-outline-variant/25 flex items-center justify-between gap-2">
                <div>
                    <div class="font-bold text-on-surface">${escapeHtml(a.groupName)}</div>
                    <div class="text-[10px] font-mono text-on-surface-variant">Session #1 Date: ${escapeHtml(a.date)} • ${escapeHtml(a.typeLabel)} (One-time bonus)</div>
                </div>
                <div class="font-mono text-xs font-bold text-amber-300">+${a.amount} EGP</div>
            </div>
        `).join('');
        return;
    }

    const items = m.sessionsList || [];
    if (items.length === 0) {
        listEl.innerHTML = `<div class="py-6 text-center text-on-surface-variant opacity-70">No sessions in this month.</div>`;
        return;
    }
    listEl.innerHTML = items.map(s => {
        let rightBadge = `<span class="text-emerald-300 font-bold">+${s.amount} EGP</span>`;
        if (s.status === 'cancelled') {
            rightBadge = `<span class="text-rose-300 font-bold">Cancelled (0 EGP)</span>`;
        } else if (s.status === 'covered_by_other') {
            rightBadge = `<span class="text-cyan-300 font-bold">Covered by ${escapeHtml(s.coveredBy)} (0 EGP)</span>`;
        } else if (s.status === 'pending') {
            rightBadge = `<span class="text-amber-300 font-bold">Pending (+${s.expectedAmount || 0} EGP after 10 PM)</span>`;
        } else if (s.status === 'upcoming') {
            rightBadge = `<span class="text-cyan-300 font-bold">Upcoming (+${s.expectedAmount || 0} EGP)</span>`;
        }
        const numText = s.sessionNumber ? `Session #${s.sessionNumber}/10` : 'Cancelled';
        const encodedKey = s.groupKey ? encodeURIComponent(s.groupKey) : '';
        const encodedName = s.groupName ? encodeURIComponent(s.groupName) : '';
        const rowActions = s.groupKey ? (
            (s.status === 'cancelled' || s.status === 'covered_by_other')
                ? `<button type="button" onclick="markPaymentOccurrenceEvent(decodeURIComponent('${encodedKey}'), decodeURIComponent('${encodedName}'), '${s.date}', 'normal')" class="text-[10px] font-mono text-on-surface-variant hover:text-primary underline cursor-pointer">Restore</button>`
                : `<div class="flex items-center gap-1.5 mt-1 justify-end">
                        <button type="button" onclick="markPaymentOccurrenceEvent(decodeURIComponent('${encodedKey}'), decodeURIComponent('${encodedName}'), '${s.date}', 'cancelled')" class="text-[10px] font-mono text-rose-300/80 hover:text-rose-300 underline cursor-pointer">Cancel</button>
                        <span class="text-on-surface-variant/40">•</span>
                        <button type="button" onclick="openPaymentCoveredByModal(decodeURIComponent('${encodedKey}'), decodeURIComponent('${encodedName}'), '${s.date}', ${s.sessionNumber || 0})" class="text-[10px] font-mono text-amber-300/80 hover:text-amber-300 underline cursor-pointer">Covered</button>
                   </div>`
        ) : '';

        return `
            <div class="p-3 rounded-xl bg-surface-container/70 border border-outline-variant/25 flex items-center justify-between gap-2">
                <div>
                    <div class="font-bold text-on-surface">${escapeHtml(s.groupName)} <span class="text-[10px] font-mono text-primary">(${numText})</span></div>
                    <div class="text-[10px] font-mono text-on-surface-variant">${escapeHtml(s.dayName)} (${escapeHtml(s.date)}) • ${escapeHtml(s.typeLabel)}</div>
                </div>
                <div class="font-mono text-xs text-right">${rightBadge}${rowActions}</div>
            </div>`;
    }).join('');
}

function setPaymentActivityFilter(filter) {
    _paymentActivityFilter = filter;
    ['all', 'covers', 'additions'].forEach(k => {
        const btn = document.getElementById(`pa-filter-${k}`);
        if (btn) {
            btn.className = k === filter
                ? 'px-3 py-1 rounded-lg text-xs font-bold bg-primary text-on-primary cursor-pointer'
                : 'px-3 py-1 rounded-lg text-xs font-semibold text-on-surface-variant cursor-pointer';
        }
    });
    renderPaymentActivityLog();
}
window.setPaymentActivityFilter = setPaymentActivityFilter;

function setPaymentActivityScope(scope) {
    _paymentActivityScope = scope;
    const btnAll = document.getElementById('pa-scope-all');
    const btnMonth = document.getElementById('pa-scope-month');
    if (btnAll) {
        btnAll.className = scope === 'all'
            ? 'px-2.5 py-1 rounded-lg text-xs font-bold bg-cyan-500/20 text-cyan-300 cursor-pointer'
            : 'px-2.5 py-1 rounded-lg text-xs font-semibold text-on-surface-variant cursor-pointer';
    }
    if (btnMonth) {
        btnMonth.className = scope === 'month'
            ? 'px-2.5 py-1 rounded-lg text-xs font-bold bg-cyan-500/20 text-cyan-300 cursor-pointer'
            : 'px-2.5 py-1 rounded-lg text-xs font-semibold text-on-surface-variant cursor-pointer';
    }
    renderPaymentActivityLog();
}
window.setPaymentActivityScope = setPaymentActivityScope;

function renderPaymentActivityLog() {
    const tbody = document.getElementById('payment-activity-tbody');
    if (!tbody || !_paymentSummary) return;

    const groups = _paymentSummary.groups || [];
    const covers = _paymentSummary.covers || [];
    const q = (document.getElementById('payment-activity-search')?.value || '').trim().toLowerCase();
    const targetMonth = _paymentActivityScope === 'month' ? _paymentSelectedMonth : '';

    const entries = [];

    // 1. Cover sessions ("when was each cover session?")
    for (const c of covers) {
        const ym = String(c.date || '').slice(0, 7);
        if (targetMonth && ym !== targetMonth) continue;
        const isDone = c.status === 'done';
        entries.push({
            kind: 'cover',
            categoryLabel: 'Cover Session',
            groupName: c.name,
            extraText: `For: ${c.coveredFor}`,
            date: c.date,
            dayName: c.dayName,
            time: c.time,
            typeCanonical: c.typeCanonical,
            typeLabel: c.typeLabel,
            statusKey: c.status,
            statusLabel: isDone ? 'Done (Paid)' : (c.status === 'pending' ? 'Pending (10 PM)' : 'Upcoming'),
            earnedAmount: c.amount || 0,
            rate: c.rate || 0
        });
    }

    // 2. WhatsApp Group Additions ("when was each group added on WhatsApp?")
    for (const g of groups) {
        if (targetMonth && g.additionMonth !== targetMonth) continue;
        const statusLabel = g.isFinished
            ? 'Completed (10/10)'
            : (g.completedCount > 0 ? `Active (${g.completedCount}/10)` : 'Added (0/10)');
        entries.push({
            kind: 'addition',
            categoryLabel: 'WA Group Added',
            groupName: g.name,
            extraText: `${g.time} • Started ${g.startDate}`,
            date: g.startDate,
            dayName: g.dayName,
            time: g.time,
            typeCanonical: g.typeCanonical,
            typeLabel: g.typeLabel,
            statusKey: g.isFinished ? 'completed' : 'active',
            statusLabel,
            earnedAmount: g.additionBonus ?? 200,
            rate: g.rate || 0
        });
    }

    // Filter by category and search
    const filtered = entries
        .filter(e => {
            if (_paymentActivityFilter === 'covers' && e.kind !== 'cover') return false;
            if (_paymentActivityFilter === 'additions' && e.kind !== 'addition') return false;
            if (q) {
                const hay = `${e.groupName} ${e.extraText} ${e.typeLabel} ${e.date} ${e.statusLabel}`.toLowerCase();
                if (!hay.includes(q)) return false;
            }
            return true;
        })
        .sort((a, b) => b.date.localeCompare(a.date));

    // Calculate status-based totals across the active scope
    const scopeCovers = entries.filter(e => e.kind === 'cover');
    const scopeAdditions = entries.filter(e => e.kind === 'addition');

    const covDone = scopeCovers.filter(c => c.statusKey === 'done');
    const covDoneAmt = covDone.reduce((acc, c) => acc + c.earnedAmount, 0);
    const covSingle = covDone.filter(c => c.typeCanonical === 'single').length;
    const covMerge = covDone.filter(c => c.typeCanonical === 'merge').length;

    const addTotalAmt = scopeAdditions.reduce((acc, a) => acc + a.earnedAmount, 0);
    const addSingle = scopeAdditions.filter(a => a.typeCanonical === 'single').length;
    const addMerge = scopeAdditions.filter(a => a.typeCanonical === 'merge').length;

    const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = String(v); };
    setTxt('pa-covers-total', formatEgp(covDoneAmt));
    setTxt('pa-covers-sub', `${covDone.length} paid (${covSingle} Single / ${covMerge} Merged)` + (scopeCovers.length > covDone.length ? ` • ${scopeCovers.length - covDone.length} pending` : ''));
    setTxt('pa-additions-total', formatEgp(addTotalAmt));
    setTxt('pa-additions-sub', `${scopeAdditions.length} groups (${addSingle} Single / ${addMerge} Merged)`);
    setTxt('pa-combined-total', formatEgp(covDoneAmt + addTotalAmt));
    setTxt('pa-combined-sub', targetMonth ? `For ${targetMonth}` : 'All Time');

    if (filtered.length === 0) {
        tbody.innerHTML = `<tr><td colspan="6" class="px-3 py-8 text-center text-on-surface-variant opacity-75">No matching cover sessions or group additions found.</td></tr>`;
        return;
    }

    tbody.innerHTML = filtered.map(e => {
        const catBadge = e.kind === 'cover'
            ? `<span class="px-2 py-0.5 rounded-full bg-violet-500/20 text-violet-300 border border-violet-500/30 text-[10px] font-bold whitespace-nowrap">Cover Session</span>`
            : `<span class="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/30 text-[10px] font-bold whitespace-nowrap">WA Group Added</span>`;

        const typeBadge = e.typeCanonical === 'merge'
            ? `<span class="px-2 py-0.5 rounded bg-violet-500/15 text-violet-300 border border-violet-500/30 text-[10px] font-mono whitespace-nowrap">Merged Groups</span>`
            : `<span class="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[10px] font-mono whitespace-nowrap">Single Group</span>`;

        let stBadge = `<span class="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 text-[10px] font-bold whitespace-nowrap">${escapeHtml(e.statusLabel)}</span>`;
        if (e.statusKey === 'pending' || e.statusKey === 'upcoming') {
            stBadge = `<span class="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[10px] font-bold whitespace-nowrap">${escapeHtml(e.statusLabel)}</span>`;
        } else if (e.statusKey === 'active') {
            stBadge = `<span class="px-2 py-0.5 rounded-full bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 text-[10px] font-bold whitespace-nowrap">${escapeHtml(e.statusLabel)}</span>`;
        }

        const amtHtml = (e.kind === 'cover' && e.statusKey !== 'done')
            ? `<span class="text-amber-300 font-mono">Pending (${e.rate} EGP)</span>`
            : `<span class="text-emerald-400 font-mono font-bold">+${formatEgp(e.earnedAmount)}</span>`;

        return `
            <tr class="hover:bg-surface-container/40 transition-colors">
                <td class="px-3 py-3">${catBadge}</td>
                <td class="px-3 py-3">
                    <div class="font-bold text-on-surface">${escapeHtml(e.groupName)}</div>
                    <div class="text-[10px] font-mono text-on-surface-variant">${escapeHtml(e.extraText)}</div>
                </td>
                <td class="px-3 py-3 font-mono whitespace-nowrap">
                    <div class="text-on-surface">${escapeHtml(e.date)}</div>
                    <div class="text-[10px] text-on-surface-variant">${escapeHtml(e.dayName)}</div>
                </td>
                <td class="px-3 py-3">${typeBadge}</td>
                <td class="px-3 py-3">${stBadge}</td>
                <td class="px-3 py-3 text-right whitespace-nowrap">${amtHtml}</td>
            </tr>`;
    }).join('');
}
window.renderPaymentActivityLog = renderPaymentActivityLog;

// ──────────────────────────────────────────────
// Modals & User Actions
// ──────────────────────────────────────────────
function openPaymentAddGroupModal() {
    const modal = document.getElementById('payment-add-group-modal');
    const dateEl = document.getElementById('pag-date');
    if (dateEl && !dateEl.value) dateEl.value = _paymentSummary?.cairoNow?.dateStr || '';
    if (modal) modal.classList.remove('hidden');
}
window.openPaymentAddGroupModal = openPaymentAddGroupModal;

function openPaymentAddCoverModal() {
    const modal = document.getElementById('payment-add-cover-modal');
    const dateEl = document.getElementById('pac-date');
    if (dateEl && !dateEl.value) dateEl.value = _paymentSummary?.cairoNow?.dateStr || '';
    if (modal) modal.classList.remove('hidden');
}
window.openPaymentAddCoverModal = openPaymentAddCoverModal;

function openPaymentCoveredByModal(groupKey, groupName, occurrenceDate, sessionNumber) {
    _paymentPendingCoverTarget = { groupKey, groupName, occurrenceDate, sessionNumber };
    const sumEl = document.getElementById('pcb-summary');
    const personEl = document.getElementById('pcb-person');
    if (sumEl) sumEl.textContent = `${groupName} — Session #${sessionNumber} (${occurrenceDate})`;
    if (personEl) personEl.value = '';
    const modal = document.getElementById('payment-covered-by-modal');
    if (modal) modal.classList.remove('hidden');
    if (personEl) personEl.focus();
}
window.openPaymentCoveredByModal = openPaymentCoveredByModal;

function closePaymentModals() {
    ['payment-add-group-modal', 'payment-add-cover-modal', 'payment-covered-by-modal'].forEach(id => {
        document.getElementById(id)?.classList.add('hidden');
    });
}
window.closePaymentModals = closePaymentModals;

async function submitPaymentAddGroup() {
    const name = document.getElementById('pag-name')?.value.trim() || '';
    const date = document.getElementById('pag-date')?.value.trim() || '';
    const type = document.getElementById('pag-type')?.value.trim() || 'Single';
    const time = document.getElementById('pag-time')?.value.trim() || '19:00 - 22:00';
    const btn = document.getElementById('btn-submit-pag');

    if (btn) btn.disabled = true;
    try {
        const data = await paymentSheetFetch('/api/payment/add-group', { name, date, type, time });
        _paymentSummary = data.summary;
        document.getElementById('pag-name').value = '';
        closePaymentModals();
        renderPaymentDashboard();
        showToast(`Group "${name}" added with addition bonus!`, 'success');
    } catch (err) {
        showToast(err.message, 'error');
    } finally {
        if (btn) btn.disabled = false;
    }
}
window.submitPaymentAddGroup = submitPaymentAddGroup;

async function submitPaymentAddCover() {
    const name = document.getElementById('pac-name')?.value.trim() || '';
    const cover = document.getElementById('pac-cover')?.value.trim() || '';
    const date = document.getElementById('pac-date')?.value.trim() || '';
    const type = document.getElementById('pac-type')?.value.trim() || 'Single';
    const btn = document.getElementById('btn-submit-pac');

    if (btn) btn.disabled = true;
    try {
        const data = await paymentSheetFetch('/api/payment/add-cover', { name, cover, date, type });
        _paymentSummary = data.summary;
        document.getElementById('pac-name').value = '';
        document.getElementById('pac-cover').value = '';
        closePaymentModals();
        renderPaymentDashboard();
        showToast(`Cover session for "${cover}" saved to Sheet!`, 'success');
    } catch (err) {
        showToast(err.message, 'error');
    } finally {
        if (btn) btn.disabled = false;
    }
}
window.submitPaymentAddCover = submitPaymentAddCover;

async function submitPaymentCoveredByOther() {
    if (!_paymentPendingCoverTarget) return;
    const coveredBy = document.getElementById('pcb-person')?.value.trim() || '';
    if (!coveredBy) {
        showToast('Please enter the name of who covered for you.', 'warning');
        return;
    }
    await markPaymentOccurrenceEvent(
        _paymentPendingCoverTarget.groupKey,
        _paymentPendingCoverTarget.groupName,
        _paymentPendingCoverTarget.occurrenceDate,
        'covered_by_other',
        coveredBy
    );
    _paymentPendingCoverTarget = null;
    closePaymentModals();
}
window.submitPaymentCoveredByOther = submitPaymentCoveredByOther;

async function markPaymentOccurrenceEvent(groupKey, groupName, occurrenceDate, eventType, coveredBy = '') {
    try {
        const data = await paymentSheetFetch('/api/payment/event', {
            groupKey,
            groupName,
            occurrenceDate,
            eventType,
            coveredBy
        });
        _paymentSummary = data.summary;
        renderPaymentDashboard();
        const msg = eventType === 'cancelled'
            ? 'Session cancelled and shifted to the following week.'
            : (eventType === 'covered_by_other' ? `Marked covered by ${coveredBy} (0 EGP).` : 'Session restored to normal.');
        showToast(msg, 'success');
    } catch (err) {
        showToast(err.message, 'error');
    }
}
window.markPaymentOccurrenceEvent = markPaymentOccurrenceEvent;

function buildPaymentPdfHtml(summary, selectedMonthKey, includeAllMonths = false, includePrintScript = false) {
    const months = summary?._normalizedMonths || summary?.months || [];
    const targetMonth = months.find(x => x.month === selectedMonthKey) || months[0];
    if (!targetMonth) return '';

    const isTargetFuture = targetMonth.monthKind === 'future';
    const isTargetCurrent = targetMonth.monthKind === 'current';
    const targetSingle = isTargetFuture
        ? (targetMonth.upcomingSingleCount || 0)
        : ((targetMonth.sessionsSingleCount || 0) + (targetMonth.coversSingleCount || 0));
    const targetMerge = isTargetFuture
        ? (targetMonth.upcomingMergeCount || 0)
        : ((targetMonth.sessionsMergeCount || 0) + (targetMonth.coversMergeCount || 0));
    const targetSessionCount = isTargetFuture ? (targetMonth.upcomingCount || 0) : (targetMonth.sessionsCount || 0);
    const targetSessionAmt = isTargetFuture ? (targetMonth.upcomingAmount || 0) : (targetMonth.sessionsAmount || 0);
    const targetTotal = isTargetFuture ? (targetMonth.projectedTotal || 0) : (targetMonth.grandTotal || 0);

    const sessionsRows = (targetMonth.sessionsList || []).map(s => `
        <tr>
            <td>${escapeHtml(s.date)} <small>(${escapeHtml(s.dayName)})</small></td>
            <td>${escapeHtml(s.groupName)} <small>(#${s.sessionNumber || '-'})</small></td>
            <td>${escapeHtml(s.typeLabel)}</td>
            <td>${escapeHtml(s.status)}</td>
            <td style="text-align:right">${formatEgp(s.status === 'done' ? s.amount : (s.expectedAmount || 0))}</td>
        </tr>`).join('') || `<tr><td colspan="5" style="text-align:center;color:#6b7280;">No own sessions recorded in this month.</td></tr>`;

    const coversRows = (targetMonth.coversList || []).map(c => `
        <tr>
            <td>${escapeHtml(c.date)} <small>(${escapeHtml(c.dayName)})</small></td>
            <td>${escapeHtml(c.groupName)}</td>
            <td>${escapeHtml(c.coveredFor || '-')}</td>
            <td>${escapeHtml(c.typeLabel)}</td>
            <td>${escapeHtml(c.status)}</td>
            <td style="text-align:right">${formatEgp(c.status === 'done' ? c.amount : (c.expectedAmount || 0))}</td>
        </tr>`).join('') || `<tr><td colspan="6" style="text-align:center;color:#6b7280;">No cover sessions recorded in this month.</td></tr>`;

    const additionsRows = (targetMonth.additionsList || []).map(a => `
        <tr>
            <td>${escapeHtml(a.date)}</td>
            <td>${escapeHtml(a.groupName)}</td>
            <td>${escapeHtml(a.typeLabel)}</td>
            <td>One-time WA Group Addition</td>
            <td style="text-align:right">${formatEgp(a.amount || 0)}</td>
        </tr>`).join('') || `<tr><td colspan="5" style="text-align:center;color:#6b7280;">No new WhatsApp groups added in this month.</td></tr>`;

    let allMonthsSectionHtml = '';
    if (includeAllMonths) {
        const sortedMonths = [...months].sort((a, b) => b.month.localeCompare(a.month));

        const allSessionsEarned = months.reduce((acc, m) => acc + (m.sessionsAmount || 0), 0);
        const allSessionsUpcoming = months.reduce((acc, m) => acc + (m.upcomingAmount || 0), 0);
        const allSessionsMoney = allSessionsEarned + allSessionsUpcoming;
        const allSessionsWorkedCnt = months.reduce((acc, m) => acc + (m.sessionsCount || 0), 0);
        const allSessionsUpcomingCnt = months.reduce((acc, m) => acc + (m.upcomingCount || 0), 0);

        const allCoversEarned = months.reduce((acc, m) => acc + (m.coversAmount || 0), 0);
        const allCoversUpcoming = months.reduce((acc, m) => acc + (m.coversUpcomingAmount || 0), 0);
        const allCoversMoney = allCoversEarned + allCoversUpcoming;
        const allCoversCnt = months.reduce((acc, m) => acc + (m.coversCount || 0), 0);

        const allAdditionsMoney = months.reduce((acc, m) => acc + (m.additionsAmount || 0), 0);
        const allAdditionsCnt = months.reduce((acc, m) => acc + (m.additionsCount || 0), 0);

        const allTimeEarned = months.reduce((acc, m) => acc + (m.grandTotal || 0), 0);
        const allExpectedRemaining = months.reduce((acc, m) => acc + (m.expectedRemaining || 0), 0);
        const currentRemaining = months.filter(m => m.monthKind === 'current').reduce((acc, m) => acc + (m.expectedRemaining || 0), 0);
        const futureTotal = months.filter(m => m.monthKind === 'future').reduce((acc, m) => acc + (m.projectedTotal || 0), 0);
        const combinedAllTotal = allTimeEarned + allExpectedRemaining;

        const allWorkedSingle = months.reduce((acc, m) => acc + (m.sessionsSingleCount || 0) + (m.coversSingleCount || 0), 0);
        const allWorkedMerge = months.reduce((acc, m) => acc + (m.sessionsMergeCount || 0) + (m.coversMergeCount || 0), 0);
        const allUpcomingSingle = months.reduce((acc, m) => acc + (m.upcomingSingleCount || 0), 0);
        const allUpcomingMerge = months.reduce((acc, m) => acc + (m.upcomingMergeCount || 0), 0);

        const monthRowsHtml = sortedMonths.map(m => {
            const isFuture = m.monthKind === 'future';
            const isCurrent = m.monthKind === 'current';
            const singleCnt = isFuture ? (m.upcomingSingleCount || 0) : ((m.sessionsSingleCount || 0) + (m.coversSingleCount || 0));
            const mergeCnt = isFuture ? (m.upcomingMergeCount || 0) : ((m.sessionsMergeCount || 0) + (m.coversMergeCount || 0));
            const rowStyle = m.month === targetMonth.month ? 'background:#ecfeff;' : '';
            const hasRemaining = !isFuture && (m.expectedRemaining || 0) > 0;
            const sessCell = isFuture
                ? `${m.upcomingCount || 0} scheduled<br><small>${formatEgp(m.upcomingAmount || 0)}</small>`
                : `${m.sessionsCount || 0} worked (${formatEgp(m.sessionsAmount || 0)})${(m.upcomingCount || 0) > 0 ? `<br><small>+${m.upcomingCount} upcoming (${formatEgp(m.upcomingAmount || 0)})</small>` : ''}`;
            const totalCell = isFuture
                ? `<strong>${formatEgp(m.projectedTotal || 0)}</strong><br><small>Expected</small>`
                : (hasRemaining && isCurrent
                    ? `<strong>${formatEgp(m.grandTotal || 0)}</strong><br><small>Full Mo: ${formatEgp(m.projectedTotal || 0)}</small>`
                    : `<strong>${formatEgp(m.grandTotal || 0)}</strong>`);
            return `
                <tr style="${rowStyle}">
                    <td><strong>${escapeHtml(m.label)}</strong> <small>(${escapeHtml((m.monthKind || '').toUpperCase())})</small></td>
                    <td>${sessCell}</td>
                    <td>${m.coversCount || 0} (${formatEgp(m.coversAmount || 0)})</td>
                    <td>${m.additionsCount || 0} (${formatEgp(m.additionsAmount || 0)})</td>
                    <td><strong>${singleCnt} Single Group</strong> / <strong>${mergeCnt} Merged Groups</strong></td>
                    <td style="text-align:right">${totalCell}</td>
                </tr>`;
        }).join('');

        allMonthsSectionHtml = `
            <div class="divider"></div>
            <h2>All Months Money Summary &amp; Forecast</h2>
            <div class="kpis kpis-3">
                <div class="kpi"><div class="lbl">Own Sessions Money (Total)</div><div class="val">${formatEgp(allSessionsMoney)}</div><div class="ksub">Earned: ${formatEgp(allSessionsEarned)} (${allSessionsWorkedCnt}) &bull; Upcoming: ${formatEgp(allSessionsUpcoming)} (${allSessionsUpcomingCnt})</div></div>
                <div class="kpi"><div class="lbl">Cover Sessions Money (Total)</div><div class="val">${formatEgp(allCoversMoney)}</div><div class="ksub">${allCoversCnt} worked (${formatEgp(allCoversEarned)})${allCoversUpcoming > 0 ? ` &bull; Pending: ${formatEgp(allCoversUpcoming)}` : ''}</div></div>
                <div class="kpi"><div class="lbl">WhatsApp Group Additions</div><div class="val">${formatEgp(allAdditionsMoney)}</div><div class="ksub">${allAdditionsCnt} groups &times; 200 EGP flat bonus</div></div>
                <div class="kpi"><div class="lbl">All-Time Earned (Paid So Far)</div><div class="val">${formatEgp(allTimeEarned)}</div><div class="ksub">Sessions + Covers + WA Additions earned</div></div>
                <div class="kpi"><div class="lbl">Upcoming &amp; Remaining To Receive</div><div class="val" style="color:#b45309;">${formatEgp(allExpectedRemaining)}</div><div class="ksub">Current left: ${formatEgp(currentRemaining)} &bull; Future months: ${formatEgp(futureTotal)}</div></div>
                <div class="kpi" style="background:#ecfdf5;border-color:#10b981;"><div class="lbl" style="color:#065f46;">Grand Total (Everything Combined)</div><div class="val">${formatEgp(combinedAllTotal)}</div><div class="ksub">${allWorkedSingle + allUpcomingSingle} Single / ${allWorkedMerge + allUpcomingMerge} Merged (${allAdditionsCnt} WA)</div></div>
            </div>
            <table>
                <thead>
                    <tr><th>Month</th><th>Own Sessions</th><th>Covers</th><th>WA Additions</th><th>Type Counts</th><th style="text-align:right">Month Total</th></tr>
                </thead>
                <tbody>${monthRowsHtml}</tbody>
                <tfoot>
                    <tr style="background:#f3f4f6;font-weight:bold;border-top:2px solid #9ca3af;">
                        <td>GRAND TOTAL (ALL MONTHS)</td>
                        <td>${allSessionsWorkedCnt} worked${allSessionsUpcomingCnt > 0 ? ` + ${allSessionsUpcomingCnt} upcoming` : ''}<br><small>${formatEgp(allSessionsMoney)}</small></td>
                        <td>${allCoversCnt}<br><small>${formatEgp(allCoversMoney)}</small></td>
                        <td>${allAdditionsCnt} groups<br><small>${formatEgp(allAdditionsMoney)}</small></td>
                        <td>${allWorkedSingle + allUpcomingSingle} Single / ${allWorkedMerge + allUpcomingMerge} Merged</td>
                        <td style="text-align:right;color:#047857;">Earned: ${formatEgp(allTimeEarned)}<br><small>Total w/ Upcoming: ${formatEgp(combinedAllTotal)}</small></td>
                    </tr>
                </tfoot>
            </table>`;
    }

    const printTag = includePrintScript
        ? '<script>window.onload = function(){ setTimeout(function(){ window.print(); }, 250); };</script>'
        : '';

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<title>Payment Report - ${escapeHtml(targetMonth.label)}</title>
<style>
  body { font-family: Arial, Helvetica, sans-serif; color: #111827; padding: 12px; line-height: 1.45; }
  h1 { margin: 0 0 4px 0; font-size: 20px; }
  h2 { margin: 18px 0 10px 0; font-size: 16px; color: #0f172a; }
  h3 { margin: 14px 0 6px 0; font-size: 13px; color: #1e293b; }
  .sub { color: #4b5563; font-size: 12px; margin-bottom: 16px; }
  .kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-bottom: 18px; }
  .kpis-3 { grid-template-columns: repeat(3, 1fr); }
  .kpi { border: 1px solid #d1d5db; border-radius: 8px; padding: 10px; background: #f9fafb; }
  .kpi .lbl { font-size: 10px; text-transform: uppercase; color: #6b7280; font-weight: bold; }
  .kpi .val { font-size: 15px; font-weight: bold; margin-top: 4px; color: #047857; }
  .kpi .ksub { font-size: 10px; color: #4b5563; margin-top: 3px; }
  table { width: 100%; border-collapse: collapse; font-size: 11px; margin-bottom: 16px; page-break-inside: auto; }
  tr { page-break-inside: avoid; }
  th, td { border: 1px solid #e5e7eb; padding: 7px 8px; text-align: left; }
  th { background: #f3f4f6; font-size: 10px; text-transform: uppercase; }
  small { color: #6b7280; font-weight: normal; }
  .divider { border-top: 2px dashed #cbd5e1; margin: 22px 0 10px 0; }
  @media print { body { padding: 0; } }
</style>
</head>
<body>
  <h1>Payment Report — ${escapeHtml(targetMonth.label)}</h1>
  <div class="sub">Generated: ${escapeHtml(summary.cairoNow?.dateStr || '')} ${escapeHtml(summary.cairoNow?.timeStr || '')} Cairo Time • Scope: ${escapeHtml(targetMonth.label)}${includeAllMonths ? ' + All Months Total' : ''} • Sheet: ${escapeHtml(summary.mainTabTitle || 'Sheet')}</div>
  <div class="kpis">
    <div class="kpi"><div class="lbl">Own Sessions (${isTargetFuture ? 'Scheduled' : 'Worked'})</div><div class="val">${targetSessionCount} (${formatEgp(targetSessionAmt)})</div><div class="ksub">${targetSingle} Single / ${targetMerge} Merged${!isTargetFuture && (targetMonth.upcomingCount || 0) > 0 ? ` &bull; +${targetMonth.upcomingCount} left (${formatEgp(targetMonth.upcomingAmount || 0)})` : ''}</div></div>
    <div class="kpi"><div class="lbl">Cover Sessions</div><div class="val">${targetMonth.coversCount || 0} (${formatEgp(targetMonth.coversAmount || 0)})</div><div class="ksub">${targetMonth.coversSingleCount || 0} Single / ${targetMonth.coversMergeCount || 0} Merged</div></div>
    <div class="kpi"><div class="lbl">WA Group Additions</div><div class="val">${targetMonth.additionsCount || 0} (${formatEgp(targetMonth.additionsAmount || 0)})</div><div class="ksub">200 EGP flat per new own group</div></div>
    <div class="kpi" style="background:#ecfdf5;border-color:#10b981;"><div class="lbl" style="color:#065f46;">${isTargetFuture ? 'Expected Month Total' : 'Selected Month Total'}</div><div class="val">${formatEgp(targetTotal)}</div><div class="ksub">${isTargetCurrent && (targetMonth.expectedRemaining || 0) > 0 ? `Full Month Projected: ${formatEgp(targetMonth.projectedTotal || 0)}` : 'Sessions + Covers + WA Additions'}</div></div>
  </div>
  <h3>Own Sessions — ${escapeHtml(targetMonth.label)}</h3>
  <table>
    <thead>
      <tr><th>Date</th><th>Group Name</th><th>Type</th><th>Status</th><th style="text-align:right">Amount</th></tr>
    </thead>
    <tbody>${sessionsRows}</tbody>
  </table>
  <h3>Cover Sessions — ${escapeHtml(targetMonth.label)}</h3>
  <table>
    <thead>
      <tr><th>Date</th><th>Group Name</th><th>Covered For</th><th>Type</th><th>Status</th><th style="text-align:right">Amount</th></tr>
    </thead>
    <tbody>${coversRows}</tbody>
  </table>
  <h3>WhatsApp Group Additions — ${escapeHtml(targetMonth.label)}</h3>
  <table>
    <thead>
      <tr><th>Session #1 Date</th><th>Group Name</th><th>Type</th><th>Bonus Rule</th><th style="text-align:right">Amount</th></tr>
    </thead>
    <tbody>${additionsRows}</tbody>
  </table>
  ${allMonthsSectionHtml}
  ${printTag}
</body>
</html>`;
}

async function exportPaymentPdf(includeAllOverride) {
    if (!_paymentSummary) {
        showToast('Connect your Sheet first before exporting PDF.', 'warning');
        return;
    }

    const checkbox = document.getElementById('payment-pdf-include-all-months');
    const includeAllMonths = typeof includeAllOverride === 'boolean'
        ? includeAllOverride
        : Boolean(checkbox?.checked);

    const months = _paymentSummary._normalizedMonths || _paymentSummary.months || [];
    const targetMonth = months.find(x => x.month === _paymentSelectedMonth) || months[0];
    if (!targetMonth) {
        showToast('No month data available to export.', 'warning');
        return;
    }

    const filename = `Payment_Report_${targetMonth.month}${includeAllMonths ? '_With_All_Months' : ''}.pdf`;
    const htmlDoc = buildPaymentPdfHtml(_paymentSummary, targetMonth.month, includeAllMonths, false);

    try {
        showToast(`Preparing ${filename}...`, 'info');
        const res = await fetch('/api/payment/pdf', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ html: htmlDoc, filename })
        });

        const contentType = res.headers.get('content-type') || '';
        if (res.ok && contentType.includes('application/pdf')) {
            const blob = await res.blob();
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1500);
            showToast(`Downloaded ${filename}`, 'success');
            return;
        }
    } catch (err) {
        console.warn('[Payment PDF Download Fallback]', err.message);
    }

    // Fallback to print dialog if backend PDF route is unreachable / server needs restart
    const printHtml = buildPaymentPdfHtml(_paymentSummary, targetMonth.month, includeAllMonths, true);
    const win = window.open('', '_blank', 'width=960,height=720');
    if (!win) {
        showToast('Please restart the server (npm start) for direct PDF download, or allow popups.', 'warning');
        return;
    }
    win.document.open();
    win.document.write(printHtml);
    win.document.close();
}
window.exportPaymentPdf = exportPaymentPdf;

// Listen ONLY for anonymous sheetHash invalidation pings matching this browser's connected sheet
socket.on('payment-sheet-ping', (payload) => {
    const session = getSavedPaymentSession();
    if (!session.sheetUrl || !session.sheetHash) return;
    if (payload && payload.sheetHash === session.sheetHash) {
        refreshPaymentDashboard(true);
    }
});
