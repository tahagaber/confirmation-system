// Format: Full Name (GroupName)
// ==========================================
function exportGoogleContactsVCF(filterType = 'all') {
    const records = (slicedBatchRecords && slicedBatchRecords.length > 0) ? slicedBatchRecords : (allLoadedRecords || []);
    if (!records || records.length === 0) {
        showToast('No contacts loaded to export to Google Contacts.', 'warning');
        return;
    }

    const groupName = getActiveGroupName();
    let targets = records;
    if (filterType === 'absent') {
        targets = records.filter(r => r.sheetStatus === 'Absent');
    }

    if (targets.length === 0) {
        showToast('No contacts match the export filter.', 'warning');
        return;
    }

    // Build RFC 2426 vCard 3.0 content
    let vcfContent = '';
    targets.forEach(c => {
        const rawName = (c.name || 'Customer').trim();
        // Exact format requested: "Full Name (GroupName)"
        const formattedName = `${rawName} (${groupName})`;
        let phone = String(c.phone || '').replace(/\D/g, '');
        if (!phone) return;

        // Normalize to international format (+20 for Egypt)
        let intlPhone = phone;
        if (phone.startsWith('01') && phone.length === 11) {
            intlPhone = '20' + phone.slice(1);
        } else if (phone.startsWith('1') && phone.length === 10) {
            intlPhone = '20' + phone;
        }

        vcfContent += `BEGIN:VCARD\r\n`;
        vcfContent += `VERSION:3.0\r\n`;
        vcfContent += `FN:${formattedName}\r\n`;
        vcfContent += `N:${rawName};;;;\r\n`;
        vcfContent += `TEL;TYPE=CELL,VOICE:+${intlPhone}\r\n`;
        vcfContent += `CATEGORIES:${groupName}\r\n`;
        vcfContent += `NOTE:System Taha | Group: ${groupName} | Status: ${c.sheetStatus || 'Active'}\r\n`;
        vcfContent += `END:VCARD\r\n`;
    });

    const blob = new Blob([vcfContent], { type: 'text/vcard;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const safeGroupName = groupName.replace(/[^a-zA-Z0-9_-]/g, '_');
    a.download = `${safeGroupName}_Google_Contacts.vcf`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    addLog(`✅ Exported ${targets.length} contacts formatted as "Name (${groupName})" for Google Contacts (.vcf)`, 'success');
    showToast(`Saved ${targets.length} contacts as "Name (${groupName})"! Click the downloaded .vcf file to import into Google Contacts.`, 'success');
}
window.exportGoogleContactsVCF = exportGoogleContactsVCF;

// API Call to Sync Status & Comment to Google Sheets
async function syncRowToSheet(sheetRowIndex) {
    const target = slicedBatchRecords.find(r => r.sheetRowIndex === sheetRowIndex);
    if (!target) return;

    if (!currentSpreadsheetId) {
        addLog(`[Local Sync] Row #${sheetRowIndex} updated: Status="${target.sheetStatus}", Comment="${target.comment}"`, 'system');
        return;
    }

    addLog(`Syncing Row #${sheetRowIndex} to Google Sheet...`, 'system');
    try {
        const response = await fetch(`${socketServerUrl}/api/update-sheet-record`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                spreadsheetId: currentSpreadsheetId,
                sheetRowIndex: target.sheetRowIndex,
                status: target.sheetStatus || target.status,
                comment: target.comment || ''
            })
        });

        const data = await response.json();
        if (data.success) {
            addLog(`Row #${sheetRowIndex} synced to Google Sheet successfully!`, 'success');
        } else {
            addLog(`Sheet Sync Warning: ${data.error || 'Check permissions'}`, 'warning');
        }
    } catch (err) {
        console.error('Sync error:', err);
        addLog(`Sheet Sync Error: ${err.message}`, 'error');
    }
}

// Format numbers (e.g. 128400 -> 128.4k)
function formatMetricNumber(num) {
    if (num >= 1000000) return (num / 1000000).toFixed(1) + 'm';
    if (num >= 1000) return (num / 1000).toFixed(1) + 'k';
    return num.toString();
}

