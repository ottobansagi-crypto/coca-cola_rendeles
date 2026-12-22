// Forrás: coca-cola_rendeles – Cola számla-ellenőrző (tesztelt kód)
// Régi Cola-cikkszám → mai cikkszám (config: termek_parositas[].regi_cikkszam). Átálláskor a Cola egy ideig
// még a régi kóddal szállít/számláz (pl. Naturaqua Mentes 0,5: 295006 → 295007), ez ugyanaz a termék.
function cikkszamKanon(config) {
  const m = new Map();
  for (const p of (config && config.termek_parositas) || []) for (const r of [].concat(p.regi_cikkszam || [])) m.set(String(r), String(p.cikkszam));
  return c => m.get(String(c)) || String(c);
}

const LOGISZTIKA = '32501595';
// ---- Visszaigazolás-összefoglaló e-mail (a visszaigazolás megérkezésekor) ----
function uzletCimke(config) {
  const m = new Map();
  for (const k of ['uzlet_parositas', 'uj_oszlopok', 'uzlet_egyeb_cola_helyek', 'uzlet_parositas_nem_cola_oszlopok'])
    for (const u of (config && config[k]) || []) if (u && u.boltkod) m.set(String(u.boltkod), u.pm_azonosito || u.wildom_nev || u.sablon_felirat);
  return bk => m.get(String(bk)) || String(bk);
}

// Mit nem (vagy nem teljesen) igazolt vissza a Cola, termékenként, üzletekkel
function osszesitVisszaigazolas(sorok, config) {
  const cimke = uzletCimke(config);
  const rovidNev = new Map(((config && config.termek_parositas) || []).map(p => [String(p.cikkszam), p.megjelenitett_nev || p.cola_nev]));
  const kanon = cikkszamKanon(config);
  const hianyMap = new Map();
  for (const s of sorok) {
    if (s.cikkszam === LOGISZTIKA || s.visszaigazolt >= s.rendelt) continue;
    const c = kanon(s.cikkszam);
    const h = hianyMap.get(c) || { cikkszam: c, nev: rovidNev.get(c) || s.megnevezes, uzletek: [] };
    h.uzletek.push({ uzlet: cimke(s.boltkod), rendelt: s.rendelt, visszaigazolt: s.visszaigazolt });
    hianyMap.set(c, h);
  }
  const hianyok = [...hianyMap.values()].sort((a, b) => b.uzletek.length - a.uzletek.length || String(a.nev).localeCompare(String(b.nev)));
  for (const h of hianyok) h.uzletek.sort((a, b) => String(a.uzlet).localeCompare(String(b.uzlet), 'hu', { numeric: true }));
  return {
    datumok: [...new Set(sorok.map(s => s.datum).filter(Boolean))].sort(),
    uzletek_szama: new Set(sorok.map(s => s.boltkod)).size,
    tetelek_szama: sorok.filter(s => s.cikkszam !== LOGISZTIKA).length,
    hianyok,
  };
}

// ---- Kiküldött rendelés (PizzaMe_megrendelo Excel) ↔ visszaigazolás, üzlet szinten ----
// A rendelés neve a tárgyból: "Coca-Cola_visszaigazolás / PizzaMe_megrendelo_20261221" → "PizzaMe_megrendelo_20261221"
function rendelesNevTargybol(targy) {
  const m = /PizzaMe_megrendel(?:o|ő)_(\d{8})/i.exec(String(targy || ''));
  return m ? 'PizzaMe_megrendelo_' + m[1] : null;
}

