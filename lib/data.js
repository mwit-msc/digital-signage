const MINUTE = 60000;
const SCHOOL_ZONE = 'Asia/Bangkok';
const validNumber = value => typeof value === 'number' && Number.isFinite(value);
const text = (value, limit = 100) => typeof value === 'string' ? value.slice(0, limit) : '';
const instant = value => typeof value === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value)) ? Date.parse(value) : null;
const bangkokInstant = value => instant(value && /(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? value : value + '+07:00');

function createCache(loader, ttl, { now = Date.now, retryMs = 30000 } = {}) {
    let value = null, fetchedAt = null, pending = null, retryAt = 0, failed = false;
    return async function read() {
        if (value && !failed && now() - fetchedAt < ttl) return { value, fetchedAt, failed: false, cached: true };
        if (now() < retryAt) return { value, fetchedAt, failed, cached: true };
        if (!pending) pending = (async () => {
            try {
                const next = await loader();
                value = next; fetchedAt = now(); failed = false;
                return { value, fetchedAt, failed, cached: false };
            } catch (error) {
                failed = true; retryAt = now() + retryMs;
                return { value, fetchedAt, failed, cached: !!value };
            } finally { pending = null; }
        })();
        return pending;
    };
}

function aqiCategory(value) {
    if (!validNumber(value)) return { key: 'unknown', label: 'ยังไม่มีข้อมูล', range: 'US AQI' };
    if (value <= 50) return { key: 'good', label: 'ดี', range: 'US AQI 0-50' };
    if (value <= 100) return { key: 'moderate', label: 'ปานกลาง', range: 'US AQI 51-100' };
    if (value <= 150) return { key: 'sensitive', label: 'เริ่มมีผลต่อกลุ่มเสี่ยง', range: 'US AQI 101-150' };
    if (value <= 200) return { key: 'unhealthy', label: 'มีผลต่อสุขภาพ', range: 'US AQI 151-200' };
    if (value <= 300) return { key: 'very-unhealthy', label: 'มีผลต่อสุขภาพมาก', range: 'US AQI 201-300' };
    return { key: 'hazardous', label: 'อันตราย', range: 'US AQI มากกว่า 300' };
}

function sanitizeSchool(raw, fetchedAt) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Invalid school feed');
    const expires = raw.validUntil == null ? fetchedAt + 5 * MINUTE : instant(raw.validUntil);
    if (expires === null) throw new Error('Invalid school feed expiry');
    let schedule = null;
    if (raw.schedule != null) {
        const s = raw.schedule;
        if (!s || !Array.isArray(s.items) || s.items.length > 60 || !['teaching', 'holiday', 'out_of_term', 'no_classes'].includes(s.status)) throw new Error('Invalid schedule');
        schedule = {
            scopeLabel: text(s.scopeLabel), dayLabel: text(s.dayLabel), status: s.status, message: text(s.message, 240),
            items: s.items.map(item => {
                const start = instant(item.startsAt), end = instant(item.endsAt);
                if (start === null || end === null || end <= start || !text(item.title) || !['scheduled', 'changed', 'cancelled'].includes(item.status)) throw new Error('Invalid schedule item');
                return { id: text(item.id), title: text(item.title), room: text(item.room), status: item.status, note: text(item.note, 240), startsAt: new Date(start).toISOString(), endsAt: new Date(end).toISOString() };
            }).sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt))
        };
    }
    if (raw.notices != null && (!Array.isArray(raw.notices) || raw.notices.length > 10)) throw new Error('Invalid notices');
    const notices = (raw.notices || []).map(n => {
        const start = instant(n.startsAt), end = instant(n.endsAt);
        if (start === null || end === null || end <= start || !text(n.title) || !['normal', 'urgent'].includes(n.priority)) throw new Error('Invalid notice');
        return { id: text(n.id), title: text(n.title), body: text(n.body, 240), priority: n.priority, startsAt: new Date(start).toISOString(), endsAt: new Date(end).toISOString() };
    });
    return { title: text(raw.title), validUntil: new Date(expires).toISOString(), schedule, notices };
}

