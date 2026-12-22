// Coca-Cola HBC gyűjtőszámla (PDF → szöveg) feldolgozása és ellenőrzése.
// Bemenet: a PDF szövege úgy, ahogy az n8n "Extract From File" (pdf.js) adja.
// Sortörésekre nem támaszkodik, csak szöveg-mintákra.

const NUM = '-?\\d{1,3}(?:\\.\\d{3})*,\\d{2}';
const INT = '\\d{1,3}(?:\\.\\d{3})*';
const DATE = '\\d{4}\\.\\d{2}\\.\\d{2}';

const hu = s => Math.round(Number(s.replace(/\./g, '').replace(',', '.')) * 100) / 100;
const huInt = s => Number(s.replace(/\./g, ''));
const datum = s => s.replace(/\./g, '-');
const kerek = x => Math.round(x * 100) / 100;

// Oldalfejlécek: "Számla ..." (gyűjtő-összesítő) vagy "SZÁMLA RÉSZLETEZŐ ... Boltkód: N ..." (boltonkénti)
const FEJLEC = new RegExp(
  '(SZÁMLA RÉSZLETEZŐ|Számla)\\s*Coca-Cola HBC[\\s\\S]*?' +
  '(?:Boltkód:\\s*(\\d+)\\s*Tel\\.:\\s*(?:\\d+\\s*)?([\\s\\S]*?)\\s*Vevőkód:[\\s\\S]*?)?' +
  'Számla sorszáma\\s*Átutalás\\s*(' + DATE + ')\\s*(' + DATE + ')\\s*(\\d{10})', 'g');

// Események a szövegtörzsben, egyetlen mintával, sorrendben
// Kifejezés, amelyben a szavak közötti szóköz hiányozhat (szóköz nélküli szövegkinyerésnél összeragadnak)
const ph = s => s.split(' ').map(w => w.replace(/[()]/g, '\\$&')).join('\\s*');
const ESEMENY = new RegExp([
  '(?<szlev>' + ph('Teljesítés dátuma:') + '\\s*(?<szlevDatum>' + DATE + ')\\s*Szállítólevélszám:\\s*(?<szlevSzam>\\d+))',
  '(?<osszegzes>' + ph('Összegzés a szállítási cím szerint') + ')',
  // a zárójeles rész oldaltörésnél kettévághat ("(ÁFA alapba" … következő oldal "nem tartozó italcsomagolás)")
  '(?<betet>' + ph('Kötelező visszaváltási díj (ÁFA alapba') + '(?:\\s*' + ph('nem tartozó italcsomagolás)') + ')?\\s*(?<betetDb>' + INT + ')\\s*DB\\s*' + NUM + ')',
  '(?<vege>' + ph('Nettó összesen') + '\\s*(?<netto>' + NUM + ')\\s*HUF\\s*ÁFA\\s*(?<afa>' + NUM + ')\\s*HUF\\s*' + ph('Bruttó összesen') + '\\s*(?<brutto>' + NUM + ')\\s*HUF\\s*' +
    ph('Kötelező visszaváltási díj') + '\\s*(?<visszav>' + NUM + ')\\s*HUF\\s*' + ph('Számla összesen') + '\\s*(?<osszesen>' + NUM + ')\\s*HUF)',
  '(?<sor>(?<![\\d.,])(?<cikk>\\d{5,8})\\s+(?:(?<vtsz>\\d{8})\\s+)?(?<nev>(?:(?!Kötelező|összesen)[^\\n])+?)\\s*' +
    '(?:' + INT + '\\s*PCK\\s*)?(?<menny>' + INT + ')\\s*(?<egyseg>[A-Z]{2,3})\\s+' +
    '(?<ear>' + NUM + ')\\s+(?<snetto>' + NUM + ')\\s+(?<safa>' + NUM + ')\\s+(?<sbrutto>' + NUM + '))',
].join('|'), 'g');

