import AsyncStorage from "@react-native-async-storage/async-storage";
import * as MediaLibrary from "expo-media-library";
import { Platform } from "react-native";
import { getCurrentBackendBaseUrl } from "./backendDiscoveryService";
import { backupService } from "./backupService";
import { backupFileScanService } from "./backupFileScanService";
import { backupStatusNotifier } from "./backupStatusNotifier";
import { BACKUP_QUEUE_STATUS, backupQueueMetaStore, backupQueueStore } from "./backupQueueStore";
import {
  checkMediaLibraryPermissions,
  ensureMediaLibraryPermissions,
  requestMediaLibraryPermissions,
} from "../utils/permissionHelper";
import { createBackupLogger } from "../utils/backupLogger";
import {
  SUPPORTED_IMAGE_EXTENSIONS,
  SUPPORTED_VIDEO_EXTENSIONS,
  createAssetDedupKey,
} from "../utils/mediaConstants";
import { resolveNullableFileSize } from "../utils/backupFileInfo";

const SETTINGS_KEY = "@family-media-hub/backup-autosync-settings";
const LAST_PERMISSION_TYPE_KEY = "@family-media-hub/backup-autosync-last-limited-type";
const DEFAULT_SCAN_LIMIT = 10000;
const SCAN_PAGE_SIZE = 250;
const IOS_SCAN_PAGE_SIZE = 100;
const HEALTH_TIMEOUT_MS = 3000;
const STOPPED_REASON = "auto sync is disabled";
export const BACKUP_ALREADY_RUNNING_REASON = "backup already running";
const logger = createBackupLogger("BackupScan");
const BACKUP_MEDIA_TYPES = ["photo", "video", "file"];

const getBackupNotificationProgress = (progress = {}) => {
  const phase = progress.phase || "backup";
  const itemName = progress.item?.file_name;
  const scanned = Number(progress.scanned || 0);
  const discovered = Number(progress.discovered || 0);
  const bytesReceived = Number(progress.bytesReceived || 0);
  const totalBytes = Number(progress.totalBytes || 0);

  if (phase === "scanning") {
    return {
      title: "Family Media Hub backup",
      body: scanned > 0
        ? `Scanning media: ${scanned} ready`
        : discovered > 0
          ? `Scanning media: ${discovered} found`
          : "Scanning media...",
      progress: scanned || discovered,
      total: discovered,
    };
  }

  return {
    title: "Family Media Hub backup",
    body: itemName ? `Uploading ${itemName}` : "Uploading media...",
    progress: bytesReceived,
    total: totalBytes,
  };
};

export const DEFAULT_AUTO_SYNC_SETTINGS = {
  autoSyncEnabled: false,
  backupPhotos: false,
  backupVideos: false,
  backupFiles: false,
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
let activeRunController = null;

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
  if (Platform.OS === "ios") {
    return asset;
  }

  if (!MediaLibrary?.getAssetInfoAsync) {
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
      // Try the next ref shape. Asset refs differ across Expo SDKs and platforms.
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

const normalizeTimestamp = (value) => {
  if (typeof value === "string" && value.trim()) {
    const normalized = value.includes(":")
      ? value.replace(/^(\d{4}):(\d{2}):(\d{2})/, "$1-$2-$3")
      : value;
    const parsed = new Date(normalized);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toISOString();
    }
  }

  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) {
    return null;
  }

  return new Date(numeric).toISOString();
};

const getAssetLocation = (asset, info = asset) => {
  const location =
    info?.location ||
    info?.exif?.location ||
    info?.exif?.gps ||
    asset?.location ||
    null;
  const latitude = Number(
    location?.latitude ??
      location?.lat ??
      info?.latitude ??
      asset?.latitude
  );
  const longitude = Number(
    location?.longitude ??
      location?.lng ??
      location?.lon ??
      info?.longitude ??
      asset?.longitude
  );

  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    return null;
  }

  return {
    latitude,
    longitude,
    source: location ? "media_library" : "asset",
  };
};

