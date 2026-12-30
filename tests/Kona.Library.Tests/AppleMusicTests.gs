package Kona.Library.Tests

import Kona.AppleMusic
import Kona.Library
import System
import System.Collections.Generic
import Xunit

class AppleMusicTests {
    private func Song(path string, title string, artist string, album string, seconds float64, artwork string?) Track {
        return Track("track", path, "m4a", 1L, title, artist, album, nil, nil, 0u, 1u, 0u, seconds, 256, 44100, 2, 0, nil, artwork, nil, false, false)
    }

    private func Music(id string, name string, artist string, album string, seconds float64, cloud string) MusicTrack {
        return MusicTrack(id, name, artist, album, seconds, 256, "AAC audio file", cloud)
    }

    @Fact
    func Normalize_IgnoresAccentsCaseAndPunctuation() {
        Assert.Equal("beyoncehalo", TrackMatcher.Normalize("Beyoncé — Halo!"))
    }

    @Fact
    func Match_PrefersTheSameAlbumAndRequiresCloseDurations() {
        let matcher = TrackMatcher([]MusicTrack{
            Music("A", "Hurt", "Nine Inch Nails", "The Downward Spiral", 373.0, "matched"),
            Music("B", "Hurt", "Nine Inch Nails", "Live", 380.0, "uploaded"),
            Music("C", "Hurt", "Nine Inch Nails", "Other", 372.5, "uploaded"),
        })
        let album = matcher.Match(Song("a.m4a", "hurt", "nine inch nails", "the downward spiral", 374.0, nil))
        Assert.Equal("album", album.Tier)
        Assert.Equal("matched", album.CloudStatus)
        Assert.Equal("A", album.Candidates[0].PersistentId)
        let other = matcher.Match(Song("b.m4a", "Hurt", "Nine Inch Nails", "Unknown", 373.0, nil))
        Assert.Equal("titleArtist-ambiguous", other.Tier)
        Assert.Equal("mixed", other.CloudStatus)
        Assert.Equal("none", matcher.Match(Song("c.m4a", "Hurt", "Nine Inch Nails", "Live", 300.0, nil)).Tier)
    }

    @Fact
    func Plan_GroupsFoldersAndFallsBackToFolderImages() {
        let matcher = TrackMatcher([]MusicTrack{Music("ID1", "One", "Band", "First", 100.0, "matched")})
        let tracks = []Track{
            Song("Band/First/02 Two.m4a", "Two", "Band", "First", 90.0, nil),
            Song("Band/First/01 One.m4a", "One", "Band", "First", 100.0, nil),
            Song("Band/First/03 Done.m4a", "Done", "Band", "First", 80.0, "front"),
            Song("Band/Second/01 Else.m4a", "Else", "Band", "Second", 80.0, nil),
        }
        let groups = ArtworkPlanner.Group(tracks, matcher)
        Assert.Equal(2, groups.Count)
        Assert.Equal("ID1", groups[0].PersistentId)
        Assert.Equal(2, groups[0].Paths.Count)
        Assert.Null(groups[1].PersistentId)
        let cache = Kona.TestSupport.Fixtures.NewTempDir()
        try {
            System.IO.File.WriteAllBytes(System.IO.Path.Combine(cache, "ID1.img"), Kona.TestSupport.Fixtures.Png())
            let plan = ArtworkPlanner.Plan(groups, cache, "/library")
            Assert.Equal(2, plan.Stats.Planned)
            Assert.Equal(1, plan.Stats.WithoutSource)
        } finally {
            System.IO.Directory.Delete(cache, true)
        }
    }
}