// Update KPI Stats dynamically on Dashboard Page
function updateKPIStats() {
    const dataset = getFilteredDataset();
    const total = dataset.length;
    const sent = dataset.filter(r => r.status.includes('Sent')).length;
    const failed = dataset.filter(r => r.status.includes('Failed') || r.status.includes('No WhatsApp') || r.status.includes('Invalid')).length;
    const skipped = dataset.filter(r => r.status.includes('Skipped')).length;
    const attending = dataset.filter(r => r.sheetStatus === 'Attending').length;

    // Top Metric 1: Total Delivered
    const dashTotalDelivered = document.getElementById('dash-total-delivered');
    const dashDeliveredSub = document.getElementById('dash-delivered-sub');
    if (dashTotalDelivered) dashTotalDelivered.textContent = total > 0 ? formatMetricNumber(sent) : "0";
    if (dashDeliveredSub) {
        const pct = total > 0 ? ((sent / total) * 100).toFixed(1) : "0.0";
        dashDeliveredSub.textContent = `+${pct}% of batch delivered`;
    }

    // Top Metric 2: Avg. Response Rate (% Attending)
    const dashResponseRate = document.getElementById('dash-response-rate');
    const dashResponseSub = document.getElementById('dash-response-sub');
    const responsePct = sent > 0 ? ((attending / sent) * 100).toFixed(1) : (total > 0 ? ((attending / total) * 100).toFixed(1) : "0.0");
    if (dashResponseRate) dashResponseRate.textContent = `${responsePct}%`;
    if (dashResponseSub) dashResponseSub.textContent = `${attending} Confirmed Attending`;

    // Top Metric 3: Active Opt-Outs / Failed Rate
    const dashOptoutsRate = document.getElementById('dash-optouts-rate');
    const dashOptoutsSub = document.getElementById('dash-optouts-sub');
    const failedPct = total > 0 ? ((failed / total) * 100).toFixed(1) : "0.0";
    if (dashOptoutsRate) dashOptoutsRate.textContent = `${failedPct}%`;
    if (dashOptoutsSub) dashOptoutsSub.textContent = `${failed} Issues / Invalid Numbers`;

    // Top Metric 4: Campaign ROI / Progress
    const dashCampaignEfficiency = document.getElementById('dash-campaign-efficiency');
    const dashEfficiencySub = document.getElementById('dash-efficiency-sub');
    const processed = sent + failed + skipped;
    const progressPct = total > 0 ? Math.round((processed / total) * 100) : 0;
    if (dashCampaignEfficiency) dashCampaignEfficiency.textContent = `${progressPct}%`;
    if (dashEfficiencySub) dashEfficiencySub.textContent = `${processed} / ${total} Records Processed`;

    // Donut Chart Updates
    const donutCenter = document.getElementById('donut-center-pct');
    const donutSent = document.getElementById('donut-sent');
    const donutFailed = document.getElementById('donut-failed');
    const donutSkipped = document.getElementById('donut-skipped');
    const donutSubLabel = document.getElementById('donut-sub-label');
    const donutSubBadge = document.getElementById('donut-sub-badge');

    const deliveryRatePct = total > 0 ? Math.round((sent / total) * 100) : 0;

    if (donutCenter) donutCenter.textContent = `${deliveryRatePct}%`;
    if (donutSubLabel) donutSubLabel.textContent = `Outcome of ${total} contacts`;
    if (donutSubBadge) {
        if (total > 0 && sent === total) {
            donutSubBadge.textContent = '100% SENT';
            donutSubBadge.className = 'text-[10px] font-bold text-emerald-400 bg-emerald-400/10 px-2.5 py-0.5 rounded-full uppercase tracking-wider mt-0.5';
        } else if (deliveryRatePct > 0) {
            donutSubBadge.textContent = `${deliveryRatePct}% DELIVERED`;
            donutSubBadge.className = 'text-[10px] font-bold text-cyan-400 bg-cyan-400/10 px-2.5 py-0.5 rounded-full uppercase tracking-wider mt-0.5';
        } else {
            donutSubBadge.textContent = '0% COMPLETED';
            donutSubBadge.className = 'text-[10px] font-bold text-on-surface-variant bg-surface-container-highest px-2.5 py-0.5 rounded-full uppercase tracking-wider mt-0.5';
        }
    }

    if (donutSent && total > 0) {
        const sentDash = Math.round((sent / total) * 251);
        donutSent.setAttribute('stroke-dasharray', `${sentDash} 251`);
    }

    if (donutFailed && total > 0) {
        const failedDash = Math.round((failed / total) * 251);
        const offset = -Math.round((sent / total) * 251);
        donutFailed.setAttribute('stroke-dasharray', `${failedDash} 251`);
        donutFailed.setAttribute('stroke-dashoffset', offset);
    }

    if (donutSkipped && total > 0) {
        const skippedDash = Math.round((skipped / total) * 251);
        const offset = -Math.round(((sent + failed) / total) * 251);
        donutSkipped.setAttribute('stroke-dasharray', `${skippedDash} 251`);
        donutSkipped.setAttribute('stroke-dashoffset', offset);
    }

    const legSent = document.getElementById('legend-sent');
    const legFailed = document.getElementById('legend-failed');
    const legSkipped = document.getElementById('legend-skipped');

    if (legSent) legSent.textContent = sent;
    if (legFailed) legFailed.textContent = failed;
    if (legSkipped) legSkipped.textContent = skipped;

    // Dynamic Campaigns List (real data only)
    const campaignsList = document.getElementById('campaigns-list');
    if (campaignsList && total > 0) {
        const deliveryPct = total > 0 ? ((sent / total) * 100).toFixed(0) : 0;
        const failPct = total > 0 ? ((failed / total) * 100).toFixed(0) : 0;
        const campName = currentSpreadsheetId ? `Sheet Campaign (${currentSpreadsheetId.slice(0, 10)}...)` : 'Current Batch Campaign';
        campaignsList.innerHTML = `
            <div class="flex items-center gap-4 p-4 rounded-lg bg-surface-container-highest/50 border border-outline-variant/10">
                <div class="w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center text-primary font-bold">1</div>
                <div class="flex-1">
                    <p class="text-xs font-semibold text-on-surface">${campName}</p>
                    <div class="w-full bg-surface-container h-1.5 mt-2 rounded-full overflow-hidden">
                        <div class="bg-primary h-full transition-all duration-500" style="width: ${deliveryPct}%;"></div>
                    </div>
                </div>
                <div class="text-right">
                    <p class="text-lg font-bold text-on-surface">${deliveryPct}%</p>
                    <p class="text-[10px] text-on-surface-variant uppercase">Delivery Rate</p>
                </div>
            </div>
            ${sent > 0 ? `<div class="flex items-center gap-4 p-4 rounded-lg hover:bg-surface-container-highest/30 transition-colors">
                <div class="w-10 h-10 rounded-full bg-outline-variant/20 flex items-center justify-center text-on-surface-variant font-bold">2</div>
                <div class="flex-1">
                    <p class="text-xs font-semibold text-on-surface">Response Confirmations</p>
                    <div class="w-full bg-surface-container h-1.5 mt-2 rounded-full overflow-hidden">
                        <div class="bg-primary h-full opacity-70" style="width: ${responsePct}%;"></div>
                    </div>
                </div>
                <div class="text-right">
                    <p class="text-lg font-bold text-on-surface">${responsePct}%</p>
                    <p class="text-[10px] text-on-surface-variant uppercase">Response Rate</p>
                </div>
            </div>` : ''}
        `;
    } else if (campaignsList && total === 0) {
        campaignsList.innerHTML = `<div class="flex flex-col items-center justify-center py-8 gap-2 opacity-40">
            <span class="material-symbols-outlined text-3xl text-on-surface-variant">campaign</span>
            <span class="text-xs text-on-surface-variant font-semibold">No campaign data yet</span>
            <span class="text-[10px] text-on-surface-variant">Import contacts and start sending</span>
        </div>`;
    }

}

// Build Smooth Bezier Curve Path matching reference design
function buildBezierPath(points) {
    if (!points || points.length === 0) return '';
    if (points.length === 1) {
        return `M 20,220 C 200,160 600,240 780,180`;
    }

    let d = `M ${points[0].x},${points[0].y}`;
    for (let i = 0; i < points.length - 1; i++) {
        const curr = points[i];
        const next = points[i + 1];
        const dx = next.x - curr.x;

        const cp1x = curr.x + dx * 0.45;
        const cp1y = curr.y;
        const cp2x = curr.x + dx * 0.55;
        const cp2y = next.y;

        d += ` C ${cp1x},${cp1y} ${cp2x},${cp2y} ${next.x},${next.y}`;
    }
    return d;
}

