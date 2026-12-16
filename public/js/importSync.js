// ==========================================
function selectImportMode(mode) {
    activeImportMode = mode;
    ['excel', 'paste', 'sheet'].forEach(m => {
        const tab = document.getElementById(`modal-tab-${m}`);
        const box = document.getElementById(`import-box-${m}`);
        if (tab && box) {
            if (m === mode) {
                tab.classList.remove('border-outline-variant/40');
                tab.classList.add('border-primary');
                box.classList.remove('hidden');
            } else {
                tab.classList.remove('border-primary');
                tab.classList.add('border-outline-variant/40');
                box.classList.add('hidden');
            }
        }
    });
}

function extractSpreadsheetId(val) {
    if (!val) return '';
    const match = val.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
    return match ? match[1] : val.trim();
}

if (spreadsheetIdInput) {
    spreadsheetIdInput.addEventListener('input', (e) => {
        const extracted = extractSpreadsheetId(e.target.value);
        if (extracted && extracted !== e.target.value) {
            spreadsheetIdInput.value = extracted;
            currentSpreadsheetId = extracted;
            addLog(`Extracted Google Sheet ID: ${extracted}`, 'system');
        }
    });
}

// ==========================================
// 3. Contact Ingestion & Filtering
// ==========================================
function applyRangeFilter() {
    if (!allLoadedRecords || allLoadedRecords.length === 0) return;

    let fromIdx = parseInt(rangeFromInput.value, 10) || 1;
    let toIdx = parseInt(rangeToInput.value, 10) || allLoadedRecords.length;

    if (fromIdx < 1) fromIdx = 1;
    if (toIdx < fromIdx) toIdx = fromIdx;

    slicedBatchRecords = allLoadedRecords.slice(fromIdx - 1, toIdx);

    const seenPhones = new Set();
    const seenNames = new Set();
    let validAssignIdx = 0;
    const tCount = (currentTemplateMode === 'rotating' && rotatingTemplates.length > 0) ? rotatingTemplates.length : 1;

    slicedBatchRecords.forEach((rec) => {
        const isGroup = Boolean(rec.isGroup || (rec.phone && (rec.phone.includes('chat.whatsapp.com') || rec.phone.endsWith('@g.us'))));
        rec.isGroup = isGroup;
        const normPhone = isGroup ? rec.phone : String(rec.phone).replace(/\D/g, '');
        const normName = String(rec.name).trim().toLowerCase();

        if (rec.status && (rec.status.startsWith('Sent') || rec.status.startsWith('Failed') || rec.status.startsWith('Skipped'))) {
            // retain existing status
        } else if (seenPhones.has(normPhone)) {
            rec.status = isGroup ? 'Skipped (Duplicate Group)' : 'Skipped (Duplicate Phone)';
        } else if (seenNames.has(normName) && normName !== 'customer' && normName !== 'dear customer' && normName !== 'whatsapp group') {
            rec.status = 'Skipped (Duplicate Name)';
        } else {
            seenPhones.add(normPhone);
            if (normName) seenNames.add(normName);
            if (!rec.status) rec.status = 'Pending Batch';
        }

        if (!rec.status || (!rec.status.startsWith('Skipped') && !rec.status.startsWith('Failed'))) {
            rec.templateNum = (validAssignIdx % tCount) + 1;
            validAssignIdx++;
        }
    });

    renderRecipientTable();
    updateKPIStats();
    updateChartsRealtime();
    updateStartButtonState();
    updateRotationSummary();
    updateDelayPatternBadge();
    renderAuditDiagnosticsTable();
    updateDashboardMiniStats();
}

