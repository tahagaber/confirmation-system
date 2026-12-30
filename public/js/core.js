// Determine socket server target (supports Vercel hybrid deployment)
let socketServerUrl = window.location.origin;
const savedBackendUrl = localStorage.getItem('system_taha_backend_url');

if (window.location.hostname.includes('vercel.app')) {
    const box = document.getElementById('server-url-box');
    const input = document.getElementById('custom-backend-input');
    const btnSave = document.getElementById('btn-save-backend');
    
    if (box) box.style.display = 'flex';
    if (input) input.value = savedBackendUrl || '';
    if (savedBackendUrl) socketServerUrl = savedBackendUrl;

    if (btnSave) {
        btnSave.addEventListener('click', () => {
            const val = input.value.trim();
            if (val) {
                localStorage.setItem('system_taha_backend_url', val);
                window.location.reload();
            }
        });
    }
}

// Establish Socket.io Connection
const socket = io(socketServerUrl, { transports: ['websocket', 'polling'] });

// DOM Elements
const connectionDot = document.getElementById('connection-dot');
const connectionText = document.getElementById('connection-text');

const spreadsheetIdInput = document.getElementById('spreadsheet-id');
const sheetRangeInput = document.getElementById('sheet-range');
const messageTemplateInput = document.getElementById('message-template');
const rangeFromInput = document.getElementById('range-from');
const rangeToInput = document.getElementById('range-to');
const safetyDelayInput = document.getElementById('range-delay');

const btnStart = document.getElementById('btn-start');
const btnPause = document.getElementById('btn-pause');
const btnResume = document.getElementById('btn-resume');
const btnStop = document.getElementById('btn-stop');

const progressFill = document.getElementById('progress-fill');
const progressPercentage = document.getElementById('progress-percentage');
const progressCounts = document.getElementById('progress-counts');

const qrImage = document.getElementById('qr-image');
const qrLoadingOverlay = document.getElementById('qr-loading-overlay');
const qrSuccessOverlay = document.getElementById('qr-success-overlay');
const qrInstructionText = document.getElementById('qr-instruction-text');
const qrStatusBadge = document.getElementById('qr-status-badge');

const qrImageFull = document.getElementById('qr-image-full');
const qrLoadingOverlayFull = document.getElementById('qr-loading-overlay-full');
const qrSuccessOverlayFull = document.getElementById('qr-success-overlay-full');

const countdownTimer = document.getElementById('countdown-timer');
const progressBarTick = document.getElementById('progress-bar-tick');
const consoleLogs = document.getElementById('console-logs');
const recipientTableBody = document.getElementById('recipient-table-body');
const searchInput = document.getElementById('search-input');
const displayedCountLabel = document.getElementById('displayed-count-label');
const issuesBadge = document.getElementById('issues-badge');

// Global Local State
let isWhatsappConnected = false;
let allLoadedRecords = [];
let slicedBatchRecords = [];
let activeImportMode = 'excel'; // 'excel' | 'paste' | 'sheet'
let activeTableTab = 'all'; // 'all' | 'issues' | 'delivered' | 'pending'
let activeTimeFilter = 'batch'; // 'batch' | '30d' | 'quarterly' | 'custom'
let activeSearchQuery = '';
let currentCountdownInterval = null;
let currentSpreadsheetId = (typeof localStorage !== 'undefined' ? localStorage.getItem('system_taha_primary_sheet_id') : '') || '';

// Live Real-Time Dispatch Log History for Dynamic Graphs
let dispatchHistory = [];
let liveDispatchStartTime = null;
let liveElapsedInterval = null;

// Preset Templates
const PRESET_TEMPLATES = {
    confirmation: "Hello {name}, we are pleased to confirm your appointment! 🎉 Please make sure to arrive 10 minutes early.",
    reminder: "Reminder: Hi {name}, this is a reminder for your upcoming appointment tomorrow. Reply to reschedule or cancel.",
    offer: "Dear {name} 🌟 Special limited-time offer! Enjoy 20% off when booking today.",
    spintax: "{Hello|Hi|Dear} {name}, {we are glad to confirm your booking|this is your reminder|hope you are doing well} 🎉"
};

// Cyclic Rotating Templates & Advanced Delay State
let currentTemplateMode = typeof localStorage !== 'undefined' ? (localStorage.getItem('system_taha_template_mode') || 'rotating') : 'rotating';
let currentDelayMode = typeof localStorage !== 'undefined' ? (localStorage.getItem('system_taha_delay_mode') || 'random') : 'random';
let rotatingTemplates = [];

