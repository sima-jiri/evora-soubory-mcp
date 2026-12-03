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
