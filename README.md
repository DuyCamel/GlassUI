# GlassUI

Floating widget dock that replaces the Windows 10/11 taskbar (x64).

### [Download GlassUI for Windows](https://github.com/DuyCamel/GlassUI/releases/latest)

1. Under **Assets**, download the `_x64-setup.exe` file. New releases name it `GlassUI_<version>_x64-setup.exe`.
2. Run it. If SmartScreen warns you (the app is not signed), click **More info**, then **Run anyway**.
3. The bar appears at the bottom of the screen. Press **Ctrl + Alt + Shift + R** at any time to get the Windows taskbar back.

Close WinGlass before launching GlassUI if you have an earlier build. Windows lists GlassUI under its own name, and GlassUI reads the existing settings from the same local data folder.

![The GlassUI bar at the bottom of the screen](docs/winglass-dock.png)

Pinned and open apps, built-in search, music, calendar, AI usage, system stats, volume and clock in a single bar.

![Widgets: search, music, calendar, AI usage, CPU, volume, clock](docs/winglass-widgets.png)

## Supported systems (x64)

- **Windows 11** and **Windows 10**: every feature. Live liquid glass needs Windows 10 version 2004 or later; on older builds the dock keeps a frosted surface.
- **Windows 8.1**: experimental, not yet tested on a real PC. The dock starts with the frosted surface. It needs the WebView2 runtime (version 109, the last one for Windows 8.1) and the Universal C Runtime update (KB2999226).

## Verify the download

Each release's notes give the SHA-256 hash of the installers. To compare:

```powershell
Get-FileHash .\*_x64-setup.exe -Algorithm SHA256
```

## Good to know

- **Ctrl + Alt + Shift + R** restores the Windows taskbar at any time (also: right-click the dock › "Restore and quit").
- **Hide the dock automatically** (Settings › Dock): the bar hides when the cursor moves away and comes back at the bottom edge of any screen.
- Download new versions from [GlassUI Releases](https://github.com/DuyCamel/GlassUI/releases/latest).
- No telemetry. Your data stays in `%APPDATA%\winglass`.
- The app's interface is in English, French and 12 other languages (Settings › General).

## Build from source

Requirements: Windows 10/11 x64, Node 20+, Rust stable (MSVC), WebView2.

```bash
npm ci
npm run build                       # TypeScript check + bundle
cd src-tauri && cargo test --lib    # backend tests
cd .. && npm run tauri build        # NSIS installer in <target>/release/bundle/nsis/
npm run tauri dev                   # run in development
```

Standard release profile (`opt-level = "z"`, thin LTO, stripped symbols), no packer and no unusual linker options. The executable embeds a Windows manifest: `asInvoker` (never admin rights) and the supported Windows versions.

Stack: Tauri v2 (Rust, `windows` crate), React 19, TypeScript, Tailwind CSS v4, WebGL2.

## SGU Academic calendar

Keep a local SGU Academic MCP checkout and install its Python dependencies by running `py -3 -m pip install -r requirements.txt` from that checkout. A checkout named `SGU-Academic-MCP` next to GlassUI is detected automatically in development. You can also enter its path under **Settings → Calendar → SGU Academic → Data source settings**. [SGU Academic MCP](https://github.com/toansiuuu/sgu-academic-mcp)

Sign in with your SGU student ID and password, then click the Calendar tile to see today's classes, the week, exams, and grades. GlassUI refreshes every six hours while it is running and remembers your sign-in across restarts. The account's **…** menu offers manual sync and sign-out. Sign-out removes the stored credentials and academic data from GlassUI.

**Registration** shows the saved course groups and seat counts from the same six-hour SGU sync. Use **Open SGU portal** to submit an enrollment. **Chat** uses a signed-in local Codex, Claude Code or Gemini CLI. The attachment selector lets you share classes and exams, grades, or open groups with the selected agent.

The current chat is saved locally with Windows encryption and restored when you reopen GlassUI. GlassUI clears it after 30 minutes without a message or when you sign out of SGU.

## Antivirus transparency

An unsigned NSIS installer is sometimes flagged by one or two antivirus heuristics (false positive). These are the sensitive system APIs GlassUI uses, and why:

| API | Why | When |
|---|---|---|
| DXGI desktop duplication + `WDA_EXCLUDEFROMCAPTURE` | The liquid glass shows what is behind the dock. Frames stay in memory, never saved or sent. | Liquid glass theme or Settings open, Windows 10 2004+ |
| `SetWinEventHook` (out of process) | Know which window comes to the foreground, to hide the dock in front of a fullscreen game. | Always |
| `SetWindowsHookEx(WH_MOUSE_LL)`, read-only | Spot a click on a window's Minimize button for the window animation. | Only when window animations are on |
| `SendInput` | Ctrl+V to paste a clipboard item back, media keys, Windows key. | On a user click |
| `AddClipboardFormatListener` | Clipboard history. Copies from password managers are ignored. | Only with the Clipboard widget |
| Registry `NotifyIconSettings` / `TrayNotify\IconStreams` | List the hidden notification-area icons. | When the ^ chevron opens |
| SetupAPI, `DeviceIoControl` (disk number), `CM_Request_Device_EjectW` | List USB sticks and drives, "Safely remove hardware". Nothing is forced: a drive in use is refused. | Only with the Eject USB widget |

GlassUI never reads or writes another process's memory, injects no code and creates no remote threads. It connects to the services you configure, including Open-Meteo for weather by default. No telemetry.

## Code signing policy

Installers are normally built by GitHub Actions from this public repository (`.github/workflows/release.yml`). When an installer is rebuilt outside that workflow, the release notes give the source commit and the SHA-256 hash of each file.
GlassUI collects no personal data.
