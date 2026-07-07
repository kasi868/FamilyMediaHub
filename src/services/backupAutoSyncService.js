import AsyncStorage from "@react-native-async-storage/async-storage";
import * as MediaLibrary from "expo-media-library";
import { Platform } from "react-native";
import { backupService } from "./backupService";
import { backupQueueMetaStore, backupQueueStore } from "./backupQueueStore";
import {
  checkMediaLibraryPermissions,
  ensureMediaLibraryPermissions,
  requestMediaLibraryPermissions,
} from "../utils/permissionHelper";
import { createBackupLogger } from "../utils/backupLogger";
import { createAssetDedupKey } from "../utils/mediaConstants";
import { resolveNullableFileSize } from "../utils/backupFileInfo";

const SETTINGS_KEY = "@family-media-hub/backup-autosync-settings";
const LAST_PERMISSION_TYPE_KEY = "@family-media-hub/backup-autosync-last-limited-type";
const DEFAULT_SCAN_LIMIT = 10000;
const SCAN_PAGE_SIZE = 250;
const HEALTH_TIMEOUT_MS = 3000;
const STOPPED_REASON = "auto sync is disabled";
const logger = createBackupLogger("BackupScan");

export const DEFAULT_AUTO_SYNC_SETTINGS = {
  enabled: false,
  intervalMinutes: 30,
  scanLimit: DEFAULT_SCAN_LIMIT,
  mediaTypes: [],
};

const TRANSIENT_BACKUP_META_FIELDS = {
  last_autosync_running: false,
  last_autosync_phase: "idle",
  last_autosync_error: "",
  last_autosync_current_file: "",
  last_autosync_bytes_received: 0,
  last_autosync_total_bytes: 0,
  last_autosync_scan_at: null,
  last_autosync_manual_scan_at: null,
  last_autosync_scan_count: 0,
  last_autosync_discovered_count: 0,
  last_autosync_enqueue_count: 0,
  last_autosync_photo_count: 0,
  last_autosync_photo_bytes: 0,
  last_autosync_photo_device_count: 0,
  last_autosync_video_count: 0,
  last_autosync_video_bytes: 0,
  last_autosync_video_device_count: 0,
  last_autosync_file_count: 0,
  last_autosync_file_bytes: 0,
  last_autosync_scan_error: "",
  last_autosync_skipped_count: 0,
  last_autosync_skipped_list: [],
  last_autosync_completed_count: 0,
};

const settingsListeners = new Set();

const notifySettingsListeners = (settings) => {
  settingsListeners.forEach((listener) => {
    try {
      listener(settings);
    } catch {
      // Listener failures should not break persisted settings updates.
    }
  });
};

const stringToBytes = (value) => {
  const input = String(value || "");
  const bytes = new Uint8Array(input.length);

  for (let index = 0; index < input.length; index += 1) {
    bytes[index] = input.charCodeAt(index) & 0xff;
  }

  return bytes;
};

const quickSignature = (value) => {
  let hash = 2166136261;
  const bytes = stringToBytes(value);

  for (let index = 0; index < bytes.length; index += 1) {
    hash ^= bytes[index];
    hash = Math.imul(hash, 16777619);
  }

  return (hash >>> 0).toString(16).padStart(8, "0");
};

const createAutoBackupId = (asset, fileSize) =>
  `auto-${quickSignature(
    [
      asset.filename,
      fileSize || asset.fileSize || 0,
      asset.modificationTime || asset.creationTime || 0,
    ].join("|")
  )}`;

const getMimeType = (asset) => {
  if (asset.mediaType === "video") {
    return "video/mp4";
  }

  if (asset.mediaType === "audio") {
    return "audio/mpeg";
  }

  return "image/jpeg";
};

const getFileExtension = (value) => {
  const fileName = String(value || "").split("?")[0].toLowerCase();
  const match = fileName.match(/\.([^.\/]+)$/);
  return match ? match[1] : "";
};

const MIME_BY_EXTENSION = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  heic: "image/heic",
  heif: "image/heif",
  mp4: "video/mp4",
  m4v: "video/x-m4v",
  mov: "video/quicktime",
  qt: "video/quicktime",
  webm: "video/webm",
  mkv: "video/x-matroska",
  avi: "video/x-msvideo",
  "3gp": "video/3gpp",
  pdf: "application/pdf",
};

const getAssetFileName = (asset, info = asset) =>
  String(info?.filename || asset?.filename || info?.uri || asset?.uri || "");

