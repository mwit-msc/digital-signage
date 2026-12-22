const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createCache, createSources, sanitizeSnapshot, projectSnapshot, schoolView, aqiCategory } = require('../lib/data');
const { renderBoard, renderPlayer, renderDetails } = require('../lib/templates');

const { albumAt } = require('../lib/photos');
const { loadDisplays } = require('../server');

const nowAt = Date.parse('2026-10-05T13:30:00+07:00');
const display = { id: 'classroom', title: 'ตารางเรียน', kind: 'schedule', profile: 'distance', detailUrl: 'http://localhost:3000/details/classroom' };
const snapshot = () => ({ timezone: 'Asia/Bangkok', week_start: '2026-10-05', week_end: '2026-10-12', events: [{ id: 'e1', title: 'กิจกรรมโรงเรียน', starts_at: '2026-10-06T09:00:00+07:00', ends_at: '2026-10-06T10:00:00+07:00', status: 'active', grade_levels: [] }], classrooms: [] });
const ok = (body, headers = {}) => ({ ok: true, status: 200, json: async () => body, headers: new Headers(headers) });

test('coalesces concurrent reads, throttles failures and retains the last success', async () => {
    let now = 1000, count = 0, fail = false;
    const cache = createCache(async () => { count++; await new Promise(resolve => setImmediate(resolve)); if (fail) throw Error(); return { count }; }, 100, { now: () => now, retryMs: 50 });
    const records = await Promise.all([cache(), cache(), cache()]);
    assert.equal(count, 1); assert.deepEqual(records[0], records[2]);
    now += 101; fail = true;
    const stale = await cache(); assert.equal(stale.failed, true); assert.equal(stale.value.count, 1);
    await cache(); assert.equal(count, 2);
    now += 51; fail = false; assert.equal((await cache()).value.count, 3);
});

test('uses the supplied internal endpoint, bearer key, snapshot replacement and ETags', async () => {
    let now = nowAt, count = 0;
    const sources = createSources({ now: () => now, env: { MWIT_LINK_API: 'https://api.mwit.link', MWIT_LINK_API_KEY: 'test-only-key' }, fetchImpl: async (url, options) => {
        if (String(url).includes('open-meteo')) throw Error();
        assert.equal(String(url), 'https://api.mwit.link/internal/signage/schedule');
        assert.equal(options.headers.Authorization, 'Bearer test-only-key');
        count++;
        if (count === 2) { assert.equal(options.headers['If-None-Match'], '"v1"'); return { status: 304, ok: false }; }
        if (count === 3) return ok({ ...snapshot(), events: [] }, { etag: '"v2"' });
        return ok(snapshot(), { etag: '"v1"' });
    } });
    const first = await sources.state(display);
    assert.equal(first.school.schedule.upcoming[0].title, 'กิจกรรมโรงเรียน');
    assert.equal(JSON.stringify(first).includes('test-only-key'), false);
    now += 61000; assert.equal((await sources.state(display)).school.schedule.upcoming.length, 1);
    now += 61000; assert.equal((await sources.state(display)).school.schedule.items.length, 0);
});

test('missing system key never contacts MWIT-Link', async () => {
    const calls = [];
    const sources = createSources({ now: () => nowAt, env: { MWIT_LINK_API: 'https://api.mwit.link' }, fetchImpl: async url => { calls.push(String(url)); throw Error(); } });
    const state = await sources.state(display);
    assert.equal(state.school.status, 'unavailable');
    assert.equal(calls.some(url => url.includes('mwit.link')), false);
    assert.equal(state.air.value, null); assert.equal(state.weather.temperature, null);
});

test('forecast selects future Bangkok hours across midnight, not the start of the day', async () => {
    const now = Date.parse('2026-10-05T23:30:00+07:00');
    const sources = createSources({ now: () => now, env: {}, fetchImpl: async () => ok({ current: { time: '2026-10-05T23:15', temperature_2m: 0 }, daily: { time: ['2026-10-05', '2026-10-06'], temperature_2m_min: [0, 1], temperature_2m_max: [12, 14] }, hourly: { time: ['2026-10-05T00:00', '2026-10-05T23:00', '2026-10-06T00:00', '2026-10-06T01:00'], precipitation: [10, 9, 0, 0.2], precipitation_probability: [100, 100, 0, 60] } }) });
    const state = await sources.state(display);
    assert.equal(state.weather.temperature, 0);
    assert.equal(state.weather.forecast.length, 2);
    assert.equal(state.weather.forecast[0].at, Date.parse('2026-10-06T00:00:00+07:00'));
    assert.equal(state.weather.min, 0);
    assert.equal(aqiCategory(0).label, 'ดี');
});

