package Kona.Media

import System
import System.IO

/// A TagLib file source that can only be read, so inspecting a library never writes to it.
class ReadOnlyAudio : TagLib.File.IFileAbstraction {
    prop Name string {
        get
    }

    init(path string) {
        Name = path
    }

    prop ReadStream Stream {
        get {
            return FileStream(Name, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete)
        }
    }

    prop WriteStream Stream {
        get {
            throw NotSupportedException("This audio file was opened read-only.")
        }
    }

    func CloseStream(stream Stream) {
        stream.Dispose()
    }
}

/// Tags and stream properties of one audio file. Absent text tags are nil and
/// unknown numbers are 0. `Artwork` is "front", "other", or nil for none.
data class AudioInfo(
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
    BitsPerSample int32,
    Codec string?,
    Artwork string?,
    ParserWarning bool
)

class AudioReader {
    shared {
        func IsAudioExtension(ext string) bool {
            return ext == ".mp3" ||
                ext == ".m4a" ||
                ext == ".m4b" ||
                ext == ".m4p" ||
                ext == ".aac" ||
                ext == ".flac" ||
                ext == ".wav" ||
                ext == ".aiff" ||
                ext == ".aif" ||
                ext == ".ogg" ||
                ext == ".oga" ||
                ext == ".opus" ||
                ext == ".wma" ||
                ext == ".ape" ||
                ext == ".wv" ||
                ext == ".mpc" ||
                ext == ".mp2" ||
                ext == ".aifc" ||
                ext == ".alac" ||
                ext == ".mka" ||
                ext == ".dsf" ||
                ext == ".dff" ||
                ext == ".ac3" ||
                ext == ".amr"
        }

        /// True for the exceptions that mean "this file could not be read or
        /// changed", as opposed to programming errors.
        func IsFileFailure(e Exception) bool {
            return e is IOException ||
                e is UnauthorizedAccessException ||
                e is InvalidDataException ||
                e is TagLib.CorruptFileException ||
                e is TagLib.UnsupportedFormatException ||
                e is ArgumentException ||
                e is OverflowException ||
                e is IndexOutOfRangeException ||
                e is NotSupportedException
        }

        func Read(path string) AudioInfo {
            using let audio = TagLib.File.Create(ReadOnlyAudio(path), TagLib.ReadStyle.Average)
            let tag = audio.Tag
            let properties = audio.Properties
            if properties == nil || properties.Duration <= TimeSpan.Zero || properties.AudioChannels <= 0 {
                throw InvalidDataException("No playable audio stream was identified.")
            }

            var artwork string? = nil
            for picture in tag.Pictures {
                if picture.Data.Count == 0 {
                    continue
                }
                if picture.Type == TagLib.PictureType.FrontCover {
                    artwork = "front"
                    break
                }
                artwork = "other"
            }

            return AudioInfo(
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
                properties.BitsPerSample,
                Clean(properties.Description),
                artwork,
                audio.PossiblyCorrupt
            )
        }

        func Clean(value string?) string? {
            if value == nil || String.IsNullOrWhiteSpace(value) {
                return nil
            }
            return value.Trim()
        }
    }
}
