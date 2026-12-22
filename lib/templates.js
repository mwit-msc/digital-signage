const fs = require('node:fs');
const path = require('node:path');
const QRCode = require('qrcode');
const { albumAt } = require('./photos');
const css = fs.readFileSync(path.join(__dirname, '../static/board.css'), 'utf8');
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const time = at => at ? new Date(at).toLocaleTimeString('th-TH', { timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', hour12: false }) : '-';
const date = at => new Date(at).toLocaleDateString('th-TH', { timeZone: 'Asia/Bangkok', weekday: 'long', day: 'numeric', month: 'short' });
const statusLabel = status => status === 'cancelled' ? 'งดคาบ' : status === 'changed' ? 'มีเปลี่ยนแปลง' : '';
const itemTime = item => `${time(item.startsAt)}-${time(item.endsAt)}`;
const eventScope = item => item.gradeLevels?.length ? 'ม.' + item.gradeLevels.join(', ') : '';
const qrCache = new Map();

async function qr(url) {
    if (!qrCache.has(url)) {
        if (qrCache.size >= 64) qrCache.clear();
        qrCache.set(url, QRCode.toDataURL(url, { width: 584, margin: 3, errorCorrectionLevel: 'M' }).catch(error => { qrCache.delete(url); throw error; }));
    }
    return qrCache.get(url);
}

// Keyed by aqiCategory(): the school's own face drawings and the advice shown with them.
const AIR_LOOK = {
    unknown: ['', 'กำลังรอข้อมูลล่าสุด'],
    good: ['green', 'อากาศดี ออกกำลังกายกลางแจ้งได้เต็มที่'],
    moderate: ['yellow', 'ออกไปข้างนอก ใส่หน้ากากไว้ดีกว่า'],
    sensitive: ['orange', 'กลุ่มเสี่ยงใส่หน้ากาก และอยู่ข้างนอกให้น้อยลง'],
    unhealthy: ['red', 'ใส่หน้ากาก และเลี่ยงกิจกรรมกลางแจ้ง'],
    'very-unhealthy': ['purple', 'อยู่ในอาคาร และปิดหน้าต่างให้สนิท'],
    hazardous: ['purple', 'งดออกนอกอาคาร และปิดหน้าต่างให้สนิท']
};
const STORM = [95, 96, 99];
const RAIN = [51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82, ...STORM];
const WIND = ['เหนือ', 'ตะวันออกเฉียงเหนือ', 'ตะวันออก', 'ตะวันออกเฉียงใต้', 'ใต้', 'ตะวันตกเฉียงใต้', 'ตะวันตก', 'ตะวันตกเฉียงเหนือ'];

function weatherIcon(code) {
    if (STORM.includes(code)) return 'cloud-lightning';
    if ([51, 53, 55, 56, 57].includes(code)) return 'cloud-drizzle';
    if (RAIN.includes(code)) return 'cloud-rain';
    if (code >= 71 && code <= 86) return 'cloud-snow';
    return { 1: 'cloud-sun', 2: 'cloud-sun', 3: 'cloud', 45: 'cloud-fog', 48: 'cloud-fog' }[code] || 'sun';
}

// Lucide line icons (ISC), inlined so CSS can hold every outline at one width.
const icons = Object.fromEntries(fs.readdirSync(path.join(__dirname, '../static/assets/lines')).filter(file => file.endsWith('.svg')).map(file => [file.slice(0, -4), fs.readFileSync(path.join(__dirname, '../static/assets/lines', file), 'utf8').replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '')]));
const icon = (name, size = 'small') => `<svg class="line ${size}" viewBox="0 0 24 24" aria-hidden="true">${icons[name]}</svg>`;
const credit = (name, value) => `<span>${icon(name)}<b>${value}</b></span>`;

const facts = rows => `<dl class="facts">${rows.filter(row => row && row[1]).map(([name, value, symbol]) => `<div><dt>${icon(symbol)}<span>${esc(name)}</span></dt><dd>${esc(value)}</dd></div>`).join('')}</dl>`;
const words = (...parts) => parts.filter(Boolean).join(' ');
const subject = (title, extra = '') => `<h2 class="subject ${title.length > 18 ? 'long' : ''} ${extra}" style="white-space:normal">${esc(title)}</h2>`;
const main = (when, title, detail, extra = '') => `<div class="main">${when ? `<p class="when ${extra}">${esc(when)}</p>` : ''}${subject(title, extra)}<p class="detail">${esc(detail)}</p></div>`;

function nextRow(item, label) {
    return `<div class="next ${item.status === 'cancelled' ? 'cancelled' : ''}"><p>${esc(words(label, item.allDay ? 'ตลอดวัน' : itemTime(item), statusLabel(item.status)))}</p><strong>${esc(words(item.title, item.room && 'ห้อง ' + item.room))}</strong></div>`;
}

function schedulePanel(school, profile) {
    const s = school.schedule;
    if (!s) return `<h2>${icon('book-open')}ตารางเรียน</h2>${main('', 'ยังโหลดตารางเรียนไม่ได้', 'เปิดดูใน MWIT-LINK ได้เลย')}`;
    const events = s.mode === 'events';
    const heading = `<h2>${icon(events ? 'calendar-days' : 'book-open')}${esc(words(events ? 'กิจกรรมโรงเรียน' : 'ตารางเรียน ' + (s.scopeLabel || ''), s.dayLabel || 'วันนี้', school.status === 'stale' && '(รออัปเดต)'))}</h2>`;
    if (s.status !== 'teaching') return heading + main('', { holiday: 'วันหยุด', out_of_term: 'ปิดเทอม', no_classes: 'ไม่มีคาบเรียน' }[s.status], s.message);
    const current = s.current || [];
    const place = item => item.room ? 'ห้อง ' + item.room : eventScope(item) || 'สแกน QR ดูรายละเอียด';
    let body, upcoming = s.upcoming;
    if (current.length > 1) {
        body = main(events ? 'กิจกรรมตอนนี้' : 'ตอนนี้เรียนแยกกลุ่ม', current.slice(0, 3).map(i => i.title).join(', '), 'สแกน QR ดูรายละเอียด');
    } else if (current.length === 1) {
        const item = current[0];
        body = main(words(events ? 'กิจกรรมตอนนี้' : 'กำลังเรียน', item.allDay ? 'ตลอดวัน' : itemTime(item), statusLabel(item.status)), item.title, place(item));
    } else if (!events && s.currentCancelled?.length) {
        const item = s.currentCancelled[0];
        body = main('งดคาบ ' + itemTime(item), item.title, item.note || 'สแกน QR ดูรายละเอียด', 'cancelled');
    } else if (events && upcoming.length) {
        const item = upcoming[0]; upcoming = upcoming.slice(1);
        body = main(words('กิจกรรมถัดไป', date(item.startsAt), eventScope(item)), item.title, item.allDay ? 'ตลอดวัน' : itemTime(item) + ' น.');
    } else body = main('ตอนนี้', events ? 'ช่วงนี้ไม่มีกิจกรรม' : 'ไม่มีคาบเรียน', events ? 'สแกน QR ดูปฏิทิน' : s.upcoming.length ? 'ดูคาบถัดไปด้านล่าง' : 'วันนี้เรียนครบแล้ว');
    const notice = school.notices.find(n => n.priority === 'normal');
    const message = notice ? words(notice.title, notice.body) : s.message;
    const next = upcoming.slice(0, profile === 'walkway' ? 2 : 1).map((item, i) => nextRow(item, events ? date(item.startsAt) : i === 0 ? 'คาบถัดไป' : 'ต่อจากนั้น')).join('');
    return `${heading}${body}${message ? `<div class="next"><strong>${esc(message)}</strong></div>` : ''}${next}`;
}

const isRaining = weather => weather.precipitation > 0 || RAIN.includes(weather.code);

function airPanel(air, notice, wet) {
    const [face, usual] = AIR_LOOK[air.category.key];
    // Clean air is no reason to send people out into the rain.
    const rainy = wet && air.category.key === 'good';
    const advice = rainy ? 'อากาศดี แต่ฝนตกอยู่ อย่าลืมพกร่ม' : usual;
    return `<h2>${icon('leaf')}คุณภาพอากาศ (US AQI)</h2>
      <div class="reading"><div><p class="figure">${air.value === null ? '-' : esc(Math.round(air.value))}</p><p class="level">${esc(air.category.label)}</p></div>${face ? `<img class="face" src="/assets/face/${face}.svg" alt="">` : ''}</div>
      <p class="advice">${icon(notice ? 'megaphone' : rainy ? 'umbrella' : air.category.key === 'good' ? 'sun' : air.value === null ? 'clock' : 'mask')}<span>${esc(notice ? words(notice.title, notice.body) : advice)}</span></p>
      ${facts([['PM 2.5', air.pm25 === null ? '' : air.pm25.toFixed(1) + ' มคก./ลบ.ม.', 'gauge'], ['อัปเดตเมื่อ', air.observedAt && words(time(air.observedAt), 'น.', air.status === 'stale' && '(รออัปเดต)'), 'clock']])}`;
}

function weatherPanel(w, air) {
    const unavailable = w.status === 'unavailable';
    const rain = w.forecast.find(h => h.precipitation > 0.1 || h.probability >= 50);
    const raining = isRaining(w);
    const outlook = unavailable ? '' : STORM.includes(w.code) ? 'ฝนฟ้าคะนอง' : raining ? 'กำลังตก' : rain ? `อาจตกราว ${time(rain.at)} น.` : 'ช่วงนี้ไม่มีฝน';
    const range = unavailable ? 'ยังไม่มีข้อมูล' : w.status === 'stale' ? 'กำลังรออัปเดต' : w.min !== null && w.max !== null ? `<span>ต่ำสุด ${w.min}°</span><span>สูงสุด ${w.max}°</span>` : '';
    return `<h2>${icon('map-pin')}อากาศที่ศาลายา</h2>
      <div class="reading"><div><p class="figure">${w.temperature === null ? '-' : w.temperature + '°'}</p><p class="range">${range}</p></div>${unavailable ? '' : icon(weatherIcon(w.code), 'sky')}</div>
      ${facts([air && ['US AQI', air.value === null ? 'ยังไม่มีข้อมูล' : words(Math.round(air.value), air.category.label), 'gauge'], ['ฝน', outlook, 'umbrella'], ['ความชื้น', w.humidity === null ? '' : w.humidity + '%', 'droplets'], !air && ['ลม', w.windSpeed === null ? '' : words(Math.round(w.windSpeed), 'กม./ชม.', w.windDirection !== null && 'ทิศ' + WIND[Math.round((w.windDirection % 360) / 45) % 8]), 'wind']])}`;
}

// December to February, unless it is raining.
function isSnowy(state) {
    const month = new Date(Date.parse(state.generatedAt) + 7 * 3600000).getUTCMonth();
    return (month === 11 || month < 2) && !isRaining(state.weather);
}
const snowy = (file, name) => `<img class="${name}" src="/assets/winter/${file}.webp" alt="">`;
// Each ledge is drawn for the width of the card it rests on.
const ledges = wide => wide ? snowy('ledge-57', 'ledge') + snowy('ledge-35', 'ledge right') : snowy('ledge-41a', 'ledge') + snowy('ledge-41b', 'ledge right');
const ground = snowy('ground', 'ground');
// Two tiled layers rather than one element per flake: weak TV GPUs struggle with dozens of layers.
const flakes = '<div class="snow far"></div><div class="snow"></div>';

// The photo reacts to conditions: haze thickens with AQI, rain darkens it, storms flash.
function scene(state) {
    const { code } = state.weather;
    const aqi = state.air.value;
    const haze = aqi > 200 ? 3 : aqi > 150 ? 2 : aqi > 100 || code === 45 || code === 48 ? 1 : 0;
    const storm = STORM.includes(code);
    const rain = isRaining(state.weather);
    return (haze ? `<div class="haze haze-${haze}"></div>` : '')
        + (rain ? '<div class="gloom"></div><div class="rain far"></div><div class="rain"></div>' : isSnowy(state) ? flakes : '')
        + (storm ? '<div class="flash"></div>' : '');
}

async function renderBoard(state, display, { refresh = false, live = false } = {}) {
    const urgent = state.school.notices.find(n => n.priority === 'urgent');
    const isSchedule = display.kind === 'schedule';
    const wide = isSchedule || !!urgent;
    const generated = Date.parse(state.generatedAt);
    const photos = albumAt(generated);
    const photo = photos[Math.floor(generated / 600000) % photos.length];
    const fullDate = new Date(generated).toLocaleDateString('th-TH', { timeZone: 'Asia/Bangkok', weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
    const primary = urgent ? `<h2>${icon('megaphone')}ประกาศสำคัญ</h2>${main('', urgent.title, urgent.body)}`
        : isSchedule ? schedulePanel(state.school, display.profile)
        : airPanel(state.air, state.school.notices.find(n => n.priority === 'normal'), isRaining(state.weather));
    const tint = urgent ? 'urgent' : isSchedule ? 'schedule' : state.air.category.key;
    const sources = [isSchedule && 'MWIT-LINK', state.air.source, 'Open-Meteo'].filter(Boolean).join(', ');
    return `<!doctype html><html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(display.title)} MWIT</title>${refresh ? '<meta http-equiv="refresh" content="60">' : ''}<link rel="stylesheet" href="/vendor/fonts.css"><style>${css}</style></head><body class="${wide ? 'wide' : ''} ${display.profile === 'walkway' ? 'walkway' : ''}" data-refresh="/render/${esc(display.id)}" data-photos="${esc(JSON.stringify(photos))}">
      <img class="photo on" src="${photo}" alt=""><div class="scene" id="scene" aria-hidden="true">${scene(state)}</div><div class="shade"></div><div id="ground" aria-hidden="true">${isSnowy(state) ? ground : ''}</div>
      <header class="head"><div><h1>${esc(display.title)}</h1><p class="school">โรงเรียนมหิดลวิทยานุสรณ์</p></div><div class="now"><div class="clock" id="clock">${esc(time(state.generatedAt))} น.</div><p id="date">${esc(fullDate)}</p></div></header>
      <main class="cards" id="cards"><section class="card primary ${tint}">${primary}</section><section class="card weather">${weatherPanel(state.weather, wide ? state.air : null)}</section>${isSnowy(state) ? ledges(wide) : ''}</main>
      <div class="scan"><img class="qr" src="${await qr(display.detailUrl)}" alt="QR สำหรับดูข้อมูลเพิ่มเติม">สแกนดูเพิ่มเติม</div>
      <footer class="credits"><span><img class="logo" src="/assets/msc.webp" alt=""><b>คณะกรรมการนักเรียนมัลติมีเดีย</b></span>
        ${credit('camera', 'ภาพโดย @mumnai_mwit')}
        ${credit('database', `<b id="sources">${state.demo ? 'ข้อมูลตัวอย่าง' : 'ข้อมูลจาก ' + esc(sources)} อัปเดต ${esc(time(state.generatedAt))} น.</b>`)}
        ${credit('github', 'mwit-msc/digital-signage')}
      </footer>
      ${live ? '<script src="/live.js"></script>' : ''}</body></html>`;
}

function renderPlayer(display) {
    const endpoint = '/display/' + encodeURIComponent(display.id) + '/frame.png';
    return `<!doctype html><html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(display.title)} MWIT</title><link rel="stylesheet" href="/vendor/fonts.css"><style>html,body{margin:0;width:100%;height:100%;background:#141e23;color:white;font-family:'LINE Seed Sans TH',sans-serif}#frame{position:absolute;width:100%;height:100%;object-fit:contain}#message{position:absolute;left:0;right:0;top:40%;text-align:center;font-size:4vw}#stale{position:absolute;bottom:0;left:0;right:0;padding:1vw;background:#5d2536;font-size:2.4vw;display:none}a{color:white}</style></head><body><img id="frame" alt=""><div id="message">กำลังโหลด</div><div id="stale">เชื่อมต่อไม่ได้ ข้อมูลที่เห็นอาจเก่าแล้ว</div><noscript><style>#message{display:none}</style><div style="position:absolute;top:40%;width:100%;text-align:center;font-size:4vw"><a href="/board/${encodeURIComponent(display.id)}">เปิดหน้าจอแบบไม่ใช้ JavaScript</a></div></noscript><script>
    (function(){
      var frame=document.getElementById('frame'),message=document.getElementById('message'),stale=document.getElementById('stale');
      var url=null,active=null,pendingUrl=null,loader=null,frameTime=0,timer=null,decodeTimer=null,stopped=false;
      function schedule(delay){if(!stopped){clearTimeout(timer);timer=setTimeout(update,delay);}}
      function showAge(){if(frameTime){stale.style.display=Date.now()-frameTime>120000?'block':'none';}}
      function fail(){if(decodeTimer){clearTimeout(decodeTimer);decodeTimer=null;}if(loader){loader.onload=null;loader.onerror=null;loader=null;}if(pendingUrl){URL.revokeObjectURL(pendingUrl);pendingUrl=null;}if(!frameTime){message.textContent='ยังโหลดไม่ได้ กำลังลองใหม่';}showAge();schedule(15000);}
      function update(){
        if(stopped||active||pendingUrl)return;
        var xhr=new XMLHttpRequest();active=xhr;xhr.open('GET','${endpoint}?t='+Date.now(),true);xhr.responseType='blob';xhr.timeout=25000;
        xhr.onload=function(){active=null;if(xhr.status!==200||!xhr.response||xhr.response.type.indexOf('image/')!==0){fail();return;}
          var age=parseInt(xhr.getResponseHeader('X-Frame-Age-Seconds'),10);if(!isFinite(age)){fail();return;}var generated=Date.now()-age*1000;
          pendingUrl=URL.createObjectURL(xhr.response);loader=new Image();
          decodeTimer=setTimeout(fail,10000);
          loader.onload=function(){clearTimeout(decodeTimer);decodeTimer=null;loader.onload=null;loader.onerror=null;loader=null;var previous=url;url=pendingUrl;pendingUrl=null;frame.src=url;frameTime=generated;message.style.display='none';if(previous)URL.revokeObjectURL(previous);showAge();schedule(30000);};
          loader.onerror=fail;loader.src=pendingUrl;
        };
        xhr.onerror=xhr.ontimeout=function(){active=null;fail();};xhr.send();
      }
      if('serviceWorker' in navigator)navigator.serviceWorker.register('/sw.js').catch(function(){});
      var ageTimer=setInterval(showAge,5000);
      window.addEventListener('beforeunload',function(){stopped=true;clearTimeout(timer);clearTimeout(decodeTimer);clearInterval(ageTimer);if(active)active.abort();if(url)URL.revokeObjectURL(url);if(pendingUrl)URL.revokeObjectURL(pendingUrl);});
      update();
    }());
    </script></body></html>`;
}

function renderDetails(state, display) {
    const school = state.school.schedule;
    const items = school ? school.items.map(i => `<li class="${i.status === 'cancelled' ? 'cancelled' : ''}"><span>${school.mode === 'events' ? esc(date(i.startsAt)) + ' ' : ''}${i.allDay ? 'ตลอดวัน' : esc(itemTime(i))} ${esc(statusLabel(i.status))}</span><strong>${esc(i.title)}</strong><p>${i.room ? 'ห้อง ' + esc(i.room) : esc(eventScope(i))} ${esc(i.note)}</p></li>`).join('') : '';
    return `<!doctype html><html lang="th"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="60"><title>${esc(display.title)} MWIT</title><link rel="stylesheet" href="/vendor/fonts.css"><style>*{box-sizing:border-box}body{margin:0;background:#edf2f8;color:#123058;font-family:'LINE Seed Sans TH',sans-serif}main{max-width:780px;margin:auto;padding:24px}h1{font-size:30px}h2{font-size:24px;margin-top:0}.panel{background:white;padding:24px;margin:18px 0;border-radius:12px}.value{font-size:64px;font-weight:700;margin:0}p,li{line-height:1.7}ul{list-style:none;padding:0}li{padding:14px 0;border-top:1px solid #cedbea}li strong,li span{display:block}li strong{font-size:22px}.cancelled{color:#972038}a{color:#1555a4}.demo{background:#f4c64d;padding:12px}footer{font-size:14px}</style></head><body><main><h1>${esc(display.title)}</h1>${state.demo ? '<p class="demo">ข้อมูลตัวอย่าง</p>' : ''}<p>${esc(date(state.generatedAt))} อัปเดตเมื่อ ${esc(time(state.generatedAt))} น.</p>
      ${state.school.notices.map(n => `<section class="panel"><h2>${esc(n.title)}</h2><p>${esc(n.body)}</p></section>`).join('')}
      <section class="panel"><h2>คุณภาพอากาศ</h2><p class="value">${state.air.value === null ? '-' : Math.round(state.air.value)} <small>US AQI</small></p><p>${esc(state.air.category.label)}${state.air.status === 'stale' ? ' (รออัปเดต)' : ''}</p><p>${state.air.pm25 === null ? '' : `PM 2.5 ${state.air.pm25.toFixed(1)} มคก./ลบ.ม., `}${esc(state.air.source)} ข้อมูลเมื่อ ${esc(time(state.air.observedAt))} น.</p></section>
      <section class="panel"><h2>อากาศที่ศาลายา</h2><p class="value">${state.weather.temperature === null ? '-' : state.weather.temperature + '°C'}</p><p>${state.weather.status === 'unavailable' ? 'ยังไม่มีข้อมูล' : state.weather.status === 'stale' ? 'กำลังรออัปเดต' : 'โอกาสฝนตกรายชั่วโมง'}</p><ul>${state.weather.forecast.map(h => `<li>${esc(time(h.at))} น. ${h.probability === null ? '-' : h.probability + '%'}</li>`).join('')}</ul><p>Open-Meteo ข้อมูลเมื่อ ${esc(time(state.weather.observedAt))} น.</p></section>
      ${display.kind === 'schedule' ? `<section class="panel"><h2>ตารางเรียน ${esc(school?.scopeLabel || '')}</h2>${school ? `<p>${esc(school.message || school.dayLabel)}</p><ul>${items}</ul>` : '<p>ข้อมูลตารางเรียนไม่พร้อมใช้งาน</p>'}${display.mwitLinkUrl ? `<a href="${esc(display.mwitLinkUrl)}">ดูตารางเต็มใน MWIT-LINK</a>` : ''}</section>` : ''}
      <footer>คณะกรรมการนักเรียนมัลติมีเดีย</footer></main></body></html>`;
}

module.exports = { renderBoard, renderPlayer, renderDetails, esc };
