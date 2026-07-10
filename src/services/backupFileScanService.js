import AsyncStorage from "@react-native-async-storage/async-storage";
import * as FileSystem from "expo-file-system/legacy";
import { Platform } from "react-native";
import { SUPPORTED_FILE_EXTENSIONS } from "../utils/mediaConstants";

const FILE_BACKUP_DIRECTORIES_KEY = "@family-media-hub/backup-file-directory-uris";
const LEGACY_FILE_BACKUP_DIRECTORY_KEY = "@family-media-hub/backup-file-directory-uri";
const MAX_FILE_SCAN_COUNT = 5000;

const MIME_BY_EXTENSION = {
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  txt: "text/plain",
  csv: "text/csv",
  rtf: "application/rtf",
  zip: "application/zip",
  rar: "application/vnd.rar",
  "7z": "application/x-7z-compressed",
};

const getExtension = (value = "") => {
  const clean = String(value || "").split("?")[0].split("#")[0].toLowerCase();
  const match = clean.match(/\.([^.\/\\]+)$/);
  return match ? match[1] : "";
};

const getNameFromUri = (uri = "") => {
  const decoded = decodeURIComponent(String(uri || ""));
  const withoutQuery = decoded.split("?")[0].split("#")[0];
  const parts = withoutQuery.split(/[/:]/).filter(Boolean);
  return parts[parts.length - 1] || `file-${Date.now()}`;
};

const getFolderLabel = (uri = "") => {
  const name = getNameFromUri(uri);
  return name.replace(/^tree\/primary/i, "Internal storage") || "Selected folder";
};

const isSupportedFileUri = (uri = "") => SUPPORTED_FILE_EXTENSIONS.has(getExtension(getNameFromUri(uri)));

const normalizeTimestamp = (value) => {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) {
    return null;
  }

  return new Date(numeric).toISOString();
};

const canReadAsDirectory = async (uri) => {
  try {
    await FileSystem.StorageAccessFramework.readDirectoryAsync(uri);
    return true;
  } catch {
    return false;
  }
};

const uniqueFolders = (folders = []) => {
  const seen = new Set();
  return folders.filter((folder) => {
    const uri = typeof folder === "string" ? folder : folder?.uri;
    if (!uri || seen.has(uri)) {
      return false;
    }
    seen.add(uri);
    return true;
  });
};

const toBackupAsset = (uri, info, index) => {
  const name = getNameFromUri(uri);
  const extension = getExtension(name);
  const size = Number(info?.size || 0);
  const modifiedAt = normalizeTimestamp(info?.modificationTime);
  const backupDiscoveredAt = new Date().toISOString();
  const backupMetadata = {
    filename: name,
    media_type: "file",
    mime_type: MIME_BY_EXTENSION[extension] || "application/octet-stream",
    file_size: size,
    captured_at: modifiedAt || backupDiscoveredAt,
    modified_at: modifiedAt,
    backup_discovered_at: backupDiscoveredAt,
    backup_date: backupDiscoveredAt,
    display_date: modifiedAt || backupDiscoveredAt,
    date_source: modifiedAt ? "modified_at" : "backup_discovered_at",
    location: null,
    latitude: null,
    longitude: null,
    exif: null,
  };

  return {
    id: `saf-file-${Date.now()}-${index}`,
    uri,
    localUri: uri,
    local_uri: uri,
    name,
    fileName: name,
    originalFileName: name,
    original_file_name: name,
    mimeType: MIME_BY_EXTENSION[extension] || "application/octet-stream",
    content_type: MIME_BY_EXTENSION[extension] || "application/octet-stream",
    type: MIME_BY_EXTENSION[extension] || "application/octet-stream",
    size,
    fileSize: size,
    file_size: size,
    category: "files",
    mediaType: "file",
    kind: "file",
    dedup_key: `saf:${uri}:${size}:${info?.modificationTime || 0}`,
    dedupKey: `saf:${uri}:${size}:${info?.modificationTime || 0}`,
    modificationTime: info?.modificationTime,
    captured_at: backupMetadata.captured_at,
    modified_at: backupMetadata.modified_at,
    backup_discovered_at: backupMetadata.backup_discovered_at,
    date_source: backupMetadata.date_source,
    backup_metadata: backupMetadata,
  };
};

