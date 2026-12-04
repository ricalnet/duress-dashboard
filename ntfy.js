'use strict';

const BASE = (process.env.NTFY_URL || '').replace(/\/$/, '');
const TOPIC = process.env.NTFY_TOPIC || '';
const TOKEN = process.env.NTFY_TOKEN || '';
const enabled = Boolean(BASE && TOPIC);

async function notify({ title, message, priority = 3, tags = [], topic }) {
  if (!enabled) return false;
  try {
    const r = await fetch(`${BASE}/`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(TOKEN ? { authorization: `Bearer ${TOKEN}` } : {}) },
      body: JSON.stringify({ topic: topic || TOPIC, title, message, priority, tags }),
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) { console.error(`[ntfy] HTTP ${r.status}`); return false; }
    return true;
  } catch (e) { console.error('[ntfy] gagal:', e.message); return false; }
}

function describe() {
  if (!enabled) return 'ntfy: mati (NTFY_URL/NTFY_TOPIC kosong)';
  let host = BASE;
  try { host = new URL(BASE).host; } catch {}
  const plain = BASE.startsWith('http://') && TOKEN ? ' PERINGATAN: http:// mengirim token tanpa enkripsi' : '';
  return `ntfy: aktif -> ${host} (token: ${TOKEN ? 'ya' : 'tidak'})${plain}`;
}

module.exports = { notify, enabled, describe };
