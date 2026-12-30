package Kona.Media

import System
import System.IO
import System.Security.Cryptography

/// Everything about a file that adding a cover must preserve, plus the cover itself.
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

enum EmbedStatus {
    Embedded,
    AlreadyHasArtwork,
    Rejected
}

data class EmbedResult(Status EmbedStatus, Message string?)

/// Embeds a front cover into one MP3 (ID3v2) or M4A file and proves that nothing
/// else changed. It edits the file in place, so callers pass a disposable copy.
class ArtworkEmbedder {
    shared {
        func SupportsExtension(ext string) bool {
            let lower = ext.ToLowerInvariant()
            return lower == ".mp3" || lower == ".m4a"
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

        /// JPEG data cut at its last end-of-image marker. Some covers carry padding
        /// or junk after it; decoders ignore it, but TagLib then fails to recognize the
        /// data as a picture when reading an M4A cover back.
        func NormalizeImage(image []byte) []byte {
            if ImageMimeType(image) != "image/jpeg" {
                return image
            }
            var end = image.Length - 2
            while end >= 2 && !(image[end] == 0xFF && image[end + 1] == 0xD9) {
                end -= 1
            }
            if end < 2 || end + 2 == image.Length {
                return image
            }
            return image[..(end + 2)]
        }

        /// Adds `image` as the front cover of the file at `path`, then verifies the
        /// audio, the existing metadata, the tag types and the stored picture.
        func Embed(path string, original []byte) EmbedResult {
            let image = NormalizeImage(original)
            let ext = Path.GetExtension(path).ToLowerInvariant()
            let mime = ImageMimeType(image)
            if mime == nil {
                return EmbedResult(EmbedStatus.Rejected, "The image is not a JPEG or PNG file.")
            }
            if !SupportsExtension(ext) {
                return EmbedResult(EmbedStatus.Rejected, "Only MP3 and M4A files are supported.")
            }
            let before = Snapshot(path)
            if before.PictureHash != nil {
                return EmbedResult(EmbedStatus.AlreadyHasArtwork, "Already has embedded artwork.")
            }
            WritePicture(path, ext, image, mime)
            let after = Snapshot(path)
            let problem = CompareSnapshots(before, after, PictureTagType(ext), Convert.ToHexString(SHA256.HashData(image)))
            if problem != nil {
                return EmbedResult(EmbedStatus.Rejected, "Verification failed: " + problem)
            }
            return EmbedResult(EmbedStatus.Embedded, nil)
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

        private func PictureTagType(ext string) TagLib.TagTypes {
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
                let hashes = Mp4Inspector.Hashes(path)
                audioHash = hashes.Audio
                metadataHash = hashes.Metadata
            } else {
                audioHash = HashRange(path, audio.InvariantStartPosition, audio.InvariantEndPosition)
                metadataHash = Id3v2FramesHash(audio)
            }
            return AudioSnapshot(
                AudioReader.Clean(tag.Title),
                AudioReader.Clean(tag.JoinedPerformers),
                AudioReader.Clean(tag.Album),
                AudioReader.Clean(tag.JoinedAlbumArtists),
                AudioReader.Clean(tag.JoinedGenres),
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

        private func Id3v2FramesHash(audio TagLib.File) string {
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

        private func HashRange(path string, start int64, end int64) string {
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

        private func CompareSnapshots(before AudioSnapshot, after AudioSnapshot, added TagLib.TagTypes, picture string) string? {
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

        private func WritePicture(path string, ext string, image []byte, mime string) {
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
    }
}
