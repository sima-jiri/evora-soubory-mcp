<#
  Služba soubory pro Evora Soubory MCP (EVORASERVER). Verze 2: čtení a bezpečný zápis.

  Odpovídá jen požadavkům z tohoto počítače (cloudflared) - zvenku je dostupná výhradně přes Cloudflare Tunnel
  s Access (servisní token) a navíc vyžaduje sdílený klíč v hlavičce X-Soubory-Klic.

  Pracuje jen v povolených kořenech z nastaveni.json ("koreny": { "ecz-obchod": "D:\...\Evora CZ\100-Obchod", ... }).
  Konektor posílá vždy id kořene a relativní cestu; absolutní cestu nikdy nepřijme.

  Umí:  GET /zdravi                                stav služby a existence kořenů
        GET /vypis?koren&cesta&razeni&od&pocet     podsložky a soubory jedné složky
        GET /strom?koren&cesta&hloubka             strom s počty souborů (i hlouběji) a prázdnými složkami
        GET /hledat?koren&cesta&dotaz&typ&max      hledání podle názvu (všechna slova, bez diakritiky)
        GET /info?koren&cesta                      typ, velikost, datum změny
        GET /soubor?koren&cesta                    obsah souboru
        GET /slozky?koren&cesta&hloubka            jen názvy podsložek do hloubky 1-3 (hledání projektů)
        GET /soubory?koren&cesta&max               všechny soubory a složky pod cestou (kontrola projektu, hledání dokumentu)
        GET /nove?koren&cesta&dni&max              nejnovější soubory (z nočního indexu, jinak procházením)
        Hledání a /nove použijí noční index (index\<koren>.tsv z index-souboru.ps1), když není starší než 36 hodin.
        POST /slozka?koren&cesta                   nová složka (existující = chyba 409)
        POST /nahrat?koren&cesta                   nový soubor z těla požadavku (existující = 409, nikdy nepřepíše)
        POST /presun?koren&cesta&cilKoren&cilCesta přesun nebo přejmenování (cíl nesmí existovat)
        POST /kos?koren&cesta                      smazání = přesun do složky _Koš v témže kořeni (obnovit jde přesunem zpět)
  Neumí: trvalé mazání, přepis, nic mimo povolené kořeny. Metodu DELETE ani PUT nepřijme.

  Log: log\RRRR-MM.log - čas, metoda, akce, kořen, stav, velikost. Bez cest, názvů souborů a obsahu.
#>
$ErrorActionPreference = 'Stop'
$Verze = '2.3.0'
$Adresar = Split-Path -Parent $MyInvocation.MyCommand.Path

$Nastaveni = Get-Content -Raw -Encoding UTF8 (Join-Path $Adresar 'nastaveni.json') | ConvertFrom-Json
$Port = [int]$Nastaveni.port
$Koreny = @{}
foreach ($p in $Nastaveni.koreny.PSObject.Properties) {
  if ($p.Name -notmatch '^[a-z0-9][a-z0-9-]{1,39}$') { throw "Neplatné id kořene: $($p.Name)" }
  $Koreny[$p.Name] = [IO.Path]::GetFullPath(($p.Value -replace '[\\/]+$', ''))
}
$Klic = (Get-Content -Raw -Encoding UTF8 (Join-Path $Adresar 'klic.txt')).Trim()
if ($Klic.Length -lt 32) { throw 'Klíč v klic.txt musí mít aspoň 32 znaků.' }

$MaxPolozek = 20000        # strom a hledání projdou nejvýš tolik položek
$MaxSekund = 12            # ... a nejdéle tolik sekund, pak vrátí, co mají (zkraceno). Služba obsluhuje
                           # požadavky po jednom, dva za sebou se tak vejdou do 30 s timeoutu konektoru.
$SekundPredIndexem = 6     # strom/slozky/soubory: po tolika sekundách na disku přejdou na noční index
$Ignorovat = @('thumbs.db', 'desktop.ini', '.ds_store')
$Kos = '_Koš'              # koš v každém kořeni; konektor nikdy nic nemaže trvale
$MaxNahrani = 100MB        # Cloudflare stejně víc v jednom požadavku nepustí
$Zapisove = @('slozka', 'nahrat', 'presun', 'kos')