// "102 755 Ft", "102755", 102755 → szám; üres/szöveg → null
function szamCella(v) {
  if (typeof v === 'number') return v;
  const s = String(v ?? '').replace(/\s|\u00a0|Ft/gi, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.');
  return s && /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : null;
}

// A rendelés-Excel első lapja (a „PizzaMe_megrendelő” Google-tábla első fülének szerkezete):
// D-től oszloponként egy üzlet; 3. sor boltkód, 5. sor üzletnév (fejléc: Kiszerelés | Cikkszám | Anyag megnevezése);
// alatta termékenként egy sor; ha van, az utolsó sor az üzlet összege Ft-ban.
// Bemenet: sorok tömbje (tömb vagy az n8n „Extract From File” fejléc nélküli kimenete: { row: [...] }).
// A kiküldött csatolmányból az összegsor hiányozhat: ilyenkor az összeg = mennyiség × config ár.
function parseRendeles(sorok, config) {
  const tomb = (sorok || []).map(r => Array.isArray(r) ? r : r && Array.isArray(r.row) ? r.row : r ? Object.values(r) : []);
  const fejIdx = tomb.findIndex(r => /cikksz/i.test(String(r[1] ?? '')) && /megnevez/i.test(String(r[2] ?? '')));
  if (fejIdx < 0) return null;
  const bkIdx = (() => { // a fejléc feletti sor, amelyben a legtöbb 10 jegyű boltkód van (rendesen a 3. sor)
    let best = -1, db = 0;
    for (let i = 0; i < fejIdx; i++) { const n = tomb[i].slice(3).filter(v => /^\d{10}$/.test(String(v ?? '').trim())).length; if (n > db) { db = n; best = i; } }
    return best;
  })();
  const fej = tomb[fejIdx], bk = bkIdx >= 0 ? tomb[bkIdx] : [];
  const kanon = cikkszamKanon(config);
  const ar = new Map(((config && config.termek_parositas) || []).map(p => [String(p.cikkszam), p.ar_ft]));
  const termekSorok = [], egyeb = [];
  for (let i = fejIdx + 1; i < tomb.length; i++) {
    const r = tomb[i];
    if (!r.some(v => v !== null && v !== undefined && String(v).trim() !== '')) continue;
    if (/^\d+$/.test(String(r[1] ?? '').trim())) termekSorok.push(r); else egyeb.push(r);
  }
  // Összegsor: az utolsó, cikkszám nélküli sor, amelyben az üzlet-oszlopokban szám áll
  const osszegSor = egyeb.reverse().find(r => r.slice(3).some(v => szamCella(v) !== null)) || null;
  const oszlopok = Math.max(fej.length, bk.length, ...termekSorok.map(r => r.length));
  const uzletek = [], figyelmeztetesek = [];
  for (let c = 3; c < oszlopok; c++) {
    const boltkod = String(bk[c] ?? '').trim(), nev = String(fej[c] ?? '').trim();
    if (!boltkod && !nev) continue;
    let tetelDb = 0, szamolt = 0, arNelkul = [];
    for (const r of termekSorok) {
      const q = szamCella(r[c]) || 0;
      if (q <= 0) continue;
      tetelDb++;
      const a = ar.get(kanon(String(r[1]).trim()));
      if (a === null || a === undefined) arNelkul.push(String(r[1]).trim()); else szamolt += q * a;
    }
    const osszeg = osszegSor ? (szamCella(osszegSor[c]) || 0) : Math.round(szamolt);
    const rendelt = osszeg > 0 || (!osszegSor && tetelDb > 0);
    if (rendelt && !/^\d{10}$/.test(boltkod)) { figyelmeztetesek.push(`A rendelésben „${nev}” oszlopának nincs boltkódja, nem vethető össze.`); continue; }
    if (!boltkod) continue;
    uzletek.push({ boltkod, nev, osszeg, tetelek: tetelDb, rendelt, ar_nelkuli_cikkszamok: arNelkul });
  }
  return { uzletek, osszeg_forras: osszegSor ? 'osszegsor' : 'config_ar', figyelmeztetesek };
}

// Melyik üzlet rendelt, de nincs a visszaigazolásban, és fordítva
function osszevetRendelesVisszaigazolas(rendeles, visszaSorok, config) {
  const cimke = uzletCimke(config);
  const nev = u => { const c = cimke(u.boltkod); return c !== String(u.boltkod) ? c : (u.nev || u.boltkod); };
  const rendelt = rendeles.uzletek.filter(u => u.rendelt);
  const rendeltKod = new Set(rendelt.map(u => u.boltkod));
  const visszaKod = new Set(visszaSorok.map(s => String(s.boltkod)));
  const rendelesNev = new Map(rendeles.uzletek.map(u => [u.boltkod, u]));
  const hianyzik = rendelt.filter(u => !visszaKod.has(u.boltkod)).map(u => ({ boltkod: u.boltkod, uzlet: nev(u), osszeg: u.osszeg }));
  const nem_rendelt = [...visszaKod].filter(bk => !rendeltKod.has(bk)).map(bk => {
    const u = rendelesNev.get(bk) || { boltkod: bk };
    return { boltkod: bk, uzlet: nev(u), tetelek: visszaSorok.filter(s => String(s.boltkod) === bk && s.cikkszam !== LOGISZTIKA).length };
  });
  const rendez = (a, b) => String(a.uzlet).localeCompare(String(b.uzlet), 'hu', { numeric: true });
  return { rendelt_uzletek_szama: rendelt.length, hianyzik: hianyzik.sort(rendez), nem_rendelt: nem_rendelt.sort(rendez), osszeg_forras: rendeles.osszeg_forras, figyelmeztetesek: rendeles.figyelmeztetesek || [] };
}

// A tárolt rendelések („Cola rendelés” adattábla sorai: rendeles_nev, level_datum, boltkod, uzlet_nev, osszeg, rendelt, osszeg_forras)
// közül a visszaigazoláshoz tartozó: név szerint (a Cola válaszának tárgyából); ha nincs, a visszaigazolás előtti
// legutolsó, de legfeljebb RENDELES_MAX_NAP nappal korábbi (régi rendeléssel összevetve hamis riasztás lenne). Nincs → null.
const RENDELES_MAX_NAP = 7;
function rendelesKivalasztasa(taroltSorok, rendelesNev, visszaDatum) {
  const sorok = (taroltSorok || []).filter(r => r && r.rendeles_nev && r.boltkod);
  let nev = rendelesNev && sorok.some(r => r.rendeles_nev === rendelesNev) ? rendelesNev : null;
  if (!nev) {
    const hatar = Date.parse(visszaDatum) || Date.now();
    const elotte = new Map();
    for (const r of sorok) {
      const d = Date.parse(r.level_datum);
      if (!(d <= hatar) || hatar - d > RENDELES_MAX_NAP * 86400000) continue;
      if (!elotte.has(r.rendeles_nev) || d > elotte.get(r.rendeles_nev)) elotte.set(r.rendeles_nev, d);
    }
    nev = [...elotte.entries()].sort((a, b) => b[1] - a[1]).map(x => x[0])[0] || null;
  }
  if (!nev) return null;
  const sajat = sorok.filter(r => r.rendeles_nev === nev);
  const igaz = v => v === true || v === 'true' || v === 1;
  return {
    rendeles_nev: nev,
    uzletek: sajat.map(r => ({ boltkod: String(r.boltkod), nev: r.uzlet_nev, osszeg: Number(r.osszeg) || 0, rendelt: igaz(r.rendelt) })),
    osszeg_forras: sajat[0].osszeg_forras || 'config_ar',
    figyelmeztetesek: [...new Set(sajat.map(r => r.figyelmeztetes).filter(Boolean))],
  };
}

const ftEgesz = x => Math.round(x).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' Ft';
const RENDELES_NINCS = 'A rendelés nem található, az üzlet-összevetés kimaradt.';

// uzletOssz: osszevetRendelesVisszaigazolas eredménye; null = a rendelés nem található; undefined = nincs összevetés (régi működés)
function keszitVisszaigazolasLevel(o, levelSzoveg, uzletOssz) {
  const escH = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const tetelSzam = o.hianyok.reduce((a, h) => a + h.uzletek.length, 0);
  const datum = o.datumok.join(', ') || '?';
  const hianyzik = uzletOssz ? uzletOssz.hianyzik : [];
  const targy = `Cola visszaigazolás – szállítás ${datum} – ` +
    (tetelSzam ? `${o.hianyok.length} termék nem igazolt teljesen (${tetelSzam} üzlet-tétel)` : 'minden tétel visszaigazolva') +
    (hianyzik.length ? ` – ${hianyzik.length} üzlet nincs visszaigazolva (${hianyzik.map(u => u.uzlet).join(', ')})` : '');
  const kh = /Készlethiány:\s*([\s\S]*?)(?:\n\s*\n|Köszönjük|$)/i.exec(levelSzoveg || '');
  const td = 'style="padding:4px 8px;border-bottom:1px solid #eee;vertical-align:top"';
  const th = 'style="padding:4px 8px;text-align:left;background:#f5f5f5"';
  const piros = 'style="margin:8px 0 12px;padding:10px 14px;background:#fdecea;border-left:5px solid #d32f2f;color:#8a1c1c;font-size:15px"';
  const sarga = 'style="margin:8px 0 12px;padding:10px 14px;background:#fff8e1;border-left:5px solid #f9a825;color:#5d4300"';
  let uzletBlokk = '';
  if (uzletOssz === null) uzletBlokk = `<div ${sarga}>⚠️ ${escH(RENDELES_NINCS)}</div>`;
  else if (uzletOssz) {
    if (hianyzik.length) uzletBlokk += `<div ${piros}><b>Rendelt, de nincs visszaigazolva:</b> ` +
      hianyzik.map(u => `${escH(u.uzlet)} (${ftEgesz(u.osszeg)})`).join(', ') + '</div>';
    if (uzletOssz.nem_rendelt.length) uzletBlokk += `<div ${piros}><b>Visszaigazolva, de nem rendelt:</b> ` +
      uzletOssz.nem_rendelt.map(u => `${escH(u.uzlet)} (${u.tetelek} tétel)`).join(', ') + '</div>';
    if (uzletOssz.figyelmeztetesek.length) uzletBlokk += `<div ${sarga}>${uzletOssz.figyelmeztetesek.map(escH).join('<br>')}</div>`;
  }
  const sorok = o.hianyok.map(h => `<tr><td ${td}><b>${escH(h.nev)}</b></td><td ${td}>${h.uzletek.length}</td><td ${td}>` +
    h.uzletek.map(u => `${escH(u.uzlet)} (${u.visszaigazolt}/${u.rendelt})`).join(', ') + '</td></tr>').join('');
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#222">` +
    `<h2>Cola visszaigazolás – szállítás: ${escH(datum)}</h2>` +
    uzletBlokk +
    `<p>${o.uzletek_szama} üzlet, ${o.tetelek_szama} tétel${uzletOssz ? ` (rendelt: ${uzletOssz.rendelt_uzletek_szama} üzlet)` : ''}.</p>` +
    (kh && kh[1].trim() ? `<p><b>A Cola levele szerint készlethiány:</b><br>${escH(kh[1].trim()).replace(/\n/g, '<br>')}</p>` : '') +
    (tetelSzam
      ? `<h3>Nem (vagy nem teljesen) visszaigazolt tételek</h3><table style="border-collapse:collapse"><tr><th ${th}>Termék</th><th ${th}>Üzletek</th><th ${th}>Üzlet (visszaigazolt/rendelt csomag)</th></tr>${sorok}</table>`
      : '<p>✅ Minden rendelt tétel visszaigazolva.</p>') +
    (uzletOssz && hianyzik.length && uzletOssz.osszeg_forras === 'config_ar' ? '<p><small>A rendelt összeg a config árai szerint számolva (a csatolmányban nincs összegsor).</small></p>' : '') +
    `<p><small>A visszaigazolás eltárolva; a számla-ellenőrzés ehhez is méri majd a számlát.</small></p></div>`;
  return { targy, html };
}


const config = $('Árak és üzletek (config) letöltése').first().json;
const sorok = $('Sorok egységesítése').all().map(i => i.json);
let levelSzoveg = '', targy = '', visszaDatum = new Date().toISOString();
try {
  const lev = $('Cola visszaigazolás levél').first().json;
  levelSzoveg = String(lev.text || ''); targy = String(lev.subject || ''); visszaDatum = lev.date || visszaDatum;
} catch (e) { /* kézi feltöltésnél nincs levél */ }
if (!targy) { try { targy = String($('Excel kiválasztása').first().json.targy || ''); } catch (e) { /* nincs tárgy */ } }
// A kiküldött rendelés (Cola rendelés tábla); ha nem található, a folyamat nem áll le, a levél jelzi
let uzletOssz = null, rendelesNev = null;
try {
  const tarolt = $('Rendelések lekérése').all().map(i => i.json);
  const rendeles = rendelesKivalasztasa(tarolt, rendelesNevTargybol(targy), visszaDatum);
  if (rendeles) { uzletOssz = osszevetRendelesVisszaigazolas(rendeles, sorok, config); rendelesNev = rendeles.rendeles_nev; }
} catch (e) { uzletOssz = null; }
const l = keszitVisszaigazolasLevel(osszesitVisszaigazolas(sorok, config), levelSzoveg, uzletOssz);
return [{ json: { targy: l.targy, html: l.html, rendeles_nev: rendelesNev,
  rendelt_uzletek: uzletOssz ? uzletOssz.rendelt_uzletek_szama : null,
  nincs_visszaigazolva: uzletOssz ? uzletOssz.hianyzik : null, nem_rendelt: uzletOssz ? uzletOssz.nem_rendelt : null } }];