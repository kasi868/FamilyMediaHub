import { NativeModules, Platform } from "react-native";

const BACKUP_NOTIFICATION_CHANNEL_ID = "family-media-hub-backup";
const BACKUP_NOTIFICATION_ID = "family-media-hub-backup-status";

let notificationsModule = null;
let permissionsRequested = false;
let lastIosNotificationAt = 0;
let lastIosNotificationBody = "";

const optionalRequire = (moduleName) => {
  try {
    const runtimeRequire = eval("require");
    return runtimeRequire(moduleName);
  } catch (_error) {
    return null;
  }
};

const getNotifications = () => {
  if (!notificationsModule) {
    notificationsModule = optionalRequire("expo-notifications");
  }

  return notificationsModule;
};

const getAndroidForegroundService = () =>
  NativeModules?.FamilyBackupForegroundService || null;

const coerceProgress = ({ progress, total }) => {
  const current = Math.max(0, Number(progress || 0));
  const max = Math.max(0, Number(total || 0));

  return {
    progress: max > 0 ? Math.min(current, max) : 0,
    total: max,
  };
};

export const backupStatusNotifier = {
  ensurePermissions: async () => {
    if (permissionsRequested) {
      return true;
    }

    permissionsRequested = true;
    const Notifications = getNotifications();

    if (!Notifications) {
      return false;
    }

    if (Platform.OS === "android" && Notifications.setNotificationChannelAsync) {
      await Notifications.setNotificationChannelAsync(BACKUP_NOTIFICATION_CHANNEL_ID, {
        name: "Backup status",
        importance: Notifications.AndroidImportance?.LOW || 2,
        sound: null,
        vibrationPattern: [],
        lockscreenVisibility: Notifications.AndroidNotificationVisibility?.PUBLIC,
      }).catch(() => {});
    }

    const current = await Notifications.getPermissionsAsync?.().catch(() => null);
    if (current?.granted) {
      return true;
    }

    const requested = await Notifications.requestPermissionsAsync?.().catch(() => null);
    return Boolean(requested?.granted);
  },

  startAndroidForeground: async ({ title = "Family Media Hub backup", body = "Preparing backup...", progress = 0, total = 0, startWorker = false } = {}) => {
    if (Platform.OS !== "android") {
      return { started: false, reason: "android-only" };
    }

    await backupStatusNotifier.ensurePermissions().catch(() => {});
    const service = getAndroidForegroundService();

    if (!service?.start) {
      return { started: false, reason: "native foreground service unavailable" };
    }

    const values = coerceProgress({ progress, total });
    await service.start(title, body, values.progress, values.total, Boolean(startWorker));
    return { started: true };
  },

  startAndroidWorker: async ({ title = "Family Media Hub backup", body = "Backup is running in the background." } = {}) =>
    backupStatusNotifier.startAndroidForeground({
      title,
      body,
      startWorker: true,
    }),

  update: async ({ title = "Family Media Hub backup", body = "Backup is running", progress = 0, total = 0, final = false } = {}) => {
    await backupStatusNotifier.ensurePermissions().catch(() => {});
    const values = coerceProgress({ progress, total });

    if (Platform.OS === "android") {
      const service = getAndroidForegroundService();
      if (service?.update) {
        await service.update(title, body, values.progress, values.total, Boolean(final));
      }
      return;
    }

    if (Platform.OS === "ios") {
      const Notifications = getNotifications();
      const now = Date.now();
      const shouldNotify = final || body !== lastIosNotificationBody || now - lastIosNotificationAt > 15 * 60 * 1000;

      if (!Notifications?.scheduleNotificationAsync || !shouldNotify) {
        return;
      }

      lastIosNotificationAt = now;
      lastIosNotificationBody = body;
      await Notifications.scheduleNotificationAsync({
        identifier: `${BACKUP_NOTIFICATION_ID}-${now}`,
        content: {
          title,
          body,
          sound: false,
        },
        trigger: null,
      }).catch(() => {});
    }
  },

  stopAndroidForeground: async ({ title = "Family Media Hub backup", body = "Backup paused" } = {}) => {
    if (Platform.OS !== "android") {
      return;
    }

    const service = getAndroidForegroundService();
    if (service?.stop) {
      await service.stop(title, body);
    }
  },
};

export { BACKUP_NOTIFICATION_CHANNEL_ID };
