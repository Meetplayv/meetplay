// Preflight: call the prod delete endpoint with a metadataFilter that matches
// nothing, to observe the current behaviour before deploying the fix.
// Usage (from meetplay): node --env-file=.env.dev scripts/../server/scripts/preflight-delete.cjs
const fs = require('fs');
const path = require('path');

const envPath = path.join(__dirname, '..', '..', '.env.dev');
const raw = fs.readFileSync(envPath, 'utf8');
const keyLine = raw.split(/\r?\n/).find((l) => l.startsWith('OMNILEARN_API_KEY='));
const key = keyLine.slice('OMNILEARN_API_KEY='.length).trim().replace(/^["']|["']$/g, '');
const base = process.env.OMNILEARN_URL || 'https://omnilearn-api-production.up.railway.app';

(async () => {
  const res = await fetch(base + '/api/v1/knowledge/delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
    body: JSON.stringify({ metadataFilter: { meetingId: 'preflight-does-not-exist' } }),
  });
  console.log('HTTP ' + res.status);
  console.log(await res.text());
})().catch((e) => {
  console.error('FAILED: ' + e.message);
  process.exit(1);
});