// Excel Upload Handler
function handleFileUpload(event) {
    const file = event.target.files[0];
    if (!file) return;

    addLog(`Loading Excel file: ${file.name}...`, 'system');
    const reader = new FileReader();

    reader.onload = function(e) {
        try {
            const data = new Uint8Array(e.target.result);
            const workbook = XLSX.read(data, { type: 'array' });
            const worksheet = workbook.Sheets[workbook.SheetNames[0]];
            const rows = XLSX.utils.sheet_to_json(worksheet, { header: 1 });

            if (rows.length === 0) {
                alert('File is empty.');
                return;
            }

            allLoadedRecords = [];
            let startIdx = 0;
            if (rows.length > 1 && isNaN(rows[0][1])) startIdx = 1;

            let currentGrp = getActiveGroupName();
            const cleanFileName = file.name.replace(/\.[^/.]+$/, '').trim();
            if ((!currentGrp || currentGrp === 'Group-01' || currentGrp === 'Q8-B7-UIUX-21-G1') && cleanFileName) {
                currentGrp = cleanFileName;
                setActiveGroupName(cleanFileName, true, false);
            }

            for (let i = startIdx; i < rows.length; i++) {
                const row = rows[i];
                if (!row || row.length === 0) continue;

                let name = row[0] ? String(row[0]).trim() : 'Customer';
                let phone = row[1] ? String(row[1]).trim() : '';

                const isCol0LinkOrPhone = String(row[0]).includes('chat.whatsapp.com') || String(row[0]).replace(/\D/g, '').length >= 8;
                if (isCol0LinkOrPhone && String(row[1]).replace(/\D/g, '').length < 8 && !String(row[1]).includes('chat.whatsapp.com')) {
                    phone = String(row[0]).trim();
                    name = row[1] ? String(row[1]).trim() : 'Group / Contact';
                }

                if (phone) {
                    const isGroup = phone.includes('chat.whatsapp.com') || phone.endsWith('@g.us');
                    allLoadedRecords.push({
                        sheetRowIndex: i + 1,
                        name: name,
                        phone: phone,
                        groupName: currentGrp,
                        isGroup: isGroup,
                        status: 'Pending Batch',
                        sheetStatus: 'Pending',
                        comment: ''
                    });
                }
            }

            rangeFromInput.value = 1;
            rangeToInput.value = 100;
            applyRangeFilter();
            updateDashboardMiniStats();
            if (typeof updateCheckerSheetPill === 'function') updateCheckerSheetPill();
            addLog(`Loaded ${allLoadedRecords.length} contacts from ${file.name}. (Active Range: 1 - 100)`, 'success');
        } catch (err) {
            console.error(err);
            alert('Error parsing Excel: ' + err.message);
            addLog('Excel Parse Error: ' + err.message, 'error');
        }
    };

    reader.readAsArrayBuffer(file);
}

// Manual Text Parse
function parseManualText() {
    const text = document.getElementById('manual-paste-area').value.trim();
    if (!text) {
        alert('Please paste contact data.');
        return;
    }

    const lines = text.split('\n');
    allLoadedRecords = [];

    const currentGrp = getActiveGroupName();
    setActiveGroupName(currentGrp, true, false);

    lines.forEach((line, idx) => {
        const parts = line.split(/[,;\t]/);
        let name = 'Customer';
        let phone = '';

        if (parts.length >= 2) {
            name = parts[0].trim();
            phone = parts[1].trim();
        } else {
            phone = parts[0].trim();
        }

        if (phone) {
            const isGroup = phone.includes('chat.whatsapp.com') || phone.endsWith('@g.us');
            allLoadedRecords.push({
                sheetRowIndex: idx + 1,
                name: name,
                phone: phone,
                groupName: currentGrp,
                isGroup: isGroup,
                status: 'Pending Batch',
                sheetStatus: 'Pending',
                comment: ''
            });
        }
    });

    rangeFromInput.value = 1;
    rangeToInput.value = 100;
    applyRangeFilter();
    updateDashboardMiniStats();
    if (typeof updateCheckerSheetPill === 'function') updateCheckerSheetPill();
    addLog(`Parsed ${allLoadedRecords.length} contacts from text. (Active Range: 1 - 100)`, 'success');
}

let _lastPrimarySheetSignature = '';
let _primarySheetAutoSyncTimer = null;
let _primarySheetSyncInFlight = false;

function buildSheetRecordsSignature(records) {
    if (!Array.isArray(records)) return '';
    return records.map(r => [
        r.sheetRowIndex || '',
        r.name || '',
        r.phone || '',
        r.sheetStatus || '',
        r.comment || '',
        r.waUsername || '',
        r.waLid || '',
        r.waDisplayName || '',
        r.inviteSent || '',
        r.inviteSentAt || ''
    ].join('|')).join('\n');
}