try {
    const savedRot = localStorage.getItem('system_taha_rotating_templates');
    if (savedRot) {
        rotatingTemplates = JSON.parse(savedRot);
    }
} catch (e) {
    console.warn('Failed to parse saved rotating templates:', e);
}

if (!Array.isArray(rotatingTemplates) || rotatingTemplates.length === 0) {
    rotatingTemplates = [
        "Hello {name}, we are pleased to confirm your appointment! 🎉 Please make sure to arrive 10 minutes early.",
        "Hi {name}, we would like to confirm your reservation with us 🌟 Let us know if you need to reschedule.",
        "Dear {name}, your appointment details have been successfully registered ✅ Looking forward to seeing you!"
    ];
}

let isBatchRestEnabled = localStorage.getItem('system_taha_batch_rest_enabled') === 'true';

function saveSettingsToLocalStorage() {
    try {
        localStorage.setItem('system_taha_template_mode', currentTemplateMode);
        localStorage.setItem('system_taha_delay_mode', currentDelayMode);
        localStorage.setItem('system_taha_rotating_templates', JSON.stringify(rotatingTemplates));
        localStorage.setItem('system_taha_batch_rest_enabled', isBatchRestEnabled ? 'true' : 'false');
        
        const minVal = document.getElementById('delay-min')?.value;
        const maxVal = document.getElementById('delay-max')?.value;
        const fixVal = document.getElementById('range-delay')?.value;
        const restDur = document.getElementById('rest-duration')?.value;
        const restFreq = document.getElementById('rest-frequency')?.value;
        if (minVal) localStorage.setItem('system_taha_delay_min', minVal);
        if (maxVal) localStorage.setItem('system_taha_delay_max', maxVal);
        if (fixVal) localStorage.setItem('system_taha_range_delay', fixVal);
        if (restDur) localStorage.setItem('system_taha_rest_duration', restDur);
        if (restFreq) localStorage.setItem('system_taha_rest_frequency', restFreq);
    } catch (e) {}
}

function switchTemplateMode(mode) {
    currentTemplateMode = mode;
    const btnRot = document.getElementById('btn-mode-rotating');
    const btnSin = document.getElementById('btn-mode-single');
    const contRot = document.getElementById('container-rotating-templates');
    const contSin = document.getElementById('container-single-template');

    if (mode === 'rotating') {
        if (btnRot) {
            btnRot.className = 'template-mode-btn active px-3.5 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all bg-primary-container text-on-primary-container shadow-sm';
        }
        if (btnSin) {
            btnSin.className = 'template-mode-btn px-3.5 py-1.5 rounded-lg text-xs font-medium text-on-surface-variant hover:text-on-surface flex items-center gap-1.5 transition-all';
        }
        if (contRot) contRot.classList.remove('hidden');
        if (contSin) contSin.classList.add('hidden');
        renderRotatingTemplateCards();
    } else {
        if (btnSin) {
            btnSin.className = 'template-mode-btn active px-3.5 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all bg-primary-container text-on-primary-container shadow-sm';
        }
        if (btnRot) {
            btnRot.className = 'template-mode-btn px-3.5 py-1.5 rounded-lg text-xs font-medium text-on-surface-variant hover:text-on-surface flex items-center gap-1.5 transition-all';
        }
        if (contRot) contRot.classList.add('hidden');
        if (contSin) contSin.classList.remove('hidden');
    }

    saveSettingsToLocalStorage();
    renderRecipientTable();
    updateDelayPatternBadge();
    updateRotationSummary();
}

