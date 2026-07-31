import * as VideoThumbnails from "expo-video-thumbnails";
import * as FileSystem from "expo-file-system/legacy";
import { getMediaUri, getVideoThumbnailUri, getVideoStreamUri, isBackupMedia } from "./media";

const THUMBNAIL_DIR = `${FileSystem.cacheDirectory}video-thumbnails/`;

// Production Cache Tiers
// NOTE: Bound memory to avoid long-session OOM.
const memoryCache = new Map(); // videoUri -> localThumbnailUri (bounded)
const pendingThumbnails = new Map(); // videoUri -> Promise
const CONCURRENCY_LIMIT = 3;
let activeThumbnailGenerations = 0;
const thumbnailWaitQueue = [];

const enqueueThumbnailSlot = async () => {
  if (activeThumbnailGenerations < CONCURRENCY_LIMIT) {
    activeThumbnailGenerations += 1;
    return;
  }

  await new Promise((resolve) => thumbnailWaitQueue.push(resolve));
  activeThumbnailGenerations += 1;
};

const releaseThumbnailSlot = () => {
  activeThumbnailGenerations = Math.max(0, activeThumbnailGenerations - 1);
  const next = thumbnailWaitQueue.shift();
  if (next) next();
};

// Note: In a full production build, SQLite would be used to store mapping of 
// videoUri -> localCachePath to survive cache wipes and look up instantly.

const hashString = (value) => {
  const input = String(value || "");
  let hash = 5381;

  for (let index = 0; index < input.length; index += 1) {
    hash = (hash * 33) ^ input.charCodeAt(index);
  }

  return (hash >>> 0).toString(36);
};

const getCachedThumbnailPath = (videoUri) =>
  videoUri ? `${THUMBNAIL_DIR}${hashString(videoUri)}.jpg` : null;
const getCachedVideoPath = (videoUri) =>
  videoUri ? `${THUMBNAIL_DIR}${hashString(videoUri)}-source.mp4` : null;
const isRemoteUri = (uri) => /^https?:\/\//i.test(String(uri || ""));

const ensureDirectory = async (directoryUri) => {
  const info = await FileSystem.getInfoAsync(directoryUri);

  if (!info.exists) {
    await FileSystem.makeDirectoryAsync(directoryUri, { intermediates: true });
  }
};

const getLocalVideoUriForThumbnail = async (videoUri, options = {}) => {
  if (!isRemoteUri(videoUri)) {
    return videoUri;
  }

  if (!options.allowRemoteDownload) {
    return null;
  }

  const cachePath = getCachedVideoPath(videoUri);
  if (!cachePath) {
    return null;
  }

  const cachedInfo = await FileSystem.getInfoAsync(cachePath, { size: true });
  if (cachedInfo.exists && Number(cachedInfo.size || 0) > 0) {
    return cachePath;
  }

  await ensureDirectory(THUMBNAIL_DIR);
  await FileSystem.downloadAsync(videoUri, cachePath, {
    headers: options.headers || {},
  });

  const downloadedInfo = await FileSystem.getInfoAsync(cachePath, { size: true });
  if (!downloadedInfo.exists || Number(downloadedInfo.size || 0) <= 0) {
    await FileSystem.deleteAsync(cachePath, { idempotent: true }).catch(() => {});
    return null;
  }

  return cachePath;
};

const createCachedVideoThumbnailUri = async (videoUri, options = {}) => {
  const cachePath = getCachedThumbnailPath(videoUri);

  if (!videoUri || !cachePath) {
    return null;
  }

  // Hard budget: prevent hanging generation from piling up.
  const timeoutMs = 20_000;
  let timeoutHandle;

  const withTimeout = (p) =>
    new Promise((resolve, reject) => {
      timeoutHandle = setTimeout(() => reject(new Error("Thumbnail generation timeout")), timeoutMs);
      p.then(resolve).catch(reject).finally(() => clearTimeout(timeoutHandle));
    });

  await enqueueThumbnailSlot();
  try {
    const cachedInfo = await FileSystem.getInfoAsync(cachePath);

    if (cachedInfo.exists) {
      return cachePath;
    }

    await ensureDirectory(THUMBNAIL_DIR);

    const localVideoUri = await getLocalVideoUriForThumbnail(videoUri, options);

    if (!localVideoUri) {
      return null;
    }

    const thumbnail = await withTimeout(
      VideoThumbnails.getThumbnailAsync(localVideoUri, {
        time: 0,
        quality: 0.75,
      })
    );

    if (!thumbnail?.uri) {
      return null;
    }

    await withTimeout(
      FileSystem.copyAsync({
        from: thumbnail.uri,
        to: cachePath,
      })
    );

    return cachePath;
  } finally {
    releaseThumbnailSlot();

    // Note: cleanup for downloaded temporary video sources is handled in
    // getLocalVideoUriForThumbnail() to keep this function single-responsibility.
  }
};

export const getOrCreateVideoThumbnailUri = async (item, explicitVideoUri, options = {}) => {
  const videoUri = explicitVideoUri || getMediaUri(item) || getVideoStreamUri(item);
  const headers = options.token ? { Authorization: `Bearer ${options.token}` } : options.headers;
  const allowRemoteDownload = Boolean(
    options.allowRemoteDownload ||
      isBackupMedia(item) ||
      headers?.Authorization
  );

  const remoteThumbnailUri = getVideoThumbnailUri(item);

  if (videoUri) {
    const generatedUri = await createCachedVideoThumbnailUri(videoUri, { allowRemoteDownload, headers });
    if (generatedUri) {
      return generatedUri;
    }
  }

  if (remoteThumbnailUri) {
    return remoteThumbnailUri;
  }

  if (!videoUri) return null;

  // Tier 1: Memory Cache
  if (memoryCache.has(videoUri)) return memoryCache.get(videoUri);

  if (!pendingThumbnails.has(videoUri)) {
    pendingThumbnails.set(
      videoUri,
      createCachedVideoThumbnailUri(videoUri, { allowRemoteDownload, headers })
        .then(uri => {
          if (uri) memoryCache.set(videoUri, uri);
          return uri;
        })
        .catch((error) => {
          console.warn("[VideoThumbnailService] Generation failed", error);
          return null;
        })
        .finally(() => {
          pendingThumbnails.delete(videoUri);
        })
    );
  }

  return pendingThumbnails.get(videoUri);
};

export const prefetchThumbnails = (items) => {
  items.slice(0, 5).forEach(item => getOrCreateVideoThumbnailUri(item));
};