function parseColaSzamla(szoveg) {
  // Ha a kinyerő a szövegdarabokat szóköz nélkül fűzi össze, sorhatáron összeragadhat pl. "300,00295217":
  // a 2 tizedesjegyű összeg után beszúrunk egy szóközt.
  const t = szoveg.replace(/\s+/g, ' ').replace(/(,\d{2})(?=\d)/g, '$1 ');
  const fejlecek = [...t.matchAll(FEJLEC)];
  if (!fejlecek.length) throw new Error('Nem Coca-Cola HBC számla (nincs felismerhető fejléc)');

  const szamla = { szamlaszam: null, kelte: null, hatarido: null, osszesito: null, boltok: [] };
  const darabok = []; // { boltkod|null, nev, torzs }
  fejlecek.forEach((f, i) => {
    const [, , boltkod, nevCim, kelte, hatarido, szam] = f;
    szamla.szamlaszam = szamla.szamlaszam || szam;
    szamla.kelte = szamla.kelte || datum(kelte);
    szamla.hatarido = szamla.hatarido || datum(hatarido);
    const vege = i + 1 < fejlecek.length ? fejlecek[i + 1].index : t.length;
    const torzs = t.slice(f.index + f[0].length, vege);
    const utolso = darabok[darabok.length - 1];
    const kulcs = boltkod || null;
    if (utolso && utolso.boltkod === kulcs) utolso.torzs += ' ' + torzs;
    else darabok.push({ boltkod: kulcs, nev: nevCim ? nevCim.split(/ ?\d{4} (?=\p{Lu})/u)[0].trim() : null, torzs });
  });

  for (const d of darabok) {
    const r = feldolgozTorzs(d.torzs);
    if (d.boltkod === null) {
      szamla.osszesito = { ...r.osszegek, sorok: r.osszesitoSorok };
    } else {
      szamla.boltok.push({ boltkod: d.boltkod, nev: d.nev, szallitolevelek: r.szallitolevelek, sorok: r.sorok, ...r.osszegek });
    }
  }
  return szamla;
}

// Egy bolt (vagy a gyűjtő-összesítő) szövegtörzse → tételek + végösszegek.
// A "bolt összesítője" rész (Összegzés a szállítási cím szerint) a tételeket megismétli: ott a sorokat kihagyjuk.
function feldolgozTorzs(torzs) {
  const sorok = [], osszesitoSorok = [], szallitolevelek = [];
  let mod = 'reszletes', szlev = null, utolsoSor = null, osszegek = null;
  for (const m of torzs.matchAll(ESEMENY)) {
    const g = m.groups;
    if (g.szlev) {
      mod = 'reszletes';
      szlev = g.szlevSzam;
      szallitolevelek.push({ szam: g.szlevSzam, datum: datum(g.szlevDatum) });
    } else if (g.osszegzes) {
      mod = 'osszegzes';
      utolsoSor = null;
    } else if (g.betet) {
      if (utolsoSor) utolsoSor.visszavaltasi_db += huInt(g.betetDb);
      utolsoSor = null;
    } else if (g.vege) {
      osszegek = { netto: hu(g.netto), afa: hu(g.afa), brutto: hu(g.brutto), visszavaltasi: hu(g.visszav), szamla_osszesen: hu(g.osszesen) };
    } else if (g.sor) {
      const sor = {
        cikkszam: g.cikk, vtsz: g.vtsz || null, megnevezes: g.nev.trim(), menny: huInt(g.menny), egyseg: g.egyseg,
        egysegar: hu(g.ear), netto: hu(g.snetto), afa: hu(g.safa), brutto: hu(g.sbrutto), visszavaltasi_db: 0, szallitolevel: szlev,
      };
      if (mod === 'reszletes') { sorok.push(sor); osszesitoSorok.push(sor); utolsoSor = sor; }
      else utolsoSor = null;
    }
  }
  if (!osszegek) osszegek = { netto: null, afa: null, brutto: null, visszavaltasi: null, szamla_osszesen: null };
  return { sorok, osszesitoSorok, szallitolevelek, osszegek };
}

const ARTUR = 2; // Ft/csomag eltérés alatt kerekítésnek tekintjük

// Régi Cola-cikkszám → mai cikkszám (config: termek_parositas[].regi_cikkszam). Átálláskor a Cola egy ideig
// még a régi kóddal szállít/számláz (pl. Naturaqua Mentes 0,5: 295006 → 295007), ez ugyanaz a termék.
function cikkszamKanon(config) {
  const m = new Map();
  for (const p of (config && config.termek_parositas) || []) for (const r of [].concat(p.regi_cikkszam || [])) m.set(String(r), String(p.cikkszam));
  return c => m.get(String(c)) || String(c);
}