// Update Real-time Delivery Curve SVG & Hourly Bar Chart
function updateChartsRealtime() {
    const hasLiveHistory = dispatchHistory.length > 0;
    const hasBatchRecords = slicedBatchRecords && slicedBatchRecords.length > 0;
    const hasData = hasLiveHistory || hasBatchRecords;

    // 1. Peak Messaging Hours Bar Chart
    const barContainer = document.getElementById('bar-chart-container');
    if (barContainer) {
        if (!hasData) {
            barContainer.innerHTML = `<div class="chart-empty-state w-full"><span class="material-symbols-outlined text-4xl text-on-surface-variant">bar_chart</span><span class="text-xs text-on-surface-variant font-semibold">No hourly data</span><span class="text-[10px] text-on-surface-variant">Bars populate as messages are dispatched</span></div>`;
        } else {
            const hourBuckets = { '08a': 0, '10a': 0, '12p': 0, '02p': 0, '04p': 0, '06p': 0, '08p': 0, '10p': 0 };
            
            if (hasLiveHistory) {
                dispatchHistory.forEach(item => {
                    const hr = item.hour;
                    if (hr >= 7 && hr <= 8) hourBuckets['08a']++;
                    else if (hr >= 9 && hr <= 10) hourBuckets['10a']++;
                    else if (hr >= 11 && hr <= 12) hourBuckets['12p']++;
                    else if (hr >= 13 && hr <= 14) hourBuckets['02p']++;
                    else if (hr >= 15 && hr <= 16) hourBuckets['04p']++;
                    else if (hr >= 17 && hr <= 18) hourBuckets['06p']++;
                    else if (hr >= 19 && hr <= 20) hourBuckets['08p']++;
                    else if (hr >= 21 && hr <= 22) hourBuckets['10p']++;
                });
            } else {
                const sentCount = slicedBatchRecords.filter(r => r.status.includes('Sent')).length;
                const totalCount = slicedBatchRecords.length;
                const currentHour = new Date().getHours();
                const currentSlot = currentHour <= 9 ? '08a' : currentHour <= 11 ? '10a' : currentHour <= 13 ? '12p' : currentHour <= 15 ? '02p' : currentHour <= 17 ? '04p' : currentHour <= 19 ? '06p' : currentHour <= 21 ? '08p' : '10p';
                hourBuckets[currentSlot] = sentCount > 0 ? sentCount : Math.max(1, Math.round(totalCount * 0.3));
            }

            const maxVal = Math.max(...Object.values(hourBuckets), 1);
            const peakSlot = Object.entries(hourBuckets).sort((a,b) => b[1] - a[1])[0][0];
            const slots = ['08a', '10a', '12p', '02p', '04p', '06p', '08p', '10p'];
            
            barContainer.innerHTML = slots.map(slot => {
                const count = hourBuckets[slot];
                const pct = count > 0 ? Math.max(Math.round((count / maxVal) * 100), 14) : 6;
                const isPeak = slot === peakSlot && count > 0;
                
                const barBg = isPeak
                    ? 'bg-gradient-to-t from-emerald-500 via-teal-400 to-cyan-300 shadow-[0_0_15px_rgba(78,222,163,0.35)]'
                    : (count > 0 ? 'bg-gradient-to-t from-blue-600 via-indigo-500 to-cyan-400 group-hover:brightness-125' : 'bg-surface-container-highest/30');

                return `
                    <div class="flex-1 flex flex-col items-center group cursor-pointer h-full justify-end" title="${slot}: ${count} messages">
                        ${count > 0 ? `<span class="text-[10px] font-mono font-bold ${isPeak ? 'text-emerald-400 scale-110' : 'text-on-surface-variant/80'} transition-transform mb-1">${count}</span>` : ''}
                        <div class="w-full ${barBg} rounded-t-xl transition-all duration-700 ease-out group-hover:scale-105" style="height: ${pct}%;"></div>
                        <span class="mt-2 text-[10px] font-bold ${isPeak ? 'text-emerald-400 uppercase tracking-wider' : 'text-on-surface-variant/70'}">${slot}</span>
                    </div>
                `;
            }).join('');
        }
    }

    // 2. Message Delivery Trends SVG Curve
    const trendEmpty = document.getElementById('trend-empty-state');
    const trendReal = document.getElementById('trend-chart-real');
    const linePath = document.getElementById('trend-curve-line');
    const areaPath = document.getElementById('trend-curve-area');
    const trendDots = document.getElementById('trend-dots');
    const trendXLabels = document.getElementById('trend-x-labels');

    if (!hasData) {
        if (trendEmpty) trendEmpty.style.display = 'flex';
        if (trendReal) trendReal.style.display = 'none';
    } else {
        if (trendEmpty) trendEmpty.style.display = 'none';
        if (trendReal) trendReal.style.display = 'block';

        let points = [];
        if (hasLiveHistory) {
            const buckets = {};
            dispatchHistory.forEach(h => {
                const d = new Date(h.timestamp);
                const key = `${d.getHours()}:${String(d.getMinutes()).padStart(2,'0')}`;
                if (!buckets[key]) buckets[key] = 0;
                buckets[key]++;
            });
            const keys = Object.keys(buckets).sort();
            const maxBucket = Math.max(...Object.values(buckets), 1);
            points = keys.map((k, i) => {
                const x = keys.length === 1 ? 400 : Math.round((i / (keys.length - 1)) * 760) + 20;
                const y = 220 - Math.round((buckets[k] / maxBucket) * 170);
                return { x, y, label: k, count: buckets[k] };
            });
        } else {
            const days = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];
            const heightRatios = [0.25, 0.20, 0.45, 0.78, 0.50, 0.22, 0.85]; // Matches exact wave shape in reference image
            const sentTotal = slicedBatchRecords.filter(r => r.status.includes('Sent')).length;

            points = days.map((day, i) => {
                const x = Math.round((i / (days.length - 1)) * 760) + 20;
                const ratio = heightRatios[i];
                const y = 230 - Math.round(ratio * 165);
                const count = Math.round(sentTotal * ratio) || Math.round(ratio * 12);
                return { x, y, label: day, count, isHighlighted: (i === 1 || i === 3 || i === 6) };
            });
        }

        if (linePath && areaPath && points.length > 0) {
            const lineD = buildBezierPath(points);
            const lastPt = points[points.length - 1];
            const firstPt = points[0];
            const areaD = `${lineD} L ${lastPt.x},250 L ${firstPt.x},250 Z`;

            linePath.setAttribute('d', lineD);
            areaPath.setAttribute('d', areaD);
        }

        if (trendDots) {
            trendDots.innerHTML = points.map((p, i) => {
                const isLast = i === points.length - 1;
                const showNode = p.isHighlighted || isLast;
                if (!showNode) return '';
                return `
                    <g class="group cursor-pointer">
                        <circle cx="${p.x}" cy="${p.y}" r="8" fill="#4edea3" opacity="0.2" />
                        <circle cx="${p.x}" cy="${p.y}" r="4.5" fill="#0e1511" stroke="#4edea3" stroke-width="2.5" />
                        <circle cx="${p.x}" cy="${p.y}" r="1.8" fill="#ffffff" />
                        <title>${p.label}: ${p.count} messages</title>
                    </g>
                `;
            }).join('');
        }

        if (trendXLabels) {
            trendXLabels.innerHTML = points.map(p => `<span class="font-mono text-on-surface-variant font-bold text-[10px] tracking-wider">${p.label}</span>`).join('');
        }
    }

    // 3. Update live dispatch overlay stats
    updateLiveDispatchOverlay();
}

