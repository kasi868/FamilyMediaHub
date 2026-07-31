import { resolveMediaUri } from "../services/api";
import { ENDPOINTS } from "../config/endpoints";
import { Image } from "expo-image";

const firstValue = (...values) => values.find((value) => Boolean(value));

const appendAccessToken = (uri, token) => {
  if (!uri || !token || !/^https?:\/\//i.test(String(uri))) {
    return uri;
  }

  const separator = uri.includes("?") ? "&" : "?";
  return `${uri}${separator}access_token=${encodeURIComponent(token)}`;
};

export const getMediaUri = (item) => {
  const isRecycled = String(item?.status || "").toUpperCase() === "RECYCLED";
  const recycledMediaId = item?.id ?? item?.media_id ?? item?.mediaId ?? item?.digital_file_id ?? item?.digitalFileId;

  if (isRecycled && recycledMediaId) {
    return resolveMediaUri(ENDPOINTS.media.file(recycledMediaId));
  }

  return resolveMediaUri(
    isRecycled
      ? firstValue(
          item?.recycle_storage_path,
          item?.storage_path,
          item?.file_path,
          item?.download_url,
          item?.url
        )
      : firstValue(
          item?.local_uri,
          item?.previewUri,
          item?.uri,
          item?.localUri,
          item?.file_path,
          item?.storage_path,
          item?.backup_file_path,
          item?.download_url,
          item?.url,
          item?.fileUri,
          item?.path,
          item?.stored_file_name,
          item?.original_file_name
        )
  );
};

export const getExplicitMediaId = (item) =>
  item?.media_id ??
  item?.mediaId ??
  item?.digital_file_id ??
  item?.digitalFileId ??
  item?.file_id ??
  item?.fileId ??
  null;

export const getMediaItemId = (item) =>
  getExplicitMediaId(item) ?? item?.id ?? null;

export const isVideoMedia = (item) => {
  const category = String(item?.category || item?.type || "").toLowerCase();
  const contentType = String(item?.content_type || item?.contentType || item?.file_type || "").toLowerCase();
  const name = String(item?.original_file_name || item?.stored_file_name || item?.file_path || "").toLowerCase();

  return (
    category === "videos" ||
    category === "video" ||
    contentType.startsWith("video/") ||
    /\.(mp4|mov|m4v|webm|mkv|avi|3gp)$/i.test(name)
  );
};

export const getVideoStreamUri = (item) => {
  const explicitMediaId = getExplicitMediaId(item);
  const mediaId = explicitMediaId ?? getMediaItemId(item);

  if (!isVideoMedia(item)) {
    return getMediaUri(item);
  }

  if (mediaId && (explicitMediaId || !isBackupMedia(item))) {
    return resolveMediaUri(ENDPOINTS.media.videoStream(mediaId));
  }

  return getMediaUri(item);
};

export const getVideoStreamSource = (item, token) => {
  const uri = appendAccessToken(getVideoStreamUri(item), token);

  if (!uri) {
    return null;
  }

  const source = {
    uri,
    contentType: "progressive",
    useCaching: false,
  };

  if (token) {
    source.headers = {
      Authorization: `Bearer ${token}`,
    };
  }

  return source;
};

export const isBackupMedia = (item) =>
  Boolean(
    item?.source_table === "backup_files" ||
      item?.source_table === "backup" ||
      item?.source === "backup" ||
      item?.backup_id ||
      item?.backup_file_path ||
      String(item?.file_path || "").includes("/backup/") ||
      String(item?.uri || "").includes("/backup/") ||
      String(item?.url || "").includes("/backup/") ||
      String(item?.download_url || "").includes("/backup/")
  );

export const mediaRequiresAuth = (item) =>
  Boolean(
    item?.requires_auth ||
      String(item?.status || "").toUpperCase() === "RECYCLED" ||
      isBackupMedia(item)
  );

export const getMediaSource = (item, token, uriOverride) => {
  const uri = uriOverride || getMediaUri(item);
  if (!uri) {
    return null;
  }
  const source = { uri };
  if (mediaRequiresAuth(item) && token) {
    source.headers = {
      Authorization: `Bearer ${token}`,
    };
  }

  return source;
};

export const getImageThumbnailSource = (item, token) => {
  const uri = getMediaUri(item);
  if (!uri) {
    return null;
  }

  const source = { uri };
  if (mediaRequiresAuth(item) && token) {
    source.headers = {
      Authorization: `Bearer ${token}`,
    };
  }

  return source;
};

export const prefetchMedia = (items, token) => {
  const uris = items
    .map(item => {
      const src = getMediaSource(item, token);
      return src?.uri;
    })
    .filter(Boolean);
  Image.prefetch(uris);
};

const getContentType = (uri) => {
  if (!uri) {
    return "auto";
  }

  const cleanUri = uri.split("?")[0].toLowerCase();

  if (cleanUri.endsWith(".m3u8")) {
    return "hls";
  }

  if (cleanUri.endsWith(".mpd")) {
    return "dash";
  }

  return "progressive";
};

const shouldUseNativeVideoCache = (source) =>
  Boolean(
    source?.uri &&
      /^https?:\/\//i.test(String(source.uri)) &&
      source.contentType !== "hls" &&
      source.contentType !== "dash" &&
      source.contentType !== "smoothStreaming"
  );

export const getVideoSource = (source) => {
  const uri = typeof source === "string" ? source : source?.uri;
  const contentType = source?.contentType || (uri ? getContentType(uri) : null);

  if (!uri) {
    return null;
  }

  return {
    ...(typeof source === "object" && source ? source : {}),
    uri,
    contentType,
    useCaching:
      typeof source === "object" && source?.useCaching !== undefined
        ? source.useCaching
        : shouldUseNativeVideoCache({ uri, contentType }),
  };
};

export const getVideoThumbnailUri = (item) => {
  const thumbnailPath = firstValue(
    item?.thumbnailUri,
    item?.thumbnail_url,
    item?.thumbnail_path,
    item?.thumbnail,
    item?.posterUri,
    item?.poster_url,
    item?.poster_path,
    item?.previewImageUri,
    item?.preview_image_url,
    item?.preview_image_path,
    item?.preview_image,
    item?.cover_url,
    item?.cover_path,
    item?.file_metadata?.thumbnail_url,
    item?.file_metadata?.thumbnail_path,
    item?.file_metadata?.video?.thumbnail_url,
    item?.file_metadata?.video?.thumbnail_path,
    item?.metadata?.thumbnail_url,
    item?.metadata?.thumbnail_path,
    item?.metadata?.video?.thumbnail_url,
    item?.metadata?.video?.thumbnail_path
  );

  if (thumbnailPath) {
    return resolveMediaUri(thumbnailPath);
  }

  const explicitMediaId = getExplicitMediaId(item);
  const mediaId = explicitMediaId ?? getMediaItemId(item);

  if (
    mediaId &&
    isVideoMedia(item) &&
    (explicitMediaId || item?.source_table === "backup" || item?.source_table === "backup_files" || item?.storage_path)
  ) {
    return resolveMediaUri(ENDPOINTS.media.videoThumbnail(mediaId));
  }

  return null;
};

export const getVideoThumbnailSource = (item, token) => {
  const uri = getVideoThumbnailUri(item);
  if (!uri) {
    return null;
  }
  const source = { uri };
  if (token && (mediaRequiresAuth(item) || isVideoMedia(item))) {
    source.headers = { Authorization: `Bearer ${token}` };
  }
  return source;
};
