package Kona.Cli.Host

import System
import System.IO

func Main(args[]string) int32 {
    let usage = "Usage: kona scan <library-directory> [--jobs <1-32>]\n       kona summarize <inventory.jsonl>\n       kona artwork <library-directory> <plan.jsonl> [--apply --backup <directory>] [--jobs <1-32>]"
    if args.Length == 1 && (args[0] == "--help" || args[0] == "-h") {
        Console.WriteLine(usage)
        return 0
    }
    var jobs = 8
    var backup string? = nil
    var apply = false
    let command = args.Length > 0 ? args[0] : ""
    let positional = command == "artwork" ? 3 : 2
    var valid = (command == "scan" || command == "summarize" || command == "artwork") && args.Length >= positional
    var i = positional
    while valid && i < args.Length {
        if args[i] == "--jobs" && command != "summarize" && i + 1 < args.Length &&
            Int32.TryParse(args[i + 1], &jobs) && jobs >= 1 && jobs <= 32 {
            i += 2
        } else if args[i] == "--backup" && command == "artwork" && i + 1 < args.Length && backup == nil {
            backup = args[i + 1]
            i += 2
        } else if args[i] == "--apply" && command == "artwork" && !apply {
            apply = true
            i += 1
        } else {
            valid = false
        }
    }
    if !valid || apply != (backup != nil) {
        Console.Error.WriteLine(usage)
        return 2
    }

    try {
        let root = Path.GetFullPath(args[1])
        if command == "summarize" {
            return Summarize(root)
        }
        let directory = DirectoryInfo(root)
        if !directory.Exists || (directory.Attributes & FileAttributes.ReparsePoint) != 0 {
            Console.Error.WriteLine("Not an accessible library directory: " + root)
            return 2
        }
        if command == "artwork" {
            if backup != nil {
                backup = Path.GetFullPath(backup)
                let rootPrefix = Path.TrimEndingDirectorySeparator(root) + Path.DirectorySeparatorChar
                if (backup + Path.DirectorySeparatorChar).StartsWith(rootPrefix, StringComparison.OrdinalIgnoreCase) ||
                    (root + Path.DirectorySeparatorChar).StartsWith(Path.TrimEndingDirectorySeparator(backup) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) {
                    Console.Error.WriteLine("The backup directory must be outside the library: " + backup)
                    return 2
                }
            }
            return Artwork(directory, Path.GetFullPath(args[2]), backup, jobs)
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