// Fetch Google Sheet (supports silent real-time auto-sync without disrupting UI)
async function fetchGoogleSheetRecords(opts = {}) {
    const { silent = false, preserveRange = false } = opts || {};
    const rawId = (spreadsheetIdInput && spreadsheetIdInput.value.trim()) || currentSpreadsheetId || '';
    const spreadsheetId = extractSpreadsheetId(rawId);
    const range = (sheetRangeInput && sheetRangeInput.value.trim()) ? sheetRangeInput.value.trim() : 'A:G';

    if (!spreadsheetId) {
        if (!silent) alert('Please enter a valid Google Sheet URL or ID.');
        return false;
    }

    if (_primarySheetSyncInFlight && silent) return false;
    _primarySheetSyncInFlight = true;

    currentSpreadsheetId = spreadsheetId;
    try {
        localStorage.setItem('system_taha_primary_sheet_id', spreadsheetId);
        localStorage.setItem('system_taha_sheet_range', range);
    } catch (_) {}
    if (spreadsheetIdInput) spreadsheetIdInput.value = spreadsheetId;
    if (typeof updateCheckerSheetPill === 'function') updateCheckerSheetPill();
    if (!silent) addLog(`Fetching Google Sheet (ID: ${spreadsheetId}, Range: ${range})...`, 'system');

    try {
        const response = await fetch(`${socketServerUrl}/api/preview-sheet`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ spreadsheetId, range })
        });

        const data = await response.json();
        if (!response.ok || data.error) throw new Error(data.error || 'Failed to fetch Google Sheet.');

        const currentGrp = getActiveGroupName();
        if (!silent) setActiveGroupName(currentGrp, true, false);

        // Preserve local session dispatch statuses (Sent / Failed) when syncing
        const prevStatusByKey = new Map();
        (allLoadedRecords || []).forEach(prev => {
            if (prev.status && prev.status !== 'Pending') {
                const k = prev.sheetRowIndex ? `r:${prev.sheetRowIndex}` : `p:${prev.phone}`;
                prevStatusByKey.set(k, prev.status);
            }
        });

        const nextRecords = (data.records || []).map(r => {
            const k = r.sheetRowIndex ? `r:${r.sheetRowIndex}` : `p:${r.phone}`;
            return {
                ...r,
                status: prevStatusByKey.get(k) || r.status,
                groupName: currentGrp,
                sheetStatus: r.sheetStatus || (r.status && r.status.includes('Sent') ? 'Attending' : 'Pending'),
                comment: r.comment || ''
            };
        });

        const nextSig = buildSheetRecordsSignature(nextRecords);
        if (silent && nextSig === _lastPrimarySheetSignature && allLoadedRecords.length > 0) {
            return true;
        }
        _lastPrimarySheetSignature = nextSig;
        allLoadedRecords = nextRecords;

        detectGroupLinkFromRecords(allLoadedRecords);
        updateAttendanceUIStats();

        if (!preserveRange) {
            rangeFromInput.value = 1;
            rangeToInput.value = 100;
        }
        applyRangeFilter();
        updateDashboardMiniStats();
        if (typeof updateCheckerSheetPill === 'function') updateCheckerSheetPill();

        // Keep Absent & Group Mention tab synced in real time when not mid-dispatch
        if (typeof initAbsentTab === 'function' && typeof isPrivateAbsentSending !== 'undefined' && !isPrivateAbsentSending) {
            const absentView = document.getElementById('view-attendance-mentions');
            if (!silent || (absentView && !absentView.classList.contains('hidden'))) {
                initAbsentTab();
            }
        }

        // Keep Checker results table synced if already checked
        if (typeof _checkerLastResult !== 'undefined' && _checkerLastResult) {
            const syncMap = new Map();
            allLoadedRecords.forEach(r => {
                if (r.sheetRowIndex) syncMap.set(`r:${r.sheetRowIndex}`, r);
                if (r.phone) syncMap.set(`p:${String(r.phone).replace(/\D/g, '').slice(-10)}`, r);
            });
            [...(_checkerLastResult.found || []), ...(_checkerLastResult.notFound || [])].forEach(item => {
                const m = (item.sheetRowIndex && syncMap.get(`r:${item.sheetRowIndex}`)) ||
                          (item.phone && syncMap.get(`p:${String(item.phone).replace(/\D/g, '').slice(-10)}`));
                if (m) {
                    if (m.waUsername) item.waUsername = m.waUsername;
                    if (m.waLid) item.waLid = m.waLid;
                    if (m.waDisplayName) item.waDisplayName = m.waDisplayName;
                    if (m.inviteSent) item.inviteSent = m.inviteSent;
                    if (m.inviteSentAt) item.inviteSentAt = m.inviteSentAt;
                }
            });
            if (typeof renderCheckerResultsTable === 'function') renderCheckerResultsTable();
        }

        if (!silent) {
            addLog(`Fetched ${allLoadedRecords.length} records from Google Sheet. (Active Range: 1 - 100)`, 'success');
        }
        return true;
    } catch (error) {
        console.error(error);
        if (!silent) {
            addLog(`Google Sheet error: ${error.message}`, 'error');
            alert(`Google Sheet Error:\n${error.message}`);
        }
        return false;
    } finally {
        _primarySheetSyncInFlight = false;
    }
}

