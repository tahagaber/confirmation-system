const express = require('express');
const cors = require('cors');
const path = require('path');
const QRCode = require('qrcode');

const state = require('./src/state');
const { createWhatsAppClient } = require('./src/services/whatsapp');
const messagingRoutes = require('./src/routes/messagingRoutes');
const onlineSheetRoutes = require('./src/routes/onlineSheetRoutes');
const checkerRoutes = require('./src/routes/checkerRoutes');
const paymentRoutes = require('./src/routes/paymentRoutes');

const { app, server, io, PORT } = state;

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Initialize WhatsApp Web Client
createWhatsAppClient();

// Mount modular API routes
app.use(messagingRoutes);
app.use(onlineSheetRoutes);
app.use(checkerRoutes);
app.use(paymentRoutes);

// Global Error Handler
app.use((err, req, res, next) => {
    console.error('Unhandled express error:', err);
    res.status(500).json({ error: err.message || 'Server error occurred.' });
});

// Socket.io Events
io.on('connection', async (socket) => {
    if (state.wwebStatus === 'qr' && state.lastQrCode) {
        try {
            const qrDataUrl = await QRCode.toDataURL(state.lastQrCode, { width: 300, margin: 2 });
            socket.emit('whatsapp-status', { status: state.wwebStatus, qr: state.lastQrCode, qrDataUrl });
        } catch (err) {
            socket.emit('whatsapp-status', { status: state.wwebStatus, qr: state.lastQrCode });
        }
    } else {
        socket.emit('whatsapp-status', { status: state.wwebStatus, qr: state.lastQrCode });
    }
    socket.emit('job-status', { type: 'sync', job: state.currentJob });

    socket.on('control-job', (action) => {
        if (!state.currentJob.isRunning) return;

        if (action === 'pause') {
            state.currentJob.isPaused = true;
            io.emit('job-status', { type: 'paused', job: state.currentJob, log: '⏸️ Batch job paused by user.' });
        } else if (action === 'resume') {
            state.currentJob.isPaused = false;
            io.emit('job-status', { type: 'resume', job: state.currentJob, log: '▶️ Batch job resumed by user.' });
        } else if (action === 'stop') {
            state.currentJob.isRunning = false;
            io.emit('job-status', { type: 'stopped', job: state.currentJob, log: '⏹️ Batch job stopped by user.' });
        }
    });
});

// Run Server
server.listen(PORT, () => {
    console.log(`\n${'='.repeat(54)}`);
    console.log(`🚀 System Taha: WhatsApp Sender Pro`);
    console.log(`   Dashboard: http://localhost:${PORT}`);
    console.log(`${'='.repeat(54)}\n`);
});