function ellenorizSzamla(szamla, config) {
  const termek = new Map(config.termek_parositas.map(p => [String(p.cikkszam), p]));
  const kanon = cikkszamKanon(config);
  const uzletek = new Map();
  for (const k of ['uzlet_parositas', 'uj_oszlopok', 'uzlet_egyeb_cola_helyek']) {
    for (const u of config[k] || []) if (u && u.boltkod) uzletek.set(String(u.boltkod), u);
  }
  for (const u of config.uzlet_parositas_nem_cola_oszlopok || []) if (u && u.boltkod) uzletek.set(String(u.boltkod), { ...u, mas_ceg: true });
  const boltok = [], arEltMap = new Map(), ismeretlen = new Map(), arNelkul = new Map();
  let osszeg = 0;
  for (const b of szamla.boltok) {
    const hibak = [];
    const u = uzletek.get(b.boltkod);
    if (!u) hibak.push('Ismeretlen boltkód (nincs a configban)');
    if (b.netto === null) hibak.push('Nem található a bolt végösszeg-blokkja');
    else {
      const sum = kerek(b.sorok.reduce((a, s) => a + s.netto, 0));
      if (Math.abs(sum - b.netto) > 0.02) hibak.push(`Tételek összege ${sum} ≠ nettó ${b.netto}`);
      const betet = b.sorok.reduce((a, s) => a + s.visszavaltasi_db, 0) * 50;
      if (Math.abs(betet - b.visszavaltasi) > 0.02) hibak.push(`Betétdíj ${betet} ≠ ${b.visszavaltasi}`);
      if (Math.abs(kerek(b.netto + b.afa) - b.brutto) > 0.02) hibak.push('Nettó + ÁFA ≠ bruttó');
      if (Math.abs(kerek(b.brutto + b.visszavaltasi) - b.szamla_osszesen) > 0.02) hibak.push('Bruttó + betétdíj ≠ számla összesen');
      osszeg += b.szamla_osszesen;
    }
    for (const s of b.sorok) {
      const c = kanon(s.cikkszam);
      const p = termek.get(c);
      if (!p) { ismeretlen.set(s.cikkszam, s.megnevezes); continue; }
      if (typeof p.ar_ft !== 'number') { arNelkul.set(s.cikkszam, s.megnevezes); continue; }
      if (Math.abs(s.egysegar - p.ar_ft) > ARTUR) {
        const e = arEltMap.get(c) || { cikkszam: c, nev: p.megjelenitett_nev || p.cola_nev, config_ar: p.ar_ft, szamla_arak: new Set(), boltok: 0, tobblet_ft: 0 };
        e.szamla_arak.add(s.egysegar); e.boltok++; e.tobblet_ft = kerek(e.tobblet_ft + s.netto - p.ar_ft * s.menny);
        arEltMap.set(c, e);
      }
    }
    boltok.push({ boltkod: b.boltkod, uzlet: u ? (u.pm_azonosito || u.wildom_nev || u.sablon_felirat) : null, mas_ceg: !!(u && u.mas_ceg), nev: b.nev, szallitolevelek: b.szallitolevelek, netto: b.netto, szamla_osszesen: b.szamla_osszesen, hibak });
  }
  osszeg = kerek(osszeg);
  const vegosszegRendben = !szamla.osszesito || szamla.osszesito.szamla_osszesen === null || Math.abs(osszeg - szamla.osszesito.szamla_osszesen) <= 0.02;
  return {
    szamlaszam: szamla.szamlaszam, kelte: szamla.kelte, hatarido: szamla.hatarido,
    boltok_szama: boltok.length, boltok_osszesen: osszeg, szamla_osszesen: szamla.osszesito ? szamla.osszesito.szamla_osszesen : null,
    osszegek_rendben: vegosszegRendben && boltok.every(b => b.hibak.length === 0),
    boltok,
    ar_elteresek: [...arEltMap.values()].map(e => ({ ...e, szamla_arak: [...e.szamla_arak] })),
    ismeretlen_cikkszamok: [...ismeretlen].map(([cikkszam, megnevezes]) => ({ cikkszam, megnevezes })),
    ar_nelkuli_cikkszamok: [...arNelkul].map(([cikkszam, megnevezes]) => ({ cikkszam, megnevezes })),
  };
}

const normNev = s => String(s).toLowerCase().replace(/\s+[atv]$/, '').replace(/\s+/g, ' ').trim();

