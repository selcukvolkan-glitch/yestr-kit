// Yedekleme ve geri yükleme: proje verisi + kanıt dosyaları tek .zip dosyasında.
// Yedek zip'i yalnızca programa geri yüklemek içindir (rapor zip'i inceleme paketidir, geri yüklenemez).
//
// Zip içeriği:
//   yestr-yedek.json                  → { format, ver, date, projects: [{ dir, ad, files, size }] }
//   NN_ProjeAdi/proje.json            → { data: proje verisi, files: [{ key, crit, path, name, type, size, date, w, h }] }
//   NN_ProjeAdi/dosyalar/001_ad.pdf   → kanıt dosyaları ve tablo dosya sütunları (ör. yetki belgeleri)
//
// Geri yükleme hiçbir zaman mevcut projenin üzerine yazmaz: her proje yeni kimlikle, dosyaları yeni
// anahtarlarla eklenir. Aynı adda proje varsa adın sonuna "(geri yüklendi · tarih)" eklenir.

const BK_FMT = 'yestr-yedek', BK_VER = 1, BK_DAYS = 7, BK_WARN_KEY = 'yestr_bkok';
let BK_BUSY = false, BK_PEND = null;

// Tarayıcıdan kalıcı depolama izni (disk dolduğunda verilerin kendiliğinden silinmesini önler)
try { if (navigator.storage && navigator.storage.persist) navigator.storage.persisted().then(x => x || navigator.storage.persist()).catch(() => {}); } catch (e) {}

const bkDay = iso => { const d = new Date(iso); d.setHours(0, 0, 0, 0); return d.getTime(); };
const bkAgo = iso => {
  const n = Math.round((bkDay(new Date()) - bkDay(iso)) / DAY);
  return n <= 0 ? 'bugün' : n === 1 ? 'dün' : `${n} gün önce`;
};
const bkTr = iso => trDate(new Date(iso).toLocaleDateString('sv')); // yerel tarih, gg.aa.yyyy
const bkLive = () => Object.keys(P.list).filter(k => isUsed(P.list[k]) && !P.list[k].deleted);

// Projedeki dosyalar: [{ key, crit, store }] (kanıt dosyaları, tablo dosyaları, eski fotoğraflar)
function bkKeys(p) {
  const out = [];
  for (const id in p.f || {}) (p.f[id] || []).forEach(key => out.push({ key, crit: id, store: 'files' }));
  tableFileKeys(p).forEach(({ id, key }) => out.push({ key, crit: id, store: 'files' }));
  for (const id in p.img || {}) (p.img[id] || []).forEach(key => out.push({ key, crit: id, store: 'img' }));
  return out;
}

// Yedek durumu: cls ok | no | '' (nötr), kısa metin ve hatırlatma notu
function bkState(p) {
  const n = bkKeys(p).length;
  if (!p.bk) return n
    ? { cls: 'no', txt: 'Hiç yedeklenmedi', tag: 'Hiç yedeklenmedi', warn: `Bu projede ${n} kanıt dosyası var ve henüz yedeği yok.` }
    : { cls: '', txt: 'Henüz yedeklenmedi', tag: 'Hiç yedeklenmedi', warn: '' };
  const changed = !!p.mt && p.mt > p.bk, old = Date.now() - Date.parse(p.bk) >= BK_DAYS * DAY;
  return {
    cls: changed && old ? 'no' : 'ok',
    txt: `${bkTr(p.bk)} · ${bkAgo(p.bk)}`,
    tag: 'Son yedek: ' + bkAgo(p.bk),
    warn: changed && old ? `Son yedekten sonra değişiklik yapıldı ve ${BK_DAYS} günden fazla geçti. Yeni yedek almanız önerilir.` : changed ? 'Son yedekten sonra değişiklik yapıldı.' : ''
  };
}

// Proje listesindeki etiket (ui.js drawProjectList)
function bkTag(p) {
  const s = bkState(p);
  return `<span class="bkt ${s.cls}">${s.tag}</span>`;
}

// Sağ paneldeki yedek kartı (ui.js update)
function drawBk() {
  const st = $('#bkst');
  if (!st) return;
  const s = bkState(S), n = bkKeys(S).length;
  st.textContent = s.txt; st.className = s.cls;
  if (BK_BUSY) return;
  const m = $('#bkm');
  m.classList.toggle('bkwarn', s.cls === 'no');
  m.textContent = s.warn || `Proje bilgileri${n ? ` ve ${n} kanıt dosyası` : ''} tek dosyaya yazılır. Yedek, “Projeler” sayfasındaki “Yedekten geri yükle” ile başka bilgisayarda da açılabilir.`;
}

