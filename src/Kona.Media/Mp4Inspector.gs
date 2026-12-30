package Kona.Media

import System
import System.IO
import System.Security.Cryptography

/// Reads the parts of an MP4/M4A file that tagging must never change: every audio
/// sample reached through the sample tables, plus the tables that time them, and
/// separately the iTunes metadata items other than the cover.
class Mp4Inspector {
    shared {
        func Hashes(path string)(Audio string, Metadata string) {
            let info = FileInfo(path)
            if info.Length > 1073741824 {
                throw InvalidDataException("M4A files larger than 1 GiB are not supported.")
            }
            let data = File.ReadAllBytes(path)
            using let hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256)
            let moov = Child(data, 0, data.LongLength, "moov")
            if Find(data, moov.Start, moov.End, "mvex").Start >= 0 || Find(data, 0, data.LongLength, "moof").Start >= 0 {
                throw InvalidDataException("Fragmented M4A files are not supported.")
            }
            var samples = 0L
            var offset = moov.Start
            while offset < moov.End {
                let box = Box(data, offset, moov.End)
                if box.Type == "trak" {
                    let mdia = Child(data, box.Start, box.End, "mdia")
                    let mdhd = Child(data, mdia.Start, mdia.End, "mdhd")
                    hash.AppendData(data, Int32(mdhd.Start), Int32(mdhd.End - mdhd.Start))
                    let minf = Child(data, mdia.Start, mdia.End, "minf")
                    let stbl = Child(data, minf.Start, minf.End, "stbl")
                    let stsd = Child(data, stbl.Start, stbl.End, "stsd")
                    if stsd.End - stsd.Start >= 16 {
                        let format = System.Text.Encoding.Latin1.GetString(data, Int32(stsd.Start + 12), 4)
                        if format == "enca" || format == "encv" || format == "drms" {
                            throw InvalidDataException("Encrypted M4A files are not supported.")
                        }
                    }
                    for aux in []string{"saio", "saiz", "senc"} {
                        if Find(data, stbl.Start, stbl.End, aux).Start >= 0 {
                            throw InvalidDataException("M4A files with auxiliary sample data are not supported.")
                        }
                    }
                    for type in []string{"stsd", "stts", "ctts", "stsc", "stsz"} {
                        let table = Find(data, stbl.Start, stbl.End, type)
                        if table.Start >= 0 {
                            hash.AppendData(System.Text.Encoding.Latin1.GetBytes(type))
                            hash.AppendData(data, Int32(table.Start), Int32(table.End - table.Start))
                        }
                    }
                    samples += HashSamples(data, stbl.Start, stbl.End, hash)
                }
                offset = box.End
            }
            if samples == 0 {
                throw InvalidDataException("The M4A file has no audio samples.")
            }
            return (Convert.ToHexString(hash.GetHashAndReset()), MetadataHash(data, moov.Start, moov.End))
        }

        private func MetadataHash(data []byte, start int64, end int64) string {
            using let hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256)
            let udta = Find(data, start, end, "udta")
            if udta.Start >= 0 {
                let meta = Find(data, udta.Start, udta.End, "meta")
                if meta.Start >= 0 {
                    var ilst = Find(data, meta.Start + 4, meta.End, "ilst")
                    if ilst.Start >= 0 {
                        var offset = ilst.Start
                        while offset < ilst.End {
                            let box = Box(data, offset, ilst.End)
                            if box.Type != "covr" {
                                hash.AppendData(System.Text.Encoding.Latin1.GetBytes(box.Type))
                                hash.AppendData(data, Int32(box.Start), Int32(box.End - box.Start))
                            }
                            offset = box.End
                        }
                    }
                }
            }
            return Convert.ToHexString(hash.GetHashAndReset())
        }

        private func HashSamples(data []byte, start int64, end int64, hash IncrementalHash) int64 {
            let stsz = Child(data, start, end, "stsz")
            let stsc = Child(data, start, end, "stsc")
            var stco = Find(data, start, end, "stco")
            let wide = stco.Start < 0
            if wide {
                stco = Child(data, start, end, "co64")
            }
            let fixedSize = U32(data, stsz.Start + 4, stsz.End)
            let samples = U32(data, stsz.Start + 8, stsz.End)
            let chunks = U32(data, stco.Start + 4, stco.End)
            let runs = U32(data, stsc.Start + 4, stsc.End)
            if samples > 0 && (runs == 0 || U32(data, stsc.Start + 8, stsc.End) != 1) {
                throw InvalidDataException("The MP4 sample-to-chunk table is invalid.")
            }
            var sample = 0L
            var run = 0L
            var chunk = 1L
            while chunk <= chunks {
                while run + 1 < runs && U32(data, stsc.Start + 8 + (run + 1) * 12, stsc.End) <= chunk {
                    run += 1
                }
                let perChunk = U32(data, stsc.Start + 8 + run * 12 + 4, stsc.End)
                var position = wide ?
                    U64(data, stco.Start + 8 + (chunk - 1) * 8, stco.End) :
                    U32(data, stco.Start + 8 + (chunk - 1) * 4, stco.End)
                var i = 0L
                while i < perChunk {
                    if sample >= samples {
                        throw InvalidDataException("The MP4 chunk table describes more samples than exist.")
                    }
                    let size = fixedSize != 0 ? fixedSize : U32(data, stsz.Start + 12 + sample * 4, stsz.End)
                    if position + size > data.LongLength {
                        throw InvalidDataException("An MP4 sample lies outside the file.")
                    }
                    hash.AppendData(BitConverter.GetBytes(size))
                    hash.AppendData(data, Int32(position), Int32(size))
                    position += size
                    sample += 1
                    i += 1
                }
                chunk += 1
            }
            if sample != samples {
                throw InvalidDataException("The MP4 sample tables are inconsistent.")
            }
            return samples
        }

        private func Box(data []byte, offset int64, end int64)(Type string, Start int64, End int64) {
            var size = U32(data, offset, end)
            var header = 8L
            if size == 1 {
                size = U64(data, offset + 8, end)
                header = 16
            } else if size == 0 {
                size = end - offset
            }
            if size < header || offset + size > end {
                throw InvalidDataException("An MP4 box has an invalid size.")
            }
            return (System.Text.Encoding.Latin1.GetString(data, Int32(offset + 4), 4), offset + header, offset + size)
        }

        private func Find(data []byte, start int64, end int64, type string)(Start int64, End int64) {
            var offset = start
            while offset < end {
                let box = Box(data, offset, end)
                if box.Type == type {
                    return (box.Start, box.End)
                }
                offset = box.End
            }
            return (-1L, -1L)
        }

        private func Child(data []byte, start int64, end int64, type string)(Start int64, End int64) {
            let box = Find(data, start, end, type)
            if box.Start < 0 {
                throw InvalidDataException("The MP4 " + type + " box is missing.")
            }
            return box
        }

        private func U32(data []byte, offset int64, end int64) int64 {
            if offset < 0 || offset + 4 > end {
                throw InvalidDataException("An MP4 table is truncated.")
            }
            let i = Int32(offset)
            return (Int64(data[i]) << 24) | (Int64(data[i + 1]) << 16) | (Int64(data[i + 2]) << 8) | Int64(data[i + 3])
        }

        private func U64(data []byte, offset int64, end int64) int64 {
            let value = (U32(data, offset, end) << 32) | U32(data, offset + 4, end)
            if value < 0 {
                throw InvalidDataException("An MP4 offset is too large.")
            }
            return value
        }
    }
}
