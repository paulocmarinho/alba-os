# Alba OS

An operating system with its own interface, built from scratch. Underneath runs a minimal Linux (Arch) as
the engine; everything on screen is Alba's own: the lock screen, the desktop, the dock, the Control Center
and the apps. Programs from the Linux world (Firefox, store apps) open in real windows next to Alba's apps.

The interface is available in **Português (Brasil)** and **English** (Settings › Language and keyboard),
and is built so that more languages can be added.

## What works

| Part | What it does |
|---|---|
| Lock screen | Date, large clock and a real password check. Lock with **Ctrl+Alt+L** or **Super+L** |
| Desktop | Menu bar, dock with open programs, desktop icons you can drag, real windows (move, resize, snap, **Alt+Tab**) |
| Menu bar | Sound, network, Control Center, calendar with notifications |
| Search | **Super+Space**: apps, settings, files and calculations |
| **Files** | Folders, copy/cut/paste, drag and drop, Trash, USB drives |
| **Terminal** | A real terminal (bash) with Alba's own emulator |
| **Notes** | Open, edit and save text files (**Ctrl+S**) |
| **Settings** | Appearance, apps, accounts, network, sound, language and keyboard, about and updates |
| **Sleeve** | The music player ([paulocmarinho/sleeve](https://github.com/paulocmarinho/sleeve)), with Spotify control |
| **Alba Store** | Flathub apps, installed per user without a password |
| **Activity Monitor** | Apps and processes, CPU, memory, disk and network |
| **Installer** | Language, time zone, keyboard, disk and account |

## Get the ISO

Every ISO is published on the [Releases](https://github.com/paulocmarinho/alba-os/releases) page (tags
`iso-<version>-<build>`), downloadable without a GitHub account. To build a new one: **Actions › Build Alba
ISO › Run workflow** (40–60 minutes).

## Try it on Hyper-V

Create the VM (PowerShell as administrator, change the ISO path):

```powershell
$Name = "AlbaOS"
$Iso  = "C:\path\to\alba-os-0.10.0-x86_64.iso"
$Base = "C:\HyperV"

New-VM -Name $Name -Generation 2 -Path $Base -MemoryStartupBytes 4GB `
  -NewVHDPath "$Base\$Name\disk.vhdx" -NewVHDSizeBytes 32GB -SwitchName "Default Switch"
Set-VMMemory    -VMName $Name -DynamicMemoryEnabled $false
Set-VMProcessor -VMName $Name -Count 4
Set-VM          -Name $Name -AutomaticCheckpointsEnabled $false
Set-VMFirmware  -VMName $Name -EnableSecureBoot Off
Add-VMDvdDrive  -VMName $Name -Path $Iso
Set-VMFirmware  -VMName $Name -FirstBootDevice (Get-VMDvdDrive -VMName $Name)
Set-VMVideo     -VMName $Name -HorizontalResolution 1920 -VerticalResolution 1080 -ResolutionType Single
Start-VM -Name $Name
vmconnect.exe localhost $Name
```

Then choose **Alba OS** in the boot menu, follow the installer, click **Restart Now** and eject the ISO
(**Media › DVD Drive › Eject**). The boot menu always has **Alba OS (safe mode)**, which starts a plain text
login if the graphical session ever fails.

## Updates without reinstalling

Every change to `main` publishes an update package as a GitHub release (workflow **Publish Alba update**).
On an installed system, **Settings › About › Update All** downloads it, checks its SHA-256, replaces Alba's
files and reloads the interface; Linux packages and store apps are updated in the same step. A new ISO is
only needed for changes to the base system (Arch packages, drivers, boot).

## Repository layout

| Folder | What lives there |
|---|---|
| `server/alba_server/` | The system server (Python): HTTP/WebSocket API on 127.0.0.1 used by the interface |
| `shell/alba_shell/` | The shell (Python, GTK 4 + WebKitGTK): layer surfaces, app windows, login screen |
| `web/` | The interface (React + TypeScript), with the message catalogues in `web/src/i18n/messages/` |
| `system/` | Session scripts, the privileged helper `alba-admin`, installer, labwc, Plymouth, GRUB, polkit |
| `iso/` | archiso profile additions and `build-iso.sh` |
| `tests/` | Server unit tests (pytest) and system tests (session, package layout) |
| `docs/` | Engineering notes and the roadmap |

See [docs/ENGINEERING.md](docs/ENGINEERING.md) for the architecture, conventions and the roadmap.
