// Live page extras: ticking clock, photo crossfade, data refresh. ES5 for signage browsers.
(function () {
    'use strict';
    var MINUTE = 60000;
    var started = Date.now(), lastTick = started, failures = 0, offset = 0, index = 0, busy = false;
    var clock = document.getElementById('clock'), date = document.getElementById('date');
    var photos = album(document), shown = document.querySelector('.photo'), loading = false;

    function album(doc) { return JSON.parse(doc.body.getAttribute('data-photos')); }
    function get(url, done) {
        var xhr = new XMLHttpRequest();
        xhr.open('GET', url, true);
        xhr.timeout = 20000;
        xhr.onload = function () { done(xhr.status === 200 ? xhr.responseText : null); };
        xhr.onerror = xhr.ontimeout = function () { done(null); };
        xhr.send();
    }
    function syncTime() {
        var sent = Date.now();
        get('/api/time', function (text) {
            var at = Date.parse(text);
            if (isFinite(at)) offset = at + (Date.now() - sent) / 2 - Date.now();
        });
    }
    function tick() {
        // Timers stop while a panel sleeps. Catch up as soon as it wakes.
        if (Date.now() - lastTick > 90000) { syncTime(); refresh(); }
        lastTick = Date.now();
        var at = new Date(Date.now() + offset);
        clock.textContent = at.toLocaleTimeString('th-TH', { timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }) + ' น.';
        date.textContent = at.toLocaleDateString('th-TH', { timeZone: 'Asia/Bangkok', weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
    }
    // A failed refresh keeps the last reading on screen.
    function refresh() {
        if (busy) return;
        busy = true;
        get(document.body.getAttribute('data-refresh'), function (text) {
            busy = false;
            if (!text) {
                if (++failures >= 3) document.getElementById('sources').textContent = 'เชื่อมต่อไม่ได้ ข้อมูลที่เห็นอาจเก่าแล้ว';
                return;
            }
            failures = 0;
            // Hourly reload picks up deployments, and only runs while the server answers.
            if (Date.now() - started > 60 * MINUTE) { window.location.reload(); return; }
            var next = new DOMParser().parseFromString(text, 'text/html');
            ['cards', 'sources', 'scene', 'ground'].forEach(function (id) {
                var from = next.getElementById(id);
                var to = document.getElementById(id);
                // Skip identical markup so running animations do not restart.
                if (from && to.innerHTML !== from.innerHTML) to.innerHTML = from.innerHTML;
            });
            photos = album(next);
        });
    }
    function nextPhoto() {
        if (loading) return;
        var previous = shown, image = new Image();
        index = (index + 1) % photos.length;
        if (previous.getAttribute('src') === photos[index]) index = (index + 1) % photos.length;
        loading = true;
        image.className = 'photo';
        image.alt = '';
        // A photo that never finishes loading must not stop the slideshow.
        var guard = setTimeout(function () { image.onload = image.onerror = null; loading = false; }, 20000);
        image.onerror = function () { clearTimeout(guard); loading = false; };
        image.onload = function () {
            clearTimeout(guard);
            previous.parentNode.insertBefore(image, previous.nextSibling);
            image.offsetWidth; // Commit opacity 0 so the fade runs.
            image.className = 'photo on';
            shown = image;
            setTimeout(function () { previous.parentNode.removeChild(previous); loading = false; }, 2500);
        };
        image.src = photos[index];
    }

    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(function () {});
    syncTime(); tick();
    setInterval(tick, 1000);
    setInterval(syncTime, 5 * MINUTE);
    setInterval(refresh, MINUTE);
    setInterval(nextPhoto, 30000);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) refresh(); });
}());
