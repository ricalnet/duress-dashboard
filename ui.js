'use strict';
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const P = {
  power: 'M13 3h-2v10h2V3zm4.83 2.17l-1.42 1.42C17.99 7.86 19 9.81 19 12c0 3.87-3.13 7-7 7s-7-3.13-7-7c0-2.19 1.01-4.14 2.58-5.42L6.17 5.17C4.23 6.82 3 9.26 3 12c0 4.97 4.03 9 9 9s9-4.03 9-9c0-2.74-1.23-5.18-3.17-6.83z',
  shield: 'M12 1L3 5v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V5l-9-4zm-2 16l-4-4 1.41-1.41L10 14.17l6.59-6.59L18 9l-8 8z',
  check: 'M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z',
  close: 'M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z',
  warn: 'M1 21h22L12 2 1 21zm12-3h-2v-2h2v2zm0-4h-2v-4h2v4z',
  info: 'M11 7h2v2h-2zm0 4h2v6h-2zm1-9C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.41 0-8-3.59-8-8s3.59-8 8-8 8 3.59 8 8-3.59 8-8 8z',
  lock: 'M18 8h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2zm-6 9c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2zm3.1-9H8.9V6c0-1.71 1.39-3.1 3.1-3.1 1.71 0 3.1 1.39 3.1 3.1v2z',
  login: 'M11 7L9.6 8.4l2.6 2.6H2v2h10.2l-2.6 2.6L11 17l5-5-5-5zm9 12h-8v2h8c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2h-8v2h8v14z',
};
const svg = (k, cls) => `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"${cls ? ` class="${cls}"` : ''}><path d="${P[k]}"/></svg>`;

const LIGHT = '--bg:#F8F9FF;--surf-c:#ECEEF4;--on-surf:#191C20;--on-var:#44474E;--outline-var:#C4C6D0;'
  + '--primary:#0B57D0;--on-primary:#FFFFFF;--primary-c:#D3E3FD;--on-primary-c:#041E49;--secondary-c:#DAE2F9;--on-secondary-c:#131C2B;'
  + '--err:#B3261E;--on-err:#FFFFFF;--err-c:#F9DEDC;--on-err-c:#410E0B;--ok-c:#C4EED0;--on-ok-c:#002111;--warn-c:#FFDFA0;--on-warn-c:#261A00;--theme:#F8F9FF;';
const DARK = '--bg:#111318;--surf-c:#1D2024;--on-surf:#E2E2E9;--on-var:#C4C6D0;--outline-var:#44474E;'
  + '--primary:#A8C7FA;--on-primary:#062E6F;--primary-c:#0842A0;--on-primary-c:#D3E3FD;--secondary-c:#3E4759;--on-secondary-c:#DAE2F9;'
  + '--err:#F2B8B5;--on-err:#601410;--err-c:#8C1D18;--on-err-c:#F9DEDC;--ok-c:#0B4A22;--on-ok-c:#C4EED0;--warn-c:#5B4200;--on-warn-c:#FFDFA0;--theme:#111318;';

