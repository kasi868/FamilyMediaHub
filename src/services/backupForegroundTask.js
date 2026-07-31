import AsyncStorage from "@react-native-async-storage/async-storage";
import { BACKUP_CONTEXT_KEY } from "./backupBackgroundTask";
import { BACKUP_ALREADY_RUNNING_REASON, backupAutoSyncService } from "./backupAutoSyncService";
import { backupQueueStore } from "./backupQueueStore";
import { backupStatusNotifier } from "./backupStatusNotifier";

export const FAMILY_BACKUP_FOREGROUND_TASK_NAME = "FamilyBackupForegroundTask";

const MAX_STALLED_PASSES = 3;
const CONTINUE_DELAY_MS = 2500;
let foregroundTaskInFlight = false;

const sleep = (durationMs) =>
  new Promise((resolve) => setTimeout(resolve, Math.max(0, durationMs)));

const getRemainingUploadCount = (stats = {}) =>
  Number(stats.pending || 0) + Number(stats.uploading || 0);

export const runFamilyBackupForegroundTask = async () => {
  console.log("[FamilyBackupForegroundTask] started");
  if (foregroundTaskInFlight) {
    console.log("[FamilyBackupForegroundTask] skipped because a foreground task is already in flight");
    await backupStatusNotifier.update({
      title: "Family Media Hub backup",
      body: "Backup is already running in the background.",
    }).catch(() => {});
    return;
  }

  foregroundTaskInFlight = true;
  const contextRaw = await AsyncStorage.getItem(BACKUP_CONTEXT_KEY);
  const context = contextRaw ? JSON.parse(contextRaw) : null;

  try {
    if (!context?.token || !context?.deviceId) {
      console.log("[FamilyBackupForegroundTask] skipped because backup context is missing", {
        hasToken: Boolean(context?.token),
        hasDeviceId: Boolean(context?.deviceId),
      });
      await backupStatusNotifier.stopAndroidForeground({
        body: "Backup paused. Open the app to sign in again.",
      }).catch(() => {});
      return;
    }

    const enabled = await backupAutoSyncService.isEnabled().catch(() => false);
    if (!enabled) {
      console.log("[FamilyBackupForegroundTask] skipped because auto sync is disabled");
      await backupStatusNotifier.stopAndroidForeground({
        body: "Backup stopped.",
      }).catch(() => {});
      return;
    }

    let lastStats = null;

    await backupStatusNotifier.update({
      title: "Family Media Hub backup",
      body: "Backup is running in the background.",
    }).catch(() => {});

    let pass = 0;
    let previousRemaining = null;
    let stalledPasses = 0;

    while (true) {
      const stillEnabled = await backupAutoSyncService.isEnabled().catch(() => false);
      if (!stillEnabled) {
        await backupStatusNotifier.stopAndroidForeground({
          body: "Backup stopped.",
        }).catch(() => {});
        return;
      }

      pass += 1;
      console.log("[FamilyBackupForegroundTask] running backup pass", { pass });
      const result = await backupAutoSyncService.runOnce({
        ...context,
        forceRun: false,
        keepForegroundAlive: true,
      });

      if (result?.skippedReason === BACKUP_ALREADY_RUNNING_REASON) {
        await backupStatusNotifier.update({
          title: "Family Media Hub backup",
          body: "Backup is already running.",
        }).catch(() => {});
        await sleep(CONTINUE_DELAY_MS);
        continue;
      }

      lastStats = await backupQueueStore.getQueueStats().catch(() => null);
      const remaining = getRemainingUploadCount(lastStats);
      console.log("[FamilyBackupForegroundTask] backup pass completed", {
        pass,
        remaining,
        failed: Number(lastStats?.failed || 0),
      });

      if (remaining <= 0) {
        break;
      }

      if (previousRemaining !== null && remaining >= previousRemaining) {
        stalledPasses += 1;
      } else {
        stalledPasses = 0;
      }

      previousRemaining = remaining;

      if (stalledPasses >= MAX_STALLED_PASSES) {
        break;
      }

      await backupStatusNotifier.update({
        title: "Family Media Hub backup",
        body: `Continuing backup. ${remaining} item${remaining === 1 ? "" : "s"} remaining.`,
      }).catch(() => {});
      await sleep(CONTINUE_DELAY_MS);
    }

    lastStats = lastStats || await backupQueueStore.getQueueStats().catch(() => null);
    const failed = Number(lastStats?.failed || 0);
    const remaining = getRemainingUploadCount(lastStats);

    await backupStatusNotifier.update({
      title: "Family Media Hub backup",
      body: failed > 0
        ? `Backup needs attention. ${failed} item${failed === 1 ? "" : "s"} failed.`
        : remaining > 0
          ? `Backup paused. ${remaining} item${remaining === 1 ? "" : "s"} remaining.`
          : "Backup complete.",
      final: true,
    }).catch(() => {});
    console.log("[FamilyBackupForegroundTask] finished", { failed, remaining });
  } catch (error) {
    console.log("[FamilyBackupForegroundTask] failed", error?.message || error);
    await backupStatusNotifier.update({
      title: "Family Media Hub backup",
      body: `Backup needs attention: ${error?.message || "Background backup failed"}`,
      final: true,
    }).catch(() => {});
  } finally {
    foregroundTaskInFlight = false;
  }
};
