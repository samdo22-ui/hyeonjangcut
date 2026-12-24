class Safe {
  constructor(s) { this.s = s; }
  toString() { return this.s; }
}
const esc = (v) => (v instanceof Safe ? v.s
  : Array.isArray(v) ? v.map(esc).join('')
  : v == null || v === false ? ''
  : String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt()};`));
// Every interpolated value is escaped unless it is itself html`...`.
const html = (s, ...v) => new Safe(String.raw({ raw: s }, ...v.map(esc)));

const day = (d) => d.replaceAll('-', '. ') + '.';
const moment = (iso) => new Date(iso).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', dateStyle: 'long', timeStyle: 'short' });

const layout = (title, body, { user, cls = '', head } = {}) => html`<!DOCTYPE html>
<html lang="ko"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>${head}
<link rel="icon" href="data:,">
<link rel="stylesheet" href="/style.css"><script src="/app.js" defer></script></head>
<body class="${cls}">
${user && html`<header class="top"><a class="brand" href="/">현장컷</a>
<nav><a href="/">보고서</a><a href="/settings">업체 정보</a></nav></header>`}
<main>${body}</main>
<div id="toast" role="status" aria-live="polite"></div>
</body></html>`;

export const error = (message) => layout('현장컷', html`<h1>${message}</h1><p><a class="btn" href="/">처음으로</a></p>`, { cls: 'narrow' });

export const auth = (signup, message, f = {}) => layout(signup ? '현장컷 가입' : '현장컷 로그인', html`
<section class="pitch"><p class="brand">현장컷</p>
<h1>사진만 올리면<br>완료보고서가<br>나옵니다.</h1>
<p>작업 전후 사진을 폰에서 올리고, 고객에게 링크를 보내 확인 서명까지 받으세요.</p></section>
<section class="panel">
<h2>${signup ? '무료로 시작하기' : '로그인'}</h2>
<form method="post" action="${signup ? '/signup' : '/login'}">
${message && html`<p class="alert" role="alert">${message}</p>`}
${signup && html`<label>업체 이름<input name="company" required maxlength="60" autocomplete="organization" value="${f.company}"></label>`}
<label>이메일<input name="email" type="email" required autocomplete="email" value="${f.email}"></label>
<label>비밀번호${signup && ' (8자 이상)'}<input name="password" type="password" required ${signup && html`minlength="8"`} autocomplete="${signup ? 'new-password' : 'current-password'}"></label>
<button class="btn primary">${signup ? '가입하기' : '로그인'}</button></form>
<p class="muted">${signup ? html`이미 가입하셨나요? <a href="/login">로그인</a>` : html`처음이신가요? <a href="/signup">가입하기</a>`}</p>
</section>`, { cls: 'auth' });

export const list = (user, quota, reports) => layout('보고서 · 현장컷', html`
<h1>보고서</h1>
${quota.full
    ? html`<p class="notice">이번 달 무료 보고서 ${quota.limit}건을 모두 썼습니다. <a href="/plans">요금제 보기</a></p>`
    : html`<form class="new" method="post" action="/reports">
<label for="site">새 현장 이름</label>
<div><input id="site" name="site" required maxlength="100" placeholder="예: 한빛빌딩 3층"><button class="btn primary">보고서 만들기</button></div>
${quota.free && html`<p class="muted">이번 달 무료 ${quota.limit}건 중 ${quota.used}건 사용</p>`}</form>`}
${reports.length ? html`<ul class="reports">${reports.map((r) => html`
<li><a href="/reports/${r.id}">
${r.thumb ? html`<img src="/f/${r.thumb}" alt="">` : html`<span class="thumb"></span>`}
<span><strong>${r.site}</strong><span class="muted">${day(r.work_date)}${r.client && ` ${r.client}`}</span></span>
<span class="state ${r.signed_at && 'done'}">${r.signed_at ? '서명 완료' : r.spots ? '서명 전' : '사진 없음'}</span></a></li>`)}</ul>`
    : html`<p class="empty">아직 만든 보고서가 없습니다. 오늘 다녀온 현장 이름부터 적어 보세요.</p>`}`, { user });

const picker = (label, kind, spot, cls) => html`<label class="${cls}">${label}
<input class="sr" type="file" accept="image/*" data-kind="${kind}" ${spot ? html`data-spot="${spot}"` : 'multiple'}></label>`;

const slot = (s, kind, label, locked) => html`<div class="slot"><span class="tag ${kind}">${label}</span>
${s[kind] ? html`<img src="/f/${s[kind]}" alt="${s.name || '작업 위치'} ${label}">` : html`<span class="blank">사진 없음</span>`}
${!locked && picker(s[kind] ? '사진 바꾸기' : '사진 넣기', kind, s.id, 'swap')}</div>`;

const field = (r, name, label, attrs) => html`<label>${label}<input name="${name}" value="${r[name]}" data-save="/reports/${r.id}" ${r.signed_at && 'disabled'} ${attrs}></label>`;

export const edit = (user, r, spots, relinked) => layout(`${r.site} · 현장컷`, html`
<h1>${r.site}</h1>
${relinked && html`<p class="notice good" role="status">새 링크를 만들었습니다. 전에 보낸 링크는 이제 열리지 않습니다.</p>`}
${r.signed_at && html`<p class="notice good">${r.signed_name}님이 ${moment(r.signed_at)}에 서명했습니다. 서명된 보고서는 고칠 수 없습니다.</p>`}
<div class="work" data-report="${r.id}">
<section><h2>작업 사진</h2>
${!r.signed_at && html`<div class="adders">${picker('작업 전 사진 추가', 'before', 0, 'btn')}${picker('작업 후 사진 추가', 'after', 0, 'btn primary')}</div>
<p class="muted">여러 장을 한 번에 고를 수 있습니다. 전후 사진은 올린 순서대로 짝지어집니다.</p>`}
${spots.map((s, i) => html`<article class="spot">
<div class="spothead"><input aria-label="${i + 1}번째 작업 위치 이름" placeholder="위치 이름 (예: 주방 후드)" maxlength="60" value="${s.name}" data-save="/reports/${r.id}/spots/${s.id}" ${r.signed_at && 'disabled'}>
${!r.signed_at && html`<form method="post" action="/reports/${r.id}/spots/${s.id}/delete" data-confirm="이 위치의 전후 사진을 지울까요?"><button class="text">삭제</button></form>`}</div>
<div class="pair">${slot(s, 'before', '작업 전', r.signed_at)}${slot(s, 'after', '작업 후', r.signed_at)}</div></article>`)}
</section>
<aside><section class="panel"><h2>고객에게 보내기</h2>
${spots.length ? html`<button class="btn primary" type="button" data-share="/r/${r.token}" data-title="${user.company} 작업 완료보고서 - ${r.site}">링크 보내기</button>
<a class="btn" href="/r/${r.token}" target="_blank">보고서 보기 / PDF</a>
<p class="muted">링크를 받은 사람은 로그인 없이 보고서를 보고 서명할 수 있습니다.</p>
<form method="post" action="/reports/${r.id}/relink" data-confirm="전에 보낸 링크를 막고 새 링크를 만들까요? 막은 링크는 되살릴 수 없습니다."><button class="text">잘못 보냈다면 링크 새로 만들기</button></form>` : html`<p class="muted">사진을 올리면 보고서 링크가 생깁니다.</p>`}</section>
<section class="panel"><h2>현장 정보</h2>
${field(r, 'site', '현장 이름', html`maxlength="100"`)}
${field(r, 'client', '고객·거래처', html`maxlength="100"`)}
${field(r, 'work_date', '작업일', html`type="date"`)}
${field(r, 'worker', '작업자', html`maxlength="100"`)}
<label>작업 내용<textarea name="memo" rows="5" maxlength="2000" data-save="/reports/${r.id}" ${r.signed_at && 'disabled'}>
${r.memo}</textarea></label></section>
<form method="post" action="/reports/${r.id}/delete" data-confirm="보고서와 사진을 모두 지울까요? 되돌릴 수 없고, 고객에게 보낸 링크도 열리지 않습니다."><button class="text">보고서 삭제</button></form>
</aside></div>`, { user });

export const publicReport = (r, spots, owner) => layout(`${r.site} 작업 완료보고서`, html`
<header class="letter">${owner.logo && html`<img src="/f/${owner.logo}" alt="">`}
<div><strong>${owner.company}</strong>${owner.phone && html`<a href="tel:${owner.phone.replace(/[^\d+]/g, '')}">${owner.phone}</a>`}</div>
<button class="btn noprint" type="button" data-print>PDF로 저장</button></header>
<h1>작업 완료보고서</h1>
<dl>${[['현장', r.site], ['고객', r.client], ['작업일', day(r.work_date)], ['작업자', r.worker]]
    .filter(([, v]) => v).map(([k, v]) => html`<div><dt>${k}</dt><dd>${v}</dd></div>`)}</dl>
