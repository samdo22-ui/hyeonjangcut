import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import * as view from './views.js';

const ROOT = import.meta.dirname;
if (process.env.RAILWAY_ENVIRONMENT_ID && !process.env.RAILWAY_VOLUME_MOUNT_PATH) {
  console.error('볼륨이 없어 시작하지 않습니다. 이대로 켜면 배포할 때마다 데이터가 지워집니다. Railway에서 볼륨을 연결하세요.');
  process.exit(1);
}
const DATA = process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || path.join(ROOT, 'data');
const UPLOADS = path.join(DATA, 'uploads');
const FREE_LIMIT = 3;
const MAX_SPOTS = 40;
const MAX_PHOTO = 3 * 1024 * 1024;
const MAX_SIGNATURE = 1024 * 1024;
const MAX_FORM = 32 * 1024;
const SESSION_DAYS = 30;
const scrypt = promisify(crypto.scrypt);

fs.mkdirSync(UPLOADS, { recursive: true });
export const db = new DatabaseSync(path.join(DATA, 'app.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, pw TEXT NOT NULL,
    company TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '', logo TEXT,
    plan TEXT NOT NULL DEFAULT 'free', month TEXT NOT NULL DEFAULT '', used INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS sessions (
    hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, expires INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS reports (
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE,
    token TEXT UNIQUE NOT NULL, site TEXT NOT NULL, client TEXT NOT NULL DEFAULT '',
    work_date TEXT NOT NULL, worker TEXT NOT NULL DEFAULT '', memo TEXT NOT NULL DEFAULT '',
    version INTEGER NOT NULL DEFAULT 1, signed_name TEXT, signed_at TEXT, signature TEXT);
  CREATE INDEX IF NOT EXISTS reports_user ON reports (user_id);
  CREATE TABLE IF NOT EXISTS spots (
    id INTEGER PRIMARY KEY, report_id INTEGER NOT NULL REFERENCES reports ON DELETE CASCADE,
    name TEXT NOT NULL DEFAULT '', before TEXT, after TEXT);
  CREATE INDEX IF NOT EXISTS spots_report ON spots (report_id);
`);

const get = (sql, ...args) => db.prepare(sql).get(...args);
const all = (sql, ...args) => db.prepare(sql).all(...args);
const run = (sql, ...args) => db.prepare(sql).run(...args);
const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });
const token = () => crypto.randomBytes(24).toString('base64url');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const text = (v, max = 100) => String(v ?? '').trim().slice(0, max);

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function hashPassword(pw, salt = crypto.randomBytes(16).toString('hex')) {
  return `${salt}:${(await scrypt(pw, salt, 32, { N: 2 ** 14, r: 8, p: 5 })).toString('hex')}`;
}
async function checkPassword(pw, stored) {
  const actual = await hashPassword(pw, stored.split(':')[0]);
  return crypto.timingSafeEqual(Buffer.from(actual), Buffer.from(stored));
}

// In production the HTTPS proxy overwrites this header, so visitors cannot forge it. Railway: X-Real-IP, Cloudflare: CF-Connecting-IP.
function clientIp(req) {
  const ip = (process.env.NODE_ENV === 'production' && req.headers[process.env.IP_HEADER || 'x-real-ip']) || req.socket.remoteAddress;
  // One IPv6 customer holds a whole /64, so count by that prefix.
  return ip.includes(':') && !ip.includes('.') ? ip.split(':').slice(0, 4).join(':') : ip;
}

// shortcut: counts live in one process's memory, move to the DB when running several servers.
const attempts = new Map();
setInterval(() => attempts.forEach((a, key) => { if (a.until < Date.now()) attempts.delete(key); }), 10 * 60_000).unref();
// Counts the attempt before any await, so parallel requests cannot slip past the limit.
function throttle(key, max, minutes) {
  let a = attempts.get(key);
  if (!a || a.until < Date.now()) attempts.set(key, a = { count: 0, until: Date.now() + minutes * 60_000 });
  if (a.count >= max) throw new HttpError(429, `시도가 너무 많습니다. ${minutes}분 뒤에 다시 해 주세요.`);
  a.count++;
}

function startSession(res, userId) {
  const t = token();
  run('DELETE FROM sessions WHERE expires < ?', Date.now());
  run('INSERT INTO sessions VALUES (?, ?, ?)', sha(t), userId, Date.now() + SESSION_DAYS * 864e5);
  setCookie(res, t, SESSION_DAYS * 86400);
}
function setCookie(res, value, maxAge) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `sid=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`);
}
const sessionId = (req) => /(?:^|;\s*)sid=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1];
function currentUser(req) {
  const sid = sessionId(req);
  return sid && get('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.hash = ? AND s.expires > ?', sha(sid), Date.now());
}

async function readBody(req, max) {
  if (Number(req.headers['content-length']) > max) throw new HttpError(413, '파일이 너무 큽니다.');
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    if ((size += c.length) > max) throw new HttpError(413, '파일이 너무 큽니다.');
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}
const form = (body) => Object.fromEntries(new URLSearchParams(body.toString()));
function json(body) {
  try {
    const v = JSON.parse(body.toString());
    if (v && typeof v === 'object') return v;
  } catch { /* handled below */ }
  throw new HttpError(400, '잘못된 요청입니다.');
}

function saveImage(buf) {
  const ext = buf.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ? 'jpg'
    : buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? 'png' : null;
  if (!ext) throw new HttpError(400, 'JPG나 PNG 사진만 올릴 수 있습니다.');
  const name = `${token()}.${ext}`;
  fs.writeFileSync(path.join(UPLOADS, name), buf);
  return name;
}
const removeImage = (name) => { if (name) fs.rmSync(path.join(UPLOADS, name), { force: true }); };

function send(res, status, body, type = 'text/html; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type });
  res.end(body);
}
const page = (res, body, status = 200) => send(res, status, String(body));
const ok = (res, data = {}) => send(res, 200, JSON.stringify(data), 'application/json');
const redirect = (res, to) => { res.writeHead(303, { Location: to }); res.end(); };

const spotsOf = (reportId) => all('SELECT * FROM spots WHERE report_id = ? ORDER BY id', reportId);
const touch = (reportId) => run('UPDATE reports SET version = version + 1 WHERE id = ?', reportId);
const usedThisMonth = (user) => (user.month === today().slice(0, 7) ? user.used : 0);

function ownReport(user, id) {
  const r = get('SELECT * FROM reports WHERE id = ? AND user_id = ?', Number(id), user.id);
  if (!r) throw new HttpError(404, '보고서를 찾을 수 없습니다.');
  return r;
}
// A signed report is evidence, so its contents must not change afterwards.
function editableReport(user, id) {
  const r = ownReport(user, id);
  if (r.signed_at) throw new HttpError(409, '고객이 서명한 보고서는 고칠 수 없습니다.');
  return r;
}

const STATIC = { '/style.css': 'text/css; charset=utf-8', '/app.js': 'text/javascript; charset=utf-8' };

async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  const post = req.method === 'POST';
  const route = `${post ? 'POST' : 'GET'} ${p}`;
  if (!['GET', 'HEAD', 'POST'].includes(req.method)) throw new HttpError(405, '지원하지 않는 요청입니다.');
  let m;

  if (!post && STATIC[p]) return send(res, 200, fs.readFileSync(path.join(ROOT, 'public', p)), STATIC[p]);
  if (!post && (m = /^\/f\/([\w-]+\.(jpg|png))$/.exec(p))) {
    const file = path.join(UPLOADS, m[1]);
    if (!fs.existsSync(file)) throw new HttpError(404, '사진을 찾을 수 없습니다.');
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    return send(res, 200, fs.readFileSync(file), m[2] === 'jpg' ? 'image/jpeg' : 'image/png');
  }

  let body = null;
  if (post) {
    const guest = p === '/login' || p === '/signup' || p.startsWith('/r/');
    // Refuse strangers before buffering anything; the user is loaded again after the body has arrived.
    if (!guest && !currentUser(req)) throw new HttpError(401, '로그인이 풀렸습니다. 다시 로그인해 주세요.');
    const max = p.endsWith('/photos') || p === '/settings/logo' ? MAX_PHOTO : p.startsWith('/r/') ? MAX_SIGNATURE : MAX_FORM;
    body = await readBody(req, max);
  }

  // Customer-facing report: whoever holds the link can read and sign it.
  if ((m = /^\/r\/([\w-]+)(\/sign)?$/.exec(p))) {
    const r = get('SELECT * FROM reports WHERE token = ?', m[1]);
    if (!r) throw new HttpError(404, '보고서를 찾을 수 없습니다. 링크를 다시 확인해 주세요.');
    const spots = spotsOf(r.id);
    if (!m[2] && !post) {
      const owner = get('SELECT company, phone, logo FROM users WHERE id = ?', r.user_id);
      return page(res, view.publicReport(r, spots, owner));
    }
    if (m[2] && post) {
      const input = json(body);
      const name = text(input.name, 40);
      if (r.signed_at) throw new HttpError(409, '이미 서명된 보고서입니다.');
      if (!spots.length) throw new HttpError(409, '아직 사진이 없는 보고서입니다.');
      if (input.version !== r.version) throw new HttpError(409, '그사이 보고서 내용이 바뀌었습니다. 새로고침해서 다시 확인해 주세요.');
      if (!name) throw new HttpError(400, '이름을 입력해 주세요.');
      const image = input.image ? saveImage(Buffer.from(String(input.image).split(',')[1] ?? '', 'base64')) : null;
      run('UPDATE reports SET signed_name = ?, signed_at = ?, signature = ? WHERE id = ?', name, new Date().toISOString(), image, r.id);
      return ok(res);
    }
  }

  if (route === 'POST /signup' || route === 'POST /login') {
    const f = form(body);
    const signup = p === '/signup';
    const email = text(f.email, 200).toLowerCase();
    const pw = String(f.password ?? '').slice(0, 200);
    try {
      if (signup) {
        const company = text(f.company, 60);
        if (!company) throw new HttpError(400, '업체 이름을 입력해 주세요.');
        if (!/^\S+@\S+\.\S+$/.test(email)) throw new HttpError(400, '이메일 주소를 확인해 주세요.');
        if (pw.length < 8) throw new HttpError(400, '비밀번호는 8자 이상이어야 합니다.');
        throttle(`signup ${clientIp(req)}`, 10, 60);
        const hash = await hashPassword(pw);
        if (get('SELECT 1 FROM users WHERE email = ?', email)) throw new HttpError(409, '이미 가입된 이메일입니다. 로그인해 주세요.');
        startSession(res, run('INSERT INTO users (email, pw, company) VALUES (?, ?, ?)', email, hash, company).lastInsertRowid);
      } else {
        // Keyed by address too, so a stranger's failures never lock the owner out.
        const key = `login ${clientIp(req)} ${email}`;
        throttle(`login ${clientIp(req)}`, 100, 15);
        throttle(key, 10, 15);
        const u = get('SELECT * FROM users WHERE email = ?', email);
        if (!u || !(await checkPassword(pw, u.pw))) throw new HttpError(401, '이메일이나 비밀번호가 맞지 않습니다.');
        attempts.delete(key);
        startSession(res, u.id);
      }
    } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      return page(res, view.auth(signup, e.message, f), e.status);
    }
    return redirect(res, '/');
  }

  const user = currentUser(req);
  if (!user) {
    if (route === 'GET /' || route === 'GET /signup') return page(res, view.auth(true));
    if (route === 'GET /login') return page(res, view.auth(false));
    if (post) throw new HttpError(401, '로그인이 풀렸습니다. 다시 로그인해 주세요.');
    return redirect(res, '/login');
  }

  const quota = { free: user.plan === 'free', used: usedThisMonth(user), limit: FREE_LIMIT };
  quota.full = quota.free && quota.used >= FREE_LIMIT;

  switch (route) {
    case 'GET /':
      return page(res, view.list(user, quota, all(`SELECT r.*,
        (SELECT coalesce(after, before) FROM spots WHERE report_id = r.id ORDER BY id LIMIT 1) thumb,
        (SELECT count(*) FROM spots WHERE report_id = r.id) spots
        FROM reports r WHERE user_id = ? ORDER BY work_date DESC, id DESC`, user.id)));
    case 'GET /login': case 'GET /signup': return redirect(res, '/');
    case 'POST /logout':
      run('DELETE FROM sessions WHERE hash = ?', sha(sessionId(req)));
      setCookie(res, '', 0);
      return redirect(res, '/login');
    case 'GET /settings': return page(res, view.settings(user, quota, url.searchParams.get('done')));
    case 'POST /settings': {
      const f = form(body);
      run('UPDATE users SET company = ?, phone = ? WHERE id = ?', text(f.company, 60) || user.company, text(f.phone, 30), user.id);
      return redirect(res, '/settings?done=info');
    }
    case 'POST /settings/password': {
      const f = form(body);
      const next = String(f.next ?? '').slice(0, 200);
      try {
        throttle(`password ${user.id}`, 10, 15);
        if (!(await checkPassword(String(f.current ?? '').slice(0, 200), user.pw))) throw new HttpError(400, '현재 비밀번호가 맞지 않습니다.');
        if (next.length < 8) throw new HttpError(400, '새 비밀번호는 8자 이상이어야 합니다.');
      } catch (e) {
        if (!(e instanceof HttpError)) throw e;
        return page(res, view.settings(user, quota, null, e.message), e.status);
      }
      run('UPDATE users SET pw = ? WHERE id = ?', await hashPassword(next), user.id);
      // Whoever got in with the old password is signed out everywhere.
      run('DELETE FROM sessions WHERE user_id = ?', user.id);
      startSession(res, user.id);
      return redirect(res, '/settings?done=password');
    }
    case 'POST /settings/logo': {
      const name = saveImage(body);
      run('UPDATE users SET logo = ? WHERE id = ?', name, user.id);
      removeImage(user.logo);
      return ok(res);
    }
    case 'GET /plans': return page(res, view.plans(user, quota));
    case 'POST /reports': {
      if (quota.full) return redirect(res, '/plans');
      const site = text(form(body).site);
      if (!site) return redirect(res, '/');
      const { lastInsertRowid } = run('INSERT INTO reports (user_id, token, site, work_date) VALUES (?, ?, ?, ?)', user.id, token(), site, today());
      // Counted on the user, so deleting a report does not give the free quota back.
      run('UPDATE users SET month = ?, used = ? WHERE id = ?', today().slice(0, 7), quota.used + 1, user.id);
      return redirect(res, `/reports/${lastInsertRowid}`);
    }
  }

  if ((m = /^\/reports\/(\d+)$/.exec(p))) {
    if (!post) {
      const r = ownReport(user, m[1]);
      return page(res, view.edit(user, r, spotsOf(r.id), url.searchParams.has('relinked')));
    }
    const r = editableReport(user, m[1]);
    const { field, value } = json(body);
    const v = text(value, field === 'memo' ? 2000 : 100);
    if (!['site', 'client', 'work_date', 'worker', 'memo'].includes(field)) throw new HttpError(400, '잘못된 항목입니다.');
    if (field === 'site' && !v) throw new HttpError(400, '현장 이름은 비울 수 없습니다.');
    if (field === 'work_date' && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new HttpError(400, '작업일을 확인해 주세요.');
    run(`UPDATE reports SET ${field} = ? WHERE id = ?`, v, r.id);
    touch(r.id);
    return ok(res);
  }

  if (post && (m = /^\/reports\/(\d+)\/relink$/.exec(p))) {
    const r = ownReport(user, m[1]);
    run('UPDATE reports SET token = ? WHERE id = ?', token(), r.id);
    return redirect(res, `/reports/${r.id}?relinked`);
  }

  if (post && (m = /^\/reports\/(\d+)\/delete$/.exec(p))) {
    const r = ownReport(user, m[1]);
    const files = [r.signature, ...spotsOf(r.id).flatMap((s) => [s.before, s.after])];
    run('DELETE FROM reports WHERE id = ?', r.id);
    files.forEach(removeImage);
    return redirect(res, '/');
  }

  if (post && (m = /^\/reports\/(\d+)\/photos$/.exec(p))) {
    const r = editableReport(user, m[1]);
    const kind = url.searchParams.get('kind');
    if (!['before', 'after'].includes(kind)) throw new HttpError(400, '잘못된 요청입니다.');
    const spots = spotsOf(r.id);
    const wanted = url.searchParams.get('spot');
    // Without a target, fill the first spot missing this side, so photos pair up in upload order.
    const spot = wanted ? spots.find((s) => s.id === Number(wanted)) : spots.find((s) => !s[kind]);
    if (wanted && !spot) throw new HttpError(404, '작업 위치를 찾을 수 없습니다.');
    if (!spot && spots.length >= MAX_SPOTS) throw new HttpError(409, `작업 위치는 ${MAX_SPOTS}곳까지 넣을 수 있습니다.`);
    const name = saveImage(body);
    if (spot) {
      run(`UPDATE spots SET ${kind} = ? WHERE id = ?`, name, spot.id);
      removeImage(spot[kind]);
    } else run(`INSERT INTO spots (report_id, ${kind}) VALUES (?, ?)`, r.id, name);
    touch(r.id);
    return ok(res);
  }

  if (post && (m = /^\/reports\/(\d+)\/spots\/(\d+)(\/delete)?$/.exec(p))) {
    const r = editableReport(user, m[1]);
    const spot = spotsOf(r.id).find((s) => s.id === Number(m[2]));
    if (!spot) throw new HttpError(404, '작업 위치를 찾을 수 없습니다.');
    if (m[3]) {
      run('DELETE FROM spots WHERE id = ?', spot.id);
      removeImage(spot.before);
      removeImage(spot.after);
      touch(r.id);
      return redirect(res, `/reports/${r.id}`);
    }
    run('UPDATE spots SET name = ? WHERE id = ?', text(json(body).value, 60), spot.id);
    touch(r.id);
    return ok(res);
  }

  throw new HttpError(404, '페이지를 찾을 수 없습니다.');
}

export const server = http.createServer(async (req, res) => {
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' blob: data:; frame-ancestors 'none'; form-action 'self'; base-uri 'none'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Robots-Tag', 'noindex');
  res.setHeader('Cache-Control', 'no-store');
  try {
    await handle(req, res);
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    const message = status === 500 ? '문제가 생겼습니다. 잠시 뒤 다시 해 주세요.' : e.message;
    if (status === 500) console.error(e);
    if (res.headersSent) return res.end();
    // Script requests send this header and want JSON; plain forms and links want a page.
    if (req.headers['x-fetch']) send(res, status, JSON.stringify({ error: message }), 'application/json');
    else page(res, view.error(message), status);
  }
});

if (import.meta.main) {
  const [flag, email] = process.argv.slice(2);
  if (flag === '--pro' || flag === '--free') {
    const { changes } = run('UPDATE users SET plan = ? WHERE email = ?', flag.slice(2), String(email).toLowerCase());
    console.log(changes ? `${email} -> ${flag.slice(2)}` : '그 이메일로 가입한 사용자가 없습니다.');
  } else {
    const port = process.env.PORT || 4100;
    server.listen(port, process.env.HOST || '127.0.0.1', () => console.log(`현장컷: http://localhost:${port}`));
  }
}
