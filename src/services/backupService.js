import * as FileSystem from "expo-file-system/legacy";
import * as MediaLibrary from "expo-media-library";
import { ENDPOINTS } from "../config/endpoints";
import { apiRequest } from "./api";
import { ChunkUploader, DEFAULT_CHUNK_SIZE } from "./backup/ChunkUploader";
import { BACKUP_QUEUE_STATUS, backupQueueMetaStore, backupQueueStore } from "./backupQueueStore";
import { mediaFilterService } from "./media/MediaFilterService";
import { createBackupLogger } from "../utils/backupLogger";
import { mediaService } from "./mediaService";
import { backupMediaEvents } from "./backupMediaEvents";
import { galleryCacheManager } from "./gallery/GalleryCacheManager";
import { getFileExtensionFromUri, normalizeUploadUri } from "../utils/fileUtils";

const STOPPED_REASON = "auto sync is disabled";
const ITEM_CANCELED_REASON = "backup item canceled";
const ITEM_PAUSED_REASON = "backup item paused";
const UNREADABLE_FILE_REASON =
  "This media file is not readable by Android anymore. Grant media access again or rescan the backup library.";
const DEFAULT_BACKUP_UPLOAD_CONCURRENCY = 2;
const MAX_BACKUP_UPLOAD_CONCURRENCY = 3;
const logger = createBackupLogger("BackupService");
const activeUploadControllers = new Map();
const canceledUploadItemIds = new Set();

const getUploadId = (response) =>
  response?.upload_id || response?.uploadId || response?.id || null;

const getBytesReceived = (response) =>
  Number(
    response?.bytes_received ||
      response?.bytesReceived ||
      response?.uploaded_bytes ||
      response?.uploadedBytes ||
      0
  );

const shouldContinueSync = async (options = {}) => {
  if (options.signal?.aborted) {
    return false;
  }

  if (typeof options.shouldContinue === "function") {
    return Boolean(await options.shouldContinue());
  }

  return true;
};

const throwIfStopped = async (options = {}) => {
  if (!(await shouldContinueSync(options))) {
    const error = new Error(STOPPED_REASON);
    error.name = "SyncStoppedError";
    throw error;
  }
};

const createQueueStopError = (message, name) => {
  const error = new Error(message);
  error.name = name;
  return error;
};

const createUnreadableBackupFileError = (item) => {
  const error = new Error(UNREADABLE_FILE_REASON);
  error.name = "UnreadableBackupFileError";
  error.code = "UNREADABLE_BACKUP_FILE";
  error.itemId = item?.id || null;
  return error;
};

const isAbortError = (error) =>
  error?.name === "AbortError" ||
  String(error?.message || "").toLowerCase() === "aborted" ||
  String(error?.message || "").toLowerCase().includes("abort");

const throwIfQueueItemStopped = async (itemId) => {
  if (!itemId) {
    return;
  }

  const latest = await backupQueueStore.getById(itemId);
  if (latest?.status === BACKUP_QUEUE_STATUS.CANCELED) {
    throw createQueueStopError(ITEM_CANCELED_REASON, "ItemCanceledError");
  }

  if (latest?.status === BACKUP_QUEUE_STATUS.PAUSED) {
    throw createQueueStopError(ITEM_PAUSED_REASON, "ItemPausedError");
  }
};

const createItemUploadSignal = (itemId, parentSignal) => {
  if (typeof AbortController === "undefined") {
    return {
      signal: parentSignal,
      cleanup: () => {},
    };
  }

  const controller = new AbortController();
  const abort = () => controller.abort();

  if (parentSignal?.aborted) {
    abort();
  } else {
    parentSignal?.addEventListener?.("abort", abort, { once: true });
  }

  activeUploadControllers.set(itemId, controller);

  return {
    signal: controller.signal,
    cleanup: () => {
      parentSignal?.removeEventListener?.("abort", abort);
      if (activeUploadControllers.get(itemId) === controller) {
        activeUploadControllers.delete(itemId);
      }
    },
  };
};

