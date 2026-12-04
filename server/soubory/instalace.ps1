<#
  Instalace služby soubory (Evora Soubory MCP) na EVORASERVER. Spusť v PowerShellu Spustit jako správce:
    powershell -ExecutionPolicy Bypass -File .\instalace.ps1
  Skript je opakovatelný: při dalším spuštění aktualizuje službu, klíč ani nastavení nepřepíše.
#>
$ErrorActionPreference = 'Stop'
$Cil = 'C:\EvoraMCP\soubory-sluzba'
$Sdileni = 'Evora CZ'
$Uloha = 'Evora soubory MCP'
# id kořene → složka ve sdílení Evora CZ (seznam od Jirky 3. 12. 2026; musí sedět s lib/soubory/koreny.ts)
$Slozky = [ordered]@{
  'ecz-uctarna'    = '040-Uctarna'
  'ecz-obchod'     = '100-Obchod'
  'ecz-logistika'  = '200-Logistika'
  'ecz-sklad'      = '210-Sklad'
  'ecz-realizace'  = '300-Realizace'
  'ecz-servis'     = '400-Servis'
  'ecz-dodavatele' = '500-Dodavatele'
  'ecz-marketing'  = '600-Marketing'
  'ecz-studijni'   = '800-Studijni Materialy'
  'ecz-verejne'    = '900-Verejne'
}

if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Spusť PowerShell jako správce (pravým tlačítkem → Spustit jako správce).'
}

Write-Host '1/6 Volba portu' -ForegroundColor Cyan
$naseUloha = Get-ScheduledTask -TaskName $Uloha -ErrorAction SilentlyContinue
$nast = Join-Path $Cil 'nastaveni.json'
if (Test-Path $nast) {
  # Opakovaná instalace: port zůstává, jak je v nastavení (tunel na něj už ukazuje).
  $Port = [int](Get-Content -Raw -Encoding UTF8 $nast | ConvertFrom-Json).port
} else {
  $Port = 0
  foreach ($p in 461..479) {
    if (-not (Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue)) { $Port = $p; break }
  }
  if (-not $Port) { throw 'Porty 461 až 479 jsou všechny obsazené. Nic jsem neměnil, napiš Claudovi.' }
}
Write-Host "   Služba bude na portu $Port (ten zadáš v Cloudflare tunelu)." -ForegroundColor Green

