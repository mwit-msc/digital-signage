const express = require('express');
const cors = require('cors');
const compression = require('compression');
const fs = require('node:fs');
const path = require('node:path');
const { createSources, aqiCategory } = require('./lib/data');
const { createRenderer } = require('./lib/renderer');
const { renderBoard, renderPlayer, renderDetails } = require('./lib/templates');

function loadDisplays(env) {
    const raw = JSON.parse(fs.readFileSync(env.DISPLAYS_FILE || path.join(__dirname, 'displays.json'), 'utf8'));
    if (!Array.isArray(raw) || !raw.length || raw.length > 10) throw new Error('Configure between 1 and 10 displays');
    const publicUrl = new URL(env.PUBLIC_URL || 'http://localhost:' + (env.PORT || 3000));
    const ids = new Set();
    const displays = raw.map(d => {
        if (!/^[a-z0-9-]{1,64}$/.test(d.id) || ids.has(d.id) || !['distance', 'walkway'].includes(d.profile) || !['conditions', 'schedule'].includes(d.kind)) throw new Error('Invalid display configuration');
        ids.add(d.id);
        const detailUrl = new URL(d.detailUrl || '/details/' + d.id, publicUrl);
        if (!['http:', 'https:'].includes(detailUrl.protocol) || detailUrl.username || detailUrl.password) throw new Error('Invalid public display URL');
        if (d.mwitLinkUrl && !/^https?:\/\//.test(d.mwitLinkUrl)) throw new Error('Invalid MWIT-Link URL');
        return { ...d, title: String(d.title || 'MWIT').slice(0, 100), detailUrl: detailUrl.toString() };
    });
    const classroomIds = [...new Set(displays.map(d => d.classroomId).filter(Boolean))];
    // Without the MWIT-LINK feed there is no timetable to show, so those screens show conditions.
    const hasSchedule = env.SIGNAGE_DEMO === 'true' || !!(env.MWIT_LINK_API && env.MWIT_LINK_API_KEY);
    const title = displays.find(d => d.kind === 'conditions')?.title || 'รายงานสภาพอากาศ';
    const active = hasSchedule ? displays : displays.map(d => d.kind === 'schedule' ? { ...d, kind: 'conditions', title } : d);
    return { displays: active, configured: displays, sourceEnv: { ...env, MWIT_LINK_CLASSROOM_IDS: classroomIds.join(',') } };
}

function createApp({ env = process.env, sources, renderer, now = Date.now } = {}) {
    const app = express();
    const { displays, configured, sourceEnv } = loadDisplays(env);
    sources ||= createSources({ env: sourceEnv, now });
    renderer ||= createRenderer({ sources, displays, env, now });
    const previews = createSources({ env: { SIGNAGE_DEMO: 'true' }, now });
    app.disable('x-powered-by');
    app.use(cors());
    app.use(compression());
    app.use((req, res, next) => { res.set('X-Content-Type-Options', 'nosniff'); next(); });
    const find = (req, res, list = displays) => {
        const display = list.find(d => d.id === req.params.id);
        if (!display) res.status(404).json({ error: 'Unknown display' });
        return display;
    };
    const home = displays.find(d => d.kind === 'conditions') || displays[0];
    app.get('/', async (req, res) => {
        res.set('Cache-Control', 'no-store').type('html').send(await renderBoard(await sources.state(home), home, { live: true }));
    });
    app.get('/health', (req, res) => res.json({ status: 'ok', renderer: renderer.status() }));
    app.get('/api/time', (req, res) => res.set('Cache-Control', 'no-store').type('text').send(new Date(now()).toISOString()));
    app.get('/api/displays/:id/state', async (req, res) => {
        const display = find(req, res); if (!display) return;
        res.set('Cache-Control', 'no-store').json(await sources.state(display));
    });
    app.get('/display/:id', (req, res) => {
        const display = find(req, res); if (!display) return;
        res.set('Cache-Control', 'no-store').type('html').send(renderPlayer(display));
    });
    app.get('/display/:id/frame.png', async (req, res) => {
        const display = find(req, res); if (!display) return;
        try {
            const frame = await renderer.get(display);
            res.set({ 'Cache-Control': 'no-store', 'X-Frame-Generated-At': frame.generatedAt, 'X-Frame-Age-Seconds': String(Math.max(0, Math.floor((now() - Date.parse(frame.generatedAt)) / 1000))), ETag: frame.etag });
            res.type('png').send(frame.buffer);
        } catch (error) { res.set({ 'Cache-Control': 'no-store', 'Retry-After': '15' }).status(503).json({ error: 'Frame temporarily unavailable' }); }
    });
    for (const route of ['/board/:id', '/render/:id']) app.get(route, async (req, res) => {
        const display = find(req, res); if (!display) return;
        res.set('Cache-Control', 'no-store').type('html').send(await renderBoard(await sources.state(display), display, { refresh: route.startsWith('/board') }));
    });
    app.get('/details/:id', async (req, res) => {
        const display = find(req, res); if (!display) return;
        res.set('Cache-Control', 'no-store').type('html').send(renderDetails(await sources.state(display), display));
    });
    // Try any conditions on sample data, e.g. /preview/campus?aqi=180&code=95 (WMO weather code).
    async function previewState(display, { aqi, code }) {
        const state = await previews.state(display);
        if (/^\d{1,3}$/.test(aqi)) { state.air.value = Number(aqi); state.air.category = aqiCategory(state.air.value); }
        if (/^\d{1,2}$/.test(code)) state.weather.code = Number(code);
        return state;
    }
    app.get('/preview/:id', async (req, res) => {
        const display = find(req, res, configured); if (!display) return;
        res.set('Cache-Control', 'no-store').type('html').send(await renderBoard(await previewState(display, req.query), display, { refresh: true }));
    });
    // Consistent fresh/cached shape for existing consumers.
    app.get('/api/air-quality', async (req, res) => {
        const record = await sources.air();
        res.set('Cache-Control', 'no-store');
        if (!record.value) return res.status(503).json({ error: 'Air quality unavailable' });
        res.json({ status: 'success', data: record.value.data, cached: record.cached, stale: record.failed, demo: !!sources.demo, lastFetch: new Date(record.fetchedAt).toISOString() });
    });
    app.get('/api/weather', async (req, res) => {
        const state = await sources.state(displays[0]); const w = state.weather;
        res.set('Cache-Control', 'no-store');
        if (w.status === 'unavailable') return res.status(503).json({ error: 'Weather unavailable' });
        res.json({ status: 'success', location: { name: 'Salaya', state: 'Nakhon Pathom' }, current: { temperature: w.temperature, weatherCode: w.code, precipitation: w.precipitation, humidity: w.humidity, windSpeed: w.windSpeed, windDirection: w.windDirection }, daily: { tempMin: w.min, tempMax: w.max }, hourly: { time: w.forecast.map(h => new Date(h.at).toISOString()), precipitation: w.forecast.map(h => h.precipitation), precipitationProbability: w.forecast.map(h => h.probability) }, stale: w.status === 'stale', lastFetch: w.observedAt });
    });
    app.get(['/legacy', '/index.html'], (req, res) => res.redirect('/'));
    app.use(express.static(path.join(__dirname, 'static'), { index: false, maxAge: '1d', setHeaders: (res, file) => { if (/\.(js|css)$/.test(file)) res.set('Cache-Control', 'no-cache'); } }));
    app.use((error, req, res, next) => { console.error('Signage request failed:', error.name); if (!res.headersSent) res.status(500).json({ error: 'Display temporarily unavailable' }); });
    app.locals.renderer = renderer;
    return app;
}

if (require.main === module) {
    const app = createApp();
    const server = app.listen(process.env.PORT || 3000, () => { console.log('Signage ready on port', server.address().port); app.locals.renderer.start(); });
    for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, async () => { server.close(); await app.locals.renderer.close(); process.exit(0); });
}

module.exports = { createApp, loadDisplays };
