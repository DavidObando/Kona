package Kona.Cli.Host

import System
import System.Collections.Generic
import System.IO
import System.Security.Cryptography
import System.Text.Json
import System.Threading
import System.Threading.Tasks

data class ArtworkEntry(Path string, Full string, Image string)

data class ArtworkResult(Type string, Path string, Status string, Message string?)

data class ArtworkSummary(Type string, Embedded int32, Planned int32, Skipped int32, Failed int32)

data class AudioSnapshot(
    Title string?,
    Artist string?,
    Album string?,
    AlbumArtist string?,
    Genre string?,
    Year uint32,
    TrackNumber uint32,
    DiscNumber uint32,
    DurationSeconds float64,
    BitrateKbps int32,
    SampleRateHz int32,
    Channels int32,
    AudioHash string,
    MetadataHash string,
    PictureHash string?,
    TagTypes TagLib.TagTypes
)

func Artwork(root DirectoryInfo, planPath string, backup string?, jobs int32) int32 {
    let options = JsonSerializerOptions()
    options.PropertyNamingPolicy = JsonNamingPolicy.CamelCase
    let entries = ReadArtworkPlan(root.FullName, planPath)
    if entries == nil {
        return 2
    }
    var embedded = 0
    var planned = 0
    var skipped = 0
    var failed = 0
    var done = 0
    let parallel = ParallelOptions(){MaxDegreeOfParallelism = jobs}
    let output = Object()
    Parallel.For(
        0,
        entries.Count,
        parallel,
        (i int32) -> {
            let entry = entries[i]
            var result ArtworkResult
            try {
                result = EmbedArtwork(root.FullName, entry, backup)
            } catch (e Exception) when(
                e is IOException ||
                    e is UnauthorizedAccessException ||
                    e is InvalidDataException ||
                    e is TagLib.CorruptFileException ||
                    e is TagLib.UnsupportedFormatException ||
                    e is ArgumentException ||
                    e is OverflowException ||
                    e is IndexOutOfRangeException ||
                    e is NotSupportedException
            ) {
                result = ArtworkResult("artwork", entry.Path, "failed", e.Message)
            }
            if result.Status == "embedded" {
                Interlocked.Increment(&embedded)
            } else if result.Status == "planned" {
                Interlocked.Increment(&planned)
            } else if result.Status == "skipped" {
                Interlocked.Increment(&skipped)
            } else {
                Interlocked.Increment(&failed)
            }
            let count = Interlocked.Increment(&done)
            lock output {
                Console.WriteLine(JsonSerializer.Serialize(result, options))
                if count % 100 == 0 {
                    Console.Error.WriteLine("Processed {0} of {1} files...", count, entries.Count)
                }
            }
        }
    )
    Console.WriteLine(JsonSerializer.Serialize(ArtworkSummary("summary", embedded, planned, skipped, failed), options))
    Console.Error.WriteLine("{0} embedded; {1} planned; {2} skipped; {3} failed.", embedded, planned, skipped, failed)
    return failed > 0 ? 1 : 0
}

func ReadArtworkPlan(root string, planPath string) List[ArtworkEntry]? {
    let entries = List[ArtworkEntry]()
    let seen = HashSet[string](StringComparer.OrdinalIgnoreCase)
    let planDirectory = Path.GetDirectoryName(planPath) ?? root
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
            Console.Error.WriteLine("Plan line {0}: {1}", line, e.Message)
            return nil
        }
        if path == nil || image == nil || String.IsNullOrWhiteSpace(image) || !IsPlainRelativePath(path) {
            Console.Error.WriteLine("Plan line {0}: expected a plain relative \"path\" and an \"image\".", line)
            return nil
        }
        let full = Path.GetFullPath(Path.Combine(root, path))
        let relative = Path.GetRelativePath(root, full)
        if !IsPlainRelativePath(relative) {
            Console.Error.WriteLine("Plan line {0}: path leaves the library: {1}", line, path)
            return nil
        }
        if !seen.Add(full) {
            Console.Error.WriteLine("Plan line {0}: duplicate path: {1}", line, path)
            return nil
        }
        entries.Add(ArtworkEntry(relative, full, Path.GetFullPath(image, planDirectory)))
    }
    return entries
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

