import { ENDPOINTS } from "../config/endpoints";
import { apiRequest } from "./api";
import { getCurrentBackendBaseUrl } from "./backendDiscoveryService";
import { VideoUploadService } from "./video/VideoUploadService";
import { prepareMediaForUpload } from "../utils/mediaPreparation";
import { mediaFilterService } from "./media/MediaFilterService";
import { mediaTypeResolver } from "./media/MediaTypeResolver";
import { CHUNK_SIZE_NORMAL } from "./upload/chunkUploadUtils";

const LARGE_VIDEO_LIMIT = 200 * 1024 * 1024;
const VIDEO_CHUNK_SIZE = CHUNK_SIZE_NORMAL;
const MEDIA_LIST_CACHE_TTL = 60 * 1000;
const mediaListCache = new Map();
const pendingMediaLists = new Map();

const hashString = (value) => {
  let hash = 5381;

  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 33) ^ value.charCodeAt(index);
  }

  return (hash >>> 0).toString(16);
};

const getMediaListCacheKey = (token, scope, params) =>
  `${getCurrentBackendBaseUrl() || "no-backend"}:${hashString(token || "guest")}:${scope}:${JSON.stringify(
    params || {}
  )}`;

const filterMediaResponse = (response) => {
  const items = Array.isArray(response) ? response : response?.items || response?.media || response?.data;

  if (!Array.isArray(items)) {
    return response;
  }

  const filtered = mediaFilterService.filterSupported(items);

  if (Array.isArray(response)) {
    return filtered;
  }

  if (Array.isArray(response?.items)) {
    return { ...response, items: filtered };
  }

  if (Array.isArray(response?.media)) {
    return { ...response, media: filtered };
  }

  if (Array.isArray(response?.data)) {
    return { ...response, data: filtered };
  }

  return response;
};

const requestCachedMediaList = (cacheKey, endpoint, options) => {
  const { forceRefresh, ...requestOptions } = options || {};
  const cached = mediaListCache.get(cacheKey);

  if (!forceRefresh && cached && Date.now() - cached.createdAt < MEDIA_LIST_CACHE_TTL) {
    return Promise.resolve(cached.value);
  }

  if (pendingMediaLists.has(cacheKey)) {
    return pendingMediaLists.get(cacheKey);
  }

  const requestPromise = apiRequest(endpoint, requestOptions)
    .then((value) => {
      const filteredValue = filterMediaResponse(value);
      mediaListCache.set(cacheKey, {
        createdAt: Date.now(),
        value: filteredValue,
      });
      return filteredValue;
    })
    .finally(() => {
      pendingMediaLists.delete(cacheKey);
    });

  pendingMediaLists.set(cacheKey, requestPromise);
  return requestPromise;
};

const clearMediaListCache = () => {
  mediaListCache.clear();
  pendingMediaLists.clear();
};

const prepareUploadPayload = async (payload) => {
  if (!payload || !payload.file || !payload.file.uri) {
    throw new Error("Upload payload is missing a valid file.");
  }

  const normalizedFile = payload.file.preparedForUpload
    ? payload.file
    : await prepareMediaForUpload(payload.file, {
        category: payload.category,
      });

  if (!normalizedFile || !normalizedFile.uri) {
    throw new Error("Unable to normalize file URI for upload.");
  }

  if (!mediaFilterService.isSupported(normalizedFile)) {
    throw new Error("This file type is not supported for upload.");
  }

  return {
    ...payload,
    file: normalizedFile,
  };
};

export const mediaService = {
  listMediaForParent: (token, category, options = {}) =>
    requestCachedMediaList(
      getMediaListCacheKey(token, "parent", { category }),
      ENDPOINTS.media.listForParent(category),
      {
        token,
        forceRefresh: options.forceRefresh,
      }
    ),

  listMediaForChild: (childId, token, category, options = {}) =>
    requestCachedMediaList(
      getMediaListCacheKey(token, "child", { childId, category }),
      ENDPOINTS.media.listForChild(childId, category),
      {
        token,
        forceRefresh: options.forceRefresh,
      }
    ),

  listMediaForDevice: (deviceId, token, filters, options = {}) =>
    requestCachedMediaList(
      getMediaListCacheKey(token, "device", { deviceId, filters }),
      ENDPOINTS.media.listForDevice(deviceId, filters),
      {
        token,
        forceRefresh: options.forceRefresh,
      }
    ),

  uploadMedia: async (payload, token, options = {}) => {
    const normalizedPayload = await prepareUploadPayload(payload);
    const mediaType = mediaTypeResolver.resolve(normalizedPayload.file);
    const response = await VideoUploadService.uploadMedia(
      {
        ...normalizedPayload,
        category:
          normalizedPayload.category ||
          (mediaType === "image" ? "image" : mediaType === "video" ? "video" : "file"),
      },
      token,
      options
    );
    clearMediaListCache();
    return response;
  },

  clearCache: clearMediaListCache,

  listRecycleBin: async (token) => {
    const response = await apiRequest(ENDPOINTS.media.recycleBin, {
      token,
    });
    return filterMediaResponse(response);
  },

  moveToRecycleBin: async (mediaId, token) => {
    const response = await apiRequest(ENDPOINTS.media.moveToRecycleBin(mediaId), {
      method: "DELETE",
      token,
    });
    clearMediaListCache();
    return response;
  },

  restoreFromRecycleBin: async (mediaId, token) => {
    const response = await apiRequest(ENDPOINTS.media.restoreFromRecycleBin(mediaId), {
      method: "POST",
      token,
    });
    clearMediaListCache();
    return response;
  },

  permanentlyDelete: async (mediaId, token) => {
    const response = await apiRequest(ENDPOINTS.media.permanentlyDelete(mediaId), {
      method: "DELETE",
      token,
    });
    clearMediaListCache();
    return response;
  },

  cancelUpload: (uploadId, token, options = {}) =>
    apiRequest(
      options.chunked
        ? ENDPOINTS.media.cancelChunkedUpload(uploadId)
        : ENDPOINTS.media.cancelUpload(uploadId),
      {
        method: options.chunked ? "DELETE" : "POST",
        token,
      }
    ),

  getUploadStatus: (uploadId, token) =>
    apiRequest(ENDPOINTS.media.uploadStatus(uploadId), {
      token,
    }),

  shouldUseChunkedUpload: VideoUploadService.shouldUseChunkedUpload,
  LARGE_VIDEO_LIMIT,
  VIDEO_CHUNK_SIZE,
};
