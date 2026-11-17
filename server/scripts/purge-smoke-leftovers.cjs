// Purge the leftover smoke-test nodes left behind when delete was broken.
// Targeted: deletes only the specific meetingId, now that delete works.
const fs = require('fs');
const path = require('path');

const envPath = path.join(__dirname, '..', '..', '.env.dev');
const raw = fs.readFileSync(envPath, 'utf8');
const keyLine = raw.split(/\r?\n/).find((l) => l.startsWith('OMNILEARN_API_KEY='));
const key = keyLine.slice('OMNILEARN_API_KEY='.length).trim().replace(/^["']|["']$/g, '');
const base = process.env.OMNILEARN_URL || 'https://omnilearn-api-production.up.railway.app';

const meetingId = process.argv[2];
if (!meetingId) {
  console.error('usage: node purge-smoke-leftovers.cjs <meetingId>');
  process.exit(1);
}
if (!meetingId.startsWith('meetplay-sdk-smoke-')) {
  console.error('refusing: only smoke-test meetingIds may be purged by this script');
  process.exit(1);
}

(async () => {
  const r = await fetch(base + '/api/v1/knowledge/delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
    body: JSON.stringify({ metadataFilter: { meetingId } }),
  });
  console.log('HTTP ' + r.status + ' ' + (await r.text()));
})().catch((e) => {
  console.error('FAILED: ' + e.message);
  process.exit(1);
});