test('expires observations and school snapshots without converting missing data to zero', async () => {
    let now = nowAt, failing = false;
    const sources = createSources({ now: () => now, env: { IQAIR_KEY: 'test', MWIT_LINK_API: 'https://api.mwit.link', MWIT_LINK_API_KEY: 'test' }, fetchImpl: async url => {
        if (failing) throw Error();
        if (String(url).includes('airvisual')) return ok({ status: 'success', data: { city: 'Salaya', current: { pollution: { aqius: 0, ts: new Date(nowAt).toISOString() } } } });
        if (String(url).includes('mwit.link')) return ok(snapshot());
        return ok({ current: { time: new Date(nowAt).toISOString(), temperature_2m: 32 }, daily: {}, hourly: { time: [] } });
    } });
    assert.equal((await sources.state(display)).air.value, 0);
    now += 61000; failing = true;
    assert.equal((await sources.state(display)).school.status, 'stale');
    now += 5 * 60000; assert.equal((await sources.state(display)).school.status, 'unavailable');
    now += 90 * 60000;
    const expired = await sources.state(display);
    assert.equal(expired.air.value, null); assert.equal(expired.weather.temperature, null);
});

test('classroom projection respects local bell times, cancellations, and missing classroom data', () => {
    const raw = snapshot(); raw.classrooms = [{ classroom_id: 'c1', days: [{ date: '2026-10-05', bell: [{ period_number: 5, start_time: '13:00', end_time: '13:50' }, { period_number: 6, start_time: '13:50', end_time: '14:40' }], cells: [
        { period_start: 5, period_span: 1, subject_name: 'ฟิสิกส์', room_label: '2305', is_cancelled: false },
        { period_start: 6, period_span: 1, subject_name: 'เคมี', room_label: '2307', is_cancelled: true }
    ] }] }];
    const parsed = sanitizeSnapshot(raw);
    const value = projectSnapshot(parsed, { ...display, classroomId: 'c1' }, nowAt, nowAt);
    const view = schoolView({ value, fetchedAt: nowAt, failed: false }, nowAt);
    assert.equal(view.schedule.current[0].title, 'ฟิสิกส์');
    assert.equal(view.schedule.upcoming[0].status, 'cancelled');
    const endTime = Date.parse('2026-10-05T13:50:00+07:00');
    const end = schoolView({ value: { ...value, validUntil: new Date(endTime + 60000).toISOString() }, fetchedAt: endTime, failed: false }, endTime);
    assert.equal(end.schedule.current.length, 0);
    assert.equal(end.schedule.currentCancelled[0].title, 'เคมี');
    assert.equal(projectSnapshot(parsed, { ...display, classroomId: 'missing' }, nowAt, nowAt), null);
    assert.equal(projectSnapshot(parsed, display, nowAt, parsed.weekEnd), null);
});

test('AQI falls back to the keyless CAMS model when IQAir is missing or outdated', async () => {
    for (const IQAIR_KEY of ['', 'test']) {
        const sources = createSources({ now: () => nowAt, env: { IQAIR_KEY }, fetchImpl: async url => {
            if (String(url).includes('air-quality-api')) return ok({ current: { time: '2026-10-05T13:00', us_aqi: 59, pm2_5: 19.4 } });
            if (String(url).includes('airvisual')) return ok({ status: 'success', data: { city: 'Salaya', current: { pollution: { aqius: 10, ts: new Date(nowAt - 61 * 60000).toISOString() } } } });
            throw Error();
        } });
        const { air } = await sources.state(display);
        assert.equal(air.value, 59); assert.equal(air.pm25, 19.4); assert.equal(air.source, 'CAMS');
    }
});

