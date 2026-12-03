# Nastavení a první spuštění

Postup má pět kroků (čtení) a krok 6 pro zapnutí zápisu, celkem asi 30 minut. Kroky 1 a 2 jsou na EVORASERVERu a v Cloudflare, stejně jako u služby příloh Pohody.

## Krok 1 – Služba na EVORASERVERu

1. Na EVORASERVERu vytvoř složku `C:\Instalace\soubory-sluzba` (je jen dočasná).
2. Ulož do ní tři soubory z repa, složka `server/soubory`:
   - `soubory-sluzba.ps1` (služba),
   - `instalace.ps1` (instalace),
   - `test-sluzby.ps1` (test).
3. U každého souboru: pravé tlačítko → **Vlastnosti** → pokud je dole **Odblokovat**, zaškrtni a OK.
4. **Start** → `PowerShell` → pravým tlačítkem **Windows PowerShell** → **Spustit jako správce** a zadej:
   ```powershell
   cd C:\Instalace\soubory-sluzba
   powershell -ExecutionPolicy Bypass -File .\instalace.ps1
   ```
5. Skript projde šest kroků:
   1. vybere první volný port z 461 až 479 (při opakované instalaci ponechá ten z nastavení),
   2. najde sdílení **Evora CZ** a ověří všech 10 povolených složek (u každé `OK`, nebo žlutě `CHYBÍ`),
   3. zkopíruje službu do `C:\EvoraMCP\soubory-sluzba` a vytvoří `nastaveni.json`,
   4. vytvoří klíč,
   5. založí úlohu **Evora soubory MCP** v Plánovači úloh (účet SYSTEM, při startu a hlídání každých 5 minut),
   6. spustí test, který jen čte.
6. Konec výpisu má být **„Výsledek: všech 18 testů OK.“** Když je něco červeně, pošli Claudovi screenshot.
7. Pod tím je **NOVÝ KLÍČ SLUŽBY**. Ulož ho do správce hesel jako „Soubory služba“. Do chatu ho nepiš.

> Když u kroku 2 něco hlásí **CHYBÍ**, podívej se na V:, jak se složka přesně jmenuje, oprav ji v `C:\EvoraMCP\soubory-sluzba\nastaveni.json` a řekni Claudovi, ať upraví i konektor.

## Krok 2 – Cloudflare Tunnel

1. https://one.dash.cloudflare.com → **Networks → Tunnels** → tunel **pohoda** (běží na EVORASERVERu) → **Configure**.
2. **Public Hostname** → **Add a public hostname**:

   | Pole | Hodnota |
   |---|---|
   | Subdomain | `soubory` |
   | Domain | `evora-api.app` |
   | Path | prázdné |
   | Service – Type | `HTTP` |
   | Service – URL | `localhost:PORT` – port vypíše instalace na konci (první volný z 461 až 479) |

3. **Save hostname.**
4. **Kontrola Access:** otevři https://soubory.evora-api.app/zdravi. Musí se ukázat přihlášení nebo chyba Cloudflare Access (403), **ne** odpověď služby. Pokud uvidíš `{"chyba":"Neplatný klíč."}`, adresa není chráněná: záznam v tunelu smaž a dej vědět.

## Krok 3 – Registrace aplikace v Entra ID

1. https://entra.microsoft.com → *Identity → Applications → App registrations → New registration*.
2. Name **Evora Soubory MCP**, *Accounts in this organizational directory only*.
3. Redirect URI (Web): `https://evora-soubory-mcp.vercel.app/oauth/callback` (když Vercel přidělí jinou adresu, oprav ji tady i v `PUBLIC_BASE_URL`).
4. Zkopíruj **Application (client) ID** a **Directory (tenant) ID**; *Certificates & secrets → New client secret* (24 měsíců) → **Value** do správce hesel.
5. *API permissions*: Microsoft Graph delegované **User.Read, openid, profile, email, offline_access** → **Grant admin consent**.

## Krok 4 – Projekt na Vercelu

1. *Add New → Project* → importuj **sima-jiri/evora-soubory-mcp**, project name `evora-soubory-mcp`.
2. *Storage → Marketplace → Upstash (Redis)*, region Frankfurt, připojit k projektu.
3. *Settings → Environment Variables* (Production, tajné jako **Sensitive**), přehled je v [README](../README.md):
   - `PUBLIC_BASE_URL=https://evora-soubory-mcp.vercel.app`
   - `ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID`, `ENTRA_CLIENT_SECRET` z kroku 3
   - `JWT_SIGNING_KEY` (náhodný řetězec, aspoň 32 znaků) a `TOKEN_ENC_KEY` (`openssl rand -base64 32`)
   - `ALLOWED_USERS=sima@evora.cz`, `WRITE_USERS` prázdné
   - `SOUBORY_OMEZENE_USERS=sima@evora.cz` (kdo vidí Účtárnu)
   - `SOUBORY_SLUZBA_URL=https://soubory.evora-api.app`, `SOUBORY_SLUZBA_KLIC` z kroku 1
   - `CF_ACCESS_CLIENT_ID`, `CF_ACCESS_CLIENT_SECRET`: stejný servisní token jako v projektu evora-pohoda-mcp
