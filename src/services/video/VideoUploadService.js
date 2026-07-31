import { ENDPOINTS } from "../../config/endpoints";
import { apiRequest } from "../api";
import { Sha256, sha256Bytes } from "../../utils/sha256";
import { prepareMediaForUpload } from "../../utils/mediaPreparation";
import {
  CHUNK_SIZE_NORMAL,
  createFileChunk,
  getUploadSpeed,
  shouldEmitProgress,
} from "../upload/chunkUploadUtils";

const LARGE_VIDEO_LIMIT = 200 * 1024 * 1024;
const VIDEO_CHUNK_SIZE = CHUNK_SIZE_NORMAL;

const isFormDataTarget = (target) => typeof FormData !== "undefined" && target instanceof FormData;

const appendUploadField = (target, key, value) => {
  if (value === undefined || value === null || value === "") {
    return;
  }

  if (isFormDataTarget(target)) {
    target.append(key, String(value));
  } else {
    target[key] = value;
  }
};

const normalizeUploadCategory = (category, fileType = "") => {
  const normalized = String(category || "").toLowerCase();
  if (normalized === "photo" || normalized === "image") return "images";
  if (normalized === "video") return "videos";
  if (normalized === "file" || normalized === "document") return "files";
  if (normalized) return normalized;
  if (String(fileType || "").startsWith("video/")) return "videos";
  if (String(fileType || "").startsWith("image/")) return "images";
  return "files";
};

const isLargeVideoUpload = (payload) =>
  normalizeUploadCategory(payload?.category, payload?.file?.type) === "videos" &&
  String(payload?.file?.type || "").startsWith("video/") &&
  Number(payload?.file?.size || 0) > LARGE_VIDEO_LIMIT;

const appendOptionalUploadFields = (target, payload) => {
  appendUploadField(target, "child_id", payload.child_id);
  appendUploadField(target, "device_id", payload.device_id);
  appendUploadField(target, "subfolder", payload.subfolder);
  appendUploadField(target, "category", normalizeUploadCategory(payload.category, payload.file?.type));
  appendUploadField(target, "duration", payload.duration ?? payload.file?.duration);
};

const getUploadId = (response) =>
  response?.upload_id || response?.uploadId || response?.id || null;

const getCompletedMedia = (response) =>
  response?.media || response?.item || response?.data || response;

const delay = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const isCancelledUpload = (error) =>
  error?.name === "AbortError" ||
  String(error?.message || "").toLowerCase().includes("cancel");

const isChecksumMismatch = (message) =>
  message.includes("checksum") && (message.includes("mismatch") || message.includes("invalid"));

const isValidationFailure = (status, message) =>
  [400, 422].includes(status) || message.includes("validation");

const isRetryableFirstRequestError = (error) => {
  if (isCancelledUpload(error)) return false;

  const status = Number(error?.status);
  const message = String(error?.message || error?.data?.message || error?.data?.detail || "").toLowerCase();

  if ([401, 403, 404, 422].includes(status)) return false;
  if (isChecksumMismatch(message) || isValidationFailure(status, message)) return false;

  if ([408, 425, 429, 500, 502, 503, 504].includes(status)) return true;
  if (
    message.includes("network request failed") ||
    message.includes("unable to reach") ||
    message.includes("offline") ||
    message.includes("timed out") ||
    message.includes("timeout") ||
    message.includes("server unavailable") ||
    error instanceof TypeError
  ) {
    return true;
  }

  return false;
};

const runFirstUploadRequestWithRetry = async (request, options, context = {}) => {
  const retryDelays = [1000, 2000];
  let attempt = 0;

  while (attempt <= retryDelays.length) {
    try {
      return await request(attempt + 1);
    } catch (error) {
      if (options.signal?.aborted || !isRetryableFirstRequestError(error) || attempt >= retryDelays.length) {
        throw error;
      }

      const waitMs = retryDelays[attempt];
      attempt += 1;

      options.onProgress?.({
        ...context,
        phase: "retrying",
        retryAttempt: attempt,
        retryDelayMs: waitMs,
        uploadSpeedBps: 0,
      });

      if (__DEV__) {
        console.warn("[VideoUploadService] retrying first upload request", {
          phase: context.phase || "first_request",
          attempt,
          waitMs,
          error: error?.message || String(error),
        });
      }

      await delay(waitMs);
    }
  }

  throw new Error("Upload failed before it could start.");
};

const prepareUploadPayload = async (payload) => {
  if (!payload || !payload.file || !payload.file.uri) {
    throw new Error("Upload payload is missing a valid file.");
  }

  const normalizedFile = payload.file.preparedForUpload
    ? payload.file
    : await prepareMediaForUpload(payload.file, {
        category: payload.category,
        computeSha256: false,
      });

  if (!normalizedFile || !normalizedFile.uri) {
    throw new Error("Unable to normalize file URI for upload.");
  }

  return {
    ...payload,
    file: normalizedFile,
  };
};

