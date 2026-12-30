package Kona.Library

import Kona.Media
import System
import System.Collections.Generic
import System.IO
import System.Threading
import System.Threading.Tasks

data class ScanJob(File FileInfo, Path string, Extension string, Sidecar string?)

enum FileOutcome {
    Track,
    AudioError,
    Other,
    Skipped
}

/// Walks a library folder and reads every audio file's tags, `jobs` at a time.
/// It never writes to the library.
class LibraryScanner {
    shared {
        /// Scans `root`. Each `Track`, `ScanError` (audioError) or directory error is passed
        /// to `emit` one at a time, in no guaranteed order. `progress` receives the
        /// running count of audio files read. Throws OperationCanceledException when cancelled.
        func Scan(
            root DirectoryInfo,
            jobs int32,
            emit Action[object],
            progress Action[int32]?,
            cancellation CancellationToken
        ) ScanSummary {
            let pending = Stack[DirectoryInfo]()
            pending.Push(root)
            var tracks = 0
            var unreadable = 0
            var directoryErrors = 0
            var other = 0
            var skipped = 0
            let batchSize = jobs * 8
            let batch = List[ScanJob](batchSize)
            let parallel = ParallelOptions(){MaxDegreeOfParallelism = jobs, CancellationToken = cancellation}
            let gate = Object()
            let scanBatch = func () {
                Parallel.For(
                    0,
                    batch.Count,
                    parallel,
                    (i int32) -> {
                        let row = ReadJob(batch[i])
                        lock gate {
                            if row.Record != nil {
                                emit(row.Record)
                            }
                        }
                        if row.Outcome == FileOutcome.Track {
                            Interlocked.Increment(&tracks)
                        } else if row.Outcome == FileOutcome.AudioError {
                            Interlocked.Increment(&unreadable)
                        } else if row.Outcome == FileOutcome.Other {
                            Interlocked.Increment(&other)
                        } else {
                            Interlocked.Increment(&skipped)
                        }
                    }
                )
                batch.Clear()
                progress?.Invoke(tracks + unreadable)
            }
            while pending.Count > 0 {
                cancellation.ThrowIfCancellationRequested()
                let directory = pending.Pop()
                var entries []FileSystemInfo
                try {
                    entries = directory.GetFileSystemInfos()
                } catch (e Exception) when(e is IOException || e is UnauthorizedAccessException) {
                    directoryErrors += 1
                    emit(ScanError("directoryError", Path.GetRelativePath(root.FullName, directory.FullName), e.Message))
                    continue
                }

                var sidecar string? = nil
                for entry in entries {
                    if entry is FileInfo && IsCover(entry.Name) && !SkipEntry(entry) {
                        if sidecar == nil || String.CompareOrdinal(entry.Name, sidecar) < 0 {
                            sidecar = entry.Name
                        }
                    }
                }

                for entry in entries {
                    if entry.Name.StartsWith(".", StringComparison.Ordinal) {
                        skipped += 1
                        continue
                    }
                    if entry is DirectoryInfo child {
                        if SkipEntry(child) {
                            skipped += 1
                        } else {
                            pending.Push(child)
                        }
                        continue
                    }
                    if entry is FileInfo file {
                        batch.Add(
                            ScanJob(
                                file,
                                Path.GetRelativePath(root.FullName, file.FullName),
                                file.Extension.ToLowerInvariant(),
                                sidecar
                            )
                        )
                        if batch.Count == batchSize {
                            scanBatch()
                        }
                    }
                }
            }
            if batch.Count > 0 {
                scanBatch()
            }
            return ScanSummary("summary", tracks, unreadable, directoryErrors, other, skipped)
        }

        func ReadTrack(file FileInfo, path string, ext string, sidecar string?) Track {
            let info = AudioReader.Read(file.FullName)
            let rate = info.BitrateKbps
            let lowBitrate = rate > 0 &&
                rate < 192 &&
                (ext == ".mp3" || ext == ".m4a" || ext == ".aac" || ext == ".wma") &&
                info.BitsPerSample == 0
            return Track(
                "track",
                path,
                ext.Substring(1),
                file.Length,
                info.Title,
                info.Artist,
                info.Album,
                info.AlbumArtist,
                info.Genre,
                info.Year,
                info.TrackNumber,
                info.DiscNumber,
                info.DurationSeconds,
                rate,
                info.SampleRateHz,
                info.Channels,
                info.BitsPerSample,
                info.Codec,
                info.Artwork,
                sidecar,
                lowBitrate,
                info.ParserWarning
            )
        }

        private func ReadJob(job ScanJob)(Record object?, Outcome FileOutcome) {
            if SkipEntry(job.File) {
                return (nil, FileOutcome.Skipped)
            }
            if !AudioReader.IsAudioExtension(job.Extension) {
                return (nil, FileOutcome.Other)
            }
            try {
                return (ReadTrack(job.File, job.Path, job.Extension, job.Sidecar), FileOutcome.Track)
            } catch (e Exception) when(AudioReader.IsFileFailure(e)) {
                return (ScanError("audioError", job.Path, e.Message), FileOutcome.AudioError)
            }
        }

        func SkipEntry(entry FileSystemInfo) bool {
            return entry.Name.StartsWith(".", StringComparison.Ordinal) || (entry.Attributes & FileAttributes.ReparsePoint) != 0
        }

        /// A same-folder `cover`, `folder`, `front` or `albumart` JPEG, PNG or WebP.
        func IsCover(name string) bool {
            let ext = Path.GetExtension(name).ToLowerInvariant()
            if ext != ".jpg" && ext != ".jpeg" && ext != ".png" && ext != ".webp" {
                return false
            }
            let stem = Path.GetFileNameWithoutExtension(name).ToLowerInvariant()
            return stem == "cover" || stem == "folder" || stem == "front" || stem == "albumart"
        }
    }
}
