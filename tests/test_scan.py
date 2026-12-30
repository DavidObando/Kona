import hashlib
import json
from pathlib import Path
import struct
import subprocess
import tempfile
import unittest
import wave
import zlib


PROJECT = Path(__file__).resolve().parents[1]
COMMAND = ["dotnet", str(PROJECT / "src/Kona.Cli.Host/bin/Release/net11.0/kona.dll")]


def png_chunk(kind, data):
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))


PNG = b"\x89PNG\r\n\x1a\n" + b"".join([
    png_chunk(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 0, 0, 0, 0)),
    png_chunk(b"IDAT", zlib.compress(b"\0\0")),
    png_chunk(b"IEND", b""),
])


MPEG_AUDIO = (bytes.fromhex("fffb9064") + bytes(413)) * 40


def write_mp3(path, picture=True):
    def frame(name, payload):
        return name + struct.pack(">I", len(payload)) + b"\0\0" + payload

    tags = b"".join([
        frame(b"TIT2", b"\0Example song"),
        frame(b"TPE1", b"\0Example artist"),
        frame(b"TALB", b"\0Example album"),
        frame(b"TRCK", b"\0" + b"3"),
        frame(b"APIC", b"\0image/png\0\x03\0" + PNG) if picture else b"",
    ])
    size = bytes((len(tags) >> shift) & 0x7F for shift in (21, 14, 7, 0))
    path.write_bytes(b"ID3\x03\0\0" + size + tags + MPEG_AUDIO)