function updateStartButtonState() {
    if (!btnStart) return;
    if (isWhatsappConnected) {
        if (slicedBatchRecords.length > 0 || (spreadsheetIdInput && spreadsheetIdInput.value.trim().length > 0)) {
            btnStart.disabled = false;
            return;
        }
    }
    btnStart.disabled = true;
}

// Prompt user to edit group/campaign name on the dashboard badge
function promptEditGroupName() {
    const input = document.getElementById('dash-group-name-input');
    if (input) {
        input.focus();
        input.select();
        showToast('Type the group name in the input and press Enter or the check button to activate.', 'info');
        return;
    }
    const current = getActiveGroupName();
    const newName = prompt('Enter Group / Campaign Name for this batch:', current);
    if (newName && newName.trim()) {
        setActiveGroupName(newName.trim(), true, true);
    }
}

// ==========================================
// Group Delivery Audit & Diagnostics
// ==========================================
let currentAuditFilter = 'all'; // 'all' | 'issues' | 'delivered'

function filterAuditIssues(filterType, btn) {
    currentAuditFilter = filterType;
    document.querySelectorAll('.audit-tab-btn').forEach(b => {
        b.classList.remove('active', 'bg-primary', 'text-on-primary');
        if (b.classList.contains('text-rose-300')) {
            b.className = 'audit-tab-btn px-3.5 py-1.5 rounded-xl text-xs font-semibold text-rose-300 hover:bg-rose-500/10 border border-rose-500/30 transition-all flex items-center gap-1.5';
        } else if (b.classList.contains('text-emerald-300')) {
            b.className = 'audit-tab-btn px-3.5 py-1.5 rounded-xl text-xs font-semibold text-emerald-300 hover:bg-emerald-500/10 border border-emerald-500/30 transition-all';
        } else {
            b.className = 'audit-tab-btn px-3.5 py-1.5 rounded-xl text-xs font-semibold text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high border border-outline-variant/30 transition-all';
        }
    });

    if (btn) {
        btn.classList.add('active', 'bg-primary', 'text-on-primary');
        btn.classList.remove('text-rose-300', 'text-emerald-300', 'text-on-surface-variant');
    }

    renderAuditDiagnosticsTable();
}