$LogDir = Join-Path $Adresar 'log'
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
function Zapis-Log([string]$text) {
  $soubor = Join-Path $LogDir ((Get-Date -Format 'yyyy-MM') + '.log')
  Add-Content -LiteralPath $soubor -Encoding UTF8 -Value ((Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + ' ' + $text)
}

function Stejne([string]$a, [string]$b) {
  # Porovnání v konstantním čase (klíč).
  $x = [Text.Encoding]::UTF8.GetBytes($a); $y = [Text.Encoding]::UTF8.GetBytes($b)
  if ($x.Length -ne $y.Length) { return $false }
  $r = 0
  for ($i = 0; $i -lt $x.Length; $i++) { $r = $r -bor ($x[$i] -bxor $y[$i]) }
  return ($r -eq 0)
}

class ChybaPozadavku : Exception {
  [int]$Stav
  ChybaPozadavku([int]$stav, [string]$zprava) : base($zprava) { $this.Stav = $stav }
}

# Skryté a systémové položky, odkazy (junction, symlink) a dočasné soubory Office se nevypisují ani nepočítají.
function Viditelna($fsi) {
  $a = $fsi.Attributes
  if ($a -band [IO.FileAttributes]::Hidden) { return $false }
  if ($a -band [IO.FileAttributes]::System) { return $false }
  if ($a -band [IO.FileAttributes]::ReparsePoint) { return $false }
  $n = $fsi.Name.ToLowerInvariant()
  if ($Ignorovat -contains $n -or $n.StartsWith('~$')) { return $false }
  return $true
}

# id kořene + relativní cesta → absolutní cesta uvnitř kořene. Odmítne .., disk, UNC, ADS, rezervované názvy
# a cestu přes junction/symlink (tím by šlo z kořene utéct).
function Over-Cestu([string]$koren, [string]$rel) {
  if ([string]::IsNullOrWhiteSpace($koren) -or -not $Koreny.ContainsKey($koren)) { throw [ChybaPozadavku]::new(403, 'Neznámá nebo nepovolená složka.') }
  $base = $Koreny[$koren]
  if ($null -eq $rel) { $rel = '' }
  $rel = $rel.Normalize([Text.NormalizationForm]::FormC)
  if ($rel -match '^[a-zA-Z]:' -or $rel.StartsWith('\\') -or $rel.StartsWith('//')) { throw [ChybaPozadavku]::new(400, 'Neplatná cesta.') }
  $casti = @($rel -split '[\\/]+' | Where-Object { $_ -ne '' })
  foreach ($c in $casti) {
    if ($c -eq '.' -or $c -eq '..' -or $c -match '[<>:"|?*]' -or $c -match '[\x00-\x1f]' -or $c.EndsWith('.') -or $c.EndsWith(' ') -or $c -match '^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$') {
      throw [ChybaPozadavku]::new(400, 'Neplatná cesta.')
    }
  }
  if ($casti.Count -eq 0) { return $base }
  $abs = [IO.Path]::GetFullPath((Join-Path $base ($casti -join '\')))
  if (-not $abs.StartsWith($base + '\', [StringComparison]::OrdinalIgnoreCase)) { throw [ChybaPozadavku]::new(400, 'Cesta mimo povolenou složku.') }
  $cur = $base
  foreach ($c in $casti) {
    $cur = Join-Path $cur $c
    if (Test-Path -LiteralPath $cur) {
      $item = Get-Item -LiteralPath $cur -Force
      if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw [ChybaPozadavku]::new(403, 'Cesta vede přes odkaz, odmítnuto.') }
    }
  }
  return $abs
}

function Slozka([string]$abs) {
  if (-not (Test-Path -LiteralPath $abs -PathType Container)) { throw [ChybaPozadavku]::new(404, 'Složka neexistuje.') }
  return New-Object IO.DirectoryInfo $abs
}

# Relativní cesta uvnitř kořene (z ověřené absolutní cesty).
function Relativni([string]$koren, [string]$abs) { return $abs.Substring($Koreny[$koren].Length).TrimStart('\') }
function Je-Koren([string]$koren, [string]$abs) { return ($abs.TrimEnd('\') -eq $Koreny[$koren]) }
function V-Kosi([string]$koren, [string]$abs) { return ((Relativni $koren $abs).Split('\')[0] -eq $Kos) }
function Nadrazena-Musi-Existovat([string]$abs) {
  $nad = [IO.Path]::GetDirectoryName($abs)
  if (-not (Test-Path -LiteralPath $nad -PathType Container)) { throw [ChybaPozadavku]::new(404, 'Cílová složka neexistuje.') }
}
function Presun([string]$z, [string]$na) {
  if (Test-Path -LiteralPath $na) { throw [ChybaPozadavku]::new(409, 'Cíl už existuje, nic nepřepisuji.') }
  if (Test-Path -LiteralPath $z -PathType Container) {
    if ($na.StartsWith($z.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) { throw [ChybaPozadavku]::new(400, 'Složku nejde přesunout do ní samotné.') }
    if ([IO.Path]::GetPathRoot($z) -ne [IO.Path]::GetPathRoot($na)) { throw [ChybaPozadavku]::new(400, 'Složku nejde přesunout na jiný disk.') }
    [IO.Directory]::Move($z, $na)
  } else {
    [IO.File]::Move($z, $na)
  }
}

function Bez-Diakritiky([string]$s) {
  $d = $s.Normalize([Text.NormalizationForm]::FormD)
  $sb = New-Object Text.StringBuilder
  foreach ($ch in $d.ToCharArray()) {
    if ([Globalization.CharUnicodeInfo]::GetUnicodeCategory($ch) -ne [Globalization.UnicodeCategory]::NonSpacingMark) { [void]$sb.Append($ch) }
  }
  return $sb.ToString().ToLowerInvariant()
}

# Parametr z URL vždy jako UTF-8 (QueryString HttpListeneru by bez charsetu použil kódovou stránku systému).
function Parametr($req, [string]$jmeno) {
  foreach ($par in $req.Url.Query.TrimStart('?').Split('&')) {
    $kv = $par.Split('=', 2)
    if ($kv.Count -eq 2 -and $kv[0] -eq $jmeno) { return [Uri]::UnescapeDataString($kv[1].Replace('+', ' ')) }
  }
  return $null
}
function Cislo($req, [string]$jmeno, [int]$vychozi, [int]$min, [int]$max) {
  $v = Parametr $req $jmeno
  $n = 0
  if (-not $v -or -not [int]::TryParse($v, [ref]$n)) { return $vychozi }
  return [Math]::Min($max, [Math]::Max($min, $n))
}

function Odpovez($ctx, [int]$stav, $objekt) {
  $json = ConvertTo-Json -InputObject $objekt -Depth 30 -Compress
  $b = [Text.Encoding]::UTF8.GetBytes($json)
  $ctx.Response.StatusCode = $stav
  $ctx.Response.ContentType = 'application/json; charset=utf-8'
  $ctx.Response.ContentLength64 = $b.Length
  $ctx.Response.OutputStream.Write($b, 0, $b.Length)
}

function Datum($fsi) { return $fsi.LastWriteTime.ToString('s') }

# Strom: počty souborů a velikost celé větve; uzly jen do zvolené hloubky.
$script:Prosleo = 0; $script:Konec = [DateTime]::MinValue; $script:Zkraceno = $false
function Uzel([IO.DirectoryInfo]$dir, [int]$hloubka) {
  $u = [ordered]@{ nazev = $dir.Name; souboru = 0; souboruCelkem = 0; velikostCelkem = [int64]0 }
  $posledni = $null
  $deti = New-Object Collections.ArrayList
  $hlubsich = 0
  try { $polozky = @($dir.EnumerateFileSystemInfos()) } catch { $u.nepristupna = $true; return $u }
  foreach ($f in $polozky) {
    if (-not (Viditelna $f)) { continue }
    $script:Prosleo++
    if ($script:Prosleo -gt $MaxPolozek -or [DateTime]::UtcNow -gt $script:Konec) { $script:Zkraceno = $true; break }
    if ($f -is [IO.DirectoryInfo]) {
      $d = Uzel $f ($hloubka - 1)
      $u.souboruCelkem += $d.souboruCelkem
      $u.velikostCelkem += $d.velikostCelkem
      if ($d.Contains('posledniZmena') -and ($null -eq $posledni -or $d.posledniZmena -gt $posledni)) { $posledni = $d.posledniZmena }
      if ($hloubka -gt 0) { [void]$deti.Add($d) } else { $hlubsich++ }
    } else {
      $u.souboru++; $u.souboruCelkem++; $u.velikostCelkem += $f.Length
      $dt = Datum $f
      if ($null -eq $posledni -or $dt -gt $posledni) { $posledni = $dt }
    }
  }
  if ($posledni) { $u.posledniZmena = $posledni }
  if ($hloubka -gt 0 -and $deti.Count) { $u.slozky = @($deti | Sort-Object { $_.nazev }) }
  if ($hlubsich) { $u.dalsiSlozek = $hlubsich }
  return $u
}

# Noční index (index-souboru.ps1): řádky typ<TAB>velikost<TAB>ticks změny<TAB>relativní cesta. Jen na tomto serveru.
$IndexDir = Join-Path $Adresar 'index'
$script:IndexCache = @{}
function Index-Radky([string]$koren) {
  $f = Join-Path $IndexDir ($koren + '.tsv')
  if (-not (Test-Path -LiteralPath $f)) { return $null }
  $fi = Get-Item -LiteralPath $f
  if ($fi.LastWriteTimeUtc -lt [DateTime]::UtcNow.AddHours(-36)) { return $null }
  $c = $script:IndexCache[$koren]
  if ($c -and $c.cas -eq $fi.LastWriteTimeUtc) { return $c }
  $radky = [IO.File]::ReadAllLines($f, [Text.Encoding]::UTF8)
  # norm = index má 5. sloupec (název bez diakritiky); jen takový jde prohledat rychle.
  $c = @{ cas = $fi.LastWriteTimeUtc; radky = $radky; norm = ($radky.Count -gt 0 -and $radky[0].Split("`t").Count -ge 5) }
  $script:IndexCache[$koren] = $c
  return $c
}
# Z indexu jen položky pod cestou $rel (bez ní samotné); vrací pole @(typ, velikost, ticks, relativni k $rel).
function Index-Pod($c, [string]$rel) {
  $pref = ''
  if ($rel) { $pref = $rel.TrimEnd('\') + '\' }
  $out = New-Object Collections.ArrayList
  # Předvýběr jedním regulárním výrazem (rychlý), po řádcích se pak prochází jen větev pod $rel.
  $zdroj = $c.radky
  if ($pref) { $zdroj = $c.radky -match ('^[^\t]*\t[^\t]*\t[^\t]*\t' + [regex]::Escape($pref)) }
  foreach ($r in $zdroj) {
    $p = $r.Split("`t", 5)
    if ($p.Count -lt 4) { continue }
    if ($pref -and -not $p[3].StartsWith($pref, [StringComparison]::OrdinalIgnoreCase)) { continue }
    [void]$out.Add(@($p[0], [int64]$p[1], [int64]$p[2], $p[3].Substring($pref.Length)))
  }
  # Čárka: vrátit seznam jako celek (jinak by PowerShell jednoprvkový seznam rozbalil).
  return ,$out
}
function Rel-Cesta([string]$koren, [string]$rel) {
  if (-not $rel) { return '' }
  return Relativni $koren (Over-Cestu $koren $rel)
}
# Strom z indexu: stejný tvar jako Uzel (počty a velikost celé větve, uzly do zvolené hloubky).
function Uzel-Ix($uzly, [string]$k) {
  $u = $uzly[$k]
  if ($null -eq $u) {
    $u = [ordered]@{ nazev = $k.Split('\')[-1]; souboru = 0; souboruCelkem = 0; velikostCelkem = [int64]0; _t = [int64]0 }
    $uzly[$k] = $u
  }
  return $u
}
function Sloz-Ix($uzly, $deti, $hlubsi, [string]$k) {
  $u = $uzly[$k]
  if ($u._t -gt 0) { $u.posledniZmena = ([DateTime]::new($u._t)).ToString('s') }
  $u.Remove('_t')
  if ($deti.ContainsKey($k)) { $u.slozky = @($deti[$k] | Sort-Object | ForEach-Object { Sloz-Ix $uzly $deti $hlubsi $_ }) }
  if ($hlubsi.ContainsKey($k)) { $u.dalsiSlozek = $hlubsi[$k] }
  return $u
}
function Strom-Z-Indexu($radky, [string]$nazev, [int]$hloubka) {
  $uzly = @{}; $deti = @{}; $hlubsi = @{}
  $k0 = Uzel-Ix $uzly ''
  $k0.nazev = $nazev
  foreach ($p in $radky) {
    $casti = $p[3].Split('\')
    if ($p[0] -eq 'd') {
      $h = $casti.Count
      $rodic = [string]::Join('\', $casti, 0, $h - 1)
      if ($h -le $hloubka) {
        [void](Uzel-Ix $uzly $p[3])
        if (-not $deti.ContainsKey($rodic)) { $deti[$rodic] = New-Object Collections.ArrayList }
        [void]$deti[$rodic].Add($p[3])
      } elseif ($h -eq $hloubka + 1) { $hlubsi[$rodic] = 1 + [int]$hlubsi[$rodic] }
      continue
    }
    $hRod = $casti.Count - 1
    $do = [Math]::Min($hRod, $hloubka)
    for ($i = 0; $i -le $do; $i++) {
      $u = Uzel-Ix $uzly ([string]::Join('\', $casti, 0, $i))
      $u.souboruCelkem++
      $u.velikostCelkem += $p[1]
      if ($p[2] -gt $u._t) { $u._t = $p[2] }
      if ($i -eq $hRod) { $u.souboru++ }
    }
  }
  return (Sloz-Ix $uzly $deti $hlubsi '')
}

# Procházení do šířky s limity: zavolá $akce pro každou viditelnou položku ($f, relativní cesta od $start).
function Projdi([IO.DirectoryInfo]$start, [scriptblock]$akce, [int]$maxHloubka = 12, [int]$sekund = $MaxSekund) {
  $konec = [DateTime]::UtcNow.AddSeconds($sekund)
  $fronta = New-Object Collections.Queue
  $fronta.Enqueue(@($start, 0))
  $pocet = 0
  while ($fronta.Count -gt 0) {
    $d = $fronta.Dequeue()
    try { $polozky = @($d[0].EnumerateFileSystemInfos()) } catch { continue }
    foreach ($f in $polozky) {
      if (-not (Viditelna $f)) { continue }
      $pocet++
      if ($pocet -gt $MaxPolozek -or [DateTime]::UtcNow -gt $konec) { return $true }
      $jeSlozka = $f -is [IO.DirectoryInfo]
      if ($jeSlozka -and $d[1] + 1 -lt $maxHloubka) { $fronta.Enqueue(@($f, ($d[1] + 1))) }
      $r = & $akce $f $f.FullName.Substring($start.FullName.TrimEnd('\').Length).TrimStart('\') ($d[1] + 1)
      if ($r -eq 'stop') { return $true }
    }
  }
  return $false
}

function Obsluz($ctx) {
  $req = $ctx.Request
  # Jen z tohoto počítače (cloudflared). Z místní sítě ani odjinud ne.
  if (-not [Net.IPAddress]::IsLoopback($req.RemoteEndPoint.Address)) { throw [ChybaPozadavku]::new(403, 'Jen místní přístup.') }
  $klicPozadavku = $req.Headers['X-Soubory-Klic']
  if (-not $klicPozadavku -or -not (Stejne $klicPozadavku $Klic)) { throw [ChybaPozadavku]::new(401, 'Neplatný klíč.') }
  $akce = $req.Url.AbsolutePath.Trim('/').ToLowerInvariant()
  $metoda = $req.HttpMethod.ToUpperInvariant()
  if ($Zapisove -contains $akce) {
    if ($metoda -ne 'POST') { throw [ChybaPozadavku]::new(405, 'Zápis jen metodou POST.') }
  } elseif ($metoda -ne 'GET') {
    throw [ChybaPozadavku]::new(405, 'Metoda není povolená. Trvalé mazání ani přepis služba neumí.')
  }
  $koren = Parametr $req 'koren'
  $rel = Parametr $req 'cesta'

  switch ($akce) {
    'zdravi' {
      $k = @($Koreny.Keys | Sort-Object | ForEach-Object {
        $o = [ordered]@{ id = $_; existuje = (Test-Path -LiteralPath $Koreny[$_] -PathType Container) }
        $f = Join-Path $IndexDir ($_ + '.tsv')
        if (Test-Path -LiteralPath $f) { $fi = Get-Item -LiteralPath $f; $o.index = $fi.LastWriteTime.ToString('s'); $o.indexBajtu = $fi.Length }
        $o
      })
      $o = [ordered]@{ ok = $true; verze = $Verze; koreny = $k }
      $bf = Join-Path $IndexDir 'beh.json'
      if (Test-Path -LiteralPath $bf) { try { $o.indexBeh = (Get-Content -LiteralPath $bf -Raw -Encoding UTF8 | ConvertFrom-Json) } catch {} }
      $ff = Join-Path $IndexDir 'format.txt'
      $o.indexFormat = $(if (Test-Path -LiteralPath $ff) { (Get-Content -LiteralPath $ff -Raw).Trim() } else { '1' })
      Odpovez $ctx 200 $o
      return 0
    }
    'vypis' {
      $dir = Slozka (Over-Cestu $koren $rel)
      try { $vse = @($dir.EnumerateFileSystemInfos() | Where-Object { Viditelna $_ }) } catch { throw [ChybaPozadavku]::new(403, 'Do složky nemá služba přístup.') }
      $slozky = @($vse | Where-Object { $_ -is [IO.DirectoryInfo] })
      $soubory = @($vse | Where-Object { $_ -isnot [IO.DirectoryInfo] })
      if ((Parametr $req 'razeni') -eq 'nazev') {
        $slozky = @($slozky | Sort-Object Name); $soubory = @($soubory | Sort-Object Name)
      } else {
        $slozky = @($slozky | Sort-Object Name); $soubory = @($soubory | Sort-Object LastWriteTime -Descending)
      }
      $od = Cislo $req 'od' 0 0 1000000
      $pocet = Cislo $req 'pocet' 100 1 500
      $polozky = @($slozky) + @($soubory)
      $stranka = @($polozky | Select-Object -Skip $od -First $pocet)
      $out = [ordered]@{
        slozky  = @($stranka | Where-Object { $_ -is [IO.DirectoryInfo] } | ForEach-Object { [ordered]@{ nazev = $_.Name; zmeneno = (Datum $_) } })
        soubory = @($stranka | Where-Object { $_ -isnot [IO.DirectoryInfo] } | ForEach-Object { [ordered]@{ nazev = $_.Name; velikost = $_.Length; zmeneno = (Datum $_) } })
        celkem  = $polozky.Count
      }
      if ($od + $pocet -lt $polozky.Count) { $out.dalsi = $od + $pocet }
      Odpovez $ctx 200 $out
      return 0
    }
    'strom' {
      $dir = Slozka (Over-Cestu $koren $rel)
      $hl = Cislo $req 'hloubka' 2 1 4
      $ix = Index-Radky $koren
      # S indexem bez čekání na disk (přehled velkých složek by jinak trval desítky sekund).
      if ($ix) {
        $out = [ordered]@{ koren = (Strom-Z-Indexu (Index-Pod $ix (Rel-Cesta $koren $rel)) $dir.Name $hl); index = $ix.cas.ToLocalTime().ToString('s') }
        Odpovez $ctx 200 $out
        return 0
      }
      $script:Prosleo = 0; $script:Zkraceno = $false; $script:Konec = [DateTime]::UtcNow.AddSeconds($MaxSekund)
      $u = Uzel $dir $hl
      $out = [ordered]@{ koren = $u }
      if ($script:Zkraceno) { $out.zkraceno = $true }
      Odpovez $ctx 200 $out
      return 0
    }
    'hledat' {
      $start = Over-Cestu $koren $rel
      $dir = Slozka $start
      $dotaz = Parametr $req 'dotaz'
      if (-not $dotaz -or $dotaz.Trim().Length -lt 2) { throw [ChybaPozadavku]::new(400, 'Dotaz musí mít aspoň 2 znaky.') }
      $slova = @((Bez-Diakritiky $dotaz).Split(' ', [StringSplitOptions]::RemoveEmptyEntries))
      $typ = Parametr $req 'typ'
      $max = Cislo $req 'max' 50 1 200
      $ix = Index-Radky $koren
      if ($ix -and $ix.norm) {
        # Celé hledání jedním regulárním výrazem nad řádky indexu: typ, větev pod $rel a všechna slova
        # v názvu bez diakritiky (5. sloupec). Procházet 100 000 řádků po jednom v PowerShellu trvalo přes 30 s.
        $pref = Rel-Cesta $koren $rel
        if ($pref) { $pref = $pref.TrimEnd('\') + '\' }
        $typRx = '[df]'
        if ($typ -eq 'soubor') { $typRx = 'f' } elseif ($typ -eq 'slozka') { $typRx = 'd' }
        $zaklad = '\t[^\t]*\t[^\t]*\t' + [regex]::Escape($pref) + '[^\t]*\t'
        $rx = '^' + $typRx + $zaklad
        foreach ($s in $slova) { $rx += '(?=[^\t]*' + [regex]::Escape($s) + ')' }
        $shody = @($ix.radky -match $rx)
        $prohledano = $ix.radky.Count
        if ($pref) { $prohledano = @($ix.radky -match ('^[df]' + $zaklad)).Count }
        $vysledky = New-Object Collections.ArrayList
        foreach ($radek in ($shody | Select-Object -First $max)) {
          $p = $radek.Split("`t", 5)
          $r = [ordered]@{ cesta = $p[3].Substring($pref.Length); typ = $(if ($p[0] -eq 'd') { 'slozka' } else { 'soubor' }); zmeneno = ([DateTime]::new([int64]$p[2]).ToString('s')) }
          if ($p[0] -ne 'd') { $r.velikost = [int64]$p[1] }
          [void]$vysledky.Add($r)
        }
        $zkraceno = $shody.Count -gt $max
        $out = [ordered]@{ vysledky = @($vysledky); prohledano = $prohledano; index = $ix.cas.ToLocalTime().ToString('s') }
        if ($zkraceno) { $out.zkraceno = $true }
        Odpovez $ctx 200 $out
        return 0
      }
      $konec = [DateTime]::UtcNow.AddSeconds($MaxSekund)
      $vysledky = New-Object Collections.ArrayList
      $fronta = New-Object Collections.Queue
      $fronta.Enqueue(@($dir, 0))
      $prohledano = 0; $zkraceno = $false
      while ($fronta.Count -gt 0) {
        $dalsi = $fronta.Dequeue(); $d = $dalsi[0]; $hl = $dalsi[1]
        try { $polozky = @($d.EnumerateFileSystemInfos()) } catch { continue }
        foreach ($f in $polozky) {
          if (-not (Viditelna $f)) { continue }
          $prohledano++
          if ($prohledano -gt $MaxPolozek -or [DateTime]::UtcNow -gt $konec) { $zkraceno = $true; break }
          $jeSlozka = $f -is [IO.DirectoryInfo]
          if ($jeSlozka -and $hl -lt 12) { $fronta.Enqueue(@($f, ($hl + 1))) }
          if ($typ -eq 'soubor' -and $jeSlozka) { continue }
          if ($typ -eq 'slozka' -and -not $jeSlozka) { continue }
          $n = Bez-Diakritiky $f.Name
          $shoda = $true
          foreach ($s in $slova) { if (-not $n.Contains($s)) { $shoda = $false; break } }
          if ($shoda) {
            $r = [ordered]@{ cesta = $f.FullName.Substring($start.Length).TrimStart('\'); typ = $(if ($jeSlozka) { 'slozka' } else { 'soubor' }); zmeneno = (Datum $f) }
            if (-not $jeSlozka) { $r.velikost = $f.Length }
            [void]$vysledky.Add($r)
            if ($vysledky.Count -ge $max) { $zkraceno = $true; break }
          }
        }
        if ($zkraceno) { break }
      }
      $out = [ordered]@{ vysledky = @($vysledky); prohledano = $prohledano }
      if ($zkraceno) { $out.zkraceno = $true }
      Odpovez $ctx 200 $out
      return 0
    }
    'info' {
      $abs = Over-Cestu $koren $rel
      if (Test-Path -LiteralPath $abs -PathType Container) { Odpovez $ctx 200 ([ordered]@{ typ = 'slozka'; zmeneno = (Datum (Get-Item -LiteralPath $abs -Force)) }); return 0 }
      if (Test-Path -LiteralPath $abs -PathType Leaf) {
        $f = Get-Item -LiteralPath $abs -Force
        if (-not (Viditelna $f)) { throw [ChybaPozadavku]::new(404, 'Soubor neexistuje.') }
        Odpovez $ctx 200 ([ordered]@{ typ = 'soubor'; velikost = $f.Length; zmeneno = (Datum $f) })
        return 0
      }
      throw [ChybaPozadavku]::new(404, 'Soubor ani složka neexistuje.')
    }
    'soubor' {
      $abs = Over-Cestu $koren $rel
      if (-not (Test-Path -LiteralPath $abs -PathType Leaf)) { throw [ChybaPozadavku]::new(404, 'Soubor neexistuje.') }
      if (-not (Viditelna (Get-Item -LiteralPath $abs -Force))) { throw [ChybaPozadavku]::new(404, 'Soubor neexistuje.') }
      $fs = [IO.File]::Open($abs, 'Open', 'Read', 'ReadWrite')
      try {
        $ctx.Response.StatusCode = 200
        $ctx.Response.ContentType = 'application/octet-stream'
        $ctx.Response.ContentLength64 = $fs.Length
        $fs.CopyTo($ctx.Response.OutputStream)
        return $fs.Length
      } finally { $fs.Dispose() }
    }
    'slozky' {
      $dir = Slozka (Over-Cestu $koren $rel)
      $hl = Cislo $req 'hloubka' 2 1 3
      $out = New-Object Collections.ArrayList
      $zkr = Projdi $dir { param($f, $r, $h) if ($f -is [IO.DirectoryInfo]) { [void]$out.Add([ordered]@{ cesta = $r; zmeneno = (Datum $f) }) } } $hl $SekundPredIndexem
      $o = [ordered]@{}
      $ix = $null; if ($zkr) { $ix = Index-Radky $koren }
      if ($ix) {
        # Disk nestihl: z nočního indexu (bez složek založených od té doby).
        $out = New-Object Collections.ArrayList; $zkr = $false
        foreach ($p in (Index-Pod $ix (Rel-Cesta $koren $rel))) {
          if ($p[0] -eq 'd' -and $p[3].Split('\').Count -le $hl) { [void]$out.Add([ordered]@{ cesta = $p[3]; zmeneno = ([DateTime]::new($p[2]).ToString('s')) }) }
        }
        $o.index = $ix.cas.ToLocalTime().ToString('s')
      }
      $o.slozky = @($out)
      if ($zkr) { $o.zkraceno = $true }
      Odpovez $ctx 200 $o
      return 0
    }
    'soubory' {
      $dir = Slozka (Over-Cestu $koren $rel)
      $max = Cislo $req 'max' 2000 1 5000
      $sl = New-Object Collections.ArrayList; $so = New-Object Collections.ArrayList
      $zkr = Projdi $dir {
        param($f, $r, $h)
        if ($f -is [IO.DirectoryInfo]) { [void]$sl.Add($r) } else { [void]$so.Add([ordered]@{ cesta = $r; velikost = $f.Length; zmeneno = (Datum $f) }) }
        if ($sl.Count + $so.Count -ge $max) { return 'stop' }
      } 12 $SekundPredIndexem
      $o = [ordered]@{}
      $ix = $null; if ($zkr -and $sl.Count + $so.Count -lt $max) { $ix = Index-Radky $koren }
      if ($ix) {
        $sl = New-Object Collections.ArrayList; $so = New-Object Collections.ArrayList; $zkr = $false
        foreach ($p in (Index-Pod $ix (Rel-Cesta $koren $rel))) {
          if ($sl.Count + $so.Count -ge $max) { $zkr = $true; break }
          if ($p[0] -eq 'd') { [void]$sl.Add($p[3]) } else { [void]$so.Add([ordered]@{ cesta = $p[3]; velikost = $p[1]; zmeneno = ([DateTime]::new($p[2]).ToString('s')) }) }
        }
        $o.index = $ix.cas.ToLocalTime().ToString('s')
      }
      $o.slozky = @($sl); $o.soubory = @($so)
      if ($zkr) { $o.zkraceno = $true }
      Odpovez $ctx 200 $o
      return 0
    }
    'nove' {
      $dir = Slozka (Over-Cestu $koren $rel)
      $od = [DateTime]::Now.AddDays(-(Cislo $req 'dni' 7 1 365))
      $max = Cislo $req 'max' 50 1 200
      $nal = New-Object Collections.ArrayList
      $zkr = $false; $zIndexu = $null
      $ix = Index-Radky $koren
      if ($ix) {
        $zIndexu = $ix.cas.ToLocalTime().ToString('s')
        foreach ($p in (Index-Pod $ix (Rel-Cesta $koren $rel))) {
          if ($p[0] -ne 'd' -and $p[2] -ge $od.Ticks) { [void]$nal.Add([ordered]@{ cesta = $p[3]; velikost = $p[1]; zmeneno = ([DateTime]::new($p[2]).ToString('s')) }) }
        }
      }
      if ($ix) {
        # Co přibylo od nočního indexu: jen složky, které se od té doby změnily (nový soubor změní datum složky).
        # Soubor přepsaný na místě bez změny složky se ukáže až po dalším indexu.
        $cas = $ix.cas.ToLocalTime()
        $baseAbs = $dir.FullName.TrimEnd('\')
        $znamo = @{}; foreach ($n in $nal) { $znamo[$n.cesta] = $true }
        $zname = @{ '' = $true }
        foreach ($p in (Index-Pod $ix (Rel-Cesta $koren $rel))) { if ($p[0] -eq 'd') { $zname[$p[3]] = $true } }
        $konec = [DateTime]::UtcNow.AddSeconds($MaxSekund)
        foreach ($d in @($zname.Keys)) {
          if ([DateTime]::UtcNow -gt $konec) { $zkr = $true; break }
          $abs = $baseAbs; if ($d) { $abs = $baseAbs + '\' + $d }
          try { if ([IO.Directory]::GetLastWriteTime($abs) -lt $cas) { continue } } catch { continue }
          try { $polozky = @((New-Object IO.DirectoryInfo $abs).EnumerateFileSystemInfos()) } catch { continue }
          foreach ($f in $polozky) {
            if (-not (Viditelna $f)) { continue }
            $r = $f.Name; if ($d) { $r = $d + '\' + $f.Name }
            if ($f -is [IO.DirectoryInfo]) {
              if ($zname.ContainsKey($r)) { continue }
              $pref = $r
              $z = Projdi $f { param($g, $rr, $h) if ($g -isnot [IO.DirectoryInfo] -and $g.LastWriteTime -ge $od) { [void]$nal.Add([ordered]@{ cesta = ($pref + '\' + $rr); velikost = $g.Length; zmeneno = (Datum $g) }) } }
              if ($z) { $zkr = $true }
            } elseif ($f.LastWriteTime -ge $od -and -not $znamo.ContainsKey($r)) {
              [void]$nal.Add([ordered]@{ cesta = $r; velikost = $f.Length; zmeneno = (Datum $f) })
            }
          }
        }
      } else {
        $zkr = Projdi $dir { param($f, $r, $h) if ($f -isnot [IO.DirectoryInfo] -and $f.LastWriteTime -ge $od) { [void]$nal.Add([ordered]@{ cesta = $r; velikost = $f.Length; zmeneno = (Datum $f) }) } }
      }
      $serazene = @($nal | Sort-Object { $_.zmeneno } -Descending | Select-Object -First $max)
      $o = [ordered]@{ soubory = $serazene; celkem = $nal.Count }
      if ($zIndexu) { $o.index = $zIndexu }
      if ($zkr) { $o.zkraceno = $true }
      Odpovez $ctx 200 $o
      return 0
    }
    'slozka' {
      $abs = Over-Cestu $koren $rel
      if (Je-Koren $koren $abs) { throw [ChybaPozadavku]::new(400, 'Zadej název nové složky.') }
      if (V-Kosi $koren $abs) { throw [ChybaPozadavku]::new(400, 'Do koše se nic nezakládá.') }
      if (Test-Path -LiteralPath $abs) { throw [ChybaPozadavku]::new(409, 'Složka nebo soubor s tímto názvem už existuje.') }
      [void][IO.Directory]::CreateDirectory($abs)
      Odpovez $ctx 201 ([ordered]@{ ok = $true })
      return 0
    }
    'nahrat' {
      $abs = Over-Cestu $koren $rel
      if (Je-Koren $koren $abs) { throw [ChybaPozadavku]::new(400, 'Zadej název souboru.') }
      if (V-Kosi $koren $abs) { throw [ChybaPozadavku]::new(400, 'Do koše se nic nenahrává.') }
      Nadrazena-Musi-Existovat $abs
      if (Test-Path -LiteralPath $abs) { throw [ChybaPozadavku]::new(409, 'Soubor s tímto názvem už existuje, nepřepisuji.') }
      $delka = $req.ContentLength64
      if ($delka -le 0) { throw [ChybaPozadavku]::new(400, 'Soubor je prázdný nebo chybí jeho délka.') }
      if ($delka -gt $MaxNahrani) { throw [ChybaPozadavku]::new(413, 'Soubor je větší než 100 MB.') }
      # Nejdřív do dočasného souboru (~$ se nikde nevypisuje), až celý dorazí, přejmenovat. File.Move nikdy nepřepíše.
      $tmp = Join-Path ([IO.Path]::GetDirectoryName($abs)) ('~$mcp-' + [guid]::NewGuid().ToString('N') + '.part')
      $hotovo = $false
      try {
        $fs = New-Object IO.FileStream($tmp, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
        $zapsano = [int64]0
        try {
          $buf = New-Object byte[] 1048576
          while (($n = $req.InputStream.Read($buf, 0, $buf.Length)) -gt 0) {
            $zapsano += $n
            if ($zapsano -gt $delka) { throw [ChybaPozadavku]::new(400, 'Soubor je delší, než bylo ohlášeno.') }
            $fs.Write($buf, 0, $n)
          }
        } finally { $fs.Dispose() }
        if ($zapsano -ne $delka) { throw [ChybaPozadavku]::new(400, 'Soubor nedorazil celý.') }
        if (Test-Path -LiteralPath $abs) { throw [ChybaPozadavku]::new(409, 'Soubor s tímto názvem už mezitím někdo uložil, nepřepisuji.') }
        [IO.File]::Move($tmp, $abs)
        $hotovo = $true
      } finally {
        # Maže se jen vlastní nedokončený dočasný soubor této služby, nikdy nic jiného.
        if (-not $hotovo -and (Test-Path -LiteralPath $tmp)) { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue }
      }
      Odpovez $ctx 201 ([ordered]@{ ok = $true; velikost = $zapsano })
      return $zapsano
    }
    'presun' {
      $z = Over-Cestu $koren $rel
      if (Je-Koren $koren $z) { throw [ChybaPozadavku]::new(400, 'Celou povolenou složku přesouvat nejde.') }
      if (-not (Test-Path -LiteralPath $z)) { throw [ChybaPozadavku]::new(404, 'Soubor ani složka neexistuje.') }
      $cilKoren = Parametr $req 'cilKoren'
      if (-not $cilKoren) { $cilKoren = $koren }
      $na = Over-Cestu $cilKoren (Parametr $req 'cilCesta')
      if (Je-Koren $cilKoren $na) { throw [ChybaPozadavku]::new(400, 'Zadej cíl včetně názvu.') }
      if (V-Kosi $cilKoren $na) { throw [ChybaPozadavku]::new(400, 'Do koše jen přes smazání.') }
      Nadrazena-Musi-Existovat $na
      Presun $z $na
      Odpovez $ctx 200 ([ordered]@{ ok = $true })
      return 0
    }
    'kos' {
      $z = Over-Cestu $koren $rel
      if (Je-Koren $koren $z) { throw [ChybaPozadavku]::new(400, 'Celou povolenou složku smazat nejde.') }
      if (V-Kosi $koren $z) { throw [ChybaPozadavku]::new(400, 'Položka už je v koši. Trvale maže jen člověk.') }
      if (-not (Test-Path -LiteralPath $z)) { throw [ChybaPozadavku]::new(404, 'Soubor ani složka neexistuje.') }
      $kosRel = $Kos + '\' + (Get-Date -Format 'yyyy-MM-dd HHmmss') + '\' + (Relativni $koren $z)
      $na = Over-Cestu $koren $kosRel
      [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($na))
      Presun $z $na
      Odpovez $ctx 200 ([ordered]@{ ok = $true; kos = $kosRel })
      return 0
    }
  }
  throw [ChybaPozadavku]::new(404, 'Neznámá operace.')
}

$listener = New-Object Net.HttpListener
# + = libovolná hlavička Host (cloudflared posílá veřejné jméno). Přístup mimo tento počítač se odmítne v Obsluz.
$listener.Prefixes.Add("http://+:$Port/")
$listener.Start()
Zapis-Log "start verze $Verze port $Port korenu $($Koreny.Count)"
try {
  while ($listener.IsListening) {
    $ctx = $listener.GetContext()
    $stav = 200; $bajtu = 0
    $akce = $ctx.Request.Url.AbsolutePath
    $korenLog = Parametr $ctx.Request 'koren'
    if ($korenLog -notmatch '^[a-z0-9-]{1,40}$') { $korenLog = '-' }
    try {
      $bajtu = Obsluz $ctx
      $stav = $ctx.Response.StatusCode
    } catch [ChybaPozadavku] {
      $stav = $_.Exception.Stav
      try { Odpovez $ctx $stav @{ chyba = $_.Exception.Message } } catch {}
    } catch [UnauthorizedAccessException] {
      $stav = 403
      try { Odpovez $ctx 403 @{ chyba = 'Služba do tohoto místa nemá právo zapisovat.' } } catch {}
    } catch [IO.IOException] {
      $stav = 409
      try { Odpovez $ctx 409 @{ chyba = 'Soubor nebo složku teď nejde změnit: je otevřená, cíl už existuje, nebo je cesta moc dlouhá.' } } catch {}
    } catch {
      $stav = 500
      Zapis-Log ("chyba " + $_.Exception.GetType().Name)
      try { Odpovez $ctx 500 @{ chyba = 'Chyba služby.' } } catch {}
    } finally {
      try { $ctx.Response.Close() } catch {}
      Zapis-Log ("{0} {1} {2} {3} {4}B" -f $ctx.Request.HttpMethod, $akce, $korenLog, $stav, $bajtu)
    }
  }
} finally {
  $listener.Stop()
  Zapis-Log 'stop'
}