const getChunkUploadStatus = async (uploadId, token, signal) => {
  try {
    return await apiRequest(ENDPOINTS.media.uploadStatus(uploadId), {
      method: "GET",
      token,
      signal,
    });
  } catch (error) {
    if (error?.status === 404) {
      return null;
    }

    throw error;
  }
};

const uploadChunkedVideo = async (payload, token, options = {}) => {
  const fileSize = Number(payload.file.size || 0);

  if (!fileSize) {
    throw new Error("Unable to read video size. Choose the video again and retry.");
  }

  const fallbackChunkSize = options.chunkSize || VIDEO_CHUNK_SIZE;
  const initBody = {
    filename: payload.file.name,
    file_size: fileSize,
    total_chunks: Math.ceil(fileSize / fallbackChunkSize),
    chunk_size: fallbackChunkSize,
    content_type: payload.file.type || "video/mp4",
  };

  appendOptionalUploadFields(initBody, payload);

  options.onProgress?.({
    mode: "chunked",
    phase: "creating_session",
    progress: 0,
    uploadedChunks: 0,
    totalChunks: initBody.total_chunks,
    uploadedBytes: 0,
    totalBytes: fileSize,
    uploadSpeedBps: 0,
  });

  const preparingStartedAt = Date.now();
  let uploadId = payload.upload_id || null;
  let initResponse = null;

  if (uploadId) {
    try {
      initResponse = await getChunkUploadStatus(uploadId, token, options.signal);
    } catch (error) {
      if (error?.status !== 404) {
        throw error;
      }
      initResponse = null;
    }
  }

  if (!initResponse) {
    initResponse = await runFirstUploadRequestWithRetry(
      () =>
        apiRequest(ENDPOINTS.media.initUpload, {
          method: "POST",
          token,
          body: initBody,
          signal: options.signal,
          headers: {
            "Content-Type": "application/json",
          },
        }),
      options,
      {
        mode: "chunked",
        phase: "creating_session",
        progress: 0,
        uploadedChunks: 0,
        totalChunks: initBody.total_chunks,
        uploadedBytes: 0,
        totalBytes: fileSize,
      }
    );
  }

  uploadId = uploadId || getUploadId(initResponse);

  if (!uploadId) {
    throw new Error("The server did not return an upload id for this video.");
  }

  const effectiveChunkSize = Number(initResponse?.chunk_size_bytes || fallbackChunkSize) || fallbackChunkSize;
  const totalChunks = Math.max(1, Number(initResponse?.total_chunks || Math.ceil(fileSize / effectiveChunkSize)) || 1);

  if (__DEV__) {
    console.log("[VideoUploadService] upload session created", {
      uploadId,
      fileName: payload.file.name,
      fileSize,
      totalChunks,
      preparingMs: Date.now() - preparingStartedAt,
    });
  }

  options.onUploadStart?.({ uploadId, mode: "chunked", totalChunks });

  const finalChecksum = new Sha256();
  let uploadedBytes = 0;
  let completedChunks = 0;
  let chunkIndex = 0;
  let lastTickAt = Date.now();
  let lastSpeedBytes = 0;
  let lastEmittedAt = 0;
  let lastEmittedBytes = 0;

  options.onProgress?.({
    mode: "chunked",
    phase: "preparing_video",
    uploadId,
    progress: 0,
    uploadedChunks: 0,
    totalChunks,
    uploadedBytes: 0,
    totalBytes: fileSize,
    uploadSpeedBps: 0,
  });

  const uploadingStartedAt = Date.now();

  const statusOnStart = await getChunkUploadStatus(uploadId, token, options.signal);
  if (statusOnStart?.received_chunks) {
    completedChunks = Math.min(totalChunks, Number(statusOnStart.received_chunks || 0));
    uploadedBytes = Math.min(fileSize, completedChunks * effectiveChunkSize);
    chunkIndex = completedChunks;

    options.onProgress?.({
      mode: "chunked",
      phase: "resuming",
      uploadId,
      progress: fileSize > 0 ? uploadedBytes / fileSize : 0,
      uploadedChunks: completedChunks,
      totalChunks,
      uploadedBytes,
      totalBytes: fileSize,
      uploadSpeedBps: 0,
    });
  }

    const retryChunkCount = Number(options?.chunkRetryCount ?? 4);
    const baseDelayMs = Number(options?.chunkRetryBaseDelayMs ?? 1000);
    const maxDelayMs = Number(options?.chunkRetryMaxDelayMs ?? 30000);

    const jitter = (ms) => {
      const j = Math.floor(Math.random() * 0.25 * ms);
      return ms + j;
    };

    const shouldRetryError = (error) => {
      const msg = String(error?.message || "").toLowerCase();
      if (error?.name === "AbortError") return false;
      if (msg.includes("unauthorized") || error?.status === 401 || error?.status === 403) return false;
      if (isChecksumMismatch(msg) || isValidationFailure(Number(error?.status), msg)) return false;
      if (error?.status && [400, 404, 409, 422].includes(error.status)) return false;
      return true;
    };

    while (chunkIndex < totalChunks && uploadedBytes < fileSize) {
      if (options.signal?.aborted) {
        const abortError = new Error("Upload cancelled");
        abortError.name = "AbortError";
        throw abortError;
      }

      const serverStatus = await getChunkUploadStatus(uploadId, token, options.signal);
      const serverReceivedChunks = Number(serverStatus?.received_chunks || 0);
      if (serverReceivedChunks > chunkIndex) {
        const resumedChunks = Math.min(totalChunks, serverReceivedChunks);
        completedChunks = resumedChunks;
        uploadedBytes = Math.min(fileSize, completedChunks * effectiveChunkSize);
        chunkIndex = resumedChunks;
        options.onProgress?.({
          mode: "chunked",
          phase: "resuming",
          uploadId,
          progress: fileSize > 0 ? uploadedBytes / fileSize : 0,
          uploadedChunks: completedChunks,
          totalChunks,
          uploadedBytes,
          totalBytes: fileSize,
          uploadSpeedBps: 0,
        });
        continue;
      }

      const position = chunkIndex * effectiveChunkSize;
      const length = Math.min(effectiveChunkSize, fileSize - position);
      const end = position + length;
      const chunkBlob = await createFileChunk(payload.file.uri, position, end, payload.file.type || "video/mp4");
      const chunkBytes = new Uint8Array(await chunkBlob.arrayBuffer());
      const checksum = sha256Bytes(chunkBytes);
      finalChecksum.update(chunkBytes);
      const formData = new FormData();

      formData.append("chunk_index", String(chunkIndex));
      formData.append("checksum", checksum);
      formData.append("start", String(position));
      formData.append("end", String(end - 1));
      formData.append("file_size", String(fileSize));
      formData.append("file", chunkBlob, `${payload.file.name}.part${chunkIndex}`);

      let lastError;
      let attempt = 0;
      while (attempt < retryChunkCount) {
        try {
          await apiRequest(ENDPOINTS.media.uploadChunk(uploadId), {
            method: "PUT",
            token,
            body: formData,
            headers: {
              "Content-Range": `bytes ${position}-${end - 1}/${fileSize}`,
            },
            signal: options.signal,
          });
          lastError = null;
          break;
        } catch (error) {
          lastError = error;
          attempt += 1;

          if (options.signal?.aborted) {
            throw lastError;
          }

          if (!shouldRetryError(lastError) || attempt >= retryChunkCount) {
            throw lastError;
          }

          const backoffMs = Math.min(maxDelayMs, baseDelayMs * 2 ** Math.max(0, attempt - 1));
          const waitMs = jitter(backoffMs);
          options.onProgress?.({
            mode: "chunked",
            phase: "retrying",
            uploadId,
            progress: fileSize > 0 ? uploadedBytes / fileSize : 0,
            uploadedChunks: completedChunks,
            totalChunks,
            uploadedBytes,
            totalBytes: fileSize,
            uploadSpeedBps: 0,
          });
          if (__DEV__) {
            console.warn(`[VideoUploadService] chunk retry`, {
              uploadId,
              chunkIndex,
              attempt,
              waitMs,
              error: lastError?.message || String(lastError),
            });
          }
          await delay(waitMs);

          // Before the next attempt, re-check server status so we don't re-upload a chunk
          // that was actually accepted while we were offline/retrying.
          const serverStatusAfter = await getChunkUploadStatus(uploadId, token, options.signal);
          const serverReceivedChunksAfter = Number(serverStatusAfter?.received_chunks || 0);
          if (serverReceivedChunksAfter > chunkIndex) {
            const resumedChunks = Math.min(totalChunks, serverReceivedChunksAfter);
            completedChunks = resumedChunks;
            uploadedBytes = Math.min(fileSize, completedChunks * effectiveChunkSize);
            chunkIndex = resumedChunks;
            options.onProgress?.({
              mode: "chunked",
              phase: "resuming",
              uploadId,
              progress: fileSize > 0 ? uploadedBytes / fileSize : 0,
              uploadedChunks: completedChunks,
              totalChunks,
              uploadedBytes,
              totalBytes: fileSize,
              uploadSpeedBps: 0,
            });
            break;
          }
        }
      }

      if (lastError) {
        throw lastError;
      }

      if (chunkIndex >= totalChunks) {
        break;
      }

      uploadedBytes = end;
      completedChunks += 1;
      const now = Date.now();
      const speed = getUploadSpeed({
        bytesReceived: uploadedBytes,
        lastBytesReceived: lastSpeedBytes,
        now,
        lastTickAt,
      });
      const progressGate = shouldEmitProgress({
        bytesReceived: uploadedBytes,
        lastBytesReceived: lastEmittedBytes,
        lastEmittedAt,
        totalBytes: fileSize,
      });

      if (progressGate.shouldEmit) {
        options.onProgress?.({
          mode: "chunked",
          phase: "uploading",
          uploadId,
          progress: uploadedBytes / fileSize,
          uploadedChunks: completedChunks,
          totalChunks,
          uploadedBytes,
          totalBytes: fileSize,
          uploadSpeedBps: speed,
        });
        lastEmittedAt = progressGate.now;
        lastEmittedBytes = uploadedBytes;
      }

      lastTickAt = now;
      lastSpeedBytes = uploadedBytes;
      chunkIndex += 1;
    }

  const completed = await apiRequest(ENDPOINTS.media.completeUpload(uploadId), {
    method: "POST",
    token,
    body: {
      final_checksum: finalChecksum.digest(),
    },
    signal: options.signal,
  });

  if (__DEV__) {
    console.log("[VideoUploadService] chunked upload completed", {
      uploadId,
      totalChunks,
      uploadingMs: Date.now() - uploadingStartedAt,
    });
  }

  options.onProgress?.({
    mode: "chunked",
    phase: "finalizing",
    uploadId,
    progress: 1,
    uploadedChunks: totalChunks,
    totalChunks,
    uploadedBytes: fileSize,
    totalBytes: fileSize,
  });

  return getCompletedMedia(completed);
};

