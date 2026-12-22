const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const { createRenderer } = require('../lib/renderer');
const { createSources } = require('../lib/data');
const { createApp, loadDisplays } = require('../server');

test('renderer coalesces requests and retains a completed frame after capture failure', async () => {
    let now = Date.now(), captures = 0, fail = false, contexts = 0;
    const env = { SIGNAGE_DEMO: 'true' };
    const { displays } = loadDisplays(env);
    const browser = { isConnected: () => true, close: async () => {}, newContext: async () => ({
        route: async () => {}, close: async () => { contexts--; },
        newPage: async () => { contexts++; return { setDefaultTimeout() {}, setContent: async () => {}, waitForFunction: async () => {}, evaluate: async () => true, screenshot: async () => { captures++; if (fail) throw Error('Test capture failure'); return Buffer.from('test-png'); } }; }
    }) };
    const renderer = createRenderer({ sources: createSources({ env, now: () => now }), displays, env, now: () => now, launch: async () => browser });
    try {
        const frames = await Promise.all([renderer.get(displays[0]), renderer.get(displays[0]), renderer.get(displays[0])]);
        assert.equal(captures, 1); assert.equal(frames[0], frames[2]);
        now += 61000; fail = true;
        await assert.rejects(renderer.refresh(displays[0]));
        assert.equal((await renderer.get(displays[0])).buffer.toString(), 'test-png');
        fail = false;
        await renderer.refresh(displays[0]);
        assert.equal(contexts, 0);
    } finally { await renderer.close(); }
});

test('Chromium starts on the first request and closes when no panel is asking', async () => {
    let now = Date.parse('2026-12-22T03:00:00Z'), launches = 0, closes = 0;
    const env = { SIGNAGE_DEMO: 'true' };
    const { displays } = loadDisplays(env);
    const launch = async () => { launches++; return { isConnected: () => true, close: async () => { closes++; }, newContext: async () => ({ route: async () => {}, close: async () => {}, newPage: async () => ({ setDefaultTimeout() {}, setContent: async () => {}, waitForFunction: async () => {}, evaluate: async () => true, screenshot: async () => Buffer.from('png') }) }) }; };
    const renderer = createRenderer({ sources: createSources({ env, now: () => now }), displays, env, now: () => now, launch, refreshMs: 20, idleMs: 100 });
    const settle = () => new Promise(resolve => setTimeout(resolve, 80));
    try {
        renderer.start(); await settle();
        assert.equal(launches, 0);
        const first = await renderer.get(displays[0]);
        await settle(); assert.equal(closes, 0);
        now += 1000; await settle(); assert.equal(closes, 1);
        assert.notEqual((await renderer.get(displays[0])).generatedAt, first.generatedAt);
        assert.equal(launches, 2);
    } finally { await renderer.close(); }
});

test('real PNG rendering, script-free board, and player recovery without accumulating image URLs', async () => {
    const env = { SIGNAGE_DEMO: 'true', CHROMIUM_PATH: process.env.CHROMIUM_PATH || (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : '/usr/bin/chromium') };
    const { displays } = loadDisplays(env);
    const sources = createSources({ env });
    const renderer = createRenderer({ sources, displays, env });
    const app = createApp({ env, sources, renderer });
    const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    let browser;
    try {
        const base = 'http://127.0.0.1:' + server.address().port;
        const frame = await fetch(base + '/display/campus/frame.png');
        assert.equal(frame.status, 200); assert.equal(frame.headers.get('cache-control'), 'no-store');
        assert.ok(frame.headers.get('x-frame-generated-at'));
        const png = Buffer.from(await frame.arrayBuffer());
        assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
        assert.equal(png.readUInt32BE(16), 1920); assert.equal(png.readUInt32BE(20), 1080);
        assert.equal((await fetch(base + '/display/unknown/frame.png')).status, 404);
        browser = await chromium.launch({ executablePath: env.CHROMIUM_PATH, headless: true });
        const noJS = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 1920, height: 1080 } });
        const board = await noJS.newPage();
        await board.goto(base + '/preview/walkway');
        assert.equal(await board.locator('script').count(), 0);
        await board.locator('.qr').waitFor();
        assert.match(await board.locator('.primary').innerText(), /ฟิสิกส์/);
        assert.equal(await board.evaluate(() => document.documentElement.scrollWidth), 1920);
        await board.goto(base + '/preview/classroom');
        assert.ok(await board.locator('.subject').evaluate(el => parseFloat(getComputedStyle(el).fontSize)) >= 90);
        await noJS.close();
        const page = await browser.newPage();
        await page.clock.install();
        await page.addInitScript(() => {
            window.liveImageURLs = new Set();
            const create = URL.createObjectURL.bind(URL), revoke = URL.revokeObjectURL.bind(URL);
            URL.createObjectURL = blob => { const url = create(blob); window.liveImageURLs.add(url); return url; };
            URL.revokeObjectURL = url => { window.liveImageURLs.delete(url); revoke(url); };
        });
        let phase = 'fresh', requests = 0;
        await page.route('**/display/campus/frame.png?*', async route => {
            requests++;
            if (phase === 'failure') return route.fulfill({ status: 503, contentType: 'application/json', body: '{}' });
            await route.fulfill({ status: 200, contentType: 'image/png', body: png, headers: { 'X-Frame-Age-Seconds': phase === 'old' ? '180' : '0' } });
        });
        await page.goto(base + '/display/campus');
        await page.waitForFunction(() => document.getElementById('frame').src.startsWith('blob:'));
        const original = await page.locator('#frame').getAttribute('src');
        phase = 'failure';
        const retried = page.waitForResponse(response => response.status() === 503);
        await page.clock.runFor(30001); await retried;
        assert.equal(requests, 2); assert.equal(await page.locator('#frame').getAttribute('src'), original);
        phase = 'old'; await page.clock.runFor(15001);
        await page.waitForFunction(old => document.getElementById('frame').src !== old, original);
        assert.equal(await page.locator('#stale').isVisible(), true);
        assert.equal(await page.evaluate(() => window.liveImageURLs.size), 1);
        const oldFrame = await page.locator('#frame').getAttribute('src');
        phase = 'fresh'; await page.clock.runFor(30001);
        await page.waitForFunction(old => document.getElementById('frame').src !== old, oldFrame);
        assert.equal(await page.locator('#stale').isVisible(), false);
        assert.equal(await page.evaluate(() => window.liveImageURLs.size), 1);
    } finally {
        if (browser) await browser.close();
        await renderer.close();
        await new Promise(resolve => server.close(resolve));
    }
});
