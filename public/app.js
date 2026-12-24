const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

let toastTimer;
function toast(message, sticky) {
  $('#toast').textContent = message;
  clearTimeout(toastTimer);
  if (!sticky) toastTimer = setTimeout(() => { $('#toast').textContent = ''; }, 4000);
}

async function post(url, body, options) {
  let res;
  try {
    res = await fetch(url, { method: 'POST', body, headers: { 'X-Fetch': '1' }, ...options });
  } catch {
    throw new Error('인터넷 연결을 확인하고 다시 해 주세요.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || '문제가 생겼습니다. 다시 해 주세요.');
}

// Redrawing on a canvas shrinks the photo and drops its EXIF data, GPS position included.
async function shrink(file, max, type) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' })
    .catch(() => { throw new Error('열 수 없는 사진입니다. JPG나 PNG로 올려 주세요.'); });
  const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bmp.width * scale));
  canvas.height = Math.max(1, Math.round(bmp.height * scale));
  canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  return new Promise((done) => { canvas.toBlob(done, type, 0.82); });
}

for (const input of $$('[data-kind]')) {
  input.addEventListener('change', async () => {
    const files = [...input.files];
    if (!files.length) return;
    const { kind, spot } = input.dataset;
    const url = `/reports/${$('[data-report]').dataset.report}/photos?kind=${kind}${spot ? `&spot=${spot}` : ''}`;
    $$('[data-kind]').forEach((i) => { i.disabled = true; });
    let failed = 0;
    let reason;
    // One at a time: the server pairs photos in arrival order.
    for (const [i, file] of files.entries()) {
      toast(`사진 올리는 중 ${i + 1}/${files.length}`, true);
      try {
        await post(url, await shrink(file, 1600, 'image/jpeg'));
      } catch (e) { failed++; reason = e.message; }
    }
    if (failed) alert(`${files.length}장 중 ${failed}장을 올리지 못했습니다.\n${reason}`);
    location.reload();
  });
}

$('[data-logo]')?.addEventListener('change', async (e) => {
  if (!e.target.files[0]) return;
  try {
    await post('/settings/logo', await shrink(e.target.files[0], 400, 'image/png'));
    location.reload();
  } catch (err) { toast(err.message); }
});

for (const el of $$('[data-save]')) {
  el.addEventListener('change', async () => {
    try {
      await post(el.dataset.save, JSON.stringify({ field: el.name, value: el.value }), { keepalive: true });
      el.removeAttribute('aria-invalid');
      toast('저장했습니다.');
    } catch (e) {
      el.setAttribute('aria-invalid', 'true');
      toast(`저장하지 못했습니다. ${e.message}`, true);
    }
  });
}

for (const f of $$('[data-confirm]')) {
  f.addEventListener('submit', (e) => { if (!confirm(f.dataset.confirm)) e.preventDefault(); });
}

$('[data-print]')?.addEventListener('click', () => print());

$('[data-share]')?.addEventListener('click', async (e) => {
  const { share, title } = e.currentTarget.dataset;
  const url = location.origin + share;
  if (navigator.share && matchMedia('(pointer: coarse)').matches) {
    try { return await navigator.share({ title, text: title, url }); } catch (err) { if (err.name === 'AbortError') return; }
  }
  try {
    await navigator.clipboard.writeText(url);
    toast('링크를 복사했습니다. 카톡이나 문자에 붙여넣으세요.');
  } catch { prompt('아래 링크를 복사하세요.', url); }
});

const sign = $('[data-sign]');
if (sign) {
  const canvas = $('canvas', sign);
  const ctx = canvas.getContext('2d');
  let drawn = false;
  const reset = () => {
    const ratio = devicePixelRatio || 1;
    canvas.width = canvas.clientWidth * ratio;
    canvas.height = canvas.clientHeight * ratio;
    ctx.scale(ratio, ratio);
    ctx.lineWidth = 2.5;
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.strokeStyle = '#14201b';
    drawn = false;
  };
  reset();
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    ctx.beginPath();
    ctx.moveTo(e.offsetX, e.offsetY);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!canvas.hasPointerCapture(e.pointerId)) return;
    ctx.lineTo(e.offsetX, e.offsetY);
    ctx.stroke();
    drawn = true;
  });
  $('[data-clear]', sign).addEventListener('click', reset);
  sign.typed.addEventListener('change', () => { $('.pad', sign).hidden = sign.typed.checked; });

  sign.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!sign.typed.checked && !drawn) return toast('서명을 그려 주세요. 이름으로 서명하려면 아래 칸을 선택하세요.');
    const button = $('button.primary', sign);
    button.disabled = true;
    try {
      await post(sign.dataset.sign, JSON.stringify({
        name: sign.elements.name.value,
        version: Number(sign.dataset.version),
        image: sign.typed.checked ? null : canvas.toDataURL('image/png'),
      }));
      location.reload();
    } catch (err) {
      toast(err.message, true);
      button.disabled = false;
    }
  });
}