const coercePositiveSize = (value) => {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : null;
};

const getResolvedAssetUri = (asset, info = asset) =>
  [info?.localUri, info?.uri, asset?.localUri, asset?.uri].find(
    (value) => typeof value === "string" && value.trim()
  ) || null;

const getDetailedAssetInfo = async (asset) => {
  if (Platform.OS !== "ios" || !MediaLibrary?.getAssetInfoAsync) {
    return asset;
  }

  const refs = [asset, asset?.id, asset?.uri].filter(Boolean);

  for (const ref of refs) {
    try {
      const info = await MediaLibrary.getAssetInfoAsync(ref);
      if (info?.localUri || info?.uri || info?.filename || info?.fileSize || info?.size) {
        return info;
      }
    } catch (_error) {
      // Try the next ref shape. iOS legacy/new asset refs differ across Expo SDKs.
    }
  }

  return asset;
};

const getAssetMimeType = (asset, info = asset) => {
  const explicitMime = String(info?.mimeType || asset?.mimeType || "").toLowerCase();
  if (explicitMime.includes("/")) {
    return explicitMime;
  }

  const extension = getFileExtension(getAssetFileName(asset, info) || info?.localUri || info?.uri || asset?.uri);
  if (MIME_BY_EXTENSION[extension]) {
    return MIME_BY_EXTENSION[extension];
  }

  return getMimeType(asset);
};

const getExpectedAssetKind = (asset, info = asset) => {
  const mediaType = String(asset?.expectedBackupType || info?.mediaType || asset?.mediaType || "").toLowerCase();
  const mimeType = getAssetMimeType(asset, info);
  const fileName = getAssetFileName(asset, info).toLowerCase();

  if (mediaType === "photo" || mediaType === "image" || mimeType.startsWith("image/")) return "photo";
  if (mediaType === "video" || mimeType.startsWith("video/")) return "video";
  if (/\.(jpg|jpeg|png|gif|webp|heic|heif)$/i.test(fileName)) return "photo";
  if (/\.(mp4|mov|m4v|webm|mkv|avi|3gp)$/i.test(fileName)) return "video";
  return null;
};

const isSupportedBackupAsset = ({ asset, info, expectedType }) => {
  const kind = getExpectedAssetKind(asset, info);
  return Boolean(kind && (!expectedType || kind === expectedType));
};


const mergeSettings = (settings) => ({
  ...DEFAULT_AUTO_SYNC_SETTINGS,
  ...(settings || {}),
});

const isAutoSyncEnabled = async (settings) => {
  const meta = await backupQueueMetaStore.get();
  const resolvedSettings = mergeSettings(settings || (await backupAutoSyncService.getSettings()));
  return Boolean(resolvedSettings.enabled) && !meta?.stop_requested;
};

const getStopResult = (reason = STOPPED_REASON) => ({
  queued: [],
  scanned: 0,
  skipped: true,
  skippedReason: reason,
});

const getMediaPermission = async () => {
  try {
    const result = await ensureMediaLibraryPermissions();

    if (
      result.granted || 
      result.accessPrivileges === "all" || 
      result.accessPrivileges === "limited"
    ) {
      return true;
    }

    if (result.permanent) {
      throw new Error(`Media library permission denied permanently: ${result.message}`);
    }

    throw new Error(`Media library permission denied: ${result.message}`);
  } catch (error) {
    logger.warn("Permission check failed", { reason: error?.message || String(error) });
    return false;
  }
};

const normalizeMediaType = (mediaType) => {
  if (mediaType === "photo") {
    return "photo";
  }

  if (mediaType === "video") {
    return "video";
  }

  if (mediaType === "audio") {
    return "audio";
  }

  return null;
};

const getMediaLibraryTypeValue = (type) => {
  if (type === "photo") {
    return MediaLibrary.MediaType?.photo;
  }

  if (type === "video") {
    return MediaLibrary.MediaType?.video;
  }

  if (type === "audio") {
    return MediaLibrary.MediaType?.audio;
  }

  return null;
};

const getDeviceMediaCounts = async () => {
  const counts = {
    photo: 0,
    video: 0,
    audio: 0,
  };

  if (!MediaLibrary?.getAssetsAsync) {
    return counts;
  }

  for (const type of Object.keys(counts)) {
    const mediaType = getMediaLibraryTypeValue(type);

    if (!mediaType) {
      continue;
    }

    try {
      const response = await MediaLibrary.getAssetsAsync({
        first: 1,
        mediaType: [mediaType],
      });

      counts[type] = Number(response?.totalCount || response?.assets?.length || 0);
    } catch (_error) {
      counts[type] = 0;
    }
  }

  return counts;
};

