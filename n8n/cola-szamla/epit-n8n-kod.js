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
const osszevetLib = resz('', '// Egy bolt számla-tételei (db-ban) vs. Wildom bevételezés tételei') + resz('const MAX_NAP');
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

fs.mkdirSync(path.join(__dirname, 'dist'), { recursive: true });
fs.writeFileSync(path.join(__dirname, 'dist/osszevetes-es-riport.js'), osszevetes);
fs.writeFileSync(path.join(__dirname, 'dist/visszaigazolas-sorok-egysegesitese.js'), visszaigazolasSorok);
console.log('kész: dist/osszevetes-es-riport.js, dist/visszaigazolas-sorok-egysegesitese.js');
