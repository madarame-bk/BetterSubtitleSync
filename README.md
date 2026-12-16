# Better Subtitle Sync

A Jellyfin plugin that lets you sync subtitles by selecting the line you just heard.

![Subtitle selection in Jellyfin Web](demo/preview.jpg)

## Installation

Open **Dashboard → Plugins → Catalog** and use the settings button to add this repository.

```text
https://github.com/madarame-bk/BetterSubtitleSync/releases/latest/download/manifest.json
```

Install **Better Subtitle Sync** from the catalog, restart Jellyfin, then refresh your browser.
If you previously installed the userscript, disable it first.

## Usage

Select a text subtitle track and open **Sync subtitles** next to **CC**. Playback pauses while you choose a line.
Tap the line to align its start with the current frame, or scroll and press Enter. **Reset** clears the offset.
Changes apply to the current session and leave the subtitle file untouched.

## Compatibility

Supports the bundled web player on Jellyfin 10.11 and 12, including mobile browsers.
Native players, casting, image-based subtitles and burned-in captions are unsupported.

For a separately hosted web client, install the [userscript](better-subtitle-sync.user.js) in your browser.

## Development

Build with the .NET 10 SDK and PowerShell 7.2 or later.

```powershell
./build.ps1 -Repository madarame-bk/BetterSubtitleSync
```

Packages and the repository manifest are written to `dist/catalog/`.
Pushing a tag matching the project version runs the [release workflow](.github/workflows/publish.yml).

Open [the demo](demo/index.html) locally to try the picker. With Playwright, Chromium and WebKit installed,
run `node --test tests/preview.cjs`. Set `JELLYFIN_URL` and run `node --test tests/plugin.cjs` to check a running server.
