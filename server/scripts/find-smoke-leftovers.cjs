// Find leftover smoke-test nodes in the Omnilearn graph from earlier runs
// (written while delete was broken, so they were never purged).
// Read-only: search only.
const fs = require('fs');
const path = require('path');

const envPath = path.join(__dirname, '..', '..', '.env.dev');
const raw = fs.readFileSync(envPath, 'utf8');
const keyLine = raw.split(/\r?\n/).find((l) => l.startsWith('OMNILEARN_API_KEY='));
const key = keyLine.slice('OMNILEARN_API_KEY='.length).trim().replace(/^["']|["']$/g, '');
const base = process.env.OMNILEARN_URL || 'https://omnilearn-api-production.up.railway.app';

const call = async (p, body) => {
  const r = await fetch(base + p, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
    body: JSON.stringify(body),
  });
  return { status: r.status, json: await r.json() };
};

(async () => {
  const { json } = await call('/api/v1/knowledge/search', { query: 'smoke', limit: 50 });
  const results = json.results || [];
  const leftovers = results.filter((n) => JSON.stringify(n).includes('meetplay-sdk-smoke'));

  console.log('search results      : ' + results.length);
  console.log('smoke-test leftovers: ' + leftovers.length);
  for (const n of leftovers) {
    const meta = n.metadata || {};
    console.log('  id=' + n.id + '  meetingId=' + (meta.meetingId || '?'));
  }
})().catch((e) => {
  console.error('FAILED: ' + e.message);
  process.exit(1);
});
