# Stav

3. 12. 2026: Verze 1 jen pro čtení je napsaná a otestovaná proti mockované službě (51 testů). Konektor vidí 10 složek sdílení Evora CZ (seznam od Jirky), umí výpis, přehled projektu s počty souborů a prázdnými složkami, hledání podle názvu, čtení PDF/DOCX/XLSX/textu a odkaz ke stažení. Služba pro EVORASERVER (`server/soubory`) je napsaná podle osvědčené služby příloh Pohody, ale ještě neběžela na serveru.

Ještě není nasazeno: instalace služby, hostname `soubory.evora-api.app` v tunelu, registrace v Entra, projekt na Vercelu. Postup je v docs/NASTAVENI.md.

Další krok po zprovoznění čtení: s Jirkou projít strukturu 100-Obchod a optimalizovat šablonu projektu (dnes obchodníci dávají vše do jedné složky a prázdné podsložky se musí proklikávat). Pak verze 2: zakládání projektu ze šablony, nové složky a nahrávání podkladů (i velkých, přímo na server) přes náhled a potvrzení, převzetí příloh z e-mailu a OneDrivu. Účtárna (040-Uctarna) má zápis taky: Jirka tam chce nahrávat výpisy z e-mailu (3. 12. 2026); zapisovat tam smí jen ten, kdo je v `SOUBORY_OMEZENE_USERS` i ve `WRITE_USERS`.

## Zadání v2: výpisy Raiffeisenbank do Účtárny (Jirka 3. 12. 2026)
- Cíl: `040-Uctarna\BANKY\RB`. PDF výpisy do `VÝPISY PDF`, datové výpisy `.gpc` do `DATOVÉ VÝPISY`. Další podsložka `PŘÍKAZY K ÚHRADĚ` se nepoužívá.
- U `.gpc` nejdřív ověřit, že stejný výpis už není v `DATOVÉ VÝPISY\Načtené` (tam Pohoda odkládá načtené výpisy) ani přímo v `DATOVÉ VÝPISY`. Porovnávat podle hlavičky GPC (řádek 074: číslo účtu, pořadové číslo a datum výpisu), ne jen podle názvu souboru. Když už tam je, nenahrávat a říct, kde leží.
- Zdroj: příloha e-mailu ve schránce uživatele (konektor Evora M365), nahrání jen po náhledu a výslovném „ano“, `FileMode.CreateNew`.
