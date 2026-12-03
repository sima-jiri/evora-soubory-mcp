# Evora Soubory MCP

Vzdálený MCP server, který Claudovi zpřístupňuje **povolené složky na firemním serveru** Evora CZ
(sdílení `\\evoraserver.evora.local\Evora CZ`, na počítačích disk V:). Čtení: výpis složek, přehled projektu
s počty souborů a prázdnými složkami, hledání podle názvu, čtení PDF/Word/Excel/textu a jednorázový odkaz ke stažení.
Verze 2 přidává zápis (vždy náhled + potvrzení): nová složka, projekt ze šablony, nahrání souboru z M365 (příloha e-mailu,
SharePoint/OneDrive) nebo z chatu, přesun/přejmenování a smazání do koše `_Koš`. Nic se nepřepisuje ani trvale nemaže.

```
Claude ──HTTPS/OAuth (Entra)──▶ Vercel (Next.js, /api/mcp)
           ──HTTPS + CF Access servisní token + X-Soubory-Klic──▶ Cloudflare Tunnel
           ──▶ EVORASERVER: služba „soubory“ (PowerShell, jen localhost, port 461–479) ──▶ povolené složky sdílení Evora CZ
```

- Základ (OAuth 2.1 server s identitou z Microsoft Entra ID, `ALLOWED_USERS`/`WRITE_USERS`, audit, rate limit) je převzatý z `sima-jiri/evora-teamup-mcp`. Služba na serveru vychází ze služby příloh v `sima-jiri/evora-pohoda-mcp` a jede přes stejný tunel a Cloudflare Access.
- **Dvě nezávislé vrstvy kontroly cest:** konektor (`lib/soubory/cesta.ts`) i služba (`Over-Cestu`) odmítnou `..`, disk, UNC, alternativní datové proudy, rezervované názvy Windows a cestu přes junction nebo symlink. Na server jde jen id kořene a relativní cesta; absolutní cestu zná jen služba.
- **Allowlist kořenů:** `lib/soubory/koreny.ts` (konektor) a `nastaveni.json` (služba). Co v nich není, konektor nevidí.
- Služba čte přes `GET`, zapisuje jen `POST` na `slozka`, `nahrat`, `presun`, `kos`. Přepis ani trvalé mazání neumí.

## Nástroje

| Nástroj | Co dělá |
|---|---|
| `ping`, `whoami` | diagnostika; whoami ukáže účet, počet viditelných složek a právo zápisu |
| `soubory_stav` | odpovídá služba na serveru? verze, existují všechny povolené složky? |
| `soubory_slozky` | povolené složky, k čemu jsou a jaké má uživatel právo |
| `soubory_vypis` | obsah jedné složky (podsložky, soubory s velikostí a datem), nejnovější první, stránkování |
| `soubory_prehled` | strom projektu do hloubky 1–4: počet souborů v každé větvi, velikost, poslední změna, seznam prázdných složek |
| `soubory_hledat` | hledání podle názvu (všechna slova, bez ohledu na diakritiku a velikost písmen) v jedné nebo všech složkách, max. 50 výsledků |
| `soubory_precist` | text z PDF, DOCX, XLSX a textových souborů, obrázky jako obrázek; naskenované PDF jako obrázky stránek (5 na volání), do 15 MB |
| `soubory_odkaz` | jednorázový odkaz `/api/soubor/{lístek}` na 15 minut; PDF a obrázky se otevřou, ostatní se stáhne |

| `soubory_najdi_projekt` | projekt podle čísla v jakémkoli tvaru (ECZ-26-110, PRO-14-192, 14192) nebo jména a obce, v Obchodu, Realizaci i Servisu |
| `soubory_najdi_dokument` | smlouva/SoD, nabídka, objednávka, faktura, protokol, výkres, TZ v projektu; u podepsané ověří skeny a ukáže stránky |
| `soubory_co_je_noveho` | nejnovější soubory za N dní po projektech (noční index + změny od něj) |
| `soubory_kontrola_projektu` | prázdné složky, volné soubory, vnořená šablona, staré vzory, chybějící smlouva |
| `soubory_pripravit_slozku` | nová složka (i s chybějícími nadřazenými) |
| `soubory_pripravit_projekt` | nový projekt ve `100-Obchod\<rok>` se šablonou podsložek |
| `soubory_pripravit_nahrani` | nový soubor z přílohy e-mailu nebo SharePointu/OneDrivu (do 95 MB), malý i z chatu (base64, 3 MB); výpisy RB s kontrolou `Načtené`, ZIP s `.gpc` se rozbalí |
| `soubory_pripravit_presun` | přesun, přejmenování, obnovení z koše; cíl nesmí existovat |
| `soubory_pripravit_smazani` | přesun do `_Koš\<datum čas>\<původní cesta>` v téže složce |
| `soubory_potvrdit_zapis`, `soubory_zrusit_zapis` | provedení (po „ano“ v nové zprávě, nejdřív 15 s po náhledu) nebo zrušení lístku |