${r.memo && html`<p class="memo">${r.memo}</p>`}
${spots.map((s) => html`<article class="spot">${s.name && html`<h2>${s.name}</h2>`}
<div class="pair ${!(s.before && s.after) && 'one'}">${[['before', '작업 전'], ['after', '작업 후']].filter(([k]) => s[k]).map(([k, label]) => html`<figure>
<img src="/f/${s[k]}" alt="${s.name || r.site} ${label}"><figcaption class="tag ${k}">${label}</figcaption></figure>`)}</div></article>`)}
${r.signed_at ? html`<section class="signed"><h2>고객 확인</h2>
${r.signature && html`<img src="/f/${r.signature}" alt="${r.signed_name}님의 서명">`}
<p><strong>${r.signed_name}</strong><br>${moment(r.signed_at)}에 작업 내용을 확인했습니다.</p></section>`
    : spots.length ? html`<form class="sign panel noprint" data-sign="/r/${r.token}/sign" data-version="${r.version}">
<h2>작업 확인 서명</h2><p>위 작업 내용을 확인하셨으면 서명해 주세요. 서명한 뒤에는 보고서 내용이 바뀌지 않습니다.</p>
<label>이름<input name="name" required maxlength="40" autocomplete="name"></label>
<div class="pad"><canvas aria-label="서명 그리는 칸"></canvas><button class="text" type="button" data-clear>다시 그리기</button></div>
<label class="check"><input type="checkbox" name="typed"> 그리지 않고 이름으로 서명합니다</label>
<button class="btn primary">확인하고 서명하기</button></form>`
    : html`<p class="empty">아직 올라온 사진이 없습니다.</p>`}`, {
  cls: 'report',
  head: html`<meta property="og:title" content="${r.site} 작업 완료보고서"><meta property="og:description" content="${owner.company}에서 보낸 작업 결과입니다.">`,
});

export const settings = (user, quota, done, pwError) => layout('업체 정보 · 현장컷', html`
<h1>업체 정보</h1>
${done && html`<p class="notice good" role="status">${done === 'password' ? '비밀번호를 바꿨습니다. 다른 기기에서는 모두 로그아웃됩니다.' : '저장했습니다.'}</p>`}
<section class="panel"><p>보고서 맨 위에 들어가는 내용입니다.</p>
<div class="logo">${user.logo && html`<img src="/f/${user.logo}" alt="현재 로고">`}
<label class="btn">${user.logo ? '로고 바꾸기' : '로고 올리기'}<input class="sr" type="file" accept="image/*" data-logo></label></div>
<form method="post" action="/settings">
<label>업체 이름<input name="company" required maxlength="60" value="${user.company}"></label>
<label>연락처<input name="phone" type="tel" maxlength="30" value="${user.phone}"></label>
<button class="btn primary">저장</button></form></section>
<section class="panel"><h2>비밀번호 변경</h2>
<form method="post" action="/settings/password">
${pwError && html`<p class="alert" role="alert">${pwError}</p>`}
<label>현재 비밀번호<input name="current" type="password" required autocomplete="current-password"></label>
<label>새 비밀번호 (8자 이상)<input name="next" type="password" required minlength="8" autocomplete="new-password"></label>
<button class="btn primary">비밀번호 바꾸기</button></form></section>
<section class="panel"><h2>요금제</h2>
<p>${quota.free ? `무료: 이번 달 ${quota.limit}건 중 ${quota.used}건 사용` : '프로: 보고서 무제한'}</p>
${quota.free && html`<p><a href="/plans">요금제 보기</a></p>`}</section>
<form method="post" action="/logout"><button class="text">${user.email} 로그아웃</button></form>`, { user, cls: 'narrow' });

export const plans = (user, quota) => layout('요금제 · 현장컷', html`
<h1>요금제</h1>
<table><thead><tr><th scope="col">요금제</th><th scope="col">보고서</th><th scope="col">월 요금</th></tr></thead>
<tbody><tr><th scope="row">무료${quota.free && ' (사용 중)'}</th><td>월 ${quota.limit}건</td><td>0원</td></tr>
<tr><th scope="row">프로${!quota.free && ' (사용 중)'}</th><td>무제한</td><td>19,900원</td></tr></tbody></table>
<p class="notice">온라인 결제는 아직 준비 중입니다. 이미 만든 보고서는 계속 보고, 고치고, 보낼 수 있습니다.</p>`, { user, cls: 'narrow' });