function startPrimarySheetAutoSync() {
    if (_primarySheetAutoSyncTimer) return;

    // Auto-load saved Primary Sheet immediately on startup so contacts are ready without manual clicks
    if (currentSpreadsheetId && (!allLoadedRecords || allLoadedRecords.length === 0)) {
        fetchGoogleSheetRecords({ silent: true, preserveRange: false });
    }

    _primarySheetAutoSyncTimer = setInterval(() => {
        if (document.visibilityState !== 'visible') return;
        if (!currentSpreadsheetId) return;
        if (btnStart && btnStart.disabled) return;
        if (typeof isPrivateAbsentSending !== 'undefined' && isPrivateAbsentSending) return;
        const activeTag = document.activeElement?.tagName;
        if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT') return;

        fetchGoogleSheetRecords({ silent: true, preserveRange: true });
    }, 12000);
}

// Export Batch to Excel
function exportBatchToExcel() {
    if (!slicedBatchRecords || slicedBatchRecords.length === 0) {
        alert('No batch records to export.');
        return;
    }

    const dataToExport = slicedBatchRecords.map(r => ({
        "Row Index": r.sheetRowIndex,
        "Name": r.name,
        "Phone": r.phone,
        "Dispatch Status": r.status,
        "Sheet Status": r.sheetStatus || 'N/A',
        "Comment / Note": r.comment || ''
    }));

    const worksheet = XLSX.utils.json_to_sheet(dataToExport);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Batch Results");
    
    XLSX.writeFile(workbook, `system_taha_batch_results_${Date.now()}.xlsx`);
    addLog('Exported campaign results to Excel file.', 'success');
}

// Quick Test Single Message
async function sendQuickSingleMessage() {
    const phone = document.getElementById('quick-phone-input').value.trim();
    const name = document.getElementById('quick-name-input').value.trim();
    const message = document.getElementById('quick-message-input').value.trim();

    if (!phone || !message) {
        alert('Please enter both phone number and message.');
        return;
    }

    addLog(`Sending single test message to ${phone}...`, 'system');
    try {
        const response = await fetch(`${socketServerUrl}/api/send-single-message`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ phone, name, message, spreadsheetId: currentSpreadsheetId })
        });

        const data = await response.json();
        if (!response.ok || data.error) throw new Error(data.error || 'Failed to send single message.');

        dispatchHistory.push({ timestamp: Date.now(), hour: new Date().getHours(), status: 'Sent' });
        addLog(`Single message sent to ${phone}!`, 'success');
        alert(`Test Message Sent Successfully to ${phone}!`);
        document.getElementById('quick-send-modal').classList.add('hidden');
        updateChartsRealtime();
    } catch (err) {
        console.error(err);
        addLog(`Single message error: ${err.message}`, 'error');
        alert(`Error sending single message:\n${err.message}`);
    }
}

// Logout / Reset WhatsApp Session
async function logoutWhatsappSession() {
    if (!confirm('Are you sure you want to reset/logout the WhatsApp session and generate a new QR code?')) {
        return;
    }

    addLog('Resetting WhatsApp session...', 'warning');
    try {
        const response = await fetch(`${socketServerUrl}/api/logout-whatsapp`, { method: 'POST' });
        const data = await response.json();
        if (data.success) {
            addLog('Session reset initialized. Scan new QR code when prompted.', 'system');
        }
    } catch (err) {
        addLog(`Logout error: ${err.message}`, 'error');
    }
}

// ==========================================
// 4. Table Rendering, Search & Tab Filtering
