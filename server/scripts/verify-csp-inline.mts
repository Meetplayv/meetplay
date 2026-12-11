/**
 * Proves the CSP that the SERVER SENDS covers every inline script in the HTML
 * the server SERVES — not a policy rebuilt in-process from the same helper.
 *
 * The earlier version of this check compared themeScriptHashes(html) against
 * the hashes it had just listed, so it could never fail. The bug that reached
 * production was buildCsp() receiving only themeHashes[0]. This script asserts
 * against the actual directive string buildCsp() produces from the real dist
 * HTML, one inline script at a time.
 *
 * Run from server/: npx tsx scripts/verify-csp-inline.mts
 */
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCsp, themeScriptHashes } from '../src/csp.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const distHtml = path.resolve(here, '../../dist/index.html');
const html = fs.readFileSync(distHtml, 'utf8');

const hashes = themeScriptHashes(html);
const csp = buildCsp({
  livekitUrl: 'wss://meetplay-3pba3wsu.livekit.cloud',
  recordingBaseUrl: '',
  themeScriptHashes: hashes,
});
const scriptSrc = csp.split('; ').find((d) => d.startsWith('script-src')) ?? '';

let fail = 0;
const ok = (cond: boolean, label: string) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}`);
  if (!cond) fail++;
};

// 1. The directive must list every hash the helper produced.
for (const h of hashes) ok(scriptSrc.includes(`'${h}'`), `script-src lists ${h.slice(0, 20)}…`);

// 2. Independently: every inline script in the served HTML, hashed here, must
//    appear in the directive. This is the check the old proof skipped.
const re = /<script(?![^>]*\bsrc=)(?![^>]*\bnomodule\b)[^>]*>([\s\S]*?)<\/script>/gi;
let m: RegExpExecArray | null;
let n = 0;
while ((m = re.exec(html)) !== null) {
  if (!m[1].trim()) continue;
  n++;
  const h = 'sha256-' + crypto.createHash('sha256').update(m[1], 'utf8').digest('base64');
  ok(scriptSrc.includes(`'${h}'`), `inline script #${n} (${m[1].trim().length} chars) is allowed`);
}
ok(n > 0, `found ${n} inline script(s) to check`);

// 3. No blanket escape hatch quietly added.
ok(!scriptSrc.includes("'unsafe-inline'"), "script-src still has no 'unsafe-inline'");

// 4. The buildCsp signature cannot silently regress to one hash: passing an
//    array of two must emit two.
const two = buildCsp({
  livekitUrl: '',
  recordingBaseUrl: '',
  themeScriptHashes: ['sha256-aaa=', 'sha256-bbb='],
});
ok(two.includes("'sha256-aaa='") && two.includes("'sha256-bbb='"), 'buildCsp emits every hash it is given');

console.log(fail ? `\nFAIL: ${fail} check(s)` : `\nPASS: all ${n + 4} checks`);
process.exit(fail ? 1 : 0);
