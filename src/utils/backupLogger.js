const REQUIRED_BACKUP_LOG_FIELDS = [
  "uploadId",
  "queueId",
  "filename",
  "originalFilename",
  "uri",
  "mime",
  "extension",
  "sha256",
  "chunkIndex",
  "chunkCount",
  "fileSize",
  "httpMethod",
  "endpoint",
  "requestBody",
  "responseBody",
  "statusCode",
  "stackTrace",
];

const getStackTrace = () => {
  try {
    throw new Error("backup-log-stack");
  } catch (error) {
    return error?.stack || "";
  }
};

const normalizePayload = (payload, { includeStack = false } = {}) => {
  const next = { ...(payload || {}) };

  for (const field of REQUIRED_BACKUP_LOG_FIELDS) {
    if (!(field in next)) {
      next[field] = null;
    }
  }

  if (includeStack && !next.stackTrace) {
    next.stackTrace = getStackTrace();
  }

  return next;
};

const serialize = (payload) => {
  if (!payload || typeof payload !== "object") {
    return payload;
  }

  return Object.fromEntries(
    Object.entries(payload).filter(([, value]) => value !== undefined && value !== "")
  );
};

export const createBackupLogger = (scope) => ({
  info: (message, payload) => console.log(`[${scope}] ${message}`, serialize(payload) || ""),
  warn: (message, payload) => console.warn(`[${scope}] ${message}`, serialize(payload) || ""),
  error: (message, payload) => console.error(`[${scope}] ${message}`, serialize(payload) || ""),
  backup: (event, payload) => console.log(`[${scope}] ${event}`, serialize(normalizePayload(payload)) || ""),
  backupWarn: (event, payload) => console.warn(`[${scope}] ${event}`, serialize(normalizePayload(payload)) || ""),
  backupError: (event, payload) =>
    console.error(`[${scope}] ${event}`, serialize(normalizePayload(payload, { includeStack: true })) || ""),
});