Write-Host "2/6 Sdílení $Sdileni a povolené složky" -ForegroundColor Cyan
$share = Get-SmbShare -Name $Sdileni -ErrorAction SilentlyContinue
if (-not $share) { throw "Na tomhle počítači není sdílení $Sdileni. Spouštíš skript na EVORASERVERu?" }
$Koren = $share.Path.TrimEnd('\')
Write-Host "   Sdílení je ve složce $Koren"
$koreny = [ordered]@{}
foreach ($id in $Slozky.Keys) {
  $cesta = Join-Path $Koren $Slozky[$id]
  $koreny[$id] = $cesta
  if (Test-Path -LiteralPath $cesta -PathType Container) { Write-Host "   OK     $($Slozky[$id])" } else { Write-Host "   CHYBÍ  $($Slozky[$id])  (oprav název v nastaveni.json a řekni Claudovi)" -ForegroundColor Yellow }
}

Write-Host '3/6 Kopírování služby' -ForegroundColor Cyan
New-Item -ItemType Directory -Force -Path $Cil | Out-Null
Copy-Item -Force (Join-Path $PSScriptRoot 'soubory-sluzba.ps1') $Cil
Copy-Item -Force (Join-Path $PSScriptRoot 'test-sluzby.ps1') $Cil
Copy-Item -Force (Join-Path $PSScriptRoot 'index-souboru.ps1') $Cil
if (-not (Test-Path $nast)) {
  [ordered]@{ port = $Port; koreny = $koreny } | ConvertTo-Json | Set-Content -Encoding UTF8 $nast
} else {
  Write-Host '   nastaveni.json už existuje, nechávám ho beze změny.'
}
# Nastavení a službu smí měnit jen SYSTEM a správci.
icacls $Cil /inheritance:r /grant:r 'SYSTEM:(OI)(CI)(F)' '*S-1-5-32-544:(OI)(CI)(F)' | Out-Null

Write-Host '4/6 Klíč služby' -ForegroundColor Cyan
$klicSoubor = Join-Path $Cil 'klic.txt'
$novyKlic = $false
if (-not (Test-Path $klicSoubor)) {
  $b = New-Object byte[] 36
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
  $klic = [Convert]::ToBase64String($b).Replace('+', 'A').Replace('/', 'B').TrimEnd('=')
  Set-Content -NoNewline -Encoding ASCII -Path $klicSoubor -Value $klic
  $novyKlic = $true
}
icacls $klicSoubor /inheritance:r /grant:r 'SYSTEM:(R)' '*S-1-5-32-544:(F)' | Out-Null

Write-Host '5/6 Úloha v Plánovači (spuštění při startu a hlídání každých 5 minut)' -ForegroundColor Cyan
$akce = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$Cil\soubory-sluzba.ps1`""
$start = New-ScheduledTaskTrigger -AtStartup
$hlidani = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration (New-TimeSpan -Days 3650)
$nastaveni = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
$ucet = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
if ($naseUloha) { Stop-ScheduledTask -TaskName $Uloha -ErrorAction SilentlyContinue; Unregister-ScheduledTask -TaskName $Uloha -Confirm:$false }
Register-ScheduledTask -TaskName $Uloha -Action $akce -Trigger $start, $hlidani -Settings $nastaveni -Principal $ucet -Description 'Služba pro Evora Soubory MCP: povolené složky sdílení Evora CZ, zápis jen nový soubor, složka, přesun a koš; nic nemaže trvale ani nepřepisuje.' | Out-Null
Start-ScheduledTask -TaskName $Uloha
# Noční index souborů (jen názvy, velikosti a data; obsah se neotevírá). Poprvé se spustí hned.
$UlohaIndex = 'Evora soubory MCP index'
$akceIndex = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$Cil\index-souboru.ps1`""
$noc = New-ScheduledTaskTrigger -Daily -At '02:30'
$nastIndex = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 3) -StartWhenAvailable -Priority 7
$ulohaIndexu = Get-ScheduledTask -TaskName $UlohaIndex -ErrorAction SilentlyContinue
if ($ulohaIndexu -and $ulohaIndexu.State -eq 'Running') {
  # Rozběhnutý index nepřerušovat (jinak by se začínal znovu a server by dlouho odpovídal pomalu).
  Write-Host '   Noční index: úloha právě běží, nechávám ji doběhnout.'
} else {
  if ($ulohaIndexu) { Unregister-ScheduledTask -TaskName $UlohaIndex -Confirm:$false }
  Register-ScheduledTask -TaskName $UlohaIndex -Action $akceIndex -Trigger $noc -Settings $nastIndex -Principal $ucet -Description 'Noční index souborů pro Evora Soubory MCP: jen názvy, velikosti a data v povolených složkách.' | Out-Null
  # Hned spustit jen tehdy, když ještě není čerstvý index (mladší než 36 h); jinak až v noci.
  $cerstvy = @(Get-ChildItem -LiteralPath (Join-Path $Cil 'index') -Filter '*.tsv' -ErrorAction SilentlyContinue | Where-Object { $_.LastWriteTime -gt (Get-Date).AddHours(-36) })
  # Starý formát indexu (bez sloupce pro rychlé hledání) se přestaví hned.
  $format = ''
  $formatSoubor = Join-Path $Cil 'index\format.txt'
  if (Test-Path -LiteralPath $formatSoubor) { $format = (Get-Content -LiteralPath $formatSoubor -Raw).Trim() }
  if ($cerstvy.Count -eq 0 -or $format -ne '2') {
    Start-ScheduledTask -TaskName $UlohaIndex
    Write-Host '   Noční index: úloha Evora soubory MCP index (2:30), první běh právě začal.'
  } else {
    Write-Host '   Noční index: úloha Evora soubory MCP index (2:30), čerstvý index už je, další běh v noci.'
  }
}
Start-Sleep -Seconds 4

Write-Host '6/6 Test' -ForegroundColor Cyan
& (Join-Path $Cil 'test-sluzby.ps1')

if ($novyKlic) {
  Write-Host ''
  Write-Host 'NOVÝ KLÍČ SLUŽBY (ulož do správce hesel a do Vercelu jako SOUBORY_SLUZBA_KLIC, do chatu ho nepiš):' -ForegroundColor Yellow
  Write-Host (Get-Content -Raw $klicSoubor)
}
Write-Host ''
Write-Host "PORT SLUŽBY pro Cloudflare tunel: localhost:$Port" -ForegroundColor Yellow