function schoolView(record, now) {
    if (!record.value || Date.parse(record.value.validUntil) <= now || now - record.fetchedAt > 5 * MINUTE) return { status: 'unavailable', schedule: null, notices: [], fetchedAt: record.fetchedAt };
    const data = record.value;
    const schedule = data.schedule;
    const current = schedule && schedule.items.filter(i => i.status !== 'cancelled' && Date.parse(i.startsAt) <= now && now < Date.parse(i.endsAt));
    const upcoming = schedule && schedule.items.filter(i => Date.parse(i.startsAt) > now);
    const currentCancelled = schedule && schedule.items.filter(i => i.status === 'cancelled' && Date.parse(i.startsAt) <= now && now < Date.parse(i.endsAt));
    return {
        status: record.failed ? 'stale' : 'fresh', title: data.title, fetchedAt: record.fetchedAt,
        schedule: schedule && { ...schedule, current, upcoming, currentCancelled },
        notices: data.notices.filter(n => Date.parse(n.startsAt) <= now && now < Date.parse(n.endsAt)).sort((a, b) => Number(b.priority === 'urgent') - Number(a.priority === 'urgent'))
    };
}

function sanitizeSnapshot(raw) {
    if (raw?.timezone !== SCHOOL_ZONE || !/^\d{4}-\d{2}-\d{2}$/.test(raw.week_start) || !/^\d{4}-\d{2}-\d{2}$/.test(raw.week_end) || !Array.isArray(raw.events) || !Array.isArray(raw.classrooms) || raw.events.length > 1000 || raw.classrooms.length > 10) throw new Error('Invalid schedule snapshot');
    const start = bangkokInstant(raw.week_start + 'T00:00:00'), end = bangkokInstant(raw.week_end + 'T00:00:00');
    if (start === null || end === null || end - start !== 7 * 86400000) throw new Error('Invalid schedule week');
    const events = raw.events.filter(e => e.status === 'active').map(e => {
        const startsAt = instant(e.starts_at), endsAt = instant(e.ends_at);
        if (startsAt === null || endsAt === null || endsAt <= startsAt || !text(e.title)) throw new Error('Invalid event');
        return { id: text(e.id), title: text(e.title), startsAt: new Date(startsAt).toISOString(), endsAt: new Date(endsAt).toISOString(), status: 'scheduled', room: '', note: e.is_exam ? 'สอบ' : '', allDay: e.is_all_day === true, gradeLevels: Array.isArray(e.grade_levels) ? e.grade_levels.filter(g => Number.isInteger(g) && g >= 1 && g <= 6) : [] };
    });
    const classrooms = raw.classrooms.map(c => {
        if (!text(c.classroom_id) || !Array.isArray(c.days) || c.days.length > 7) throw new Error('Invalid classroom');
        return { id: text(c.classroom_id), gradeLevel: c.grade_level, days: c.days.map(d => {
            if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date) || !Array.isArray(d.cells) || d.cells.length > 100) throw new Error('Invalid classroom day');
            const items = d.cells.map((cell, i) => {
                const clock = value => typeof value === 'string' && /^\d{2}:\d{2}(?::\d{2})?$/.test(value) ? bangkokInstant(d.date + 'T' + value) : null;
                const firstBell = d.bell?.find(b => b.period_number === cell.period_start);
                const lastBell = d.bell?.find(b => b.period_number === cell.period_start + (cell.period_span || 1) - 1);
                const startsAt = clock(cell.start_time || firstBell?.start_time), endsAt = clock(cell.end_time || lastBell?.end_time);
                if (startsAt === null || endsAt === null || endsAt <= startsAt) throw new Error('Invalid classroom times');
                return { id: c.classroom_id + '-' + d.date + '-' + i, title: text(cell.subject_name || cell.activity_text || cell.subject_code || ({ break: 'พัก', project: 'โครงงาน', section_unchosen: 'วิชาเลือก ดูกลุ่มใน MWIT-Link' }[cell.kind]) || 'กิจกรรม'), room: text(cell.room_label), startsAt: new Date(startsAt).toISOString(), endsAt: new Date(endsAt).toISOString(), status: cell.is_cancelled || cell.moved_to ? 'cancelled' : cell.moved_from ? 'changed' : 'scheduled', note: cell.moved_to ? 'ย้ายคาบ' : cell.moved_from ? 'คาบย้ายมา' : '' };
            });
            return { date: d.date, status: d.is_holiday ? 'holiday' : d.out_of_term ? 'out_of_term' : 'teaching', message: text(d.holiday_title || d.special_schedule, 240), items };
        }) };
    });
    return { weekStart: start, weekEnd: end, events, classrooms };
}

