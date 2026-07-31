import { BACKUP_QUEUE_STATUS, backupQueueStore } from "../backupQueueStore";
import { createBackupLogger } from "../../utils/backupLogger";

const logger = createBackupLogger("RetryManager");

export class RetryManager {
  constructor({ baseDelayMs = 2000, maxDelayMs = 5 * 60 * 1000, maxAttempts = 5 } = {}) {
    this.baseDelayMs = baseDelayMs;
    this.maxDelayMs = maxDelayMs;
    this.maxAttempts = maxAttempts;
  }

  getDelay(attempt) {
    const jitter = Math.floor(Math.random() * 750);
    return Math.min(this.maxDelayMs, this.baseDelayMs * 2 ** Math.max(0, attempt - 1)) + jitter;
  }

  canRun(item) {
    if (!item?.next_retry_at) {
      return true;
    }

    return new Date(item.next_retry_at).getTime() <= Date.now();
  }

  async recordFailure(item, error) {
    if (error?.code === "UNREADABLE_BACKUP_FILE" || error?.name === "UnreadableBackupFileError") {
      logger.warn("Upload skipped because the local media file is unreadable", {
        id: item?.id,
        reason: error?.message,
      });

      return backupQueueStore.update(item.id, {
        attempts: Number(item?.attempts || 0) + 1,
        max_attempts: Number(item?.max_attempts || this.maxAttempts),
        next_retry_at: null,
        status: BACKUP_QUEUE_STATUS.FAILED,
        error: error?.message || "Local media file is not readable",
        last_error_code: error?.code || error?.name || "UNREADABLE_BACKUP_FILE",
      });
    }

    const attempts = Number(item?.attempts || 0) + 1;
    const maxAttempts = Number(item?.max_attempts || this.maxAttempts);
    const exhausted = attempts >= maxAttempts;
    const nextRetryAt = exhausted ? null : new Date(Date.now() + this.getDelay(attempts)).toISOString();

    logger.warn(exhausted ? "Upload exhausted retries" : "Upload scheduled for retry", {
      id: item?.id,
      attempts,
      nextRetryAt,
      reason: error?.message,
    });

    return backupQueueStore.update(item.id, {
      attempts,
      max_attempts: maxAttempts,
      next_retry_at: nextRetryAt,
      status: exhausted ? BACKUP_QUEUE_STATUS.FAILED : BACKUP_QUEUE_STATUS.PENDING,
      error: error?.message || "Upload failed",
      last_error_code: error?.code || error?.name || "",
    });
  }

  async recordSuccess(item) {
    return backupQueueStore.update(item.id, {
      attempts: 0,
      next_retry_at: null,
      last_error_code: "",
      error: "",
    });
  }
}
