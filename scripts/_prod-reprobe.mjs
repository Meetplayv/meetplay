// Re-run the original production probes against the deployed fix.
const BASE = 'https://meetplay-production.up.railway.app';

const post = async (body) => {
  const r = await fetch(BASE + '/api/rooms', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await r.json().catch(() => null);
  return { status: r.status, name: json?.room?.name, id: json?.room?.id, hostToken: json?.hostToken };
};

const show = (label, ok) => console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}`);

console.log('===== PROBE 1: <script>alert(1)</script> (previously 201, stored raw) =====');
const a = await post({ name: '<script>alert(1)</script>' });
console.log('  status: ' + a.status);
console.log('  stored: ' + JSON.stringify(a.name));
show('markup not stored', !JSON.stringify(a.name ?? '').includes('<script>'));
console.log('  id: ' + a.id);

console.log('\n===== PROBE 2: 5000-char name (previously stored 5000) =====');
const b = await post({ name: 'y'.repeat(5000) });
console.log('  status: ' + b.status);
console.log('  stored length: ' + (b.name?.length ?? 0));
show('capped at 120', (b.name?.length ?? 0) <= 120);
console.log('  id: ' + b.id);

console.log('\n===== PROBE 3: control chars + mixed markup =====');
const c = await post({ name: 'Evil\u0000<img src=x onerror=alert(1)>\nRoom' });
console.log('  stored: ' + JSON.stringify(c.name));
const clean = c.name ?? '';
show('no < or >', !/[<>]/.test(clean));
show('no control chars', !/[\u0000-\u001f]/.test(clean));

console.log('\n===== CONTROL: legitimate name must still work =====');
const d = await post({ name: 'Prod Verify' });
console.log('  status: ' + d.status);
console.log('  stored: ' + JSON.stringify(d.name));
show('unchanged', d.name === 'Prod Verify');

console.log('\n===== rooms created by this run (cleanup.ts purges in 24h) =====');
for (const r of [a, b, c, d]) if (r.id) console.log('  ' + r.id + '  ' + JSON.stringify((r.name ?? '').slice(0, 28)));