const normalizeBackupItem = (item = {}) => {
  const id = item.id || item.file_id || item.fileId || item.digital_file_id || item.digitalFileId || item.backup_id || item.uuid;
  const fileName =
    item.file_name || item.filename || item.name || item.original_file_name || item.original_name || "Backup file";
  const contentType = item.content_type || item.mime_type || item.mimeType || "application/octet-stream";
  const status = item.status || item.state || item.upload_status || "UNKNOWN";
  const isComplete = String(status).toUpperCase() === "COMPLETE";
  const backupFilePath = isComplete && id ? ENDPOINTS.backup.file(id) : null;

  return {
    ...item,
    id,
    file_name: fileName,
    file_size: Number(item.file_size || item.size || item.bytes || item.fileSize || 0),
    duration: Number(item.duration_seconds ?? item.durationSeconds ?? item.duration ?? 0),
    duration_seconds: Number(item.duration_seconds ?? item.durationSeconds ?? item.duration ?? 0),
    content_type: contentType,
    status,
    completed_at:
      item.completed_at || item.uploaded_at || item.created_at || item.timestamp || item.createdAt || "",
    file_path:
      backupFilePath ||
      item.file_path ||
      item.path ||
      item.uri ||
      item.url ||
      item.download_url ||
      item.fileUri ||
      item.stored_file_name,
    uri:
      backupFilePath ||
      item.uri ||
      item.url ||
      item.local_uri ||
      item.file_path ||
      item.path ||
      item.stored_file_name,
    backup_file_path: backupFilePath,
    requires_auth: Boolean(backupFilePath),
    stored_file_name: item.stored_file_name || item.file_name || item.filename,
    kind:
      contentType?.startsWith("video/") || /\.(mp4|mov|mkv|avi)$/i.test(fileName)
        ? "video"
        : contentType?.startsWith("image/") || /\.(jpg|jpeg|png|heic|webp)$/i.test(fileName)
          ? "photo"
          : "file",
    is_processing: String(status).toUpperCase() !== "COMPLETE" && String(status).toUpperCase() !== "SUCCESS",
  };
};

const getBackupItems = (response) => {
  const items = Array.isArray(response) ? response : response?.items || response?.backups || response?.data || [];
  return Array.isArray(items) ? items.map(normalizeBackupItem) : [];
};

const createBackupInitBody = (item, sha256Hash) => ({
  filename: item.original_file_name || item.file_name,
  file_size: item.file_size ?? null,
  sha256_hash: sha256Hash || undefined,
  device_id: Number(item.device_id || 0),
  mime_type: item.content_type || "application/octet-stream",
  duration: item.duration || 0,
  original_path: item.local_uri || item.file_name,
  child_id: item.child_id || undefined,
  metadata: item.backup_metadata || undefined,
});

const isStaleUploadSessionError = (error) => {
  if (!error) return false;
  const message = String(error?.message || error?.data?.detail || error?.data?.message || "").toLowerCase();
  return error?.status === 404 && message.includes("backup upload session not found");
};

const resetStaleUploadSession = async (current) => {
  if (!current?.upload_id) {
    return current;
  }

  const resetItem = await backupQueueStore.update(current.id, {
    upload_id: null,
    bytes_received: 0,
    error: "",
    last_error_code: "STALE_UPLOAD_SESSION",
  });

  logger.backup("BACKUP_UPLOAD_SESSION_RESET", getBackupLogContext(resetItem, {
    uploadId: current.upload_id,
    responseBody: {
      reason: "stale upload session detected",
    },
  }));

  return resetItem;
};

const getExtension = (item = {}) =>
  item.extension || getFileExtensionFromUri(item.file_name || item.local_uri || "", "");

const getBackupLogContext = (item = {}, extra = {}) => ({
  uploadId: item.upload_id || extra.uploadId || null,
  queueId: item.id || null,
  filename: item.file_name || item.fileName || item.name || null,
  originalFilename: item.original_file_name || item.originalFileName || item.file_name || null,
  uri: item.local_uri || item.localUri || item.uri || null,
  mime: item.content_type || item.mimeType || item.type || null,
  extension: getExtension(item),
  sha256: item.sha256_hash || item.sha256Hash || extra.sha256 || null,
  fileSize: Number(item.file_size || item.fileSize || item.size || 0) || null,
  ...extra,
});