const css = `
:root{${LIGHT}}
@media (prefers-color-scheme:dark){:root:not([data-theme=light]){${DARK}}}
:root[data-theme=light]{${LIGHT}}
:root[data-theme=dark]{${DARK}}
*{box-sizing:border-box}
svg{fill:currentColor}
[hidden]{display:none!important}
html{-webkit-text-size-adjust:100%;color-scheme:light dark}
body{margin:0;min-height:100vh;min-height:100dvh;background:var(--bg);color:var(--on-surf);font-family:Roboto,"Segoe UI",system-ui,-apple-system,"Helvetica Neue",Arial,sans-serif;font-size:16px;line-height:24px;-webkit-font-smoothing:antialiased}
.page{width:100%;max-width:480px;margin:0 auto;padding:max(8px,env(safe-area-inset-top)) max(16px,env(safe-area-inset-right)) max(32px,env(safe-area-inset-bottom)) max(16px,env(safe-area-inset-left));display:flex;flex-direction:column;gap:16px;min-height:100vh;min-height:100dvh}
.page.center{justify-content:center;padding-top:max(32px,env(safe-area-inset-top))}
.appbar{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:64px}
.brand{display:flex;align-items:center;gap:12px;min-width:0}
.logo{width:40px;height:40px;border-radius:12px;background:var(--primary-c);color:var(--on-primary-c);display:grid;place-items:center;flex:none}
.logo svg{width:24px;height:24px}
.logo-lg{width:56px;height:56px;border-radius:16px;margin-bottom:24px}.logo-lg svg{width:32px;height:32px}
.brand-name{font-weight:500;letter-spacing:.01em;white-space:nowrap}
.id-row{display:flex;align-items:center;gap:12px;margin-bottom:20px;min-width:0}
.avatar{width:40px;height:40px;border-radius:50%;background:var(--primary-c);color:var(--on-primary-c);display:grid;place-items:center;font-size:16px;line-height:24px;font-weight:500;flex:none}
.id-text{display:flex;flex-direction:column;min-width:0}
.id-label{font-size:12px;line-height:16px;color:var(--on-var)}
.id-name{font-size:16px;line-height:24px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.card{border-radius:28px;padding:24px}
.card-filled{background:var(--surf-c)}
.card-outlined{border:1px solid var(--outline-var);padding:20px 24px}
h1{margin:0 0 8px;font-size:28px;line-height:36px;font-weight:400}
h2{margin:0;font-size:16px;line-height:24px;font-weight:500}
.result h2{font-size:24px;line-height:32px;font-weight:400;margin-bottom:8px}
.support{margin:0 0 24px;font-size:14px;line-height:20px;color:var(--on-var)}
.result .support{margin-bottom:8px}
.result:focus{outline:none}
.btn{position:relative;display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:48px;padding:0 24px;border:0;border-radius:999px;font-family:inherit;font-size:14px;line-height:20px;font-weight:500;letter-spacing:.1px;cursor:pointer;text-decoration:none;overflow:hidden;touch-action:manipulation;-webkit-tap-highlight-color:transparent}
.btn::before{content:"";position:absolute;inset:0;background:currentColor;opacity:0;transition:opacity .15s;z-index:0}
.btn>*{position:relative;z-index:1}
@media (hover:hover){.btn:hover::before{opacity:.08}}
.btn:focus-visible::before,.btn:active::before{opacity:.12}
.btn svg{width:20px;height:20px;flex:none}
.btn-block{width:100%}
.btn-filled{background:var(--primary);color:var(--on-primary)}
.btn-tonal{background:var(--secondary-c);color:var(--on-secondary-c)}
.btn-text{background:transparent;color:var(--primary);padding:0 12px}
.btn-danger{width:100%;min-height:72px;border-radius:24px;background:var(--err);color:var(--on-err);font-size:18px;line-height:24px;gap:12px}
.btn-danger svg{width:28px;height:28px}
#panic-ico{display:inline-flex;align-items:center}
.btn:disabled{cursor:default}.btn:disabled::before{display:none}
.btn:disabled:not([aria-busy=true]){opacity:.38}
.btn[aria-busy=true]{cursor:progress}
:focus-visible{outline:3px solid var(--primary);outline-offset:3px}
.spin{display:inline-block;width:22px;height:22px;border-radius:50%;border:3px solid currentColor;border-right-color:transparent;animation:spin .8s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}
.banner{display:flex;align-items:flex-start;gap:12px;margin-top:16px;padding:12px 16px;border-radius:16px;font-size:14px;line-height:20px}
.banner svg{width:20px;height:20px;flex:none}
.banner.info{background:var(--secondary-c);color:var(--on-secondary-c)}
.banner.ok{background:var(--ok-c);color:var(--on-ok-c)}
.banner.warn{background:var(--warn-c);color:var(--on-warn-c)}
.banner.err{background:var(--err-c);color:var(--on-err-c)}
.link{color:inherit;font-weight:500;text-decoration:underline}
.card-head{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:32px}
.chip{display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 12px;border-radius:8px;font-size:14px;line-height:20px;font-weight:500;white-space:nowrap}
.chip svg{width:18px;height:18px}
.chip-ok{background:var(--ok-c);color:var(--on-ok-c)}.chip-warn{background:var(--warn-c);color:var(--on-warn-c)}
.rows{list-style:none;margin:8px 0 0;padding:0}
.row{display:flex;align-items:center;gap:16px;min-height:56px;padding:8px 0;border-top:1px solid var(--outline-var)}
.row:first-child{border-top:0}
.ico{width:32px;height:32px;border-radius:50%;display:grid;place-items:center;flex:none}
.ico svg{width:20px;height:20px}
.ico-ok{background:var(--ok-c);color:var(--on-ok-c)}.ico-no{background:var(--err-c);color:var(--on-err-c)}
.ico-warn{background:var(--warn-c);color:var(--on-warn-c)}.ico-info{background:var(--secondary-c);color:var(--on-secondary-c)}
.result .ico-lg{width:56px;height:56px;margin-bottom:16px}.result .ico-lg svg{width:32px;height:32px}
.row-body{flex:1;min-width:0;display:flex;flex-direction:column}
.row-label{font-size:16px;line-height:24px}
.row-text{font-size:14px;line-height:20px;color:var(--on-var)}
.small{margin:12px 0 0;font-size:12px;line-height:16px;color:var(--on-var)}
.note{margin:0 8px;font-size:12px;line-height:16px;color:var(--on-var)}
@media (max-width:359px){.page{padding-left:max(12px,env(safe-area-inset-left));padding-right:max(12px,env(safe-area-inset-right))}.card{padding:20px;border-radius:24px}.card-outlined{padding:16px 20px}h1{font-size:24px;line-height:32px}.btn-danger{min-height:64px;font-size:16px;gap:8px}.btn-danger svg{width:24px;height:24px}.brand-name{font-size:15px}}
@media (min-width:600px){
.page{max-width:600px;gap:24px}
.page.center{max-width:520px}
.appbar{min-height:72px}
.card{padding:32px}.card-outlined{padding:24px 32px}
.logo{width:44px;height:44px;border-radius:14px}
h1{font-size:32px;line-height:40px}
.result h2{font-size:28px;line-height:36px}
.support{font-size:16px;line-height:24px}
.note{margin:0 16px;font-size:13px;line-height:18px}
}
@media (min-width:840px){
.page.dash{max-width:1040px;display:grid;grid-template-columns:minmax(0,7fr) minmax(0,5fr);column-gap:24px;row-gap:24px;align-content:start}
.dash .appbar,.dash .note{grid-column:1/-1}
.dash #hero{grid-column:1;align-self:start}
.dash #cov-box{grid-column:2;grid-row:2;align-self:start}
.dash .result{grid-column:1/-1;justify-self:center;width:100%;max-width:560px}
.page.center{max-width:560px}
}
@media (min-width:1200px){.page.dash{max-width:1120px;column-gap:32px}}
@media (max-height:480px) and (orientation:landscape){.page.center{justify-content:flex-start;padding-top:16px}.btn-danger{min-height:64px}.logo-lg{margin-bottom:16px}}
@media (forced-colors:active){.btn,.card-filled,.chip{border:1px solid CanvasText}}
@media (prefers-reduced-motion:reduce){*{transition:none!important}.spin{animation-duration:2.4s}}`;

