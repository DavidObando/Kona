package Kona.Cli.Host

import System
import System.IO

func Main(args[]string) int32 {
    let usage = "Usage: kona scan <library-directory> [--jobs <1-32>]\n       kona summarize <inventory.jsonl>"
    if args.Length == 1 && (args[0] == "--help" || args[0] == "-h") {
        Console.WriteLine(usage)
        return 0
    }
    var jobs = 8
    let summarize = args.Length == 2 && args[0] == "summarize"
    if !summarize &&
        (
        (args.Length != 2 && args.Length != 4) ||
            args[0] != "scan" ||
            (args.Length == 4 && (args[2] != "--jobs" || !Int32.TryParse(args[3], &jobs) || jobs < 1 || jobs > 32))
    ) {
        Console.Error.WriteLine(usage)
        return 2
    }

    try {
        let root = Path.GetFullPath(args[1])
        if summarize {
            return Summarize(root)
        }
        let directory = DirectoryInfo(root)
        if !directory.Exists || (directory.Attributes & FileAttributes.ReparsePoint) != 0 {
            Console.Error.WriteLine("Not an accessible library directory: " + root)
            return 2
        }
        return Scan(directory, jobs)
    } catch (e IOException) {
        Console.Error.WriteLine(e.Message)
        return 2
    } catch (e UnauthorizedAccessException) {
        Console.Error.WriteLine(e.Message)
        return 2
    } catch (e ArgumentException) {
        Console.Error.WriteLine(e.Message)
        return 2
    }
}