const scanMediaAssets = async (settings, options = {}) => {
  const lastScanAtTimestamp = options.lastScanAt ? new Date(options.lastScanAt).getTime() : 0;

  if (!(await isAutoSyncEnabled(settings))) {
    return {
      assets: [],
      skippedReason: STOPPED_REASON,
    };
  }

  if (!MediaLibrary?.getAssetsAsync) {
    return {
      assets: [],
      skippedReason: "expo-media-library is not installed",
    };
  }

  const hasPermission = await getMediaPermission();

  if (!hasPermission) {
    return {
      assets: [],
      skippedReason: "media library permission was not granted",
    };
  }

  const selectedMediaTypes = (settings.mediaTypes || DEFAULT_AUTO_SYNC_SETTINGS.mediaTypes)
    .map(normalizeMediaType)
    .filter(Boolean);
  const deviceCounts = await getDeviceMediaCounts();

  const scanTypes = ["photo", "video"].filter((type) => selectedMediaTypes.includes(type) && getMediaLibraryTypeValue(type));

  if (scanTypes.length < 1) {
    if (selectedMediaTypes.includes("file")) {
      logger.warn("Files require explicit document selection on mobile scoped storage; queued files will still upload.");
    }

    return {
      assets: [],
      discoveredCount: 0,
      skipped: [],
      deviceCounts,
    };
  }

  if (__DEV__) {
    logger.info("Scan started", { types: scanTypes.join(","), pageSize: SCAN_PAGE_SIZE });
  }

  const limit = Math.max(1, Number(settings.scanLimit || DEFAULT_SCAN_LIMIT));
  const discovered = [];
  const discoveredAt = Date.now();

  for (const scanType of scanTypes) {
    let after = null;
    let reachedLastScan = false;

    while (discovered.length < limit && !reachedLastScan) {
      if (!(await isAutoSyncEnabled(settings))) {
        return {
          assets: [],
          skippedReason: STOPPED_REASON,
        };
      }

      try {
        const queryOptions = {
          first: Math.min(SCAN_PAGE_SIZE, limit - discovered.length),
          after,
          mediaType: [getMediaLibraryTypeValue(scanType)],
        };

        if (MediaLibrary.SortBy?.modificationTime) {
          queryOptions.sortBy = [MediaLibrary.SortBy.modificationTime];
        }

        const response = await MediaLibrary.getAssetsAsync(queryOptions);
        const pageAssets = Array.isArray(response?.assets) ? response.assets : [];
        
        for (const asset of pageAssets) {
          if (lastScanAtTimestamp > 0 && asset.modificationTime < lastScanAtTimestamp) {
            reachedLastScan = true;
            if (__DEV__) {
              logger.info("Reached previous scan boundary", { type: scanType });
            }
            break;
          }
          discovered.push({ ...asset, expectedBackupType: scanType });
        }

        if (!response?.hasNextPage || !response?.endCursor) {
          break;
        }

        after = response.endCursor;
      } catch (error) {
        logger.warn("Scan page failed", { type: scanType, reason: error?.message || String(error) });
        break;
      }
    }
  }

  if (__DEV__) {
    logger.info("Discovery completed", { discovered: discovered.length });
  }

  const assets = [];
  const skipped = [];
  const seenAssetKeys = new Set();
  let processingFailureCount = 0;

  for (const asset of discovered) {
    if (!(await isAutoSyncEnabled(settings))) {
      return {
        assets: [],
        skippedReason: STOPPED_REASON,
      };
    }

    try {
      const info = await getDetailedAssetInfo(asset);
      const uri = getResolvedAssetUri(asset, info);
      const fileName = getAssetFileName(asset, info);

      if (!uri) {
        skipped.push(fileName || asset.id);
        continue;
      }

      if (!isSupportedBackupAsset({ asset, info, expectedType: asset.expectedBackupType })) {
        continue;
      }

      const fallbackSize =
        coercePositiveSize(info?.fileSize ?? info?.size ?? asset.fileSize ?? asset.size) ??
        (await resolveNullableFileSize(asset, info));
      const dedupKey = createAssetDedupKey(asset, info, fallbackSize);
      if (seenAssetKeys.has(dedupKey)) {
        continue;
      }
      seenAssetKeys.add(dedupKey);

      assets.push({
        id: asset.id || asset.localIdentifier || createAutoBackupId(asset, fallbackSize),
        uri,
        localUri: uri,
        local_uri: uri,
        name: fileName || `media-${asset.id}`,
        fileName: fileName || `media-${asset.id}`,
        originalFileName: fileName || `media-${asset.id}`,
        original_file_name: fileName || `media-${asset.id}`,
        mimeType: getAssetMimeType(asset, info) || getMimeType(asset),
        content_type: getAssetMimeType(asset, info) || getMimeType(asset),
        type: getAssetMimeType(asset, info) || getMimeType(asset),
        size: fallbackSize || undefined,
        fileSize: fallbackSize || undefined,
        file_size: fallbackSize || null,
        duration: Number(info?.duration ?? asset.duration ?? 0),
        mediaType: asset.expectedBackupType || info?.mediaType || asset.mediaType,
        kind: asset.expectedBackupType,
        dedup_key: dedupKey,
        dedupKey,
        creationTime: info?.creationTime ?? asset.creationTime,
        modificationTime: info?.modificationTime ?? asset.modificationTime,
        width: info?.width ?? asset.width,
        height: info?.height ?? asset.height,
        scan_discovered_at: discoveredAt,
      });
    } catch (error) {
      processingFailureCount += 1;
      if (processingFailureCount <= 3) {
        logger.warn("Asset processing failed", { reason: error?.message || String(error) });
      } else if (processingFailureCount === 4) {
        logger.warn("Additional asset processing failures were suppressed", { suppressed: discovered.length - processingFailureCount + 1 });
      }
    }
  }

  if (__DEV__) {
    logger.info("Scan batch ready", { accepted: assets.length, discovered: discovered.length });
  }
  return { assets, discoveredCount: discovered.length, skipped, deviceCounts };
};