function shell(title, body) {
  return `<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="color-scheme" content="light dark"><meta name="theme-color" content="#F8F9FF" media="(prefers-color-scheme: light)"><meta name="theme-color" content="#111318" media="(prefers-color-scheme: dark)">
<meta name="robots" content="noindex,nofollow"><title>${esc(title)}</title><style>${css}</style></head><body>${body}</body></html>`;
}

const appTitle = () => (process.env.APP_TITLE || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 40) || 'Mode darurat';
const discreet = () => /^(1|true|yes|on)$/i.test(String(process.env.LOGIN_PAGE_DISCREET || '').trim());

function loginPage() {
  const d = discreet();
  return shell('Masuk', `<main class="page center"><section class="card card-filled">
<span class="logo logo-lg">${svg(d ? 'lock' : 'shield')}</span>
<h1>${d ? esc(appTitle()) : 'Mode darurat akun'}</h1>
<p class="support">${d ? 'Masuk dengan akun Authentik Anda.' : 'Masuk dengan akun Authentik Anda. Setelah masuk, satu tombol akan menonaktifkan akun Anda sendiri.'}</p>
<a class="btn btn-filled btn-block" href="/login"><span>Masuk dengan Authentik</span>${svg('login')}</a>
</section></main>`);
}

function errorPage() {
  return shell('Terjadi kesalahan', `<main class="page center"><section class="card card-filled result">
<span class="ico ico-no ico-lg">${svg('warn')}</span>
<h2>Terjadi kesalahan</h2>
<p class="support">Coba masuk lagi.</p>
<a class="btn btn-tonal" href="/">Kembali</a>
</section></main>`);
}

