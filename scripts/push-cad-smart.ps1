<#
.SYNOPSIS
  Smart Push CAD — Seleziona e pubblica solo i file CAD/3D nuovi o più recenti in cad/starfinder-enclosure.
.EXAMPLE
  .\scripts\push-cad-smart.ps1 -DryRun
  .\scripts\push-cad-smart.ps1 --dry-run
  .\scripts\push-cad-smart.ps1
#>

[CmdletBinding()]
param(
  [switch]$DryRun,
  [string]$TargetDir = 'cad/starfinder-enclosure',
  [Parameter(ValueFromRemainingArguments = $true)]
  [string[]]$ExtraArgs
)

$ErrorActionPreference = 'Stop'

# Helper per eseguire comandi git su PowerShell 5.1 senza trasformare stderr informativo in eccezione fatale
function Invoke-GitCapture {
  param([string[]]$GitArgs)
  $prevPref = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $output = & git @GitArgs 2>&1
    $code = $LASTEXITCODE
  } finally {
    $ErrorActionPreference = $prevPref
  }
  return [PSCustomObject]@{
    ExitCode = $code
    Output   = ($output | Out-String).Trim()
  }
}

# Supporta anche la sintassi POSIX '--dry-run' / '-n' / '--target <dir>'
if ($ExtraArgs) {
  for ($i = 0; $i -lt $ExtraArgs.Count; $i++) {
    switch ($ExtraArgs[$i]) {
      '--dry-run' { $DryRun = $true }
      '-n'        { $DryRun = $true }
      '--target'  {
        if ($i + 1 -ge $ExtraArgs.Count) {
          Write-Host '[ERRORE] Argomento mancante dopo --target. Esempio: --target cad/starfinder-enclosure' -ForegroundColor Red
          exit 1
        }
        $i++
        $TargetDir = $ExtraArgs[$i]
      }
      default {
        Write-Host "[ERRORE] Opzione non riconosciuta: $($ExtraArgs[$i]). Usa --dry-run (-DryRun) o --target <cartella>." -ForegroundColor Red
        exit 1
      }
    }
  }
}

Write-Host '[ATTESA] Verifica repository Git e branch corrente...' -ForegroundColor Cyan
$repoRootRes = Invoke-GitCapture -GitArgs @('rev-parse', '--show-toplevel')
if ($repoRootRes.ExitCode -ne 0) {
  Write-Host "[ERRORE] La cartella corrente non e' un repository Git valido. Dettaglio: $($repoRootRes.Output)" -ForegroundColor Red
  exit 1
}

$repoRoot = $repoRootRes.Output
Push-Location $repoRoot