function projectSnapshot(snapshot, display, fetchedAt, now) {
    if (now < snapshot.weekStart || now >= snapshot.weekEnd) return null;
    const today = new Date(now + 7 * 3600000).toISOString().slice(0, 10);
    const classroom = display.classroomId && snapshot.classrooms.find(c => c.id === display.classroomId);
    let schedule;
    if (display.classroomId) {
        const day = classroom?.days.find(d => d.date === today);
        if (!day) return null;
        schedule = { ...day, scopeLabel: display.scopeLabel || display.title, dayLabel: 'วันนี้', mode: 'classes', current: [], upcoming: [] };
    } else {
        const items = snapshot.events.filter(e => !display.gradeLevel || !e.gradeLevels.length || e.gradeLevels.includes(display.gradeLevel));
        schedule = { scopeLabel: 'กิจกรรมโรงเรียน', dayLabel: 'สัปดาห์นี้', status: 'teaching', message: '', mode: 'events', items };
    }
    return { title: display.title, validUntil: new Date(Math.min(fetchedAt + 5 * MINUTE, snapshot.weekEnd)).toISOString(), schedule, notices: [] };
}

function demoSchool(now) {
    const base = now - now % (50 * MINUTE);
    return sanitizeSchool({ title: 'ตารางเรียน ม.6/1', validUntil: new Date(now + 5 * MINUTE).toISOString(), schedule: {
        scopeLabel: 'ม.6/1', dayLabel: 'วันนี้', status: 'teaching', items: [
            { id: 'sample-1', title: 'ฟิสิกส์ 3', room: '2305', startsAt: new Date(base).toISOString(), endsAt: new Date(base + 50 * MINUTE).toISOString(), status: 'scheduled' },
            { id: 'sample-2', title: 'เคมี 3', room: '2307', startsAt: new Date(base + 50 * MINUTE).toISOString(), endsAt: new Date(base + 100 * MINUTE).toISOString(), status: 'changed', note: 'เปลี่ยนห้อง' },
            { id: 'sample-3', title: 'คณิตศาสตร์', room: '2301', startsAt: new Date(base + 110 * MINUTE).toISOString(), endsAt: new Date(base + 160 * MINUTE).toISOString(), status: 'scheduled' }
        ]
    }, notices: [] }, now);
}

// Sample upstream payloads, so every route (not just the boards) works in demo mode.
function demoAir(now) {
    return { status: 'success', data: { city: 'Salaya', current: { pollution: { aqius: 78, ts: new Date(now).toISOString() } } } };
}

function demoWeather(now) {
    const hour = now - now % (60 * MINUTE);
    return {
        current: { temperature_2m: 32, time: new Date(now).toISOString(), weather_code: 2, precipitation: 0, relative_humidity_2m: 64, wind_speed_10m: 9, wind_direction_10m: 45 },
        daily: { time: [new Date(now + 7 * 60 * MINUTE).toISOString().slice(0, 10)], temperature_2m_min: [24], temperature_2m_max: [34] },
        hourly: { time: Array.from({ length: 6 }, (_, i) => new Date(hour + (i + 1) * 60 * MINUTE).toISOString()), precipitation_probability: [10, 60, 80, 70, 30, 20], precipitation: [0, 0.2, 0.5, 0.3, 0, 0] }
    };
}

