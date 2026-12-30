package Kona.Presentation

import CommunityToolkit.Mvvm.ComponentModel
import Kona.Core
import System
import System.Threading
import System.Threading.Tasks

/// Runs actions on the UI thread. The Goo front-end sets `Post` (Window.Post);
/// without it actions go to the SynchronizationContext the object was created
/// on, or run inline (TUI, tests).
class UiThread {
    private let context SynchronizationContext? = SynchronizationContext.Current

    var Post Action[Action]? = nil

    func Run(action Action) {
        if let post = Post {
            post(action)
        } else if let ctx = context {
            ctx.Post((state object?) -> action(), nil)
        } else {
            action()
        }
    }
}

/// The one running user operation: its title, phase, progress, cancellation
/// and the last result line. Every feature runs long work through here.
class JobsViewModel : ObservableObject {
    private let ui UiThread
    private var cts CancellationTokenSource? = nil

    init(ui UiThread) {
        this.ui = ui
    }

    private var isBusy bool = false
    prop IsBusy bool {
        get { return isBusy }
        private set { SetProperty(ref isBusy, value, "IsBusy") }
    }

    private var title string = ""
    prop Title string {
        get { return title }
        private set { SetProperty(ref title, value, "Title") }
    }

    private var phase string = ""
    prop Phase string {
        get { return phase }
        private set { SetProperty(ref phase, value, "Phase") }
    }

    private var done int32 = 0
    prop Done int32 {
        get { return done }
        private set { SetProperty(ref done, value, "Done") }
    }

    private var total int32 = 0
    /// 0 while the amount of work is unknown.
    prop Total int32 {
        get { return total }
        private set { SetProperty(ref total, value, "Total") }
    }

    private var status string = "Ready."
    /// The last result or error, for the status line.
    prop Status string {
        get { return status }
        private set { SetProperty(ref status, value, "Status") }
    }

    private var lastFailed bool = false
    prop LastFailed bool {
        get { return lastFailed }
        private set { SetProperty(ref lastFailed, value, "LastFailed") }
    }

    func Cancel() {
        cts?.Cancel()
    }

    /// Runs `work` off the UI thread. It reports progress through the callback and
    /// returns the status line. Returns false when it failed, was cancelled, or
    /// another operation was already running.
    async func RunAsync(name string, work Func[Action[JobProgress], CancellationToken, string]) Task[bool] {
        if IsBusy {
            return false
        }
        let source = CancellationTokenSource()
        cts = source
        IsBusy = true
        Title = name
        Phase = ""
        Done = 0
        Total = 0
        let report = (p JobProgress) -> ui.Run(() -> {
            Phase = p.Phase
            Done = p.Done
            Total = p.Total
        })
        var ok = false
        var message = ""
        try {
            message = await Task.Run[string](() -> work(report, source.Token))
            ok = true
        } catch (e OperationCanceledException) {
            message = name + " was cancelled."
        } catch (e Exception) {
            message = name + " failed: " + e.Message
        }
        ui.Run(() -> {
            Status = message
            LastFailed = !ok
            IsBusy = false
        })
        cts = nil
        source.Dispose()
        return ok
    }
}
