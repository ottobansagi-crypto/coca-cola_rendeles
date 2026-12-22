// Az n8n Code node-ok kódjának előállítása a tesztelt colaSzamla.js-ből.
// Futtatás:  node n8n/cola-szamla/epit-n8n-kod.js
// Eredmény:  n8n/cola-szamla/dist/*.js – ezeket kell bemásolni az n8n megfelelő Code node-jába.
// (A Superset-lekérdezés SQL-je szándékosan nincs a nyilvános repóban, az csak az n8n-ben van.)
const fs = require('fs');
const path = require('path');

const lib = fs.readFileSync(path.join(__dirname, 'colaSzamla.js'), 'utf8').replace(/\nif \(typeof module[^\n]*\n?$/, '\n');
const resz = (tol, ig) => { const i = lib.indexOf(tol); const j = ig ? lib.indexOf(ig, i) : lib.length; return lib.slice(i, j); };
const FEJ = '// Forrás: coca-cola_rendeles – Cola számla-ellenőrző (tesztelt kód, ne itt szerkeszd)\n';

// n8n: „Cola számla-ellenőrzés” workflow → „Összevetés és riport” node
// (a régi, név alapú osszevetBevetelezes itt nem kell)
const osszevetLib = resz('', '// Egy bolt számla-tételei (db-ban) vs. Wildom bevételezés tételei') + resz('const MAX_NAP', '// ---- Visszaigazolás-összefoglaló e-mail');
const osszevetes = FEJ + osszevetLib.replace(/^\/\/ Forrás[^\n]*\n/, '') + `
const text = String($('PDF szöveg kinyerése').first().json.text || '');
const config = $('Árak és üzletek (config) letöltése').first().json;
const valasz = $input.first().json;
if (valasz.errors || !Array.isArray(valasz.data)) {
  throw new Error('Superset lekérdezési hiba: ' + JSON.stringify(valasz.errors || valasz.message || valasz).slice(0, 500));
}
const szamla = parseColaSzamla(text);
const ell = ellenorizSzamla(szamla, config);
const ossz = osszevetSzamlaBevetelezes(szamla, valasz.data, config);
const vsor = $('Visszaigazolások lekérése').all().map(i => i.json).filter(r => r && r.boltkod);
const visszaOssz = vsor.length ? osszevetVisszaigazolas(szamla, vsor, config) : null;
const r = keszitRiport(szamla, ell, ossz, visszaOssz);
const utalhato = r.itelet === 'elteres' ? 'NEM' : 'IGEN';
return [{ json: { szamlaszam: szamla.szamlaszam, itelet: r.itelet, utalhato, targy: r.targy + ' – utalható: ' + utalhato, html: r.html, hibak: r.hibak, jelzesek: r.jelzesek, boltok: ossz.boltok.length, visszaigazolas_elteresek: visszaOssz ? visszaOssz.length : null } }];`;

// n8n: „Cola visszaigazolás – tárolás” workflow → „Sorok egységesítése” node
const visszaigazolasSorok = '// Forrás: coca-cola_rendeles – Cola számla-ellenőrző (tesztelt kód)\n' + resz('// Excel-dátum:', 'const LOGISZTIKA') + `
const targy = $('Excel kiválasztása').first().json.targy;
const sorok = parseVisszaigazolas($input.all().map(i => i.json));
if (!sorok.length) throw new Error('Az Excelben nem találhatók visszaigazolás-sorok (Sold-to Party / Material oszlop).');
return sorok.map(s => ({ json: { kulcs: s.rendeles + '|' + s.cikkszam, ...s, level_targy: targy } }));`;

// n8n: „Cola visszaigazolás – tárolás” workflow → „Összefoglaló levél” node
// (a config a „Árak és üzletek (config) letöltése”, a kiküldött rendelés a „Rendelések lekérése” node-ból jön)
const osszefoglalo = '// Forrás: coca-cola_rendeles – Cola számla-ellenőrző (tesztelt kód)\n' + resz('// Régi Cola-cikkszám', 'function ellenorizSzamla') +
  resz("const LOGISZTIKA = '32501595';", '// Számla ↔ visszaigazolás') +
  resz('// ---- Visszaigazolás-összefoglaló e-mail') + `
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
  nincs_visszaigazolva: uzletOssz ? uzletOssz.hianyzik : null, nem_rendelt: uzletOssz ? uzletOssz.nem_rendelt : null } }];`;

// n8n: „Cola rendelés – tárolás” workflow → „Rendelés kiolvasása” node
// (a hétfői PizzaMe_megrendelo levél – BCC bansagi.otto@ – Excel-csatolmánya, fejléc nélkül beolvasva)
const rendelesKiolvasasa = '// Forrás: coca-cola_rendeles – Cola számla-ellenőrző (tesztelt kód)\n' + resz('// Régi Cola-cikkszám', 'function ellenorizSzamla') +
  resz('// ---- Kiküldött rendelés', '// Melyik üzlet rendelt') + `
const level = $('Rendelés Excel kiválasztása').first().json;
const config = $('Árak és üzletek (config) letöltése').first().json;
const nev = rendelesNevTargybol(level.targy) || rendelesNevTargybol(level.fajl);
if (!nev) throw new Error('A tárgyból / fájlnévből nem olvasható ki a rendelés neve (PizzaMe_megrendelo_ÉÉÉÉHHNN): ' + level.targy + ' / ' + level.fajl);
const r = parseRendeles($('Rendelés Excel beolvasása').all().map(i => i.json), config);
if (!r || !r.uzletek.length) throw new Error('A rendelés-Excelben nem található a Cikkszám-fejléc vagy a boltkód-sor: ' + level.fajl);
return r.uzletek.map(u => ({ json: { kulcs: nev + '|' + u.boltkod, rendeles_nev: nev, level_datum: level.datum, boltkod: u.boltkod,
  uzlet_nev: u.nev, osszeg: u.osszeg, tetelek: u.tetelek, rendelt: u.rendelt, osszeg_forras: r.osszeg_forras,
  figyelmeztetes: r.figyelmeztetesek.join(' '), fajl: level.fajl } }));`;

fs.mkdirSync(path.join(__dirname, 'dist'), { recursive: true });
fs.writeFileSync(path.join(__dirname, 'dist/visszaigazolas-osszefoglalo-level.js'), osszefoglalo);
fs.writeFileSync(path.join(__dirname, 'dist/osszevetes-es-riport.js'), osszevetes);
fs.writeFileSync(path.join(__dirname, 'dist/visszaigazolas-sorok-egysegesitese.js'), visszaigazolasSorok);
fs.writeFileSync(path.join(__dirname, 'dist/rendeles-kiolvasasa.js'), rendelesKiolvasasa);
console.log('kész: dist/osszevetes-es-riport.js, dist/visszaigazolas-sorok-egysegesitese.js, dist/visszaigazolas-osszefoglalo-level.js, dist/rendeles-kiolvasasa.js');
