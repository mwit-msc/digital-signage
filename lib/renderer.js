const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { chromium } = require('playwright-core');
const { renderBoard } = require('./templates');

// A small server can need well over 10 seconds for its first, cold frame.
const TIMEOUT = 45000;
// Frames are stills. Running the snow and rain animations would only burn CPU on software rendering.
const STILL = '<style>*,*::before,*::after{animation:none!important;transition:none!important}</style>';

function createRenderer({ sources, displays, env = process.env, now = Date.now, launch = options => chromium.launch(options), refreshMs = 60000, idleMs = 300000 } = {}) {
    const frames = new Map(), pending = new Map(), assets = new Map();
    const staticRoot = path.resolve(__dirname, '../static');
    let browser = null, renders = 0, queue = Promise.resolve(), timer = null, closed = false, lastFailure = null, lastRequest = 0;
    async function capture(html) {
        if (!browser?.isConnected() || renders >= 60) {
            if (browser) await browser.close().catch(() => {});
            browser = await launch({ headless: true, executablePath: env.CHROMIUM_PATH || (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : '/usr/bin/chromium'), timeout: TIMEOUT, args: ['--disable-dev-shm-usage'] });
            renders = 0;
        }
        const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1, javaScriptEnabled: false, serviceWorkers: 'block' });
        try {
            await context.route('**/*', async route => {
                const url = new URL(route.request().url());
                const file = path.resolve(staticRoot, '.' + decodeURIComponent(url.pathname));
                if (url.hostname !== 'signage.local' || !file.startsWith(staticRoot + path.sep) || !['/vendor/', '/assets/'].some(prefix => url.pathname.startsWith(prefix))) return route.abort();
                try {
                    if (!assets.has(file)) assets.set(file, await fs.readFile(file));
                    const types = { '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.webp': 'image/webp' };
                    await route.fulfill({ body: assets.get(file), contentType: types[path.extname(file)] || 'application/octet-stream' });
                } catch (error) { await route.abort(); }
            });
            const page = await context.newPage();
            page.setDefaultTimeout(TIMEOUT);
            await page.setContent(html.replace('<head>', '<head><base href="http://signage.local/">').replace('</head>', STILL + '</head>'), { waitUntil: 'load', timeout: TIMEOUT });
            // Timer polling keeps working when a headless/background page pauses RAF.
            await page.waitForFunction(() => document.fonts.status === 'loaded', null, { timeout: TIMEOUT, polling: 100 });
            const complete = await page.evaluate(() => Array.from(document.images).every(image => image.complete && image.naturalWidth > 0));
            if (!complete) throw new Error('Incomplete frame assets');
            const buffer = await page.screenshot({ type: 'png', timeout: TIMEOUT });
            renders++;
            return buffer;
        } finally { await context.close().catch(() => {}); }
    }
    function refresh(display) {
        if (closed) return Promise.reject(new Error('Renderer closed'));
        if (pending.has(display.id)) return pending.get(display.id);
        const task = queue.then(async () => {
            if (closed) throw new Error('Renderer closed');
            const state = await sources.state(display);
            const buffer = await capture(await renderBoard(state, display));
            const frame = { buffer, generatedAt: state.generatedAt, capturedAt: now(), etag: '"' + crypto.createHash('sha256').update(buffer).digest('hex') + '"' };
            frames.set(display.id, frame); lastFailure = null; return frame;
        });
        queue = task.catch(() => {}); pending.set(display.id, task);
        task.then(() => pending.delete(display.id), error => { pending.delete(display.id); lastFailure = { displayId: display.id, at: new Date(now()).toISOString(), error: error.name }; console.error('Frame generation failed for', display.id, error.message); });
        return task;
    }
    async function get(display) {
        lastRequest = now();
        const frame = frames.get(display.id);
        if (!frame) return refresh(display);
        const age = now() - frame.capturedAt;
        if (age < refreshMs) return frame;
        const next = refresh(display).catch(() => frame);
        // A panel that polls gets the last frame at once. After a quiet spell that frame is too old to show.
        return age < 2 * refreshMs ? frame : next;
    }
    // Frames are drawn when a panel asks. The live page never does, so Chromium only runs while it is needed.
    function start() {
        if (timer || closed) return;
        timer = setInterval(() => {
            if (!browser || now() - lastRequest < idleMs) return;
            queue = queue.then(async () => {
                if (!browser || now() - lastRequest < idleMs) return;
                const idle = browser; browser = null;
                await idle.close().catch(() => {});
            });
        }, Math.min(refreshMs, idleMs));
        timer.unref();
    }
    async function close() {
        closed = true; clearInterval(timer);
        if (browser) await browser.close().catch(() => {});
        await queue;
        if (browser) await browser.close().catch(() => {});
    }
    return { get, refresh, start, close, status: () => ({ profiles: displays.length, frames: frames.size, pending: pending.size, lastFailure, oldestFrameAgeSeconds: frames.size ? Math.floor((now() - Math.min(...[...frames.values()].map(frame => frame.capturedAt))) / 1000) : null }) };
}

module.exports = { createRenderer };