Cestu jde zadat jako `slozka` + `cesta` (`100-Obchod` + `Novák\01 POPTÁVKA`) nebo jednou cestou, jak ji uživatel vloží:
`V:\100-Obchod\Novák`, `Y:\Evora CZ\100-Obchod\Novák`, `\\evoraserver.evora.local\Evora CZ\100-Obchod\Novák`.

## Povolené složky

| id | Složka | Právo (návrh) |
|---|---|---|
| `ecz-uctarna` | 040-Uctarna | čtení + zápis (výpisy z e-mailu), jen `SOUBORY_OMEZENE_USERS` |
| `ecz-obchod` | 100-Obchod | čtení + zápis, zde se zakládají projekty |
| `ecz-logistika` | 200-Logistika | jen čtení |
| `ecz-sklad` | 210-Sklad | jen čtení |
| `ecz-realizace` | 300-Realizace | čtení + zápis |
| `ecz-servis` | 400-Servis | čtení + zápis |
| `ecz-dodavatele` | 500-Dodavatele | čtení + zápis |
| `ecz-marketing` | 600-Marketing | jen čtení |
| `ecz-studijni` | 800-Studijni Materialy | jen čtení |
| `ecz-verejne` | 900-Verejne | jen čtení |

**Noční index** (`server/soubory/index-souboru.ps1`, úloha *Evora soubory MCP index* ve 2:30): jen cesta, velikost a datum souborů v povolených složkách, uložený na serveru v `C:\EvoraMCP\soubory-sluzba\index`. Hledání a „co je nového“ ho použijí, když není starší než 36 hodin; obsah souborů se neindexuje.

Nová složka = záznam v `lib/soubory/koreny.ts` (nebo `SOUBORY_KORENY`) **a** v `nastaveni.json` na serveru.

## Nasazení

Postup krok za krokem: **[docs/NASTAVENI.md](docs/NASTAVENI.md)**.

### Env proměnné (Vercel, tajné jako Sensitive)

| Proměnná | Obsah |
|---|---|
| `PUBLIC_BASE_URL` | `https://evora-soubory-mcp.vercel.app` |
| `ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID`, `ENTRA_CLIENT_SECRET` | registrace aplikace Evora Soubory MCP (pro nahrání z M365 delegovaná oprávnění Files.Read.All a Mail.Read.Shared se souhlasem správce) |
| `JWT_SIGNING_KEY` | náhodný řetězec ≥ 32 bajtů |
| `TOKEN_ENC_KEY` | 32 bajtů v base64 (`openssl rand -base64 32`) |
| `ALLOWED_USERS` | e-maily oddělené čárkou – kdo smí konektor používat |
| `WRITE_USERS` | e-maily – kdo smí zapisovat (jen do složek se zápisem; do Účtárny jen pokud je i v `SOUBORY_OMEZENE_USERS`) |
| `SOUBORY_READ_ONLY` | zápis je vypnutý, dokud tu není `false` |
| `SOUBORY_OMEZENE_USERS` | e-maily – kdo vidí omezené složky (Účtárna) |
| `SOUBORY_SLUZBA_URL` | `https://soubory.evora-api.app` |
| `SOUBORY_SLUZBA_KLIC` | klíč z instalace služby (`klic.txt`) – *Sensitive* |
| `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET` | servisní token Cloudflare Access (stejný jako u Pohody) – *Sensitive* |
| `SOUBORY_KORENY` | volitelně JSON se seznamem kořenů místo výchozího |
| `KV_REST_API_URL`, `KV_REST_API_TOKEN` | Upstash Redis (doplní Vercel) |