function createSources({ env = process.env, fetchImpl = fetch, now = Date.now } = {}) {
    async function json(url, headers = {}) {
        const response = await fetchImpl(url, { headers, signal: AbortSignal.timeout(8000) });
        if (!response.ok) throw new Error('Upstream unavailable');
        return response.json();
    }
    const demo = env.SIGNAGE_DEMO === 'true';
    const sample = build => async () => ({ value: build(now()), fetchedAt: now(), failed: false, cached: false });
    async function iqair() {
        if (!env.IQAIR_KEY) throw new Error('IQAir not configured');
        for (const city of ['Salaya', 'Nakhon-pathom']) {
            const url = new URL('https://api.airvisual.com/v2/city');
            for (const [key, value] of Object.entries({ city, state: 'Nakhon-pathom', country: 'Thailand', key: env.IQAIR_KEY })) url.searchParams.set(key, value);
            try {
                const result = await json(url);
                const p = result.data?.current?.pollution;
                if (result.status !== 'success' || !validNumber(p?.aqius) || p.aqius < 0 || instant(p.ts) === null) throw new Error('Invalid AQI');
                // Cached for 30 minutes and expired at 90, so an older reading would blank the board.
                if (now() - instant(p.ts) > 60 * MINUTE) throw new Error('Outdated AQI');
                return result;
            } catch (error) { if (city === 'Nakhon-pathom') throw error; }
        }
    }
    // Keyless CAMS model estimate for the school's coordinates, with a real PM2.5 value.
    async function cams() {
        const url = new URL('https://air-quality-api.open-meteo.com/v1/air-quality');
        for (const [key, value] of Object.entries({ latitude: '13.796', longitude: '100.326', current: 'us_aqi,pm2_5', timezone: SCHOOL_ZONE })) url.searchParams.set(key, value);
        const { current } = await json(url);
        const at = bangkokInstant(current?.time);
        if (!validNumber(current?.us_aqi) || current.us_aqi < 0 || at === null) throw new Error('Invalid AQI');
        return { status: 'success', data: { city: 'Salaya', source: 'CAMS', current: { pollution: { aqius: Math.round(current.us_aqi), pm25: validNumber(current.pm2_5) ? current.pm2_5 : null, ts: new Date(at).toISOString() } } } };
    }
    const air = demo ? sample(demoAir) : createCache(() => iqair().catch(cams), 30 * MINUTE, { now, retryMs: 5 * MINUTE }); // A 30s retry would burn the IQAir quota.
    const weather = demo ? sample(demoWeather) : createCache(async () => {
        const url = new URL('https://api.open-meteo.com/v1/forecast');
        for (const [key, value] of Object.entries({ latitude: '13.796', longitude: '100.326', current: 'temperature_2m,relative_humidity_2m,precipitation,weather_code,wind_speed_10m,wind_direction_10m', hourly: 'precipitation_probability,precipitation', daily: 'temperature_2m_min,temperature_2m_max', timezone: SCHOOL_ZONE, forecast_days: '2' })) url.searchParams.set(key, value);
        const result = await json(url);
        if (!validNumber(result.current?.temperature_2m) || bangkokInstant(result.current?.time) === null || !Array.isArray(result.hourly?.time)) throw new Error('Invalid weather');
        return result;
    }, 15 * MINUTE, { now });
    let schoolETag = null, schoolSnapshot = null;
    const school = createCache(async () => {
        if (!env.MWIT_LINK_API || !env.MWIT_LINK_API_KEY) throw new Error('School feed not configured');
        const url = new URL('/internal/signage/schedule', env.MWIT_LINK_API);
        if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Invalid school feed URL');
        if (env.MWIT_LINK_CLASSROOM_IDS) url.searchParams.set('classroom_ids', env.MWIT_LINK_CLASSROOM_IDS);
        const response = await fetchImpl(url, { headers: { Authorization: 'Bearer ' + env.MWIT_LINK_API_KEY, ...(schoolETag ? { 'If-None-Match': schoolETag } : {}) }, signal: AbortSignal.timeout(8000), redirect: 'error' });
        if (response.status === 304 && schoolSnapshot) return schoolSnapshot;
        if (!response.ok) throw new Error('School feed unavailable');
        const next = sanitizeSnapshot(await response.json());
        schoolETag = response.headers.get('etag'); schoolSnapshot = next;
        return next;
    }, MINUTE, { now });
    async function state(display) {
        const reads = await Promise.all([air(), weather(), demo ? { value: demoSchool(now()), fetchedAt: now(), failed: false } : school()]);
        const time = now(), [a, w, s] = reads;
        const pollution = a.value?.data?.current?.pollution;
        const airObserved = instant(pollution?.ts);
        const airAvailable = validNumber(pollution?.aqius) && airObserved !== null && airObserved <= time + 5 * MINUTE && time - airObserved <= 90 * MINUTE;
        const weatherObserved = bangkokInstant(w.value?.current?.time);
        const weatherAvailable = validNumber(w.value?.current?.temperature_2m) && weatherObserved !== null && weatherObserved <= time + 5 * MINUTE && time - weatherObserved <= 45 * MINUTE;
        const hourly = w.value?.hourly;
        const forecast = weatherAvailable ? hourly.time.map((at, i) => ({ at: bangkokInstant(at), probability: validNumber(hourly.precipitation_probability?.[i]) ? Math.max(0, Math.min(100, hourly.precipitation_probability[i])) : null, precipitation: validNumber(hourly.precipitation?.[i]) ? hourly.precipitation[i] : null })).filter(h => h.at !== null && h.at > time).slice(0, 6) : [];
        const today = new Date(time + 7 * 3600000).toISOString().slice(0, 10);
        const day = w.value?.daily?.time?.indexOf(today) ?? -1;
        const schoolRecord = demo ? s : { ...s, value: s.value ? projectSnapshot(s.value, display, s.fetchedAt, time) : null };
        return {
            display: { id: display.id, title: display.title, profile: display.profile, kind: display.kind },
            generatedAt: new Date(time).toISOString(), demo,
            air: { value: airAvailable ? pollution.aqius : null, status: !airAvailable ? 'unavailable' : a.failed ? 'stale' : 'fresh', category: aqiCategory(airAvailable ? pollution.aqius : null), observedAt: airObserved === null ? null : new Date(airObserved).toISOString(), location: text(a.value?.data?.city) || 'Salaya', pm25: airAvailable && validNumber(pollution.pm25) ? pollution.pm25 : null, source: text(a.value?.data?.source) || 'IQAir' },
            weather: { temperature: weatherAvailable ? Math.round(w.value.current.temperature_2m) : null, status: !weatherAvailable ? 'unavailable' : w.failed ? 'stale' : 'fresh', observedAt: weatherObserved === null ? null : new Date(weatherObserved).toISOString(), code: weatherAvailable ? w.value.current.weather_code : null, precipitation: weatherAvailable ? w.value.current.precipitation : null, humidity: weatherAvailable && validNumber(w.value.current.relative_humidity_2m) ? w.value.current.relative_humidity_2m : null, windSpeed: weatherAvailable && validNumber(w.value.current.wind_speed_10m) ? w.value.current.wind_speed_10m : null, windDirection: weatherAvailable && validNumber(w.value.current.wind_direction_10m) ? w.value.current.wind_direction_10m : null, min: day >= 0 && validNumber(w.value.daily.temperature_2m_min?.[day]) ? Math.round(w.value.daily.temperature_2m_min[day]) : null, max: day >= 0 && validNumber(w.value.daily.temperature_2m_max?.[day]) ? Math.round(w.value.daily.temperature_2m_max[day]) : null, forecast, source: 'Open-Meteo' },
            school: schoolView(schoolRecord, time)
        };
    }
    return { state, air, weather, demo };
}

module.exports = { createCache, createSources, aqiCategory, sanitizeSnapshot, projectSnapshot, schoolView, instant, bangkokInstant };