func ImageMimeType(data []byte) string? {
    if data.Length > 3 && data[0] == 0xFF && data[1] == 0xD8 && data[2] == 0xFF {
        return "image/jpeg"
    }
    if data.Length > 8 && data[0] == 0x89 && data[1] == 0x50 && data[2] == 0x4E && data[3] == 0x47 {
        return "image/png"
    }
    return nil
}

func EmbedArtwork(root string, entry ArtworkEntry, backup string?) ArtworkResult {
    let source = FileInfo(entry.Full)
    if !source.Exists {
        return ArtworkResult("artwork", entry.Path, "failed", "Audio file not found.")
    }
    if LinkedPath(root, source) {
        return ArtworkResult("artwork", entry.Path, "failed", "The audio file or one of its folders is a link.")
    }
    let ext = source.Extension.ToLowerInvariant()
    if ext != ".mp3" && ext != ".m4a" {
        return ArtworkResult("artwork", entry.Path, "skipped", "Only MP3 and M4A files are supported.")
    }
    let image = File.ReadAllBytes(entry.Image)
    let mime = ImageMimeType(image)
    if mime == nil {
        return ArtworkResult("artwork", entry.Path, "failed", "Image is not a JPEG or PNG file: " + entry.Image)
    }
    if HasArtwork(source.FullName) {
        return ArtworkResult("artwork", entry.Path, "skipped", "Already has embedded artwork.")
    }
    if backup == nil {
        return ArtworkResult("artwork", entry.Path, "planned", nil)
    }

    let length = source.Length
    let written = source.LastWriteTimeUtc
    let id = Guid.NewGuid().ToString("N")
    let work = Path.Combine(Path.GetTempPath(), "kona-" + id + ext)
    let staged = Path.Combine(source.DirectoryName ?? root, ".kona-" + id + ".tmp")
    var ownsStage = false
    try {
        File.Copy(source.FullName, work)
        if FileInfo(work).Length != length {
            return ArtworkResult("artwork", entry.Path, "failed", "The audio file changed while it was copied.")
        }
        let originalHash = FileHash(work)
        let before = Snapshot(work)
        if before.PictureHash != nil {
            return ArtworkResult("artwork", entry.Path, "skipped", "Already has embedded artwork.")
        }

        let saved = Path.Combine(backup, entry.Path)
        Directory.CreateDirectory(Path.GetDirectoryName(saved) ?? backup)
        if LinkedPath(backup, FileInfo(saved)) {
            return ArtworkResult("artwork", entry.Path, "failed", "The backup path contains a link: " + saved)
        }
        if File.Exists(saved) {
            if FileHash(saved) != originalHash {
                return ArtworkResult("artwork", entry.Path, "failed", "A different backup already exists: " + saved)
            }
        } else {
            CopyNew(work, saved)
            if FileHash(saved) != originalHash {
                return ArtworkResult("artwork", entry.Path, "failed", "The backup copy does not match the original.")
            }
        }

        WritePicture(work, ext, image, mime)
        let after = Snapshot(work)
        let problem = CompareSnapshots(before, after, PictureTagType(ext), Convert.ToHexString(SHA256.HashData(image)))
        if problem != nil {
            return ArtworkResult("artwork", entry.Path, "failed", "Verification failed: " + problem)
        }
        let updatedHash = FileHash(work)

        ownsStage = true
        CopyNew(work, staged)
        if FileHash(staged) != updatedHash {
            return ArtworkResult("artwork", entry.Path, "failed", "The staged copy on the library volume does not match.")
        }
        source.Refresh()
        if !source.Exists || source.Length != length || source.LastWriteTimeUtc != written || FileHash(source.FullName) != originalHash {
            return ArtworkResult("artwork", entry.Path, "failed", "The audio file changed during processing.")
        }
        File.Move(staged, source.FullName, true)
        ownsStage = false
        return ArtworkResult("artwork", entry.Path, "embedded", nil)
    } finally {
        if File.Exists(work) {
            File.Delete(work)
        }
        if ownsStage && File.Exists(staged) {
            File.Delete(staged)
        }
    }
}