// Egy bolt számla-tételei (db-ban) vs. Wildom bevételezés tételei [{nev, db}].
function osszevetBevetelezes(bolt, bevetelezes, config) {
  const nevbol = new Map();
  for (const p of config.termek_parositas) if (p.wildom_nev) nevbol.set(normNev(p.wildom_nev), String(p.cikkszam));
  const szamlaDb = new Map(), nevek = new Map();
  for (const s of bolt.sorok) {
    let db = s.visszavaltasi_db;
    if (!db) { const x = /X(\d+)/.exec(s.megnevezes); db = x ? s.menny * Number(x[1]) : 0; }
    if (!db) continue; // szolgáltatás (pl. logisztikai díj)
    szamlaDb.set(s.cikkszam, (szamlaDb.get(s.cikkszam) || 0) + db);
    nevek.set(s.cikkszam, s.megnevezes);
  }
  const bevDb = new Map(), elteresek = [];
  for (const t of bevetelezes) {
    const c = nevbol.get(normNev(t.nev));
    if (!c) { elteresek.push({ cikkszam: null, nev: t.nev, szamla_db: 0, bevetelezes_db: t.db, ok: 'Wildom terméknév nincs a configban' }); continue; }
    bevDb.set(c, (bevDb.get(c) || 0) + t.db);
    if (!nevek.has(c)) nevek.set(c, t.nev);
  }
  for (const c of new Set([...szamlaDb.keys(), ...bevDb.keys()])) {
    const a = szamlaDb.get(c) || 0, b = bevDb.get(c) || 0;
    if (a !== b) elteresek.push({ cikkszam: c, nev: nevek.get(c), szamla_db: a, bevetelezes_db: b });
  }
  return { boltkod: bolt.boltkod, egyezik: elteresek.length === 0, elteresek };
}

const MAX_NAP = 5; // üzlet szerinti párosításnál ennyi nap eltérés lehet a szállítólevél és a bevételezés között
const DATUM_SZL = /^\d{4}[-.]?\d{2}[-.]?\d{2}\.?$/; // 2026-11-25, 20261125, 2026.11.25.
const ekezetNelkul = s => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const meretNelkul = s => s.replace(/\s*\d+(?:[.,]\d+)?\s*l$/, '').trim();

// Wildom terméknév → Cola cikkszám. Elsődlegesen a config wildom_nev mezője; ha nincs ilyen,
// a megjelenített/Cola név kiszerelés nélkül (csak ha egyértelmű, pl. "Fuzetea Eper").
function wildomNevTerkep(config) {
  const pontos = new Map(), laza = new Map();
  for (const p of config.termek_parositas) {
    const c = String(p.cikkszam);
    if (p.wildom_nev) pontos.set(normNev(p.wildom_nev), c);
    for (const n of [p.megjelenitett_nev, p.cola_nev]) {
      if (!n) continue;
      const k = meretNelkul(normNev(n));
      laza.set(k, laza.has(k) && laza.get(k) !== c ? null : c);
    }
  }
  return nev => {
    const k = normNev(nev);
    if (pontos.has(k)) return pontos.get(k);
    return laza.get(meretNelkul(k)) || null;
  };
}

// Bolt számla-tételei cikkszámonként: db (betétdíj db, vagy menny × X-kiszerelés) és egységár (Ft/csomag).
function szamlaTetelek(bolt, kanon = c => c) {
  const t = new Map();
  let aruNetto = 0;
  for (const s of bolt.sorok) {
    let db = s.visszavaltasi_db;
    if (!db) { const x = /X(\d+)/.exec(s.megnevezes); db = x ? s.menny * Number(x[1]) : 0; }
    if (!db) continue; // szolgáltatás (pl. logisztikai díj) – a Wildomba nem kerül be
    aruNetto += s.netto;
    const c = kanon(s.cikkszam);
    const e = t.get(c) || { db: 0, arak: new Set(), nev: s.megnevezes };
    e.db += db; e.arak.add(s.egysegar);
    t.set(c, e);
  }
  return { tetelek: t, aruNetto: kerek(aruNetto) };
}

// Wildom üzletnév ("Fővám tér (17)", "Pécs (F4)", "D1 Buda") → config üzlet-bejegyzés boltkódja
function wildomUzletBoltkod(nev, config) {
  const lista = [...(config.uzlet_parositas || []), ...(config.uj_oszlopok || []), ...(config.uzlet_egyeb_cola_helyek || [])].filter(u => u && u.boltkod);
  const z = /\(([^)]+)\)\s*$/.exec(nev || '');
  if (z) {
    const kod = z[1].trim().toUpperCase();
    const u = lista.find(x => x.pm_azonosito && [kod, 'PM' + kod].includes(String(x.pm_azonosito).toUpperCase()));
    if (u) return String(u.boltkod);
  }
  const n = ekezetNelkul(normNev(String(nev || '').replace(/\([^)]*\)\s*$/, '')));
  const nevek = u => [u.wildom_nev, u.sablon_felirat].filter(Boolean).map(x => ekezetNelkul(normNev(x)));
  const u = lista.concat(config.uzlet_parositas_nem_cola_oszlopok || []).find(x => x.boltkod && nevek(x).includes(n));
  return u ? String(u.boltkod) : null;
}

