# Cola számla-ellenőrzés (n8n)

A Coca-Cola HBC heti gyűjtőszámláját automatikusan összeveti
a Wildom bevételezésekkel, a Cola visszaigazolással és a `config/parositas.json` áraival,
és e-mailben megírja, hogy **utalható-e**.

## Hogyan fut

| n8n workflow | Indul | Mit csinál |
|---|---|---|
| **Cola rendelés – tárolás** | a hétfői kimenő `PizzaMe_megrendelo_ÉÉÉÉHHNN` levél BCC-másolata (bansagi.otto@ postafiók), vagy kézi Excel-feltöltés | a rendelés-Excelből üzletenként (boltkód) eltárolja a rendelt összeget a „Cola rendelés” n8n-adattáblába |
| **Cola visszaigazolás – tárolás** | a Cola vevőszolgálat visszaigazoló levele (bansagi.otto@ postafiók), vagy kézi Excel-feltöltés | az Excel sorait eltárolja a „Cola visszaigazolás” n8n-adattáblába; összefoglaló levél a hiányokról, és arról, melyik üzlet rendelt, de nincs visszaigazolva (és fordítva) |
| **Cola számla-ellenőrzés** | Évi (szamlak1@) „Coca-Cola HBC - Számla” levele, vagy kézi PDF-feltöltés | PDF → tételek → Wildom bevételezés (Superset, csak olvas) + visszaigazolás + árak → riport e-mailben |

- A postafiókot csak olvassa: nem töröl, nem mozgat, nem jelöl olvasottnak.
- **BCC kell:** a hétfői rendelés-levelet Gmailből küldöd, ezért a pizzame.hu postafiókban csak akkor van meg, ha BCC-ben a bansagi.otto@pizzame.hu is címzett. Ha kimarad, az összefoglaló ezt írja: „A rendelés nem található, az üzlet-összevetés kimaradt.” (pótolható a „Cola rendelés feltöltése” űrlapon).
- Az árakat minden futáskor a GitHubról (`config/parositas.json`, `main` ág) olvassa, így az árváltozás azonnal érvényes.

## Mit ellenőriz

1. **A számla önmagában:** a tételek összege megegyezik-e az üzletenkénti nettóval, a betétdíj darabszáma × 50 Ft a betétdíjjal, és az üzletek összege a végösszeggel.
2. **Számla ↔ Wildom bevételezés:** a fizetés alapja. Párosít szállítólevélszám szerint, ha ez nem sikerül, akkor üzlet szerint, és összeveti a tételeket darabra és zsugorárra.
   - Ha az olvashatatlan fotó miatt dátum áll a szállítólevélszám helyett, az nem hiba.
   - A valódi számelírást jelzi.
3. **Rendelés ↔ visszaigazolás (a visszaigazolás megérkezésekor):** melyik üzlet rendelt (0 Ft-nál több), de egyetlen sorral sincs a visszaigazolásban, és fordítva. A rendelést a Cola válaszának tárgyában lévő név (`PizzaMe_megrendelo_ÉÉÉÉHHNN`) alapján keresi; ha nincs, a visszaigazolás előtti legutolsó, legfeljebb 7 napos rendelést veszi. Az összeg a csatolmány összegsora, ha van; ha nincs (a kiküldött csatolmányban jelenleg nincs), mennyiség × `ar_ft`.
4. **Számla ↔ visszaigazolás:** tájékoztató. Megmutatja, mi nem jött meg (újra kell rendelni), és miből jött több.
5. **Árak:** a számla zsugorára ↔ `ar_ft`. A 2 Ft/csomag alatti eltérés kerekítésnek számít.

## Fájlok

- `colaSzamla.js` – a teljes logika (kiolvasás, ellenőrzés, riport), Node.js-ben is futtatható.
- `epit-n8n-kod.js` – ebből állítja elő az n8n Code node-ok kódját a `dist/` mappába.
- `dist/osszevetes-es-riport.js` → n8n: „Cola számla-ellenőrzés” / **Összevetés és riport** node.
- `dist/visszaigazolas-sorok-egysegesitese.js` → n8n: „Cola visszaigazolás – tárolás” / **Sorok egységesítése** node.
- `dist/visszaigazolas-osszefoglalo-level.js` → n8n: „Cola visszaigazolás – tárolás” / **Összefoglaló levél** node (a visszaigazolás megérkezésekor e-mail: mit nem igazolt vissza a Cola, mely üzlet maradt ki teljesen). Előtte a **Rendelések lekérése** (adattábla: Cola rendelés) node.
- `dist/rendeles-kiolvasasa.js` → n8n: „Cola rendelés – tárolás” / **Rendelés kiolvasása** node.

**Módosítás menete:** `colaSzamla.js` javítása → tesztek → `node n8n/cola-szamla/epit-n8n-kod.js` → a `dist/` fájl tartalmát bemásolni az n8n megfelelő node-jába.

A tesztek valódi számla-, bevételezés- és visszaigazolás-adatokon futnak, ezért **nincsenek ebben a nyilvános repóban**. A Superset-lekérdezés SQL-je is csak az n8n-ben van.
