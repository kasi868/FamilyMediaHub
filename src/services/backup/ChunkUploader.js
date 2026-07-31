import { ENDPOINTS } from "../../config/endpoints";
import { apiRequest } from "../api";
import { createBackupLogger } from "../../utils/backupLogger";
import {
  CHUNK_SIZE_NORMAL,
  createFileChunk,
  getAdaptiveChunkSize,
  getUploadSpeed,
  shouldEmitProgress,
} from "../upload/chunkUploadUtils";

const logger = createBackupLogger("ChunkUploader");

export const DEFAULT_CHUNK_SIZE = CHUNK_SIZE_NORMAL;

const getBytesReceived = (response) =>
  Number(response?.bytes_received || response?.bytesReceived || response?.uploaded_bytes || response?.uploadedBytes || 0);

const getExtension = (value = "") => {
  const match = String(value || "").split("?")[0].match(/\.([^.\/\\]+)$/);
  return match?.[1]?.toLowerCase() || "";
};

const isAbortError = (error) =>
  error?.name === "AbortError" ||
  String(error?.message || "").toLowerCase() === "aborted" ||
  String(error?.message || "").toLowerCase().includes("abort");

const getUploadContext = (item, uploadId, extra = {}) => ({
  uploadId,
  queueId: item?.id || null,
  filename: item?.file_name || item?.fileName || item?.name || null,
  originalFilename: item?.original_file_name || item?.originalFileName || item?.file_name || null,
  uri: item?.local_uri || item?.localUri || item?.uri || null,
  mime: item?.content_type || item?.mimeType || item?.type || null,
  extension: item?.extension || getExtension(item?.file_name || item?.local_uri || ""),
  sha256: item?.sha256_hash || item?.sha256Hash || null,
  fileSize: Number(item?.file_size || item?.fileSize || item?.size || 0) || null,
  ...extra,
});

export class ChunkUploader {
  constructor({ chunkSize = DEFAULT_CHUNK_SIZE } = {}) {
    this.chunkSize = chunkSize;
  }

  async uploadKnownSize({ item, uploadId, token, startAt = 0, signal, onProgress }) {
    const fileSize = Number(item.file_size || 0);
    let bytesReceived = Number(startAt || item.bytes_received || 0);
    let chunkSize = this.chunkSize;
    let lastTickAt = Date.now();
    let lastBytes = bytesReceived;
    let lastEmittedAt = 0;
    let lastEmittedBytes = bytesReceived;
    const chunkCount = Math.ceil(fileSize / Math.max(1, chunkSize));

    while (bytesReceived < fileSize) {
      if (signal?.aborted) {
        const error = new Error("Upload canceled");
        error.name = "AbortError";
        throw error;
      }

      const length = Math.min(chunkSize, fileSize - bytesReceived);
      const start = bytesReceived;
      const end = start + length - 1;
      const chunkIndex = Math.floor(start / Math.max(1, chunkSize));
      const chunkBlob = await createFileChunk(
        item.local_uri,
        start,
        start + length,
        item.content_type || "application/octet-stream"
      );
      const backupLogContext = getUploadContext(item, uploadId, {
        chunkIndex,
        chunkCount,
        httpMethod: "PUT",
        endpoint: ENDPOINTS.backup.upload(uploadId),
        requestBody: {
          byteStart: start,
          byteEnd: end,
          chunkBytes: length,
          contentRange: `bytes ${start}-${end}/${fileSize}`,
          contentType: item.content_type || "application/octet-stream",
          checksum: null,
          authorizationPresent: Boolean(token),
        },
      });

      logger.backup("BACKUP_CHUNK_UPLOAD_START", backupLogContext);

      let response;
      try {
        response = await apiRequest(ENDPOINTS.backup.upload(uploadId), {
          method: "PUT",
          token,
          rawBody: chunkBlob,
          headers: {
            "Content-Type": item.content_type || "application/octet-stream",
            "Content-Range": `bytes ${start}-${end}/${fileSize}`,
          },
          signal,
          backupLogContext,
        });
        logger.backup("BACKUP_CHUNK_UPLOAD_SUCCESS", {
          ...backupLogContext,
          responseBody: response,
          statusCode: 200,
        });
      } catch (error) {
        if (isAbortError(error) || signal?.aborted) {
          throw error;
        }

        logger.backupError("BACKUP_CHUNK_UPLOAD_FAILED", {
          ...backupLogContext,
          responseBody: error?.data || error?.message,
          statusCode: error?.status || null,
          stackTrace: error?.stack,
        });
        throw error;
      }

      bytesReceived = getBytesReceived(response) || start + length;
      const now = Date.now();
      const speed = getUploadSpeed({
        bytesReceived,
        lastBytesReceived: lastBytes,
        now,
        lastTickAt,
      });
      const progressGate = shouldEmitProgress({
        bytesReceived,
        lastBytesReceived: lastEmittedBytes,
        lastEmittedAt,
        totalBytes: fileSize,
      });

      lastTickAt = now;
      lastBytes = bytesReceived;
      chunkSize = getAdaptiveChunkSize(speed);

      if (progressGate.shouldEmit) {
        lastEmittedAt = progressGate.now;
        lastEmittedBytes = bytesReceived;
        onProgress?.({
          phase: "uploading",
          bytesReceived,
          totalBytes: fileSize,
          progress: fileSize ? bytesReceived / fileSize : 0,
          uploadSpeedBps: speed,
          chunkSize,
        });
      }
    }

    // Ensure final progress is always emitted
    onProgress?.({
      phase: "uploading",
      bytesReceived: fileSize,
      totalBytes: fileSize,
      progress: 1,
      uploadSpeedBps: 0,
    });
    return { bytesReceived };
  }

  async uploadUnknownSize({ item, uploadId, token, signal, onProgress }) {
    throw new Error(
      "Backup upload of unknown size is not supported by the current backend contract. Ensure file_size is known before uploading."
    );
  }
}
