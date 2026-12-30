package Kona.Presentation

import CommunityToolkit.Mvvm.ComponentModel
import Kona.AppleMusic
import Kona.Core
import Kona.Library
import System
import System.Threading
import System.Threading.Tasks

/// Cover art: build a plan from the Music app, preview it, then apply it.
/// Applying is only offered after a clean preview of the same plan.
class ArtworkViewModel : ObservableObject {
    private let services KonaServices
    private let jobs JobsViewModel
    private let library LibraryViewModel

    init(services KonaServices, jobs JobsViewModel, library LibraryViewModel) {
        this.services = services
        this.jobs = jobs
        this.library = library
    }

    prop CanPlanFromMusic bool -> MusicApp.IsAvailable

    private var planPath string? = nil
    prop PlanPath string? {
        get { return planPath }
        private set {
            if SetProperty(ref planPath, value, "PlanPath") {
                OnPropertyChanged("CanApply")
            }
        }
    }

    private var planStats ArtworkPlanStats? = nil
    prop PlanStats ArtworkPlanStats? {
        get { return planStats }
        private set { SetProperty(ref planStats, value, "PlanStats") }
    }

    private var preview ArtworkSummary? = nil
    prop Preview ArtworkSummary? {
        get { return preview }
        private set { SetProperty(ref preview, value, "Preview") }
    }

    private var previewedPlan string? = nil

    private var lastRun ArtworkSummary? = nil
    prop LastRun ArtworkSummary? {
        get { return lastRun }
        private set { SetProperty(ref lastRun, value, "LastRun") }
    }

    /// True once the current plan has been previewed without failures.
    prop CanApply bool -> PlanPath != nil && previewedPlan == PlanPath && (Preview?.Failed ?? 1) == 0 && (Preview?.Planned ?? 0) > 0

    func Refresh() {
        PlanPath = services.LatestArtworkPlan()
    }

    async func BuildPlanAsync() Task[bool] {
        let inventory = library.InventoryPath
        if inventory == nil {
            return false
        }
        var result ArtworkPlanResult? = nil
        let ok = await jobs.RunAsync(
            "Plan cover art",
            (report Action[JobProgress], token CancellationToken) -> {
                let r = services.PlanArtwork(inventory, report, token)
                result = r
                return String.Format(
                    "Planned covers for {0:N0} tracks ({1:N0} still without a source).",
                    r.Stats.Planned,
                    r.Stats.WithoutSource
                )
            }
        )
        if let r = result {
            PlanPath = r.PlanPath
            PlanStats = r.Stats
            Preview = nil
            previewedPlan = nil
            OnPropertyChanged("CanApply")
        }
        return ok
    }

    async func PreviewAsync() Task[bool] {
        return await RunPlanAsync(false)
    }

    async func ApplyAsync() Task[bool] {
        if !CanApply {
            return false
        }
        return await RunPlanAsync(true)
    }

    private async func RunPlanAsync(apply bool) Task[bool] {
        let plan = PlanPath
        let inventory = library.InventoryPath
        if plan == nil || inventory == nil {
            return false
        }
        var result ArtworkRunResult? = nil
        let ok = await jobs.RunAsync(
            apply ? "Embed cover art" : "Preview cover art",
            (report Action[JobProgress], token CancellationToken) -> {
                let r = services.RunArtwork(plan, services.InventoryRoot(inventory), apply, report, nil, token)
                result = r
                let s = r.Summary
                return String.Format("{0:N0} embedded, {1:N0} to embed, {2:N0} skipped, {3:N0} failed.", s.Embedded, s.Planned, s.Skipped, s.Failed)
            }
        )
        if let r = result {
            if apply {
                LastRun = r.Summary
            } else {
                Preview = r.Summary
                previewedPlan = plan
            }
            OnPropertyChanged("CanApply")
        }
        return ok
    }
}
