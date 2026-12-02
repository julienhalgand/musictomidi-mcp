# Publishes the version written in package.json: GitHub, npm, then the MCP registry.
# Usage:   .\publish.ps1            publishes
#          .\publish.ps1 -DryRun    checks everything and publishes nothing
# It can be run again after a failure: a step already done is skipped.
param([switch]$DryRun)

$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

function Step($text) { Write-Host "`n== $text" -ForegroundColor Cyan }
function Check($what) { if ($LASTEXITCODE -ne 0) { throw "$what failed (exit code $LASTEXITCODE)." } }
function HttpStatus($url) { (Invoke-WebRequest -Uri $url -SkipHttpErrorCheck -TimeoutSec 30).StatusCode }

$pkg = Get-Content package.json -Raw | ConvertFrom-Json
$server = Get-Content server.json -Raw | ConvertFrom-Json
$version = $pkg.version
$npmUrl = "https://registry.npmjs.org/$($pkg.name.Replace('/', '%2F'))/$version"
$mcpUrl = "https://registry.modelcontextprotocol.io/v0/servers?search=$($server.name)"

Step "Version $version of $($pkg.name)"
if ($server.version -ne $version -or $server.packages[0].version -ne $version) {
  throw "server.json is not at version $version."
}
$changes = git status --porcelain
if ($changes) {
  if (-not $DryRun) { throw "Uncommitted changes: commit them first.`n$($changes -join "`n")" }
  Write-Host "Warning: uncommitted changes (a real run stops here)." -ForegroundColor Yellow
}

Step 'Tests'
npm test; Check 'npm test'

Step 'Build'
npm run build; Check 'npm run build'

$onNpm = (HttpStatus $npmUrl) -eq 200
$onMcp = [bool]((Invoke-RestMethod -Uri $mcpUrl -TimeoutSec 30).servers |
  Where-Object { $s = $_.server ?? $_; $s.name -eq $server.name -and $s.version -eq $version })
Write-Host "Already on npm: $onNpm. Already on the MCP registry: $onMcp."

if ($DryRun) {
  if ($onNpm) {
    Step 'npm publish (dry run): skipped, this version is already on npm'
  } else {
    Step 'npm publish (dry run)'
    npm publish --dry-run; Check 'npm publish --dry-run'
  }
  Write-Host "`nDry run finished: nothing was pushed or published." -ForegroundColor Green
  exit 0
}

Step 'git push'
git push origin main; Check 'git push'

if ($onNpm) {
  Step 'npm publish: skipped, this version is already on npm'
} else {
  Step 'npm publish'
  npm publish; Check 'npm publish'
}

Step 'Waiting until npm shows the version'
$deadline = (Get-Date).AddMinutes(5)
while ((HttpStatus $npmUrl) -ne 200) {
  if ((Get-Date) -gt $deadline) { throw "npm still does not show $version after 5 minutes. Run the script again later." }
  Start-Sleep -Seconds 10
}

if ($onMcp) {
  Step 'MCP registry: skipped, this version is already published'
} else {
  if (-not (Test-Path .\mcp-publisher.exe)) {
    Step 'Downloading mcp-publisher.exe'
    Invoke-WebRequest -Uri 'https://github.com/modelcontextprotocol/registry/releases/latest/download/mcp-publisher_windows_amd64.tar.gz' -OutFile mcp-publisher.tar.gz
    tar xf mcp-publisher.tar.gz mcp-publisher.exe; Check 'tar'
    Remove-Item mcp-publisher.tar.gz
  }
  Step 'MCP registry: login (validate in the browser)'
  .\mcp-publisher.exe login github; Check 'mcp-publisher login'
  Step 'MCP registry: publish'
  .\mcp-publisher.exe publish; Check 'mcp-publisher publish'
}

Write-Host "`nPublished: $($pkg.name)@$version" -ForegroundColor Green