function client(csrf, P) {
  const $ = (id) => document.getElementById(id);
  const svg = (k) => `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${P[k]}"/></svg>`;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const ico = (kind) => { const s = el('span', `ico ico-${kind}`); s.innerHTML = svg({ ok: 'check', no: 'close', warn: 'warn', info: 'info' }[kind]); return s; };
  const row = (label, kind, text) => {
    const li = el('li', 'row'); const b = el('div', 'row-body');
    b.append(el('span', 'row-label', label)); if (text) b.append(el('span', 'row-text', text));
    li.append(ico(kind), b); return li;
  };
  const btn = $('panic'), msg = $('msg'), bi = $('panic-ico'), lbl = $('panic-lbl');
  const BI = { info: 'info', ok: 'check', warn: 'warn', err: 'warn' };
  function say(kind, ...parts) {
    msg.textContent = '';
    if (!kind) return;
    const b = el('div', `banner ${kind}`); const ic = el('span'); ic.innerHTML = svg(BI[kind]);
    const t = el('span'); parts.forEach((p) => t.append(p)); b.append(ic.firstChild, t); msg.append(b);
  }
  function busy(on) {
    btn.disabled = on; if (on) btn.setAttribute('aria-busy', 'true'); else btn.removeAttribute('aria-busy');
    if (on) { bi.textContent = ''; bi.append(el('span', 'spin')); } else bi.innerHTML = svg('power');
    lbl.textContent = on ? 'Memproses\u2026' : 'Nonaktifkan akun saya';
  }
  function expired() {
    busy(false); btn.disabled = true;
    const a = el('a', 'link', 'Masuk ulang'); a.href = '/login';
    say('warn', 'Sesi Anda berakhir, tombol belum aktif. ', a, ' lalu tekan lagi.');
  }
  async function alive() {
    try { const r = await fetch('/session', { credentials: 'same-origin', cache: 'no-store' }); if (r.status === 401) { expired(); return false; } } catch (e) { }
    return true;
  }
  const SYS = [['nextcloud', 'Nextcloud'], ['matrix', 'Matrix'], ['vaultwarden', 'Vaultwarden']];
  const RES = { ok: ['ok', 'Dinonaktifkan'], notfound: ['warn', 'Tidak ada akun yang cocok'], failed: ['no', 'Belum terkonfirmasi, dicoba ulang'], blocked: ['no', 'Perlu diperiksa admin'] };
  function showResult(j) {
    const bad = SYS.filter(([k]) => j[k] === 'failed' || j[k] === 'blocked');
    const nf = SYS.filter(([k]) => j[k] === 'notfound');
    const ul = $('result-rows'); ul.textContent = '';
    ul.append(row('Authentik (login SSO)', 'ok', 'Dinonaktifkan'));
    SYS.forEach(([k, name]) => { const r = RES[j[k]]; if (r) ul.append(row(name, r[0], r[1])); });
    const big = $('result-ico'); big.className = `ico ico-lg ico-${bad.length ? 'warn' : 'ok'}`; big.innerHTML = svg(bad.length ? 'warn' : 'check');
    $('result-title').textContent = bad.length ? 'Dinonaktifkan sebagian' : 'Akun dinonaktifkan';
    let sub = bad.length
      ? `Belum terkonfirmasi di: ${bad.map((x) => x[1]).join(', ')}. Sistem mencoba ulang bila memungkinkan; hubungi administrator bila perlu.`
      : 'Sesi ditutup. Halaman ini akan dikosongkan.';
    if (nf.length) sub += ` Tidak ada akun yang cocok di: ${nf.map((x) => x[1]).join(', ')}.`;
    $('result-sub').textContent = sub;
    $('hero').hidden = true; $('cov-box').hidden = true; const out = $('out'); if (out) out.remove();
    const rs = $('result'); rs.hidden = false; rs.focus();
    setTimeout(() => location.replace('about:blank'), bad.length ? 12000 : 3500);
  }
  btn.addEventListener('click', async () => {
    busy(true); say('info', 'Menonaktifkan\u2026');
    let r;
    try { r = await fetch('/duress', { method: 'POST', headers: { 'x-csrf-token': csrf, 'content-type': 'application/json' }, body: '{}', credentials: 'same-origin' }); }
    catch (e) { busy(false); say('err', 'Tidak ada koneksi ke server. Periksa jaringan lalu tekan lagi.'); return; }
    if (r.status === 401) { expired(); return; }
    if (r.status === 403) { busy(false); say('warn', 'Halaman ini kedaluwarsa. Muat ulang halaman atau masuk ulang, lalu tekan lagi.'); return; }
    if (r.status === 429) { busy(false); say('warn', 'Terlalu cepat. Tunggu beberapa detik lalu tekan lagi.'); return; }
    if (!r.ok) { busy(false); say('err', 'Gagal. Tekan lagi, atau hubungi administrator Anda.'); return; }
    let j = {}; try { j = await r.json(); } catch (e) { }
    showResult(j);
  });
  const LABEL = { authentik: 'Authentik (login SSO)', nextcloud: 'Nextcloud', matrix: 'Matrix', vaultwarden: 'Vaultwarden' };
  const COV = { ok: ['ok', 'Tercakup'], notfound: ['no', 'Akun tidak ditemukan'], blocked: ['warn', 'Perlu diperiksa admin'], failed: ['warn', 'Belum bisa diperiksa'] };
  async function loadCov() {
    const ul = $('cov'), note = $('cov-note'), chip = $('cov-chip');
    try {
      const r = await fetch('/coverage', { credentials: 'same-origin', cache: 'no-store' });
      if (r.status === 401) { expired(); return; }
      if (!r.ok) throw new Error('cakupan');
      const j = await r.json(); ul.textContent = ''; let gap = 0;
      Object.keys(LABEL).forEach((k) => {
        if (!j[k] || j[k] === 'skipped') return;
        const [kind, text] = COV[j[k]] || COV.failed; if (kind !== 'ok') gap += 1;
        ul.append(row(LABEL[k], kind, text));
      });
      ul.setAttribute('aria-busy', 'false');
      chip.className = `chip chip-${gap ? 'warn' : 'ok'}`; chip.textContent = '';
      const ci = el('span'); ci.innerHTML = svg(gap ? 'warn' : 'check'); chip.append(ci.firstChild, el('span', '', gap ? `${gap} perlu perhatian` : 'Semua tercakup')); chip.hidden = false;
      note.textContent = gap ? 'Ada sistem yang belum tercakup (akun tidak ditemukan atau perlu diperiksa). Jika Anda punya akun di sana, hubungi administrator. Tombol tetap menonaktifkan sistem yang tercakup.' : '';
    } catch (e) { ul.textContent = ''; ul.append(row('Cakupan belum bisa diperiksa sekarang', 'info', 'Tombol tetap berfungsi.')); }
  }
  loadCov();
  alive(); setInterval(alive, 30000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) alive(); });
  $('out').addEventListener('click', async () => { await fetch('/logout', { method: 'POST' }); location.reload(); });
}

