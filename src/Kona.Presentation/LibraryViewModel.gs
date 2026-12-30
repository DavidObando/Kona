package Kona.Presentation

import CommunityToolkit.Mvvm.ComponentModel
import Kona.Core
import Kona.Library
import System
import System.Collections.Generic
import System.Threading.Tasks

/// The library folder, its latest inventory and the audit findings.
class LibraryViewModel : ObservableObject {
    private let services KonaServices
    private let jobs JobsViewModel

    init(services KonaServices, jobs JobsViewModel) {
        this.services = services
        this.jobs = jobs
    }

    prop LibraryRoot string? {
        get { return services.Settings.LibraryRoot }
        set {
            if services.Settings.LibraryRoot != value {
                services.Settings.LibraryRoot = value
                services.SaveSettings()
                OnPropertyChanged("LibraryRoot")
                OnPropertyChanged("BackupRoot")
            }
        }
    }

    prop BackupRoot string? {
        get { return services.Settings.EffectiveBackupRoot() }
        set {
            services.Settings.BackupRoot = value
            services.SaveSettings()
            OnPropertyChanged("BackupRoot")
        }
    }

    prop Jobs int32 {
        get { return services.Settings.Jobs }
        set {
            services.Settings.Jobs = Math.Clamp(value, 1, 32)
            services.SaveSettings()
            OnPropertyChanged("Jobs")
        }
    }

    private var inventoryPath string? = nil
    prop InventoryPath string? {
        get { return inventoryPath }
        private set { SetProperty(ref inventoryPath, value, "InventoryPath") }
    }

    private var audit LibraryAudit? = nil
    prop Audit LibraryAudit? {
        get { return audit }
        private set { SetProperty(ref audit, value, "Audit") }
    }

    private var auditError string? = nil
    prop AuditError string? {
        get { return auditError }
        private set { SetProperty(ref auditError, value, "AuditError") }
    }

    /// Reloads the latest inventory and its audit.
    func Refresh() {
        InventoryPath = services.LatestInventory()
        if InventoryPath == nil {
            Audit = nil
            AuditError = nil
            return
        }
        try {
            Audit = services.Audit(InventoryPath)
            AuditError = nil
        } catch (e Exception) {
            Audit = nil
            AuditError = e.Message
        }
    }

    async func ScanAsync() Task[bool] {
        let root = LibraryRoot
        if root == nil {
            return false
        }
        let ok = await jobs.RunAsync(
            "Scan library",
            (report Action[JobProgress], token System.Threading.CancellationToken) -> {
                let result = services.Scan(root, report, token)
                return String.Format("Scanned {0:N0} tracks ({1:N0} unreadable).", result.Summary.Tracks, result.Summary.Unreadable)
            }
        )
        Refresh()
        return ok
    }
}
