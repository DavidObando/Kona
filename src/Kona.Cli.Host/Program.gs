package Kona.Cli.Host

import System
import System.IO

func Main(args[]string) int32 {
    if args.Length == 1 && (args[0] == "--help" || args[0] == "-h") {
        Console.WriteLine("Usage: kona scan <library-directory>")
        return 0
    }
    if args.Length != 2 || args[0] != "scan" {
        Console.Error.WriteLine("Usage: kona scan <library-directory>")
        return 2
    }

    try {
        let root = Path.GetFullPath(args[1])
        let directory = DirectoryInfo(root)
        if !directory.Exists || (directory.Attributes & FileAttributes.ReparsePoint) != 0 {
            Console.Error.WriteLine("Not an accessible library directory: " + root)
            return 2
        }
        return Scan(directory)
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
