package Kona.Cli

import Kona.AppleMusic
import Kona.Core
import Kona.Library
import Kona.Presentation
import Kona.Tui
import System
import System.Collections.Generic
import System.IO
import System.Runtime.InteropServices
import System.Text.Json
import System.Threading

/// One command: its words, arguments, description and handler (given the remaining args).
data class CliCommand(Name string, Arguments string, Description string, Run Func[[]string, int32])

/// Command-line modes shared by every front-end. The `kona` executable calls
/// RunStandalone; a desktop app's Main calls TryRun first and starts its UI only
/// when it returns nil. Exit codes: 0 success, 1 partial failure, 2 invalid
/// invocation or fatal error.
class CliRunner {
    shared {
        func Commands() []CliCommand {
            return []CliCommand{
                CliCommand("scan", "<library-directory> [--jobs <1-32>]", "Write a read-only JSON Lines inventory of a library to stdout", (a []string) -> Scan(a)),
                CliCommand("summarize", "<inventory.jsonl>", "Print the Markdown cleanup audit of an inventory", (a []string) -> Summarize(a)),
                CliCommand("artwork", "<library-directory> <plan.jsonl> [--apply --backup <directory>] [--jobs <1-32>]", "Embed planned cover art (dry run unless --apply)", (a []string) -> Artwork(a)),
                CliCommand("music match", "<inventory.jsonl>", "Match inventory tracks to the Music app library (macOS)", (a []string) -> MusicMatch(a)),
                CliCommand("music plan-artwork", "<inventory.jsonl> [--cache <directory>]", "Export covers from the Music app and print an artwork plan (macOS)", (a []string) -> MusicPlanArtwork(a)),
                CliCommand("tui", "", "Open the terminal UI (the default in an interactive terminal)", (a []string) -> Tui()),
                CliCommand("--smoke-test", "", "Check that startup works (workspace, settings, view models)", (a []string) -> SmokeTest()),
            }
        }

        func Usage() string {
            let sb = System.Text.StringBuilder()
            sb.AppendLine("Usage: kona <command> [arguments]")
            sb.AppendLine("")
            sb.AppendLine("Commands:")
            for command in Commands() {
                sb.AppendLine("  " + command.Name.PadRight(20) + command.Description)
                if command.Arguments != "" {
                    sb.AppendLine("  " + "".PadRight(20) + "kona " + command.Name + " " + command.Arguments)
                }
            }
            sb.AppendLine("  " + "--help, -h".PadRight(20) + "Show this help")
            return sb.ToString()
        }

        /// Runs the command named in `args`; nil when there is none (a desktop app
        /// then starts its UI).
        func TryRun(args []string) int32? {
            if args.Length == 0 {
                return nil
            }
            if args.Length == 1 && (args[0] == "--help" || args[0] == "-h") {
                Console.WriteLine(Usage())
                return 0
            }
            for command in Commands() {
                let words = command.Name.Split(' ')
                if args.Length >= words.Length && Matches(args, words) {
                    let rest = args[words.Length..]
                    try {
                        return command.Run(rest)
                    } catch (e Exception) when(e is IOException || e is UnauthorizedAccessException || e is ArgumentException || e is InvalidOperationException) {
                        Console.Error.WriteLine(e.Message)
                        return 2
                    }
                }
            }
            Console.Error.WriteLine(Usage())
            return 2
        }

        /// The `kona` executable: the TUI when started bare in a terminal, otherwise a command.
        func RunStandalone(args []string) int32 {
            if args.Length == 0 {
                if Console.IsInputRedirected || Console.IsOutputRedirected {
                    Console.Error.WriteLine(Usage())
                    return 2
                }
                return Tui()
            }
            return TryRun(args) ?? 2
        }

        private func Matches(args []string, words []string) bool {
            var i = 0
            while i < words.Length {
                if args[i] != words[i] {
                    return false
                }
                i += 1
            }
            return true
        }

        /// Splits `rest` into positional arguments and parses --jobs, --apply,
        /// --backup and --cache where `allowed` lists them. Nil means invalid.
        private func Parse(rest []string, positional int32, allowed []string)(Positional List[string], Jobs int32, Apply bool, Backup string?, Cache string?)? {
            let values = List[string]()
            var jobs = 8
            var apply = false
            var backup string? = nil
            var cache string? = nil
            var i = 0
            while i < rest.Length {
                let arg = rest[i]
                if arg == "--jobs" && Array.IndexOf(allowed, arg) >= 0 && i + 1 < rest.Length &&
                    Int32.TryParse(rest[i + 1], &jobs) && jobs >= 1 && jobs <= 32 {
                    i += 2
                } else if arg == "--backup" && Array.IndexOf(allowed, arg) >= 0 && i + 1 < rest.Length && backup == nil {
                    backup = rest[i + 1]
                    i += 2
                } else if arg == "--cache" && Array.IndexOf(allowed, arg) >= 0 && i + 1 < rest.Length && cache == nil {
                    cache = rest[i + 1]
                    i += 2
                } else if arg == "--apply" && Array.IndexOf(allowed, arg) >= 0 && !apply {
                    apply = true
                    i += 1
                } else if !arg.StartsWith("--", StringComparison.Ordinal) && values.Count < positional {
                    values.Add(arg)
                    i += 1
                } else {
                    return nil
                }
            }
            if values.Count != positional {
                return nil
            }
            return (values, jobs, apply, backup, cache)
        }

        private func Invalid() int32 {
            Console.Error.WriteLine(Usage())
            return 2
        }

        private func LibraryDirectory(path string) DirectoryInfo? {
            let directory = DirectoryInfo(Path.GetFullPath(path))
            if !directory.Exists || (directory.Attributes & FileAttributes.ReparsePoint) != 0 {
                Console.Error.WriteLine("Not an accessible library directory: " + directory.FullName)
                return nil
            }
            return directory
        }

        private func Scan(rest []string) int32 {
            guard let parsed = Parse(rest, 1, []string{"--jobs"}) else {
                return Invalid()
            }
            guard let directory = LibraryDirectory(parsed.Positional[0]) else {
                return 2
            }
            Console.WriteLine(InventoryJson.Serialize(ScanHeader("header", 1, directory.FullName)))
            let summary = LibraryScanner.Scan(
                directory,
                parsed.Jobs,
                (record object) -> Console.WriteLine(InventoryJson.Serialize(record)),
                (count int32) -> Console.Error.WriteLine("Scanned {0} audio files...", count),
                CancellationToken.None
            )
            Console.WriteLine(InventoryJson.Serialize(summary))
            Console.Error.WriteLine("{0} inventoried; {1} audio errors; {2} directory errors.", summary.Tracks, summary.Unreadable, summary.DirectoryErrors)
            return summary.DirectoryErrors > 0 ? 1 : 0
        }

        private func Summarize(rest []string) int32 {
            guard let parsed = Parse(rest, 1, []string{}) else {
                return Invalid()
            }
            try {
                Console.Write(LibraryAudit.Load(Path.GetFullPath(parsed.Positional[0])).Markdown())
                return 0
            } catch (e Exception) when(
                e is InvalidDataException ||
                    e is JsonException ||
                    e is KeyNotFoundException ||
                    e is InvalidOperationException ||
                    e is FormatException
            ) {
                Console.Error.WriteLine("Invalid inventory: " + e.Message)
                return 2
            }
        }

        private func Artwork(rest []string) int32 {
            guard let parsed = Parse(rest, 2, []string{"--jobs", "--apply", "--backup"}) else {
                return Invalid()
            }
            if parsed.Apply != (parsed.Backup != nil) {
                return Invalid()
            }
            guard let directory = LibraryDirectory(parsed.Positional[0]) else {
                return 2
            }
            let backup string? = parsed.Backup == nil ? nil : Path.GetFullPath(parsed.Backup)
            var entries List[ArtworkEntry]
            try {
                entries = ArtworkPlan.Read(directory.FullName, Path.GetFullPath(parsed.Positional[1]))
            } catch (e PlanException) {
                Console.Error.WriteLine(e.Message)
                return 2
            }
            var done = 0
            var summary ArtworkSummary
            using let cancel = CancellationTokenSource()
            // Ctrl+C or SIGTERM stops new files; files in progress finish so none is left half-done.
            let stop = ConsoleCancelEventHandler((sender object?, e ConsoleCancelEventArgs) -> {
                e.Cancel = true
                Console.Error.WriteLine("Stopping after the files in progress...")
                cancel.Cancel()
            })
            Console.CancelKeyPress += stop
            using let terminate = PosixSignalRegistration.Create(PosixSignal.SIGTERM, (context PosixSignalContext) -> {
                context.Cancel = true
                Console.Error.WriteLine("Stopping after the files in progress...")
                cancel.Cancel()
            })
            try {
                summary = ArtworkOperation.Run(
                    directory.FullName,
                    entries,
                    backup,
                    parsed.Jobs,
                    (result ArtworkResult) -> {
                        Console.WriteLine(InventoryJson.Serialize(result))
                        done += 1
                        if done % 100 == 0 {
                            Console.Error.WriteLine("Processed {0} of {1} files...", done, entries.Count)
                        }
                    },
                    cancel.Token
                )
            } catch (e PlanException) {
                Console.Error.WriteLine(e.Message)
                return 2
            } catch (e OperationCanceledException) {
                Console.Error.WriteLine("Stopped after {0} of {1} files; run the same command again to continue.", done, entries.Count)
                return 1
            } finally {
                Console.CancelKeyPress -= stop
            }
            Console.WriteLine(InventoryJson.Serialize(summary))
            Console.Error.WriteLine(String.Format("{0} embedded; {1} planned; {2} skipped; {3} failed.", summary.Embedded, summary.Planned, summary.Skipped, summary.Failed))
            return summary.Failed > 0 ? 1 : 0
        }

        private func MusicMatch(rest []string) int32 {
            guard let parsed = Parse(rest, 1, []string{}) else {
                return Invalid()
            }
            let tracks = InventoryReader.Tracks(Path.GetFullPath(parsed.Positional[0]))
            let matcher = TrackMatcher(MusicApp.ReadTracks(CancellationToken.None))
            for track in tracks {
                let match = matcher.Match(track)
                let ids = List[string]()
                for candidate in match.Candidates {
                    ids.Add(candidate.PersistentId)
                }
                Console.WriteLine(
                    JsonSerializer.Serialize(
                        MatchRecord("match", match.Path, track.BitrateKbps, track.LowBitrateReview, match.Tier, match.CloudStatus, ids),
                        InventoryJson.Options
                    )
                )
            }
            return 0
        }

        private func MusicPlanArtwork(rest []string) int32 {
            guard let parsed = Parse(rest, 1, []string{"--cache"}) else {
                return Invalid()
            }
            let inventory = Path.GetFullPath(parsed.Positional[0])
            let cache = Path.GetFullPath(parsed.Cache ?? KonaWorkspace.Default().ArtworkCache)
            let root = InventoryReader.Root(inventory)
            let tracks = InventoryReader.Tracks(inventory)
            Console.Error.WriteLine("Reading the Music library...")
            let groups = ArtworkPlanner.Group(tracks, TrackMatcher(MusicApp.ReadTracks(CancellationToken.None)))
            let ids = SortedSet[string](StringComparer.Ordinal)
            for group in groups {
                if group.PersistentId != nil {
                    ids.Add(group.PersistentId)
                }
            }
            let list = List[string](ids)
            MusicApp.ExportArtwork(list, cache, (done int32) -> Console.Error.WriteLine("Exported {0} of {1} covers...", done, list.Count), CancellationToken.None)
            let plan = ArtworkPlanner.Plan(groups, cache, root)
            for entry in plan.Entries {
                Console.WriteLine(JsonSerializer.Serialize(entry, InventoryJson.Options))
            }
            let s = plan.Stats
            Console.Error.WriteLine(String.Format("{0} planned ({1} from Music, {2} from folder images); {3} without a source; {4} groups.", s.Planned, s.FromMusic, s.FromSidecar, s.WithoutSource, s.Groups))
            return 0
        }

        private func Tui() int32 {
            return TuiHost.Run(ShellViewModel(KonaServices(KonaWorkspace.Default())))
        }

        private func SmokeTest() int32 {
            let root = Path.Combine(Path.GetTempPath(), "kona-smoke-" + Guid.NewGuid().ToString("N"))
            try {
                let shell = ShellViewModel(KonaServices(KonaWorkspace(root)))
                shell.Library.LibraryRoot = root
                shell.Refresh()
                if shell.Sections.Length == 0 || shell.Library.BackupRoot == nil || shell.Library.InventoryPath != nil {
                    Console.Error.WriteLine("Smoke test failed.")
                    return 1
                }
                Console.WriteLine("Kona smoke test passed.")
                return 0
            } finally {
                if Directory.Exists(root) {
                    Directory.Delete(root, true)
                }
            }
        }
    }
}

/// One `kona music match` line: a library file and the Music tracks it matched.
data class MatchRecord(
    Type string,
    Path string,
    BitrateKbps int32,
    LowBitrateReview bool,
    Tier string,
    CloudStatus string?,
    PersistentIds List[string]
)
