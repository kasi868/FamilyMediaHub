import NetInfo from "@react-native-community/netinfo";
import { AppState } from "react-native";

import { UploadStates } from "./UploadStateMachine";
import UploadPersistenceStore from "./persistence/UploadPersistenceStore";
import PersistentUploadQueue, { createQueueItem } from "./queue/PersistentUploadQueue";
import { VideoUploadService } from "../video/VideoUploadService";
import { normalizeUploadUri, normalizeUploadFile } from "../../utils/fileUtils";
import { mapUploadError } from "./UploadErrorMapper";

const makeDedupeKey = ({ file, category, childId, deviceId }) => {
  const uri = String(file?.uri || "");
  const size = Number(file?.size || 0);
  const name = String(file?.name || file?.fileName || "");
  return `u:${uri}|s:${size}|n:${name}|c:${category}|ch:${childId ?? ""}|d:${deviceId ?? ""}`;
};

export default class UploadCoordinator {
  constructor({
    uploadStateMachine,
    token,
    getToken,
    onUiEvent,
    persistence = new UploadPersistenceStore(),
    queue = new PersistentUploadQueue({ persistence }),
    appStateModule = AppState,
    netInfoModule = NetInfo,
  } = {}) {
    this.uploadStateMachine = uploadStateMachine;
    this.token = token;
    this.getToken = getToken;

    this.persistence = persistence;
    this.queue = queue;

    this.appStateModule = appStateModule;
    this.netInfoModule = netInfoModule;

    this.onUiEvent = onUiEvent;

    this.netInfoUnsubscribe = null;
    this.appStateSub = null;

    this.isInitialized = false;
    this.isRunning = false;
    this.isResuming = false;

    this.activeAbortController = null;
    this.activeDedupeKey = null;

    this.lastOnline = true;

    this._uiListenerAttached = false;
  }

  getState() {
    return this.uploadStateMachine?.getState?.();
  }

  _emit(event) {
    this.onUiEvent?.(event);
  }

  async initialize() {
    if (this.isInitialized) return;
    this.isInitialized = true;

    await this.queue.load();

    // Ensure we don't start parallel uploads.
    const active = this.queue.getActiveItem();
    if (active && active.status === "uploading") {
      // Move to queued; we will resume based on persisted context.
      active.status = "queued";
      await this.persistence.saveQueue?.(this.queue.state);
    }

    this.netInfoUnsubscribe = this.netInfoModule.addEventListener?.((state) => {
      const isConnected = Boolean(state?.isConnected) && Boolean(state?.isInternetReachable !== false);
      this.lastOnline = isConnected;
      if (isConnected) {
        // If something is waiting, resume.
        this.resumeIfNeeded().catch(() => {});
      }
    });

    if (!this.appStateSub) {
      this.appStateSub = this.appStateModule.addEventListener("change", (next) => {
        if (next === "background" || next === "inactive") {
          this._persistRecoveryContext().catch(() => {});
        }
        if (next === "active") {
          this.resumeIfNeeded().catch(() => {});
        }
      });
    }

    // Resume immediately if we have persisted context.
    await this.resumeIfNeeded();
  }

  async enqueueFiles({ files, category, uploadMode, childId, deviceId } = {}) {
    const normalizedFiles = [];
    for (const file of files || []) {
      const normalized = await normalizeUploadFile(file);
      // file.uri may be non-file scheme; normalization handles it.
      const uri = await normalizeUploadUri(normalized.uri, normalized.name);
      normalizedFiles.push({ ...normalized, uri });
    }

    const items = normalizedFiles.map((file) => {
      const dedupeKey = makeDedupeKey({ file, category, childId, deviceId });
      return createQueueItem({
        dedupeKey,
        childId: childId ?? null,
        deviceId: deviceId ?? null,
        mediaType: category,
        category,
        uploadMode: uploadMode || "standard",
        file,
        fileSize: file.size || 0,
        uploadedChunks: 0,
        totalChunks: null,
        progress: 0,
        status: "queued",
      });
    });

    await this.queue.enqueueItems(items);
    return this.queue.getItems();
  }

