package Kona.TestSupport

import System
import System.Collections.Generic
import System.IO
import System.Text

/// Synthetic audio and image files small enough to build in memory.
class Fixtures {
    shared {
        /// A valid 1x1 grayscale PNG.
        func Png() []byte {
            return Convert.FromHexString(
                "89504e470d0a1a0a0000000d49484452000000010000000108000000003a7e9b550000000a49444154789c636000000002000148afa4710000000049454e44ae426082"
            )
        }

        /// Forty silent MPEG-1 Layer III frames: the audio part of `Mp3`.
        func MpegAudio() []byte {
            let frame = GC.AllocateArray[byte](417)
            frame[0] = 0xFF
            frame[1] = 0xFB
            frame[2] = 0x90
            frame[3] = 0x64
            let audio = MemoryStream()
            var i = 0
            while i < 40 {
                audio.Write(frame, 0, frame.Length)
                i += 1
            }
            return audio.ToArray()
        }

        /// An MP3 with an ID3v2.3 tag (title, artist, album, track 3) and, optionally, a PNG front cover.
        func Mp3(picture bool) []byte {
            let tags = MemoryStream()
            Frame(tags, "TIT2", Text("Example song"))
            Frame(tags, "TPE1", Text("Example artist"))
            Frame(tags, "TALB", Text("Example album"))
            Frame(tags, "TRCK", Text("3"))
            if picture {
                let apic = MemoryStream()
                apic.WriteByte(0)
                apic.Write(Encoding.Latin1.GetBytes("image/png\u0000"))
                apic.WriteByte(3)
                apic.WriteByte(0)
                apic.Write(Png())
                Frame(tags, "APIC", apic.ToArray())
            }
            let body = tags.ToArray()
            let file = MemoryStream()
            file.Write(Encoding.Latin1.GetBytes("ID3"))
            file.WriteByte(3)
            file.WriteByte(0)
            file.WriteByte(0)
            file.WriteByte(byte((body.Length >> 21) & 0x7F))
            file.WriteByte(byte((body.Length >> 14) & 0x7F))
            file.WriteByte(byte((body.Length >> 7) & 0x7F))
            file.WriteByte(byte(body.Length & 0x7F))
            file.Write(body)
            file.Write(MpegAudio())
            return file.ToArray()
        }

        /// An MP4 box: big-endian size, four-character type, payload.
        func Box(type string, payload []byte) []byte {
            let box = MemoryStream()
            BigEndian(box, payload.Length + 8)
            box.Write(Encoding.Latin1.GetBytes(type))
            box.Write(payload)
            return box.ToArray()
        }

        func Concat(parts IEnumerable[[]byte]) []byte {
            let all = MemoryStream()
            for part in parts {
                all.Write(part)
            }
            return all.ToArray()
        }

        /// A non-fragmented MP4 with one track of `samples` (one sample per chunk) stored
        /// in an mdat placed `gap` bytes after the moov. `extra` boxes are added to moov.
        func Mp4(samples List[[]byte], gap int32, extra List[[]byte]) []byte {
            var moov []byte = []byte{}
            var offset = 0
            // Two passes: the moov size decides where the samples land.
            var pass = 0
            while pass < 2 {
                pass += 1
                let stsz = MemoryStream()
                BigEndian(stsz, 0)
                BigEndian(stsz, 0)
                BigEndian(stsz, samples.Count)
                for sample in samples {
                    BigEndian(stsz, sample.Length)
                }
                let stco = MemoryStream()
                BigEndian(stco, 0)
                BigEndian(stco, samples.Count)
                var position = offset
                for sample in samples {
                    BigEndian(stco, position)
                    position += sample.Length
                }
                let stsc = MemoryStream()
                BigEndian(stsc, 0)
                BigEndian(stsc, 1)
                BigEndian(stsc, 1)
                BigEndian(stsc, 1)
                BigEndian(stsc, 1)
                let stsd = MemoryStream()
                BigEndian(stsd, 0)
                BigEndian(stsd, 1)
                stsd.Write(Box("mp4a", GC.AllocateArray[byte](28)))
                let stts = MemoryStream()
                BigEndian(stts, 0)
                BigEndian(stts, 1)
                BigEndian(stts, samples.Count)
                BigEndian(stts, 1024)
                let stbl = Box("stbl", Concat([][]byte{
                    Box("stsd", stsd.ToArray()),
                    Box("stts", stts.ToArray()),
                    Box("stsc", stsc.ToArray()),
                    Box("stsz", stsz.ToArray()),
                    Box("stco", stco.ToArray())
                }))
                let mdia = Box("mdia", Concat([][]byte{Box("mdhd", GC.AllocateArray[byte](24)), Box("minf", stbl)}))
                let parts = List[[]byte]()
                parts.Add(Box("trak", mdia))
                parts.AddRange(extra)
                moov = Box("moov", Concat(parts))
                offset = 16 + moov.Length + gap + 8
            }
            let ftyp = Box("ftyp", Encoding.Latin1.GetBytes("M4A \u0000\u0000\u0000\u0000"))
            let free = gap > 0 ? Box("free", GC.AllocateArray[byte](gap - 8)) : []byte{}
            return Concat([][]byte{ftyp, moov, free, Box("mdat", Concat(samples))})
        }

        func NewTempDir() string {
            let path = Path.Combine(Path.GetTempPath(), "kona-test-" + Guid.NewGuid().ToString("N"))
            Directory.CreateDirectory(path)
            return path
        }

        func Write(path string, data []byte) string {
            Directory.CreateDirectory(Path.GetDirectoryName(path) ?? ".")
            File.WriteAllBytes(path, data)
            return path
        }

        private func Text(value string) []byte {
            return Encoding.Latin1.GetBytes("\u0000" + value)
        }

        private func Frame(stream MemoryStream, id string, payload []byte) {
            stream.Write(Encoding.Latin1.GetBytes(id))
            BigEndian(stream, payload.Length)
            stream.WriteByte(0)
            stream.WriteByte(0)
            stream.Write(payload)
        }

        private func BigEndian(stream MemoryStream, value int32) {
            stream.WriteByte(byte((value >> 24) & 0xFF))
            stream.WriteByte(byte((value >> 16) & 0xFF))
            stream.WriteByte(byte((value >> 8) & 0xFF))
            stream.WriteByte(byte(value & 0xFF))
        }
    }
}
