#Requires -RunAsAdministrator
[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string] $Database,
    [string] $Supplement,
    [string] $PublishDirectory = (Join-Path $PSScriptRoot '..\.catalog.local\service'),
    [string] $TokenFile
)

$ErrorActionPreference = 'Stop'
$name = 'WeListCatalog'
$publishPath = (Resolve-Path -LiteralPath $PublishDirectory).Path
$databasePath = (Resolve-Path -LiteralPath $Database).Path
$supplementPath = if ($Supplement) { (Resolve-Path -LiteralPath $Supplement).Path }
$executable = Join-Path $publishPath 'WeList.Catalog.exe'
$settingsPath = Join-Path $publishPath 'appsettings.Production.json'
if (!(Test-Path -LiteralPath $executable -PathType Leaf) -or
    !(Test-Path -LiteralPath $databasePath -PathType Leaf)) {
    throw 'Publish the catalog service and build a verified database before installing.'
}
$service = Get-CimInstance Win32_Service -Filter "Name='$name'"
$binaryPath = '"{0}"' -f $executable
if ($service -and ($service.PathName -ne $binaryPath -or $service.StartName -ne 'NT AUTHORITY\LocalService')) {
    throw 'The existing WeListCatalog service uses a different executable or account.'
}

if ($TokenFile) {
    $token = (Get-Content -LiteralPath $TokenFile -Raw).Trim()
} elseif (Test-Path -LiteralPath $settingsPath -PathType Leaf) {
    $token = (Get-Content -LiteralPath $settingsPath -Raw | ConvertFrom-Json).Catalog.Token
} else {
    $token = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLowerInvariant()
}
if ($token -notmatch '^[a-fA-F0-9]{64}$') {
    throw 'The catalog token must be 64 hexadecimal characters.'
}

# Protect the file before writing the token. LocalService needs read access only.
if (!(Test-Path -LiteralPath $settingsPath)) {
    [void](New-Item -ItemType File -Path $settingsPath)
}
$acl = [Security.AccessControl.FileSecurity]::new()
$acl.SetAccessRuleProtection($true, $false)
$operator = [Security.Principal.WindowsIdentity]::GetCurrent().User
foreach ($principal in @($operator, [Security.Principal.SecurityIdentifier]::new('S-1-5-32-544'))) {
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($principal, 'FullControl', 'Allow'))
}
$localService = [Security.Principal.SecurityIdentifier]::new('S-1-5-19')
$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($localService, 'Read', 'Allow'))
Set-Acl -LiteralPath $settingsPath -AclObject $acl
$catalog = @{ Database = $databasePath; Token = $token }
if ($supplementPath) { $catalog.Supplement = $supplementPath }
foreach ($path in @($databasePath, $supplementPath) | Where-Object { $_ }) {
    & icacls.exe $path /grant '*S-1-5-19:(R)' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Could not grant the service account read access to $path." }
}
@{ Catalog = $catalog } |
    ConvertTo-Json -Depth 3 | Set-Content -LiteralPath $settingsPath -Encoding utf8

if (!$service) {
    $credential = [PSCredential]::new('NT AUTHORITY\LocalService', [Security.SecureString]::new())
    New-Service -Name $name -BinaryPathName $binaryPath -Credential $credential -StartupType Automatic |
        Out-Null
}
& sc.exe failure $name reset= 86400 actions= restart/5000/restart/15000/restart/60000 | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Could not configure Windows Service restart recovery.' }
if ((Get-Service -Name $name).Status -eq 'Running') {
    Restart-Service -Name $name
} else {
    Start-Service -Name $name
}
Get-Service -Name $name | Select-Object Name, Status
