import { useEffect, useMemo, useRef, useState } from "react";
import * as MediaLibrary from "expo-media-library";
import { AppState, Platform } from "react-native";
import { backupAutoSyncService } from "../services/backupAutoSyncService";
import { backupBackgroundTask } from "../services/backupBackgroundTask";
import { backupQueueStore } from "../services/backupQueueStore";
import { backupStatusNotifier } from "../services/backupStatusNotifier";
import { logError, logEvent } from "../utils/logger";
import {
  ensureRegisteredDevice,
  getLoggedInChildId,
  getRegisteredDeviceId,
} from "../utils/deviceRegistration";

const SYNC_INTERVAL_MINUTES = 15;
const MEDIA_CHANGE_SYNC_DELAY_MS = 2500;
const FAILED_UPLOAD_RETRY_DELAY_MS = 30000;
export function useBackupAutoSync({ authToken, currentUser, parentDevices, refreshDevices, loadDeviceChildren }) {
  const intervalRef = useRef(null);
  const mediaChangeTimerRef = useRef(null);
  const failedRetryTimerRef = useRef(null);
  const mediaSubscriptionRef = useRef(null);
  const deviceRegistrationRef = useRef(false);
  const latestContextRef = useRef(null);
  const appStateRef = useRef(AppState.currentState);
  const runInFlightRef = useRef(false);
  const pendingRunReasonRef = useRef("");
  const [settingsVersion, setSettingsVersion] = useState(0);
  const deviceId = useMemo(
    () => getRegisteredDeviceId(currentUser, parentDevices),
    [currentUser, parentDevices]
  );
  const childId = useMemo(() => getLoggedInChildId(currentUser), [currentUser]);

  useEffect(() => {
    const unsubscribe = backupAutoSyncService.subscribeSettings?.(() => {
      setSettingsVersion((version) => version + 1);
    });

    return () => unsubscribe?.();
  }, []);

  // Effect to start and stop the auto-sync process based on auth state and settings.
  useEffect(() => {
    let isMounted = true;

    const stopTimer = () => {
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
    };

    const stopMediaWatcher = () => {
      if (mediaChangeTimerRef.current) {
        clearTimeout(mediaChangeTimerRef.current);
        mediaChangeTimerRef.current = null;
      }

      mediaSubscriptionRef.current?.remove?.();
      mediaSubscriptionRef.current = null;
    };

    const stopFailedRetryTimer = () => {
      if (failedRetryTimerRef.current) {
        clearTimeout(failedRetryTimerRef.current);
        failedRetryTimerRef.current = null;
      }
    };

    const stopScheduler = async () => {
      logEvent("[useBackupAutoSync] Stopping auto-sync scheduler.");
      stopTimer();
      stopMediaWatcher();
      stopFailedRetryTimer();
      latestContextRef.current = null;
      await backupBackgroundTask.saveContext(null).catch(() => {});
      await backupBackgroundTask.unregister().catch(() => {});
      await backupStatusNotifier.stopAndroidForeground({ body: "Backup stopped." }).catch(() => {});
    };

    const run = async (reason = "periodic") => {
      if (!latestContextRef.current) {
        return;
      }

      if (runInFlightRef.current) {
        pendingRunReasonRef.current = reason;
        return;
      }

      const enabled = await backupAutoSyncService.isEnabled().catch(() => false);

      if (!enabled) {
        logEvent("[NATIVE_CRASH_CANDIDATE]", {
          phase: "backup_autosync_disabled",
        });
        await stopScheduler();
        return;
      }

      runInFlightRef.current = true;

      try {
        logEvent("[useBackupAutoSync] Running sync check.", { reason });
        await backupAutoSyncService.runOnce(latestContextRef.current).catch((error) => {
          logError("[NATIVE_CRASH_CANDIDATE]", error, {
            phase: "backup_autosync_run_once",
            platform: Platform.OS,
            context: latestContextRef.current ? 'present' : 'missing',
            reason,
          });
        });

        const stats = await backupQueueStore.getQueueStats().catch(() => null);
        if (
          reason !== "failed_upload_retry" &&
          appStateRef.current === "active" &&
          Number(stats?.failed || 0) > 0 &&
          !failedRetryTimerRef.current
        ) {
          failedRetryTimerRef.current = setTimeout(() => {
            failedRetryTimerRef.current = null;
            run("failed_upload_retry");
          }, FAILED_UPLOAD_RETRY_DELAY_MS);
        }
      } finally {
        runInFlightRef.current = false;

        if (pendingRunReasonRef.current && appStateRef.current === "active") {
          const pendingReason = pendingRunReasonRef.current;
          pendingRunReasonRef.current = "";
          setTimeout(() => run(pendingReason), MEDIA_CHANGE_SYNC_DELAY_MS);
        }
      }
    };

    const scheduleMediaChangeSync = (event) => {
      if (!latestContextRef.current || appStateRef.current !== "active") {
        return;
      }

      const insertedAssets = Array.isArray(event?.insertedAssets) ? event.insertedAssets : [];
      const updatedAssets = Array.isArray(event?.updatedAssets) ? event.updatedAssets : [];
      const changedAssets = [...insertedAssets, ...updatedAssets];
      const mediaTypes = latestContextRef.current?.settings?.mediaTypes || [];
      const shouldSync =
        changedAssets.length === 0 ||
        changedAssets.some((asset) => {
          const mediaType = String(asset?.mediaType || "").toLowerCase();
          return (
            (mediaType === "photo" && mediaTypes.includes("photo")) ||
            (mediaType === "video" && mediaTypes.includes("video"))
          );
        });

      if (!shouldSync) {
        return;
      }

      if (mediaChangeTimerRef.current) {
        clearTimeout(mediaChangeTimerRef.current);
      }

      mediaChangeTimerRef.current = setTimeout(() => {
        mediaChangeTimerRef.current = null;
        run("media_library_changed");
      }, MEDIA_CHANGE_SYNC_DELAY_MS);
    };

    const startMediaWatcher = () => {
      if (!MediaLibrary?.addListener || mediaSubscriptionRef.current) {
        return;
      }

      const mediaTypes = latestContextRef.current?.settings?.mediaTypes || [];
      if (!mediaTypes.includes("photo") && !mediaTypes.includes("video")) {
        return;
      }

      mediaSubscriptionRef.current = MediaLibrary.addListener(scheduleMediaChangeSync);
      logEvent("[useBackupAutoSync] Media library watcher started.");
    };

    const ensureDeviceId = async () => {
      if (deviceRegistrationRef.current) return getRegisteredDeviceId(currentUser, parentDevices);
      deviceRegistrationRef.current = true;
      try {
        return await ensureRegisteredDevice({
          authToken,
          currentUser,
          parentDevices,
          refreshDevices,
          childId,
          loadDeviceChildren,
        });
      } catch {
        return null;
      } finally {
        deviceRegistrationRef.current = false;
      }
    };

    const start = async () => {
      stopTimer();
      stopMediaWatcher();
      stopFailedRetryTimer();

      if (!authToken || !currentUser) {
        latestContextRef.current = null;
        await backupBackgroundTask.saveContext(null);
        await backupBackgroundTask.unregister().catch(() => {});
        return;
      }

      const settings = await backupAutoSyncService.getSettings();
      logEvent("[USE_EFFECT_TRIGGERED]", {
        hook: "useBackupAutoSync",
        hasToken: Boolean(authToken),
        userId: currentUser?.id,
        enabled: settings.autoSyncEnabled,
        platform: Platform.OS,
      });

      if (!isMounted) {
        return;
      }

      if (!settings.autoSyncEnabled) {
        await stopScheduler();
        return;
      }

      // Ensure device is registered before proceeding.
      const resolvedDeviceId = await ensureDeviceId();

      if (!isMounted) {
        return;
      }

      if (!resolvedDeviceId) {
        latestContextRef.current = null;
        await backupBackgroundTask.saveContext(null);
        await backupBackgroundTask.unregister().catch(() => {});
        return;
      }

      const stillEnabled = await backupAutoSyncService.isEnabled().catch(() => false);

      if (!isMounted) {
        return;
      }

      if (!stillEnabled) {
        await stopScheduler();
        return;
      }

      latestContextRef.current = {
        token: authToken,
        deviceId: resolvedDeviceId,
        childId,
        settings,
      };

      await backupBackgroundTask.saveContext(latestContextRef.current);
      await backupBackgroundTask.register({
        intervalMinutes: SYNC_INTERVAL_MINUTES,
      }).catch((error) => {
        logError("[NATIVE_CRASH_CANDIDATE]", error, {
          phase: "background_task_register",
          platform: Platform.OS,
        });
      });

      // Run once immediately on start.
      if (Platform.OS === "android") {
        await backupStatusNotifier.startAndroidWorker({
          body: "Backup is starting...",
        }).catch((error) => {
          logError("[NATIVE_CRASH_CANDIDATE]", error, {
            phase: "backup_foreground_worker_start",
            platform: Platform.OS,
          });
        });
      }
      await run("startup");

      startMediaWatcher();

      intervalRef.current = setInterval(
        () => run("interval"),
        SYNC_INTERVAL_MINUTES * 60 * 1000
      );
    };

    const subscription = AppState.addEventListener("change", async (state) => {
      appStateRef.current = state;

      if (state !== "active") {
        return;
      }

      const enabled = await backupAutoSyncService.isEnabled().catch(() => false);

      if (!enabled) {
        await stopScheduler();
        return;
      }

      start(); // Re-initialize and run sync on app activation.
    });

    start();

    return () => {
      isMounted = false;
      stopTimer();
      stopMediaWatcher();
      stopFailedRetryTimer();
      subscription.remove();
    };
  }, [authToken, childId, currentUser, deviceId, loadDeviceChildren, parentDevices, refreshDevices, settingsVersion]);
}
