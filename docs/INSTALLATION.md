# Installation

FictionWriter runs on 64-bit Windows 10 and 11. It has been tested on Windows 11 only; Windows 10 should work but has not been tried. It has not been tested on macOS or Linux, and there is no package for them.

It needs a web browser, about 250 MB of disk space, and nothing else. You do not need administrator rights.

## 1. Download

From the release page, take one of these:

- `FictionWriter-0.1.0-beta.3-Windows-x64-Setup.exe`, the installer. Best for most people.
- `FictionWriter-0.1.0-beta.3-Windows-x64.zip`, the portable package. It is only unpacked.

Take `SHA256SUMS.txt` as well.

## 2. Check the download

In the folder with the download, hold Shift, right-click an empty place and open PowerShell or Terminal there. Then type, with the name of your file:

```
Get-FileHash .\FictionWriter-0.1.0-beta.3-Windows-x64-Setup.exe
```

The long number must be the same as the one for that file in `SHA256SUMS.txt`. Capital letters do not matter. If it differs, delete the file and download it again.

## 3. Install

**Installer.** Open it. Windows may say that it protected your PC, because this beta is not digitally signed and few people have downloaded it. That message does not mean that something harmful was found, and it does not mean that the file is safe either. If the checksum was right and you want to go on, choose **More info**, then **Run anyway**. If your computer does not allow that, do not work around it. Do not switch off your antivirus or Windows security.

**Portable package.** Right-click the zip file, choose **Extract All**, and open `FictionWriter.cmd` in the new folder. Do not start it from inside the zip file.

**If your antivirus stops a file.** Leave it stopped, do not switch the protection off, and report it with the name of the antivirus and the name it gave the finding. Setup tries the new version before it changes anything, so a version you had before keeps working.

FictionWriter runs with the official, signed Node.js program and has no program file of its own besides the installer. When you open it, a small window may appear in the taskbar for a few seconds.

## Where things are

- The program: `%LOCALAPPDATA%\Programs\FictionWriter`, unless you chose another folder.
- Your settings, and AI keys if you chose to keep them: `%LOCALAPPDATA%\FictionWriter`. The portable package uses this folder too.
- Your library: the folder you chose. FictionWriter does not accept a new library inside the program's folder.

## Updating

FictionWriter does not look for updates by itself. When there is a new version, download its installer and open it. It closes the running program, puts the new version beside the old one, and switches over only when everything is unpacked. If the update is interrupted, the old version keeps working.

An update does not change your library. If a later version ever needs to change how books are stored, it will say so first, make a backup and ask you.

## Going back to the version before

Press Windows and R together, type this and press Enter:

```
"%LOCALAPPDATA%\Programs\FictionWriter\FictionWriter.cmd" --previous
```

## Uninstalling

Windows Settings, **Apps**, **Installed apps**, FictionWriter, **Uninstall**. Your library and your settings stay. For the portable package, close FictionWriter and delete its folder. Look first whether you have put anything of your own there.

To remove the settings and stored AI keys as well, delete the folder `%LOCALAPPDATA%\FictionWriter` afterwards.

## From the source, for technical readers

You need Node.js 24 and npm.

```
npm ci --ignore-scripts
npm run build
npm start
```
