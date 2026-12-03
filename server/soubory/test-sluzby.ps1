<#
  Místní test služby soubory (spouštěj na EVORASERVERu jako správce). Nic nevytváří ani nemění: zápisové testy jen ověří, že služba odmítne neplatný požadavek.
#>
$ErrorActionPreference = 'Stop'
$Adresar = Split-Path -Parent $MyInvocation.MyCommand.Path
$n = Get-Content -Raw -Encoding UTF8 (Join-Path $Adresar 'nastaveni.json') | ConvertFrom-Json
$klic = (Get-Content -Raw (Join-Path $Adresar 'klic.txt')).Trim()
$url = "http://127.0.0.1:$($n.port)"
$h = @{ 'X-Soubory-Klic' = $klic }
$ok = 0; $chyb = 0
function Over([string]$nazev, [scriptblock]$test, [int]$cekanyStav) {
  try { $r = & $test; $stav = [int]$r.StatusCode } catch { $stav = [int]$_.Exception.Response.StatusCode }
  if ($stav -eq $cekanyStav) { Write-Host "   OK    $nazev ($stav)"; $script:ok++ } else { Write-Host "   CHYBA $nazev (čekal jsem $cekanyStav, přišlo $stav)" -ForegroundColor Red; $script:chyb++ }
}
function Q([string]$k, [string]$c) { return 'koren=' + [Uri]::EscapeDataString($k) + '&cesta=' + [Uri]::EscapeDataString($c) }
$koren = 'ecz-obchod'
if (-not ($n.koreny.PSObject.Properties.Name -contains $koren)) { $koren = @($n.koreny.PSObject.Properties.Name)[0] }

Over 'zdraví' { Invoke-WebRequest -UseBasicParsing "$url/zdravi" -Headers $h } 200
Over 'bez klíče odmítnuto' { Invoke-WebRequest -UseBasicParsing "$url/zdravi" } 401
Over 'špatný klíč odmítnut' { Invoke-WebRequest -UseBasicParsing "$url/zdravi" -Headers @{ 'X-Soubory-Klic' = ('x' * 48) } } 401
Over 'výpis povolené složky' { Invoke-WebRequest -UseBasicParsing ("$url/vypis?" + (Q $koren '')) -Headers $h } 200
Over 'přehled (strom)' { Invoke-WebRequest -UseBasicParsing ("$url/strom?" + (Q $koren '') + '&hloubka=1') -Headers $h } 200
Over 'hledání' { Invoke-WebRequest -UseBasicParsing ("$url/hledat?" + (Q $koren '') + '&dotaz=pdf&max=3') -Headers $h } 200
Over 'cesta .. odmítnuta' { Invoke-WebRequest -UseBasicParsing ("$url/vypis?" + (Q $koren '..\..')) -Headers $h } 400
Over 'absolutní cesta odmítnuta' { Invoke-WebRequest -UseBasicParsing ("$url/vypis?" + (Q $koren 'C:\Windows')) -Headers $h } 400
Over 'neznámá složka odmítnuta' { Invoke-WebRequest -UseBasicParsing ("$url/vypis?" + (Q 'pohoda' '')) -Headers $h } 403
Over 'neexistující soubor' { Invoke-WebRequest -UseBasicParsing ("$url/soubor?" + (Q $koren 'neexistuje-test-konektoru.pdf')) -Headers $h } 404
Over 'zápis neexistuje' { Invoke-WebRequest -UseBasicParsing -Method Put ("$url/soubor?" + (Q $koren 'x.pdf')) -Headers $h -Body 'x' } 405
Over 'složky projektů' { Invoke-WebRequest -UseBasicParsing ("$url/slozky?" + (Q $koren '') + '&hloubka=1') -Headers $h } 200
Over 'co je nového' { Invoke-WebRequest -UseBasicParsing ("$url/nove?" + (Q $koren '') + '&dni=1&max=3') -Headers $h } 200
Over 'zápis mimo povolené složky odmítnut' { Invoke-WebRequest -UseBasicParsing -Method Post ("$url/slozka?" + (Q 'pohoda' 'x')) -Headers $h } 403
Over 'zápis s .. odmítnut' { Invoke-WebRequest -UseBasicParsing -Method Post ("$url/slozka?" + (Q $koren '..\x')) -Headers $h } 400
Over 'smazání celé složky odmítnuto' { Invoke-WebRequest -UseBasicParsing -Method Post ("$url/kos?" + (Q $koren '')) -Headers $h } 400
Over 'zápis metodou GET odmítnut' { Invoke-WebRequest -UseBasicParsing ("$url/kos?" + (Q $koren 'x.pdf')) -Headers $h } 405
Over 'mazání neexistuje' { Invoke-WebRequest -UseBasicParsing -Method Delete ("$url/soubor?" + (Q $koren 'x.pdf')) -Headers $h } 405
Write-Host ""
if ($chyb) { Write-Host "Výsledek: $ok OK, $chyb CHYB - pošli Claudovi screenshot." -ForegroundColor Red } else { Write-Host "Výsledek: všech $ok testů OK." -ForegroundColor Green }