const notifyBackupMediaCompleted = (item, context = {}) => {
  try {
    mediaService.clearCache();
    galleryCacheManager.clear();
    backupMediaEvents.emitCompleted({
      item,
      completedAt: new Date().toISOString(),
      ...context,
    });
  } catch (err) {
    logger.backupError("BACKUP_MEDIA_REFRESH_NOTIFY_FAILED", getBackupLogContext(item, {
      responseBody: err?.message || String(err),
    }));
  }
};

const initBackupUpload = async (item, sha256Hash, token) => {
  const body = createBackupInitBody(item, sha256Hash);
  const backupLogContext = getBackupLogContext(item, {
    sha256: sha256Hash,
    httpMethod: "POST",
    endpoint: ENDPOINTS.backup.init,
    requestBody: body,
  });

  if (!body.device_id) {
    throw new Error("Backup requires a linked device. Choose a device before starting backup.");
  }

  logger.backup("BACKUP_UPLOAD_INIT_REQUEST", backupLogContext);
  return apiRequest(ENDPOINTS.backup.init, {
    method: "POST",
    token,
    body,
    backupLogContext,
  });
};

const sanitizeFileName = (value) =>
  String(value || "backup-file").replace(/[^a-zA-Z0-9._-]/g, "_").slice(-120) || "backup-file";

const isBackupReadableCacheUri = (uri) =>
  Boolean(FileSystem.cacheDirectory && String(uri || "").startsWith(`${FileSystem.cacheDirectory}backup-readable-`));

const isLocalFileUri = (uri) => String(uri || "").startsWith("file://");

const getReadableBackupCacheUri = (item, sourceUri) => {
  const baseDirectory = FileSystem.cacheDirectory || FileSystem.documentDirectory || "file://";
  const extension = getFileExtensionFromUri(item?.file_name || sourceUri || "", "bin");
  const safeId = sanitizeFileName(item?.id || Date.now());
  const safeName = sanitizeFileName(item?.file_name || `backup-file.${extension}`);
  return `${baseDirectory}backup-readable-${safeId}-${Date.now()}-${safeName}`;
};

const getLocalFileSize = async (uri) => {
  if (!uri) {
    return 0;
  }

  try {
    const info = await FileSystem.getInfoAsync(uri, { size: true });
    return Number(info?.size || 0) || null;
  } catch (_error) {
    return null;
  }
};

const canReadBackupUri = async (uri) => {
  if (!uri) {
    return false;
  }

  try {
    const info = await FileSystem.getInfoAsync(uri, { size: true });
    return info?.exists !== false;
  } catch (_error) {
    return false;
  }
};

const canReadBackupUriContent = async (uri) => {
  if (!uri) {
    return false;
  }

  try {
    await FileSystem.readAsStringAsync(uri, {
      encoding: FileSystem.EncodingType.Base64,
      position: 0,
      length: 1,
    });
    return true;
  } catch (_error) {
    return false;
  }
};

const getMediaLibraryReadableUris = async (item) => {
  if (!MediaLibrary?.getAssetInfoAsync) {
    return [];
  }

  const refs = [
    item?.id,
    item?.backup_metadata?.asset_id,
    item?.backup_metadata?.id,
    item?.local_uri,
  ].filter(Boolean);
  const uris = [];

  for (const ref of refs) {
    try {
      const info = await MediaLibrary.getAssetInfoAsync(ref);
      [info?.localUri, info?.uri].forEach((uri) => {
        if (typeof uri === "string" && uri && !uris.includes(uri)) {
          uris.push(uri);
        }
      });
    } catch (_error) {
      // Asset refs differ by Expo SDK and platform; try the next available ref.
    }
  }

  return uris;
};

const copyReadableBackupUri = async (item, sourceUri) => {
  if (!sourceUri) {
    return null;
  }

  const target = getReadableBackupCacheUri(item, sourceUri);
  await FileSystem.copyAsync({ from: sourceUri, to: target });
  const copiedSize = await getLocalFileSize(target);
  const readable = copiedSize > 0 && (await canReadBackupUriContent(target));

  return readable ? { uri: target, size: copiedSize } : null;
};

