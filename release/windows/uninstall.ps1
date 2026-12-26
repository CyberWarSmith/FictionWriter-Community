# Removes FictionWriter for the current user. Windows runs this file from the list of installed programs.
# Only files that the installer wrote are deleted, by name. Libraries and anything else in the folder stay.
# Options: -Silent (no questions), -RemoveSettings (also deletes the settings and saved keys).
param([switch]$Silent, [switch]$RemoveSettings)
$ErrorActionPreference = 'Stop'
$programFolder = $PSScriptRoot.TrimEnd('\')
$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\FictionWriter'
Add-Type -AssemblyName System.Windows.Forms

function Show-Text([string]$Text, [string]$Buttons = 'OK', [string]$Icon = 'Information') {
    if ($Silent) { Write-Output $Text; return 'OK' }
    return [System.Windows.Forms.MessageBox]::Show($Text, 'FictionWriter', $Buttons, $Icon)
}
function Remove-OwnFile([string]$File) {
    foreach ($try in 1..20) {
        try { if ([IO.File]::Exists($File)) { [IO.File]::SetAttributes($File, 'Normal'); [IO.File]::Delete($File) }; return $true }
        catch { Start-Sleep -Milliseconds 150 }
    }
    return $false
}

$list = [IO.Path]::Combine($programFolder, 'installed-files.txt')
if (-not [IO.File]::Exists($list)) { $null = Show-Text 'The list of installed files is missing, so nothing was removed.' 'OK' 'Warning'; exit 6 }
$answer = Show-Text "Remove FictionWriter from this computer?`n`nYour library, with all your books, stays where it is. Your settings stay too, so that you can install FictionWriter again later." 'OKCancel' 'Question'
if ("$answer" -notmatch 'OK$') { exit 5 }

# Close the program first, if it is running.
$versionFile = [IO.Path]::Combine($programFolder, 'current.txt')
if ([IO.File]::Exists($versionFile)) {
    $node = [IO.Path]::Combine($programFolder, 'versions', [IO.File]::ReadAllText($versionFile).Trim(), 'runtime', 'node.exe')
    if ([IO.File]::Exists($node)) { try { $null = & $node ([IO.Path]::Combine($programFolder, 'start.mjs')) --stop /S } catch { } }
}

$left = 0
$folders = @{}
foreach ($line in [IO.File]::ReadAllLines($list) + 'current.txt' + 'previous.txt' + 'installed-files.txt') {
    if ($line.Trim() -eq '') { continue }
    $file = [IO.Path]::GetFullPath([IO.Path]::Combine($programFolder, $line.Trim()))
    if (-not $file.StartsWith("$programFolder\", [StringComparison]::OrdinalIgnoreCase)) { continue }
    for ($folder = [IO.Path]::GetDirectoryName($file); $folder.Length -gt $programFolder.Length; $folder = [IO.Path]::GetDirectoryName($folder)) { $folders[$folder] = $true }
    if (-not (Remove-OwnFile $file)) { $left++ }
}
[Environment]::CurrentDirectory = [IO.Path]::GetTempPath()
Set-Location -LiteralPath ([IO.Path]::GetTempPath())
foreach ($folder in @($folders.Keys | Sort-Object Length -Descending) + $programFolder) {
    try { if ([IO.Directory]::Exists($folder) -and [IO.Directory]::GetFileSystemEntries($folder).Length -eq 0) { [IO.Directory]::Delete($folder) } } catch { $left++ }
}

# A shortcut is removed only if it leads into this folder.
foreach ($place in 'Programs', 'DesktopDirectory') {
    $link = [IO.Path]::Combine([Environment]::GetFolderPath($place), 'FictionWriter.lnk')
    if ([IO.File]::Exists($link) -and [Text.Encoding]::Unicode.GetString([IO.File]::ReadAllBytes($link)).IndexOf("$programFolder\", [StringComparison]::OrdinalIgnoreCase) -lt 0) {
        # The text can also begin at an odd position in the file.
        $bytes = [IO.File]::ReadAllBytes($link)
        if ([Text.Encoding]::Unicode.GetString($bytes, 1, $bytes.Length - 1).IndexOf("$programFolder\", [StringComparison]::OrdinalIgnoreCase) -lt 0) { continue }
    }
    if (-not (Remove-OwnFile $link)) { $left++ }
}
if ((Test-Path $key) -and (Get-ItemProperty $key).InstallLocation -eq $programFolder) { Remove-Item $key -Recurse }

if ($RemoveSettings) {
    $data = $env:FICTIONWRITER_DATA
    if (-not $data) { $data = [IO.Path]::Combine([Environment]::GetFolderPath('LocalApplicationData'), 'FictionWriter') }
    foreach ($name in 'settings.json', 'running.json', 'last-problem.txt') { $null = Remove-OwnFile ([IO.Path]::Combine($data, $name)) }
    $keys = [IO.Path]::Combine($data, 'keys')
    if ([IO.Directory]::Exists($keys)) { foreach ($file in [IO.Directory]::GetFiles($keys, '*.dat')) { $null = Remove-OwnFile $file } }
}
if ($left -eq 0) { $null = Show-Text 'FictionWriter was removed. Your library is still where you put it.' }
else { $null = Show-Text "FictionWriter was removed, except for some files that were in use. You can delete the folder $programFolder after a restart. Look in it first." 'OK' 'Warning' }
exit 0