function renderAuditDiagnosticsTable() {
    const tbody = document.getElementById('dash-audit-table-body');
    if (!tbody) return;

    const records = (slicedBatchRecords && slicedBatchRecords.length > 0) ? slicedBatchRecords : allLoadedRecords;
    const fallbackGroup = getActiveGroupName();

    const auditBadge = document.getElementById('dash-audit-group-badge');
    const activeGroup = (records && records[0] && records[0].groupName) ? records[0].groupName : fallbackGroup;
    if (auditBadge) auditBadge.textContent = activeGroup;

    const isIssue = (r) => {
        const s = r.status || '';
        return s.includes('Failed') || s.includes('Invalid') || s.includes('Skipped') || s.includes('No WhatsApp') || r.sheetStatus === 'Issue';
    };

    const isDelivered = (r) => {
        const s = r.status || '';
        return s === 'Sent' || s === 'Delivered';
    };

    const issuesCountEl = document.getElementById('dash-audit-issues-count');
    const totalIssues = (records || []).filter(isIssue).length;
    if (issuesCountEl) issuesCountEl.textContent = totalIssues;

    if (!records || records.length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="7" class="px-6 py-10 text-center text-on-surface-variant font-medium">
                    <div class="flex flex-col items-center justify-center gap-2">
                        <span class="material-symbols-outlined text-3xl opacity-40">inventory_2</span>
                        <span>No contacts loaded yet. Import contacts to start tracking group delivery and diagnosis.</span>
                    </div>
                </td>
            </tr>
        `;
        return;
    }

    let filteredRecords = records;
    if (currentAuditFilter === 'issues') {
        filteredRecords = records.filter(isIssue);
    } else if (currentAuditFilter === 'delivered') {
        filteredRecords = records.filter(isDelivered);
    }

    if (filteredRecords.length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="7" class="px-6 py-10 text-center text-on-surface-variant font-medium">
                    <div class="flex flex-col items-center justify-center gap-2">
                        <span class="material-symbols-outlined text-3xl text-emerald-400 opacity-80">check_circle</span>
                        <span>No records match filter: <strong class="text-on-surface capitalize">${currentAuditFilter}</strong></span>
                    </div>
                </td>
            </tr>
        `;
        return;
    }

    const templateColors = [
        { bg: 'bg-emerald-500/15', text: 'text-emerald-400', border: 'border-emerald-500/30' },
        { bg: 'bg-cyan-500/15', text: 'text-cyan-400', border: 'border-cyan-500/30' },
        { bg: 'bg-indigo-500/15', text: 'text-indigo-400', border: 'border-indigo-500/30' },
        { bg: 'bg-amber-500/15', text: 'text-amber-400', border: 'border-amber-500/30' },
        { bg: 'bg-purple-500/15', text: 'text-purple-400', border: 'border-purple-500/30' }
    ];

    tbody.innerHTML = filteredRecords.map((r, idx) => {
        const rowNum = r.sheetRowIndex || (idx + 1);
        const name = r.name || 'Customer';
        const phone = r.phone || '-';
        const cleanPhone = String(phone).replace(/\D/g, '');
        const grp = r.groupName || activeGroup;

        const tmplNum = r.templateNum || 1;
        const colorStyle = templateColors[(tmplNum - 1) % templateColors.length];

        let outcomeHtml = '';
        const st = r.status || 'Pending Batch';

        if (st === 'Sent' || st === 'Delivered') {
            outcomeHtml = `
                <div class="space-y-0.5">
                    <div class="flex items-center gap-1.5 font-bold text-emerald-400">
                        <span class="w-2 h-2 rounded-full bg-emerald-400 shadow-[0_0_6px_rgba(78,222,163,0.8)]"></span>
                        <span>Delivered Successfully</span>
                    </div>
                    <div class="text-[10px] text-on-surface-variant font-mono">Dispatched & verified via WhatsApp</div>
                </div>
            `;
        } else if (st.includes('No WhatsApp')) {
            outcomeHtml = `
                <div class="space-y-0.5">
                    <div class="flex items-center gap-1.5 font-bold text-rose-400">
                        <span class="w-2 h-2 rounded-full bg-rose-400 shadow-[0_0_6px_rgba(251,113,133,0.8)]"></span>
                        <span>No WhatsApp Account</span>
                    </div>
                    <div class="text-[10px] text-rose-300/80 font-mono">Number not registered on WhatsApp servers</div>
                </div>
            `;
        } else if (st.includes('Invalid Phone')) {
            outcomeHtml = `
                <div class="space-y-0.5">
                    <div class="flex items-center gap-1.5 font-bold text-amber-400">
                        <span class="w-2 h-2 rounded-full bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.8)]"></span>
                        <span>Invalid Phone Format</span>
                    </div>
                    <div class="text-[10px] text-amber-300/80 font-mono">Missing valid country prefix (+20) or bad digits</div>
                </div>
            `;
        } else if (st.includes('Duplicate')) {
            outcomeHtml = `
                <div class="space-y-0.5">
                    <div class="flex items-center gap-1.5 font-bold text-purple-400">
                        <span class="w-2 h-2 rounded-full bg-purple-400"></span>
                        <span>Duplicate Skipped</span>
                    </div>
                    <div class="text-[10px] text-purple-300/80 font-mono">Anti-spam guard skipped duplicate entry</div>
                </div>
            `;
        } else if (st.includes('Failed')) {
            outcomeHtml = `
                <div class="space-y-0.5">
                    <div class="flex items-center gap-1.5 font-bold text-rose-400">
                        <span class="w-2 h-2 rounded-full bg-rose-400"></span>
                        <span>${st}</span>
                    </div>
                    <div class="text-[10px] text-on-surface-variant font-mono">${r.comment || 'Delivery unsuccessful'}</div>
                </div>
            `;
        } else {
            outcomeHtml = `
                <div class="space-y-0.5">
                    <div class="flex items-center gap-1.5 font-medium text-cyan-400">
                        <span class="w-2 h-2 rounded-full bg-cyan-400"></span>
                        <span>In Queue (Pending)</span>
                    </div>
                    <div class="text-[10px] text-on-surface-variant font-mono">Awaiting automated batch dispatch</div>
                </div>
            `;
        }

        return `
            <tr class="hover:bg-surface-container-high/40 transition-colors">
                <td class="px-5 py-3 font-mono font-bold text-on-surface-variant">${rowNum}</td>
                <td class="px-5 py-3 font-bold text-on-surface">
                    <div class="flex items-center gap-2">
                        <span class="w-6 h-6 rounded-full bg-surface-container-highest flex items-center justify-center text-[10px] font-bold text-primary">
                            ${name.charAt(0).toUpperCase()}
                        </span>
                        <span>${name}</span>
                    </div>
                </td>
                <td class="px-5 py-3 font-mono text-on-surface text-xs font-semibold">${phone}</td>
                <td class="px-5 py-3">
                    <span class="font-mono text-[10px] font-black text-primary bg-primary/10 border border-primary/20 px-2 py-0.5 rounded-md">
                        ${grp}
                    </span>
                </td>
                <td class="px-5 py-3 text-center">
                    <span class="inline-flex items-center gap-1 font-mono text-[11px] font-bold px-2.5 py-0.5 rounded-full border ${colorStyle.bg} ${colorStyle.text} ${colorStyle.border}">
                        Message #${tmplNum}
                    </span>
                </td>
                <td class="px-5 py-3">${outcomeHtml}</td>
                <td class="px-5 py-3 text-right">
                    ${cleanPhone ? `
                        <a href="https://wa.me/${cleanPhone}" target="_blank" rel="noopener noreferrer" class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-surface-container-highest hover:bg-primary/20 hover:text-primary text-on-surface-variant font-semibold text-[11px] transition-all" title="Open in WhatsApp">
                            <span class="material-symbols-outlined text-[14px]">open_in_new</span>
                            <span>Chat</span>
                        </a>
                    ` : '<span class="text-on-surface-variant opacity-40">-</span>'}
                </td>
            </tr>
        `;
    }).join('');
}

function exportIssuesToExcel() {
    const records = (slicedBatchRecords && slicedBatchRecords.length > 0) ? slicedBatchRecords : allLoadedRecords;
    const isIssue = (r) => {
        const s = r.status || '';
        return s.includes('Failed') || s.includes('Invalid') || s.includes('Skipped') || s.includes('No WhatsApp') || r.sheetStatus === 'Issue';
    };

    const issues = (records || []).filter(isIssue);
    if (issues.length === 0) {
        showToast('No delivery issues found in the current batch to export.', 'info');
        return;
    }

    const groupInput = document.getElementById('import-group-name');
    const groupName = (issues[0]?.groupName) || (groupInput?.value.trim()) || 'BatchGroup';

    const rows = issues.map((r, i) => ({
        'Index': r.sheetRowIndex || (i + 1),
        'Recipient Name': r.name || 'Unknown',
        'Phone Number': r.phone || '',
        'Group Name': r.groupName || groupName,
        'Template Pattern': `Message #${r.templateNum || 1}`,
        'Delivery Status': r.status || 'Failed',
        'Diagnostic Reason': r.status.includes('No WhatsApp') ? 'Number not registered on WhatsApp' : (r.status.includes('Invalid') ? 'Invalid phone format' : (r.comment || 'Delivery error')),
        'Timestamp': new Date().toLocaleString()
    }));

    if (typeof XLSX === 'undefined') {
        showToast('Excel library (XLSX) is not loaded.', 'error');
        return;
    }

    const worksheet = XLSX.utils.json_to_sheet(rows);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Issues Audit');

    const cleanGroupName = groupName.replace(/[^a-zA-Z0-9_-]/g, '_');
    const filename = `Issues_Audit_${cleanGroupName}_${Date.now()}.xlsx`;
    XLSX.writeFile(workbook, filename);
    showToast(`Exported ${issues.length} issue contacts to ${filename}`, 'success');
}

