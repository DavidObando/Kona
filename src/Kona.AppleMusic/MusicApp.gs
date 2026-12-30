package Kona.AppleMusic

import System
import System.Collections.Generic
import System.Diagnostics
import System.IO
import System.Text
import System.Text.Json
import System.Threading
import System.Threading.Tasks

/// One track in the Music app's library. Cloud-only tracks have no local file.
/// CloudStatus is Music's word: "matched", "uploaded", "purchased", "subscription", ...
data class MusicTrack(
    PersistentId string,
    Name string,
    Artist string,
    Album string,
    DurationSeconds float64,
    BitRate int32,
    Kind string,
    CloudStatus string
)

/// Talks to the macOS Music app through osascript. Every call fails with
/// InvalidOperationException off macOS or when Music refuses the request.
class MusicApp {
    shared {
        prop IsAvailable bool -> OperatingSystem.IsMacOS()

        /// All library tracks, read in one bulk request (under a second for ~27,000 tracks).
        func ReadTracks(cancellation CancellationToken) List[MusicTrack] {
            let script = "const t = Application('Music').libraryPlaylists[0].tracks;\n" +
                "JSON.stringify({id: t.persistentID(), name: t.name(), artist: t.artist(), album: t.album(), " +
                "duration: t.duration(), bitRate: t.bitRate(), kind: t.kind(), cloud: t.cloudStatus()})"
            let output = Run([]string{"-l", "JavaScript", "-e", script}, cancellation)
            using let doc = JsonDocument.Parse(output)
            let root = doc.RootElement
            let ids = root.GetProperty("id")
            let tracks = List[MusicTrack](ids.GetArrayLength())
            var i = 0
            while i < ids.GetArrayLength() {
                tracks.Add(
                    MusicTrack(
                        ids[i].GetString() ?? "",
                        Text(root.GetProperty("name")[i]),
                        Text(root.GetProperty("artist")[i]),
                        Text(root.GetProperty("album")[i]),
                        Number(root.GetProperty("duration")[i]),
                        Int32(Number(root.GetProperty("bitRate")[i])),
                        Text(root.GetProperty("kind")[i]),
                        Text(root.GetProperty("cloud")[i])
                    )
                )
                i += 1
            }
            return tracks
        }

        /// Saves the first artwork of each track into `folder` as `<persistentId>.img`
        /// (JPEG or PNG bytes, as Music stores them). Tracks without artwork are
        /// skipped; existing files are kept. Returns how many images are now present.
        func ExportArtwork(ids IReadOnlyList[string], folder string, progress Action[int32]?, cancellation CancellationToken) int32 {
            Directory.CreateDirectory(folder)
            let script = Path.Combine(Path.GetTempPath(), "kona-export-artwork-" + Guid.NewGuid().ToString("N") + ".applescript")
            let list = Path.Combine(Path.GetTempPath(), "kona-artwork-ids-" + Guid.NewGuid().ToString("N") + ".txt")
            File.WriteAllText(script, ExportScript)
            try {
                var done = 0
                var present = 0
                let pending = List[string]()
                for id in ids {
                    if File.Exists(Path.Combine(folder, id + ".img")) {
                        present += 1
                    } else {
                        pending.Add(id)
                    }
                }
                done = ids.Count - pending.Count
                progress?.Invoke(done)
                var start = 0
                while start < pending.Count {
                    cancellation.ThrowIfCancellationRequested()
                    let count = Math.Min(50, pending.Count - start)
                    File.WriteAllLines(list, pending.GetRange(start, count))
                    let output = Run([]string{script, folder, list}, cancellation)
                    present += Int32.Parse(output.Trim())
                    start += count
                    done += count
                    progress?.Invoke(done)
                }
                return present
            } finally {
                File.Delete(script)
                if File.Exists(list) {
                    File.Delete(list)
                }
            }
        }

        private func Text(value JsonElement) string {
            return value.ValueKind == JsonValueKind.String ? value.GetString() ?? "" : ""
        }

        private func Number(value JsonElement) float64 {
            return value.ValueKind == JsonValueKind.Number ? value.GetDouble() : 0.0
        }

        private func Run(arguments []string, cancellation CancellationToken) string {
            if !IsAvailable {
                throw InvalidOperationException("The Music app bridge is only available on macOS.")
            }
            let info = ProcessStartInfo("/usr/bin/osascript")
            for argument in arguments {
                info.ArgumentList.Add(argument)
            }
            info.RedirectStandardOutput = true
            info.RedirectStandardError = true
            info.UseShellExecute = false
            using let process = Process.Start(info) ?? throw InvalidOperationException("osascript could not be started.")
            let output = process.StandardOutput.ReadToEndAsync(cancellation)
            let error = process.StandardError.ReadToEndAsync(cancellation)
            try {
                process.WaitForExitAsync(cancellation).GetAwaiter().GetResult()
            } catch (e OperationCanceledException) {
                process.Kill(true)
                rethrow
            }
            if process.ExitCode != 0 {
                throw InvalidOperationException("Music did not complete the request: " + error.GetAwaiter().GetResult().Trim())
            }
            return output.GetAwaiter().GetResult()
        }

        private const ExportScript string = "on run argv\n" +
            "\tset outDir to item 1 of argv\n" +
            "\tset ids to paragraphs of (read POSIX file (item 2 of argv) as «class utf8»)\n" +
            "\tset n to 0\n" +
            "\trepeat with pid in ids\n" +
            "\t\tset pid to pid as text\n" +
            "\t\tif pid is not \"\" then\n" +
            "\t\t\tset d to missing value\n" +
            "\t\t\ttry\n" +
            "\t\t\t\ttell application \"Music\"\n" +
            "\t\t\t\t\tset t to first track of library playlist 1 whose persistent ID is pid\n" +
            "\t\t\t\t\tif (count of artworks of t) > 0 then set d to raw data of artwork 1 of t\n" +
            "\t\t\t\tend tell\n" +
            "\t\t\tend try\n" +
            "\t\t\tif d is not missing value then\n" +
            "\t\t\t\tset p to outDir & \"/\" & pid & \".img\"\n" +
            "\t\t\t\tset f to open for access POSIX file (p & \".part\") with write permission\n" +
            "\t\t\t\tset eof f to 0\n" +
            "\t\t\t\twrite d to f\n" +
            "\t\t\t\tclose access f\n" +
            "\t\t\t\tdo shell script \"mv -f \" & quoted form of (p & \".part\") & \" \" & quoted form of p\n" +
            "\t\t\t\tset n to n + 1\n" +
            "\t\t\tend if\n" +
            "\t\tend if\n" +
            "\tend repeat\n" +
            "\treturn n\n" +
            "end run\n"
    }
}
