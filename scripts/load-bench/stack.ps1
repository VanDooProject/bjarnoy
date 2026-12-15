<#
.SYNOPSIS
  Brings up a production-like Bjarnoy stack for scripts/load-bench/run.mjs:
  fresh Postgres (docker) + built frontend in wwwroot + published Release API.

.EXAMPLE
  pwsh/powershell -File scripts\load-bench\stack.ps1
  powershell -File scripts\load-bench\stack.ps1 -SkipBuild -WorldRadius 60
  powershell -File scripts\load-bench\stack.ps1 -Stop

  Windows PowerShell 5.1 compatible. Does not use `&&`, `??` or ternaries.
#>
[CmdletBinding()]
param(
    # Where the API is published; bench-stack.json and the API logs go here too.
    [string]$OutDir = (Join-Path $env:TEMP 'bjarnoy-bench\api'),
    # World__DefaultRadius for the seeded world. 0 = leave unset (the normal default world).
    [int]$WorldRadius = 0,
    # Reuse the last frontend build and API publish in -OutDir.
    [switch]$SkipBuild,
    # Kill the API from bench-stack.json and remove the Postgres container, then exit.
    [switch]$Stop,
    [int]$Port = 5290,
    [int]$PgPort = 55432,
    # Run Postgres from native binaries instead of docker: the folder holding initdb.exe/pg_ctl.exe
    # (e.g. the EnterpriseDB "binaries" zip's pgsql\bin). A fresh data dir in -OutDir every start.
    [string]$PgBin = '',
    # Npgsql "Maximum Pool Size" for the API's connection string. 0 = leave unset (Npgsql's default, 100).
    [int]$MaxPoolSize = 0,
    [int]$HealthTimeoutSeconds = 300
)

$ErrorActionPreference = 'Stop'

$ContainerName = 'bjarnoy-bench-pg'
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$Frontend = Join-Path $RepoRoot 'src\frontend'
$ApiProject = Join-Path $RepoRoot 'src\backend\src\Bjarnoy.Api\Bjarnoy.Api.csproj'
$WwwRoot = Join-Path $RepoRoot 'src\backend\src\Bjarnoy.Api\wwwroot'
$StackFile = Join-Path $OutDir 'bench-stack.json'
$BaseUrl = "http://127.0.0.1:$Port"

# Native commands write progress to stderr; under 'Stop' Windows PowerShell 5.1 would turn that into
# a terminating error. Run them with 'Continue' and judge by the exit code instead.
function Invoke-Native {
    param([string]$Exe, [string[]]$Arguments)
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        & $Exe @Arguments | Out-Host
        $code = $LASTEXITCODE
    }
    finally {
        $ErrorActionPreference = $previous
    }
    if ($code -ne 0) {
        throw "$Exe $($Arguments -join ' ') failed with exit code $code"
    }
}

function Test-ContainerExists {
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $ids = & docker ps -a --filter "name=^$ContainerName$" --format '{{.ID}}'
    }
    finally {
        $ErrorActionPreference = $previous
    }
    return -not [string]::IsNullOrWhiteSpace(($ids | Out-String))
}

function Remove-BenchContainer {
    if (Test-ContainerExists) {
        Write-Host "Removing container $ContainerName"
        Invoke-Native 'docker' @('rm', '-f', $ContainerName)
    }
}

function Stop-BenchApi {
    if (-not (Test-Path $StackFile)) { return }
    $stack = Get-Content $StackFile -Raw | ConvertFrom-Json
    if ($stack.apiPid) {
        $proc = Get-Process -Id ([int]$stack.apiPid) -ErrorAction SilentlyContinue
        # Only kill what we started: a dotnet process that is still running Bjarnoy.Api.dll.
        if ($proc -and $proc.ProcessName -eq 'dotnet') {
            Write-Host "Stopping API pid $($stack.apiPid)"
            Stop-Process -Id $proc.Id -Force
        }
    }
}

$PgData = Join-Path $OutDir 'pgdata'

function Stop-NativePg {
    $bin = $PgBin
    if (-not $bin -and (Test-Path $StackFile)) {
        $stack = Get-Content $StackFile -Raw | ConvertFrom-Json
        if ($stack.pgBin) { $bin = $stack.pgBin }
    }
    if ($bin -and (Test-Path (Join-Path $PgData 'postmaster.pid'))) {
        Write-Host 'Stopping native Postgres'
        Invoke-Native (Join-Path $bin 'pg_ctl.exe') @('stop', '-D', $PgData, '-m', 'fast', '-w')
    }
}