func LinkedPath(root string, file FileInfo) bool {
    if file.Exists && (file.Attributes & FileAttributes.ReparsePoint) != 0 {
        return true
    }
    let top = Path.TrimEndingDirectorySeparator(root)
    if file.LinkTarget != nil {
        return true
    }
    var directory = file.Directory
    while directory != nil && directory.FullName.Length > top.Length {
        if !directory.Exists || (directory.Attributes & FileAttributes.ReparsePoint) != 0 {
            return true
        }
        directory = directory.Parent
    }
    return false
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

func WritePicture(path string, ext string, image []byte, mime string) {
    using let audio = TagLib.File.Create(path)
    let kept = audio.TagTypesOnDisk | PictureTagType(ext)
    let tag = audio.GetTag(PictureTagType(ext), true)
    let picture = TagLib.Picture(TagLib.ByteVector(image))
    picture.Type = TagLib.PictureType.FrontCover
    picture.MimeType = mime
    picture.Description = ""
    var pictures = tag.Pictures
    Array.Resize(&pictures, 1)
    pictures[0] = picture
    tag.Pictures = pictures
    audio.RemoveTags(audio.TagTypes & ~kept)
    audio.Save()
}

func HasArtwork(path string) bool {
    using let audio = TagLib.File.Create(ReadOnlyAudio(path), TagLib.ReadStyle.None)
    for picture in audio.Tag.Pictures {
        if picture.Data.Count > 0 {
            return true
        }
    }
    return false
}

func PictureTagType(ext string) TagLib.TagTypes {
    return ext == ".mp3" ? TagLib.TagTypes.Id3v2 : TagLib.TagTypes.Apple
}

func Snapshot(path string) AudioSnapshot {
    let mp4 = Path.GetExtension(path).ToLowerInvariant() == ".m4a"
    using let audio = TagLib.File.Create(ReadOnlyAudio(path), TagLib.ReadStyle.Average)
    let tag = audio.Tag
    let properties = audio.Properties
    if properties == nil || properties.Duration <= TimeSpan.Zero || properties.AudioChannels <= 0 {
        throw InvalidDataException("No playable audio stream was identified.")
    }
    var picture string? = nil
    for item in tag.Pictures {
        if item.Data.Count > 0 && picture == nil {
            picture = item.Type.ToString() + ":" + Convert.ToHexString(SHA256.HashData(item.Data.Data))
        }
    }
    var audioHash string
    var metadataHash string
    if mp4 {
        let hashes = Mp4Hashes(path)
        audioHash = hashes.Audio
        metadataHash = hashes.Metadata
    } else {
        audioHash = HashRange(path, audio.InvariantStartPosition, audio.InvariantEndPosition)
        metadataHash = Id3v2FramesHash(audio)
    }
    return AudioSnapshot(
        Clean(tag.Title),
        Clean(tag.JoinedPerformers),
        Clean(tag.Album),
        Clean(tag.JoinedAlbumArtists),
        Clean(tag.JoinedGenres),
        tag.Year,
        tag.Track,
        tag.Disc,
        properties.Duration.TotalSeconds,
        properties.AudioBitrate,
        properties.AudioSampleRate,
        properties.AudioChannels,
        audioHash,
        metadataHash,
        picture,
        audio.TagTypesOnDisk
    )
}

func Id3v2FramesHash(audio TagLib.File) string {
    using let hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256)
    let tag = audio.GetTag(TagLib.TagTypes.Id3v2, false)
    if tag is TagLib.Id3v2.Tag id3 {
        for frame in id3.GetFrames() {
            let id = frame.FrameId.ToString()
            if id == "CHAP" || id == "CTOC" {
                throw InvalidDataException("MP3 files with chapters are not supported.")
            }
            if id == "APIC" || id == "PIC" {
                continue
            }
            hash.AppendData(frame.Render(4).Data)
        }
    }
    return Convert.ToHexString(hash.GetHashAndReset())
}

func HashRange(path string, start int64, end int64) string {
    using let stream = FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read)
    if start < 0 || end <= start || end > stream.Length {
        throw InvalidDataException("The audio data range could not be identified.")
    }
    using let hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256)
    let buffer = GC.AllocateUninitializedArray[byte](1048576)
    stream.Position = start
    var remaining = end - start
    while remaining > 0 {
        let read = stream.Read(buffer, 0, Int32(Math.Min(remaining, Int64(buffer.Length))))
        if read <= 0 {
            throw InvalidDataException("The audio data ended unexpectedly.")
        }
        hash.AppendData(buffer, 0, read)
        remaining -= read
    }
    return Convert.ToHexString(hash.GetHashAndReset())
}

