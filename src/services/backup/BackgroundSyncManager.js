import { backupAutoSyncService } from "../backupAutoSyncService";
import { backupBackgroundTask } from "../backupBackgroundTask";
import { createBackupLogger } from "../../utils/backupLogger";

const logger = createBackupLogger("SyncStatus");

export class BackgroundSyncManager {
  constructor({ autoSyncService = backupAutoSyncService, backgroundTask = backupBackgroundTask } = {}) {
    this.autoSyncService = autoSyncService;
    this.backgroundTask = backgroundTask;
  }

  async enable(context) {
    const settings = await this.autoSyncService.updateSettings({
      autoSyncEnabled: true,
      mediaTypes: context.settings?.mediaTypes || [],
    });

    await this.backgroundTask.saveContext({
      ...context,
      settings,
    });
    await this.backgroundTask.register({ intervalMinutes: settings.intervalMinutes }).catch((error) => {
      logger.warn("Background registration failed; foreground sync remains available", {
        reason: error?.message,
      });
    });

    logger.info("Background sync enabled", {
      mediaTypes: settings.mediaTypes?.join(","),
      intervalMinutes: settings.intervalMinutes,
    });

    return settings;
  }

  async disable() {
    await this.autoSyncService.stopNow();
    await this.backgroundTask.saveContext(null).catch(() => {});
    await this.backgroundTask.unregister?.().catch(() => {});
    logger.info("Background sync disabled");
  }

  runOnce(context) {
    return this.autoSyncService.runOnce(context);
  }
}
