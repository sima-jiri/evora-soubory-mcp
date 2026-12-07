# Stav

3. 12. 2026: Verze 1 (čtení) běží: služba na EVORASERVERu (port 462, 12/12 testů), hostname `soubory.evora-api.app` za Cloudflare Access, Entra aplikace, Vercel `evora-soubory-mcp.vercel.app`, konektor připojený v Claude.

3. 12. 2026: Verze 2 (zápis) napsaná a otestovaná proti mockované službě (72 testů), na serveru ještě neběží. Jirka chtěl zakládání, přesouvání a mazání (mazání vědomě jako riziko). Řešení: všechno dvoukrokově (náhled → „ano“ → `soubory_potvrdit_zapis`), nic se nepřepisuje, „smazat“ = přesun do `_Koš` v téže složce. Nahrávání z přílohy e-mailu nebo SharePointu přes Graph (do 95 MB), malé soubory base64. Zapnutí: docs/NASTAVENI.md krok 6 (nová služba, Graph oprávnění Files.Read.All + Mail.Read.Shared, `SOUBORY_READ_ONLY=false`, `WRITE_USERS`).

3. 12. 2026: Funkce z analýzy (Jirka: „přidej i příkazy analýzy“, indexování schválil): najdi projekt, najdi dokument (u podepsané ověří skeny), co je nového, kontrola projektu, noční index na serveru, naskenované PDF jako obrázky stránek. 92 testů. Na server nutno nahrát novou službu + index-souboru.ps1 a spustit instalaci.

Další: analýza struktury (Jirka 3. 12.: chytré hledání „najdi projekt X“, „najdi podepsanou smlouvu k projektu X“, návrh optimalizace) – dokument v projektu. Šablona projektu v `SABLONA_PROJEKTU` (`lib/soubory/zapis.ts`) se upraví podle výsledku.

## Zadání v2: výpisy Raiffeisenbank do Účtárny (Jirka 3. 12. 2026)
- Cíl: `040-Uctarna\BANKY\RB`. PDF výpisy do `VÝPISY PDF`, datové výpisy `.gpc` do `DATOVÉ VÝPISY`. Další podsložka `PŘÍKAZY K ÚHRADĚ` se nepoužívá.
- U `.gpc` nejdřív ověřit, že stejný výpis už není v `DATOVÉ VÝPISY\Načtené` (tam Pohoda odkládá načtené výpisy) ani přímo v `DATOVÉ VÝPISY`. Duplicitu poznávat podle názvu souboru (pokyn Jirky, ne podle hlavičky GPC). Když už tam soubor stejného názvu je, nenahrávat a říct, kde leží.
- `.gpc` chodí e-mailem zabalené v ZIPu (Jirka 3. 12.): ZIP poslaný do `DATOVÉ VÝPISY` konektor rozbalí a nahraje jen `.gpc` z archivu, každý s kontrolou výše. Náhled vypíše, co nahraje a co přeskočí.
- Zdroj: příloha e-mailu ve schránce uživatele (konektor Evora M365), nahrání jen po náhledu a výslovném „ano“, `FileMode.CreateNew`.

## 3. 12. 2026 odpoledne – služba 2.2.0 (pomalé hledání a přehled)
- Hlášení: hledání přes celé 100-Obchod a přehled projektu skončily timeoutem, zatímco běžel první index (úloha vracela 267009 = 0x41301, tj. pořád běží).
- Příčiny: služba vyřizuje požadavky po jednom a procházení disku smělo trvat 20 s, takže druhý dotaz ve frontě přetekl 30 s timeout konektoru; strom, složky a soubory index vůbec nepoužívaly; hledání v indexu porovnávalo jen poslední slovo cesty (`Split('')` místo `Split('\')`).
- Oprava: limit procházení 12 s; strom (přehled) se s indexem počítá rovnou z indexu; složky a soubory zkusí disk 6 s a pak přejdou na index (výstup má `index` s časem); hledání v indexu porovnává celý název. `instalace.ps1` nepřeruší běžící index a nespouští ho znovu, když je čerstvý.
- Na serveru je potřeba aktualizace služby (nové `soubory-sluzba.ps1` a `instalace.ps1`, znovu `instalace.ps1`).

## 4. 12. 2026 – služba 2.3.0 (hledání ve velkých složkách)
- Hlášení: hledání ve 100-Obchod pořád padalo na časový limit.
- Příčina: hledání v indexu procházelo každý řádek v PowerShellu a u každého počítalo název bez diakritiky; u 100 000+ řádků to trvá přes 30 s. Navíc výpis složek z indexu dělil cestu chybně (`Split('')`).
- Oprava: index má 5. sloupec s názvem bez diakritiky a hledá se jedním regulárním výrazem nad celým indexem (zlomek sekundy). Výběr větve (`Index-Pod`) taky regulárním výrazem. `soubory_stav` hlásí stav indexu (poslední běh, položky na složku, formát) ze souboru `index\beh.json`.
- Na serveru: nové `soubory-sluzba.ps1`, `index-souboru.ps1`, `instalace.ps1`, znovu `instalace.ps1`; ta pozná starý formát indexu (`index\format.txt`) a hned spustí nový běh. Do jeho konce se hledá po disku (12 s, částečný výsledek).

## 7. 12. 2026 – výpisy PDF po rocích
- PDF výpisy RB se ukládají do `VÝPISY PDF\<rok výpisu>` (existují 2019, 2020, 2025, 2026). Rok = období výpisu, ne dnešek. Nahrání přímo do `VÝPISY PDF` konektor odmítne s návodem. `.gpc` dál přímo do `DATOVÉ VÝPISY` (kvůli kontrole `Načtené`).