const withTimeoutSignal = (timeoutMs) => {
  if (typeof AbortController === "undefined") {
    return { signal: undefined, cleanup: () => {} };
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  return {
    signal: controller.signal,
    cleanup: () => clearTimeout(timeoutId),
  };
};

export const resetTransientBackupSessionState = async () => {
  await backupQueueMetaStore.merge(TRANSIENT_BACKUP_META_FIELDS);

  try {
    await AsyncStorage.removeItem("@family-media-hub/backup-scanner-cursors");
  } catch (error) {
    console.warn("[BackupScan] Failed to clear scan cursor state", error?.message || error);
  }
};

const getAssetTypeStats = (assets) => {
  const stats = {
    photo: { count: 0, bytes: 0 },
    video: { count: 0, bytes: 0 },
    file: { count: 0, bytes: 0 },
  };

  for (const asset of assets) {
    const type = stats[asset.mediaType] ? asset.mediaType : "file";
    stats[type].count += 1;
    stats[type].bytes += Number(asset.size || 0);
  }

  return stats;
};

export const backupAutoSyncService = {
  subscribeSettings: (listener) => {
    settingsListeners.add(listener);
    return () => settingsListeners.delete(listener);
  },

  getSettings: async () => {
    const raw = await AsyncStorage.getItem(SETTINGS_KEY);
    return mergeSettings(raw ? JSON.parse(raw) : null);
  },

  updateSettings: async (updates) => {
    const nextSettings = mergeSettings({
      ...(await backupAutoSyncService.getSettings()),
      ...updates,
    });

    if (updates?.enabled === false) {
      await backupQueueMetaStore.merge({
        last_autosync_running: false,
        last_autosync_phase: "stopped",
        last_autosync_error: "",
        stop_requested: true,
      });
    }

    if (updates?.enabled === true) {
      await backupQueueMetaStore.merge({
        last_autosync_phase: "idle",
        last_autosync_error: "",
        stop_requested: false,
      });
    }

    await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(nextSettings));
    notifySettingsListeners(nextSettings);
    return nextSettings;
  },

  stopNow: async () => {
    const nextSettings = {
      ...(await backupAutoSyncService.getSettings()),
      enabled: false,
    };

    await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(nextSettings));

    await backupQueueMetaStore.merge({
      last_autosync_running: false,
      last_autosync_phase: "stopped",
      last_autosync_error: "",
      last_autosync_scan_error: "",
      stop_requested: true,
    });

    notifySettingsListeners(nextSettings);
    return { stopped: true, skippedReason: STOPPED_REASON };
  },

  startNow: async () => {
    await backupQueueMetaStore.merge({
      stop_requested: false,
    });
    const nextSettings = await backupAutoSyncService.updateSettings({ enabled: true });
    return nextSettings;
  },

  scanAndEnqueue: async ({ deviceId, childId, settings } = {}) => {
    const resolvedSettings = mergeSettings(settings || (await backupAutoSyncService.getSettings()));
    const meta = await backupQueueMetaStore.get();

    if (!resolvedSettings.enabled || meta?.stop_requested) {
      await backupQueueMetaStore.merge({
        last_autosync_scan_error: "",
        last_autosync_phase: "stopped",
        last_autosync_running: false,
        stop_requested: true,
      });
      return getStopResult();
    }

    if (!deviceId) {
      await backupQueueMetaStore.merge({
        last_autosync_scan_error: "no backup device is linked",
      });
      return { queued: [], scanned: 0, skippedReason: "no backup device is linked" };
    }

    const scanResult = await scanMediaAssets(resolvedSettings, { lastScanAt: meta?.last_autosync_scan_at });

    if (scanResult.skippedReason) {
      await backupQueueMetaStore.merge({
        last_autosync_scan_error: scanResult.skippedReason === STOPPED_REASON ? "" : scanResult.skippedReason,
        last_autosync_phase: scanResult.skippedReason === STOPPED_REASON ? "stopped" : "idle",
        last_autosync_running: false,
      });
      return { queued: [], scanned: 0, skippedReason: scanResult.skippedReason };
    }

    if (!(await isAutoSyncEnabled(resolvedSettings))) {
      return getStopResult();
    }

    await backupQueueStore.init();
    const allQueued = await backupQueueStore.getAll();
    const queuedDedupKeys = new Set();
    const queuedMapById = new Map();

    for (const item of allQueued) {
      queuedMapById.set(item.id, item);
      if (item.dedup_key) {
        queuedDedupKeys.add(item.dedup_key);
      }
    }

    const newAssets = [];
    const migrationPromises = [];

    for (const asset of scanResult.assets) {
      if (!(await isAutoSyncEnabled(resolvedSettings))) {
        return getStopResult();
      }

      const existing = queuedMapById.get(asset.id);
      if (!queuedDedupKeys.has(asset.dedup_key)) {
        newAssets.push(asset);
      } else if (existing) {
        const updates = {};
        if (existing.local_uri !== asset.uri) updates.local_uri = asset.uri;
        if (!existing.duration && asset.duration > 0) updates.duration = asset.duration;

        if (Object.keys(updates).length > 0) {
          migrationPromises.push(backupQueueStore.update(asset.id, updates));
        }
      }
    }

    const typeStats = getAssetTypeStats(scanResult.assets);
    const queued = await backupService.enqueueAssets(newAssets, {
      device_id: deviceId,
      child_id: childId,
    });

    if (migrationPromises.length > 0) {
      await Promise.all(migrationPromises);
    }

    await backupQueueMetaStore.merge({
      last_autosync_scan_at: new Date().toISOString(),
      last_autosync_scan_count: scanResult.assets.length,
      last_autosync_discovered_count: scanResult.discoveredCount || scanResult.assets.length,
      last_autosync_enqueue_count: queued.length,
      last_autosync_photo_count: typeStats.photo.count,
      last_autosync_photo_bytes: typeStats.photo.bytes,
      last_autosync_photo_device_count: scanResult.deviceCounts?.photo || typeStats.photo.count,
      last_autosync_video_count: typeStats.video.count,
      last_autosync_video_bytes: typeStats.video.bytes,
      last_autosync_video_device_count: scanResult.deviceCounts?.video || typeStats.video.count,
      last_autosync_file_count: typeStats.file.count,
      last_autosync_file_bytes: typeStats.file.bytes,
      last_autosync_scan_error: "",
      last_autosync_skipped_count: scanResult.skipped.length,
      last_autosync_skipped_list: scanResult.skipped,
    });

    return { queued, scanned: scanResult.assets.length };
  },

  runOnce: async ({ token, deviceId, childId, settings, onProgress } = {}) => {
    const resolvedSettings = mergeSettings(settings || (await backupAutoSyncService.getSettings()));

    const meta = await backupQueueMetaStore.get();
    if (!resolvedSettings.enabled || meta?.stop_requested || !token || !deviceId || meta?.last_autosync_running) {
      return { skipped: true, skippedReason: !resolvedSettings.enabled || meta?.stop_requested ? STOPPED_REASON : undefined };
    }

    try {
      // Set the persistent running flag
      await backupQueueMetaStore.merge({
        last_autosync_running: true,
        last_autosync_phase: "checking_server",
        last_autosync_error: "",
      });

      const healthTimeout = withTimeoutSignal(HEALTH_TIMEOUT_MS);

      try {
        await backupService.checkHealth(token, { signal: healthTimeout.signal });
      } finally {
        healthTimeout.cleanup();
      }

      if (!(await isAutoSyncEnabled(resolvedSettings))) {
        return getStopResult();
      }

      await backupQueueMetaStore.merge({
        last_autosync_phase: "scanning",
      });

      const scanResult = await backupAutoSyncService.scanAndEnqueue({
        deviceId,
        childId,
        settings: resolvedSettings,
      });

      if (scanResult.skippedReason === STOPPED_REASON || !(await isAutoSyncEnabled(resolvedSettings))) {
        await backupQueueMetaStore.merge({
          last_autosync_phase: "stopped",
          last_autosync_running: false,
        });
        return {
          ...scanResult,
          completed: [],
        };
      }

      await backupQueueMetaStore.merge({
        last_autosync_phase: "uploading",
      });

      const completed = await backupService.resumeQueue(token, {
        mediaTypes: resolvedSettings.mediaTypes,
        shouldContinue: async () => backupAutoSyncService.isEnabled(),
        onProgress: async (progress) => {
          if (!(await backupAutoSyncService.isEnabled())) {
            return;
          }

          await backupQueueMetaStore.merge({
            last_autosync_phase: progress.phase || "uploading",
            last_autosync_current_file: progress.item?.file_name || "",
            last_autosync_bytes_received: progress.bytesReceived || 0,
            last_autosync_total_bytes: progress.totalBytes || 0,
          });
          onProgress?.(progress);
        },
      });

      if (!(await isAutoSyncEnabled(resolvedSettings))) {
        await backupQueueMetaStore.merge({
          last_autosync_phase: "stopped",
          last_autosync_running: false,
        });
        return {
          ...scanResult,
          completed,
          skippedReason: STOPPED_REASON,
        };
      }

      await backupQueueMetaStore.merge({
        last_autosync_at: new Date().toISOString(),
        last_autosync_completed_count: completed.length,
        last_autosync_error: "",
        last_autosync_phase: "idle",
        last_autosync_running: false,
      });

      return {
        ...scanResult,
        completed,
      };
    } catch (error) {
      const meta = await backupQueueMetaStore.get();
      const stopped = error?.message === STOPPED_REASON || meta?.stop_requested;


      await backupQueueMetaStore.merge({
        last_autosync_error: stopped ? "" : error?.message || "Auto sync failed",
        last_autosync_phase: stopped ? "stopped" : "failed", // Keep failed state for debugging
        last_autosync_running: false,
      });

      if (stopped) {
        return getStopResult();
      }

      throw error;
    } finally {
      // Always ensure the running flag is cleared, even on unexpected errors
      await backupQueueMetaStore.merge({
        last_autosync_running: false,
      });
    }
  },

  scanMediaNow: async ({ deviceId, childId, settings } = {}) => {
    const resolvedSettings = mergeSettings(settings || (await backupAutoSyncService.getSettings()));
    const meta = await backupQueueMetaStore.get();

    if (!resolvedSettings.enabled || meta?.stop_requested) {
      return {
        ...getStopResult(),
        permissionError: false,
      };
    }

    if (!deviceId) {
      return {
        queued: [],
        scanned: 0,
        skippedReason: "no backup device is linked",
        permissionError: false,
      };
    }

    try {
      const scanResult = await scanMediaAssets(resolvedSettings, { lastScanAt: meta?.last_autosync_scan_at });

      if (scanResult.skippedReason) {
        const isPermissionError = scanResult.skippedReason.includes("permission");
        return {
          queued: [],
          scanned: 0,
          skippedReason: scanResult.skippedReason,
          permissionError: isPermissionError,
        };
      }

      if (!(await isAutoSyncEnabled(resolvedSettings))) {
        return {
          ...getStopResult(),
          permissionError: false,
        };
      }

      await backupQueueStore.init();
      const allQueued = await backupQueueStore.getAll();
      const queuedDedupKeys = new Set();
      const queuedMapById = new Map();

      for (const item of allQueued) {
        queuedMapById.set(item.id, item);
        if (item.dedup_key) {
          queuedDedupKeys.add(item.dedup_key);
        }
      }

      const newAssets = [];
      const migrationPromises = [];

      for (const asset of scanResult.assets) {
        if (!(await isAutoSyncEnabled(resolvedSettings))) {
          return {
            ...getStopResult(),
            permissionError: false,
          };
        }

        const existing = queuedMapById.get(asset.id);
        if (!queuedDedupKeys.has(asset.dedup_key)) {
          newAssets.push(asset);
        } else {
          const updates = {};
          // Handle restored devices where the local URI/Path changed but the file is the same fingerprint
          if (existing.local_uri !== asset.uri) updates.local_uri = asset.uri;
          if ((existing.duration === 0 || !existing.duration) && asset.duration > 0) {
            updates.duration = asset.duration;
          }

          if (Object.keys(updates).length > 0) {
            migrationPromises.push(backupQueueStore.update(asset.id, updates));
          }
        }
      }

      const typeStats = getAssetTypeStats(scanResult.assets);

      const queued = await backupService.enqueueAssets(newAssets, {
        device_id: deviceId,
        child_id: childId,
      });

      if (migrationPromises.length > 0) {
        await Promise.all(migrationPromises);
      }

      await backupQueueMetaStore.merge({
        last_autosync_manual_scan_at: new Date().toISOString(),
        last_autosync_scan_count: scanResult.assets.length,
        last_autosync_discovered_count: scanResult.discoveredCount || scanResult.assets.length,
        last_autosync_enqueue_count: queued.length,
        last_autosync_photo_count: typeStats.photo.count,
        last_autosync_photo_bytes: typeStats.photo.bytes,
        last_autosync_photo_device_count: scanResult.deviceCounts?.photo || typeStats.photo.count,
        last_autosync_video_count: typeStats.video.count,
        last_autosync_video_bytes: typeStats.video.bytes,
        last_autosync_video_device_count: scanResult.deviceCounts?.video || typeStats.video.count,
        last_autosync_file_count: typeStats.file.count,
        last_autosync_file_bytes: typeStats.file.bytes,
        last_autosync_scan_error: "",
        last_autosync_skipped_count: scanResult.skipped.length,
        last_autosync_skipped_list: scanResult.skipped,
      });

      return {
        queued,
        scanned: scanResult.assets.length,
        discovered: scanResult.discoveredCount || scanResult.assets.length,
        permissionError: false,
        stats: typeStats,
      };
    } catch (error) {
      const isPermissionError = String(error?.message || "").toLowerCase().includes("permission");
      const stopped = meta?.stop_requested || error?.message === STOPPED_REASON;

      await backupQueueMetaStore.merge({
        last_autosync_scan_error: stopped ? "" : error?.message || "Manual scan failed",
        last_autosync_phase: stopped ? "stopped" : undefined,
        last_autosync_running: false,
      });


      return {
        queued: [],
        scanned: 0,
        error: stopped ? undefined : error?.message,
        skippedReason: stopped ? STOPPED_REASON : undefined,
        permissionError: isPermissionError,
      };
    }
  },

  isEnabled: async () => {
    const settings = await backupAutoSyncService.getSettings();
    const meta = await backupQueueMetaStore.get();
    return Boolean(settings.enabled) && !meta?.stop_requested;
  },

  getPermissionStatus: async () => {
    const result = await checkMediaLibraryPermissions();
    return {
      granted: result.granted,
      alreadyGranted: result.alreadyGranted,
      permanent: result.permanent,
      message: result.message,
      accessPrivileges: result.accessPrivileges,
      hasFullAccess: result.hasFullAccess,
      canAskAgain: result.canAskAgain,
    };
  },

  requestPermission: async () => {
    const result = await requestMediaLibraryPermissions();
    return {
      granted: result.granted,
      alreadyGranted: result.alreadyGranted,
      permanent: result.permanent,
      message: result.message,
      accessPrivileges: result.accessPrivileges,
      hasFullAccess: result.hasFullAccess,
      canAskAgain: result.canAskAgain,
    };
  },

  getLastLimitedPermissionType: async () => {
    try {
      const value = await AsyncStorage.getItem(LAST_PERMISSION_TYPE_KEY);
      return value || null;
    } catch {
      return null;
    }
  },

  setLastLimitedPermissionType: async (type) => {
    try {
      const value = type ? String(type) : "";
      if (!value) {
        await AsyncStorage.removeItem(LAST_PERMISSION_TYPE_KEY);
        return;
      }
      await AsyncStorage.setItem(LAST_PERMISSION_TYPE_KEY, value);
    } catch {
      // no-op
    }
  },

  ensureMediaTypePermission: async ({ type, shouldRequestIfLimited } = {}) => {
    const mediaType = type === "photo" ? "photo" : type === "video" ? "video" : null;
    if (!mediaType) {
      return { granted: false, permanent: false, message: "Unsupported media type" };
    }

    // Determine current permission state
    const current = await checkMediaLibraryPermissions();

    // If full access, we can proceed without prompting again
    const hasFull = Boolean(current?.granted || current?.status === "granted" || current?.accessPrivileges === "all");
    if (hasFull) {
      await backupAutoSyncService.setLastLimitedPermissionType(null);
      return { ...current, granted: true, required: false, reason: "full-access" };
    }

    // Limited access is readable; we only re-prompt when the requested type differs from last limited type.
    const accessPrivileges = current?.accessPrivileges;
    const hasReadable = Boolean(current?.granted || accessPrivileges === "limited");
    if (!hasReadable) {
      // Ask for permission if possible
      if (shouldRequestIfLimited && current?.canAskAgain !== false) {
        const requested = await requestMediaLibraryPermissions();
        if (requested?.granted || requested?.accessPrivileges === "limited") {
          if (requested?.accessPrivileges === "limited") {
            await backupAutoSyncService.setLastLimitedPermissionType(mediaType);
          }
          return { ...requested, granted: true, required: true, reason: "requested" };
        }
        return { ...requested, granted: false, required: true, reason: "denied" };
      }
      return { ...current, granted: false, required: true, reason: "not-granted" };
    }

    // If we got limited for one type and now user wants the other type, force a re-request.
    const lastLimitedType = await backupAutoSyncService.getLastLimitedPermissionType();
    const needsRePrompt = shouldRequestIfLimited && accessPrivileges === "limited" && lastLimitedType && lastLimitedType !== mediaType;
    if (!needsRePrompt) {
      // persist last limited type if limited
      if (accessPrivileges === "limited") {
        await backupAutoSyncService.setLastLimitedPermissionType(lastLimitedType || mediaType);
      }
      return { ...current, granted: true, required: false, reason: "readable" };
    }

    // Re-prompt
    if (current?.canAskAgain === false) {
      return { ...current, granted: true, required: true, reason: "limited-type-mismatch" };
    }

    const requested = await requestMediaLibraryPermissions();
    if (requested?.accessPrivileges === "limited" || requested?.granted) {
      if (requested?.accessPrivileges === "limited") {
        await backupAutoSyncService.setLastLimitedPermissionType(mediaType);
      }
      return { ...requested, granted: true, required: true, reason: "reprompted" };
    }

    return { ...requested, granted: false, required: true, reason: "denied" };
  },

  getDiagnostics: async () => {
    const diagnostics = {
      timestamp: new Date().toISOString(),
      hasMediaLibrary: Boolean(MediaLibrary?.getAssetsAsync),
      hasPermissions: false,
      mediaTypeEnum: MediaLibrary?.MediaType || null,
      sortByEnum: MediaLibrary?.SortBy || null,
      allMedia: [],
      photoCount: 0,
      videoCount: 0,
      audioCount: 0,
      error: null,
    };

    try {
      const permCheck = await ensureMediaLibraryPermissions();
      diagnostics.hasPermissions = permCheck.granted;

      if (!diagnostics.hasPermissions) {
        diagnostics.error = `Permission check failed: ${permCheck.message}`;
        return diagnostics;
      }

      const response = await MediaLibrary.getAssetsAsync({
        first: 500,
      });

      if (Array.isArray(response?.assets)) {
        diagnostics.allMedia = response.assets.map((asset) => ({
          id: asset.id,
          filename: asset.filename,
          mediaType: asset.mediaType,
          width: asset.width,
          height: asset.height,
          duration: asset.duration,
          creationTime: asset.creationTime,
          modificationTime: asset.modificationTime,
        }));

        for (const asset of response.assets) {
          if (asset.mediaType === "photo") {
            diagnostics.photoCount += 1;
          } else if (asset.mediaType === "video") {
            diagnostics.videoCount += 1;
          } else if (asset.mediaType === "audio") {
            diagnostics.audioCount += 1;
          }
        }
      }
    } catch (error) {
      diagnostics.error = error?.message;
    }

    console.log("[BackupScan] Diagnostics", diagnostics);
    return diagnostics;
  },
};
