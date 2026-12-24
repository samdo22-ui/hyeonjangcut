import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hjc-'));
process.env.DATA_DIR = dir;
process.env.NODE_ENV = 'production';
const { server, db } = await import('./server.js');
await new Promise((r) => { server.listen(0, r); });
const base = `http://localhost:${server.address().port}`;
test.after(() => { server.closeAllConnections(); server.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const files = () => fs.readdirSync(path.join(dir, 'uploads')).length;

function client(ip = '10.0.0.1') {
  let cookie = '';
  return async (url, body, type = 'form') => {
    const res = await fetch(base + url, {
      method: body === undefined ? 'GET' : 'POST', redirect: 'manual',
      headers: { cookie, 'x-real-ip': ip, ...(type !== 'form' && { 'x-fetch': '1' }) },
      body: body === undefined ? undefined : type === 'form' ? new URLSearchParams(body) : type === 'json' ? JSON.stringify(body) : body,
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: res.status, to: res.headers.get('location'), text: await res.text() };
  };
}
async function join(email) {
  const c = client();
  assert.equal((await c('/signup', { email, password: 'password1', company: '<b>맑은청소' })).to, '/');
  return c;
}

test('사진 짝짓기, 서명, 서명 뒤 잠금', async () => {
  const c = await join('a@test.kr');
  const r = (await c('/reports', { site: '한빛빌딩' })).to;
  const { token } = db.prepare('SELECT token FROM reports WHERE site = ?').get('한빛빌딩');
  for (const kind of ['before', 'before', 'after']) assert.equal((await c(`${r}/photos?kind=${kind}`, JPG, 'raw')).status, 200);
  const spots = db.prepare('SELECT * FROM spots ORDER BY id').all();
  assert.equal(spots.length, 2);
  assert.ok(spots[0].before && spots[0].after && spots[1].before && !spots[1].after);
  assert.equal((await c(`${r}/photos?kind=before`, Buffer.from('<svg/>'), 'raw')).status, 400);

  const guest = client();
  const shown = await guest(`/r/${token}`);
  assert.match(shown.text, /&#60;b&#62;맑은청소/);
  const version = Number(/data-version="(\d+)"/.exec(shown.text)[1]);

  await c(r, { field: 'memo', value: '필터 교체' }, 'json');
  assert.equal((await guest(`/r/${token}/sign`, { name: '김고객', version }, 'json')).status, 409, '본 뒤에 바뀐 내용에는 서명할 수 없다');
  assert.equal((await guest(`/r/${token}/sign`, { name: '김고객', version: version + 1 }, 'json')).status, 200);
  assert.equal((await guest(`/r/${token}/sign`, { name: '다른이', version: version + 1 }, 'json')).status, 409);

  assert.equal((await c(r, { field: 'memo', value: '조작' }, 'json')).status, 409);
  assert.equal((await c(`${r}/photos?kind=after`, JPG, 'raw')).status, 409);
  assert.equal((await c(`${r}/spots/${spots[0].id}/delete`, {})).status, 409);
  assert.match((await guest(`/r/${token}`)).text, /김고객/);

  assert.equal(files(), 3);
  await c(`${r}/delete`, {});
  assert.equal(files(), 0);
});

test('다른 업체의 보고서는 보거나 고칠 수 없다', async () => {
  const a = await join('b@test.kr');
  const b = await join('c@test.kr');
  const r = (await a('/reports', { site: '비밀현장' })).to;
  assert.equal((await b(r)).status, 404);
  assert.equal((await b(r, { field: 'site', value: 'x' }, 'json')).status, 404);
  assert.equal((await b(`${r}/photos?kind=before`, JPG, 'raw')).status, 404);
  assert.equal((await b(`${r}/delete`, {})).status, 404);
  assert.equal((await client()(r)).to, '/login');
});

test('무료는 월 3건이고 지워도 늘지 않으며 다음 달에 초기화된다', async () => {
  const c = await join('d@test.kr');
  for (let i = 0; i < 3; i++) {
    const { to } = await c('/reports', { site: `현장${i}` });
    assert.match(to, /^\/reports\/\d+$/);
    await c(`${to}/delete`, {});
  }
  assert.equal((await c('/reports', { site: '넷째' })).to, '/plans');
  db.prepare("UPDATE users SET month = '2000-01' WHERE email = 'd@test.kr'").run();
  assert.match((await c('/reports', { site: '다음달' })).to, /^\/reports\//);
  db.prepare("UPDATE users SET plan = 'pro', used = 99 WHERE email = 'd@test.kr'").run();
  assert.match((await c('/reports', { site: '프로' })).to, /^\/reports\//);
});

test('동시에 시도해도 10번까지만 확인하고, 주인은 잠기지 않는다', async () => {
  await join('e@test.kr');
  const attacker = client('10.0.0.66');
  const statuses = await Promise.all(Array.from({ length: 40 }, () => attacker('/login', { email: 'e@test.kr', password: 'wrong' }).then((r) => r.status)));
  assert.equal(statuses.filter((s) => s === 401).length, 10);
  assert.equal(statuses.filter((s) => s === 429).length, 30);
  assert.equal((await client('10.0.0.2')('/login', { email: 'e@test.kr', password: 'password1' })).to, '/');
});

test('한 주소에서는 한 시간에 10개까지만 가입된다', async () => {
  const c = client('10.0.0.77');
  const statuses = await Promise.all(Array.from({ length: 15 }, (_, i) => c('/signup', { email: `s${i}@test.kr`, password: 'password1', company: 'x' }).then((r) => r.status)));
  assert.equal(statuses.filter((s) => s === 303).length, 10);
  assert.equal(statuses.filter((s) => s === 429).length, 5);
});

test('로그인하지 않은 업로드는 본문을 받기 전에 거절하고, 큰 파일도 거절한다', async () => {
  const req = http.request(`${base}/reports/1/photos?kind=before`, { method: 'POST', headers: { 'content-length': 2_000_000 } });
  req.on('error', () => {});
  req.write('x');
  const res = await new Promise((r) => { req.on('response', r); });
  assert.equal(res.statusCode, 401);
  req.destroy();

  const c = await join('f@test.kr');
  const { to } = await c('/reports', { site: '큰파일' });
  assert.equal((await c(`${to}/photos?kind=before`, Buffer.concat([JPG, Buffer.alloc(3 * 1024 * 1024)]), 'raw')).status, 413);
  assert.equal((await client()('/login', { email: 'x'.repeat(40_000), password: 'x' })).status, 413);
});

test('비밀번호를 바꾸면 다른 기기가 로그아웃된다', async () => {
  const here = await join('g@test.kr');
  const other = client();
  await other('/login', { email: 'g@test.kr', password: 'password1' });
  assert.equal((await here('/settings/password', { current: 'wrong', next: 'password2' })).status, 400);
  assert.equal((await here('/settings/password', { current: 'password1', next: 'short' })).status, 400);
  assert.equal((await other('/settings')).status, 200);
  assert.equal((await here('/settings/password', { current: 'password1', next: 'password2' })).to, '/settings?done=password');
  assert.equal((await here('/settings')).status, 200);
  assert.equal((await other('/settings')).to, '/login');
  assert.equal((await client()('/login', { email: 'g@test.kr', password: 'password1' })).status, 401);
  assert.equal((await client()('/login', { email: 'g@test.kr', password: 'password2' })).to, '/');
});

test('링크를 새로 만들면 전에 보낸 링크는 보기도 서명도 안 된다', async () => {
  const c = await join('h@test.kr');
  const { to } = await c('/reports', { site: '링크현장' });
  await c(`${to}/photos?kind=before`, JPG, 'raw');
  const link = () => db.prepare("SELECT token, version FROM reports WHERE site = '링크현장'").get();
  const old = link();
  assert.equal((await (await join('i@test.kr'))(`${to}/relink`, {})).status, 404);
  assert.equal(link().token, old.token);
  await c(`${to}/relink`, {});
  assert.equal((await client()(`/r/${old.token}`)).status, 404);
  assert.equal((await client()(`/r/${old.token}/sign`, { name: '김고객', version: old.version }, 'json')).status, 404);
  assert.equal((await client()(`/r/${link().token}`)).status, 200);
});
