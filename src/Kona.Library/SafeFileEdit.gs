package Kona.Library

import System
import System.IO
import System.Security.Cryptography

/// How one file edit ended. `Status` is the operation's own word ("embedded",
/// "skipped", "failed", ...); the library file is untouched unless Changed is true.
data class EditOutcome(Status string, Message string?, Changed bool)

/// Edits a library file without ever leaving it missing or half-written:
/// the edit happens on a local copy, the original is backed up and checked
/// by hash, and the checked result replaces the original with one rename.
class SafeFileEdit {
    shared {
        /// `inspect` sees the untouched local copy and may stop early by returning an
        /// outcome. `edit` changes the copy and returns nil on success or an outcome to
        /// abandon it. On success the result is `changed` with Changed = true.
        func Apply(
            root string,
            relative string,
            backup string,
            changed string,
            inspect Func[string, EditOutcome?],
            edit Func[string, EditOutcome?]
        ) EditOutcome {
            let source = FileInfo(Path.Combine(root, relative))
            if !source.Exists {
                return Failed("The file was not found.")
            }
            if LinkedPath(root, source) {
                return Failed("The file or one of its folders is a link.")
            }
            let length = source.Length
            let written = source.LastWriteTimeUtc
            let id = Guid.NewGuid().ToString("N")
            let work = Path.Combine(Path.GetTempPath(), "kona-" + id + source.Extension.ToLowerInvariant())
            let staged = Path.Combine(source.DirectoryName ?? root, ".kona-" + id + ".tmp")
            var ownsStage = false
            try {
                File.Copy(source.FullName, work)
                if FileInfo(work).Length != length {
                    return Failed("The file changed while it was copied.")
                }
                let early = inspect(work)
                if early != nil {
                    return early
                }
                let originalHash = FileHash(work)

                let saved = Path.Combine(backup, relative)
                Directory.CreateDirectory(Path.GetDirectoryName(saved) ?? backup)
                if LinkedPath(backup, FileInfo(saved)) {
                    return Failed("The backup path contains a link: " + saved)
                }
                if File.Exists(saved) {
                    if FileHash(saved) != originalHash {
                        return Failed("A different backup already exists: " + saved)
                    }
                } else {
                    // Written under a temporary name and renamed once verified, so an
                    // interrupted run never leaves a partial file under the backup's name.
                    let pending = Path.Combine(Path.GetDirectoryName(saved) ?? backup, ".kona-" + id + ".backup")
                    try {
                        CopyNew(work, pending)
                        if FileHash(pending) != originalHash {
                            return Failed("The backup copy does not match the original.")
                        }
                        File.Move(pending, saved, false)
                    } finally {
                        if File.Exists(pending) {
                            File.Delete(pending)
                        }
                    }
                }

                let problem = edit(work)
                if problem != nil {
                    return problem
                }
                let updatedHash = FileHash(work)

                ownsStage = true
                CopyNew(work, staged)
                if FileHash(staged) != updatedHash {
                    return Failed("The staged copy on the library volume does not match.")
                }
                source.Refresh()
                if !source.Exists || source.Length != length || source.LastWriteTimeUtc != written || FileHash(source.FullName) != originalHash {
                    return Failed("The file changed during processing.")
                }
                File.Move(staged, source.FullName, true)
                ownsStage = false
                return EditOutcome(changed, nil, true)
            } finally {
                if File.Exists(work) {
                    File.Delete(work)
                }
                if ownsStage && File.Exists(staged) {
                    File.Delete(staged)
                }
            }
        }

        func Failed(message string) EditOutcome {
            return EditOutcome("failed", message, false)
        }

        /// True when the file or any folder between it and `root` is a symbolic link
        /// or other reparse point, or when one of those folders is missing.
        func LinkedPath(root string, file FileInfo) bool {
            if file.Exists && (file.Attributes & FileAttributes.ReparsePoint) != 0 {
                return true
            }
            if file.LinkTarget != nil {
                return true
            }
            let top = Path.TrimEndingDirectorySeparator(root)
            var directory = file.Directory
            while directory != nil && directory.FullName.Length > top.Length {
                if !directory.Exists || (directory.Attributes & FileAttributes.ReparsePoint) != 0 {
                    return true
                }
                directory = directory.Parent
            }
            return false
        }

        /// True when `path` is `folder` or lies inside it (case-insensitively, to be safe on shares).
        func IsWithin(path string, folder string) bool {
            let prefix = Path.TrimEndingDirectorySeparator(Path.GetFullPath(folder)) + Path.DirectorySeparatorChar
            return (Path.TrimEndingDirectorySeparator(Path.GetFullPath(path)) + Path.DirectorySeparatorChar)
                .StartsWith(prefix, StringComparison.OrdinalIgnoreCase)
        }

        func CopyNew(from string, to string) {
            using let input = FileStream(from, FileMode.Open, FileAccess.Read, FileShare.Read)
            using let output = FileStream(to, FileMode.CreateNew, FileAccess.Write, FileShare.None)
            input.CopyTo(output, 1048576)
            output.Flush(true)
        }

        func FileHash(path string) string {
            using let stream = FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, 1048576)
            return Convert.ToHexString(SHA256.HashData(stream))
        }
    }
}