function renderRotatingTemplateCards() {
    const container = document.getElementById('rotating-cards-container');
    if (!container) return;

    const count = rotatingTemplates.length;
    const colorStyles = [
        { bg: 'bg-emerald-500/20', text: 'text-emerald-400', border: 'border-emerald-500/30' },
        { bg: 'bg-cyan-500/20', text: 'text-cyan-400', border: 'border-cyan-500/30' },
        { bg: 'bg-indigo-500/20', text: 'text-indigo-400', border: 'border-indigo-500/30' },
        { bg: 'bg-amber-500/20', text: 'text-amber-400', border: 'border-amber-500/30' },
        { bg: 'bg-purple-500/20', text: 'text-purple-400', border: 'border-purple-500/30' }
    ];

    container.innerHTML = rotatingTemplates.map((tmpl, idx) => {
        const num = idx + 1;
        const style = colorStyles[idx % colorStyles.length];
        const canDelete = count > 2;

        return `
            <div class="bg-surface-container/60 border border-outline-variant/30 rounded-2xl p-4 space-y-3 transition-all hover:border-outline-variant/60" id="rotating-card-${idx}">
                <div class="flex flex-wrap items-center justify-between gap-2 border-b border-outline-variant/20 pb-2.5">
                    <div class="flex items-center gap-2.5">
                        <span class="w-7 h-7 rounded-lg ${style.bg} ${style.text} flex items-center justify-center font-mono font-extrabold text-xs border ${style.border}">
                            #${num}
                        </span>
                        <div>
                            <span class="text-xs font-bold text-on-surface flex items-center gap-2">
                                Message #${num}
                                <span class="text-[10px] font-mono text-on-surface-variant font-semibold bg-surface-container-highest px-2 py-0.5 rounded">
                                    Assigned to Contacts: #${num}, #${num + count}, #${num + 2 * count}, #${num + 3 * count}...
                                </span>
                            </span>
                        </div>
                    </div>

                    <div class="flex items-center gap-2">
                        <button type="button" onclick="insertSpintaxRotating(${idx})" class="text-[11px] text-primary hover:underline font-bold flex items-center gap-1 px-2 py-1 rounded bg-primary/10">
                            <span class="material-symbols-outlined text-[14px]">shuffle</span> Spintax
                        </button>
                        ${canDelete ? `
                            <button type="button" onclick="removeRotatingTemplateCard(${idx})" class="text-xs text-error/80 hover:text-error p-1.5 rounded-lg hover:bg-error-container/20 transition-all" title="Remove this message from rotation">
                                <span class="material-symbols-outlined text-[18px]">delete</span>
                            </button>
                        ` : ''}
                    </div>
                </div>

                <!-- Variable Chips for Card -->
                <div class="flex flex-wrap items-center gap-1.5">
                    <span class="text-[9px] font-bold text-on-surface-variant uppercase mr-1">Variables:</span>
                    <button type="button" onclick="insertTemplateVarRotating(${idx}, '{name}')" class="text-[11px] bg-surface-container hover:bg-primary/20 hover:text-primary px-2 py-0.5 rounded-md text-on-surface font-mono border border-outline-variant/30 transition-all">{name}</button>
                    <button type="button" onclick="insertTemplateVarRotating(${idx}, '{phone}')" class="text-[11px] bg-surface-container hover:bg-primary/20 hover:text-primary px-2 py-0.5 rounded-md text-on-surface font-mono border border-outline-variant/30 transition-all">{phone}</button>
                    <button type="button" onclick="insertTemplateVarRotating(${idx}, '{date}')" class="text-[11px] bg-surface-container hover:bg-primary/20 hover:text-primary px-2 py-0.5 rounded-md text-on-surface font-mono border border-outline-variant/30 transition-all">{date}</button>
                    <button type="button" onclick="insertTemplateVarRotating(${idx}, '{time}')" class="text-[11px] bg-surface-container hover:bg-primary/20 hover:text-primary px-2 py-0.5 rounded-md text-on-surface font-mono border border-outline-variant/30 transition-all">{time}</button>
                </div>

                <!-- Textarea -->
                <textarea id="rot-template-${idx}" rows="3" oninput="updateRotatingTemplate(${idx}, this.value)" class="w-full bg-surface-container border border-outline-variant/40 p-3 rounded-xl text-xs text-on-surface focus:border-primary focus:ring-1 focus:ring-primary outline-none resize-none font-sans leading-relaxed" placeholder="Type template message #${num}...">${escapeHtml(tmpl)}</textarea>

                <div class="flex items-center justify-between text-[11px] text-on-surface-variant font-mono">
                    <span id="rot-char-count-${idx}">${tmpl.length} chars</span>
                    <span class="text-[10px] text-primary/70 cursor-pointer hover:underline" onclick="previewRotatingCard(${idx})">Preview Personalization</span>
                </div>
            </div>
        `;
    }).join('');

    const countLabel = document.getElementById('rotating-count-label');
    if (countLabel) countLabel.textContent = `${count} Templates Active in Rotation`;

    updateRotationSummary();
}

