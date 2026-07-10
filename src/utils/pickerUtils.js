import * as ImagePicker from "expo-image-picker";

export const UPLOAD_CATEGORIES = {
  IMAGES: "images",
  VIDEOS: "videos",
  FILES: "files",
};

export const uploadCategoryAliases = {
  image: UPLOAD_CATEGORIES.IMAGES,
  images: UPLOAD_CATEGORIES.IMAGES,
  photo: UPLOAD_CATEGORIES.IMAGES,
  photos: UPLOAD_CATEGORIES.IMAGES,
  video: UPLOAD_CATEGORIES.VIDEOS,
  videos: UPLOAD_CATEGORIES.VIDEOS,
  file: UPLOAD_CATEGORIES.FILES,
  files: UPLOAD_CATEGORIES.FILES,
};

export const allowedImageExtensions = ["jpg", "jpeg", "png", "webp", "heic", "heif", "gif"];
export const allowedVideoExtensions = ["mp4", "mov", "m4v", "avi", "mkv", "webm", "3gp"];
export const allowedFileExtensions = [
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
];

export const filePickerMimeTypes = [
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "text/plain",
  "text/csv",
  "application/rtf",
  "application/zip",
  "application/x-zip-compressed",
  "application/vnd.rar",
  "application/x-7z-compressed",
];

const allowedFileMimeTypes = new Set(filePickerMimeTypes);

export const normalizeUploadCategory = (category = UPLOAD_CATEGORIES.IMAGES) =>
  uploadCategoryAliases[String(category || "").toLowerCase()] || UPLOAD_CATEGORIES.IMAGES;

export const getUploadFileExtension = (value = "") => {
  const match = String(value || "").split("?")[0].toLowerCase().match(/\.([^.\\/]+)$/);
  return match ? match[1] : "";
};

export const getPickerMediaTypes = (category) => {
  const normalized = normalizeUploadCategory(category);

  if (normalized === UPLOAD_CATEGORIES.VIDEOS) {
    return ImagePicker.MediaTypeOptions?.Videos || ["videos"];
  }

  return ImagePicker.MediaTypeOptions?.Images || ["images"];
};

export const isAllowedUploadAsset = (asset, category) => {
  const normalized = normalizeUploadCategory(category);
  const mimeType = String(asset?.mimeType || asset?.type || "").toLowerCase();
  const extension = getUploadFileExtension(asset?.name || asset?.fileName || asset?.uri);

  if (normalized === UPLOAD_CATEGORIES.IMAGES) {
    return mimeType.startsWith("image/") || allowedImageExtensions.includes(extension);
  }

  if (normalized === UPLOAD_CATEGORIES.VIDEOS) {
    return mimeType.startsWith("video/") || allowedVideoExtensions.includes(extension);
  }

  if (normalized === UPLOAD_CATEGORIES.FILES) {
    const isMedia = mimeType.startsWith("image/") || mimeType.startsWith("video/");
    return !isMedia && (allowedFileMimeTypes.has(mimeType) || allowedFileExtensions.includes(extension));
  }

  return false;
};

export const normalizePickerAssets = (assets = [], category) => {
  const normalizedCategory = normalizeUploadCategory(category);

  return assets
    .filter((asset) => isAllowedUploadAsset(asset, normalizedCategory))
    .map((asset, index) => {
      const extension = getUploadFileExtension(asset.name || asset.fileName || asset.uri);
      const fallbackExtension =
        normalizedCategory === UPLOAD_CATEGORIES.VIDEOS
          ? "mp4"
          : normalizedCategory === UPLOAD_CATEGORIES.IMAGES
          ? "jpg"
          : "bin";
      const name =
        asset.name ||
        asset.fileName ||
        `${normalizedCategory}-${Date.now()}-${index + 1}.${extension || fallbackExtension}`;

      return {
        uri: asset.uri,
        name,
        fileName: name,
        type:
          asset.mimeType ||
          asset.type ||
          (normalizedCategory === UPLOAD_CATEGORIES.VIDEOS
            ? "video/mp4"
            : normalizedCategory === UPLOAD_CATEGORIES.IMAGES
            ? "image/jpeg"
            : "application/octet-stream"),
        duration: asset.duration ? asset.duration / 1000 : undefined,
        size: asset.fileSize || asset.size || 0,
        category: normalizedCategory,
      };
    });
};