const createReadableBackupUri = async (item) => {
  if (!item?.local_uri) {
    return null;
  }

  logger.backup("BACKUP_FILE_NORMALIZE_REQUEST", getBackupLogContext(item));

  try {
    const candidates = Array.from(new Set([
      item.local_uri,
      ...(await getMediaLibraryReadableUris(item)),
    ].filter(Boolean)));

    for (const candidateUri of candidates) {
      let readableFile = null;

      try {
        const normalizedUri = await normalizeUploadUri(candidateUri, sanitizeFileName(item.file_name));
        readableFile = await copyReadableBackupUri(item, normalizedUri);
      } catch (_error) {
        readableFile = null;
      }

      if (readableFile?.uri && readableFile.size > 0) {
        logger.backup("BACKUP_FILE_NORMALIZED", getBackupLogContext(item, {
          uri: readableFile.uri,
          fileSize: readableFile.size,
          responseBody: {
            exists: true,
            canRead: true,
            size: readableFile.size,
            filename: item.file_name,
            extension: getExtension({ ...item, local_uri: readableFile.uri }),
          },
        }));
        return readableFile;
      }
    }

    logger.backupWarn("BACKUP_FILE_NORMALIZED", getBackupLogContext(item, {
      uri: item.local_uri,
      responseBody: {
        exists: false,
        canRead: false,
        size: await getLocalFileSize(item.local_uri),
      },
    }));
  } catch (error) {
    logger.backupError("BACKUP_FILE_NORMALIZE_FAILED", getBackupLogContext(item, {
      responseBody: error?.message,
      stackTrace: error?.stack,
    }));
  }

  return null;
};

const resolveBackupItemFile = async (item) => {
  let fileSize = item.file_size ?? null;
  logger.backup("BACKUP_FILE_RESOLVE_START", getBackupLogContext(item));
  const localSize = await getLocalFileSize(item.local_uri);
  const readable = (await canReadBackupUri(item.local_uri));
  const readableContent = readable && (await canReadBackupUriContent(item.local_uri));

  if (readableContent && isLocalFileUri(item.local_uri)) {
    logger.backup("BACKUP_FILE_RESOLVED", getBackupLogContext(item, {
      fileSize: localSize || fileSize,
      responseBody: {
        exists: true,
        canRead: true,
        size: localSize,
        filename: item.file_name,
        extension: getExtension(item),
      },
    }));
    return localSize && fileSize !== localSize ? backupQueueStore.update(item.id, { file_size: localSize }) : item;
  }

  const readableFile = await createReadableBackupUri(item);

  if (readableFile?.uri && readableFile.size > 0) {
    return backupQueueStore.update(item.id, {
      local_uri: readableFile.uri,
      file_size: readableFile.size,
    });
  }

  console.warn("[UploadWorker] File is not directly readable; skipping upload until media access is refreshed", {
    id: item.id,
    name: item.file_name,
    size: fileSize ?? "unknown",
  });
  logger.backupWarn("BACKUP_FILE_RESOLVE_SKIPPED", getBackupLogContext(item, {
    responseBody: {
      exists: false,
      canRead: false,
      size: fileSize ?? null,
    },
  }));
  throw createUnreadableBackupFileError(item);
};

const cleanupReadableBackupFile = async (item) => {
  if (isBackupReadableCacheUri(item?.local_uri)) {
    await FileSystem.deleteAsync(item.local_uri, { idempotent: true }).catch(() => {});
  }
};


const computeFileHash = async (item, onProgress, options = {}) => {
  if (item.sha256_hash) {
    return item.sha256_hash;
  }

  const fileSize = Number(item.file_size || 0);

  if (!fileSize) {
    console.warn("[UploadWorker] Skipping pre-upload hash because file size is unknown", {
      id: item.id,
      name: item.file_name,
    });
    return "";
  }

  console.warn("[UploadWorker] Skipping client-side SHA-256 hash to avoid Base64 memory pressure during large uploads", {
    id: item.id,
    name: item.file_name,
    size: fileSize,
  });
  onProgress?.({ phase: "preparing", bytesReceived: 0, totalBytes: fileSize });
  return "";
};

