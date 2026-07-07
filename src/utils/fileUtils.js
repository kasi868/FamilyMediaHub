// TODO:
// Migrate this upload path to the Expo SDK 54 File/Directory API.
// Legacy API is temporarily retained to preserve production stability.
import * as FileSystem from "expo-file-system/legacy";
import * as MediaLibrary from "expo-media-library";

const sanitizeFileName = (value) =>
  String(value || "upload-file")
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "") || "upload-file";

const getExtension = (uri, fallback = "bin") => {
  if (!uri) {
    return fallback;
  }

  const cleaned = uri.split("?")[0].split("#")[0];
  const match = cleaned.match(/\.([a-z0-9]{1,5})$/i);

  return match?.[1]?.toLowerCase() || fallback;
};

const fileSystemCompat = FileSystem;

const stripFileUriFragment = (uri) =>
  typeof uri === "string" && uri.startsWith("file://") ? uri.split("#")[0] : uri;

const getCacheUri = (filename) => {
  const directory = fileSystemCompat?.cacheDirectory || fileSystemCompat?.documentDirectory || "";
  return `${directory}${filename}`;
};

const getMimeTypeFromExtension = (extension) => {
  const normalized = String(extension || "").toLowerCase();

  switch (normalized) {
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "png":
      return "image/png";
    case "gif":
      return "image/gif";
    case "heic":
      return "image/heic";
    case "webp":
      return "image/webp";
    case "mp4":
      return "video/mp4";
    case "mov":
      return "video/quicktime";
    case "m4v":
      return "video/x-m4v";
    case "pdf":
      return "application/pdf";
    case "txt":
      return "text/plain";
    case "csv":
      return "text/csv";
    case "json":
      return "application/json";
    default:
      return "application/octet-stream";
  }
};

const getSafeCachePath = (uri, fallbackName) => {
  const baseName = sanitizeFileName(fallbackName || uri || "upload-file");
  const extension = getExtension(uri, baseName.includes(".") ? baseName.split(".").pop() : "bin");
  const fileName = baseName.includes(".") ? baseName : `${baseName}.${extension}`;
  return getCacheUri(fileName);
};

const ensureFileUri = (uri) => {
  if (!uri) {
    return uri;
  }

  const normalizedUri = stripFileUriFragment(uri);

  if (
    normalizedUri.startsWith("file://") ||
    normalizedUri.startsWith("content://") ||
    normalizedUri.startsWith("ph://") ||
    normalizedUri.startsWith("http://") ||
    normalizedUri.startsWith("https://") ||
    normalizedUri.startsWith("data:")
  ) {
    return normalizedUri;
  }

  if (normalizedUri.startsWith("/")) {
    return `file://${normalizedUri}`;
  }

  return normalizedUri;
};

const isAssetUri = (uri) =>
  typeof uri === "string" && /^(ph:\/\/|assets-library:\/\/|content:\/\/|file:\/\/)/i.test(uri);

const getAssetLocalUri = async (uri) => {
  try {
    const assetInfo = await MediaLibrary.getAssetInfoAsync({ uri });

    if (assetInfo?.localUri) {
      return assetInfo.localUri;
    }

    if (typeof assetInfo?.uri === "string" && assetInfo.uri.startsWith("file://")) {
      return assetInfo.uri;
    }
  } catch (_error) {
    // Fallback to copy behavior below.
  }

  return null;
};

const copyToCacheAsync = async (uri, fallbackName) => {
  const target = getSafeCachePath(uri, fallbackName);

  try {
    await FileSystem.copyAsync({ from: uri, to: target });
    return ensureFileUri(target);
  } catch (copyError) {
    try {
      if (uri.startsWith("file://")) {
        return ensureFileUri(uri);
      }

      const downloaded = await FileSystem.downloadAsync(uri, target);
      return ensureFileUri(downloaded?.uri || target);
    } catch (downloadError) {
      throw new Error(
        `Unable to prepare file for upload. Source URI: ${uri}. ${
          downloadError?.message || copyError?.message || "Invalid file URI"
        }`
      );
    }
  }
};

const downloadRemoteToCacheAsync = async (uri, fallbackName) => {
  const target = getSafeCachePath(uri, fallbackName);
  const downloaded = await FileSystem.downloadAsync(uri, target);
  return ensureFileUri(downloaded?.uri || target);
};

export const normalizeUploadUri = async (uri, fallbackName) => {
  if (!uri) {
    return null;
  }

  if (uri.startsWith("file://")) {
    return stripFileUriFragment(uri);
  }

  if (uri.startsWith("content://") || uri.startsWith("ph://") || uri.startsWith("assets-library://")) {
    const localUri = await getAssetLocalUri(uri);
    if (localUri) {
      return localUri;
    }
    return await copyToCacheAsync(uri, fallbackName);
  }

  if (uri.startsWith("http://") || uri.startsWith("https://")) {
    return await downloadRemoteToCacheAsync(uri, fallbackName);
  }

  return uri;
};

export const normalizeUploadFile = async (file) => {
  if (!file || !file.uri) {
    return file;
  }

  const uri = String(file.uri);
  const name = file.name || file.fileName || `upload-${Date.now()}.${getExtension(uri, "bin")}`;
  const normalizedUri = await normalizeUploadUri(uri, name);
  const size = Number(file.size || file.fileSize || 0) || (await getFileSizeAsync(normalizedUri));
  const extension = getExtension(name, getExtension(normalizedUri, "bin"));
  const type = file.type || getMimeTypeFromExtension(extension);

  return {
    ...file,
    uri: normalizedUri,
    name,
    fileName: name,
    type,
    size,
  };
};

export const getFileSizeAsync = async (uri) => {
  if (!uri) {
    return 0;
  }

  try {
    const info = await FileSystem.getInfoAsync(uri, { size: true });
    if (info?.exists && Number(info.size || 0) > 0) {
      return Number(info.size);
    }
  } catch (_error) {
    // ignore and fallback to asset info
  }

  if (uri.startsWith("ph://") || uri.startsWith("assets-library://")) {
    try {
      const assetInfo = await MediaLibrary.getAssetInfoAsync({ uri });
      const assetSize = Number(assetInfo?.fileSize || assetInfo?.size || 0);
      if (assetSize > 0) {
        return assetSize;
      }
    } catch (_error) {
      // ignore
    }
  }

  return 0;
};

export const getFileExtensionFromUri = (uri, fallback = "bin") => getExtension(uri, fallback);

export const normalizeLocalUri = async (uri) => {
  if (!uri) {
    return null;
  }
  if (uri.startsWith("file://")) {
    return uri;
  }
  if (isAssetUri(uri)) {
    return await normalizeUploadUri(uri, "local-file");
  }
  return uri;
};
