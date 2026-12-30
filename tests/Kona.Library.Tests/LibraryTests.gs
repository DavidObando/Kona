package Kona.Library.Tests

import Kona.Library
import Kona.TestSupport
import System
import System.Collections.Generic
import System.IO
import System.Security.Cryptography
import System.Threading
import Xunit

class ScannerTests {
    private func Inventory(root string, jobs int32)(Lines List[string], Records List[object], Summary ScanSummary) {
        let records = List[object]()
        let lines = List[string]()
        lines.Add(InventoryJson.Serialize(ScanHeader("header", 1, root)))
        let summary = LibraryScanner.Scan(
            DirectoryInfo(root),
            jobs,
            (record object) -> {
                records.Add(record)
                lines.Add(InventoryJson.Serialize(record))
            },
            nil,
            CancellationToken.None
        )
        lines.Add(InventoryJson.Serialize(summary))
        return (lines, records, summary)
    }

    private func Snapshot(dir string) Dictionary[string, string] {
        let result = Dictionary[string, string]()
        for file in Directory.GetFiles(dir, "*", SearchOption.AllDirectories) {
            result[file] = Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(file))) + File.GetLastWriteTimeUtc(file).Ticks.ToString()
        }
        return result
    }

    @Fact
    func Scan_InventoriesTracksWithoutModifyingTheLibrary() {
        let root = Fixtures.NewTempDir()
        try {
            let album = Path.Combine(root, "An album")
            Fixtures.Write(Path.Combine(album, "tagged.MP3"), Fixtures.Mp3(true))
            Fixtures.Write(Path.Combine(album, "untagged.mp3"), Fixtures.Mp3(false))
            Fixtures.Write(Path.Combine(album, "Folder.PNG"), Fixtures.Png())
            Fixtures.Write(Path.Combine(album, "broken.mp3"), System.Text.Encoding.ASCII.GetBytes("not an MP3"))
            Fixtures.Write(Path.Combine(album, "._tagged.MP3"), []byte{1})
            let before = Snapshot(root)
            let result = Inventory(root, 2)
            Assert.Equal(before, Snapshot(root))
            Assert.Equal(ScanSummary("summary", 2, 1, 0, 1, 1), result.Summary)
            var tagged Track? = nil
            var untagged Track? = nil
            var errors = 0
            for record in result.Records {
                if record is Track track {
                    if track.Path.EndsWith("tagged.MP3") && !track.Path.EndsWith("untagged.mp3") {
                        tagged = track
                    } else {
                        untagged = track
                    }
                } else {
                    errors += 1
                }
            }
            Assert.Equal(1, errors)
            Assert.Equal(Path.Combine("An album", "tagged.MP3"), tagged!!.Path)
            Assert.Equal("front", tagged!!.Artwork)
            Assert.True(tagged!!.LowBitrateReview)
            Assert.Null(untagged!!.Artwork)
            Assert.Equal("Folder.PNG", untagged!!.Sidecar)
        } finally {
            Directory.Delete(root, true)
        }
    }

    @Fact
    func Scan_ReportsEachFileOnceAcrossBatches() {
        let root = Fixtures.NewTempDir()
        try {
            var i = 0
            while i < 71 {
                File.WriteAllBytes(Path.Combine(root, "broken " + i.ToString() + ".mp3"), []byte{})
                i += 1
            }
            let result = Inventory(root, 4)
            Assert.Equal(71, result.Summary.Unreadable)
            let paths = HashSet[string]()
            for record in result.Records {
                Assert.True(paths.Add((record as ScanError)!!.Path))
            }
        } finally {
            Directory.Delete(root, true)
        }
    }

    @Fact
    func Audit_CountsFindingsAndRejectsIncompleteInventories() {
        let root = Fixtures.NewTempDir()
        let inventory = Path.Combine(Fixtures.NewTempDir(), "inventory.jsonl")
        try {
            Fixtures.Write(Path.Combine(root, "a", "tagged.mp3"), Fixtures.Mp3(true))
            Fixtures.Write(Path.Combine(root, "a", "untagged.mp3"), Fixtures.Mp3(false))
            Fixtures.Write(Path.Combine(root, "a", "cover.jpg"), Fixtures.Png())
            let lines = Inventory(root, 2).Lines
            File.WriteAllLines(inventory, lines)
            let markdown = LibraryAudit.Load(inventory).Markdown()
            Assert.Contains("| Embedded front cover | 1 |", markdown)
            Assert.Contains("| No embedded artwork; same-folder candidate | 1 |", markdown)
            Assert.Contains("| Low-bitrate review | 2 |", markdown)
            Assert.Equal(2, InventoryReader.Tracks(inventory).Count)
            Assert.Equal(root, InventoryReader.Root(inventory))
            lines.RemoveAt(lines.Count - 1)
            File.WriteAllLines(inventory, lines)
            Assert.Throws[InvalidDataException](() -> LibraryAudit.Load(inventory))
            Assert.Throws[InvalidDataException](() -> InventoryReader.Tracks(inventory))
        } finally {
            Directory.Delete(root, true)
            Directory.Delete(Path.GetDirectoryName(inventory)!!, true)
        }
    }
}