  async startQueue() {
    if (this.isRunning) return;
    this.isRunning = true;

    try {
      while (await this.queue.hasPending()) {
        const next = await this.queue.getNextRunnable({ preferWaitingNetwork: true });
        if (!next) break;

        if (!this.lastOnline) {
          await this.queue.markWaitingNetwork(next.dedupeKey);
          this.uploadStateMachine?.transition?.(UploadStates.WAITING_FOR_NETWORK);
          this._emit({ type: "status", state: UploadStates.WAITING_FOR_NETWORK });
          break;
        }

        await this._uploadItem(next);
      }
    } finally {
      this.isRunning = false;
    }
  }

  async resumeIfNeeded() {
    if (this.isResuming) return;
    this.isResuming = true;

    try {
      await this.initialize();

      // Persisted active session context can drive resume.
      const recovery = await this.persistence.loadRecoveryContext();
      if (recovery?.activeUploadId && recovery?.activeUploadItemDedupeKey) {
        // If we have an active item, move it to waiting_network if offline else queued.
        const targetKey = recovery.activeUploadItemDedupeKey;
        if (!this.lastOnline) {
          await this.queue.markWaitingNetwork(targetKey);
        }
      }

      // Kick queue.
      await this.startQueue();
    } finally {
      this.isResuming = false;
    }
  }

  async _persistRecoveryContext() {
    const activeItem = this.queue.getActiveItem();
    if (!activeItem) {
      // Still persist active session if we have it.
      if (this.activeDedupeKey) {
        const recovery = {
          activeUploadItemDedupeKey: this.activeDedupeKey,
          activeUploadId: await this.persistence.loadActiveSession?.()?.uploadId,
          lastKnownAt: Date.now(),
        };
        await this.persistence.saveRecoveryContext(recovery);
      }
      return;
    }

    await this.persistence.saveActiveSession({
      uploadId: activeItem.uploadId,
      // uploadId is the critical piece for resume, so ensure it's here.
      dedupeKey: activeItem.dedupeKey,
      updatedAt: Date.now(),
    });

    await this.persistence.saveRecoveryContext({
      uploadStateMachineState: this.uploadStateMachine?.getState?.(),
      activeUploadId: activeItem.uploadId,
      uploadId: activeItem.uploadId, // Explicitly save uploadId for recovery
      activeUploadItemDedupeKey: activeItem.dedupeKey,
      file: activeItem.file,
      fileSize: activeItem.fileSize,
      progress: activeItem.progress,
      uploadedChunks: activeItem.uploadedChunks,
      totalChunks: activeItem.totalChunks,
      uploadMode: activeItem.uploadMode,
      childId: activeItem.childId,
      deviceId: activeItem.deviceId,
      category: activeItem.category,
      mediaType: activeItem.mediaType,
      lastKnownAt: Date.now(),
    });
  }

