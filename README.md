# Kona

Kona is a G# music library manager for local folders and mounted network shares. Start with a read-only inventory, then use it to plan tag, artwork, and audio-quality improvements. Kona can embed cover art with verified backups; it does not play music.

## Build and run

Install the .NET 11 SDK. The build restores the pinned [G# SDK](https://github.com/DavidObando/gsharp) and the NuGet packages.

```sh
dotnet build Kona.slnx -c Release
dotnet test Kona.slnx -c Release --no-build
dotnet run --project src/Kona.Cli.Host -c Release --no-build            # terminal UI
dotnet run --project src/Kona.Cli.Host -c Release --no-build -- --help  # commands
```

Started without arguments in a terminal, `kona` opens the terminal UI. From there you can set the library and backup folders, scan, review findings, and plan, preview, and apply cover art. The TUI shows progress, and Ctrl+C cancels after files in progress finish. Cover art can be applied only after a preview of the same plan with no failures, and only after you confirm.

The TUI keeps its settings, inventories, plans, cover cache, and run history in a private workspace. That is `~/Library/Application Support/Kona` on macOS, `%APPDATA%\Kona` on Windows, and `$XDG_DATA_HOME/Kona` on Linux; set `KONA_HOME` to use another folder. By default, originals are backed up to a `Kona-backup` folder next to the library, on the same volume but outside it.

## Project layout

Kona follows the split used by Oahu and Maui: UI-free libraries at the bottom, shared view models in the middle, and front-ends on top.

| Project | Role |
| --- | --- |
| `Kona.Media` | Work on one audio file: reading tags and stream properties, embedding covers, and verifying audio and metadata (including the MP4 sample tables). |
| `Kona.Library` | Work on a whole library: the scanner, inventory records, the audit, artwork plans, and `SafeFileEdit`, which backs up, stages, verifies, and replaces files. |
| `Kona.AppleMusic` | The macOS Music app bridge, run through `osascript`: reading the track list, matching tracks to files, and exporting covers. |
| `Kona.Core` | The workspace, settings, run history, and `KonaServices`, the operations every front-end calls. |
| `Kona.Presentation` | View models shared by the TUI and the future Goo desktop app, built on CommunityToolkit.Mvvm with no UI framework dependencies. |
| `Kona.Tui` | The Spectre.Console terminal UI in the dark Deck palette. |
| `Kona.Cli` | The commands. `CliRunner.TryRun` lets a desktop app accept the same commands before it opens its window. |
| `Kona.Cli.Host` | The `kona` executable. |

The tests are in `tests/`, with one xUnit project each for media, library, and CLI, plus `Kona.TestSupport` for the synthetic MP3, MP4, and PNG fixtures.

## Scan a library

```sh
dotnet build Kona.slnx -c Release
mkdir -p reports
(umask 077; dotnet run --project src/Kona.Cli.Host -c Release --no-build -- \
  scan "/path/to/Music" > reports/music-library.jsonl)
(umask 077; dotnet run --project src/Kona.Cli.Host -c Release --no-build -- \
  summarize reports/music-library.jsonl > reports/music-library-audit.md)
```

Use any accessible directory, including a mounted SMB share or a Windows UNC path. Write the output outside the music library to avoid changing the scanned tree. Keep inventories private: they include file paths and tags. The `reports/` directory is ignored by Git.

The JSON Lines output starts with a `header` and ends with a `summary`. Between them are `track`, `audioError`, or `directoryError` records with paths relative to the root, in no guaranteed order. A missing summary means the scan did not finish; `summarize` refuses incomplete inventories. Scan exit status `0` means directory traversal completed, even when individual audio files could not be read; `1` means some directories were unreadable, and `2` means an invalid invocation or fatal I/O error. Progress goes to standard error. Dot-prefixed entries and symbolic links or other reparse points are skipped. Audio metadata reads are limited to eight at a time by default; add `--jobs <1-32>` after the directory to tune concurrency.

| Signal | How to use it |
| --- | --- |
| Title, artist, album, album artist, track/disc number, year, genre | Find absent tags (`null` for text, `0` for unknown numbers) and inspect sort/grouping problems. |
| `artwork` and `sidecar` | `front` means there is an embedded image marked as front cover, `other` means embedded artwork with another or unspecified type, and `null` means none found. A sidecar is a same-folder `cover`, `folder`, `front`, or `albumart` image filename; it has not been validated. |
| Bitrate, codec description, sample rate, channels, bit depth, duration | Review sources and variants. `lowBitrateReview` flags reported rates below 192 kb/s in likely lossy MP3, M4A, AAC, and WMA files. It is not a sound-quality verdict or a cloud eligibility check. |
| `audioError` and `parserWarning` | Inspect unreadable, unsupported, or potentially damaged files. Successful parsing does not validate full audio playback. |

## Embed cover art

On macOS, `kona music plan-artwork` builds the plan from the Music app. It matches each library track to Music tracks by normalized title, artist, and album, with durations within two seconds. It then exports one cover per album folder into a cache and prints plan lines. Album folders with no Music artwork fall back to a same-folder cover image when one exists. `kona music match` prints the raw per-track matches, including cloud status:

```sh
(umask 077; dotnet run --project src/Kona.Cli.Host -c Release --no-build -- \
  music plan-artwork reports/music-library.jsonl --cache reports/artwork > reports/artwork-plan.jsonl)
```

`kona artwork` embeds a front cover into MP3 (ID3v2) and M4A files listed in a JSON Lines plan. Each plan line names a library-relative `path` and an `image` (JPEG or PNG; relative image paths resolve against the plan's folder):

```json
{"path": "Artist/Album/01 Song.m4a", "image": "/path/to/covers/album.jpg"}
```

```sh
# Dry run: reports which files would change.
dotnet run --project src/Kona.Cli.Host -c Release --no-build -- \
  artwork "/path/to/Music" plan.jsonl > artwork-dry-run.jsonl
# Apply, keeping verified copies of every original outside the library.
dotnet run --project src/Kona.Cli.Host -c Release --no-build -- \
  artwork "/path/to/Music" plan.jsonl --apply --backup "/path/to/Kona-backup/artwork" --jobs 4 > artwork-result.jsonl
```

Files that already have embedded artwork are skipped, so an interrupted run can be repeated. Ctrl+C or SIGTERM stops the run after the files in progress finish. JPEG covers are trimmed at their end-of-image marker before embedding, because trailing bytes stop some readers from recognizing the cover. For each file, Kona edits a local copy, then verifies it:

- Audio payload: for MP3, the bytes between the tags; for M4A, every sample reached through the sample tables, plus the timing and sample-size tables.
- Existing metadata: every ID3v2 frame or iTunes metadata item except the cover.
- Tag types and audio properties.
- The stored picture, which must match the image.

Before replacing anything, Kona writes the original to a hidden `.kona-*.backup` file in the backup folder, checks it by hash, and renames it into place. A hard kill can leave hidden `.kona-*` files behind; they are safe to delete when Kona is not running. It then stages the edited file next to the original under a hidden `.kona-*.tmp` name, checks it by hash, and swaps it in with a rename. Each result line reports `embedded`, `planned`, `skipped`, or `failed`; failed files are left untouched. Exit status `1` means some files failed, and `2` means an invalid invocation or plan. Don't run it while other apps are editing the same files.

## Where Kona is headed

Kona's desktop UI will follow the Goo-based **Deck** style of Oahu, Waikiki, and Maui: Barlow Condensed for headings, IBM Plex Sans for the interface, and IBM Plex Mono for technical data. The main workspace will put the library, findings, and a review queue ahead of playback controls. A `Kona.App` project would reference `Kona.Presentation` for the view models and `Kona.Cli` for command-line modes, as `Maui.App` does.

For artwork and metadata changes, start with a reviewable per-file plan and verify changes on copies before replacing originals. Confirm duplicates by audio or file identity rather than titles alone.

### Apple Music and iTunes Match

[Apple documents cloud downloads in Music](https://support.apple.com/en-us/108935). The macOS Music scripting dictionary exposes `cloud status`, `persistent ID`, `location`, and `download` for cloud items. Importing a track into Music does not establish that it is `matched` or that the downloadable version is an upgrade.

These properties can be read in bulk through JavaScript for Automation (`osascript -l JavaScript`), which takes under a second for a library of about 27,000 tracks. On a signed-in library, the `download` command saved a cloud-only `matched` track into Music's own media folder as a DRM-free 256 kb/s AAC file whose duration matched. The downloaded file had no embedded artwork, so add cover art separately.

Cloud-only tracks have no `location`, so a network-share library usually can't be correlated by path. Instead, compare normalized title, artist, and album, and require durations to agree within about two seconds. Filter to `matched` tracks. A `matched` source already stored as 256 kb/s AAC gains nothing from a download, and `uploaded` tracks download as the uploaded file. Stage downloads outside the library before replacing anything. Inspect codec, DRM status, duration, and recording/edition; do not replace lossless originals or assume that `uploaded` or `subscription` tracks are upgrades. Do not delete library tracks to force a redownload.