class ArtworkOperationTests {
    private func Plan(dir string, lines []string) string {
        let path = Path.Combine(dir, "plan.jsonl")
        File.WriteAllLines(path, lines)
        return path
    }

    private func Run(root string, plan string, backup string?) List[ArtworkResult] {
        let results = List[ArtworkResult]()
        ArtworkOperation.Run(root, ArtworkPlan.Read(root, plan), backup, 2, (r ArtworkResult) -> results.Add(r), CancellationToken.None)
        return results
    }

    @Fact
    func Run_DryRunThenApply_KeepsVerifiedOriginalAndSkipsDoneFiles() {
        let temp = Fixtures.NewTempDir()
        try {
            let root = Path.Combine(temp, "Library")
            let song = Fixtures.Write(Path.Combine(root, "An album", "song.mp3"), Fixtures.Mp3(false))
            let original = File.ReadAllBytes(song)
            Fixtures.Write(Path.Combine(temp, "cover.png"), Fixtures.Png())
            let plan = Plan(temp, []string{"{\"path\": \"An album/song.mp3\", \"image\": \"cover.png\"}"})

            Assert.Equal("planned", Run(root, plan, nil)[0].Status)
            Assert.Equal(original, File.ReadAllBytes(song))

            let backup = Path.Combine(temp, "backup")
            let applied = Run(root, plan, backup)[0]
            Assert.Equal("embedded", applied.Status)
            Assert.Equal(original, File.ReadAllBytes(Path.Combine(backup, "An album", "song.mp3")))
            Assert.True(Kona.Media.ArtworkEmbedder.HasArtwork(song))
            Assert.Single(Directory.GetFiles(Path.Combine(root, "An album")))

            let updated = File.ReadAllBytes(song)
            Assert.Equal("skipped", Run(root, plan, backup)[0].Status)
            Assert.Equal(updated, File.ReadAllBytes(song))
        } finally {
            Directory.Delete(temp, true)
        }
    }

    @Fact
    func Run_RefusesToReplaceWhenADifferentBackupExists() {
        let temp = Fixtures.NewTempDir()
        try {
            let root = Path.Combine(temp, "Library")
            let song = Fixtures.Write(Path.Combine(root, "song.mp3"), Fixtures.Mp3(false))
            let original = File.ReadAllBytes(song)
            Fixtures.Write(Path.Combine(temp, "cover.png"), Fixtures.Png())
            let backup = Path.Combine(temp, "backup")
            Fixtures.Write(Path.Combine(backup, "song.mp3"), []byte{1, 2, 3})
            let result = Run(root, Plan(temp, []string{"{\"path\": \"song.mp3\", \"image\": \"cover.png\"}"}), backup)[0]
            Assert.Equal("failed", result.Status)
            Assert.Equal(original, File.ReadAllBytes(song))
        } finally {
            Directory.Delete(temp, true)
        }
    }

    @Fact
    func Plan_RejectsEscapingAndDuplicatePaths() {
        let temp = Fixtures.NewTempDir()
        try {
            let root = Path.Combine(temp, "Library")
            Directory.CreateDirectory(root)
            Assert.Throws[PlanException](() -> ArtworkPlan.Read(root, Plan(temp, []string{"{\"path\": \"../Library/a.mp3\", \"image\": \"c.png\"}"})))
            Assert.Throws[PlanException](
                () -> ArtworkPlan.Read(root, Plan(temp, []string{"{\"path\": \"A/b.mp3\", \"image\": \"c.png\"}", "{\"path\": \"a/B.mp3\", \"image\": \"c.png\"}"}))
            )
        } finally {
            Directory.Delete(temp, true)
        }
    }

    @Fact
    func Run_RejectsABackupFolderInsideTheLibrary() {
        let temp = Fixtures.NewTempDir()
        try {
            let root = Path.Combine(temp, "Library")
            Directory.CreateDirectory(root)
            Assert.Throws[PlanException](() -> ArtworkOperation.Run(root, List[ArtworkEntry](), Path.Combine(root, "backup"), 1, (r ArtworkResult) -> {}, CancellationToken.None))
        } finally {
            Directory.Delete(temp, true)
        }
    }
}