  async _uploadItem(item) {
    this.activeDedupeKey = item.dedupeKey;

    // Prevent duplicate session creation.
    await this.queue.markUploading(item.dedupeKey);

    let uploadId = item.uploadId;
    let serverUploadId = uploadId;

    // Create abort controller each session.
    if (this.activeAbortController) {
      try {
        this.activeAbortController.abort();
      } catch {}
    }
    this.activeAbortController = new AbortController();

    try {
      const uploadCategory = item.category;

      this.uploadStateMachine?.transition?.(UploadStates.INITIALIZING);
      this._emit({
        type: "status",
        state: UploadStates.INITIALIZING,
        fileName: item.file?.name,
      });

      // Resume: if we have upload_id from persisted context, re-use it.
      const payload = {
        upload_id: item.uploadId || null,
        child_id: item.childId,
        device_id: item.deviceId,
        media_type: uploadCategory,
        category: uploadCategory,
        file: item.file,
      };

      const cleanPayload = Object.fromEntries(
        Object.entries(payload).filter(([_, v]) => v !== undefined && v !== null)
      );

      await VideoUploadService.uploadMedia(cleanPayload, await this._resolveToken(), {
        signal: this.activeAbortController.signal,
        onUploadStart: async ({ uploadId: startedUploadId, mode, totalChunks }) => {
          serverUploadId = startedUploadId || uploadId;
          if (serverUploadId) {
            item.uploadId = serverUploadId;
            // Persist the uploadId back to the queue immediately.
            // This is critical for resuming correctly if the app closes.
            await this.queue.updateItem(item.dedupeKey, { uploadId: serverUploadId });
            // Also persist the recovery context now that we have the ID.
            await this._persistRecoveryContext();
          }
          this.uploadStateMachine?.transition?.(UploadStates.UPLOADING);
          this._emit({
            type: "status",
            state: UploadStates.UPLOADING,
            mode: mode || item.uploadMode,
            totalChunks,
          });
        },
        onProgress: ({ progress, phase, uploadedChunks, totalChunks, uploadedBytes, totalBytes, uploadSpeedBps }) => {
          const p = Math.max(0, Math.min(1, Number(progress) || 0));
          this.queue
            .updateProgress(item.dedupeKey, {
              progress: p,
              uploadedChunks: uploadedChunks ?? item.uploadedChunks,
              totalChunks: totalChunks ?? item.totalChunks,
              fileSize: totalBytes ?? item.fileSize,
            })
            .catch(() => {});

          // Update UI
          if (phase) {
            const phaseLower = String(phase).toLowerCase();
            if (phaseLower === "retrying") {
              this.uploadStateMachine?.transition?.(UploadStates.RETRYING);
            } else if (phaseLower === "resuming") {
              this.uploadStateMachine?.transition?.(UploadStates.RESUMING);
            } else if (phaseLower === "uploading" || phaseLower === "starting") {
              this.uploadStateMachine?.transition?.(UploadStates.UPLOADING);
            }
          }

          this._emit({
            type: "progress",
            dedupeKey: item.dedupeKey,
            progress: p,
            uploadedChunks,
            totalChunks,
            uploadedBytes,
            totalBytes,
            speedBps: uploadSpeedBps,
          });
        },
      });

      this.uploadStateMachine?.transition?.(UploadStates.VERIFYING);
      this.uploadStateMachine?.transition?.(UploadStates.COMPLETING);
      this.uploadStateMachine?.transition?.(UploadStates.COMPLETE);

      await this.queue.markCompleted(item.dedupeKey, {
        uploadId: item.uploadId || serverUploadId,
        progress: 1,
      });
      this._emit({ type: "completed", dedupeKey: item.dedupeKey });
    } catch (error) {
      const mapped = mapUploadError(error);

      if (this.activeAbortController?.signal?.aborted || mapped.title === "Upload cancelled") {
        await this.queue.markCancelled(item.dedupeKey);
        this.uploadStateMachine?.transition?.(UploadStates.CANCELLED);
        this._emit({ type: "cancelled", dedupeKey: item.dedupeKey, mapped });
        return;
      }

      // Offline/network: move to waiting_network and continue other queued items later.
      const isOfflineLike = mapped.title === "No connection";
      if (isOfflineLike) {
        await this.queue.markWaitingNetwork(item.dedupeKey);
        this.uploadStateMachine?.transition?.(UploadStates.WAITING_FOR_NETWORK);
        this._emit({ type: "waiting_network", dedupeKey: item.dedupeKey, mapped });
        return;
      }

      await this.queue.markFailed(item.dedupeKey);
      this.uploadStateMachine?.transition?.(UploadStates.FAILED);
      this._emit({ type: "failed", dedupeKey: item.dedupeKey, mapped });

      // IMPORTANT: do not stop remaining uploads.
    } finally {
      await this._persistRecoveryContext().catch(() => {});
      this.activeDedupeKey = null;
    }
  }

  async _resolveToken() {
    if (this.token) return this.token;
    if (this.getToken) return await this.getToken();
    return null;
  }

  async cancelActive() {
    if (!this.activeDedupeKey) return;
    try {
      this.activeAbortController?.abort();
    } catch {}

    await this.queue.markCancelled(this.activeDedupeKey);
    this.activeDedupeKey = null;
    this.activeAbortController = null;
  }

  teardown() {
    try {
      this.netInfoUnsubscribe?.();
    } catch {}
    try {
      this.appStateSub?.remove?.();
    } catch {}

    this.netInfoUnsubscribe = null;
    this.appStateSub = null;
    this.isInitialized = false;
  }
}
