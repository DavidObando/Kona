package Kona.Cli.Tests

import Kona.Cli
import Kona.TestSupport
import System
import System.IO
import Xunit

class CliRunnerTests {
    @Fact
    func TryRun_NoArguments_LeavesTheChoiceToTheFrontEnd() {
        Assert.Null(CliRunner.TryRun([]string{}))
    }

    @Fact
    func TryRun_InvalidInvocations_ExitWithTwo() {
        Assert.Equal(2, CliRunner.TryRun([]string{"scan", ".", "--jobs", "33"}))
        Assert.Equal(2, CliRunner.TryRun([]string{"artwork", ".", "plan.jsonl", "--apply"}))
        Assert.Equal(2, CliRunner.TryRun([]string{"no-such-command"}))
        Assert.Equal(2, CliRunner.TryRun([]string{"scan", Path.Combine(Path.GetTempPath(), "kona-missing-" + Guid.NewGuid().ToString("N"))}))
    }

    @Fact
    func TryRun_SmokeTest_Passes() {
        Assert.Equal(0, CliRunner.TryRun([]string{"--smoke-test"}))
    }

    @Fact
    func Usage_ListsEveryCommand() {
        let usage = CliRunner.Usage()
        for command in CliRunner.Commands() {
            Assert.Contains(command.Name, usage)
        }
    }
}