// Toast Notification (replaces all alert() calls)
function showToast(message, type = 'info') {
    const container = document.getElementById('toast-container');
    if (!container) return;
    const colors = { success: 'border-primary bg-primary/10 text-primary', error: 'border-error bg-error/10 text-error', warning: 'border-secondary bg-secondary/10 text-secondary', info: 'border-outline-variant bg-surface-container text-on-surface' };
    const icons = { success: 'check_circle', error: 'error', warning: 'warning', info: 'info' };
    const toast = document.createElement('div');
    toast.className = `toast-item pointer-events-auto flex items-center gap-3 px-5 py-3 rounded-xl border shadow-lg backdrop-blur-xl ${colors[type] || colors.info}`;
    toast.innerHTML = `<span class="material-symbols-outlined text-[20px]">${icons[type] || icons.info}</span><span class="text-xs font-semibold flex-1">${message}</span>`;
    container.appendChild(toast);
    setTimeout(() => { toast.classList.add('removing'); setTimeout(() => toast.remove(), 300); }, 4000);
}

// Live Dispatch Overlay Logic
function showLiveOverlay() {
    const el = document.getElementById('live-dispatch-overlay');
    if (el) el.classList.add('active');
    liveDispatchStartTime = Date.now();
    if (liveElapsedInterval) clearInterval(liveElapsedInterval);
    liveElapsedInterval = setInterval(() => {
        const elapsed = Math.floor((Date.now() - liveDispatchStartTime) / 1000);
        const mm = String(Math.floor(elapsed / 60)).padStart(2, '0');
        const ss = String(elapsed % 60).padStart(2, '0');
        const el = document.getElementById('live-elapsed-time');
        if (el) el.textContent = `${mm}:${ss}`;
    }, 1000);
}
function hideLiveOverlay() {
    const el = document.getElementById('live-dispatch-overlay');
    if (el) el.classList.remove('active');
    if (liveElapsedInterval) clearInterval(liveElapsedInterval);
}
function updateLiveDispatchOverlay() {
    const sent = dispatchHistory.filter(h => h.status === 'Sent').length;
    const failed = dispatchHistory.filter(h => h.status === 'Failed').length;
    const total = slicedBatchRecords ? slicedBatchRecords.length : 0;
    const remaining = Math.max(0, total - sent - failed);
    const pct = total > 0 ? Math.round(((sent + failed) / total) * 100) : 0;
    const el = (id) => document.getElementById(id);
    if (el('live-sent-count')) el('live-sent-count').textContent = sent;
    if (el('live-failed-count')) el('live-failed-count').textContent = failed;
    if (el('live-remaining-count')) el('live-remaining-count').textContent = remaining;
    if (el('live-progress-label')) el('live-progress-label').textContent = `${sent + failed} / ${total} processed`;
    if (el('live-progress-pct')) el('live-progress-pct').textContent = `${pct}%`;
    if (el('live-progress-bar')) el('live-progress-bar').style.width = `${pct}%`;
    if (el('live-last-action') && dispatchHistory.length > 0) {
        const last = dispatchHistory[dispatchHistory.length - 1];
        el('live-last-action').textContent = `Last: ${last.status} at ${new Date(last.timestamp).toLocaleTimeString()}`;
    }
    if (el('live-speed') && liveDispatchStartTime && dispatchHistory.length > 0) {
        const mins = (Date.now() - liveDispatchStartTime) / 60000;
        const speed = mins > 0 ? (dispatchHistory.length / mins).toFixed(1) : '0';
        el('live-speed').textContent = `${speed} msg/min`;
    }
}

// Helper: Add Console Log Line
function addLog(message, type = 'system') {
    if (!consoleLogs) return;
    const time = new Date().toLocaleTimeString();
    const logLine = document.createElement('div');
    logLine.className = `flex gap-3 text-xs font-mono py-0.5`;

    let colorClass = 'text-on-surface-variant';
    if (type === 'success') colorClass = 'text-primary font-semibold';
    else if (type === 'error') colorClass = 'text-error font-semibold';
    else if (type === 'warning') colorClass = 'text-secondary';
    else if (type === 'system') colorClass = 'text-primary/80';

    logLine.innerHTML = `<span class="opacity-50">[${time}]</span> <span class="${colorClass}">${message}</span>`;
    consoleLogs.appendChild(logLine);
    consoleLogs.scrollTop = consoleLogs.scrollHeight;
}

function exportConsoleLogs() {
    if (!consoleLogs) return;
    const text = consoleLogs.innerText;
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `system_taha_logs_${Date.now()}.txt`;
    a.click();
    URL.revokeObjectURL(url);
}

// ==========================================
// 5. Socket.io Event Handling
// ==========================================
socket.on('whatsapp-status', (data) => {
    const { status, qrDataUrl } = data;
    
    if (status === 'disconnected') {
        isWhatsappConnected = false;
        if (connectionDot) connectionDot.className = 'w-2.5 h-2.5 rounded-full bg-error';
        if (connectionText) {
            connectionText.textContent = 'Disconnected';
            connectionText.className = 'text-xs font-semibold text-error';
        }
        if (qrStatusBadge) qrStatusBadge.textContent = 'Disconnected';
        if (qrLoadingOverlay) qrLoadingOverlay.style.display = 'flex';
        if (qrSuccessOverlay) qrSuccessOverlay.style.display = 'none';
        if (qrInstructionText) qrInstructionText.style.display = 'block';
        if (qrImage) qrImage.style.display = 'none';

        if (qrLoadingOverlayFull) qrLoadingOverlayFull.style.display = 'flex';
        if (qrSuccessOverlayFull) qrSuccessOverlayFull.style.display = 'none';
        if (qrImageFull) qrImageFull.style.display = 'none';

        if (btnStart) btnStart.disabled = true;
    } 
    else if (status === 'connecting') {
        isWhatsappConnected = false;
        if (connectionDot) connectionDot.className = 'w-2.5 h-2.5 rounded-full bg-secondary animate-pulse';
        if (connectionText) {
            connectionText.textContent = 'Connecting...';
            connectionText.className = 'text-xs font-semibold text-secondary';
        }
        if (qrStatusBadge) qrStatusBadge.textContent = 'Initializing WhatsApp Web...';
        if (qrLoadingOverlay) qrLoadingOverlay.style.display = 'flex';
        if (qrSuccessOverlay) qrSuccessOverlay.style.display = 'none';
        if (qrInstructionText) qrInstructionText.style.display = 'block';
        if (qrImage) qrImage.style.display = 'none';

        if (qrLoadingOverlayFull) qrLoadingOverlayFull.style.display = 'flex';
        if (qrSuccessOverlayFull) qrSuccessOverlayFull.style.display = 'none';
        if (qrImageFull) qrImageFull.style.display = 'none';

        if (btnStart) btnStart.disabled = true;
    } 
    else if (status === 'qr') {
        isWhatsappConnected = false;
        if (connectionDot) connectionDot.className = 'w-2.5 h-2.5 rounded-full bg-secondary';
        if (connectionText) {
            connectionText.textContent = 'Scan QR Code';
            connectionText.className = 'text-xs font-semibold text-secondary';
        }
        if (qrStatusBadge) qrStatusBadge.textContent = 'Scan QR Code to Authenticate';
        if (qrLoadingOverlay) qrLoadingOverlay.style.display = 'none';
        if (qrSuccessOverlay) qrSuccessOverlay.style.display = 'none';
        if (qrInstructionText) qrInstructionText.style.display = 'block';
        
        if (qrLoadingOverlayFull) qrLoadingOverlayFull.style.display = 'none';
        if (qrSuccessOverlayFull) qrSuccessOverlayFull.style.display = 'none';

        if (btnStart) btnStart.disabled = true;
        
        if (qrDataUrl) {
            if (qrImage) {
                qrImage.src = qrDataUrl;
                qrImage.style.display = 'block';
            }
            if (qrImageFull) {
                qrImageFull.src = qrDataUrl;
                qrImageFull.style.display = 'block';
            }
        }
    } 
    else if (status === 'ready') {
        isWhatsappConnected = true;
        if (connectionDot) connectionDot.className = 'w-2.5 h-2.5 rounded-full bg-primary animate-pulse';
        if (connectionText) {
            connectionText.textContent = 'Connected (Ready)';
            connectionText.className = 'text-xs font-semibold text-primary';
        }
        if (qrStatusBadge) qrStatusBadge.textContent = 'Engine Active & Ready';
        if (qrLoadingOverlay) qrLoadingOverlay.style.display = 'none';
        if (qrSuccessOverlay) qrSuccessOverlay.style.display = 'flex';
        if (qrInstructionText) qrInstructionText.style.display = 'none';
        if (qrImage) qrImage.style.display = 'none';

        if (qrLoadingOverlayFull) qrLoadingOverlayFull.style.display = 'none';
        if (qrSuccessOverlayFull) qrSuccessOverlayFull.style.display = 'flex';
        if (qrImageFull) qrImageFull.style.display = 'none';
        
        updateStartButtonState();
        addLog('WhatsApp connection is authenticated and ready!', 'success');
        if (typeof refreshGroupCheckerGroups === 'function') {
            refreshGroupCheckerGroups(false);
        }
    }
});

