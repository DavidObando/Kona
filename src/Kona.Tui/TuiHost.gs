package Kona.Tui

import Kona.Core
import Kona.Library
import Kona.Presentation
import Spectre.Console
import System
import System.Collections.Generic
import System.IO
import System.Threading
import System.Threading.Tasks

/// The Deck palette (dark) from Oahu, Waikiki and Maui, as Spectre markup colours.
class Deck {
    shared {
        const Accent string = "#F08724"
        const Text string = "#ECE6DC"
        const Muted string = "#A9A29A"
        const Faint string = "#6E675F"
        const Nominal string = "#5EE39B"
        const Info string = "#6AA8FF"
        const Caution string = "#F5C542"
        const Alert string = "#FF5A4F"

        func Paint(color string, text string) string {
            return "[" + color + "]" + Markup.Escape(text) + "[/]"
        }
    }
}

/// `kona tui`: a menu-driven terminal front-end over the shared view models.
class TuiHost {
    shared {
        const ScanChoice string = "Scan library"
        const FindingsChoice string = "Show findings"
        const PlanChoice string = "Plan cover art from Music"
        const PreviewChoice string = "Preview cover art (no changes)"
        const ApplyChoice string = "Embed cover art"
        const LibraryChoice string = "Set library folder"
        const BackupChoice string = "Set backup folder"
        const JobsChoice string = "Set parallel jobs"
        const HistoryChoice string = "Run history"
        const QuitChoice string = "Quit"

        func Run(shell ShellViewModel) int32 {
            if Console.IsInputRedirected || !AnsiConsole.Profile.Capabilities.Interactive {
                Console.Error.WriteLine("kona tui needs an interactive terminal.")
                return 2
            }
            Console.CancelKeyPress += (sender object?, e ConsoleCancelEventArgs) -> {
                if shell.Jobs.IsBusy {
                    e.Cancel = true
                    shell.Jobs.Cancel()
                }
            }
            shell.Refresh()
            while true {
                AnsiConsole.Clear()
                Header()
                Status(shell)
                let choice = AnsiConsole.Prompt(Menu(shell))
                if choice == QuitChoice {
                    return 0
                }
                Dispatch(shell, choice)
            }
        }

        private func Header() {
            AnsiConsole.MarkupLine("[bold " + Deck.Accent + "]KONA[/] " + Deck.Paint(Deck.Muted, "· music library manager"))
            AnsiConsole.Write(Rule().RuleStyle(Style.Parse(Deck.Faint)))
        }

        private func Status(shell ShellViewModel) {
            let library = shell.Library
            let grid = Grid()
            grid.AddColumn()
            grid.AddColumn()
            Row(grid, "Library", library.LibraryRoot ?? "not set")
            Row(grid, "Backups", library.BackupRoot ?? "not set")
            Row(grid, "Jobs", library.Jobs.ToString())
            if let audit = library.Audit {
                Row(grid, "Inventory", String.Format("{0:N0} tracks, {1:N1} GiB · {2}", audit.Tracks, float64(audit.Bytes) / 1073741824.0, Path.GetFileName(library.InventoryPath ?? "")))
            } else if let error = library.AuditError {
                grid.AddRow(Markup(Deck.Paint(Deck.Muted, "Inventory")), Markup(Deck.Paint(Deck.Alert, error)))
            } else {
                Row(grid, "Inventory", "none yet: scan the library")
            }
            let art = shell.Artwork
            if let stats = art.PlanStats {
                Row(grid, "Cover plan", String.Format("{0:N0} tracks ({1:N0} from Music, {2:N0} from folder images); {3:N0} without a source", stats.Planned, stats.FromMusic, stats.FromSidecar, stats.WithoutSource))
            } else if art.PlanPath != nil {
                Row(grid, "Cover plan", Path.GetFileName(art.PlanPath ?? ""))
            }
            if let preview = art.Preview {
                Row(grid, "Preview", String.Format("{0:N0} to embed, {1:N0} skipped, {2:N0} failed", preview.Planned, preview.Skipped, preview.Failed))
            }
            if let run = art.LastRun {
                Row(grid, "Last run", String.Format("{0:N0} embedded, {1:N0} skipped, {2:N0} failed", run.Embedded, run.Skipped, run.Failed))
            }
            AnsiConsole.Write(grid)
            AnsiConsole.WriteLine()
            AnsiConsole.MarkupLine(Deck.Paint(shell.Jobs.LastFailed ? Deck.Alert : Deck.Nominal, shell.Jobs.Status))
            AnsiConsole.WriteLine()
        }

        private func Row(grid Grid, label string, value string) {
            grid.AddRow(Markup(Deck.Paint(Deck.Muted, label)), Markup(Deck.Paint(Deck.Text, value)))
        }

        private func Menu(shell ShellViewModel) SelectionPrompt[string] {
            let choices = List[string]()
            let library = shell.Library
            let art = shell.Artwork
            if library.LibraryRoot != nil {
                choices.Add(ScanChoice)
            }
            if library.Audit != nil {
                choices.Add(FindingsChoice)
                if art.CanPlanFromMusic {
                    choices.Add(PlanChoice)
                }
            }
            if art.PlanPath != nil && library.InventoryPath != nil {
                choices.Add(PreviewChoice)
            }
            if art.CanApply {
                choices.Add(ApplyChoice)
            }
            choices.Add(LibraryChoice)
            choices.Add(BackupChoice)
            choices.Add(JobsChoice)
            choices.Add(HistoryChoice)
            choices.Add(QuitChoice)
            let prompt = SelectionPrompt[string]()
            prompt.Title = Deck.Paint(Deck.Accent, "What next?")
            prompt.HighlightStyle = Style.Parse(Deck.Accent)
            prompt.AddChoices(choices)
            return prompt
        }

        private func Dispatch(shell ShellViewModel, choice string) {
            let library = shell.Library
            if choice == ScanChoice {
                RunJob(shell, library.ScanAsync())
            } else if choice == FindingsChoice {
                Findings(library.Audit)
            } else if choice == PlanChoice {
                RunJob(shell, shell.Artwork.BuildPlanAsync())
            } else if choice == PreviewChoice {
                RunJob(shell, shell.Artwork.PreviewAsync())
            } else if choice == ApplyChoice {
                let count = shell.Artwork.Preview?.Planned ?? 0
                AnsiConsole.MarkupLine(
                    Deck.Paint(Deck.Caution, String.Format("Kona will embed covers into {0:N0} files. Each original is copied to", count)) + " " +
                        Deck.Paint(Deck.Text, Path.Combine(library.BackupRoot ?? "?", "artwork")) + " " +
                        Deck.Paint(Deck.Caution, "and checked before the file is replaced.")
                )
                if AnsiConsole.Confirm("Embed cover art now?", false) {
                    RunJob(shell, shell.Artwork.ApplyAsync())
                }
            } else if choice == LibraryChoice {
                let prompt = TextPrompt[string]("Library folder:")
                if library.LibraryRoot != nil {
                    prompt.DefaultValue(library.LibraryRoot)
                }
                let path = AnsiConsole.Prompt(prompt)
                if Directory.Exists(path) {
                    library.LibraryRoot = Path.GetFullPath(path)
                } else {
                    Pause(Deck.Paint(Deck.Alert, "Not a folder: " + path))
                }
            } else if choice == BackupChoice {
                let prompt = TextPrompt[string]("Backup folder (outside the library):")
                if library.BackupRoot != nil {
                    prompt.DefaultValue(library.BackupRoot)
                }
                library.BackupRoot = Path.GetFullPath(AnsiConsole.Prompt(prompt))
            } else if choice == JobsChoice {
                let prompt = TextPrompt[int32]("Files to process at once (1-32):")
                prompt.DefaultValue(library.Jobs)
                library.Jobs = AnsiConsole.Prompt(prompt)
            } else if choice == HistoryChoice {
                History(shell)
            }
        }

        private func RunJob(shell ShellViewModel, job Task[bool]) {
            let jobs = shell.Jobs
            AnsiConsole.MarkupLine(Deck.Paint(Deck.Faint, "Ctrl+C cancels; files in progress finish first."))
            let progress = AnsiConsole.Progress()
            progress.AutoClear = true
            progress.Columns(TaskDescriptionColumn(), ProgressBarColumn(), PercentageColumn(), SpinnerColumn())
            progress.Start(
                (ctx ProgressContext) -> {
                    let task = ctx.AddTask(Markup.Escape(jobs.Title))
                    while !job.IsCompleted {
                        let phase = jobs.Phase == "" ? jobs.Title : jobs.Phase
                        if jobs.Total > 0 {
                            task.IsIndeterminate = false
                            task.MaxValue = float64(jobs.Total)
                            task.Value = float64(jobs.Done)
                            task.Description = Markup.Escape(String.Format("{0} ({1:N0}/{2:N0})", phase, jobs.Done, jobs.Total))
                        } else {
                            task.IsIndeterminate = true
                            task.Description = Markup.Escape(jobs.Done > 0 ? String.Format("{0} ({1:N0})", phase, jobs.Done) : phase)
                        }
                        Thread.Sleep(150)
                    }
                    task.Value = task.MaxValue
                }
            )
            job.GetAwaiter().GetResult()
        }

        private func Findings(audit LibraryAudit?) {
            if audit == nil {
                return
            }
            let table = Table()
            table.Border = TableBorder.Simple
            table.BorderStyle = Style.Parse(Deck.Faint)
            table.AddColumn(Deck.Paint(Deck.Accent, "Finding"))
            table.AddColumn(TableColumn(Deck.Paint(Deck.Accent, "Tracks")).RightAligned())
            for row in audit.Formats {
                table.AddRow(Deck.Paint(Deck.Muted, "Format: " + row.Label), Deck.Paint(Deck.Text, row.Tracks.ToString("N0")))
            }
            for row in audit.Findings {
                table.AddRow(Deck.Paint(Deck.Text, row.Label.Replace("`", "")), Deck.Paint(row.Tracks > 0 ? Deck.Text : Deck.Faint, row.Tracks.ToString("N0")))
            }
            AnsiConsole.Write(table)
            Pause("")
        }

        private func History(shell ShellViewModel) {
            let table = Table()
            table.Border = TableBorder.Simple
            table.BorderStyle = Style.Parse(Deck.Faint)
            table.AddColumn(Deck.Paint(Deck.Accent, "Finished"))
            table.AddColumn(Deck.Paint(Deck.Accent, "Operation"))
            table.AddColumn(Deck.Paint(Deck.Accent, "Outcome"))
            table.AddColumn(Deck.Paint(Deck.Accent, "Detail"))
            var shown = 0
            for record in shell.History() {
                if shown == 20 {
                    break
                }
                shown += 1
                let color = record.Outcome == "completed" ? Deck.Nominal : Deck.Caution
                table.AddRow(
                    Deck.Paint(Deck.Muted, record.FinishedUtc.ToLocalTime().ToString("yyyy-MM-dd HH:mm")),
                    Deck.Paint(Deck.Text, record.Operation),
                    Deck.Paint(color, record.Outcome),
                    Deck.Paint(Deck.Text, record.Detail)
                )
            }
            AnsiConsole.Write(table)
            Pause("")
        }

        private func Pause(message string) {
            if message != "" {
                AnsiConsole.MarkupLine(message)
            }
            AnsiConsole.MarkupLine(Deck.Paint(Deck.Faint, "Press any key to continue."))
            Console.ReadKey(true)
        }
    }
}
