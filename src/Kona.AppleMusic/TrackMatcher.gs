package Kona.AppleMusic

import Kona.Library
import System
import System.Collections.Generic
import System.Globalization
import System.Linq
import System.Text

/// How a library file was matched to Music tracks. Tier is "album" (title, artist
/// and album agree), "titleArtist" (album differs), or "none"; "-ambiguous" is
/// appended when the candidates disagree on cloud status. CloudStatus is the
/// shared status, "mixed", or nil when nothing matched.
data class TrackMatch(Path string, Tier string, CloudStatus string?, Candidates List[MusicTrack])

/// Matches library files to Music tracks by normalized title and artist with
/// durations within two seconds, preferring candidates on the same album. Cloud-only
/// tracks have no file location, so paths cannot be used.
class TrackMatcher {
    private let byTitleArtist Dictionary[string, List[MusicTrack]]

    init(music IEnumerable[MusicTrack]) {
        byTitleArtist = Dictionary[string, List[MusicTrack]](StringComparer.Ordinal)
        for track in music {
            let key = Key(track.Name, track.Artist)
            var list List[MusicTrack]? = nil
            if !byTitleArtist.TryGetValue(key, &list) {
                list = List[MusicTrack]()
                byTitleArtist[key] = list
            }
            list!!.Add(track)
        }
    }

    func Match(track Track) TrackMatch {
        let candidates = List[MusicTrack]()
        var list List[MusicTrack]? = nil
        if byTitleArtist.TryGetValue(Key(track.Title, track.Artist), &list) {
            for music in list!! {
                if Math.Abs(music.DurationSeconds - track.DurationSeconds) <= 2.0 {
                    candidates.Add(music)
                }
            }
        }
        let album = Normalize(track.Album)
        let sameAlbum = List[MusicTrack]()
        for music in candidates {
            if Normalize(music.Album) == album {
                sameAlbum.Add(music)
            }
        }
        let pick = sameAlbum.Count > 0 ? sameAlbum : candidates
        var tier = sameAlbum.Count > 0 ? "album" : (candidates.Count > 0 ? "titleArtist" : "none")
        let statuses = SortedSet[string](StringComparer.Ordinal)
        for music in pick {
            statuses.Add(music.CloudStatus)
        }
        if tier != "none" && pick.Count > 1 && statuses.Count > 1 {
            tier += "-ambiguous"
        }
        let status string? = statuses.Count == 1 ? statuses.Min : (statuses.Count > 1 ? "mixed" : nil)
        return TrackMatch(track.Path, tier, status, pick)
    }

    shared {
        /// Accent-, case- and punctuation-insensitive: "Beyoncé — Halo!" becomes "beyoncehalo".
        func Normalize(value string?) string {
            if value == nil {
                return ""
            }
            let sb = StringBuilder()
            for c in value.Normalize(NormalizationForm.FormKD) {
                let lower = Char.ToLowerInvariant(c)
                if (lower >= 'a' && lower <= 'z') || (lower >= '0' && lower <= '9') {
                    sb.Append(lower)
                }
            }
            return sb.ToString()
        }

        private func Key(title string?, artist string?) string {
            return Normalize(title) + "\u0001" + Normalize(artist)
        }
    }
}