// Açılış sayfasındaki bilgi şeridi: "Anladım" deyince tek satıra iner
function drawBkWarn() {
  const w = $('#bkw');
  if (!w) return;
  let ok = false;
  try { ok = localStorage.getItem(BK_WARN_KEY) === '1'; } catch (e) {}
  w.className = 'bkw' + (ok ? ' min' : '');
  w.innerHTML = ok
    ? `<button type="button" class="bkw1" data-bkw="0" title="Ayrıntıyı göster">ⓘ Projeler yalnızca bu tarayıcıda saklanır; düzenli yedek alın.</button>`
    : `<span><b>Projeleriniz yalnızca bu tarayıcıda saklanıyor.</b> Tarayıcı verileri silinirse ya da başka bilgisayara geçerseniz projeler ve kanıt dosyaları görünmez. Düzenli olarak yedek alın.</span><button type="button" data-bkw="1">Anladım</button>`;
  const a = $('#bka');
  if (a) a.disabled = !bkLive().length;
}
document.addEventListener('click', e => {
  const b = e.target.closest && e.target.closest('[data-bkw]');
  if (!b) return;
  try { localStorage.setItem(BK_WARN_KEY, b.dataset.bkw); } catch (x) {}
  drawBkWarn();
});

// Dosya adı: uzantı korunarak güvenli ad
const bkName = n => { const m = /(\.[A-Za-z0-9]{1,8})$/.exec(n || ''), ext = m ? m[1] : ''; return safeName((n || 'dosya').slice(0, (n || '').length - ext.length) || 'dosya').slice(0, 50) + ext; };

// ---- Yedekleme
async function runBackup(ids, say) {
  if (BK_BUSY) return;
  BK_BUSY = true;
  const btns = ['#bkb', '#bka', '#bkr'].map(s => $(s)).filter(Boolean);
  btns.forEach(b => b.disabled = true);
  try {
    say('Yedek hazırlanıyor…');
    await loadScript('vendor/jszip.min.js', () => window.JSZip);
    const zip = new JSZip(), date = new Date().toISOString(), man = { format: BK_FMT, ver: BK_VER, date, projects: [] };
    let miss = 0;
    for (let k = 0; k < ids.length; k++) {
      const p = ids[k] === P.cur ? S : P.list[ids[k]];
      const dir = `${String(k + 1).padStart(2, '0')}_${safeName(p.info && p.info.proje).slice(0, 40)}`, files = [];
      let size = 0;
      const keys = bkKeys(p);
      for (let i = 0; i < keys.length; i++) {
        const { key, crit, store } = keys[i];
        say(`Yedek hazırlanıyor… ${ids.length > 1 ? `${k + 1}/${ids.length}. proje · ` : ''}dosya ${i + 1}/${keys.length}`);
        let r;
        try { r = await tx('readonly', s => s.get(key), store); } catch (e) {}
        if (!r || !r.blob) { miss++; continue; }
        const name = r.name || (store === 'img' ? `Fotograf-${i + 1}.jpg` : 'dosya');
        const path = `${dir}/dosyalar/${String(files.length + 1).padStart(3, '0')}_${bkName(name)}`;
        zip.file(path, r.blob);
        size += r.blob.size;
        files.push({ key, crit, path, name, type: r.type || (store === 'img' ? 'image/jpeg' : r.blob.type), size: r.blob.size, date: r.date, w: r.w, h: r.h });
      }
      const data = JSON.parse(JSON.stringify(p));
      zip.file(`${dir}/proje.json`, JSON.stringify({ data, files }, null, 1));
      man.projects.push({ dir, ad: (p.info && p.info.proje) || 'Adsız proje', olcek: p.olcek, files: files.length, size });
    }
    zip.file('yestr-yedek.json', JSON.stringify(man, null, 1));
    const blob = await zip.generateAsync({ type: 'blob' }, m => say(`Yedek sıkıştırılıyor… %${Math.round(m.percent)}`));
    const one = ids.length === 1 ? P.list[ids[0]] || S : null;
    downloadBlob(blob, `YeS-TR_Yedek_${one ? safeName(one.info && one.info.proje) : 'Tum_Projeler'}_${date.slice(0, 10)}.zip`);
    ids.forEach(id => { (id === P.cur ? S : P.list[id]).bk = date; });
    save();
    const nf = man.projects.reduce((a, x) => a + x.files, 0), sz = man.projects.reduce((a, x) => a + x.size, 0);
    BK_BUSY = false;
    say(`Yedek indirildi: ${ids.length > 1 ? ids.length + ' proje, ' : ''}${nf} kanıt dosyası (${fmtSize(blob.size)}).${miss ? ` ${miss} dosya tarayıcıda bulunamadığı için yedeğe girmedi.` : ''} Dosyayı bilgisayarınızda güvenli bir yere saklayın.`, true);
    return sz;
  } catch (e) {
    BK_BUSY = false;
    say('Yedek alınamadı: ' + ((e && e.message) || e), true);
  } finally {
    BK_BUSY = false;
    btns.forEach(b => b.disabled = false);
    if (!$('#work').hidden) drawBk(); else drawProjectList();
  }
}

