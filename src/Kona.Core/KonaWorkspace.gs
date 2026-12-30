package Kona.Core

import System
import System.IO
import System.Text.Json

/// User choices that persist between runs.
class KonaSettings {
    prop LibraryRoot string? { get; set; }

    /// Where originals are kept before Kona changes them. Defaults to a
    /// `Kona-backup` folder next to the library (same volume, outside it).
    prop BackupRoot string? { get; set; }

    prop Jobs int32 { get; set; }

    init() {
        Jobs = 4
    }

    func EffectiveBackupRoot() string? {
        if BackupRoot != nil {
            return BackupRoot
        }
        if LibraryRoot == nil {
            return nil
        }
        let parent = Path.GetDirectoryName(Path.TrimEndingDirectorySeparator(Path.GetFullPath(LibraryRoot)))
        return parent == nil ? nil : Path.Combine(parent, "Kona-backup")
    }
}

/// Kona's private folder: settings, inventories, plans, the artwork cache and run
/// results. `KONA_HOME` overrides the per-user default location.
class KonaWorkspace {
    prop Root string { get; }

    init(root string) {
        Root = Path.GetFullPath(root)
    }

    prop Inventories string -> Folder("inventories")

    prop Plans string -> Folder("plans")

    prop Runs string -> Folder("runs")

    prop ArtworkCache string -> Folder("artwork-cache")

    prop SettingsFile string -> Path.Combine(Root, "settings.json")

    prop HistoryFile string -> Path.Combine(Runs, "history.jsonl")

    func Folder(name string) string {
        let path = Path.Combine(Root, name)
        CreatePrivateDirectory(path)
        return path
    }

    func LoadSettings() KonaSettings {
        if !File.Exists(SettingsFile) {
            return KonaSettings()
        }
        let options = JsonSerializerOptions()
        options.PropertyNameCaseInsensitive = true
        return JsonSerializer.Deserialize[KonaSettings](File.ReadAllText(SettingsFile), options) ?? KonaSettings()
    }

    func SaveSettings(settings KonaSettings) {
        CreatePrivateDirectory(Root)
        let options = JsonSerializerOptions()
        options.WriteIndented = true
        options.PropertyNamingPolicy = JsonNamingPolicy.CamelCase
        let temp = SettingsFile + ".tmp"
        File.WriteAllText(temp, JsonSerializer.Serialize(settings, options))
        File.Move(temp, SettingsFile, true)
    }

    /// A new timestamped file name in `folder`, e.g. `inventory-20261230-120102.jsonl`.
    func NewFile(folder string, prefix string) string {
        return Path.Combine(folder, prefix + "-" + DateTime.Now.ToString("yyyyMMdd-HHmmss") + ".jsonl")
    }

    /// The newest `prefix-*.jsonl` in `folder`, or nil.
    func Latest(folder string, prefix string) string? {
        var latest string? = nil
        for file in Directory.GetFiles(folder, prefix + "-*.jsonl") {
            if latest == nil || String.CompareOrdinal(file, latest) > 0 {
                latest = file
            }
        }
        return latest
    }

    shared {
        func Default() KonaWorkspace {
            let custom = Environment.GetEnvironmentVariable("KONA_HOME")
            if !String.IsNullOrWhiteSpace(custom) {
                return KonaWorkspace(custom)
            }
            let home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile)
            if OperatingSystem.IsMacOS() {
                return KonaWorkspace(Path.Combine(home, "Library", "Application Support", "Kona"))
            }
            if OperatingSystem.IsWindows() {
                return KonaWorkspace(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "Kona"))
            }
            let data = Environment.GetEnvironmentVariable("XDG_DATA_HOME")
            return KonaWorkspace(Path.Combine(String.IsNullOrWhiteSpace(data) ? Path.Combine(home, ".local", "share") : data, "Kona"))
        }

        /// Inventories and plans list private file paths and tags, so keep them owner-only.
        func CreatePrivateDirectory(path string) {
            if OperatingSystem.IsWindows() {
                Directory.CreateDirectory(path)
            } else {
                Directory.CreateDirectory(path, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute)
            }
        }
    }
}