function escapeHtml(text) {
    if (!text) return '';
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function updateRotatingTemplate(idx, val) {
    if (idx >= 0 && idx < rotatingTemplates.length) {
        rotatingTemplates[idx] = val;
        const charCount = document.getElementById(`rot-char-count-${idx}`);
        if (charCount) charCount.textContent = `${val.length} chars`;
        saveSettingsToLocalStorage();
    }
}

function addRotatingTemplateCard() {
    const num = rotatingTemplates.length + 1;
    rotatingTemplates.push(`Hello {name}, we would like to provide an update regarding your appointment. Best regards.`);
    saveSettingsToLocalStorage();
    renderRotatingTemplateCards();
    renderRecipientTable();
    updateDelayPatternBadge();
    showToast(`Message #${num} added to rotation pool successfully!`, 'success');
}

function removeRotatingTemplateCard(idx) {
    if (rotatingTemplates.length <= 2) {
        showToast('You must keep at least 2 templates for cyclic rotation.', 'warning');
        return;
    }
    rotatingTemplates.splice(idx, 1);
    saveSettingsToLocalStorage();
    renderRotatingTemplateCards();
    renderRecipientTable();
    updateDelayPatternBadge();
    showToast('Template removed and rotation cycle updated.', 'info');
}

function insertTemplateVarRotating(idx, varName) {
    const textarea = document.getElementById(`rot-template-${idx}`);
    if (!textarea) return;
    const start = textarea.selectionStart || textarea.value.length;
    const end = textarea.selectionEnd || textarea.value.length;
    textarea.value = textarea.value.substring(0, start) + varName + textarea.value.substring(end);
    textarea.focus();
    textarea.setSelectionRange(start + varName.length, start + varName.length);
    updateRotatingTemplate(idx, textarea.value);
}

function insertSpintaxRotating(idx) {
    const textarea = document.getElementById(`rot-template-${idx}`);
    if (!textarea) return;
    const sample = " {Hello|Hi|Dear} ";
    const start = textarea.selectionStart || textarea.value.length;
    textarea.value = textarea.value.substring(0, start) + sample + textarea.value.substring(start);
    textarea.focus();
    updateRotatingTemplate(idx, textarea.value);
}

function previewRotatingCard(idx) {
    if (rotatingTemplates[idx]) {
        let msg = rotatingTemplates[idx];
        msg = msg.replace(/{name}/gi, 'John Doe');
        msg = msg.replace(/{phone}/gi, '+1234567890');
        msg = msg.replace(/{date}/gi, new Date().toLocaleDateString('en-US'));
        msg = msg.replace(/{time}/gi, '05:00 PM');
        alert(`Message #${idx + 1} Preview:\n\n${msg}`);
    }
}

function updateRotationSummary() {
    const summaryChips = document.getElementById('rotation-summary-chips');
    if (!summaryChips) return;

    if (!slicedBatchRecords || slicedBatchRecords.length === 0) {
        summaryChips.innerHTML = `<span class="text-on-surface-variant font-mono text-[11px]">Load contacts to view rotation distribution</span>`;
        return;
    }

    const tCount = (currentTemplateMode === 'rotating' && rotatingTemplates.length > 0) ? rotatingTemplates.length : 1;
    const counts = new Array(tCount).fill(0);
    const colors = ['emerald', 'cyan', 'indigo', 'amber', 'purple'];

    let activeIdx = 0;
    slicedBatchRecords.forEach(rec => {
        if (!rec.status || (!rec.status.startsWith('Skipped') && !rec.status.startsWith('Failed'))) {
            counts[activeIdx % tCount]++;
            rec.templateNum = (activeIdx % tCount) + 1;
            activeIdx++;
        }
    });

    if (currentTemplateMode === 'rotating') {
        summaryChips.innerHTML = counts.map((c, i) => {
            const color = colors[i % colors.length];
            return `<span class="px-2.5 py-1 rounded-lg text-[10px] font-bold bg-${color}-500/15 text-${color}-400 border border-${color}-500/30 font-mono">
                Message #${i + 1}: ${c} contacts
            </span>`;
        }).join('') + `<span class="text-on-surface-variant font-mono text-[10px]">(Total: ${activeIdx} contacts)</span>`;
    } else {
        summaryChips.innerHTML = `<span class="px-2.5 py-1 rounded-lg text-[10px] font-bold bg-primary/15 text-primary border border-primary/30 font-mono">Single template for all contacts (${activeIdx} contacts)</span>`;
    }
}

function switchDelayMode(mode) {
    currentDelayMode = mode;
    const btnRand = document.getElementById('btn-delay-mode-random');
    const btnFix = document.getElementById('btn-delay-mode-fixed');
    const contRand = document.getElementById('delay-random-container');
    const contFix = document.getElementById('delay-fixed-container');

    if (mode === 'random') {
        if (btnRand) {
            btnRand.className = 'delay-mode-tab active py-2 px-3 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-all bg-primary-container text-on-primary-container shadow-sm';
        }
        if (btnFix) {
            btnFix.className = 'delay-mode-tab py-2 px-3 rounded-lg text-xs font-semibold text-on-surface-variant hover:text-on-surface flex items-center justify-center gap-1.5 transition-all';
        }
        if (contRand) contRand.classList.remove('hidden');
        if (contFix) contFix.classList.add('hidden');
    } else {
        if (btnFix) {
            btnFix.className = 'delay-mode-tab active py-2 px-3 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-all bg-primary-container text-on-primary-container shadow-sm';
        }
        if (btnRand) {
            btnRand.className = 'delay-mode-tab py-2 px-3 rounded-lg text-xs font-semibold text-on-surface-variant hover:text-on-surface flex items-center justify-center gap-1.5 transition-all';
        }
        if (contRand) contRand.classList.add('hidden');
        if (contFix) contFix.classList.remove('hidden');
    }

    onDelayConfigChange();
    saveSettingsToLocalStorage();
}

function applyDelayPreset(min, max, btnElem) {
    switchDelayMode('random');
    const minInput = document.getElementById('delay-min');
    const maxInput = document.getElementById('delay-max');
    const rangeInput = document.getElementById('range-delay');

    if (minInput) minInput.value = min;
    if (maxInput) maxInput.value = max;
    if (rangeInput) rangeInput.value = min;

    document.querySelectorAll('.speed-mode-btn').forEach(b => {
        b.classList.remove('active', 'border-primary', 'bg-primary/15', 'ring-2', 'ring-primary/30');
    });

    if (btnElem) {
        btnElem.classList.add('active', 'border-primary', 'bg-primary/15', 'ring-2', 'ring-primary/30');
    }

    onDelayConfigChange();
    showToast(`Applied safety preset: ${min} to ${max}s random`, 'success');
}

function onDelayConfigChange() {
    const badge = document.getElementById('delay-value-badge');
    const minInput = document.getElementById('delay-min');
    const maxInput = document.getElementById('delay-max');
    const rangeInput = document.getElementById('range-delay');

    if (currentDelayMode === 'random') {
        const minVal = minInput ? minInput.value : 8;
        const maxVal = maxInput ? maxInput.value : 16;
        if (badge) badge.textContent = `${minVal} - ${maxVal}s Random`;
    } else {
        const fixVal = rangeInput ? rangeInput.value : 8;
        if (badge) badge.textContent = `${fixVal} SECONDS`;
    }

    updateDelayPatternBadge();
    saveSettingsToLocalStorage();
}

function toggleBatchRestUI() {
    const chk = document.getElementById('toggle-batch-rest');
    const box = document.getElementById('batch-rest-inputs');
    if (!chk) return;
    isBatchRestEnabled = chk.checked;
    if (box) {
        if (isBatchRestEnabled) box.classList.remove('hidden');
        else box.classList.add('hidden');
    }
    saveSettingsToLocalStorage();
    updateDelayPatternBadge();
}

function updateDelayPatternBadge() {
    const delayPatternText = document.getElementById('delay-pattern-text');
    if (!delayPatternText) return;

    let text = '';
    if (currentDelayMode === 'random') {
        const minVal = document.getElementById('delay-min')?.value || 8;
        const maxVal = document.getElementById('delay-max')?.value || 16;
        text = `Random (${minVal}s - ${maxVal}s)`;
    } else {
        const fixVal = document.getElementById('range-delay')?.value || 8;
        const jitt = document.getElementById('toggle-jitter')?.checked;
        text = `${fixVal}s ${jitt ? '+ Jitter' : 'Fixed'}`;
    }

    if (currentTemplateMode === 'rotating') {
        text += ` • Rotate ${rotatingTemplates.length} templates`;
    } else {
        text += ` • Single Template`;
    }

    if (isBatchRestEnabled) {
        const freq = document.getElementById('rest-frequency')?.value || 20;
        const dur = document.getElementById('rest-duration')?.value || 60;
        text += ` [Break ${dur}s every ${freq}]`;
    }

    delayPatternText.textContent = text;
}
// 1. Sidebar Collapse & SPA Navigation
// ==========================================
const sidebar = document.getElementById('sidebar');
const topHeader = document.getElementById('top-header');
const mainContentWrapper = document.getElementById('main-content-wrapper');
const sidebarToggleBtn = document.getElementById('sidebar-toggle-btn');
let isSidebarCollapsed = false;

if (sidebarToggleBtn) {
    sidebarToggleBtn.addEventListener('click', () => {
        isSidebarCollapsed = !isSidebarCollapsed;
        if (isSidebarCollapsed) {
            sidebar.classList.remove('w-[280px]');
            sidebar.classList.add('w-[80px]');
            topHeader.classList.remove('left-[280px]');
            topHeader.classList.add('left-[80px]');
            mainContentWrapper.classList.remove('pl-[280px]');
            mainContentWrapper.classList.add('pl-[80px]');
            document.querySelectorAll('.sidebar-text').forEach(el => el.classList.add('hidden'));
            sidebarToggleBtn.textContent = 'menu';
        } else {
            sidebar.classList.remove('w-[80px]');
            sidebar.classList.add('w-[280px]');
            topHeader.classList.remove('left-[80px]');
            topHeader.classList.add('left-[280px]');
            mainContentWrapper.classList.remove('pl-[80px]');
            mainContentWrapper.classList.add('pl-[280px]');
            document.querySelectorAll('.sidebar-text').forEach(el => el.classList.remove('hidden'));
            sidebarToggleBtn.textContent = 'menu_open';
        }
    });
}

function switchMainTab(tabId, btnElem) {
    document.querySelectorAll('.page-view').forEach(view => view.classList.add('hidden'));
    
    const targetView = document.getElementById(`view-${tabId}`);
    if (targetView) targetView.classList.remove('hidden');

    document.querySelectorAll('.nav-tab-btn').forEach(btn => {
        btn.classList.remove('active', 'bg-primary-container', 'text-on-primary-container', 'font-semibold', 'shadow-sm');
        btn.classList.add('text-on-surface-variant', 'font-medium');
    });

    if (btnElem) {
        btnElem.classList.add('active', 'bg-primary-container', 'text-on-primary-container', 'font-semibold', 'shadow-sm');
        btnElem.classList.remove('text-on-surface-variant', 'font-medium');
    }

    if (tabId === 'contacts') {
        const mirror = document.getElementById('contacts-table-mirror');
        const originalTable = document.getElementById('recipient-table');
        if (mirror && originalTable) {
            mirror.innerHTML = originalTable.outerHTML;
        }
    }

    if (tabId === 'attendance-mentions') {
        initAbsentTab();
        if (typeof renderOnlineSheetList === 'function') renderOnlineSheetList();
    }

    if (tabId === 'group-checker') {
        if (typeof initGroupCheckerTab === 'function') initGroupCheckerTab();
    }

    if (tabId === 'payment') {
        if (typeof initPaymentTab === 'function') initPaymentTab();
    }
}

// Time Filter Change Handler (Current Batch / 30 Days / Quarterly / Custom)
function setTimeFilter(mode, btnElem) {
    activeTimeFilter = mode;
    document.querySelectorAll('.time-filter-btn').forEach(btn => {
        btn.classList.remove('bg-primary', 'text-on-primary', 'shadow-lg', 'shadow-primary/20');
        btn.classList.add('text-on-surface-variant', 'hover:text-on-surface');
    });

    if (btnElem) {
        btnElem.classList.add('bg-primary', 'text-on-primary', 'shadow-lg', 'shadow-primary/20');
        btnElem.classList.remove('text-on-surface-variant', 'hover:text-on-surface');
    }

    addLog(`Switched time filter to: ${mode.toUpperCase()}`, 'system');
    updateKPIStats();
    updateChartsRealtime();
}

// Template Presets & Spintax
function useTemplatePreset(key) {
    if (PRESET_TEMPLATES[key]) {
        messageTemplateInput.value = PRESET_TEMPLATES[key];
        addLog(`Applied template preset: ${key.toUpperCase()}`, 'system');
    }
}

function insertSpintaxSample() {
    const cur = messageTemplateInput.value;
    messageTemplateInput.value = cur + " {Hello|Hi|Greetings}";
}

function quickAdvanceRange(step) {
    if (!allLoadedRecords || allLoadedRecords.length === 0) return;
    let fromVal = parseInt(rangeFromInput.value, 10) || 1;
    let toVal = parseInt(rangeToInput.value, 10) || step;

    fromVal = toVal + 1;
    toVal = Math.min(allLoadedRecords.length, fromVal + step - 1);

    if (fromVal > allLoadedRecords.length) {
        fromVal = 1;
        toVal = Math.min(allLoadedRecords.length, step);
    }

    rangeFromInput.value = fromVal;
    rangeToInput.value = toVal;
    applyRangeFilter();
    addLog(`Advanced batch range to #${fromVal} - #${toVal}`, 'system');
}

function setAutoBatchMode(isAuto) {
    const btnAuto = document.getElementById('btn-range-auto');
    const btnManual = document.getElementById('btn-range-manual');
    if (isAuto) {
        if (btnAuto) {
            btnAuto.className = 'range-mode-tab active py-1.5 px-3 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-all bg-primary-container text-on-primary-container shadow-sm';
        }
        if (btnManual) {
            btnManual.className = 'range-mode-tab py-1.5 px-3 rounded-lg text-xs font-semibold text-on-surface-variant hover:text-on-surface flex items-center justify-center gap-1.5 transition-all';
        }
        if (rangeFromInput) rangeFromInput.value = 1;
        if (rangeToInput) rangeToInput.value = 100;
        applyRangeFilter();
        addLog('Set batch range to: 1 - 100 (Default Full Batch)', 'system');
    } else {
        if (btnManual) {
            btnManual.className = 'range-mode-tab active py-1.5 px-3 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-all bg-primary-container text-on-primary-container shadow-sm';
        }
        if (btnAuto) {
            btnAuto.className = 'range-mode-tab py-1.5 px-3 rounded-lg text-xs font-semibold text-on-surface-variant hover:text-on-surface flex items-center justify-center gap-1.5 transition-all';
        }
    }
}
window.setAutoBatchMode = setAutoBatchMode;

// Dynamic Group Management
function getActiveGroupName() {
    const saved = localStorage.getItem('activeCampaignGroupName');
    if (saved && saved.trim()) return saved.trim();
    const inputVal = document.getElementById('dash-group-name-input')?.value?.trim();
    if (inputVal) return inputVal;
    const modalVal = document.getElementById('import-group-name')?.value?.trim();
    if (modalVal) return modalVal;
    return 'Group-01';
}

function setActiveGroupName(name, updateInputs = true, showNotification = false) {
    const cleanName = (name && name.trim()) ? name.trim() : 'Group-01';
    localStorage.setItem('activeCampaignGroupName', cleanName);

    const dashInput = document.getElementById('dash-group-name-input');
    const dashBadge = document.getElementById('dash-group-name-badge');
    const auditBadge = document.getElementById('dash-audit-group-badge');
    const confBadge = document.getElementById('conf-group-badge');
    const importInput = document.getElementById('import-group-name');

    if (dashInput && updateInputs && dashInput.value !== cleanName) dashInput.value = cleanName;
    if (dashBadge) dashBadge.textContent = cleanName;
    if (auditBadge) auditBadge.textContent = cleanName;
    if (confBadge) confBadge.textContent = cleanName;
    if (importInput && updateInputs && importInput.value !== cleanName) importInput.value = cleanName;

    if (allLoadedRecords && allLoadedRecords.length > 0) {
        allLoadedRecords.forEach(r => {
            if (!r.customGroup) r.groupName = cleanName;
        });
    }
    if (slicedBatchRecords && slicedBatchRecords.length > 0) {
        slicedBatchRecords.forEach(r => {
            if (!r.customGroup) r.groupName = cleanName;
        });
    }

    renderAuditDiagnosticsTable();
    showActiveGroupPulse();

    if (showNotification) {
        showToast(`Group name activated: ${cleanName}`, 'success');
        addLog(`Active group name set to: ${cleanName}`, 'system');
    }
}

function activateCurrentGroupName() {
    const input = document.getElementById('dash-group-name-input');
    const val = input ? input.value.trim() : '';
    setActiveGroupName(val || 'Group-01', true, true);
}
window.activateCurrentGroupName = activateCurrentGroupName;
window.setActiveGroupName = setActiveGroupName;
window.getActiveGroupName = getActiveGroupName;

function showActiveGroupPulse() {
    const ind = document.getElementById('dash-group-active-indicator');
    if (ind) {
        ind.classList.remove('active-glow-pulse');
        void ind.offsetWidth;
        ind.classList.add('active-glow-pulse');
    }
}

// Micro Pulse Animation for Metric Numbers
function setStatWithPulse(element, value) {
    if (!element) return;
    const strVal = String(value);
    if (element.textContent !== strVal) {
        element.textContent = strVal;
        element.classList.remove('number-pulse');
        void element.offsetWidth;
        element.classList.add('number-pulse');
    }
}

// Live update for Dashboard Column Stats
function updateDashboardMiniStats() {
    const list = (slicedBatchRecords && slicedBatchRecords.length > 0) ? slicedBatchRecords : (allLoadedRecords || []);
    const sent = list.filter(r => r.status && r.status.includes('Sent')).length;
    const failed = list.filter(r => r.status && (r.status.includes('Failed') || r.status.includes('No WhatsApp') || r.status.includes('Invalid'))).length;
    const skipped = list.filter(r => r.status && r.status.includes('Skipped')).length;
    const pending = list.filter(r => !r.status || r.status.includes('Pending')).length;

    const statDelivered = document.getElementById('dash-stat-delivered');
    const statIssues = document.getElementById('dash-stat-issues');
    const statSkipped = document.getElementById('dash-stat-skipped');
    const statPending = document.getElementById('dash-stat-pending');

    setStatWithPulse(statDelivered, sent);
    setStatWithPulse(statIssues, failed);
    setStatWithPulse(statSkipped, skipped);
    setStatWithPulse(statPending, pending);

    const progCounts = document.getElementById('dash-progress-counts');
    const progPct = document.getElementById('dash-progress-pct');
    const progFill = document.getElementById('dash-progress-fill');
    
    if (!window.isDispatchJobRunning) {
        const total = list.length;
        const processed = sent + failed + skipped;
        const pct = total > 0 ? Math.round((processed / total) * 100) : 0;

        if (progCounts) progCounts.textContent = `${processed} / ${total} Contacts Dispatched`;
        if (progPct) progPct.textContent = `${pct}%`;
        if (progFill) progFill.style.width = `${pct}%`;
    }
}

// ==========================================
// 2. Import Modal Mode Switcher

// Anti-Spam & Safety Delay Controls
function setSafetyDelay(sec) {
    const input = document.getElementById('range-delay');
    const badge = document.getElementById('delay-value-badge');
    if (input) input.value = sec;
    if (badge) badge.textContent = `${sec} SECONDS`;
    showToast(`Safety delay updated to ${sec}s per message`, 'success');
}

function selectSpeedMode(btn, sec) {
    document.querySelectorAll('.speed-mode-btn').forEach(b => {
        b.classList.remove('active', 'border-primary', 'bg-primary/15', 'ring-2', 'ring-primary/30', 'border-amber-400', 'bg-amber-400/15', 'ring-amber-400/30', 'border-indigo-400', 'bg-indigo-400/15', 'ring-indigo-400/30');
        b.classList.add('border-outline-variant/30', 'bg-surface-container');
    });

    if (btn) {
        btn.classList.remove('border-outline-variant/30', 'bg-surface-container');
        btn.classList.add('active', 'ring-2');
        if (sec <= 5) {
            btn.classList.add('border-amber-400', 'bg-amber-400/15', 'ring-amber-400/30');
        } else if (sec <= 10) {
            btn.classList.add('border-primary', 'bg-primary/15', 'ring-primary/30');
        } else {
            btn.classList.add('border-indigo-400', 'bg-indigo-400/15', 'ring-indigo-400/30');
        }
    }

    setSafetyDelay(sec);
}

function filterContactsTable() {
    const input = document.getElementById('contacts-search-input');
    if (input) {
        activeSearchQuery = input.value.toLowerCase().trim();
        renderRecipientTable();
        updateKPIStats();
    }
}

function insertTemplateVar(variableName) {
    const textarea = document.getElementById('message-template');
    if (!textarea) return;
    const start = textarea.selectionStart || textarea.value.length;
    const end = textarea.selectionEnd || textarea.value.length;
    textarea.value = textarea.value.substring(0, start) + variableName + textarea.value.substring(end);
    textarea.focus();
    textarea.setSelectionRange(start + variableName.length, start + variableName.length);
    updateTemplateLivePreview();
}

function updateTemplateLivePreview() {
    const textarea = document.getElementById('message-template');
    const preview = document.getElementById('template-live-preview');
    if (!textarea || !preview) return;

    let text = textarea.value || 'Hello {name}, your appointment is confirmed!';
    // Evaluate spintax {A|B}
    text = text.replace(/\{([^{}]+)\}/g, (match, contents) => {
        if (contents.includes('|')) {
            const options = contents.split('|');
            return options[0];
        }
        if (contents === 'name') return 'John Doe';
        if (contents === 'phone') return '+201000000000';
        if (contents === 'date') return new Date().toLocaleDateString('en-US');
        if (contents === 'time') return '04:00 PM';
        return match;
    });

    preview.textContent = text;
}

