const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const { createApp } = require('../server');

const executablePath = process.env.CHROMIUM_PATH || (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : '/usr/bin/chromium');

test('live page survives a reload while the server is down, then says it is offline', async () => {
    const renderer = { status: () => ({}), close: async () => {} };
    const app = createApp({ env: { SIGNAGE_DEMO: 'true' }, renderer });
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const browser = await chromium.launch({ executablePath, headless: true });
    try {
        const page = await browser.newPage();
        await page.goto('http://127.0.0.1:' + server.address().port + '/');
        await page.evaluate(() => navigator.serviceWorker.ready);
        await page.waitForFunction(() => navigator.serviceWorker.controller);
        await page.reload({ waitUntil: 'load' });
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
        await page.clock.install();
        await page.reload({ waitUntil: 'load' });
        assert.equal((await page.locator('.figure').first().innerText()).trim(), '78');
        for (let i = 0; i < 3; i++) {
            const failed = page.waitForEvent('requestfailed', request => request.url().includes('/render/'));
            await page.clock.runFor(60000); await failed;
        }
        await page.waitForFunction(() => document.getElementById('sources').textContent.includes('เชื่อมต่อไม่ได้'));
    } finally { await browser.close(); if (server.listening) await new Promise(resolve => server.close(resolve)); }
});
