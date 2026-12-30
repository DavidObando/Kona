package Kona.Cli.Host

import Kona.Cli

/// `kona`: the terminal UI when started bare in a terminal, otherwise one command.
func Main(args []string) int32 {
    return CliRunner.RunStandalone(args)
}
