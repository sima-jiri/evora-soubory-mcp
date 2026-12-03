<#
  Služba „soubory“ pro Evora Soubory MCP (EVORASERVER). Verze jen pro čtení.

  Odpovídá jen požadavkům z tohoto počítače (cloudflared) – zvenku je dostupná výhradně přes Cloudflare Tunnel
  s Access (servisní token) a navíc vyžaduje sdílený klíč v hlavičce X-Soubory-Klic.

  Pracuje jen v povolených kořenech z nastaveni.json ("koreny": { "ecz-obchod": "D:\...\Evora CZ\100-Obchod", … }).
  Konektor posílá vždy id kořene a relativní cestu; absolutní cestu nikdy nepřijme.

  Umí:  GET /zdravi                                stav služby a existence kořenů
        GET /vypis?koren&cesta&razeni&od&pocet     podsložky a soubory jedné složky
        GET /strom?koren&cesta&hloubka             strom s počty souborů (i hlouběji) a prázdnými složkami
        GET /hledat?koren&cesta&dotaz&typ&max      hledání podle názvu (všechna slova, bez diakritiky)
        GET /info?koren&cesta                      typ, velikost, datum změny
        GET /soubor?koren&cesta                    obsah souboru
  Neumí: zápis, mazání, přepis, přesun, přejmenování. Cokoli mimo povolené kořeny.

  Log: log\RRRR-MM.log – čas, metoda, akce, kořen, stav, velikost. Bez cest, názvů souborů a obsahu.
#>
$ErrorActionPreference = 'Stop'
$Verze = '1.0.0'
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
$MaxSekund = 20            # … a nejdéle tolik sekund, pak vrátí, co mají (zkraceno)
$Ignorovat = @('thumbs.db', 'desktop.ini', '.ds_store')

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

# id kořene + relativní cesta → absolutní cesta uvnitř kořene. Odmítne „..“, disk, UNC, ADS, rezervované názvy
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

function Obsluz($ctx) {
  $req = $ctx.Request
  # Jen z tohoto počítače (cloudflared). Z místní sítě ani odjinud ne.
  if (-not [Net.IPAddress]::IsLoopback($req.RemoteEndPoint.Address)) { throw [ChybaPozadavku]::new(403, 'Jen místní přístup.') }
  $klicPozadavku = $req.Headers['X-Soubory-Klic']
  if (-not $klicPozadavku -or -not (Stejne $klicPozadavku $Klic)) { throw [ChybaPozadavku]::new(401, 'Neplatný klíč.') }
  $akce = $req.Url.AbsolutePath.Trim('/').ToLowerInvariant()
  if ($req.HttpMethod.ToUpperInvariant() -ne 'GET') { throw [ChybaPozadavku]::new(405, 'Služba je jen pro čtení. Zápis, mazání ani přepis neumí.') }
  $koren = Parametr $req 'koren'
  $rel = Parametr $req 'cesta'

  switch ($akce) {
    'zdravi' {
      $k = @($Koreny.Keys | Sort-Object | ForEach-Object { [ordered]@{ id = $_; existuje = (Test-Path -LiteralPath $Koreny[$_] -PathType Container) } })
      Odpovez $ctx 200 ([ordered]@{ ok = $true; verze = $Verze; koreny = $k })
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
      $script:Prosleo = 0; $script:Zkraceno = $false; $script:Konec = [DateTime]::UtcNow.AddSeconds($MaxSekund)
      $u = Uzel $dir (Cislo $req 'hloubka' 2 1 4)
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
  }
  throw [ChybaPozadavku]::new(404, 'Neznámá operace.')
}

$listener = New-Object Net.HttpListener
# „+“ = libovolná hlavička Host (cloudflared posílá veřejné jméno). Přístup mimo tento počítač se odmítne v Obsluz.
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
