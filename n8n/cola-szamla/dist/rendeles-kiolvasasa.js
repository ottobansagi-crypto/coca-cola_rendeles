// Forrás: coca-cola_rendeles – Cola számla-ellenőrző (tesztelt kód)
// Régi Cola-cikkszám → mai cikkszám (config: termek_parositas[].regi_cikkszam). Átálláskor a Cola egy ideig
// még a régi kóddal szállít/számláz (pl. Naturaqua Mentes 0,5: 295006 → 295007), ez ugyanaz a termék.
function cikkszamKanon(config) {
  const m = new Map();
  for (const p of (config && config.termek_parositas) || []) for (const r of [].concat(p.regi_cikkszam || [])) m.set(String(r), String(p.cikkszam));
  return c => m.get(String(c)) || String(c);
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


const level = $('Rendelés Excel kiválasztása').first().json;
const config = $('Árak és üzletek (config) letöltése').first().json;
const nev = rendelesNevTargybol(level.targy) || rendelesNevTargybol(level.fajl);
if (!nev) throw new Error('A tárgyból / fájlnévből nem olvasható ki a rendelés neve (PizzaMe_megrendelo_ÉÉÉÉHHNN): ' + level.targy + ' / ' + level.fajl);
const r = parseRendeles($('Rendelés Excel beolvasása').all().map(i => i.json), config);
if (!r || !r.uzletek.length) throw new Error('A rendelés-Excelben nem található a Cikkszám-fejléc vagy a boltkód-sor: ' + level.fajl);
return r.uzletek.map(u => ({ json: { kulcs: nev + '|' + u.boltkod, rendeles_nev: nev, level_datum: level.datum, boltkod: u.boltkod,
  uzlet_nev: u.nev, osszeg: u.osszeg, tetelek: u.tetelek, rendelt: u.rendelt, osszeg_forras: r.osszeg_forras,
  figyelmeztetes: r.figyelmeztetesek.join(' '), fajl: level.fajl } }));