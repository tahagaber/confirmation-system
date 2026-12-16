function initSettingsUI() {
    const savedMin = localStorage.getItem('system_taha_delay_min');
    const savedMax = localStorage.getItem('system_taha_delay_max');
    const savedFix = localStorage.getItem('system_taha_range_delay');
    const savedRestDur = localStorage.getItem('system_taha_rest_duration');
    const savedRestFreq = localStorage.getItem('system_taha_rest_frequency');

    if (savedMin && document.getElementById('delay-min')) document.getElementById('delay-min').value = savedMin;
    if (savedMax && document.getElementById('delay-max')) document.getElementById('delay-max').value = savedMax;
    if (savedFix && document.getElementById('range-delay')) document.getElementById('range-delay').value = savedFix;
    if (savedRestDur && document.getElementById('rest-duration')) document.getElementById('rest-duration').value = savedRestDur;
    if (savedRestFreq && document.getElementById('rest-frequency')) document.getElementById('rest-frequency').value = savedRestFreq;

    const restChk = document.getElementById('toggle-batch-rest');
    if (restChk) {
        restChk.checked = isBatchRestEnabled;
        toggleBatchRestUI();
    }

    switchDelayMode(currentDelayMode);
    switchTemplateMode(currentTemplateMode);
    renderRotatingTemplateCards();
    updateDelayPatternBadge();
    updateRotationSummary();
    renderAuditDiagnosticsTable();

    // Initialize active group name from localStorage or inputs
    const initialGroup = getActiveGroupName();
    setActiveGroupName(initialGroup, true, false);

    const dashGroupInput = document.getElementById('dash-group-name-input');
    if (dashGroupInput) {
        dashGroupInput.addEventListener('input', (e) => {
            setActiveGroupName(e.target.value, false, false);
        });
        dashGroupInput.addEventListener('change', (e) => {
            setActiveGroupName(e.target.value, true, true);
        });
        dashGroupInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                activateCurrentGroupName();
                dashGroupInput.blur();
            }
        });
    }

    const modalGroupNameInput = document.getElementById('import-group-name');
    if (modalGroupNameInput) {
        modalGroupNameInput.addEventListener('input', (e) => {
            setActiveGroupName(e.target.value, true, false);
        });
    }

    // End Row default to 100 always
    if (rangeToInput) {
        rangeToInput.value = 100;
    }
    if (rangeFromInput && !rangeFromInput.value) {
        rangeFromInput.value = 1;
    }

    // Restore saved Primary Google Sheet ID & Range (defaults to A:G)
    try {
        const savedSheetId = localStorage.getItem('system_taha_primary_sheet_id');
        if (savedSheetId) {
            currentSpreadsheetId = savedSheetId;
            if (spreadsheetIdInput && !spreadsheetIdInput.value) {
                spreadsheetIdInput.value = savedSheetId;
            }
        }
        if (sheetRangeInput) {
            const savedRange = localStorage.getItem('system_taha_sheet_range');
            sheetRangeInput.value = savedRange || 'A:G';
        }
    } catch (_) {}

    if (typeof updateCheckerSheetPill === 'function') {
        updateCheckerSheetPill();
    }

    startPrimarySheetAutoSync();
    updateDashboardMiniStats();
}

// Event listener for template input live preview & app initialization
document.addEventListener('DOMContentLoaded', () => {
    const textarea = document.getElementById('message-template');
    if (textarea) {
        textarea.addEventListener('input', updateTemplateLivePreview);
        updateTemplateLivePreview();
    }
    initSettingsUI();
});

// Also run immediately if DOM is already ready
if (document.readyState === 'complete' || document.readyState === 'interactive') {
    initSettingsUI();
}


// Init immediately or on DOMContentLoaded
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initOnlineSheet);
} else {
    initOnlineSheet();
}