4. *Deploy*.

## Krok 5 – Připojení v Claude a první test

1. Claude → *Settings → Connectors → Add custom connector* → URL `https://evora-soubory-mcp.vercel.app/api/mcp` → přihlásit účtem Evora.
2. Test:

| # | V Claude | Má dopadnout |
|---|---|---|
| 1 | „Jaký je stav souborového serveru?“ | `soubory_stav`: služba v pořádku, u všech 10 složek `ok` |
| 2 | „Jaké složky na serveru vidíš?“ | 10 složek (Účtárna jen pro `SOUBORY_OMEZENE_USERS`), u všech „jen čtení“ nebo „zápis zatím vypnutý“ |
| 3 | „Co je nového ve 100-Obchod?“ | podsložky a nejnovější soubory s datem |
| 4 | „Udělej přehled projektu …“ | strom s počty souborů a seznamem prázdných složek |
| 5 | „Najdi nabídku pro …“ | soubory s cestou od V:\ |
| 6 | „Přečti mi tu nabídku.“ | text PDF nebo Wordu |
| 7 | „Dej mi odkaz na výkres …“ | odkaz na 15 minut, DWG se stáhne |

## Krok 6 – Zapnutí zápisu (verze 2)

1. **Služba:** na EVORASERVERu nahraj nové `soubory-sluzba.ps1`, `test-sluzby.ps1`, `index-souboru.ps1` a `instalace.ps1` do `C:\Instalace\soubory-sluzba` (Odblokovat) a jako správce spusť znovu `instalace.ps1`. Port, klíč i nastavení zůstanou. Instalace založí i úlohu **Evora soubory MCP index** (každou noc 2:30) a hned ji jednou spustí. Konec výpisu: **všech 18 testů OK** (zápisové testy jen ověří, že služba odmítne neplatný požadavek, nic nevytvoří).
2. **Entra** (aplikace Evora Soubory MCP) → Oprávnění API → Přidat oprávnění → Microsoft Graph → Delegovaná: **Files.Read.All** a **Mail.Read.Shared** → Udělit souhlas správce. Potřeba jen pro nahrávání z e-mailu a SharePointu/OneDrivu.
3. **Vercel** → Environment Variables: `SOUBORY_READ_ONLY=false`, `WRITE_USERS=sima@evora.cz` (kdo smí zapisovat) → Redeploy.
4. **Claude:** v Nastavení → Konektory u Evora Soubory odpojit a znovu připojit (nové nástroje a oprávnění).
5. **Test:** „Založ složku Test MCP v 300-Realizace“ → náhled → „ano“ → „Smaž složku Test MCP“ → náhled → „ano“ → složka je v `300-Realizace\_Koš\…`.

Koš `_Koš` v každé složce vysypává jen člověk ručně (trvale smazat ve Windows). Obnovit: „Vrať … z koše“ (přesun).

## Správa

- **Zastavit:** Plánovač úloh → **Evora soubory MCP** → Ukončit a Zakázat. Konektor pak hlásí, že služba neodpovídá.
- **Aktualizace:** nové soubory do `C:\Instalace\soubory-sluzba` a znovu `instalace.ps1`. Klíč ani nastavení se nemění.
- **Nový klíč:** smaž `C:\EvoraMCP\soubory-sluzba\klic.txt`, spusť `instalace.ps1`, nový klíč dej do Vercelu a Redeploy.
- **Přidat složku:** doplnit do `nastaveni.json` na serveru (pak restart úlohy) i do `lib/soubory/koreny.ts`.
- **Log:** `C:\EvoraMCP\soubory-sluzba\log\RRRR-MM.log` (čas, operace, složka, výsledek; bez názvů souborů). Kdo co zapsal, je v auditu konektoru (Redis stream `audit`, `zapis:druh`).
- **Vypnout zápis hned:** ve Vercelu `SOUBORY_READ_ONLY=true` → Redeploy (čtení dál funguje).
- **Odebrat přístup:** člověku smazat e-mail z `ALLOWED_USERS` a Redeploy; celému konektoru vypnout úlohu nebo smazat hostname v tunelu.