// Teljes számla ↔ Wildom bevételezések (Superset: stock_history + items + products + businesses sorai).
// Párosítás: 1) szállítólevélszám, 2) ha az nincs meg: ugyanannak az üzletnek még fel nem használt bevételezése.
function osszevetSzamlaBevetelezes(szamla, bevSorok, config) {
  const ell = ellenorizSzamla(szamla, config);
  const cikkNevbol = wildomNevTerkep(config);
  const kanon = cikkszamKanon(config);
  const bevMap = new Map();
  for (const r of bevSorok) {
    const b = bevMap.get(r.id) || { id: r.id, szl: String(r.szl || '').trim(), bolt: r.bolt, boltkod: wildomUzletBoltkod(r.bolt, config), netto: r.sum_net_price, datum: r.created_at, tetelek: [] };
    b.tetelek.push({ nev: r.termek, db: r.amount, ar: r.unitprice });
    bevMap.set(r.id, b);
  }
  const bevek = [...bevMap.values()], felhasznalt = new Set();
  const boltok = [];
  const parok = szamla.boltok.map(b => {
    const szlek = new Set(b.szallitolevelek.map(x => x.szam));
    const bev = bevek.find(x => szlek.has(x.szl));
    if (bev) felhasznalt.add(bev.id);
    return { b, bev, mod: bev ? 'szallitolevel' : null };
  });
  for (const p of parok) {
    if (p.bev) continue;
    // csak a szállítólevél dátumához közeli bevételezés jöhet szóba (az időablakban másik számla szállításai is lehetnek)
    const szlNapok = p.b.szallitolevelek.map(x => Date.parse(x.datum));
    const kozeli = x => szlNapok.some(d => Math.abs(Date.parse(String(x.datum).slice(0, 10)) - d) <= MAX_NAP * 86400000);
    const jeloltek = bevek.filter(x => !felhasznalt.has(x.id) && x.boltkod === p.b.boltkod && kozeli(x));
    if (!jeloltek.length) continue;
    const { aruNetto } = szamlaTetelek(p.b, kanon);
    jeloltek.sort((x, y) => Math.abs(x.netto - aruNetto) - Math.abs(y.netto - aruNetto));
    p.bev = jeloltek[0]; p.mod = 'uzlet'; felhasznalt.add(p.bev.id);
  }
  for (const { b, bev, mod } of parok) {
    const info = ell.boltok.find(x => x.boltkod === b.boltkod);
    const { tetelek, aruNetto } = szamlaTetelek(b, kanon);
    const sor = {
      boltkod: b.boltkod, uzlet: info.uzlet, mas_ceg: info.mas_ceg, szallitolevelek: b.szallitolevelek.map(x => x.szam),
      szamla_netto_aru: aruNetto, parositas: mod, bevetelezes_id: bev ? bev.id : null,
      bevetelezes_szallitolevel: bev ? bev.szl : null, bevetelezes_netto: bev ? bev.netto : null, elteresek: [], statusz: null,
    };
    if (!bev) {
      sor.statusz = info.mas_ceg ? 'mas_ceg_nincs_bevetelezes' : 'nincs_bevetelezes';
      boltok.push(sor); continue;
    }
    const bt = new Map();
    for (const t of bev.tetelek) {
      const c = cikkNevbol(t.nev);
      if (!c) { sor.elteresek.push({ cikkszam: null, nev: t.nev, ok: 'Wildom termék nincs a configban', bevetelezes_db: t.db }); continue; }
      const e = bt.get(c) || { db: 0, arak: new Set(), nev: t.nev };
      e.db += t.db; e.arak.add(t.ar); bt.set(c, e);
    }
    for (const c of new Set([...tetelek.keys(), ...bt.keys()])) {
      const sz = tetelek.get(c), bv = bt.get(c);
      const szDb = sz ? sz.db : 0, bvDb = bv ? bv.db : 0;
      if (szDb !== bvDb) sor.elteresek.push({ cikkszam: c, nev: (bv || sz).nev, ok: 'darabszám', szamla_db: szDb, bevetelezes_db: bvDb });
      else if (sz && bv) {
        const szAr = [...sz.arak], bvAr = [...bv.arak];
        if (!bvAr.every(a => szAr.some(x => Math.abs(x - a) <= 0.05)))
          sor.elteresek.push({ cikkszam: c, nev: bv.nev, ok: 'egységár', szamla_ar: szAr, bevetelezes_ar: bvAr });
      }
    }
    if (sor.elteresek.length) sor.statusz = 'elteres';
    // Olvashatatlan szállítólevél-fotónál a bevételezésbe szándékosan dátum kerül (Otto, 2026-11-30) – ez nem hiba
    else if (mod === 'uzlet' && DATUM_SZL.test(bev.szl)) sor.statusz = 'rendben_datum_szallitolevel_helyett';
    else if (mod === 'uzlet') sor.statusz = 'szallitolevelszam_hibas';
    else sor.statusz = 'rendben';
    boltok.push(sor);
  }
  return {
    szamlaszam: szamla.szamlaszam, boltok,
    parositatlan_bevetelezesek: bevek.filter(x => !felhasznalt.has(x.id)).map(x => ({ id: x.id, szl: x.szl, bolt: x.bolt, netto: x.netto, datum: x.datum })),
  };
}

