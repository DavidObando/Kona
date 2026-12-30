package Kona.AppleMusic

import Kona.Library
import System
import System.Collections.Generic
import System.IO

/// Tracks without embedded artwork that share a folder and album, and where their
/// cover can come from: a Music track's artwork, a same-folder image, or nowhere yet.
data class ArtworkGroup(Folder string, Album string?, Paths List[string], PersistentId string?, Sidecar string?)

data class ArtworkPlanStats(Planned int32, FromMusic int32, FromSidecar int32, WithoutSource int32, Groups int32)

class ArtworkPlanner {
    shared {
        /// Groups the inventory tracks that lack artwork by folder and album, and picks
        /// one matched Music track per group (preferring "matched" cloud status).
        func Group(tracks IEnumerable[Track], matcher TrackMatcher) List[ArtworkGroup] {
            let groups = Dictionary[string, List[Track]](StringComparer.Ordinal)
            let order = List[string]()
            for track in tracks {
                if track.Artwork != nil {
                    continue
                }
                let key = (Path.GetDirectoryName(track.Path) ?? "") + "\u0001" + (track.Album ?? "").ToLowerInvariant()
                var list List[Track]? = nil
                if !groups.TryGetValue(key, &list) {
                    list = List[Track]()
                    groups[key] = list
                    order.Add(key)
                }
                list!!.Add(track)
            }
            order.Sort(StringComparer.Ordinal)
            let result = List[ArtworkGroup]()
            for key in order {
                let members = groups[key]
                members.Sort((a Track, b Track) -> Compare(a, b))
                var chosen string? = nil
                for track in members {
                    let match = matcher.Match(track)
                    if (match.Tier == "album" || match.Tier == "album-ambiguous") && match.Candidates.Count > 0 {
                        var best = match.Candidates[0]
                        for candidate in match.Candidates {
                            if candidate.CloudStatus == "matched" {
                                best = candidate
                                break
                            }
                        }
                        chosen = best.PersistentId
                        break
                    }
                }
                let paths = List[string]()
                for track in members {
                    paths.Add(track.Path)
                }
                result.Add(ArtworkGroup(Path.GetDirectoryName(members[0].Path) ?? "", members[0].Album, paths, chosen, members[0].Sidecar))
            }
            return result
        }

        /// Plan entries for every group with a source: the exported Music artwork in
        /// `cache` when present, otherwise the folder's sidecar image under `root`.
        func Plan(groups IEnumerable[ArtworkGroup], cache string, root string)(Entries List[ArtworkEntry], Stats ArtworkPlanStats) {
            let entries = List[ArtworkEntry]()
            var fromMusic = 0
            var fromSidecar = 0
            var without = 0
            var count = 0
            for group in groups {
                count += 1
                var image string? = nil
                if group.PersistentId != nil && File.Exists(Path.Combine(cache, group.PersistentId + ".img")) {
                    image = Path.GetFullPath(Path.Combine(cache, group.PersistentId + ".img"))
                    fromMusic += group.Paths.Count
                } else if group.Sidecar != nil {
                    image = Path.GetFullPath(Path.Combine(root, group.Folder, group.Sidecar))
                    fromSidecar += group.Paths.Count
                } else {
                    without += group.Paths.Count
                    continue
                }
                for path in group.Paths {
                    entries.Add(ArtworkEntry(path, image))
                }
            }
            return (entries, ArtworkPlanStats(entries.Count, fromMusic, fromSidecar, without, count))
        }

        private func Compare(a Track, b Track) int32 {
            if a.DiscNumber != b.DiscNumber {
                return a.DiscNumber.CompareTo(b.DiscNumber)
            }
            if a.TrackNumber != b.TrackNumber {
                return a.TrackNumber.CompareTo(b.TrackNumber)
            }
            return String.CompareOrdinal(a.Path, b.Path)
        }
    }
}
