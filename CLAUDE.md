# Evora Soubory MCP – kontext pro Claude

Vzdálený MCP server (Next.js 16 na Vercelu, region fra1), který Claudovi zpřístupňuje povolené složky sdílení `Evora CZ` na EVORASERVERu přes malou PowerShell službu za Cloudflare Tunnelem. Základ (OAuth, audit, rate limit) je převzatý z `sima-jiri/evora-teamup-mcp`, služba vychází ze služby příloh v `sima-jiri/evora-pohoda-mcp`.

- Nasazení: [README.md](README.md), [docs/NASTAVENI.md](docs/NASTAVENI.md) · Stav: [STAV.md](STAV.md)

## Kde co je
| Složka | Obsah |
|---|---|
| `app/` | routy: `/api/mcp`, `/api/soubor/[listek]` (jednorázové stažení), `/oauth/*`, `/.well-known/*` |
| `lib/auth` | OAuth server (DCR + CIMD, PKCE), JWT, Entra (jen identita), allowlist a právo zápisu |
| `lib/soubory` | `koreny` (allowlist kořenů, práva, omezené složky), `cesta` (kontrola relativní cesty), `umisteni` (z toho, co řekne uživatel, kořen + cesta; formátování), `client` (služba, CF Access, GET pro čtení, POST jen na 4 zápisové akce), `listky` (odkazy ke stažení), `text` (PDF, DOCX, XLSX, text), `zapis` (lístky, provedení, šablona projektu, kontrola duplicit), `m365` (soubor z přílohy e-mailu nebo SharePointu přes Graph, delegovaně), `hledani` (čísla projektů, druhy dokumentů, kontrola projektu), `sken` (stránky naskenovaného PDF jako PNG) |
| `lib/tools` | `system`, `soubory` (čtení), `analyza` (najdi projekt/dokument, co je nového, kontrola projektu), `zapis` (pripravit_* + potvrdit_zapis); registrace + audit + rate limit v `index.ts` |
| `server/soubory` | služba na EVORASERVERu (`soubory-sluzba.ps1`), `index-souboru.ps1` (noční index: jen cesta, velikost, datum; obsah ne), `instalace.ps1`, `test-sluzby.ps1` (soubory s UTF-8 BOM kvůli PowerShellu 5.1) |
| `tests/` | vitest, služba a Entra jsou mockované |

## Pravidla tohoto projektu
- Před úpravou kódu Next.js čti `AGENTS.md` (Next 16 má jiná API).
- Konektor vidí jen kořeny z `lib/soubory/koreny.ts` a služba jen kořeny z `nastaveni.json`. Na server jde vždy id kořene + relativní cesta, nikdy absolutní cesta. Kontrolu cest (`bezpecnaCesta` v konektoru, `Over-Cestu` ve službě) neoslabovat: obě vrstvy musí zůstat nezávislé.
- Služba poslouchá jen pro localhost (cloudflared), chce klíč `X-Soubory-Klic` a ven je jen přes Cloudflare Tunnel + Access se servisním tokenem. Port služby (461–479, je v nastaveni.json) nikdy nevystavovat do internetu.
- **Zápis (v2, pokyn vlastníka 3. 12. 2026): nová složka, projekt ze šablony, nahrání nového souboru, přesun/přejmenování a smazání.** Vždy dvoukrokově `soubory_pripravit_*` → `soubory_potvrdit_zapis` (`lib/soubory/zapis.ts`: lístek vázaný na uživatele, 15 minut, ne dřív než 15 s po náhledu, výslovné „ano“ v nové zprávě). Kód k opsání Jirka nechce.
- **Přepis je zakázaný všude** (cíl, který existuje, je chyba 409; nahrání přes dočasný `~$mcp-*.part` + `File.Move`). **Trvalé mazání je zakázané:** „smazat“ = přesun do `_Koš\<datum čas>\<původní cesta>` v témže kořeni, odkud jde obnovit přesunem; koš vysypává jen člověk. Služba přijme POST jen na `slozka`, `nahrat`, `presun`, `kos`, jinak jen GET; DELETE ani PUT ne. Neoslabovat.
- Přesun mezi kořeny jen tam, kde má uživatel zápis v obou, a nikdy z/do omezené složky (Účtárna).
- Výpisy RB PDF jdou do `BANKY\RB\VÝPISY PDF\<rok výpisu>` (`SLOZKY_PO_ROCICH`; přímo do `VÝPISY PDF` konektor nenahraje, pokyn Jirky 7. 12. 2026).
- Výpisy RB: `.gpc` do `BANKY\RB\DATOVÉ VÝPISY` se nenahraje, když stejný název už je v `Načtené` (`KONTROLY_DUPLICIT`, pokyn Jirky: podle názvu souboru). `.gpc` chodí v ZIPu: ZIP nahrávaný do `DATOVÉ VÝPISY` se rozbalí a nahrají se jen `.gpc` z něj (`ROZBALIT_ZIP`, `rozbalZip`; každý soubor projde kontrolou existence i `Načtené`, po potvrzení se nahraje jen soubor se stejným otiskem jako v náhledu; limity 50 souborů, 10 MB/soubor, 50 MB celkem).
- Omezené složky (Účtárna) vidí jen `SOUBORY_OMEZENE_USERS`; pro ostatní se chovají jako neexistující. Do Účtárny se v2 smí zapisovat (výpisy z e-mailu, pokyn vlastníka 3. 12. 2026), ale jen kdo je v `SOUBORY_OMEZENE_USERS` i ve `WRITE_USERS`. Odkaz ke stažení ověřuje práva znovu.
- Zapisovat smí jen uživatelé z `WRITE_USERS`; nikoho nepřidávat bez výslovného pokynu vlastníka.
- Odkaz ke stažení zobrazí v prohlížeči jen PDF, běžné obrázky a TXT; cokoli jiného (HTML, SVG, …) vždy jen stáhne. Adresa služby ani klíč se nikdy nevrací ve výstupu.
- Audit nesmí obsahovat cesty, názvy souborů ani obsah, jen uživatele, nástroj, složku (id kořene) a výsledek. Log služby taky.
- Nové projekty se zakládají ve `100-Obchod` se strukturou 01 POPTÁVKA, 02 NABÍDKY, 03 OBJEDNÁVKA, 04 NÁKUP (materiál, služby), 05 PŘEDÁNÍ REALIZACI, 06 FAKTURACE, 07 REKLAMACE -SERVIS (stav 3. 12. 2026; Jirka chce strukturu po zprovoznění čtení optimalizovat – obchodníci dávají vše do jedné složky a prázdné složky se musí proklikávat).
- Výstupy nástrojů stručné (hlasový režim), česky.

## Práce na projektu
```bash
npm install && npx next typegen && npm test
npx tsc --noEmit
```
- Po každé změně: testy → commit → push. Autor commitů musí být `sima@evora.cz` (jinak Vercel nasazení zablokuje).
- Na konci relace aktualizovat `STAV.md`.
