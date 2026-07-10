export const SUPPORTED_IMAGE_EXTENSIONS = new Set(["jpg", "jpeg", "png", "webp", "heic", "heif", "gif"]);
export const SUPPORTED_VIDEO_EXTENSIONS = new Set(["mp4", "mov", "m4v", "mkv", "avi", "webm", "3gp"]);
export const SUPPORTED_FILE_EXTENSIONS = new Set([
  "pdf",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "ppt",
  "pptx",
  "txt",
  "csv",
  "rtf",
  "zip",
  "rar",
  "7z",
]);

export const BLOCKED_FILE_EXTENSIONS = new Set([
  "ts",
  "tsx",
  "js",
  "jsx",
  "d.ts",
  "mts",
  "svg",
  "json",
  "xml",
  "gradle",
  "lock",
  "properties",
]);

export const BLOCKED_PATH_PARTS = [
  "/android/data/",
  "/android/obb/",
  "/node_modules/",
  "/build/",
  "/dist/",
  "/.expo/",
  "/.cache/",
];

export const TEST_FILE_PATTERN = /(^|[._-])(test|spec)\.[a-z0-9.]+$/i;

const getAssetFileName = (asset, info) =>
  String(info?.filename || asset?.filename || info?.uri || asset?.uri || "");

export const createAssetDedupKey = (asset, info, fileSize) => {
  const fileName = getAssetFileName(asset, info);
  const timestamp = asset?.modificationTime || asset?.creationTime || info?.modificationTime || info?.creationTime || 0;
  const explicitId = [asset?.id, info?.id, asset?.localIdentifier, info?.localIdentifier].find(Boolean);

  // Prioritize a stable fingerprint over platform-specific identifiers.
  // This is more resilient to device restores or OS re-indexing.
  if (fileName && (fileSize || fileSize === 0) && timestamp > 0) {
    return `fp:${String(fileName)}:${String(fileSize || 0)}:${String(timestamp)}`;
  }

  // Fallback to platform-specific ID if a stable fingerprint cannot be generated.
  if (explicitId) {
    return `id:${String(explicitId)}`;
  }

  return `fallback:${String(timestamp)}:${String(fileSize || 0)}`;
};
