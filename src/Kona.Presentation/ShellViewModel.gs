package Kona.Presentation

import CommunityToolkit.Mvvm.ComponentModel
import Kona.Core
import System
import System.Collections.Generic

/// The root view model shared by the desktop app and the TUI: the library, the
/// findings, cover art, and the jobs and run history.
class ShellViewModel : ObservableObject {
    prop Services KonaServices { get; }

    prop Ui UiThread { get; }

    prop Jobs JobsViewModel { get; }

    prop Library LibraryViewModel { get; }

    prop Artwork ArtworkViewModel { get; }

    init(services KonaServices) {
        Services = services
        Ui = UiThread()
        Jobs = JobsViewModel(Ui)
        Library = LibraryViewModel(services, Jobs)
        Artwork = ArtworkViewModel(services, Jobs, Library)
    }

    /// The sections every front-end shows, in order.
    prop Sections []string -> []string{"Library", "Findings", "Cover art", "History"}

    func History() List[RunRecord] {
        let records = Services.History()
        records.Reverse()
        return records
    }

    func Refresh() {
        Library.Refresh()
        Artwork.Refresh()
    }
}