$('#bkb').onclick = () => {
  if (!isUsed(S)) return;
  const m = $('#bkm');
  runBackup([P.cur], (t, end) => { m.classList.remove('bkwarn'); m.textContent = t; if (end) setTimeout(() => { if (!BK_BUSY && m.textContent === t) drawBk(); }, 15000); });
};
$('#bka').onclick = () => {
  const ids = bkLive();
  if (ids.length) runBackup(ids, t => { $('#bkn').textContent = t; });
};

// ---- Geri yükleme
$('#bkr').onclick = () => { if (!BK_BUSY) $('#bkf').click(); };
$('#bkf').onchange = async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (file) await bkRead(file);
};

const bkPanel = h => { const p = $('#bkp'); p.hidden = !h; p.className = 'bkp'; p.innerHTML = h || ''; };

// Seçilen dosyayı okur ve içeriğini gösterir (henüz bir şey eklemez)
async function bkRead(file) {
  BK_PEND = null;
  bkPanel('<div class="note">Yedek okunuyor…</div>');
  try {
    let items, zip = null, date = null;
    if (/\.json$/i.test(file.name)) {
      // Eski "Dışa aktar (JSON)" dosyaları: yalnızca proje verisi, kanıt dosyası yok
      const data = JSON.parse(await file.text());
      if (!data || typeof data !== 'object' || !data.info) throw new Error('Bu JSON dosyası bir YeS-TR projesi değil.');
      items = [{ data, files: [], ad: data.info.proje || 'Adsız proje', size: 0 }];
    } else {
      await loadScript('vendor/jszip.min.js', () => window.JSZip);
      try { zip = await JSZip.loadAsync(file); } catch (x) { throw new Error('Dosya açılamadı; zip dosyası bozuk ya da yarım inmiş olabilir.'); }
      const mf = zip.file('yestr-yedek.json');
      if (!mf) throw new Error('Bu dosya bir YeS-TR yedeği değil. (Rapor + Kanıt Dosyaları zip’i programa geri yüklenemez; yedek, “Projeyi yedekle” ile alınır.)');
      const man = JSON.parse(await mf.async('string'));
      if (man.format !== BK_FMT) throw new Error('Bu dosya bir YeS-TR yedeği değil.');
      if (man.ver > BK_VER) throw new Error('Bu yedek programın daha yeni bir sürümüyle alınmış. Sayfayı yenileyip tekrar deneyin.');
      date = man.date;
      items = [];
      for (const pr of man.projects || []) {
        const pf = zip.file(`${pr.dir}/proje.json`);
        if (!pf) { items.push({ bad: true, ad: pr.ad }); continue; }
        try {
          const j = JSON.parse(await pf.async('string'));
          items.push({ data: j.data, files: j.files || [], ad: pr.ad, size: (j.files || []).reduce((a, f) => a + (f.size || 0), 0) });
        } catch (x) { items.push({ bad: true, ad: pr.ad }); }
      }
    }
    const ok = items.filter(x => !x.bad);
    if (!ok.length) throw new Error('Yedekte okunabilir proje bulunamadı.');
    const names = new Set(bkLive().map(k => (P.list[k].info.proje || '').trim()));
    const clash = ok.filter(x => names.has((x.ad || '').trim()));
    const when = date ? bkTr(date) : '—';
    BK_PEND = { zip, items: ok, date };
    bkPanel(`<h4>Yedekten geri yükle</h4>
      <div class="tw"><table class="bkt2"><tr><th>Proje</th><th>Yedek tarihi</th><th>Kanıt dosyası</th></tr>
      ${items.map(x => `<tr${x.bad ? ' class="bad"' : ''}><td>${esc(x.ad)}</td><td>${when}</td><td>${x.bad ? 'Okunamadı, atlanacak' : x.files.length ? `${x.files.length} (${fmtSize(x.size)})` : '—'}</td></tr>`).join('')}</table></div>
      ${zip ? '' : '<div class="note">JSON dosyasında kanıt dosyaları bulunmaz; yalnızca proje bilgileri ve girişler yüklenir.</div>'}
      ${clash.length ? `<div class="note">${clash.map(x => `“${esc(x.ad)}”`).join(', ')} bu tarayıcıda zaten var; geri yüklenen kopya “(geri yüklendi · ${trDate(today())})” adıyla ayrı eklenecek.</div>` : ''}
      <div class="note">Projeler listeye yeni proje olarak eklenir; mevcut projeler değişmez.</div>
      <div class="bkbar"><button type="button" id="bkgo">${ok.length > 1 ? ok.length + ' projeyi' : 'Projeyi'} geri yükle</button><button type="button" class="alt" id="bkno">Vazgeç</button></div>
      <div class="note" id="bkpm"></div>`);
  } catch (e) {
    bkPanel(`<div class="note err">${esc((e && e.message) || e)}</div><div class="bkbar"><button type="button" class="alt" id="bkno">Kapat</button></div>`);
  }
}