export const VideoUploadService = {
  shouldUseChunkedUpload: isLargeVideoUpload,

  async uploadMedia(payload, token, options = {}) {
    options.onProgress?.({
      mode: "standard",
      phase: "checking_file",
      progress: 0,
      uploadedBytes: 0,
      totalBytes: Number(payload?.file?.size || payload?.file?.fileSize || 0),
      uploadSpeedBps: 0,
    });

    const normalizedPayload = await prepareUploadPayload(payload);

    options.onProgress?.({
      mode: "standard",
      phase: "metadata_ready",
      progress: 0,
      uploadedBytes: 0,
      totalBytes: Number(normalizedPayload.file?.size || 0),
      uploadSpeedBps: 0,
    });

    if (isLargeVideoUpload(normalizedPayload)) {
      return uploadChunkedVideo(normalizedPayload, token, options);
    }

    options.onProgress?.({
      mode: "standard",
      phase: "preparing_video",
      progress: 0,
      uploadedBytes: 0,
      totalBytes: Number(normalizedPayload.file?.size || 0),
      uploadSpeedBps: 0,
    });

    const formData = new FormData();

    appendOptionalUploadFields(formData, normalizedPayload);

    if (typeof normalizedPayload.latitude === "number") {
      formData.append("latitude", String(normalizedPayload.latitude));
    }

    if (typeof normalizedPayload.longitude === "number") {
      formData.append("longitude", String(normalizedPayload.longitude));
    }

    if (typeof normalizedPayload.location_accuracy === "number") {
      formData.append("location_accuracy", String(normalizedPayload.location_accuracy));
    }

    if (normalizedPayload.location_source) {
      formData.append("location_source", normalizedPayload.location_source);
    }

    formData.append("file", {
      uri: normalizedPayload.file.uri,
      name: normalizedPayload.file.name,
      type: normalizedPayload.file.type,
    });

    options.onProgress?.({
      mode: "standard",
      phase: "uploading",
      progress: 0,
      uploadedBytes: 0,
      totalBytes: Number(normalizedPayload.file?.size || 0),
      uploadSpeedBps: 0,
    });

    const uploadStartedAt = Date.now();
    const response = await runFirstUploadRequestWithRetry(
      () =>
        apiRequest(ENDPOINTS.media.upload, {
          method: "POST",
          token,
          body: formData,
          signal: options.signal,
        }),
      options,
      {
        mode: "standard",
        phase: "uploading",
        progress: 0,
        uploadedBytes: 0,
        totalBytes: Number(normalizedPayload.file?.size || 0),
      }
    );

    if (__DEV__) {
      console.log("[VideoUploadService] standard upload completed", {
        fileName: normalizedPayload.file.name,
        fileSize: normalizedPayload.file.size,
        uploadingMs: Date.now() - uploadStartedAt,
      });
    }

    options.onProgress?.({
      mode: "standard",
      phase: "finalizing",
      progress: 1,
      uploadedBytes: Number(normalizedPayload.file?.size || 0),
      totalBytes: Number(normalizedPayload.file?.size || 0),
      uploadSpeedBps: 0,
    });

    return response;
  },
};
