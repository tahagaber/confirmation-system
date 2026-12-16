const state = require('../state');

// Convert Arabic-Indic / Eastern Arabic numerals to ASCII digits
function toAsciiDigits(str) {
    if (!str) return '';
    return String(str)
        .replace(/[\u0660-\u0669]/g, ch => String(ch.charCodeAt(0) - 0x0660))
        .replace(/[\u06F0-\u06F9]/g, ch => String(ch.charCodeAt(0) - 0x06F0));
}

// Helper: Normalize Egyptian/International Phone Digits (without @c.us suffix)
function normalizePhoneDigits(phone) {
    if (!phone) return '';
    let cleaned = toAsciiDigits(phone).replace(/\D/g, '');
    if (cleaned.length === 0) return '';

    if (cleaned.startsWith('00')) {
        cleaned = cleaned.slice(2);
    }
    if (cleaned.startsWith('2001') && cleaned.length === 13) {
        cleaned = '20' + cleaned.slice(3);
    } else if (cleaned.startsWith('01') && cleaned.length === 11) {
        cleaned = '2' + cleaned;
    } else if (cleaned.startsWith('1') && cleaned.length === 10) {
        cleaned = '20' + cleaned;
    }

    return cleaned;
}

// Helper: Normalize Egyptian/International Phone Numbers
function normalizePhoneNumber(phone) {
    const cleaned = normalizePhoneDigits(phone);
    if (!cleaned) return null;
    return cleaned + '@c.us';
}

function normalizeUsername(val) {
    if (!val) return '';
    return String(val).trim().replace(/^@+/, '').toLowerCase();
}

function normalizeDisplayNameForMatch(val) {
    if (!val) return '';
    return toAsciiDigits(String(val))
        .replace(/[\u{1F000}-\u{1FAFF}\u2600-\u27BF~•★☆♥❤✨🔥✅❌⚠️]+/gu, ' ')
        .replace(/[\u064B-\u065F\u0670]/g, '')
        .replace(/[أإآٱ]/g, 'ا')
        .replace(/ة/g, 'ه')
        .replace(/ى/g, 'ي')
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
}

function normalizeLidValue(val) {
    if (!val) return { serialized: '', user: '' };
    const raw = String(val).trim().toLowerCase();
    if (!raw) return { serialized: '', user: '' };
    if (raw.endsWith('@lid')) {
        return { serialized: raw, user: raw.replace(/@lid$/, '') };
    }
    const digits = raw.replace(/\D/g, '');
    if (!digits) return { serialized: raw, user: raw };
    return { serialized: `${digits}@lid`, user: digits };
}

function formatLocalTimestamp(date = new Date()) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function resolveEffectiveSpreadsheetId(candidate) {
    const cleaned = extractSpreadsheetId(candidate);
    if (cleaned && cleaned !== 'Custom Batch List' && cleaned !== 'N/A' && !cleaned.includes('your-google-spreadsheet-id')) {
        return cleaned;
    }
    return state.activePrimarySpreadsheetId || '';
}


// Helper: Check if input target is a WhatsApp Group (Link or JID)
function isGroupTarget(phone) {
    if (!phone) return false;
    const str = String(phone).trim();
    return str.includes('chat.whatsapp.com') || str.endsWith('@g.us');
}


// Helper: Extract Spreadsheet ID from URL or return raw ID
function extractSpreadsheetId(val) {
    if (!val) return '';
    const match = String(val).match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
    return match ? match[1] : String(val).trim();
}


// Helper: Parse Spintax {Option 1|Option 2|Option 3}
function parseSpintax(text) {
    if (!text) return '';
    return text.replace(/\{([^{}]+)\}/g, (match, choices) => {
        const options = choices.split('|');
        if (options.length > 1) {
            return options[Math.floor(Math.random() * options.length)].trim();
        }
        return match;
    });
}


function normalizeGroupTitle(str) {
    if (!str) return '';
    return String(str)
        .replace(/[\u064B-\u0652]/g, '')
        .replace(/[أإآ]/g, 'ا')
        .replace(/ة/g, 'ه')
        .replace(/ى/g, 'ي')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
}


function extractInviteCodeFromLink(link) {
    if (!link) return '';
    const str = String(link).trim();
    const match = str.match(/chat\.whatsapp\.com\/([a-zA-Z0-9_-]+)/);
    return match ? match[1] : '';
}

module.exports = {
    toAsciiDigits,
    normalizePhoneDigits,
    normalizePhoneNumber,
    normalizeUsername,
    normalizeDisplayNameForMatch,
    normalizeLidValue,
    formatLocalTimestamp,
    resolveEffectiveSpreadsheetId,
    isGroupTarget,
    extractSpreadsheetId,
    parseSpintax,
    normalizeGroupTitle,
    extractInviteCodeFromLink
};