const scanSafDirectory = async (directoryUri, options = {}) => {
  const queue = [directoryUri];
    const assets = [];
  const skipped = [];

  while (queue.length && assets.length < MAX_FILE_SCAN_COUNT) {
    const currentDirectory = queue.shift();
    let children = [];

    try {
      children = await FileSystem.StorageAccessFramework.readDirectoryAsync(currentDirectory);
    } catch (error) {
      skipped.push({ uri: currentDirectory, reason: error?.message || "Unable to read directory" });
      continue;
    }

    for (const childUri of children) {
      if (assets.length >= MAX_FILE_SCAN_COUNT) {
        break;
      }

      try {
        const info = await FileSystem.getInfoAsync(childUri, { size: true });

        if (info?.isDirectory) {
          queue.push(childUri);
          continue;
        }

        if (!isSupportedFileUri(childUri)) {
          if (await canReadAsDirectory(childUri)) {
            queue.push(childUri);
          }
          continue;
        }

        const size = Number(info?.size || 0);
        if (size <= 0) {
          skipped.push({ uri: childUri, reason: "Missing file size" });
          continue;
        }

        assets.push(toBackupAsset(childUri, info, options.startIndex + assets.length));
      } catch (error) {
        skipped.push({ uri: childUri, reason: error?.message || "Unable to inspect file" });
      }
    }
  }

  return {
    assets,
    skipped,
    truncated: assets.length >= MAX_FILE_SCAN_COUNT,
    directoryUri,
  };
};

const readStoredFolders = async () => {
  const raw = await AsyncStorage.getItem(FILE_BACKUP_DIRECTORIES_KEY);
  const parsed = raw ? JSON.parse(raw) : [];
  const folders = Array.isArray(parsed) ? parsed : [];
  const legacyUri = await AsyncStorage.getItem(LEGACY_FILE_BACKUP_DIRECTORY_KEY);
  const withLegacy = legacyUri ? [...folders, { uri: legacyUri, label: getFolderLabel(legacyUri) }] : folders;
  const unique = uniqueFolders(
    withLegacy.map((folder) =>
      typeof folder === "string"
        ? { uri: folder, label: getFolderLabel(folder) }
        : { uri: folder.uri, label: folder.label || getFolderLabel(folder.uri) }
    )
  );

  if (legacyUri || unique.length !== folders.length) {
    await AsyncStorage.setItem(FILE_BACKUP_DIRECTORIES_KEY, JSON.stringify(unique));
    await AsyncStorage.removeItem(LEGACY_FILE_BACKUP_DIRECTORY_KEY);
  }

  return unique;
};

const writeStoredFolders = async (folders = []) => {
  const unique = uniqueFolders(folders);
  await AsyncStorage.setItem(FILE_BACKUP_DIRECTORIES_KEY, JSON.stringify(unique));
  return unique;
};

const canUseDirectoryBackup = () =>
  Platform.OS === "android" &&
  FileSystem.StorageAccessFramework?.requestDirectoryPermissionsAsync &&
  FileSystem.StorageAccessFramework?.readDirectoryAsync;

export const backupFileScanService = {
  getDirectories: readStoredFolders,

  clearDirectories: async () => AsyncStorage.removeItem(FILE_BACKUP_DIRECTORIES_KEY),

  addDirectory: async () => {
    if (!canUseDirectoryBackup()) {
      return { granted: false, reason: "folder backup is only available on Android" };
    }

    const permission = await FileSystem.StorageAccessFramework.requestDirectoryPermissionsAsync();
    if (!permission?.granted || !permission?.directoryUri) {
      return { granted: false, reason: "folder permission was not granted" };
    }

    const folders = await readStoredFolders();
    const nextFolders = await writeStoredFolders([
      ...folders,
      {
        uri: permission.directoryUri,
        label: getFolderLabel(permission.directoryUri),
      },
    ]);

    return {
      granted: true,
      directoryUri: permission.directoryUri,
      folders: nextFolders,
    };
  },

  removeDirectory: async (directoryUri) => {
    const folders = await readStoredFolders();
    return writeStoredFolders(folders.filter((folder) => folder.uri !== directoryUri));
  },

  scanStoredDirectories: async ({ requestIfEmpty = false, requestDirectory = false } = {}) => {
    if (!canUseDirectoryBackup()) {
      return { assets: [], skipped: [], permissionError: false };
    }

    let folders = await readStoredFolders();

    if (requestDirectory || (!folders.length && requestIfEmpty)) {
      const permission = await backupFileScanService.addDirectory();
      if (!permission.granted) {
        return {
          assets: [],
          skipped: [],
          permissionError: true,
          reason: permission.reason || "Choose a folder for file backup",
        };
      }
      folders = permission.folders || [];
    }

    if (!folders.length) {
      return { assets: [], skipped: [], permissionError: true, reason: "No folders selected for file backup" };
    }

    const assets = [];
    const skipped = [];
    const failedFolders = [];

    for (const folder of folders) {
      try {
        const scanResult = await scanSafDirectory(folder.uri, { startIndex: assets.length });
        assets.push(...scanResult.assets);
        skipped.push(...scanResult.skipped);
      } catch (error) {
        failedFolders.push({ uri: folder.uri, reason: error?.message || "Unable to scan folder" });
      }
    }

    return {
      assets,
      skipped,
      failedFolders,
      folders,
      permissionError: failedFolders.length > 0 && failedFolders.length === folders.length,
      reason: failedFolders.length > 0 && failedFolders.length === folders.length
        ? "Unable to scan selected folders. Add the folders again."
        : undefined,
    };
  },
};