func CompareSnapshots(before AudioSnapshot, after AudioSnapshot, added TagLib.TagTypes, picture string) string? {
    if before.AudioHash != after.AudioHash {
        return "audio data changed"
    }
    if before.MetadataHash != after.MetadataHash {
        return "existing metadata changed"
    }
    if after.TagTypes != (before.TagTypes | added) {
        return "tag types changed from " + before.TagTypes.ToString() + " to " + after.TagTypes.ToString()
    }
    if after.PictureHash != "FrontCover:" + picture {
        return "the stored artwork does not match the image"
    }
    if before.Title != after.Title ||
        before.Artist != after.Artist ||
        before.Album != after.Album ||
        before.AlbumArtist != after.AlbumArtist ||
        before.Genre != after.Genre ||
        before.Year != after.Year ||
        before.TrackNumber != after.TrackNumber ||
        before.DiscNumber != after.DiscNumber {
        return "tags changed"
    }
    if Math.Abs(before.DurationSeconds - after.DurationSeconds) > 0.05 ||
        before.BitrateKbps != after.BitrateKbps ||
        before.SampleRateHz != after.SampleRateHz ||
        before.Channels != after.Channels {
        return "audio properties changed"
    }
    return nil
}

func Mp4Hashes(path string)(Audio string, Metadata string) {
    let info = FileInfo(path)
    if info.Length > 1073741824 {
        throw InvalidDataException("M4A files larger than 1 GiB are not supported.")
    }
    let data = File.ReadAllBytes(path)
    using let hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256)
    let moov = Mp4Child(data, 0, data.LongLength, "moov")
    if Mp4Find(data, moov.Start, moov.End, "mvex").Start >= 0 || Mp4Find(data, 0, data.LongLength, "moof").Start >= 0 {
        throw InvalidDataException("Fragmented M4A files are not supported.")
    }
    var samples = 0L
    var offset = moov.Start
    while offset < moov.End {
        let box = Mp4Box(data, offset, moov.End)
        if box.Type == "trak" {
            let mdia = Mp4Child(data, box.Start, box.End, "mdia")
            let mdhd = Mp4Child(data, mdia.Start, mdia.End, "mdhd")
            hash.AppendData(data, Int32(mdhd.Start), Int32(mdhd.End - mdhd.Start))
            let minf = Mp4Child(data, mdia.Start, mdia.End, "minf")
            let stbl = Mp4Child(data, minf.Start, minf.End, "stbl")
            let stsd = Mp4Child(data, stbl.Start, stbl.End, "stsd")
            if stsd.End - stsd.Start >= 16 {
                let format = System.Text.Encoding.Latin1.GetString(data, Int32(stsd.Start + 12), 4)
                if format == "enca" || format == "encv" || format == "drms" {
                    throw InvalidDataException("Encrypted M4A files are not supported.")
                }
            }
            for aux in []string{"saio", "saiz", "senc"} {
                if Mp4Find(data, stbl.Start, stbl.End, aux).Start >= 0 {
                    throw InvalidDataException("M4A files with auxiliary sample data are not supported.")
                }
            }
            for type in []string{"stsd", "stts", "ctts", "stsc", "stsz"} {
                let table = Mp4Find(data, stbl.Start, stbl.End, type)
                if table.Start >= 0 {
                    hash.AppendData(System.Text.Encoding.Latin1.GetBytes(type))
                    hash.AppendData(data, Int32(table.Start), Int32(table.End - table.Start))
                }
            }
            samples += HashSamples(data, stbl.Start, stbl.End, hash)
        }
        offset = box.End
    }
    if samples == 0 {
        throw InvalidDataException("The M4A file has no audio samples.")
    }
    return (Convert.ToHexString(hash.GetHashAndReset()), Mp4MetadataHash(data, moov.Start, moov.End))
}

