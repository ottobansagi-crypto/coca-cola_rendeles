// Forrás: coca-cola_rendeles – Cola számla-ellenőrző (tesztelt kód)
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


const targy = $('Excel kiválasztása').first().json.targy;
const sorok = parseVisszaigazolas($input.all().map(i => i.json));
if (!sorok.length) throw new Error('Az Excelben nem találhatók visszaigazolás-sorok (Sold-to Party / Material oszlop).');
return sorok.map(s => ({ json: { kulcs: s.rendeles + '|' + s.cikkszam, ...s, level_targy: targy } }));