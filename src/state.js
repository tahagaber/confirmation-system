const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const dotenv = require('dotenv');

dotenv.config();

const ROOT_DIR = path.resolve(__dirname, '..');
const PORT = process.env.PORT || 3000;

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
    cors: {
        origin: '*',
        methods: ['GET', 'POST']
    }
});

function extractSpreadsheetIdInit(val) {
    if (!val) return '';
    const match = String(val).match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
    return match ? match[1] : String(val).trim();
}

const defaultEnvSheet = (process.env.DEFAULT_SPREADSHEET_ID && !process.env.DEFAULT_SPREADSHEET_ID.includes('your-google-spreadsheet-id'))
    ? extractSpreadsheetIdInit(process.env.DEFAULT_SPREADSHEET_ID)
    : '';

const state = {
    ROOT_DIR,
    PORT,
    ONLINE_SHEET_ID: process.env.DEFAULT_SPREADSHEET_ID || '',
    app,
    server,
    io,
    wwebStatus: 'disconnected', // 'disconnected' | 'connecting' | 'qr' | 'ready'
    lastQrCode: '',
    wwebClient: null,
    activePrimarySpreadsheetId: defaultEnvSheet,
    isPrivateAbsentJobRunning: false,
    cancelPrivateAbsent: false,
    isCheckerInviteJobRunning: false,
    cancelCheckerInvite: false,
    currentJob: {
        isRunning: false,
        isPaused: false,
        spreadsheetId: '',
        range: '',
        messageTemplate: '',
        messageTemplates: [],
        rotationMode: false,
        safetyDelaySec: 8,
        minDelaySec: 8,
        maxDelaySec: 16,
        delayMode: 'random',
        useJitter: true,
        pauseAfterCount: 0,
        pauseDurationSec: 0,
        total: 0,
        sent: 0,
        failed: 0,
        skipped: 0,
        currentIndex: 0,
        list: []
    }
};

module.exports = state;
