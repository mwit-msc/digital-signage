// Campus photographs by @mumnai_mwit. File names start with the album they belong to.
const fs = require('node:fs');
const path = require('node:path');
const files = fs.readdirSync(path.join(__dirname, '../static/assets/campus')).filter(file => file.endsWith('.webp')).sort();
const albums = { day: [], evening: [] };
for (const file of files) albums[file.startsWith('evening-') ? 'evening' : 'day'].push('/assets/campus/' + file);

// Daylight photos from 06:00 to 17:00 in Bangkok, sunset photos for the rest.
function albumAt(at) {
    const hour = new Date(at + 7 * 3600000).getUTCHours();
    return hour >= 6 && hour < 17 ? albums.day : albums.evening;
}

module.exports = { albumAt };