func Mp4MetadataHash(data []byte, start int64, end int64) string {
    using let hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256)
    let udta = Mp4Find(data, start, end, "udta")
    if udta.Start >= 0 {
        let meta = Mp4Find(data, udta.Start, udta.End, "meta")
        if meta.Start >= 0 {
            var ilst = Mp4Find(data, meta.Start + 4, meta.End, "ilst")
            if ilst.Start >= 0 {
                var offset = ilst.Start
                while offset < ilst.End {
                    let box = Mp4Box(data, offset, ilst.End)
                    if box.Type != "covr" {
                        hash.AppendData(System.Text.Encoding.Latin1.GetBytes(box.Type))
                        hash.AppendData(data, Int32(box.Start), Int32(box.End - box.Start))
                    }
                    offset = box.End
                }
            }
        }
    }
    return Convert.ToHexString(hash.GetHashAndReset())
}

func HashSamples(data []byte, start int64, end int64, hash IncrementalHash) int64 {
    let stsz = Mp4Child(data, start, end, "stsz")
    let stsc = Mp4Child(data, start, end, "stsc")
    var stco = Mp4Find(data, start, end, "stco")
    let wide = stco.Start < 0
    if wide {
        stco = Mp4Child(data, start, end, "co64")
    }
    let fixedSize = U32(data, stsz.Start + 4, stsz.End)
    let samples = U32(data, stsz.Start + 8, stsz.End)
    let chunks = U32(data, stco.Start + 4, stco.End)
    let runs = U32(data, stsc.Start + 4, stsc.End)
    if samples > 0 && (runs == 0 || U32(data, stsc.Start + 8, stsc.End) != 1) {
        throw InvalidDataException("The MP4 sample-to-chunk table is invalid.")
    }
    var sample = 0L
    var run = 0L
    var chunk = 1L
    while chunk <= chunks {
        while run + 1 < runs && U32(data, stsc.Start + 8 + (run + 1) * 12, stsc.End) <= chunk {
            run += 1
        }
        let perChunk = U32(data, stsc.Start + 8 + run * 12 + 4, stsc.End)
        var position = wide ?
            U64(data, stco.Start + 8 + (chunk - 1) * 8, stco.End) :
            U32(data, stco.Start + 8 + (chunk - 1) * 4, stco.End)
        var i = 0L
        while i < perChunk {
            if sample >= samples {
                throw InvalidDataException("The MP4 chunk table describes more samples than exist.")
            }
            let size = fixedSize != 0 ? fixedSize : U32(data, stsz.Start + 12 + sample * 4, stsz.End)
            if position + size > data.LongLength {
                throw InvalidDataException("An MP4 sample lies outside the file.")
            }
            hash.AppendData(BitConverter.GetBytes(size))
            hash.AppendData(data, Int32(position), Int32(size))
            position += size
            sample += 1
            i += 1
        }
        chunk += 1
    }
    if sample != samples {
        throw InvalidDataException("The MP4 sample tables are inconsistent.")
    }
    return samples
}

func Mp4Box(data []byte, offset int64, end int64)(Type string, Start int64, End int64) {
    var size = U32(data, offset, end)
    var header = 8L
    if size == 1 {
        size = U64(data, offset + 8, end)
        header = 16
    } else if size == 0 {
        size = end - offset
    }
    if size < header || offset + size > end {
        throw InvalidDataException("An MP4 box has an invalid size.")
    }
    return (System.Text.Encoding.Latin1.GetString(data, Int32(offset + 4), 4), offset + header, offset + size)
}

func Mp4Find(data []byte, start int64, end int64, type string)(Start int64, End int64) {
    var offset = start
    while offset < end {
        let box = Mp4Box(data, offset, end)
        if box.Type == type {
            return (box.Start, box.End)
        }
        offset = box.End
    }
    return (-1L, -1L)
}

func Mp4Child(data []byte, start int64, end int64, type string)(Start int64, End int64) {
    let box = Mp4Find(data, start, end, type)
    if box.Start < 0 {
        throw InvalidDataException("The MP4 " + type + " box is missing.")
    }
    return box
}

func U32(data []byte, offset int64, end int64) int64 {
    if offset < 0 || offset + 4 > end {
        throw InvalidDataException("An MP4 table is truncated.")
    }
    let i = Int32(offset)
    return (Int64(data[i]) << 24) | (Int64(data[i + 1]) << 16) | (Int64(data[i + 2]) << 8) | Int64(data[i + 3])
}

func U64(data []byte, offset int64, end int64) int64 {
    let value = (U32(data, offset, end) << 32) | U32(data, offset + 4, end)
    if value < 0 {
        throw InvalidDataException("An MP4 offset is too large.")
    }
    return value
}
