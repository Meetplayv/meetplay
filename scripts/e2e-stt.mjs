/**
 * E2E probe: drive /api/stt exactly like the browser does, with real corpus
 * audio, and print every frame the server sends back.
 *
 * The browser path is: Configure JSON -> raw PCM16 16k mono frames.
 * This script does the same, then logs any stt:revision frame it receives --
 * so we see whether the correction is produced, what its payload is, and
 * (by echoing the caption we would have stored) whether the client-side
 * matcher could possibly find it.
 *
 * Usage: node scripts/e2e-stt.mjs <wav> [wav2 ...]
 */
import WebSocket from 'ws';
import fs from 'node:fs';
import path from 'node:path';

const HOST = process.env.STT_HOST ?? 'ws://127.0.0.1:3001/api/stt';
const FRAME_MS = 100;
const BYTES_PER_MS = 32; // PCM16 mono @16k = 32 bytes/ms

function readWav(file) {
  const buf = fs.readFileSync(file);
  let off = 12;
  let fmt = null;
  let data = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    const body = off + 8;
    if (id === 'fmt ') fmt = buf.subarray(body, body + size);
    if (id === 'data') {
      data = buf.subarray(body, Math.min(body + size, buf.length));
      break;
    }
    off = body + size + (size % 2);
  }
  if (!fmt || !data) throw new Error(`not a wav: ${file}`);
  const channels = fmt.readUInt16LE(2);
  const rate = fmt.readUInt32LE(4);
  const bits = fmt.readUInt16LE(14);
  if (bits !== 16) throw new Error(`${file}: ${bits}-bit, need 16-bit PCM`);
  let pcm = Buffer.from(data); // COPY, not a view: ws may queue the buffer
  if (channels === 2) {
    const n = Math.floor(pcm.length / 4);
    const out = Buffer.alloc(n * 2);
    for (let i = 0; i < n; i++) {
      const l = pcm.readInt16LE(i * 4);
      const r = pcm.readInt16LE(i * 4 + 2);
      out.writeInt16LE(Math.max(-32768, Math.min(32767, (l + r) >> 1)), i * 2);
    }
    pcm = out;
  }
  return { pcm, rate, channels, bits };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function runOne(file, idx) {
  const { pcm, rate } = readWav(file);
  console.log(
    `\n=== [${idx}] ${path.basename(file)}  ${(pcm.length / 32000).toFixed(2)}s  ${rate}Hz`
  );

  const frames = [];
  const ws = new WebSocket(HOST);
  await new Promise((res, rej) => {
    ws.once('open', res);
    ws.once('error', rej);
    setTimeout(() => rej(new Error('open timeout')), 10000);
  });

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (msg.type === 'stt:revision') {
      frames.push(msg);
      console.log('  <<< stt:revision');
      console.log('      ', JSON.stringify(msg.payload));
    } else if (msg.type === 'caption:event' && msg.payload?.isFinal) {
      console.log('  <<< caption FINAL  text=', JSON.stringify(msg.payload.text));
    }
  });

  ws.send(JSON.stringify({ type: 'Configure', encoding: 'linear16', sample_rate: 16000 }));

  const step = FRAME_MS * BYTES_PER_MS;
  let sent = 0;
  for (let off = 0; off < pcm.length; off += step) {
    const slice = Buffer.from(pcm.subarray(off, Math.min(off + step, pcm.length)));
    ws.send(slice);
    sent += slice.length;
    await sleep(FRAME_MS);
  }
  console.log(
    `  sent ${sent}B of ${pcm.length}B (${(sent / 32000).toFixed(2)}s)`
  );

  // Trailing silence lets Flux commit the final turn.
  ws.send(Buffer.alloc(16000 * 2 * 2));
  await sleep(3000);

  try {
    ws.send(JSON.stringify({ type: 'CloseStream' }));
  } catch {}
  await sleep(2500);
  try {
    ws.close();
  } catch {}

  if (!frames.length) console.log('  >>> NO stt:revision frames');
  else {
    console.log(`  >>> ${frames.length} revision(s)`);
    for (const f of frames) {
      const p = f.payload ?? {};
      console.log(
        `      match-key: ${JSON.stringify((p.original ?? '').trim())}` +
          `  -> ${JSON.stringify((p.text ?? '').slice(0, 60))}` +
          `  sim=${p.similarity}`
      );
    }
  }
  return frames;
}

const files = process.argv.slice(2);
if (!files.length) {
  console.error('usage: node scripts/e2e-stt.mjs <wav> [wav2 ...]');
  process.exit(2);
}
let total = 0;
for (let i = 0; i < files.length; i++) {
  try {
    total += (await runOne(files[i], i)).length;
  } catch (e) {
    console.log(`  !! ${path.basename(files[i])} failed: ${e.message}`);
  }
}
console.log(`\n==== TOTAL revisions received: ${total}`);
process.exit(0);