socket.on('job-status', (data) => {
    const { type, job, log, delaySeconds } = data;

    if (job) {
        updateProgressBar(job);
        
        if (job.list && job.list.length > 0) {
            slicedBatchRecords = job.list;
            renderRecipientTable();
            updateKPIStats();
            updateChartsRealtime();
            renderAuditDiagnosticsTable();
        }
    }

    if (log) {
        let logType = 'system';
        if (log.includes('✅') || log.includes('Successfully')) {
            logType = 'success';
            dispatchHistory.push({ timestamp: Date.now(), hour: new Date().getHours(), status: 'Sent' });
            updateChartsRealtime();
        } else if (log.includes('❌') || log.includes('Failed')) {
            logType = 'error';
            dispatchHistory.push({ timestamp: Date.now(), hour: new Date().getHours(), status: 'Failed' });
            updateChartsRealtime();
        } else if (log.includes('Skipping')) {
            logType = 'warning';
        }
        addLog(log, logType);
    }

    if (type === 'start' || (type === 'sync' && job && job.isRunning)) {
        if (btnStart) btnStart.style.display = 'none';
        if (job.isPaused) {
            if (btnPause) btnPause.style.display = 'none';
            if (btnResume) btnResume.style.display = 'inline-flex';
        } else {
            if (btnPause) btnPause.style.display = 'inline-flex';
            if (btnResume) btnResume.style.display = 'none';
        }
        if (btnStop) btnStop.style.display = 'inline-flex';
        showLiveOverlay();
    }

    if (type === 'delay') {
        startDelayCountdown(delaySeconds, data.isBreak, data.breakText);
    }

    if (type === 'stopped' || type === 'complete') {
        if (btnStart) {
            btnStart.style.display = 'inline-flex';
            updateStartButtonState();
        }
        if (btnPause) btnPause.style.display = 'none';
        if (btnResume) btnResume.style.display = 'none';
        if (btnStop) btnStop.style.display = 'none';

        if (countdownTimer) countdownTimer.textContent = '00:00s';
        if (progressBarTick) progressBarTick.style.width = '0%';
        if (currentCountdownInterval) clearInterval(currentCountdownInterval);
        hideLiveOverlay();

        if (type === 'complete') {
            addLog('Batch messaging completed successfully!', 'success');
            showToast('Batch messaging completed successfully!', 'success');
        }
    }
});

function startDelayCountdown(seconds, isBreak = false, breakText = '') {
    if (currentCountdownInterval) clearInterval(currentCountdownInterval);
    let remaining = seconds;
    const delayPatternText = document.getElementById('delay-pattern-text');
    
    if (isBreak && delayPatternText) {
        delayPatternText.textContent = breakText || `☕ Safety Rest Pause (${seconds}s)...`;
    } else {
        updateDelayPatternBadge();
    }

    if (countdownTimer) countdownTimer.textContent = `00:${remaining < 10 ? '0' + remaining : remaining}s`;

    currentCountdownInterval = setInterval(() => {
        remaining--;
        if (remaining <= 0) {
            clearInterval(currentCountdownInterval);
            if (countdownTimer) countdownTimer.textContent = '00:00s';
            if (progressBarTick) progressBarTick.style.width = '100%';
            updateDelayPatternBadge();
        } else {
            if (countdownTimer) countdownTimer.textContent = `00:${remaining < 10 ? '0' + remaining : remaining}s`;
            const pct = Math.round(((seconds - remaining) / seconds) * 100);
            if (progressBarTick) progressBarTick.style.width = `${pct}%`;
        }
    }, 1000);
}