try {
  $branchRes = Invoke-GitCapture -GitArgs @('branch', '--show-current')
  $branch = $branchRes.Output
  if ($branchRes.ExitCode -ne 0 -or [string]::IsNullOrWhiteSpace($branch)) {
    Write-Host '[ERRORE] Impossibile determinare il branch corrente (detached HEAD o errore Git).' -ForegroundColor Red
    exit 1
  }

  $originRes = Invoke-GitCapture -GitArgs @('remote', 'get-url', 'origin')
  if ($originRes.ExitCode -ne 0) {
    Write-Host "[ERRORE] Remote 'origin' non configurato nel repository Git. Dettaglio: $($originRes.Output)" -ForegroundColor Red
    exit 1
  }

  Write-Host "[ATTESA] Fetch da origin/$branch in corso..." -ForegroundColor Cyan
  $fetchRes = Invoke-GitCapture -GitArgs @('fetch', 'origin', $branch)
  if ($fetchRes.ExitCode -ne 0) {
    Write-Host "[ERRORE] git fetch origin $branch fallito. Causa: $($fetchRes.Output)" -ForegroundColor Red
    Write-Host '[SUGGERIMENTO] Verifica connessione Internet, DNS/firewall o credenziali GitHub.' -ForegroundColor Yellow
    exit 1
  }

  $verifyOrigin = Invoke-GitCapture -GitArgs @('rev-parse', '--verify', "origin/$branch")
  if ($verifyOrigin.ExitCode -ne 0) {
    Write-Host "[ERRORE] Il riferimento remoto origin/$branch non esiste dopo il fetch." -ForegroundColor Red
    exit 1
  }

  $targetPathFs = Join-Path $repoRoot ($TargetDir -replace '/', '\')
  if (-not (Test-Path -LiteralPath $targetPathFs -PathType Container)) {
    Write-Host "[ERRORE] La cartella target '$TargetDir' non esiste in '$repoRoot'." -ForegroundColor Red
    Write-Host "[SUGGERIMENTO] Crea la cartella e aggiungi i file CAD/3D (STL, 3MF, STEP, F3D, SCAD) oppure passa --target <cartella>." -ForegroundColor Yellow
    exit 1
  }

  Write-Host "[ATTESA] Analisi file in '$TargetDir' rispetto a origin/$branch..." -ForegroundColor Cyan

  $selected = New-Object System.Collections.Generic.List[object]
  $files = Get-ChildItem -LiteralPath $targetPathFs -Recurse -File | Sort-Object FullName

  foreach ($file in $files) {
    $relPath = $file.FullName.Substring($repoRoot.Length).TrimStart('\', '/') -replace '\\', '/'
    $reason = $null

    $catRes = Invoke-GitCapture -GitArgs @('cat-file', '-e', "origin/${branch}:${relPath}")
    if ($catRes.ExitCode -ne 0) {
      $reason = "NEW (assente su origin/$branch)"
    } else {
      $diffRes = Invoke-GitCapture -GitArgs @('diff', '--quiet', "origin/$branch", '--', $relPath)
      if ($diffRes.ExitCode -ne 0) {
        $reason = "MODIFIED (contenuto diverso da origin/$branch)"
      } else {
        $tsRes = Invoke-GitCapture -GitArgs @('log', '-1', '--format=%ct', "origin/$branch", '--', $relPath)
        $remoteTs = 0L
        if ([long]::TryParse($tsRes.Output, [ref]$remoteTs) -and $remoteTs -gt 0) {
          $epoch = [DateTimeOffset]::new(1970, 1, 1, 0, 0, 0, [TimeSpan]::Zero)
          $localMtime = [long]([DateTimeOffset]$file.LastWriteTimeUtc - $epoch).TotalSeconds
          if ($localMtime -gt $remoteTs) {
            $reason = "NEWER_MTIME (mtime locale piu' recente dell'ultimo commit remoto)"
          }
        }
      }
    }

    if ($reason) {
      $selected.Add([PSCustomObject]@{
        Path   = $relPath
        Reason = $reason
      })
    }
  }

  if ($selected.Count -eq 0) {
    Write-Host "[OK] Nessun file CAD nuovo o piu' recente in '$TargetDir' rispetto a origin/$branch." -ForegroundColor Green
    exit 0
  }

  Write-Host ''
  Write-Host "=== FILE CAD SELEZIONATI ($($selected.Count)) ===" -ForegroundColor Green
  foreach ($item in $selected) {
    Write-Host "  - $($item.Path)  [$($item.Reason)]"
  }
  Write-Host '======================================' -ForegroundColor Green

  if ($DryRun) {
    Write-Host '[DRY-RUN] Anteprima completata: nessun git add / commit / push eseguito.' -ForegroundColor Yellow
    exit 0
  }

  $pathsToAdd = @($selected | ForEach-Object { $_.Path })

  Write-Host '[ATTESA] Staging file selezionati (git add)...' -ForegroundColor Cyan
  $addRes = Invoke-GitCapture -GitArgs (@('add', '--') + $pathsToAdd)
  if ($addRes.ExitCode -ne 0) {
    Write-Host "[ERRORE] git add fallito. Causa: $($addRes.Output)" -ForegroundColor Red
    exit 1
  }

  $cachedRes = Invoke-GitCapture -GitArgs (@('diff', '--cached', '--quiet', '--') + $pathsToAdd)
  if ($cachedRes.ExitCode -eq 0) {
    Write-Host '[INFO] I file selezionati avevano solo mtime piu'' recente ma contenuto identico a HEAD: nessun commit necessario.' -ForegroundColor Yellow
    exit 0
  }

  $commitMsg = "chore(cad): smart push $($selected.Count) file(s) in $TargetDir"
  Write-Host "[ATTESA] Creazione commit: '$commitMsg'..." -ForegroundColor Cyan
  $commitRes = Invoke-GitCapture -GitArgs (@('commit', '-m', $commitMsg, '--') + $pathsToAdd)
  if ($commitRes.ExitCode -ne 0) {
    Write-Host "[ERRORE] git commit fallito. Causa: $($commitRes.Output)" -ForegroundColor Red
    exit 1
  }

  Write-Host "[ATTESA] Push verso origin/$branch in corso..." -ForegroundColor Cyan
  $pushRes = Invoke-GitCapture -GitArgs @('push', 'origin', $branch)
  if ($pushRes.ExitCode -ne 0) {
    Write-Host "[ERRORE] git push origin $branch fallito. Causa: $($pushRes.Output)" -ForegroundColor Red
    Write-Host "[SUGGERIMENTO] Esegui 'git pull --rebase origin $branch' se il remoto ha commit piu' recenti." -ForegroundColor Yellow
    exit 1
  }

  Write-Host "[OK] Smart Push CAD completato con successo ($($selected.Count) file inviati su origin/$branch)." -ForegroundColor Green
} finally {
  Pop-Location
}