function dashboardPage(u, csrf, notice) {
  const name = String(u.name || u.username || '');
  const initial = (Array.from(name.trim())[0] || '?').toUpperCase();
  return shell(appTitle(), `<main class="page dash">
<header class="appbar">
  <div class="brand"><span class="logo">${svg('shield')}</span><span class="brand-name">${esc(appTitle())}</span></div>
  <button class="btn btn-text" id="out" type="button">Keluar</button>
</header>
<section class="card card-filled" id="hero" aria-labelledby="h1">
  <div class="id-row"><span class="avatar" aria-hidden="true">${esc(initial)}</span><div class="id-text"><span class="id-label">Masuk sebagai</span><span class="id-name" title="${esc(name)}">${esc(name)}</span></div></div>
  <h1 id="h1">Tombol darurat</h1>
  <p class="support">Satu ketukan menonaktifkan akun Anda seketika. Hanya akun Anda yang terpengaruh.</p>
  <button id="panic" class="btn btn-danger" type="button" aria-describedby="msg"><span id="panic-ico">${svg('power')}</span><span id="panic-lbl">Nonaktifkan akun saya</span></button>
  <div id="msg" role="status" aria-live="polite"></div>
  <noscript><div class="banner warn"><span>Aktifkan JavaScript agar tombol ini berfungsi.</span></div></noscript>
</section>
<section class="card card-filled result" id="result" tabindex="-1" hidden>
  <span id="result-ico" class="ico ico-lg ico-ok"></span>
  <h2 id="result-title"></h2>
  <p class="support" id="result-sub"></p>
  <ul class="rows" id="result-rows"></ul>
</section>
<section class="card card-outlined" id="cov-box" aria-labelledby="cov-h">
  <div class="card-head"><h2 id="cov-h">Cakupan Anda</h2><span id="cov-chip" class="chip" hidden></span></div>
  <ul class="rows" id="cov" aria-busy="true"><li class="row"><span class="ico ico-info"><span class="spin"></span></span><div class="row-body"><span class="row-label">Memeriksa cakupan\u2026</span></div></li></ul>
  <p class="small" id="cov-note"></p>
</section>
<p class="note">Pemulihan hanya bisa dilakukan administrator Authentik Anda. Sepakati prosedur verifikasi dengannya sebelum memakai tombol ini. ${esc(notice || '')}</p>
<script>(${client.toString()})(${JSON.stringify(csrf)}, ${JSON.stringify(P)});</script>
</main>`);
}

module.exports = { shell, loginPage, dashboardPage, errorPage, esc };