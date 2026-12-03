<#
  Noční index souborů pro Evora Soubory MCP (EVORASERVER). Spouští ho úloha "Evora soubory MCP index" každou noc ve 2:30.
  Projde povolené složky z nastaveni.json a pro každou zapíše index\<id kořene>.tsv:
    typ (d = složka, f = soubor) TAB velikost TAB ticks data změny TAB relativní cesta
  Jen názvy, velikosti a data. Obsah souborů neotevírá, nic na sdílení nemění. Index je jen na tomto serveru.
#>
$ErrorActionPreference = 'Stop'
$Adresar = Split-Path -Parent $MyInvocation.MyCommand.Path
$Nastaveni = Get-Content -Raw -Encoding UTF8 (Join-Path $Adresar 'nastaveni.json') | ConvertFrom-Json
$IndexDir = Join-Path $Adresar 'index'
New-Item -ItemType Directory -Force -Path $IndexDir | Out-Null
$Ignorovat = @('thumbs.db', 'desktop.ini', '.ds_store')
$LogDir = Join-Path $Adresar 'log'
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
function Zapis-Log([string]$text) {
  Add-Content -LiteralPath (Join-Path $LogDir ((Get-Date -Format 'yyyy-MM') + '.log')) -Encoding UTF8 -Value ((Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + ' index ' + $text)
}
function Viditelna($fsi) {
  $a = $fsi.Attributes
  if (($a -band [IO.FileAttributes]::Hidden) -or ($a -band [IO.FileAttributes]::System) -or ($a -band [IO.FileAttributes]::ReparsePoint)) { return $false }
  $n = $fsi.Name.ToLowerInvariant()
  return -not ($Ignorovat -contains $n -or $n.StartsWith('~$'))
}

foreach ($p in $Nastaveni.koreny.PSObject.Properties) {
  if ($p.Name -notmatch '^[a-z0-9][a-z0-9-]{1,39}$') { continue }
  $base = [IO.Path]::GetFullPath(($p.Value -replace '[\\/]+$', ''))
  if (-not (Test-Path -LiteralPath $base -PathType Container)) { Zapis-Log "$($p.Name) chybi"; continue }
  $start = Get-Date
  $tmp = Join-Path $IndexDir ($p.Name + '.tmp')
  $w = New-Object IO.StreamWriter($tmp, $false, (New-Object Text.UTF8Encoding($false)))
  $pocet = 0
  try {
    $fronta = New-Object Collections.Queue
    $fronta.Enqueue((New-Object IO.DirectoryInfo $base))
    while ($fronta.Count -gt 0) {
      $d = $fronta.Dequeue()
      try { $polozky = @($d.EnumerateFileSystemInfos()) } catch { continue }
      foreach ($f in $polozky) {
        if (-not (Viditelna $f)) { continue }
        $rel = $f.FullName.Substring($base.Length).TrimStart('\')
        if ($rel.Contains("`t") -or $rel.Contains("`n")) { continue }
        if ($f -is [IO.DirectoryInfo]) {
          $w.WriteLine("d`t0`t" + $f.LastWriteTime.Ticks + "`t" + $rel)
          $fronta.Enqueue($f)
        } else {
          $w.WriteLine("f`t" + $f.Length + "`t" + $f.LastWriteTime.Ticks + "`t" + $rel)
        }
        $pocet++
      }
    }
  } finally { $w.Dispose() }
  # Vlastní soubor indexu se nahradí novým (mimo sdílení, nic jiného se nepřepisuje).
  Move-Item -Force -LiteralPath $tmp -Destination (Join-Path $IndexDir ($p.Name + '.tsv'))
  Zapis-Log ("{0} {1} polozek {2} s" -f $p.Name, $pocet, [int]((Get-Date) - $start).TotalSeconds)
}
