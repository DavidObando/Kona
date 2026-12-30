package Kona.Core

import Kona.AppleMusic
import Kona.Library
import System
import System.Collections.Generic
import System.IO
import System.Text.Json
import System.Threading

/// Progress of a long operation. Total is 0 while unknown.
data class JobProgress(Phase string, Done int32, Total int32)

/// One finished operation in the run history.
data class RunRecord(Operation string, StartedUtc DateTime, FinishedUtc DateTime, Outcome string, Detail string, Output string?)

data class ScanResult(InventoryPath string, Summary ScanSummary)

data class ArtworkPlanResult(PlanPath string, Stats ArtworkPlanStats)

data class ArtworkRunResult(ResultPath string, Summary ArtworkSummary, Applied bool)

/// The operations every front-end (CLI, TUI, desktop app) runs. Each writes its
/// output into the workspace and records itself in the run history.
class KonaServices {
    prop Workspace KonaWorkspace { get; }

    prop Settings KonaSettings { get; }

    init(workspace KonaWorkspace) {
        Workspace = workspace
        Settings = workspace.LoadSettings()
    }

    func SaveSettings() {
        Workspace.SaveSettings(Settings)
    }

    func LatestInventory() string? -> Workspace.Latest(Workspace.Inventories, "inventory")

    func LatestArtworkPlan() string? -> Workspace.Latest(Workspace.Plans, "artwork")

    /// Scans the library into a new workspace inventory.
    func Scan(root string, progress Action[JobProgress]?, cancellation CancellationToken) ScanResult {
        let started = DateTime.UtcNow
        let directory = DirectoryInfo(Path.GetFullPath(root))
        if !directory.Exists || (directory.Attributes & FileAttributes.ReparsePoint) != 0 {
            throw DirectoryNotFoundException("Not an accessible library directory: " + directory.FullName)
        }
        let path = Workspace.NewFile(Workspace.Inventories, "inventory")
        let partial = path + ".partial"
        var summary ScanSummary
        {
            using let writer = StreamWriter(partial)
            writer.WriteLine(InventoryJson.Serialize(ScanHeader("header", 1, directory.FullName)))
            summary = LibraryScanner.Scan(
                directory,
                Settings.Jobs,
                (record object) -> writer.WriteLine(InventoryJson.Serialize(record)),
                (count int32) -> progress?.Invoke(JobProgress("Reading audio files", count, 0)),
                cancellation
            )
            writer.WriteLine(InventoryJson.Serialize(summary))
        }
        File.Move(partial, path)
        Record("scan", started, "completed", summary.Tracks.ToString() + " tracks, " + summary.Unreadable.ToString() + " unreadable", path)
        return ScanResult(path, summary)
    }

    func Audit(inventoryPath string) LibraryAudit -> LibraryAudit.Load(inventoryPath)

    /// Matches the inventory against the Music app, exports the needed covers into the
    /// artwork cache and writes a new artwork plan. macOS only.
    func PlanArtwork(inventoryPath string, progress Action[JobProgress]?, cancellation CancellationToken) ArtworkPlanResult {
        let started = DateTime.UtcNow
        let root = InventoryRoot(inventoryPath)
        progress?.Invoke(JobProgress("Reading the inventory", 0, 0))
        let tracks = InventoryReader.Tracks(inventoryPath)
        progress?.Invoke(JobProgress("Reading the Music library", 0, 0))
        let matcher = TrackMatcher(MusicApp.ReadTracks(cancellation))
        let groups = ArtworkPlanner.Group(tracks, matcher)
        let ids = SortedSet[string](StringComparer.Ordinal)
        for group in groups {
            if group.PersistentId != nil {
                ids.Add(group.PersistentId)
            }
        }
        let list = List[string](ids)
        MusicApp.ExportArtwork(
            list,
            Workspace.ArtworkCache,
            (done int32) -> progress?.Invoke(JobProgress("Exporting covers from Music", done, list.Count)),
            cancellation
        )
        let plan = ArtworkPlanner.Plan(groups, Workspace.ArtworkCache, root)
        let path = Workspace.NewFile(Workspace.Plans, "artwork")
        ArtworkPlan.Write(path, plan.Entries)
        Record("artwork-plan", started, "completed", plan.Stats.Planned.ToString() + " tracks planned", path)
        return ArtworkPlanResult(path, plan.Stats)
    }

    /// Runs an artwork plan against the library the inventory came from. Without
    /// `apply` it is a dry run; with it, originals go to the backup folder first.
    func RunArtwork(
        planPath string,
        root string,
        apply bool,
        progress Action[JobProgress]?,
        onResult Action[ArtworkResult]?,
        cancellation CancellationToken
    ) ArtworkRunResult {
        let started = DateTime.UtcNow
        let entries = ArtworkPlan.Read(Path.GetFullPath(root), planPath)
        var backup string? = nil
        if apply {
            let backupRoot = Settings.EffectiveBackupRoot() ?? throw InvalidOperationException("Set a backup folder first.")
            backup = Path.Combine(backupRoot, "artwork")
        }
        let path = Workspace.NewFile(Workspace.Runs, apply ? "artwork-apply" : "artwork-dry-run")
        var done = 0
        var summary ArtworkSummary
        {
            using let writer = StreamWriter(path)
            try {
                summary = ArtworkOperation.Run(
                    Path.GetFullPath(root),
                    entries,
                    backup,
                    Settings.Jobs,
                    (result ArtworkResult) -> {
                        writer.WriteLine(InventoryJson.Serialize(result))
                        done += 1
                        onResult?.Invoke(result)
                        progress?.Invoke(JobProgress(apply ? "Embedding covers" : "Checking covers", done, entries.Count))
                    },
                    cancellation
                )
            } catch (e OperationCanceledException) {
                writer.Flush()
                Record(apply ? "artwork-apply" : "artwork-dry-run", started, "cancelled", done.ToString() + " files processed", path)
                rethrow
            }
            writer.WriteLine(InventoryJson.Serialize(summary))
        }
        Record(
            apply ? "artwork-apply" : "artwork-dry-run",
            started,
            summary.Failed > 0 ? "completed with failures" : "completed",
            String.Format("{0} embedded, {1} planned, {2} skipped, {3} failed", summary.Embedded, summary.Planned, summary.Skipped, summary.Failed),
            path
        )
        return ArtworkRunResult(path, summary, apply)
    }

    /// The library folder recorded in an inventory's header.
    func InventoryRoot(inventoryPath string) string -> InventoryReader.Root(inventoryPath)

    func History() List[RunRecord] {
        let records = List[RunRecord]()
        if !File.Exists(Workspace.HistoryFile) {
            return records
        }
        let options = JsonSerializerOptions()
        options.PropertyNameCaseInsensitive = true
        for line in File.ReadLines(Workspace.HistoryFile) {
            if !String.IsNullOrWhiteSpace(line) {
                records.Add(JsonSerializer.Deserialize[RunRecord](line, options))
            }
        }
        return records
    }

    private func Record(operation string, started DateTime, outcome string, detail string, output string?) {
        let line = InventoryJson.Serialize(RunRecord(operation, started, DateTime.UtcNow, outcome, detail, output))
        lock this {
            File.AppendAllText(Workspace.HistoryFile, line + Environment.NewLine)
        }
    }
}