// ---- Riport (e-mail / űrlap eredményoldal) ----
const ft = x => x === null || x === undefined ? '–' : (x < 0 ? '−' : '') + Math.abs(x).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' Ft';
const esc = s => String(s === null || s === undefined ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const STATUSZ = {
  rendben: ['✅', 'Rendben'],
  rendben_datum_szallitolevel_helyett: ['✅', 'Rendben – a bevételezésben dátum áll a szállítólevélszám helyett (olvashatatlan fotó), üzlet szerint párosítva'],
  mas_ceg_nincs_bevetelezes: ['ℹ️', 'Más cég, nincs Wildom-bevételezés'],
  szallitolevelszam_hibas: ['⚠️', 'A tételek egyeznek, de a bevételezésben más a szállítólevélszám'],
  nincs_bevetelezes: ['❌', 'Nincs hozzá Wildom-bevételezés'],
  elteres: ['❌', 'Eltérés a bevételezéshez képest'],
};

function keszitRiport(szamla, ell, ossz, visszaOssz) {
  const hibak = [], jelzesek = [];
  for (const b of ell.boltok) for (const h of b.hibak) hibak.push(`${b.uzlet || b.boltkod}: ${h}`);
  if (!ell.osszegek_rendben && !hibak.length) hibak.push(`Az üzletek összege (${ft(ell.boltok_osszesen)}) nem egyezik a számla végösszegével (${ft(ell.szamla_osszesen)})`);
  for (const b of ossz.boltok) {
    if (b.statusz === 'elteres' || b.statusz === 'nincs_bevetelezes') hibak.push(`${b.uzlet || b.boltkod}: ${STATUSZ[b.statusz][1]}`);
    if (b.statusz === 'szallitolevelszam_hibas') jelzesek.push(`${b.uzlet}: szállítólevélszám a bevételezésben ${b.bevetelezes_szallitolevel}, a számlán ${b.szallitolevelek.join(', ')}`);
  }
  for (const a of ell.ar_elteresek) jelzesek.push(`${a.nev} (${a.cikkszam}): számla ${a.szamla_arak.map(ft).join(' / ')}, beállított ár ${ft(a.config_ar)}`);
  for (const c of ell.ismeretlen_cikkszamok) jelzesek.push(`Ismeretlen cikkszám: ${c.cikkszam} ${c.megnevezes}`);
  for (const c of ell.ar_nelkuli_cikkszamok) jelzesek.push(`Nincs beállított ár: ${c.cikkszam} ${c.megnevezes}`);
  const itelet = hibak.length ? 'elteres' : jelzesek.length ? 'kifizetheto_jelzesekkel' : 'rendben';
  const iteletSzoveg = { rendben: '✅ Rendben – kifizethető', kifizetheto_jelzesekkel: '✅ Kifizethető – néhány jelzéssel', elteres: '❌ Eltérés – fizetés előtt ellenőrizni kell' }[itelet];
  const targy = `Cola számla ${szamla.szamlaszam} – ${iteletSzoveg.replace(/^\S+\s/, '')}`;

  const td = 'style="padding:4px 8px;border-bottom:1px solid #eee"';
  const tdr = 'style="padding:4px 8px;border-bottom:1px solid #eee;text-align:right;white-space:nowrap"';
  const th = 'style="padding:4px 8px;text-align:left;background:#f5f5f5"';
  const lista = (cim, t) => t.length ? `<h3>${esc(cim)}</h3><ul>${t.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : '';
  const sulyos = { elteres: 0, nincs_bevetelezes: 0, szallitolevelszam_hibas: 1, mas_ceg_nincs_bevetelezes: 2, rendben_datum_szallitolevel_helyett: 3, rendben: 4 };
  const sorok = ossz.boltok.slice().sort((x, y) => (sulyos[x.statusz] ?? 0) - (sulyos[y.statusz] ?? 0)).map(b => {
    const st = STATUSZ[b.statusz] || ['', b.statusz];
    const reszlet = b.elteresek.map(e => e.ok === 'darabszám' ? `${e.nev}: számla ${e.szamla_db} db, bevételezés ${e.bevetelezes_db} db`
      : e.ok === 'egységár' ? `${e.nev}: számla ${e.szamla_ar.map(ft).join('/')}, bevételezés ${e.bevetelezes_ar.map(ft).join('/')}`
      : `${e.nev}: ${e.ok}`).join('; ');
    return `<tr><td ${td}>${st[0]} ${esc(b.uzlet || b.boltkod)}</td><td ${td}>${esc(b.szallitolevelek.join(', '))}${b.parositas === 'uzlet' ? `<br><small>bevételezésben: ${esc(b.bevetelezes_szallitolevel)}</small>` : ''}</td>` +
      `<td ${tdr}>${ft(b.szamla_netto_aru)}</td><td ${tdr}>${ft(b.bevetelezes_netto)}</td><td ${td}>${esc(st[1])}${reszlet ? '<br><small>' + esc(reszlet) + '</small>' : ''}</td></tr>`;
  }).join('');
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#222">` +
    `<h2>Coca-Cola számla ellenőrzés – ${esc(szamla.szamlaszam)}</h2>` +
    `<p style="font-size:16px"><b>${esc(iteletSzoveg)}</b></p>` +
    `<p style="font-size:15px">Utalható: <b>${itelet === 'elteres' ? 'NEM – előbb tisztázni kell' : 'IGEN'}</b></p>` +
    `<p>Kelte: ${esc(szamla.kelte)} · Fizetési határidő: ${esc(szamla.hatarido)} · Számla összesen: <b>${ft(ell.szamla_osszesen)}</b> · Üzletek: ${ell.boltok_szama}</p>` +
    lista('Hibák', hibak) + lista('Jelzések', jelzesek) +
    `<h3>Üzletenként (számla ↔ Wildom bevételezés)</h3>` +
    `<table style="border-collapse:collapse"><tr><th ${th}>Üzlet</th><th ${th}>Szállítólevél</th><th ${th}>Számla nettó (áru)</th><th ${th}>Bevételezés nettó</th><th ${th}>Eredmény</th></tr>${sorok}</table>` +
    visszaBlokk(ell, visszaOssz, esc, td, th) +
    `<p><small>A számla nettója a logisztikai díj nélkül szerepel, mert az nem kerül bevételezésre. ` +
    `Az árakat a coca-cola_rendeles repó config/parositas.json fájljához hasonlítja.</small></p>` +
    (ossz.parositatlan_bevetelezesek.length ? `<p><small>Az időszakban ${ossz.parositatlan_bevetelezesek.length} másik Cola-bevételezés is van, amely nem ehhez a számlához tartozik.</small></p>` : '') +
    `</div>`;
  return { itelet, targy, html, hibak, jelzesek };
}

// ---- Cola visszaigazolás (Excel) ----
// Excel-dátum: sorszám (1900-as rendszer), "11/25/26", "2026.11.25", ISO
function visszaDatum(x) {
  if (typeof x === 'number') return new Date(Date.UTC(1899, 11, 30) + x * 86400000).toISOString().slice(0, 10);
  const s = String(x || '').trim();
  let m = /^(\d{4})[-.\/](\d{1,2})[-.\/](\d{1,2})/.exec(s);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/.exec(s); // amerikai: hó/nap/év
  if (m) return `${m[3].length === 2 ? '20' + m[3] : m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})/.exec(s); // nap.hó.év
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return null;
}

// A Cola visszaigazolás Excel sorai (fejléc szerinti objektumok) → egységes sorok
function parseVisszaigazolas(sorok) {
  const szam = v => typeof v === 'number' ? v : Number(String(v || '0').replace(/\s/g, '').replace(',', '.')) || 0;
  return sorok.filter(r => r && r['Sold-to Party'] && r['Material']).map(r => ({
    datum: visszaDatum(r['Requested Deliv.Date']),
    boltkod: String(r['Sold-to Party']).trim(),
    rendeles: String(r['Sales Document'] || '').trim(),
    cikkszam: String(r['Material']).trim(),
    megnevezes: String(r['Material Description'] || '').trim(),
    rendelt: szam(r['Order Size']),
    visszaigazolt: szam(r['Confirmed Qty']),
  }));
}

const LOGISZTIKA = '32501595';
// Számla ↔ visszaigazolás boltonként és cikkszámonként (csomagban). Tájékoztató: a fizetés alapja a bevételezés.
function osszevetVisszaigazolas(szamla, visszaSorok, config) {
  const eredmeny = [];
  const rovidNev = new Map(((config && config.termek_parositas) || []).map(p => [String(p.cikkszam), p.megjelenitett_nev || p.cola_nev]));
  const kanon = cikkszamKanon(config);
  for (const b of szamla.boltok) {
    const napok = b.szallitolevelek.map(x => Date.parse(x.datum));
    const v = visszaSorok.filter(x => x.boltkod === b.boltkod && napok.some(d => Math.abs(Date.parse(x.datum) - d) <= MAX_NAP * 86400000));
    if (!v.length) { eredmeny.push({ boltkod: b.boltkod, cikkszam: null, tipus: 'nincs_visszaigazolas' }); continue; }
    const sz = new Map();
    for (const s of b.sorok) if (s.cikkszam !== LOGISZTIKA) { const c = kanon(s.cikkszam); sz.set(c, { db: (sz.get(c) || { db: 0 }).db + s.menny, nev: s.megnevezes }); }
    const vi = new Map();
    for (const x of v) if (x.cikkszam !== LOGISZTIKA) {
      const c = kanon(x.cikkszam);
      const e = vi.get(c) || { rendelt: 0, visszaigazolt: 0, nev: x.megnevezes };
      e.rendelt += x.rendelt; e.visszaigazolt += x.visszaigazolt; vi.set(c, e);
    }
    for (const c of new Set([...sz.keys(), ...vi.keys()])) {
      const s = sz.get(c), x = vi.get(c);
      const szamlazott = s ? s.db : 0, visszaigazolt = x ? x.visszaigazolt : 0, rendelt = x ? x.rendelt : 0;
      if (szamlazott === visszaigazolt) continue;
      const tipus = szamlazott > visszaigazolt ? 'tobb_jott' : szamlazott === 0 ? 'nem_jott_meg' : 'kevesebb_jott';
      eredmeny.push({ boltkod: b.boltkod, cikkszam: c, nev: rovidNev.get(c) || (x || s).nev, rendelt, visszaigazolt, szamlazott, tipus });
    }
  }
  return eredmeny;
}

// Visszaigazolás-blokk a riportban (tájékoztató: mi maradt ki / mi jött pluszban a visszaigazoláshoz képest)
function visszaBlokk(ell, visszaOssz, esc, td, th) {
  const cim = '<h3>Visszaigazoláshoz képest (tájékoztató – a fizetés alapja a bevételezés)</h3>';
  if (!visszaOssz) return cim + '<p>Nincs tárolt visszaigazolás ehhez a szállításhoz.</p>';
  const nev = bk => { const b = ell.boltok.find(x => x.boltkod === bk); return b ? (b.uzlet || b.nev || bk) : bk; };
  const SZOVEG = { nem_jott_meg: 'Nem jött meg – újra kell rendelni', kevesebb_jott: 'Kevesebb jött, mint visszaigazolt', tobb_jott: 'Több jött, mint visszaigazolt', nincs_visszaigazolas: 'Ehhez az üzlethez nincs visszaigazolás' };
  const sorrend = { nem_jott_meg: 0, kevesebb_jott: 1, nincs_visszaigazolas: 2, tobb_jott: 3 };
  if (!visszaOssz.length) return cim + '<p>✅ A számla minden üzletnél egyezik a visszaigazolással.</p>';
  const sorok = visszaOssz.slice().sort((a, b) => sorrend[a.tipus] - sorrend[b.tipus] || String(a.nev).localeCompare(String(b.nev))).map(x =>
    `<tr><td ${td}>${esc(nev(x.boltkod))}</td><td ${td}>${esc(x.nev || '–')}</td><td ${td}>${x.rendelt ?? '–'}</td><td ${td}>${x.visszaigazolt ?? '–'}</td><td ${td}>${x.szamlazott ?? '–'}</td><td ${td}>${esc(SZOVEG[x.tipus])}</td></tr>`).join('');
  return cim + `<table style="border-collapse:collapse"><tr><th ${th}>Üzlet</th><th ${th}>Termék</th><th ${th}>Rendelt</th><th ${th}>Visszaigazolt</th><th ${th}>Számlázott</th><th ${th}>Megjegyzés</th></tr>${sorok}</table>` +
    '<p><small>Mennyiségek csomagban (zsugor/karton).</small></p>';
}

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

if (typeof module !== 'undefined') module.exports = { parseColaSzamla, ellenorizSzamla, osszevetBevetelezes, osszevetSzamlaBevetelezes, keszitRiport, parseVisszaigazolas, osszevetVisszaigazolas, osszesitVisszaigazolas, keszitVisszaigazolasLevel, rendelesNevTargybol, parseRendeles, osszevetRendelesVisszaigazolas, rendelesKivalasztasa, uzletCimke };