const getQueueItemKind = (item = {}) => {
  const contentType = String(item.content_type || "").toLowerCase();
  const fileName = String(item.file_name || item.local_uri || "").toLowerCase();

  if (contentType.startsWith("video/") || /\.(mp4|mov|mkv|avi|webm)$/.test(fileName)) {
    return "video";
  }

  if (contentType.startsWith("image/") || /\.(jpg|jpeg|png|heic|heif|webp|gif)$/.test(fileName)) {
    return "photo";
  }

  return "file";
};

const filterQueueItemsByMediaTypes = (items, mediaTypes) => {
  if (!Array.isArray(mediaTypes) || mediaTypes.length < 1) {
    return items;
  }

  const allowedTypes = new Set(mediaTypes);
  return items.filter((item) => allowedTypes.has(getQueueItemKind(item)));
};

const runWithConcurrency = async (items, limit, worker) => {
  const results = [];
  let cursor = 0;

  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const currentIndex = cursor;
      cursor += 1;
      results[currentIndex] = await worker(items[currentIndex]);
    }
  });

  await Promise.all(runners);
  return results.filter(Boolean);
};

export const backupService = {
  checkHealth: async (token, options = {}) => {
    const response = await apiRequest(ENDPOINTS.backup.health, { token, ...options });
    await backupQueueMetaStore.merge({
      last_health_ok_at: new Date().toISOString(),
      last_health_error: "",
    });
    return response;
  },

  listBackups: async (token) => getBackupItems(await apiRequest(ENDPOINTS.backup.list, { token })),

  getFileStatus: async (sha256Hash, token, deviceId) =>
    apiRequest(ENDPOINTS.backup.fileStatus(sha256Hash, deviceId), { token }),

  cancelQueueItem: async (itemId) => {
    await backupQueueStore.init();
    const canceledItem = await backupQueueStore.update(itemId, {
      status: BACKUP_QUEUE_STATUS.CANCELED,
      error: "",
    });
    const activeController = activeUploadControllers.get(itemId);
    if (activeController) {
      canceledUploadItemIds.add(itemId);
      activeController.abort?.();
    }
    return canceledItem;
  },

  enqueueAssets: async (assets, defaults = {}) => {
    await backupQueueStore.init();
    await backupQueueStore.clearInvalidZeroByte();
    const existingItems = await backupQueueStore.getAll();
    const existingDedupKeys = new Set(
      existingItems.map((item) => item.dedup_key).filter(Boolean)
    );
    const newAssets = mediaFilterService
      .filterSupported(assets)
      .filter((asset) => !asset.dedup_key || !existingDedupKeys.has(asset.dedup_key));
    const queuedItems = await backupQueueStore.upsertMany(
      newAssets.map((asset) =>
        backupQueueStore.createItem(asset, defaults)
      )
    );

    await backupQueueMetaStore.merge({
      last_enqueue_at: new Date().toISOString(),
      last_enqueue_count: queuedItems.length,
    });

    return queuedItems;
  },

  syncQueueItem: async (item, token, options = {}) => {
    logger.backup("BACKUP_QUEUE_STARTED", getBackupLogContext(item));

    let current = item;
    const itemUploadSignal = createItemUploadSignal(current.id, options.signal);
    const runOptions = {
      ...options,
      signal: itemUploadSignal.signal,
    };
    const emitProgress = (progress) => options.onProgress?.({ item: current, ...progress });

    try {
      await throwIfStopped(runOptions);
      await throwIfQueueItemStopped(current.id);
      await backupService.checkHealth(token, { signal: runOptions.signal });
      await throwIfStopped(runOptions);
      await throwIfQueueItemStopped(current.id);

      current = await resolveBackupItemFile(current);
      await throwIfQueueItemStopped(current.id);

      current = await backupQueueStore.update(current.id, {
        status: BACKUP_QUEUE_STATUS.UPLOADING,
        error: "",
      });

      await throwIfStopped(runOptions);
      await throwIfQueueItemStopped(current.id);

      const sha256Hash = await computeFileHash(current, emitProgress, runOptions);
      current = await backupQueueStore.update(current.id, { sha256_hash: sha256Hash });
      logger.backup("BACKUP_FILE_HASH_READY", getBackupLogContext(current, {
        sha256: sha256Hash,
        responseBody: {
          checksumAvailable: Boolean(sha256Hash),
        },
      }));

      const resolvedFileSize = Number(current.file_size || 0);
      if (!resolvedFileSize) {
        throw new Error("Backup upload requires a readable local file size before initialization.");
      }

      await throwIfStopped(runOptions);
      await throwIfQueueItemStopped(current.id);

      if (sha256Hash) {
        try {
          const existing = await backupService.getFileStatus(sha256Hash, token, current.device_id);
          const existingComplete =
            existing?.status === "COMPLETE" ||
            existing?.complete === true ||
            existing?.exists === true;

          if (existingComplete) {
            const completedExisting = await backupQueueStore.update(current.id, {
              status: BACKUP_QUEUE_STATUS.COMPLETE,
              bytes_received: current.file_size,
              completed_at: new Date().toISOString(),
            });
            notifyBackupMediaCompleted(completedExisting, { source: "existing_file_status" });
            return completedExisting;
          }
        } catch (_error) {
          // A miss here just means the backend does not already have the file.
        }
      }

      await throwIfStopped(runOptions);
      await throwIfQueueItemStopped(current.id);

      let uploadId = current.upload_id;
      let bytesReceived = Number(current.bytes_received || 0);

      const initOrResume = async () => {
        const initResponse = await initBackupUpload(current, sha256Hash, token);
        logger.backup("BACKUP_UPLOAD_INIT_RESPONSE", getBackupLogContext(current, {
          sha256: sha256Hash,
          httpMethod: "POST",
          endpoint: ENDPOINTS.backup.init,
          requestBody: createBackupInitBody(current, sha256Hash),
          responseBody: initResponse,
          statusCode: 201,
        }));

        if (initResponse?.already_exists) {
          const completedDuplicate = await backupQueueStore.update(current.id, {
            status: BACKUP_QUEUE_STATUS.COMPLETE,
            upload_id: null,
            bytes_received: getBytesReceived(initResponse) || current.file_size,
            error: "",
            completed_at: new Date().toISOString(),
          });
          logger.backup("BACKUP_UPLOAD_ALREADY_EXISTS", getBackupLogContext(completedDuplicate || current, {
            responseBody: initResponse,
            statusCode: 201,
          }));
          notifyBackupMediaCompleted(completedDuplicate || current, { source: "already_exists" });
          return { current: completedDuplicate, bytesReceived: Number(completedDuplicate.bytes_received || 0), uploadId: null, alreadyComplete: true };
        }

        const nextUploadId = getUploadId(initResponse);
        const nextBytesReceived = getBytesReceived(initResponse);

        if (!nextUploadId) {
          throw new Error("The backup server did not return an upload id.");
        }

        const updatedItem = await backupQueueStore.update(current.id, {
          upload_id: nextUploadId,
          bytes_received: nextBytesReceived,
          status: BACKUP_QUEUE_STATUS.UPLOADING,
        });
        return { current: updatedItem, bytesReceived: Number(nextBytesReceived || 0), uploadId: nextUploadId, alreadyComplete: false };
      };

      if (!uploadId) {
        const initResult = await initOrResume();
        if (initResult.alreadyComplete) {
          return initResult.current;
        }
        current = initResult.current;
        uploadId = initResult.uploadId;
        bytesReceived = initResult.bytesReceived;
      } else {
        try {
          const statusContext = getBackupLogContext(current, {
            uploadId,
            httpMethod: "GET",
            endpoint: ENDPOINTS.backup.status(uploadId),
          });
          logger.backup("BACKUP_UPLOAD_STATUS_REQUEST", statusContext);
          const statusResponse = await apiRequest(ENDPOINTS.backup.status(uploadId), {
            token,
            backupLogContext: statusContext,
          });
          logger.backup("BACKUP_UPLOAD_STATUS_RESPONSE", {
            ...statusContext,
            responseBody: statusResponse,
            statusCode: 200,
          });
          bytesReceived = getBytesReceived(statusResponse);
          current = await backupQueueStore.update(current.id, { bytes_received: bytesReceived, status: BACKUP_QUEUE_STATUS.UPLOADING });
        } catch (error) {
          if (isStaleUploadSessionError(error)) {
            current = await resetStaleUploadSession(current);
            const initResult = await initOrResume();
            if (initResult.alreadyComplete) {
              return initResult.current;
            }
            current = initResult.current;
            uploadId = initResult.uploadId;
            bytesReceived = initResult.bytesReceived;
          } else {
            throw error;
          }
        }
      }

      const fileSize = Number(current.file_size || 0);

      const uploadChunks = async () => {
        await throwIfQueueItemStopped(current.id);
        const uploader = new ChunkUploader({ chunkSize: DEFAULT_CHUNK_SIZE });
        const uploadResult = await uploader.uploadKnownSize({
          item: current,
          uploadId,
          token,
          startAt: bytesReceived,
          signal: runOptions.signal,
          onProgress: emitProgress,
        });
        bytesReceived = uploadResult.bytesReceived;
        await throwIfQueueItemStopped(current.id);
        current = await backupQueueStore.update(current.id, { bytes_received: bytesReceived });
      };

      if (fileSize > 0 && bytesReceived < fileSize) {
        try {
          await uploadChunks();
        } catch (error) {
          if (isStaleUploadSessionError(error)) {
            current = await resetStaleUploadSession(current);
            const initResult = await initOrResume();
            if (initResult.alreadyComplete) {
              return initResult.current;
            }
            current = initResult.current;
            uploadId = initResult.uploadId;
            bytesReceived = initResult.bytesReceived;
            await uploadChunks();
          } else {
            throw error;
          }
        }
      }

      await throwIfStopped(runOptions);
      await throwIfQueueItemStopped(current.id);

      const completeContext = getBackupLogContext(current, {
        uploadId,
        httpMethod: "POST",
        endpoint: ENDPOINTS.backup.complete(uploadId),
      });

      const completeRequest = async () => {
        logger.backup("BACKUP_UPLOAD_COMPLETE_REQUEST", completeContext);
        const completeResponse = await apiRequest(ENDPOINTS.backup.complete(uploadId), {
          method: "POST",
          token,
          backupLogContext: completeContext,
        });
        logger.backup("BACKUP_UPLOAD_COMPLETE_RESPONSE", {
          ...completeContext,
          responseBody: completeResponse,
          statusCode: 200,
        });
        return completeResponse;
      };

      let completeResponse;
      try {
        completeResponse = await completeRequest();
      } catch (error) {
        if (isStaleUploadSessionError(error)) {
          current = await resetStaleUploadSession(current);
          const initResult = await initOrResume();
          if (initResult.alreadyComplete) {
            return initResult.current;
          }
          current = initResult.current;
          uploadId = initResult.uploadId;
          bytesReceived = initResult.bytesReceived;
          await uploadChunks();
          completeResponse = await completeRequest();
        } else {
          throw error;
        }
      }

      const completeStatus = completeResponse?.status || completeResponse?.state || "COMPLETE";

      if (String(completeStatus).toUpperCase() !== "COMPLETE") {
        throw new Error("The backup server did not confirm completion.");
      }

      const completedItem = await backupQueueStore.update(current.id, {
        status: BACKUP_QUEUE_STATUS.COMPLETE,
        bytes_received: fileSize || bytesReceived,
        error: "",
        completed_at: new Date().toISOString(),
      });
      logger.backup("BACKUP_GALLERY_REFRESH", getBackupLogContext(completedItem, {
        uploadId,
        responseBody: {
          completed: true,
          listEndpoint: ENDPOINTS.backup.list,
          thumbnailEndpoint: completedItem?.id ? ENDPOINTS.backup.file(completedItem.id) : null,
        },
      }));
      notifyBackupMediaCompleted(completedItem, { source: "upload_complete", uploadId });
      await cleanupReadableBackupFile(current);
      return completedItem;
    } catch (error) {
      if (
        isAbortError(error) ||
        error?.name === "SyncStoppedError" ||
        error?.name === "ItemCanceledError" ||
        error?.name === "ItemPausedError" ||
        error?.message === STOPPED_REASON
      ) {
        const latest = await backupQueueStore.getById(current.id).catch(() => null);
        if (canceledUploadItemIds.has(current.id)) {
          return backupQueueStore.update(current.id, {
            status: BACKUP_QUEUE_STATUS.CANCELED,
            error: "",
          });
        }

        if (
          latest?.status === BACKUP_QUEUE_STATUS.CANCELED ||
          latest?.status === BACKUP_QUEUE_STATUS.PAUSED
        ) {
          return latest;
        }

        await backupQueueStore.update(current.id, {
          status: BACKUP_QUEUE_STATUS.PENDING,
          error: "",
        });
        throw error;
      }

      if (error?.code === "UNREADABLE_BACKUP_FILE" || error?.name === "UnreadableBackupFileError") {
        logger.backupWarn("BACKUP_QUEUE_SKIPPED_UNREADABLE_FILE", getBackupLogContext(current, {
          responseBody: error?.message,
          statusCode: null,
          stackTrace: error?.stack,
        }));
        await backupQueueStore.update(current.id, {
          status: BACKUP_QUEUE_STATUS.FAILED,
          error: error.message,
          attempts: Number(current.attempts || 0) + 1,
          next_retry_at: null,
          last_error_code: error.code || error.name,
        });
        throw error;
      }

      logger.backupError("BACKUP_QUEUE_FAILED", getBackupLogContext(current, {
        responseBody: error?.data || error?.message,
        statusCode: error?.status || null,
        stackTrace: error?.stack,
      }));
      await backupQueueStore.update(current.id, {
        status: BACKUP_QUEUE_STATUS.FAILED,
        error: error.message,
        attempts: Number(current.attempts || 0) + 1,
        next_retry_at: new Date(Date.now() + Math.min(5 * 60 * 1000, 2000 * 2 ** Number(current.attempts || 0))).toISOString(),
      });
      throw error;
    } finally {
      canceledUploadItemIds.delete(current.id);
      itemUploadSignal.cleanup();
    }
  },

  resumeQueue: async (token, options = {}) => {
    await backupQueueStore.init();
    const activeItems = filterQueueItemsByMediaTypes(
      Array.isArray(options.items) && options.items.length
        ? options.items
        : await backupQueueStore.getActive(),
      options.mediaTypes
    );
    const completed = [];

    let hasFailures = false;

    const concurrency = Math.max(
      1,
      Math.min(
        MAX_BACKUP_UPLOAD_CONCURRENCY,
        Number(options.concurrency || DEFAULT_BACKUP_UPLOAD_CONCURRENCY)
      )
    );

    await runWithConcurrency(activeItems, concurrency, async (item) => {
      if (!(await shouldContinueSync(options))) {
        return null;
      }

      try {
        const latest = await backupQueueStore.getById(item.id);
        if (!latest || latest.status === BACKUP_QUEUE_STATUS.COMPLETE) {
          return null;
        }

        const result = await backupService.syncQueueItem(latest, token, options);
        if (result?.status === BACKUP_QUEUE_STATUS.COMPLETE) {
          completed.push(result);
        }
        return result;
      } catch (error) {
        if (
          isAbortError(error) ||
          error?.name === "SyncStoppedError" ||
          error?.name === "ItemCanceledError" ||
          error?.name === "ItemPausedError" ||
          error?.message === STOPPED_REASON
        ) {
          return null;
        }

        if (error?.code === "UNREADABLE_BACKUP_FILE" || error?.name === "UnreadableBackupFileError") {
          console.warn(`[UploadWorker] Skipped unreadable media item ${item.id}:`, error?.message);
          return null;
        }

        console.error(`[UploadWorker] Failed to sync item ${item.id}:`, error?.message);
        hasFailures = true;
        return null;
      }
    });

    await backupQueueMetaStore.merge({
      last_resume_at: new Date().toISOString(),
      last_resume_count: completed.length,
      last_resume_stopped: !(await shouldContinueSync(options)),
      last_resume_had_failures: hasFailures,
    });

    return completed;
  },

  getQueueSnapshot: async () => {
    await backupQueueStore.init();
    await backupQueueStore.clearInvalidZeroByte();
    const [items, meta] = await Promise.all([
      backupQueueStore.getAll(),
      backupQueueMetaStore.get(),
    ]);

    return {
      items,
      meta,
      storageType: backupQueueStore.storageType,
    };
  },
};