function updateProgressBar(job) {
    const total = job.total || 1;
    const processed = job.currentIndex || 0;
    const percent = Math.min(Math.round((processed / total) * 100), 100);
    const sent = job.sent || 0;
    const failed = job.failed || 0;
    const skipped = job.skipped || 0;
    const pending = Math.max(0, total - processed);

    // Confirmation page progress bar
    if (progressFill) progressFill.style.width = `${percent}%`;
    if (progressPercentage) progressPercentage.textContent = `${percent}% Completed`;
    if (progressCounts) progressCounts.textContent = `${processed} / ${total} Messages`;

    // Dashboard progress bar (Live Campaign Progress section)
    const dashFill = document.getElementById('dash-progress-fill');
    const dashPct = document.getElementById('dash-progress-pct');
    const dashCounts = document.getElementById('dash-progress-counts');
    const dashLiveBadge = document.getElementById('dash-live-dispatch-badge');
    const dashTemplateTag = document.getElementById('dash-current-template-tag');

    if (dashFill) dashFill.style.width = `${percent}%`;
    if (dashPct) dashPct.textContent = `${percent}%`;
    if (dashCounts) dashCounts.textContent = `${processed} / ${total} Contacts Dispatched`;

    if (dashLiveBadge) {
        if (job.isRunning && !job.isPaused) {
            dashLiveBadge.innerHTML = `<span class="w-2 h-2 rounded-full bg-primary animate-pulse"></span><span>Sending Live...</span>`;
            dashLiveBadge.className = 'px-3.5 py-1.5 rounded-full text-xs font-bold bg-primary/10 text-primary border border-primary/25 flex items-center gap-2';
        } else if (job.isPaused) {
            dashLiveBadge.innerHTML = `<span class="w-2 h-2 rounded-full bg-secondary"></span><span>Paused</span>`;
            dashLiveBadge.className = 'px-3.5 py-1.5 rounded-full text-xs font-bold bg-secondary/10 text-secondary border border-secondary/25 flex items-center gap-2';
        } else {
            dashLiveBadge.innerHTML = `<span class="w-2 h-2 rounded-full bg-primary"></span><span>Engine Ready</span>`;
            dashLiveBadge.className = 'px-3.5 py-1.5 rounded-full text-xs font-bold bg-primary/10 text-primary border border-primary/25 flex items-center gap-2';
        }
    }

    window.isDispatchJobRunning = Boolean(job.isRunning);

    // Update group name badge and input if job has groupName
    if (job.groupName) {
        const badge = document.getElementById('dash-group-name-badge');
        if (badge) badge.textContent = job.groupName;
        const input = document.getElementById('dash-group-name-input');
        if (input && document.activeElement !== input) input.value = job.groupName;
        const auditBadge = document.getElementById('dash-audit-group-badge');
        if (auditBadge) auditBadge.textContent = job.groupName;
    }

    // Current template tag
    if (dashTemplateTag && job.rotationMode && job.messageTemplates && job.messageTemplates.length > 0) {
        const activeTemplateNum = ((job.currentIndex || 0) % job.messageTemplates.length) + 1;
        dashTemplateTag.textContent = `Message #${activeTemplateNum}`;
    }

    // Dashboard column stats with pulse animation
    const statDelivered = document.getElementById('dash-stat-delivered');
    const statIssues = document.getElementById('dash-stat-issues');
    const statSkipped = document.getElementById('dash-stat-skipped');
    const statPending = document.getElementById('dash-stat-pending');
    setStatWithPulse(statDelivered, sent);
    setStatWithPulse(statIssues, failed);
    setStatWithPulse(statSkipped, skipped);
    setStatWithPulse(statPending, pending);
}

// ==========================================
// 6. Action Triggers
// ==========================================
if (btnStart) {
    btnStart.addEventListener('click', async () => {
        let messageTemplate = '';
        let activeTemplates = [];

        if (currentTemplateMode === 'rotating') {
            activeTemplates = rotatingTemplates.map(t => t.trim()).filter(t => t.length > 0);
            if (activeTemplates.length === 0) {
                showToast('Please enter at least one message template in cyclic rotation.', 'warning');
                return;
            }
            messageTemplate = activeTemplates[0];
        } else {
            messageTemplate = messageTemplateInput ? messageTemplateInput.value.trim() : '';
            if (!messageTemplate) {
                showToast('Please enter message text in the settings tab.', 'warning');
                return;
            }
            activeTemplates = [messageTemplate];
        }

        if (!isWhatsappConnected) {
            showToast('WhatsApp is not connected. Scan QR code first.', 'error');
            return;
        }

        if (!slicedBatchRecords || slicedBatchRecords.length === 0) {
            showToast('No contacts loaded. Import contacts first.', 'warning');
            return;
        }

        const fromIdx = rangeFromInput ? rangeFromInput.value : 1;
        const toIdx = rangeToInput ? rangeToInput.value : slicedBatchRecords.length;

        const delayMinVal = parseInt(document.getElementById('delay-min')?.value, 10) || 8;
        const delayMaxVal = parseInt(document.getElementById('delay-max')?.value, 10) || 16;
        const safetyDelaySec = parseInt(safetyDelayInput ? safetyDelayInput.value : 8, 10) || 8;
        const restDuration = isBatchRestEnabled ? (parseInt(document.getElementById('rest-duration')?.value, 10) || 60) : 0;
        const restFrequency = isBatchRestEnabled ? (parseInt(document.getElementById('rest-frequency')?.value, 10) || 20) : 0;
        const useJitter = document.getElementById('toggle-jitter')?.checked ?? true;

        dispatchHistory = [];
        btnStart.disabled = true;
        addLog(`Initializing batch sending (#${fromIdx} to #${toIdx})...`, 'system');
        showToast(`Starting batch: #${fromIdx} to #${toIdx} (${slicedBatchRecords.length} contacts)`, 'info');

        // Read group/campaign name from import modal input
        const groupNameInput = document.getElementById('import-group-name');
        const groupName = groupNameInput ? groupNameInput.value.trim() : 'Default Group';

        // Update dashboard group name badge immediately
        const groupBadge = document.getElementById('dash-group-name-badge');
        if (groupBadge && groupName) groupBadge.textContent = groupName;

        try {
            const response = await fetch(`${socketServerUrl}/api/send-custom-list`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    records: slicedBatchRecords,
                    messageTemplate,
                    messageTemplates: activeTemplates,
                    rotationMode: currentTemplateMode === 'rotating',
                    safetyDelaySec,
                    minDelaySec: delayMinVal,
                    maxDelaySec: delayMaxVal,
                    delayMode: currentDelayMode,
                    pauseAfterCount: restFrequency,
                    pauseDurationSec: restDuration,
                    useJitter,
                    groupName,
                    spreadsheetId: currentSpreadsheetId
                })
            });

            const data = await response.json();
            if (!response.ok || data.error) throw new Error(data.error || 'Failed to start batch sending.');
            addLog('Batch job initialized successfully!', 'success');
        } catch (error) {
            console.error(error);
            addLog(`Sending error: ${error.message}`, 'error');
            showToast(`Sending Error: ${error.message}`, 'error');
            btnStart.disabled = false;
        }
    });
}

if (btnPause) btnPause.addEventListener('click', () => socket.emit('control-job', 'pause'));
if (btnResume) btnResume.addEventListener('click', () => socket.emit('control-job', 'resume'));
if (btnStop) btnStop.addEventListener('click', () => {
    socket.emit('control-job', 'stop');
    showToast('Batch job stopped.', 'warning');
});

