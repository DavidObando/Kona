package Kona.Cli.Host

import System
import System.IO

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
            throw NotSupportedException("A Kona scan cannot write audio files.")
        }
    }

    func CloseStream(stream Stream) {
        stream.Dispose()
    }
}

func ReadTrack(file FileInfo, path string, ext string, sidecar string?) Track {
    using let audio = TagLib.File.Create(ReadOnlyAudio(file.FullName), TagLib.ReadStyle.Average)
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

    let rate = properties.AudioBitrate
    let lowBitrate = rate > 0 &&
        rate < 192 &&
        (ext == ".mp3" || ext == ".m4a" || ext == ".aac" || ext == ".wma") &&
        properties.BitsPerSample == 0
    return Track(
        "track",
        path,
        ext.Substring(1),
        file.Length,
        Clean(tag.Title),
        Clean(tag.JoinedPerformers),
        Clean(tag.Album),
        Clean(tag.JoinedAlbumArtists),
        Clean(tag.JoinedGenres),
        tag.Year,
        tag.Track,
        tag.Disc,
        properties.Duration.TotalSeconds,
        rate,
        properties.AudioSampleRate,
        properties.AudioChannels,
        properties.BitsPerSample,
        Clean(properties.Description),
        artwork,
        sidecar,
        lowBitrate,
        audio.PossiblyCorrupt
    )
}

func Clean(value string?) string? {
    if value == nil || String.IsNullOrWhiteSpace(value) {
        return nil
    }
    return value.Trim()
}
