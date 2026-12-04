'use strict';

const fs = require('fs');
const path = require('path');

module.exports = function createStore(session, { file, defaultTtlMs, flushMs = 500 }) {
  class FileStore extends session.Store {
    constructor() {
      super();
      this.map = new Map();
      this.timer = null;
      this.load();
      setInterval(() => this.purge(), 10 * 60 * 1000).unref();
    }

    load() {
      try {
        const o = JSON.parse(fs.readFileSync(file, 'utf8'));
        const now = Date.now();
        for (const [sid, v] of Object.entries(o)) if (v && typeof v.sess === 'string' && v.exp > now) this.map.set(sid, v);
      } catch (e) { if (e.code !== 'ENOENT') console.error('[session] gagal memuat berkas sesi:', e.message); }
    }

    expOf(sess) {
      const e = sess && sess.cookie && sess.cookie.expires;
      const t = e ? new Date(e).getTime() : NaN;
      return Number.isFinite(t) ? t : Date.now() + defaultTtlMs;
    }

    get(sid, cb) {
      const v = this.map.get(sid);
      if (!v) return cb(null, null);
      if (v.exp <= Date.now()) { this.map.delete(sid); this.schedule(); return cb(null, null); }
      try { return cb(null, JSON.parse(v.sess)); } catch (e) { return cb(e); }
    }

    set(sid, sess, cb) { this.map.set(sid, { sess: JSON.stringify(sess), exp: this.expOf(sess) }); this.schedule(); if (cb) cb(null); }

    touch(sid, sess, cb) {
      const v = this.map.get(sid);
      if (v) { v.exp = this.expOf(sess); this.schedule(); }
      if (cb) cb(null);
    }

    destroy(sid, cb) { this.map.delete(sid); this.schedule(); if (cb) cb(null); }

    purge() {
      const now = Date.now(); let n = 0;
      for (const [sid, v] of this.map) if (v.exp <= now) { this.map.delete(sid); n++; }
      if (n) this.schedule();
    }

    schedule() {
      if (this.timer) return;
      this.timer = setTimeout(() => { this.timer = null; this.flushSync(); }, flushMs);
    }

    flushSync() {
      if (this.timer) { clearTimeout(this.timer); this.timer = null; }
      try {
        const tmp = `${file}.tmp`;
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
        fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.map)), { mode: 0o600 });
        fs.renameSync(tmp, file);
      } catch (e) { console.error('[session] gagal menyimpan berkas sesi:', e.message); }
    }
  }
  return new FileStore();
};
