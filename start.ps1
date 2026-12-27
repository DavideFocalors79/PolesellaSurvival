$ErrorActionPreference = 'Stop'

$RuntimeRoot = Join-Path $PSScriptRoot '.runtime'
$NodeRoot = Join-Path $RuntimeRoot 'node-v22.18.0-win-x64'
$NodeExe = Join-Path $NodeRoot 'node.exe'

if (-not (Get-Command node -ErrorAction SilentlyContinue) -and -not (Test-Path $NodeExe)) {
    Write-Host 'Node.js non rilevato: preparo un runtime portatile locale...' -ForegroundColor Yellow
    New-Item -ItemType Directory -Force -Path $RuntimeRoot | Out-Null
    $Archive = Join-Path $RuntimeRoot 'node.zip'
    Invoke-WebRequest 'https://nodejs.org/dist/v22.18.0/node-v22.18.0-win-x64.zip' -OutFile $Archive
    Expand-Archive $Archive -DestinationPath $RuntimeRoot -Force
    Remove-Item $Archive -Force
}

if (Test-Path $NodeExe) {
    $env:Path = "$NodeRoot;$env:Path"
}

$NpmCli = Join-Path (Split-Path (Get-Command node).Source) 'node_modules\npm\bin\npm-cli.js'
if (-not (Test-Path 'node_modules')) {
    Write-Host 'Installazione delle dipendenze...' -ForegroundColor Yellow
    & node $NpmCli install
}

Write-Host ''
Write-Host 'Polesella Survival: http://127.0.0.1:5173' -ForegroundColor Green
Write-Host 'Premi CTRL+C per fermare il gioco.' -ForegroundColor DarkGray
& node $NpmCli run dev -- --host 127.0.0.1
