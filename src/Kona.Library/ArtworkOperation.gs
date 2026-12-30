package Kona.Library

import Kona.Media
import System
import System.Collections.Generic
import System.IO
import System.Text.Json
import System.Threading
import System.Threading.Tasks

/// One plan line: a library-relative audio file and the cover image to embed.
data class ArtworkEntry(Path string, Image string)

/// One result line. Status is "embedded", "planned", "skipped" or "failed".
data class ArtworkResult(Type string, Path string, Status string, Message string?)

data class ArtworkSummary(Type string, Embedded int32, Planned int32, Skipped int32, Failed int32)

/// A plan that cannot be used as written; nothing has been changed.
class PlanException : Exception {
    init(message string) : base(message) {
    }
}

class ArtworkPlan {
    shared {
        /// Reads and validates a JSON Lines artwork plan. Relative image paths resolve
        /// against the plan's folder. Throws PlanException for unsafe or malformed plans.
        func Read(root string, planPath string) List[ArtworkEntry] {
            let entries = List[ArtworkEntry]()
            let seen = HashSet[string](StringComparer.OrdinalIgnoreCase)
            let planDirectory = Path.GetDirectoryName(Path.GetFullPath(planPath)) ?? root
            var line = 0
            for text in File.ReadLines(planPath) {
                line += 1
                if String.IsNullOrWhiteSpace(text) {
                    continue
                }
                var path string? = nil
                var image string? = nil
                try {
                    using let document = JsonDocument.Parse(text)
                    var value JsonElement
                    if document.RootElement.TryGetProperty("path", &value) && value.ValueKind == JsonValueKind.String {
                        path = value.GetString()
                    }
                    if document.RootElement.TryGetProperty("image", &value) && value.ValueKind == JsonValueKind.String {
                        image = value.GetString()
                    }
                } catch (e JsonException) {
                    throw PlanException("Plan line " + line.ToString() + ": " + e.Message)
                }
                if path == nil || image == nil || String.IsNullOrWhiteSpace(image) || !IsPlainRelativePath(path) {
                    throw PlanException("Plan line " + line.ToString() + ": expected a plain relative \"path\" and an \"image\".")
                }
                let full = Path.GetFullPath(Path.Combine(root, path))
                let relative = Path.GetRelativePath(root, full)
                if !IsPlainRelativePath(relative) {
                    throw PlanException("Plan line " + line.ToString() + ": path leaves the library: " + path)
                }
                if !seen.Add(full) {
                    throw PlanException("Plan line " + line.ToString() + ": duplicate path: " + path)
                }
                entries.Add(ArtworkEntry(relative, Path.GetFullPath(image, planDirectory)))
            }
            return entries
        }

        func Write(path string, entries IEnumerable[ArtworkEntry]) {
            let options = JsonSerializerOptions()
            options.PropertyNamingPolicy = JsonNamingPolicy.CamelCase
            using let writer = StreamWriter(path)
            for entry in entries {
                writer.WriteLine(JsonSerializer.Serialize(entry, options))
            }
        }

        func IsPlainRelativePath(path string) bool {
            if path.Length == 0 || Path.IsPathRooted(path) {
                return false
            }
            for part in path.Split('/', '\\') {
                if part.Length == 0 || part == "." || part == ".." {
                    return false
                }
            }
            return true
        }
    }
}

/// Embeds plan covers into library files, `jobs` at a time. Without a backup
/// folder it is a dry run that only reports what would change.
class ArtworkOperation {
    shared {
        /// Each result goes to `onResult` one at a time. Cancelling stops new files;
        /// files already in progress finish (each replacement is all-or-nothing)
        /// and then OperationCanceledException is thrown.
        func Run(
            root string,
            entries IReadOnlyList[ArtworkEntry],
            backup string?,
            jobs int32,
            onResult Action[ArtworkResult],
            cancellation CancellationToken
        ) ArtworkSummary {
            if backup != nil && (SafeFileEdit.IsWithin(backup, root) || SafeFileEdit.IsWithin(root, backup)) {
                throw PlanException("The backup folder must be outside the library: " + backup)
            }
            var embedded = 0
            var planned = 0
            var skipped = 0
            var failed = 0
            let gate = Object()
            let parallel = ParallelOptions(){MaxDegreeOfParallelism = jobs, CancellationToken = cancellation}
            Parallel.For(
                0,
                entries.Count,
                parallel,
                (i int32) -> {
                    let result = Process(root, entries[i], backup)
                    if result.Status == "embedded" {
                        Interlocked.Increment(&embedded)
                    } else if result.Status == "planned" {
                        Interlocked.Increment(&planned)
                    } else if result.Status == "skipped" {
                        Interlocked.Increment(&skipped)
                    } else {
                        Interlocked.Increment(&failed)
                    }
                    lock gate {
                        onResult(result)
                    }
                }
            )
            return ArtworkSummary("summary", embedded, planned, skipped, failed)
        }

        func Process(root string, entry ArtworkEntry, backup string?) ArtworkResult {
            try {
                let outcome = Embed(root, entry, backup)
                return ArtworkResult("artwork", entry.Path, outcome.Status, outcome.Message)
            } catch (e Exception) when(AudioReader.IsFileFailure(e)) {
                return ArtworkResult("artwork", entry.Path, "failed", e.Message)
            }
        }

        private func Embed(root string, entry ArtworkEntry, backup string?) EditOutcome {
            let source = FileInfo(Path.Combine(root, entry.Path))
            if !source.Exists {
                return SafeFileEdit.Failed("Audio file not found.")
            }
            if SafeFileEdit.LinkedPath(root, source) {
                return SafeFileEdit.Failed("The audio file or one of its folders is a link.")
            }
            if !ArtworkEmbedder.SupportsExtension(source.Extension) {
                return EditOutcome("skipped", "Only MP3 and M4A files are supported.", false)
            }
            let image = File.ReadAllBytes(entry.Image)
            if ArtworkEmbedder.ImageMimeType(image) == nil {
                return SafeFileEdit.Failed("Image is not a JPEG or PNG file: " + entry.Image)
            }
            if ArtworkEmbedder.HasArtwork(source.FullName) {
                return EditOutcome("skipped", "Already has embedded artwork.", false)
            }
            if backup == nil {
                return EditOutcome("planned", nil, false)
            }
            return SafeFileEdit.Apply(
                root,
                entry.Path,
                backup,
                "embedded",
                (work string) -> ArtworkEmbedder.HasArtwork(work) ? EditOutcome("skipped", "Already has embedded artwork.", false) : nil,
                (work string) -> {
                    let result = ArtworkEmbedder.Embed(work, image)
                    if result.Status == EmbedStatus.Embedded {
                        return nil
                    }
                    if result.Status == EmbedStatus.AlreadyHasArtwork {
                        return EditOutcome("skipped", result.Message, false)
                    }
                    return SafeFileEdit.Failed(result.Message ?? "The cover could not be embedded.")
                }
            )
        }
    }
}