class ScanTest(unittest.TestCase):
    def test_inventory_does_not_modify_library(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp) / "Library"
            album = root / "An album"
            album.mkdir(parents=True)
            write_mp3(album / "tagged.MP3")
            with wave.open(str(album / "untagged.wav"), "wb") as audio:
                audio.setparams((1, 2, 8000, 0, "NONE", "not compressed"))
                audio.writeframes(bytes(16000))
            (album / "Folder.PNG").write_bytes(PNG)
            (album / "broken.mp3").write_bytes(b"not an MP3")
            (album / "._tagged.MP3").write_bytes(b"ignored")
            outside = Path(temp) / "outside"
            outside.mkdir()
            (outside / "not-in-library.mp3").touch()
            symlinks_created = 0
            try:
                (root / "linked").symlink_to(outside, target_is_directory=True)
                symlinks_created += 1
                (album / "linked-file.mp3").symlink_to(outside / "not-in-library.mp3")
                symlinks_created += 1
            except OSError:
                pass

            def snapshot():
                return {
                    path: (hashlib.sha256(path.read_bytes()).digest(), path.stat().st_mtime_ns)
                    for path in album.iterdir()
                }

            before = snapshot()
            result = subprocess.run(COMMAND + ["scan", str(root)], text=True, capture_output=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(before, snapshot())
            rows = [json.loads(line) for line in result.stdout.splitlines()]
            self.assertEqual(rows[0]["type"], "header")
            self.assertEqual(rows[-1], {
                "type": "summary", "tracks": 2, "unreadable": 1, "directoryErrors": 0,
                "otherFiles": 1, "skippedEntries": 1 + symlinks_created,
            })
            tracks = {Path(row["path"]).name: row for row in rows[1:-1]}
            tagged = tracks["tagged.MP3"]
            self.assertEqual(Path(tagged["path"]), Path("An album") / "tagged.MP3")
            self.assertEqual(
                [tagged[k] for k in ("title", "artist", "album", "trackNumber", "artwork")],
                ["Example song", "Example artist", "Example album", 3, "front"],
            )
            self.assertTrue(tagged["lowBitrateReview"])
            untagged = tracks["untagged.wav"]
            self.assertIsNone(untagged["title"])
            self.assertIsNone(untagged["artwork"])
            self.assertEqual(untagged["sidecar"], "Folder.PNG")
            self.assertFalse(untagged["lowBitrateReview"])
            self.assertEqual(tracks["broken.mp3"]["type"], "audioError")

            inventory = Path(temp) / "inventory.jsonl"
            inventory.write_text(result.stdout, encoding="utf-8")
            audit = subprocess.run(COMMAND + ["summarize", str(inventory)], text=True, capture_output=True)
            self.assertEqual(audit.returncode, 0, audit.stderr)
            self.assertIn("| Embedded front cover | 1 |", audit.stdout)
            self.assertIn("| No embedded artwork; same-folder candidate | 1 |", audit.stdout)
            self.assertIn("| Missing `title` | 1 |", audit.stdout)
            self.assertIn("| Low-bitrate review | 1 |", audit.stdout)

            inventory.write_text("\n".join(result.stdout.splitlines()[:-1]), encoding="utf-8")
            interrupted = subprocess.run(COMMAND + ["summarize", str(inventory)], text=True, capture_output=True)
            self.assertEqual(interrupted.returncode, 2)
            self.assertEqual(interrupted.stdout, "")
            self.assertIn("inventory is incomplete", interrupted.stderr)

    def test_missing_root_does_not_emit_inventory(self):
        with tempfile.TemporaryDirectory() as temp:
            result = subprocess.run(
                COMMAND + ["scan", str(Path(temp) / "missing")], text=True, capture_output=True,
            )
            self.assertEqual(result.returncode, 2)
            self.assertEqual(result.stdout, "")

    def test_multiple_batches_report_each_file_once(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            names = {f"broken {i}.mp3" for i in range(71)}
            for name in names:
                (root / name).touch()
            result = subprocess.run(COMMAND + ["scan", str(root), "--jobs", "4"], text=True, capture_output=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            rows = [json.loads(line) for line in result.stdout.splitlines()]
            self.assertEqual(rows[-1]["unreadable"], len(names))
            self.assertCountEqual([row["path"] for row in rows[1:-1]], names)

    def test_artwork_embeds_cover_and_keeps_original(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp) / "Library"
            album = root / "An album"
            album.mkdir(parents=True)
            song = album / "song.mp3"
            write_mp3(song, picture=False)
            original = song.read_bytes()
            (Path(temp) / "cover.png").write_bytes(PNG)
            plan = Path(temp) / "plan.jsonl"
            plan.write_text(json.dumps({"path": "An album/song.mp3", "image": "cover.png"}) + "\n")

            dry = subprocess.run(COMMAND + ["artwork", str(root), str(plan)], text=True, capture_output=True)
            self.assertEqual(dry.returncode, 0, dry.stderr)
            self.assertEqual(json.loads(dry.stdout.splitlines()[0])["status"], "planned")
            self.assertEqual(song.read_bytes(), original)

            escaping = Path(temp) / "escaping.jsonl"
            escaping.write_text(json.dumps({"path": "../Library/An album/song.mp3", "image": "cover.png"}) + "\n")
            escaped = subprocess.run(COMMAND + ["artwork", str(root), str(escaping)], text=True, capture_output=True)
            self.assertEqual(escaped.returncode, 2)

            inside = subprocess.run(
                COMMAND + ["artwork", str(root), str(plan), "--apply", "--backup", str(root / "backup")],
                text=True, capture_output=True,
            )
            self.assertEqual(inside.returncode, 2)

            backup = Path(temp) / "backup"
            applied = subprocess.run(
                COMMAND + ["artwork", str(root), str(plan), "--apply", "--backup", str(backup)],
                text=True, capture_output=True,
            )
            self.assertEqual(applied.returncode, 0, applied.stderr)
            self.assertEqual(json.loads(applied.stdout.splitlines()[0])["status"], "embedded")
            self.assertEqual((backup / "An album/song.mp3").read_bytes(), original)
            updated = song.read_bytes()
            self.assertEqual(updated[-len(MPEG_AUDIO):], MPEG_AUDIO)
            self.assertNotEqual(updated[-128:-125], b"TAG")
            self.assertEqual(sorted(p.name for p in album.iterdir()), ["song.mp3"])

            scan = subprocess.run(COMMAND + ["scan", str(root)], text=True, capture_output=True)
            track = json.loads(scan.stdout.splitlines()[1])
            self.assertEqual([track["title"], track["artwork"]], ["Example song", "front"])

            again = subprocess.run(
                COMMAND + ["artwork", str(root), str(plan), "--apply", "--backup", str(backup)],
                text=True, capture_output=True,
            )
            self.assertEqual(json.loads(again.stdout.splitlines()[0])["status"], "skipped")
            self.assertEqual(song.read_bytes(), updated)

    def test_invalid_worker_count_does_not_start_scan(self):
        result = subprocess.run(
            COMMAND + ["scan", str(PROJECT), "--jobs", "33"], text=True, capture_output=True,
        )
        self.assertEqual(result.returncode, 2)
        self.assertEqual(result.stdout, "")


if __name__ == "__main__":
    unittest.main()