test('photo album follows Bangkok time of day', () => {
    assert.ok(albumAt(Date.parse('2026-10-05T12:00:00+07:00')).every(file => file.includes('/day-')));
    assert.ok(albumAt(Date.parse('2026-10-05T18:00:00+07:00')).every(file => file.includes('/evening-')));
});

test('background scene follows air quality and weather', async () => {
    const state = await createSources({ env: { SIGNAGE_DEMO: 'true' }, now: () => nowAt }).state(display);
    const scene = async (aqi, code) => { state.air.value = aqi; state.weather.code = code; return (await renderBoard(state, display)).match(/id="scene"[^>]*>(.*?)<div class="shade">/s)[1]; };
    assert.doesNotMatch(await scene(60, 2), /haze|rain|flash/);
    assert.match(await scene(120, 2), /haze-1/); assert.match(await scene(250, 2), /haze-3/);
    const rain = await scene(60, 61); assert.match(rain, /gloom/); assert.doesNotMatch(rain, /flash/);
    assert.match(await scene(60, 95), /flash/);
    state.generatedAt = '2026-12-22T03:00:00.000Z'; state.weather.code = 2;
    assert.match(await renderBoard(state, display), /class="ledge/);
    state.weather.code = 61;
    assert.doesNotMatch(await renderBoard(state, display), /class="(ledge|ground)/);
    state.generatedAt = '2026-07-22T03:00:00.000Z'; state.weather.code = 2;
    assert.doesNotMatch(await renderBoard(state, display), /class="snow/);
    state.air.category = aqiCategory(40); state.weather.code = 61;
    assert.doesNotMatch(await renderBoard(state, display), /ออกกำลังกายกลางแจ้ง/);
});

test('invalid feed timestamps fail rather than publishing an invented schedule', () => {
    const raw = snapshot(); raw.events[0].starts_at = '2026-10-06T09:00:00';
    assert.throws(() => sanitizeSnapshot(raw));
});

test('school events retain dates and grade scope in board and phone details', async () => {
    const raw = snapshot(); raw.events[0].grade_levels = [4];
    const state = await createSources({ env: { SIGNAGE_DEMO: 'true' }, now: () => nowAt }).state(display);
    state.demo = false;
    state.school = schoolView({ value: projectSnapshot(sanitizeSnapshot(raw), display, nowAt, nowAt), fetchedAt: nowAt, failed: false }, nowAt);
    const html = await renderBoard(state, display);
    assert.match(html, /กิจกรรมถัดไป/); assert.match(html, /ม\.4/);
    const details = renderDetails(state, display);
    assert.match(details, /6 ต\.ค\./); assert.match(details, /ม\.4/);
});

test('HTML escapes feed text, renders real QR, and contains no dashboard JavaScript', async () => {
    const sources = createSources({ env: { SIGNAGE_DEMO: 'true' }, now: () => nowAt });
    const state = await sources.state(display);
    state.school.schedule.current[0].title = '<script>alert("x")</script>';
    const html = await renderBoard(state, display);
    assert.match(html, /&lt;script&gt;/); assert.doesNotMatch(html, /<script/);
    assert.match(html, /data:image\/png;base64,/); assert.match(html, /ข้อมูลตัวอย่าง/);
    assert.doesNotMatch(html, /[·•—–]|\p{Extended_Pictographic}/u); assert.match(html, /@mumnai_mwit/);
    assert.match(await renderBoard(state, display, { live: true }), /<script src="\/live\.js">/);
    const player = renderPlayer(display);
    assert.match(player, /revokeObjectURL/); assert.match(player, /X-Frame-Age-Seconds/);
});

test('schedule screens show conditions until the MWIT-LINK key is set', () => {
    const kinds = env => loadDisplays(env).displays.map(d => d.kind);
    assert.deepEqual(kinds({ MWIT_LINK_API: 'https://api.example' }), ['conditions', 'conditions', 'conditions']);
    assert.deepEqual(new Set(loadDisplays({}).displays.map(d => d.title)).size, 1);
    assert.deepEqual(kinds({ MWIT_LINK_API: 'https://api.example', MWIT_LINK_API_KEY: 'test' }), ['conditions', 'schedule', 'schedule']);
});
