import fs from 'node:fs';
const dir = 'dist/assets';
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.js') && !f.includes('legacy'));
for (const f of files) {
  const s = fs.readFileSync(dir + '/' + f, 'utf8');
  const marks = [];
  if (/RoomContext/.test(s)) marks.push('RoomContext');
  if (/adaptiveStream/.test(s)) marks.push('livekit-core');
  if (/createElement\("audio"|attachAudio/.test(s)) marks.push('audio-attach');
  console.log(f.padEnd(32), ((s.length / 1024) | 0).toString().padStart(5) + 'KB', marks.join(','));
}
