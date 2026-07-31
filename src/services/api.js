import {
  discoverBackend,
  getActiveBackendBaseUrl,
  getCurrentBackendBaseUrl,
} from "./backendDiscoveryService";
import { logError, logEvent } from "../utils/logger";
import { createBackupLogger } from "../utils/backupLogger";

const backupApiLogger = createBackupLogger("BackupAPI");

const defaultJsonHeaders = {
  Accept: "application/json",
};

const isFormData = (value) => typeof FormData !== "undefined" && value instanceof FormData;
const FIRST_LOGIN_ERROR_MESSAGE =
  "First login setup incomplete. Verify email and change password first.";

const isFirstLoginErrorMessage = (message) =>
  String(message || "").toLowerCase().includes("first login setup incomplete");

function createApiError(message, status, data) {
  const error = new Error(message);
  error.status = status;
  error.data = data;

  if (status === 401) {
    error.code = "UNAUTHORIZED";
  }

  if (
    status === 403 &&
    (message === FIRST_LOGIN_ERROR_MESSAGE || isFirstLoginErrorMessage(message))
  ) {
    error.code = "FIRST_LOGIN_INCOMPLETE";
  }

  return error;
}

const isAbortError = (error) =>
  error?.name === "AbortError" ||
  String(error?.message || "").toLowerCase() === "aborted" ||
  String(error?.message || "").toLowerCase().includes("abort");

async function parseResponse(response) {
  const contentType = response.headers.get("content-type") || "";
  const isJson = contentType.includes("application/json");
  const payload = isJson ? await response.json() : await response.text();

  if (!response.ok) {
    console.warn("[API] Response error status:", response.status);
    console.warn("[API] Response payload:", payload);
    
    const validationDetail = Array.isArray(payload?.detail)
      ? payload.detail
          .map((item) => {
            const location = Array.isArray(item?.loc)
              ? item.loc.filter((part) => part !== "body").join(".")
              : "";
            const message = item?.msg || item?.message;
            return location && message ? `${location}: ${message}` : message;
          })
          .filter(Boolean)
          .join("\n")
      : "";
    const errorMessage =
      validationDetail ||
      payload?.detail ||
      payload?.message ||
      payload?.error ||
      (typeof payload === "string" && payload.trim()) ||
      "Something went wrong while talking to the server.";

    console.warn("[API] Throwing error:", errorMessage);
    throw createApiError(errorMessage, response.status, payload);
  }

  return payload;
}

export async function apiRequest(endpoint, options = {}) {
  const { token, body, rawBody, headers, backupLogContext, ...restOptions } = options;
  const apiBaseUrl = await getActiveBackendBaseUrl();

  if (!apiBaseUrl) {
    throw new Error("Device not found on this Network");
  }

  const requestHeaders = {
    ...defaultJsonHeaders,
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...headers,
  };

  const requestOptions = {
    method: "GET",
    ...restOptions,
    headers: requestHeaders,
  };

  if (rawBody !== undefined) {
    requestOptions.body = rawBody;
  } else if (body !== undefined) {
    if (isFormData(body)) {
      delete requestHeaders["Content-Type"];
      requestOptions.body = body;
    } else {
      requestHeaders["Content-Type"] = "application/json";
      requestOptions.body = JSON.stringify(body);
    }
  }

  const requestLogBody =
    rawBody !== undefined
      ? {
          rawBodyType: rawBody?.constructor?.name || typeof rawBody,
          rawBodySize: rawBody?.size ?? rawBody?.length ?? null,
        }
      : body;
  const requestLogHeaders = {
    ...requestHeaders,
    Authorization: requestHeaders.Authorization ? "[present]" : undefined,
  };
  const isBackupEndpoint = String(endpoint || "").startsWith("/backup/");

  const executeRequest = async (baseUrl) => {
    if (isBackupEndpoint) {
      backupApiLogger.backup("BACKUP_HTTP_REQUEST", {
        ...backupLogContext,
        httpMethod: requestOptions.method,
        endpoint: `${baseUrl}${endpoint}`,
        requestBody: requestLogBody,
        requestHeaders: requestLogHeaders,
      });
    }

    logEvent("[API_REQUEST]", {
      method: requestOptions.method,
      endpoint,
      hasToken: Boolean(token),
    });
    const response = await fetch(`${baseUrl}${endpoint}`, requestOptions);
    const payload = await parseResponse(response);
    if (isBackupEndpoint) {
      backupApiLogger.backup("BACKUP_HTTP_RESPONSE", {
        ...backupLogContext,
        httpMethod: requestOptions.method,
        endpoint: `${baseUrl}${endpoint}`,
        requestBody: requestLogBody,
        responseBody: payload,
        statusCode: response.status,
      });
    }
    logEvent("[API_RESPONSE]", {
      method: requestOptions.method,
      endpoint,
      status: response.status,
    });
    return payload;
  };

  const isNetworkConnectivityError = (error) =>
    error?.message === "Network request failed" || error instanceof TypeError;

  try {
    return await executeRequest(apiBaseUrl);
  } catch (error) {
    if (isAbortError(error)) {
      throw error;
    }

    if (isBackupEndpoint) {
      backupApiLogger.backupError("BACKUP_HTTP_FAILED", {
        ...backupLogContext,
        httpMethod: requestOptions.method,
        endpoint: `${apiBaseUrl}${endpoint}`,
        requestBody: requestLogBody,
        requestHeaders: requestLogHeaders,
        responseBody: error?.data || error?.message || null,
        statusCode: error?.status || null,
        stackTrace: error?.stack,
      });
    }

    logError("[API_ERROR]", error, {
      method: requestOptions.method,
      endpoint,
    });

    if (isNetworkConnectivityError(error)) {
      const discovery = await discoverBackend({ force: true, keepExistingOnFailure: false }).catch(() => null);
      if (discovery?.baseUrl && discovery.baseUrl !== apiBaseUrl) {
        return executeRequest(discovery.baseUrl);
      }

      throw new Error(
        `Unable to reach the server at ${apiBaseUrl}. Check that the device is running and your phone is on the same Wi-Fi/network.`
      );
    }

    throw error;
  }
}

export function resolveMediaUri(filePath) {
  if (!filePath) {
    return null;
  }

  const normalizedPath = String(filePath).replace(/\\/g, "/");

  if (
    normalizedPath.startsWith("http://") ||
    normalizedPath.startsWith("https://") ||
    normalizedPath.startsWith("file://") ||
    normalizedPath.startsWith("content://") ||
    normalizedPath.startsWith("data:") ||
    normalizedPath.startsWith("ph://")
  ) {
    return encodeURI(normalizedPath);
  }

  const apiBaseUrl = getCurrentBackendBaseUrl();

  if (!apiBaseUrl) {
    return null;
  }

  return encodeURI(`${apiBaseUrl}/${normalizedPath.replace(/^\/+/, "")}`);
}