if ($Stop) {
    Stop-BenchApi
    Stop-NativePg
    if (-not $PgBin) { Remove-BenchContainer }
    Write-Host 'Stopped.'
    return
}

# A previous run's API would hold the port and the DB connection.
Stop-BenchApi

# --- 1. Postgres: always fresh, so every run starts from an empty database. ------------------------
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
if ($PgBin) {
    Stop-NativePg
    if (Test-Path $PgData) { Remove-Item -Recurse -Force $PgData }
    $pwFile = Join-Path $OutDir 'pgpass.tmp'
    Set-Content -Path $pwFile -Value 'bench' -Encoding ASCII -NoNewline
    Write-Host "Initialising native Postgres in $PgData"
    Invoke-Native (Join-Path $PgBin 'initdb.exe') @('-D', $PgData, '-U', 'postgres', '--pwfile', $pwFile, '-A', 'scram-sha-256', '-E', 'UTF8', '--locale=C')
    Remove-Item $pwFile
    # Same knobs the postgres:18-alpine image runs with by default (stock postgresql.conf), only the port differs.
    Write-Host "Starting native Postgres on port $PgPort"
    # Not through Invoke-Native: the postmaster inherits pg_ctl's stdout, so a PowerShell pipe on it never closes.
    # A batch file's own redirection hands the server a file handle instead, and cmd returns when pg_ctl does.
    $pgCtlLog = Join-Path $OutDir 'pg_ctl.log'
    $pgStartCmd = Join-Path $OutDir 'pg-start.cmd'
    $pgLine = '"' + (Join-Path $PgBin 'pg_ctl.exe') + '" start -D "' + $PgData + '" -l "' + (Join-Path $OutDir 'pg.log') + '" -o "-p ' + $PgPort + ' -c listen_addresses=127.0.0.1 -c shared_preload_libraries=pg_stat_statements" -w -t 60 > "' + $pgCtlLog + '" 2>&1'
    Set-Content -Path $pgStartCmd -Value @('@echo off', $pgLine) -Encoding ASCII
    $pgStart = Start-Process -FilePath 'cmd.exe' -ArgumentList @('/c', "`"$pgStartCmd`"") -WindowStyle Hidden -PassThru
    $pgStart.WaitForExit()
    if ($pgStart.ExitCode -ne 0) { throw "pg_ctl start failed ($($pgStart.ExitCode)), see $pgCtlLog" }
}
else {
Remove-BenchContainer
Write-Host "Starting Postgres ($ContainerName on port $PgPort)"
Invoke-Native 'docker' @('run', '-d', '--name', $ContainerName, '-e', 'POSTGRES_PASSWORD=bench', '-p', "${PgPort}:5432", 'postgres:18-alpine')

$ready = $false
for ($i = 0; $i -lt 60; $i++) {
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        & docker exec $ContainerName pg_isready | Out-Null
        $code = $LASTEXITCODE
    }
    finally {
        $ErrorActionPreference = $previous
    }
    if ($code -eq 0) { $ready = $true; break }
    Start-Sleep -Seconds 1
}
if (-not $ready) { throw 'Postgres did not become ready within 60 s.' }
# pg_isready can answer once during the image's init restart; wait a moment and confirm again.
Start-Sleep -Seconds 3
Invoke-Native 'docker' @('exec', $ContainerName, 'pg_isready')
}

# --- 2. + 3. Frontend and API build ---------------------------------------------------------------
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

if (-not $SkipBuild) {
    Write-Host 'Building the frontend (VITE_DEMO_MODE=false, no vue-tsc)'
    Push-Location $Frontend
    try {
        $env:VITE_DEMO_MODE = 'false'
        Invoke-Native 'npx' @('vite', 'build')
    }
    finally {
        Remove-Item Env:\VITE_DEMO_MODE -ErrorAction SilentlyContinue
        Pop-Location
    }

    # Same as deploy/Dockerfile: the build lands in wwwroot *before* publish, because MapStaticAssets
    # serves from a manifest built during publish.
    if (Test-Path $WwwRoot) { Remove-Item -Recurse -Force $WwwRoot }
    New-Item -ItemType Directory -Force -Path $WwwRoot | Out-Null
    Copy-Item -Path (Join-Path $Frontend 'dist\*') -Destination $WwwRoot -Recurse -Force

    Write-Host "Publishing the API (Release) to $OutDir"
    Invoke-Native 'dotnet' @('publish', $ApiProject, '-c', 'Release', '-o', $OutDir, '/p:UseAppHost=false')
}

$apiDll = Join-Path $OutDir 'Bjarnoy.Api.dll'
if (-not (Test-Path $apiDll)) { throw "No $apiDll - run once without -SkipBuild." }

# --- 4. Start the API -----------------------------------------------------------------------------
$bytes = New-Object 'byte[]' 12
[System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
$adminPassword = ([BitConverter]::ToString($bytes)).Replace('-', '').ToLowerInvariant()
$adminUser = 'benchadmin'

# Bench-only constant (64 chars). Never use this anywhere that holds real accounts.
$jwtKey = 'bench-only-signing-key-0123456789abcdef0123456789abcdef-not-secret'.Substring(0, 64)

$env:ASPNETCORE_URLS = $BaseUrl
$env:ASPNETCORE_ENVIRONMENT = 'Production'
$env:DOTNET_CLI_TELEMETRY_OPTOUT = '1'
$env:ExposeHealthChecks = 'true'                       # /health outside Development (deploy/Dockerfile sets the same)
$env:Database__ConnectionString = "Host=127.0.0.1;Port=$PgPort;Database=gamedb;Username=postgres;Password=bench"
if ($MaxPoolSize -gt 0) { $env:Database__ConnectionString += ";Maximum Pool Size=$MaxPoolSize" }
$env:Database__MigrateOnStartup = 'true'
$env:Jwt__SigningKey = $jwtKey
# The default 15 min access token would expire mid-run; the load generator does not refresh.
$env:Jwt__AccessTokenLifetimeMinutes = '480'
$env:ADMIN_BOOTSTRAP_USERNAME = $adminUser
$env:ADMIN_BOOTSTRAP_PASSWORD = $adminPassword
if ($WorldRadius -gt 0) { $env:World__DefaultRadius = "$WorldRadius" } else { Remove-Item Env:\World__DefaultRadius -ErrorAction SilentlyContinue }

$stdoutLog = Join-Path $OutDir 'api.stdout.log'
$stderrLog = Join-Path $OutDir 'api.stderr.log'
$dotnet = (Get-Command dotnet).Source

Write-Host "Starting the API on $BaseUrl (logs: $stdoutLog)"
$proc = Start-Process -FilePath $dotnet -ArgumentList @("`"$apiDll`"") -WorkingDirectory $OutDir `
    -RedirectStandardOutput $stdoutLog -RedirectStandardError $stderrLog -WindowStyle Hidden -PassThru

# Credentials and the PID, for run.mjs and -Stop.
$stackInfo = [ordered]@{
    baseUrl       = $BaseUrl
    apiPid        = $proc.Id
    adminUser     = $adminUser
    adminPassword = $adminPassword
    pgContainer   = $(if ($PgBin) { $null } else { $ContainerName })
    pgBin         = $(if ($PgBin) { $PgBin } else { $null })
    worldRadius   = $(if ($WorldRadius -gt 0) { $WorldRadius } else { $null })
    startedAt     = (Get-Date).ToUniversalTime().ToString('o')
}
$stackInfo | ConvertTo-Json | Set-Content -Path $StackFile -Encoding UTF8

# --- 5. Wait for /health (world seeding on first start takes a while) -------------------------------
$deadline = (Get-Date).AddSeconds($HealthTimeoutSeconds)
$healthy = $false
while ((Get-Date) -lt $deadline) {
    if ($proc.HasExited) {
        throw "The API exited early (code $($proc.ExitCode)). See $stderrLog and $stdoutLog."
    }
    try {
        $response = Invoke-WebRequest -Uri "$BaseUrl/health" -UseBasicParsing -TimeoutSec 5
        if ($response.StatusCode -eq 200) { $healthy = $true; break }
    }
    catch {
        # not up yet
    }
    Start-Sleep -Seconds 2
}
if (-not $healthy) { throw "The API did not report healthy within $HealthTimeoutSeconds s. See $stdoutLog." }

Write-Host ''
Write-Host "Stack is up: $BaseUrl"
Write-Host "Stack info:  $StackFile"
Write-Host "Run:         node scripts/load-bench/run.mjs --base $BaseUrl --stack `"$StackFile`""
Write-Host "Stop:        powershell -File scripts\load-bench\stack.ps1 -Stop -OutDir `"$OutDir`""
Write-Output $BaseUrl