const getBackupDateMetadata = ({ asset, info, discoveredAt }) => {
  const capturedAt =
    normalizeTimestamp(info?.creationTime ?? asset?.creationTime) ||
    normalizeTimestamp(info?.exif?.DateTimeOriginal) ||
    normalizeTimestamp(info?.exif?.DateTimeDigitized);
  const modifiedAt = normalizeTimestamp(info?.modificationTime ?? asset?.modificationTime);
  const backupDiscoveredAt = normalizeTimestamp(discoveredAt) || new Date().toISOString();

  return {
    captured_at: capturedAt || modifiedAt || backupDiscoveredAt,
    modified_at: modifiedAt,
    backup_discovered_at: backupDiscoveredAt,
    date_source: capturedAt ? "captured_at" : modifiedAt ? "modified_at" : "backup_discovered_at",
  };
};

const getAssetBackupMetadata = ({ asset, info, discoveredAt, fileName, fallbackSize }) => {
  const location = getAssetLocation(asset, info);
  const width = Number(info?.width ?? asset?.width);
  const height = Number(info?.height ?? asset?.height);
  const duration = Number(info?.duration ?? asset?.duration ?? 0);

  const dateMetadata = getBackupDateMetadata({ asset, info, discoveredAt });

  return {
    ...dateMetadata,
    backup_date: dateMetadata.backup_discovered_at,
    display_date: dateMetadata.captured_at,
    filename: fileName || asset?.filename || "",
    media_type: asset?.expectedBackupType || info?.mediaType || asset?.mediaType || null,
    mime_type: getAssetMimeType(asset, info) || getMimeType(asset),
    file_size: fallbackSize || null,
    duration_seconds: Number.isFinite(duration) ? duration : 0,
    width: Number.isFinite(width) ? width : null,
    height: Number.isFinite(height) ? height : null,
    location,
    latitude: location?.latitude ?? null,
    longitude: location?.longitude ?? null,
    exif: info?.exif || null,
  };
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

const isAllowedBackupAssetType = ({ asset, info, kind }) => {
  const extension = getFileExtension(getAssetFileName(asset, info) || info?.localUri || info?.uri || asset?.uri);
  const mimeType = getAssetMimeType(asset, info);

  if (kind === "photo") {
    return SUPPORTED_IMAGE_EXTENSIONS.has(extension) || mimeType.startsWith("image/");
  }

  if (kind === "video") {
    return SUPPORTED_VIDEO_EXTENSIONS.has(extension) || mimeType.startsWith("video/");
  }

  return false;
};

const isSupportedBackupAsset = ({ asset, info, expectedType }) => {
  const kind = getExpectedAssetKind(asset, info);
  return Boolean(kind && (!expectedType || kind === expectedType) && isAllowedBackupAssetType({ asset, info, kind }));
};


const getMediaTypesFromFlags = (settings = {}) =>
  BACKUP_MEDIA_TYPES.filter((type) => {
    if (type === "photo") return Boolean(settings.backupPhotos);
    if (type === "video") return Boolean(settings.backupVideos);
    if (type === "file") return Boolean(settings.backupFiles);
    return false;
  });

const normalizeMediaTypes = (mediaTypes = []) =>
  BACKUP_MEDIA_TYPES.filter((type) => Array.isArray(mediaTypes) && mediaTypes.includes(type));

export const normalizeBackupSettings = (settings) => {
  const input = settings || {};
  const legacyMediaTypes = normalizeMediaTypes(input.mediaTypes);
  const autoSyncEnabled =
    typeof input.autoSyncEnabled === "boolean"
      ? input.autoSyncEnabled
      : Boolean(input.enabled);
  const backupPhotos =
    typeof input.backupPhotos === "boolean" ? input.backupPhotos : legacyMediaTypes.includes("photo");
  const backupVideos =
    typeof input.backupVideos === "boolean" ? input.backupVideos : legacyMediaTypes.includes("video");
  const backupFiles =
    typeof input.backupFiles === "boolean" ? input.backupFiles : legacyMediaTypes.includes("file");
  const normalized = {
    ...DEFAULT_AUTO_SYNC_SETTINGS,
    ...input,
    autoSyncEnabled,
    backupPhotos,
    backupVideos,
    backupFiles,
  };

  normalized.enabled = autoSyncEnabled;
  normalized.mediaTypes = getMediaTypesFromFlags(normalized);
  normalized.intervalMinutes = Math.max(15, Number(normalized.intervalMinutes || DEFAULT_AUTO_SYNC_SETTINGS.intervalMinutes));
  normalized.scanLimit = Math.max(1, Number(normalized.scanLimit || DEFAULT_SCAN_LIMIT));
  return normalized;
};

export const getEnabledBackupMediaTypes = (settings) =>
  normalizeBackupSettings(settings).mediaTypes;

const mergeSettings = (settings) => normalizeBackupSettings(settings);

const isAutoSyncEnabled = async (settings) => {
  const meta = await backupQueueMetaStore.get();
  const resolvedSettings = mergeSettings(settings || (await backupAutoSyncService.getSettings()));
  return Boolean(resolvedSettings.autoSyncEnabled) && !meta?.stop_requested;
};

const getStopResult = (reason = STOPPED_REASON) => ({
  queued: [],
  scanned: 0,
  skipped: true,
  skippedReason: reason,
});

const getMediaPermission = async () => {
  try {
    const result = await checkMediaLibraryPermissions();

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

    throw new Error(`Media library permission denied: ${result.message || "Permission required"}`);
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
  const onProgress = typeof options.onProgress === "function" ? options.onProgress : null;
  const emitProgress = async (progress) => {
    if (!onProgress) {
      return;
    }

    try {
      await onProgress(progress);
    } catch (error) {
      logger.warn("Scan progress callback failed", { reason: error?.message || String(error) });
    }
  };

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

  const selectedMediaTypes = (settings.mediaTypes || DEFAULT_AUTO_SYNC_SETTINGS.mediaTypes)
    .map(normalizeMediaType)
    .filter(Boolean);
  const deviceCounts = await getDeviceMediaCounts();

  const scanTypes = ["photo", "video"].filter((type) => selectedMediaTypes.includes(type) && getMediaLibraryTypeValue(type));

  if (scanTypes.length > 0) {
    const hasPermission = await getMediaPermission();

    if (!hasPermission) {
      return {
        assets: [],
        skippedReason: "media library permission was not granted",
      };
    }
  }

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

  const scanPageSize = Platform.OS === "ios" ? IOS_SCAN_PAGE_SIZE : SCAN_PAGE_SIZE;

  if (__DEV__) {
    logger.info("Scan started", { types: scanTypes.join(","), pageSize: scanPageSize });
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
          first: Math.min(scanPageSize, limit - discovered.length),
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

        await emitProgress({
          phase: "scanning",
          scanStage: "discovering",
          mediaType: scanType,
          discovered: discovered.length,
          scanned: 0,
        });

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

  await emitProgress({
    phase: "scanning",
    scanStage: "processing",
    discovered: discovered.length,
    scanned: 0,
  });

  const assets = [];
  const skipped = [];
  const seenAssetKeys = new Set();
  const progressTypeCounts = {
    photo: 0,
    video: 0,
    file: 0,
  };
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
      const backupMetadata = getAssetBackupMetadata({
        asset,
        info,
        discoveredAt,
        fileName,
        fallbackSize,
      });

      const expectedType = progressTypeCounts[asset.expectedBackupType] !== undefined
        ? asset.expectedBackupType
        : "file";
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
        mediaType: expectedType || info?.mediaType || asset.mediaType,
        kind: expectedType,
        dedup_key: dedupKey,
        dedupKey,
        creationTime: info?.creationTime ?? asset.creationTime,
        modificationTime: info?.modificationTime ?? asset.modificationTime,
        width: info?.width ?? asset.width,
        height: info?.height ?? asset.height,
        scan_discovered_at: discoveredAt,
        captured_at: backupMetadata.captured_at,
        modified_at: backupMetadata.modified_at,
        backup_discovered_at: backupMetadata.backup_discovered_at,
        date_source: backupMetadata.date_source,
        latitude: backupMetadata.latitude,
        longitude: backupMetadata.longitude,
        location: backupMetadata.location,
        exif: backupMetadata.exif,
        backup_metadata: backupMetadata,
      });
      progressTypeCounts[expectedType] += 1;

      await emitProgress({
        phase: "scanning",
        scanStage: "processing",
        mediaType: expectedType,
        discovered: discovered.length,
        scanned: assets.length,
        typeCounts: { ...progressTypeCounts },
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
  await emitProgress({
    phase: "scanning",
    scanStage: "complete",
    discovered: discovered.length,
    scanned: assets.length,
    typeCounts: { ...progressTypeCounts },
  });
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

const getExistingQueueItem = (asset, maps) =>
  maps.byId.get(asset.id) || (asset.dedup_key ? maps.byDedupKey.get(asset.dedup_key) : null);

const createQueueRefreshPatch = (existing, asset, defaults = {}) => {
  const updates = {};

  if (existing.local_uri !== asset.uri) updates.local_uri = asset.uri;
  if (existing.file_name !== asset.fileName && asset.fileName) updates.file_name = asset.fileName;
  if (existing.original_file_name !== asset.originalFileName && asset.originalFileName) {
    updates.original_file_name = asset.originalFileName;
  }
  if (asset.file_size && existing.file_size !== asset.file_size) updates.file_size = asset.file_size;
  if (asset.content_type && existing.content_type !== asset.content_type) updates.content_type = asset.content_type;
  if (asset.kind && existing.kind !== asset.kind) updates.kind = asset.kind;
  if (asset.duration > 0 && existing.duration !== asset.duration) updates.duration = asset.duration;
  if (asset.dedup_key && existing.dedup_key !== asset.dedup_key) updates.dedup_key = asset.dedup_key;
  if (asset.backup_metadata) updates.backup_metadata = asset.backup_metadata;
  if (defaults.device_id && existing.device_id !== defaults.device_id) updates.device_id = defaults.device_id;
  if (defaults.child_id && existing.child_id !== defaults.child_id) updates.child_id = defaults.child_id;

  return updates;
};

const prepareScannedAssetsForQueue = async (scanResult, { deviceId, childId, settings, requeueCompleted = false } = {}) => {
  await backupQueueStore.init();
  const allQueued = await backupQueueStore.getAll();
  const maps = {
    byId: new Map(),
    byDedupKey: new Map(),
  };

  for (const item of allQueued) {
    maps.byId.set(item.id, item);
    if (item.dedup_key) {
      maps.byDedupKey.set(item.dedup_key, item);
    }
  }

  const newAssets = [];
  const queueUpdates = [];
  let requeuedCount = 0;

  for (const asset of scanResult.assets) {
    if (!(await isAutoSyncEnabled(settings))) {
      return { stopped: true };
    }

    const existing = getExistingQueueItem(asset, maps);

    if (!existing) {
      newAssets.push(asset);
      continue;
    }

    const updates = createQueueRefreshPatch(existing, asset, { device_id: deviceId, child_id: childId });

    if (requeueCompleted && existing.status === BACKUP_QUEUE_STATUS.COMPLETE) {
      Object.assign(updates, {
        status: BACKUP_QUEUE_STATUS.PENDING,
        upload_id: null,
        bytes_received: 0,
        error: "",
        attempts: 0,
        next_retry_at: null,
        last_error_code: "",
        completed_at: null,
      });
      requeuedCount += 1;
    }

    if (Object.keys(updates).length > 0) {
      queueUpdates.push(backupQueueStore.update(existing.id, updates));
    }
  }

  const queued = await backupService.enqueueAssets(newAssets, {
    device_id: deviceId,
    child_id: childId,
  });

  if (queueUpdates.length > 0) {
    await Promise.all(queueUpdates);
  }

  return { queued, requeuedCount, stopped: false };
};

const resetInterruptedUploadsForServerVerification = async () => {
  await backupQueueStore.init();
  const items = await backupQueueStore.getAll();
  const interruptedItems = items.filter((item) =>
    [
      BACKUP_QUEUE_STATUS.PENDING,
      BACKUP_QUEUE_STATUS.UPLOADING,
      BACKUP_QUEUE_STATUS.FAILED,
    ].includes(item.status)
  );

  await Promise.all(
    interruptedItems.map((item) =>
      backupQueueStore.update(item.id, {
        // Do not resume an old server upload session after a backup was
        // stopped. A fresh init call validates the current database state.
        upload_id: null,
        bytes_received: 0,
        status: BACKUP_QUEUE_STATUS.PENDING,
        error: "",
        next_retry_at: null,
      })
    )
  );

  return interruptedItems.length;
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
    const currentSettings = await backupAutoSyncService.getSettings();
    const nextDraft = {
      ...currentSettings,
      ...(updates || {}),
    };

    if (Object.prototype.hasOwnProperty.call(updates || {}, "enabled")) {
      nextDraft.autoSyncEnabled = Boolean(updates.enabled);
    }

    if (Object.prototype.hasOwnProperty.call(updates || {}, "autoSyncEnabled")) {
      nextDraft.enabled = Boolean(updates.autoSyncEnabled);
    }

    if (Object.prototype.hasOwnProperty.call(updates || {}, "mediaTypes")) {
      const mediaTypes = normalizeMediaTypes(updates.mediaTypes);
      nextDraft.backupPhotos = mediaTypes.includes("photo");
      nextDraft.backupVideos = mediaTypes.includes("video");
      nextDraft.backupFiles = mediaTypes.includes("file");
    }

    const nextSettings = mergeSettings(nextDraft);

    if (updates?.enabled === false || updates?.autoSyncEnabled === false) {
      await backupQueueMetaStore.merge({
        last_autosync_running: false,
        last_autosync_phase: "stopped",
        last_autosync_error: "",
        stop_requested: true,
        // The server may have changed while the backup was stopped.  On the
        // next start, re-check locally completed items before trusting them.
        verify_server_on_next_start: true,
      });
      await backupStatusNotifier.stopAndroidForeground({
        body: "Backup stopped.",
      }).catch(() => {});
    }

    if (updates?.enabled === true || updates?.autoSyncEnabled === true) {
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
    activeRunController?.abort?.();
    activeRunController = null;

    const nextSettings = mergeSettings({
      ...(await backupAutoSyncService.getSettings()),
      autoSyncEnabled: false,
      enabled: false,
    });

    await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(nextSettings));

    await backupQueueMetaStore.merge({
      last_autosync_running: false,
      last_autosync_phase: "stopped",
      last_autosync_error: "",
      last_autosync_scan_error: "",
      stop_requested: true,
      verify_server_on_next_start: true,
    });
    await backupStatusNotifier.stopAndroidForeground({
      body: "Backup stopped.",
    }).catch(() => {});

    notifySettingsListeners(nextSettings);
    return { stopped: true, skippedReason: STOPPED_REASON };
  },

  stopActiveRun: async ({ phase = "stopped" } = {}) => {
    activeRunController?.abort?.();
    activeRunController = null;

    await backupQueueMetaStore.merge({
      last_autosync_running: false,
      last_autosync_phase: phase,
      last_autosync_error: "",
      stop_requested: false,
    });
    await backupStatusNotifier.stopAndroidForeground({
      body: "Backup paused.",
    }).catch(() => {});

    return { stopped: true };
  },

  startNow: async () => {
    await backupQueueMetaStore.merge({
      stop_requested: false,
    });
    const nextSettings = await backupAutoSyncService.updateSettings({ autoSyncEnabled: true });
    return nextSettings;
  },

  scanAndEnqueue: async ({ deviceId, childId, settings, forceVerifyCompleted = false, onScanProgress } = {}) => {
    const resolvedSettings = mergeSettings(settings || (await backupAutoSyncService.getSettings()));
    const meta = await backupQueueMetaStore.get();
    const currentBackendUrl = getCurrentBackendBaseUrl();
    const shouldVerifyCompleted =
      Boolean(forceVerifyCompleted) ||
      Boolean(currentBackendUrl && meta?.last_autosync_backend_url !== currentBackendUrl);
    let lastPersistedScanCount = 0;
    const handleScanProgress = async (progress = {}) => {
      const scanned = Number(progress.scanned || 0);
      const discovered = Number(progress.discovered || scanned || 0);
      const typeCounts = progress.typeCounts || {};
      const metaPatch = {
        last_autosync_phase: progress.phase || "scanning",
        last_autosync_scan_count: scanned,
        last_autosync_discovered_count: discovered,
      };

      if (Number.isFinite(Number(typeCounts.photo))) {
        metaPatch.last_autosync_photo_count = Number(typeCounts.photo || 0);
      }

      if (Number.isFinite(Number(typeCounts.video))) {
        metaPatch.last_autosync_video_count = Number(typeCounts.video || 0);
      }

      if (Number.isFinite(Number(typeCounts.file))) {
        metaPatch.last_autosync_file_count = Number(typeCounts.file || 0);
      }

      onScanProgress?.(progress);

      if (progress.scanStage !== "complete" && scanned - lastPersistedScanCount < 10) {
        return;
      }

      lastPersistedScanCount = scanned;
      await backupQueueMetaStore.merge(metaPatch);
    };

    if (!resolvedSettings.autoSyncEnabled || meta?.stop_requested) {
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

    const scanResult = await scanMediaAssets(resolvedSettings, {
      onProgress: handleScanProgress,
    });

    if (resolvedSettings.mediaTypes.includes("file")) {
      const fileScanResult = await backupFileScanService.scanStoredDirectories();
      if (fileScanResult.permissionError) {
        scanResult.skippedReason = fileScanResult.reason || "File backup folder permission is required";
      }
      if (Array.isArray(fileScanResult.assets) && fileScanResult.assets.length > 0) {
        scanResult.assets.push(...fileScanResult.assets);
        scanResult.discoveredCount = Number(scanResult.discoveredCount || 0) + fileScanResult.assets.length;
        await handleScanProgress({
          phase: "scanning",
          scanStage: "processing",
          mediaType: "file",
          discovered: scanResult.discoveredCount,
          scanned: scanResult.assets.length,
          typeCounts: getAssetTypeStats(scanResult.assets),
        });
      }
      if (Array.isArray(fileScanResult.skipped) && fileScanResult.skipped.length > 0) {
        scanResult.skipped.push(...fileScanResult.skipped.map((item) => item.uri || String(item)));
      }
    }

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

    const typeStats = getAssetTypeStats(scanResult.assets);
    const queuePrep = await prepareScannedAssetsForQueue(scanResult, {
      device_id: deviceId,
      child_id: childId,
      deviceId,
      childId,
      settings: resolvedSettings,
      requeueCompleted: shouldVerifyCompleted,
    });

    if (queuePrep.stopped) {
      return getStopResult();
    }

    await backupQueueMetaStore.merge({
      last_autosync_scan_at: new Date().toISOString(),
      last_autosync_scan_count: scanResult.assets.length,
      last_autosync_discovered_count: scanResult.discoveredCount || scanResult.assets.length,
      last_autosync_enqueue_count: queuePrep.queued.length,
      last_autosync_requeue_count: queuePrep.requeuedCount,
      last_autosync_backend_url: currentBackendUrl || meta?.last_autosync_backend_url || "",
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

    return { queued: queuePrep.queued, requeued: queuePrep.requeuedCount, scanned: scanResult.assets.length };
  },

  runOnce: async ({ token, deviceId, childId, settings, onProgress, forceVerifyCompleted = false, forceRun = false, keepForegroundAlive = false } = {}) => {
    const resolvedSettings = mergeSettings(settings || (await backupAutoSyncService.getSettings()));

    const meta = await backupQueueMetaStore.get();
    if (!resolvedSettings.autoSyncEnabled || meta?.stop_requested || !token || !deviceId || (meta?.last_autosync_running && !forceRun)) {
      return {
        skipped: true,
        skippedReason:
          !resolvedSettings.autoSyncEnabled || meta?.stop_requested
            ? STOPPED_REASON
            : meta?.last_autosync_running && !forceRun
              ? BACKUP_ALREADY_RUNNING_REASON
              : undefined,
      };
    }

    // A stopped backup cannot assume that its local COMPLETE records still
    // exist on the backend (for example, if server database data was deleted).
    // Re-scan those records once and let /backup/init confirm each item.
    const shouldVerifyCompleted = Boolean(forceVerifyCompleted || meta?.verify_server_on_next_start);

    try {
      const runController = typeof AbortController === "undefined" ? null : new AbortController();
      activeRunController = runController;
      const uploadQueuedItems = async () => {
        await backupQueueMetaStore.merge({
          last_autosync_phase: "uploading",
        });

        return backupService.resumeQueue(token, {
          mediaTypes: resolvedSettings.mediaTypes,
          concurrency: 2,
          signal: runController?.signal,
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
            backupStatusNotifier.update(getBackupNotificationProgress(progress)).catch(() => {});
            onProgress?.(progress);
          },
        });
      };

      await backupStatusNotifier.startAndroidForeground({
        body: "Preparing backup...",
      }).catch(() => {});
      await backupStatusNotifier.update({
        title: "Family Media Hub backup",
        body: "Backup started.",
      }).catch(() => {});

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

      if (shouldVerifyCompleted) {
        await resetInterruptedUploadsForServerVerification();
      }

      const activeQueueItems = await backupQueueStore.getActive().catch(() => []);
      if (activeQueueItems.length > 0 && !shouldVerifyCompleted) {
        const completed = await uploadQueuedItems();

        if (!(await isAutoSyncEnabled(resolvedSettings))) {
          await backupQueueMetaStore.merge({
            last_autosync_phase: "stopped",
            last_autosync_running: false,
          });
          return {
            queued: [],
            scanned: 0,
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
          last_autosync_backend_url: getCurrentBackendBaseUrl() || "",
        });
        await backupStatusNotifier.update({
          title: "Family Media Hub backup",
          body: completed.length
            ? `Backup resumed. ${completed.length} item${completed.length === 1 ? "" : "s"} uploaded.`
            : "Backup checked. No queued uploads were ready.",
          final: !keepForegroundAlive,
        }).catch(() => {});

        return {
          queued: [],
          scanned: 0,
          completed,
        };
      }

      await backupQueueMetaStore.merge({
        last_autosync_phase: "scanning",
      });

      const scanResult = await backupAutoSyncService.scanAndEnqueue({
        deviceId,
        childId,
        settings: resolvedSettings,
        forceVerifyCompleted: shouldVerifyCompleted,
        onScanProgress: (progress) => {
          backupStatusNotifier.update(getBackupNotificationProgress({
            phase: "scanning",
            ...progress,
          })).catch(() => {});
          onProgress?.({
            phase: "scanning",
            ...progress,
          });
        },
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

      if (shouldVerifyCompleted) {
        await backupQueueMetaStore.merge({
          verify_server_on_next_start: false,
          last_autosync_database_check_at: new Date().toISOString(),
        });
      }

      const completed = await uploadQueuedItems();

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
        last_autosync_backend_url: getCurrentBackendBaseUrl() || "",
      });
      await backupStatusNotifier.update({
        title: "Family Media Hub backup",
        body: completed.length
          ? `Backup complete. ${completed.length} item${completed.length === 1 ? "" : "s"} uploaded.`
          : "Backup checked. No new uploads needed.",
        final: !keepForegroundAlive,
      }).catch(() => {});

      return {
        ...scanResult,
        completed,
      };
    } catch (error) {
      const meta = await backupQueueMetaStore.get();
      const aborted =
        error?.name === "AbortError" ||
        String(error?.message || "").toLowerCase().includes("abort");
      const stopped = aborted || error?.message === STOPPED_REASON || meta?.stop_requested;


      await backupQueueMetaStore.merge({
        last_autosync_error: stopped ? "" : error?.message || "Auto sync failed",
        last_autosync_phase: stopped ? "stopped" : "failed", // Keep failed state for debugging
        last_autosync_running: false,
      });
      await backupStatusNotifier.update({
        title: "Family Media Hub backup",
        body: stopped ? "Backup paused." : `Backup needs attention: ${error?.message || "Auto sync failed"}`,
        final: !keepForegroundAlive,
      }).catch(() => {});

      if (stopped) {
        return getStopResult();
      }

      throw error;
    } finally {
      activeRunController = null;
      // Always ensure the running flag is cleared, even on unexpected errors
      await backupQueueMetaStore.merge({
        last_autosync_running: false,
      });
    }
  },

  scanMediaNow: async ({ deviceId, childId, settings, forceVerifyCompleted = false } = {}) => {
    const resolvedSettings = mergeSettings(settings || (await backupAutoSyncService.getSettings()));
    const meta = await backupQueueMetaStore.get();
    const currentBackendUrl = getCurrentBackendBaseUrl();
    const shouldVerifyCompleted =
      Boolean(forceVerifyCompleted) ||
      Boolean(currentBackendUrl && meta?.last_autosync_backend_url !== currentBackendUrl);

    if (!resolvedSettings.autoSyncEnabled || meta?.stop_requested) {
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
      const scanResult = await scanMediaAssets(resolvedSettings);

      if (resolvedSettings.mediaTypes.includes("file")) {
        const fileScanResult = await backupFileScanService.scanStoredDirectories();
        if (fileScanResult.permissionError) {
          scanResult.skippedReason = fileScanResult.reason || "File backup folder permission is required";
        }
        if (Array.isArray(fileScanResult.assets) && fileScanResult.assets.length > 0) {
          scanResult.assets.push(...fileScanResult.assets);
          scanResult.discoveredCount = Number(scanResult.discoveredCount || 0) + fileScanResult.assets.length;
        }
        if (Array.isArray(fileScanResult.skipped) && fileScanResult.skipped.length > 0) {
          scanResult.skipped.push(...fileScanResult.skipped.map((item) => item.uri || String(item)));
        }
      }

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

      const typeStats = getAssetTypeStats(scanResult.assets);
      const queuePrep = await prepareScannedAssetsForQueue(scanResult, {
        device_id: deviceId,
        child_id: childId,
        deviceId,
        childId,
        settings: resolvedSettings,
        requeueCompleted: shouldVerifyCompleted,
      });

      if (queuePrep.stopped) {
        return {
          ...getStopResult(),
          permissionError: false,
        };
      }

      await backupQueueMetaStore.merge({
        last_autosync_manual_scan_at: new Date().toISOString(),
        last_autosync_scan_count: scanResult.assets.length,
        last_autosync_discovered_count: scanResult.discoveredCount || scanResult.assets.length,
        last_autosync_enqueue_count: queuePrep.queued.length,
        last_autosync_requeue_count: queuePrep.requeuedCount,
        last_autosync_backend_url: currentBackendUrl || meta?.last_autosync_backend_url || "",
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
        queued: queuePrep.queued,
        requeued: queuePrep.requeuedCount,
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
    return Boolean(settings.autoSyncEnabled) && !meta?.stop_requested;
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
