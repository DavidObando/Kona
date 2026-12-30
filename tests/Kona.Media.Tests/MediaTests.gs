package Kona.Media.Tests

import Kona.Media
import Kona.TestSupport
import System
import System.Collections.Generic
import System.IO
import System.Text
import Xunit

class AudioReaderTests {
    @Fact
    func Read_TaggedMp3_ReturnsTagsAndFrontCover() {
        let dir = Fixtures.NewTempDir()
        try {
            let path = Fixtures.Write(Path.Combine(dir, "song.mp3"), Fixtures.Mp3(true))
            let info = AudioReader.Read(path)
            Assert.Equal("Example song", info.Title)
            Assert.Equal("Example artist", info.Artist)
            Assert.Equal("Example album", info.Album)
            Assert.Equal(3u, info.TrackNumber)
            Assert.Equal("front", info.Artwork)
        } finally {
            Directory.Delete(dir, true)
        }
    }
}

class ArtworkEmbedderTests {
    @Fact
    func Embed_Mp3_AddsCoverWithoutTouchingAudioOrAddingId3v1() {
        let dir = Fixtures.NewTempDir()
        try {
            let path = Fixtures.Write(Path.Combine(dir, "song.mp3"), Fixtures.Mp3(false))
            Assert.False(ArtworkEmbedder.HasArtwork(path))
            let result = ArtworkEmbedder.Embed(path, Fixtures.Png())
            Assert.Equal(EmbedStatus.Embedded, result.Status)
            let bytes = File.ReadAllBytes(path)
            let audio = Fixtures.MpegAudio()
            Assert.Equal(audio, bytes[(bytes.Length - audio.Length)..])
            Assert.True(ArtworkEmbedder.HasArtwork(path))
            Assert.Equal("Example song", AudioReader.Read(path).Title)
            Assert.Equal(EmbedStatus.AlreadyHasArtwork, ArtworkEmbedder.Embed(path, Fixtures.Png()).Status)
        } finally {
            Directory.Delete(dir, true)
        }
    }

    @Fact
    func Embed_RejectsImagesThatAreNotJpegOrPng() {
        let dir = Fixtures.NewTempDir()
        try {
            let path = Fixtures.Write(Path.Combine(dir, "song.mp3"), Fixtures.Mp3(false))
            let before = File.ReadAllBytes(path)
            let result = ArtworkEmbedder.Embed(path, Encoding.ASCII.GetBytes("GIF89a"))
            Assert.Equal(EmbedStatus.Rejected, result.Status)
            Assert.Equal(before, File.ReadAllBytes(path))
        } finally {
            Directory.Delete(dir, true)
        }
    }
}

class ImageTests {
    @Fact
    func NormalizeImage_CutsJpegDataAfterTheEndMarker() {
        let jpeg = []byte{0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 0xFF, 0xD9}
        Assert.Equal(jpeg, ArtworkEmbedder.NormalizeImage(jpeg))
        Assert.Equal(jpeg, ArtworkEmbedder.NormalizeImage([]byte{0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 0xFF, 0xD9, 0}))
        Assert.Equal(jpeg, ArtworkEmbedder.NormalizeImage([]byte{0xFF, 0xD8, 0xFF, 0xE0, 1, 2, 0xFF, 0xD9, 0x54, 0x41, 0x47}))
        let png = Fixtures.Png()
        Assert.Equal(png, ArtworkEmbedder.NormalizeImage(png))
    }
}

class Mp4InspectorTests {
    private func Samples(first byte) List[[]byte] {
        let samples = List[[]byte]()
        samples.Add([]byte{first, 2, 3})
        samples.Add([]byte{4, 5, 6, 7})
        return samples
    }

    private func HashOf(data []byte)(Audio string, Metadata string) {
        let dir = Fixtures.NewTempDir()
        try {
            return Mp4Inspector.Hashes(Fixtures.Write(Path.Combine(dir, "a.m4a"), data))
        } finally {
            Directory.Delete(dir, true)
        }
    }

    @Fact
    func Hashes_FollowSamplesWhenTheMediaDataMoves() {
        let near = HashOf(Fixtures.Mp4(Samples(1), 0, List[[]byte]()))
        let far = HashOf(Fixtures.Mp4(Samples(1), 4096, List[[]byte]()))
        Assert.Equal(near.Audio, far.Audio)
    }

    @Fact
    func Hashes_ChangeWhenASampleChanges() {
        Assert.NotEqual(
            HashOf(Fixtures.Mp4(Samples(1), 0, List[[]byte]())).Audio,
            HashOf(Fixtures.Mp4(Samples(9), 0, List[[]byte]())).Audio
        )
    }

    @Fact
    func Hashes_IgnoreTheCoverButNotOtherMetadata() {
        let title = Fixtures.Box("\u00A9nam", Encoding.ASCII.GetBytes("data"))
        let cover = Fixtures.Box("covr", Encoding.ASCII.GetBytes("image"))
        let withoutCover = HashOf(Fixtures.Mp4(Samples(1), 0, Udta([][]byte{title})))
        let withCover = HashOf(Fixtures.Mp4(Samples(1), 0, Udta([][]byte{title, cover})))
        let retitled = HashOf(Fixtures.Mp4(Samples(1), 0, Udta([][]byte{Fixtures.Box("\u00A9nam", Encoding.ASCII.GetBytes("other"))})))
        Assert.Equal(withoutCover.Metadata, withCover.Metadata)
        Assert.NotEqual(withoutCover.Metadata, retitled.Metadata)
    }

    @Fact
    func Hashes_RejectFragmentedFiles() {
        let extra = List[[]byte]()
        extra.Add(Fixtures.Box("mvex", []byte{}))
        Assert.Throws[InvalidDataException](() -> HashOf(Fixtures.Mp4(Samples(1), 0, extra)))
    }

    @Fact
    func Hashes_RejectFilesWithoutSamples() {
        Assert.Throws[InvalidDataException](() -> HashOf(Fixtures.Mp4(List[[]byte](), 0, List[[]byte]())))
    }

    private func Udta(items [][]byte) List[[]byte] {
        let ilst = Fixtures.Box("ilst", Fixtures.Concat(items))
        let meta = Fixtures.Box("meta", Fixtures.Concat([][]byte{GC.AllocateArray[byte](4), ilst}))
        let list = List[[]byte]()
        list.Add(Fixtures.Box("udta", meta))
        return list
    }
}
