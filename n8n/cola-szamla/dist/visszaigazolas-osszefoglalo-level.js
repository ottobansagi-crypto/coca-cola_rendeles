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

function keszitVisszaigazolasLevel(o, levelSzoveg) {
  const escH = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const tetelSzam = o.hianyok.reduce((a, h) => a + h.uzletek.length, 0);
  const datum = o.datumok.join(', ') || '?';
  const targy = `Cola visszaigazolás – szállítás ${datum} – ` +
    (tetelSzam ? `${o.hianyok.length} termék nem igazolt teljesen (${tetelSzam} üzlet-tétel)` : 'minden tétel visszaigazolva');
  const kh = /Készlethiány:\s*([\s\S]*?)(?:\n\s*\n|Köszönjük|$)/i.exec(levelSzoveg || '');
  const td = 'style="padding:4px 8px;border-bottom:1px solid #eee;vertical-align:top"';
  const th = 'style="padding:4px 8px;text-align:left;background:#f5f5f5"';
  const sorok = o.hianyok.map(h => `<tr><td ${td}><b>${escH(h.nev)}</b></td><td ${td}>${h.uzletek.length}</td><td ${td}>` +
    h.uzletek.map(u => `${escH(u.uzlet)} (${u.visszaigazolt}/${u.rendelt})`).join(', ') + '</td></tr>').join('');
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#222">` +
    `<h2>Cola visszaigazolás – szállítás: ${escH(datum)}</h2>` +
    `<p>${o.uzletek_szama} üzlet, ${o.tetelek_szama} tétel.</p>` +
    (kh && kh[1].trim() ? `<p><b>A Cola levele szerint készlethiány:</b><br>${escH(kh[1].trim()).replace(/\n/g, '<br>')}</p>` : '') +
    (tetelSzam
      ? `<h3>Nem (vagy nem teljesen) visszaigazolt tételek</h3><table style="border-collapse:collapse"><tr><th ${th}>Termék</th><th ${th}>Üzletek</th><th ${th}>Üzlet (visszaigazolt/rendelt csomag)</th></tr>${sorok}</table>`
      : '<p>✅ Minden rendelt tétel visszaigazolva.</p>') +
    `<p><small>A visszaigazolás eltárolva; a számla-ellenőrzés ehhez is méri majd a számlát.</small></p></div>`;
  return { targy, html };
}


const config = $input.first().json;
const sorok = $('Sorok egységesítése').all().map(i => i.json);
let levelSzoveg = '';
try { levelSzoveg = String($('Cola visszaigazolás levél').first().json.text || ''); } catch (e) { /* kézi feltöltésnél nincs levél */ }
const l = keszitVisszaigazolasLevel(osszesitVisszaigazolas(sorok, config), levelSzoveg);
return [{ json: { targy: l.targy, html: l.html } }];