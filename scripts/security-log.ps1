# What the Windows Security log says of failed sign-ins and lockouts (events 4625 and 4740),
# for the minutes around a first start of the plugin's sign-in window.
#
# Why: on Windows, a browser started on a profile it has never started on tries once to sign in
# to the computer with an empty password (its password manager asking whether the account's
# password is blank), and Windows counts that as a failed sign-in. Where a lockout policy is in
# force, failed sign-ins add up towards a lockout. The plugin keeps one profile for its window
# and writes down what that check would ask for before every start (browser-login.mjs), so the
# try should not happen -- "should": this script is how that is seen for a given computer.
#
# Read-only. It reads the log, the account's state and the lockout policy, and writes one JSON
# file. It changes nothing: no policy, no password, no browser.
#
# The Security log can be read by an administrator only. Open PowerShell as administrator
# (right-click the Start button > Terminal (Admin)), then, from the plugin's folder:
#
#   powershell -ExecutionPolicy Bypass -File scripts\security-log.ps1                 # before the first sign-in
#   powershell -ExecutionPolicy Bypass -File scripts\security-log.ps1 -Since "10:30"   # after it: anything new since then
#
# Without administrator rights it says so and exits with 2. A log that could not be read says
# nothing either way: it is not "no failures".
#
#   -SinceMinutes <n>   how far back to look (default 120)
#   -Since <time>       look from this time instead (anything DateTime.Parse takes)
#   -Out <file>         where to write (default: beside the plugin's list of browser starts)
param(
    [int]$SinceMinutes = 120,
    [string]$Since = '',
    [string]$Out = ''
)

$ErrorActionPreference = 'Stop'

$notRead = {
    param([string]$why)
    [Console]::Error.WriteLine("NOT READ: $why")
    [Console]::Error.WriteLine("A log that was not read is not 'no failures'. Run this from a PowerShell opened as administrator.")
    exit 2
}

$principal = [Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    & $notRead 'the Security log needs an administrator, and this PowerShell is not one.'
}

try {
    $from = if ($Since) { [datetime]::Parse($Since) } else { (Get-Date).AddMinutes(-$SinceMinutes) }
} catch {
    & $notRead "-Since is not a time PowerShell understands: $Since"
}

$events = @()
try {
    # "no events match" is thrown too, once the log can be read at all: that one is an empty list
    $events = @(Get-WinEvent -FilterHashtable @{ LogName = 'Security'; Id = 4625, 4740; StartTime = $from } -ErrorAction Stop)
} catch {
    if ($_.FullyQualifiedErrorId -notlike 'NoMatchingEventsFound*') {
        & $notRead ("the Security log would not be read: " + $_.Exception.Message)
    }
}

$rows = foreach ($e in $events) {
    [xml]$xml = $e.ToXml()
    $data = [ordered]@{}
    foreach ($d in $xml.Event.EventData.Data) {
        if ($d.Name) { $data[[string]$d.Name] = [string]$d.'#text' }
    }
    [ordered]@{ time = $e.TimeCreated.ToString('o'); id = $e.Id; record = $e.RecordId; data = $data }
}

$failed = @($rows | Where-Object { $_.id -eq 4625 })
$lockouts = @($rows | Where-Object { $_.id -eq 4740 })
$byProcess = @($failed | Group-Object { $_.data['ProcessName'] } | ForEach-Object { [ordered]@{ process = $_.Name; count = $_.Count } })

# the plugin's own note of when it started its window, to set the times beside
$workDir = if ($env:ANTDIGITAL_PLUGIN_DIR) {
    $env:ANTDIGITAL_PLUGIN_DIR
} elseif ($env:XDG_CACHE_HOME) {
    Join-Path $env:XDG_CACHE_HOME 'opencode-antdigital-auth'
} else {
    Join-Path $env:USERPROFILE '.cache\opencode-antdigital-auth'
}
$starts = @()
$launches = Join-Path $workDir 'browser-launches.jsonl'
if (Test-Path -LiteralPath $launches) {
    $starts = @(Get-Content -LiteralPath $launches -Tail 40 | Where-Object { $_.Trim() } | ForEach-Object { $_ | ConvertFrom-Json })
}

$account = (& net user $env:USERNAME 2>&1 | Out-String).Trim()
$policy = (& net accounts 2>&1 | Out-String).Trim()

if (-not $Out) {
    if (-not (Test-Path -LiteralPath $workDir)) { New-Item -ItemType Directory -Path $workDir -Force | Out-Null }
    $Out = Join-Path $workDir ('security-log-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.json')
}

$report = [ordered]@{
    readAt = (Get-Date).ToString('o')
    since = $from.ToString('o')
    computer = $env:COMPUTERNAME
    account = $env:USERNAME
    failedSignIns = $failed.Count
    lockouts = $lockouts.Count
    failedSignInsByProcess = $byProcess
    events = @($rows)
    accountState = $account
    lockoutPolicy = $policy
    browserStarts = $starts
    writtenTo = $Out
}
$report | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $Out -Encoding UTF8

[Console]::Out.WriteLine("Security log read. Since $($from.ToString('yyyy-MM-dd HH:mm:ss')):")
[Console]::Out.WriteLine("  failed sign-ins (4625): $($failed.Count)$(if ($byProcess) { ' -- ' + (($byProcess | ForEach-Object { "$($_.process) x$($_.count)" }) -join ', ') } else { '' })")
[Console]::Out.WriteLine("  lockouts (4740):        $($lockouts.Count)")
[Console]::Out.WriteLine("  the plugin started its window $($starts.Count) time(s) (see browserStarts in the file).")
[Console]::Out.WriteLine("Written to $Out")
[Console]::Out.WriteLine("A failed sign-in by a browser at the time of one of those starts is the empty-password try: stop, keep this file, and tell whoever looks after the computer.")
exit 0
