# Kona

Kona is a G# music library manager for local folders and mounted network shares. Start with a read-only inventory; use it to plan tag, artwork, and audio-quality improvements. Kona does not play music or modify the library yet.

## Scan a library

Install the .NET 11 SDK. The build restores the pinned [G# SDK](https://github.com/DavidObando/gsharp) and TagLibSharp.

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

Run the end-to-end scanner check after building:

```sh
python3 tests/test_scan.py
```

## Where Kona is headed

Kona's desktop UI will follow the Goo-based **Deck** style of Oahu, Waikiki, and Maui: Barlow Condensed for headings, IBM Plex Sans for the interface, and IBM Plex Mono for technical data. The main workspace will put the library, findings, and a review queue ahead of playback controls. The first milestone is CLI-only.

For artwork and metadata changes, start with a reviewable per-file plan and verify changes on copies before replacing originals. Confirm duplicates by audio or file identity rather than titles alone.

### Apple Music and iTunes Match

[Apple documents cloud downloads in Music](https://support.apple.com/en-us/108935). The macOS Music scripting dictionary exposes `cloud status`, `persistent ID`, `location`, and `download` for cloud items. Importing a track into Music does not establish that it is `matched` or that the downloadable version is an upgrade.

These properties can be read in bulk through JavaScript for Automation (`osascript -l JavaScript`), which takes under a second for a library of about 27,000 tracks. On a signed-in library, the `download` command saved a cloud-only `matched` track into Music's own media folder as a DRM-free 256 kb/s AAC file whose duration matched. The downloaded file had no embedded artwork, so add cover art separately.

Cloud-only tracks have no `location`, so a network-share library usually can't be correlated by path. Instead, compare normalized title, artist, and album, and require durations to agree within about two seconds. Filter to `matched` tracks. A `matched` source already stored as 256 kb/s AAC gains nothing from a download, and `uploaded` tracks download as the uploaded file. Stage downloads outside the library before replacing anything. Inspect codec, DRM status, duration, and recording/edition; do not replace lossless originals or assume that `uploaded` or `subscription` tracks are upgrades. Do not delete library tracks to force a redownload.
