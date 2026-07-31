import UploadPersistenceStore from "../persistence/UploadPersistenceStore";

const now = () => Date.now();

export function createQueueItem({
  dedupeKey,
  uploadId,
  childId,
  deviceId,
  mediaType,
  category,
  file,
  uploadMode,
  fileSize,
  uploadedChunks,
  totalChunks,
  progress,
  status = "queued",
} = {}) {
  return {
    id: dedupeKey || uploadId || `q-${now()}-${Math.random().toString(16).slice(2)}`,
    dedupeKey,
    uploadId: uploadId || null,
    childId: childId ?? null,
    deviceId: deviceId ?? null,
    mediaType: mediaType || category || null,
    category: category || null,
    uploadMode: uploadMode || "standard",
    file: file || null, // expected: { uri, name, type, size }
    fileSize: Number(fileSize ?? file?.size ?? 0) || 0,
    uploadedChunks: Number(uploadedChunks ?? 0) || 0,
    totalChunks: totalChunks != null ? Number(totalChunks) : null,
    progress: progress != null ? Number(progress) : 0,
    status,
    attempts: 0,
    createdAt: now(),
    updatedAt: now(),
  };
}

export default class PersistentUploadQueue {
  constructor({ persistence = new UploadPersistenceStore() } = {}) {
    this.persistence = persistence;
    this.state = { items: [], updatedAt: null };
  }

  async load() {
    this.state = await this.persistence.loadQueue();
    if (!this.state?.items) this.state = { items: [], updatedAt: null };
    return this.state;
  }

  getItems() {
    return this.state.items;
  }

  getActiveItem() {
    return this.state.items.find((it) => it.status === "uploading") || null;
  }

  async _flush() {
    this.state.updatedAt = now();
    await this.persistence.saveQueue(this.state);
  }

  _dedupeMap() {
    const map = new Map();
    for (const it of this.state.items) {
      if (it?.dedupeKey) map.set(it.dedupeKey, it);
    }
    return map;
  }

  async enqueueItems(items = []) {
    const dedupe = this._dedupeMap();
    let changed = false;

    for (const item of items) {
      if (!item) continue;
      const key = item.dedupeKey || (item.uploadId ? `upload:${item.uploadId}` : null);
      if (key && dedupe.has(key)) {
        // Merge file info if needed.
        const existing = dedupe.get(key);
        existing.file = existing.file || item.file;
        existing.fileSize = existing.fileSize || item.fileSize;
        existing.category = existing.category || item.category;
        existing.mediaType = existing.mediaType || item.mediaType;
        existing.uploadMode = existing.uploadMode || item.uploadMode;
        existing.updatedAt = now();
        changed = true;
        continue;
      }

      const nextItem = {
        ...item,
        dedupeKey: key,
        id: item.id || key || `q-${now()}-${Math.random().toString(16).slice(2)}`,
        createdAt: item.createdAt || now(),
        updatedAt: now(),
        status: item.status || "queued",
        attempts: Number(item.attempts || 0),
      };

      this.state.items.push(nextItem);
      if (key) dedupe.set(key, nextItem);
      changed = true;
    }

    if (changed) await this._flush();
    return this.state.items;
  }

  async markUploading(dedupeKey) {
    let changed = false;
    for (const it of this.state.items) {
      if (it?.dedupeKey === dedupeKey) {
        if (it.status !== "uploading") {
          it.status = "uploading";
          it.updatedAt = now();
          it.attempts = Number(it.attempts || 0) + 1;
          changed = true;
        }
      } else if (it?.status === "uploading") {
        // Prevent multiple uploads in parallel for Phase 4.
        // Move other uploading items to queued.
        it.status = "queued";
        it.updatedAt = now();
        changed = true;
      }
    }

    if (changed) await this._flush();
  }

  async markWaitingNetwork(dedupeKey) {
    let changed = false;
    for (const it of this.state.items) {
      if (it?.dedupeKey === dedupeKey && it.status !== "waiting_network") {
        it.status = "waiting_network";
        it.updatedAt = now();
        changed = true;
      }
    }
    if (changed) await this._flush();
  }

  async updateItem(dedupeKey, patch = {}) {
    let changed = false;
    for (const it of this.state.items) {
      if (it?.dedupeKey === dedupeKey) {
        Object.assign(it, {
          ...patch,
          updatedAt: now(),
        });
        changed = true;
      }
    }
    if (changed) await this._flush();
  }

  async updateProgress(dedupeKey, patch = {}) {
    let changed = false;
    for (const it of this.state.items) {
      if (it?.dedupeKey === dedupeKey) {
        Object.assign(it, {
          progress: patch.progress != null ? Number(patch.progress) : it.progress,
          uploadedChunks: patch.uploadedChunks != null ? Number(patch.uploadedChunks) : it.uploadedChunks,
          totalChunks: patch.totalChunks != null ? Number(patch.totalChunks) : it.totalChunks,
          fileSize: patch.fileSize != null ? Number(patch.fileSize) : it.fileSize,
          updatedAt: now(),
        });
        changed = true;
      }
    }
    if (changed) await this._flush();
  }

  async markCompleted(dedupeKey, { uploadId, progress } = {}) {
    let changed = false;
    this.state.items = this.state.items.map((it) => {
      if (it?.dedupeKey !== dedupeKey) return it;
      changed = true;
      return {
        ...it,
        uploadId: uploadId || it.uploadId,
        progress: progress != null ? Number(progress) : 1,
        status: "completed",
        updatedAt: now(),
      };
    });
    if (changed) await this._flush();
  }

  async markFailed(dedupeKey) {
    let changed = false;
    this.state.items = this.state.items.map((it) => {
      if (it?.dedupeKey !== dedupeKey) return it;
      changed = true;
      return { ...it, status: "failed", updatedAt: now() };
    });
    if (changed) await this._flush();
  }

  async removeCompleted() {
    const before = this.state.items.length;
    this.state.items = this.state.items.filter((it) => it?.status !== "completed");
    if (this.state.items.length !== before) await this._flush();
  }

  async markCancelled(dedupeKey) {
    let changed = false;
    this.state.items = this.state.items.map((it) => {
      if (it?.dedupeKey !== dedupeKey) return it;
      changed = true;
      return { ...it, status: "cancelled", updatedAt: now() };
    });
    if (changed) await this._flush();
  }

  async getNextRunnable({ preferWaitingNetwork = true } = {}) {
    // If something was waiting for network, resume it first.
    if (preferWaitingNetwork) {
      const waiting = this.state.items.find((it) => it.status === "waiting_network");
      if (waiting) return waiting;
    }
    return this.state.items.find((it) => it.status === "queued");
  }

  async hasPending() {
    return this.state.items.some((it) => ["queued", "uploading", "waiting_network"].includes(it.status));
  }

  async clearAll() {
    this.state = { items: [], updatedAt: null };
    await this._flush();
  }
}