document.addEventListener('click', e => {
  if (e.target.id === 'bkno') { BK_PEND = null; bkPanel(''); }
  if (e.target.id === 'bkgo' && BK_PEND && !BK_BUSY) bkRestore(BK_PEND);
});

// Tablo dosya sütunlarındaki anahtarları yeni anahtarlarla değiştirir; karşılığı olmayanları çıkarır
function bkRemapTables(t, map) {
  for (const id in t || {}) (t[id] || []).forEach(r => {
    for (const col in r) if (Array.isArray(r[col]) && r[col].some(x => x && typeof x === 'object' && 'key' in x))
      r[col] = r[col].filter(x => map[x.key]).map(x => Object.assign({}, x, { key: map[x.key] }));
  });
}

async function bkRestore(pend) {
  BK_BUSY = true;
  const go = $('#bkgo'), no = $('#bkno'), m = $('#bkpm'), say = t => { if (m) m.textContent = t; };
  [go, no, $('#bka'), $('#bkr')].forEach(b => b && (b.disabled = true));
  let bad = 0, nf = 0;
  const names = new Set(bkLive().map(k => (P.list[k].info.proje || '').trim()));
  const added = [];
  try {
    for (let k = 0; k < pend.items.length; k++) {
      const it = pend.items[k];
      let nid = 'p' + Date.now() + (k ? '_' + k : '');
      while (P.list[nid]) nid += 'x';
      const p = Object.assign(blank(), JSON.parse(JSON.stringify(it.data)));
      p.info = p.info || {};
      delete p.deleted;
      p.id = nid;
      if (names.has((p.info.proje || '').trim())) p.info.proje = `${p.info.proje} (geri yüklendi · ${trDate(today())})`;
      const map = {};
      for (let i = 0; i < it.files.length; i++) {
        const f = it.files[i];
        say(`Geri yükleniyor… ${pend.items.length > 1 ? `${k + 1}/${pend.items.length}. proje · ` : ''}dosya ${i + 1}/${it.files.length}`);
        try {
          const zf = pend.zip && pend.zip.file(f.path);
          if (!zf) throw 0;
          const raw = await zf.async('blob'), blob = new Blob([raw], { type: f.type || 'application/octet-stream' });
          if (f.size && blob.size !== f.size) throw 0; // eksik / bozuk
          const nk = `${nid}|${f.crit}|${Date.now()}${Math.random().toString(36).slice(2, 5)}`;
          await tx('readwrite', s => s.put({ name: f.name, type: blob.type, size: blob.size, date: f.date || today(), blob, w: f.w, h: f.h }, nk));
          map[f.key] = nk; nf++;
        } catch (x) { bad++; }
      }
      // Kanıt dosyaları (eski fotoğraflar da kanıt dosyası olarak gelir)
      const nfMap = {};
      for (const id in p.f || {}) { const l = (p.f[id] || []).map(x => map[x]).filter(Boolean); if (l.length) nfMap[id] = l; }
      for (const id in p.img || {}) (p.img[id] || []).forEach(x => { if (map[x]) (nfMap[id] = nfMap[id] || []).push(map[x]); });
      p.f = nfMap; p.img = {};
      bkRemapTables(p.t, map);
      if (pend.date) p.bk = pend.date;
      P.list[nid] = p;
      added.push(p.info.proje || 'Adsız proje');
      save();
    }
    BK_PEND = null;
    PTAB = 'a';
    drawProjectList();
    bkPanel(`<div class="note bkok"><b>${added.length > 1 ? added.length + ' proje' : 'Proje'} geri yüklendi</b>${nf ? `, ${nf} kanıt dosyası` : ''}: ${added.map(esc).join(', ')}.${bad ? ` <span class="err">${bad} dosya bozuk ya da eksik olduğu için alınamadı.</span>` : ''}</div><div class="bkbar"><button type="button" class="alt" id="bkno">Kapat</button></div>`);
  } catch (e) {
    say('Geri yükleme tamamlanamadı: ' + ((e && e.message) || e) + (added.length ? ` (${added.length} proje eklendi)` : ''));
    save(); drawProjectList();
  } finally {
    BK_BUSY = false;
    [$('#bka'), $('#bkr'), $('#bkgo'), $('#bkno')].forEach(b => b && (b.disabled = false));
    drawBkWarn();
  }
}
