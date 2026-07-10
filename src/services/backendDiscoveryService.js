import AsyncStorage from "@react-native-async-storage/async-storage";
import Constants from "expo-constants";
import * as Network from "expo-network";
import { API_BASE_URL } from "../config/env";

const STORAGE_KEYS = {
  baseUrl: "@family-media-hub/backend-base-url",
  subnet: "@family-media-hub/backend-subnet",
};

const BACKEND_PORT = 8000;
const HEALTH_PATH = "/health";
const EXPECTED_SERVICE = "my-backend";
const REQUEST_TIMEOUT_MS = 1500;
const SCAN_BATCH_SIZE = 16;
const CONFIGURED_BASE_URL = String(API_BASE_URL || "").replace(/\/+$/, "");
const NETWORK_RESCAN_DEBOUNCE_MS = 2500;

let activeBaseUrl = null;
let activeSubnet = null;
let networkRescanTimer = null;
let discoveryPromise = null;
const listeners = new Set();

const notifyListeners = () => {
  listeners.forEach((listener) => listener(activeBaseUrl));
};

export const subscribeBackendBaseUrl = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const getCurrentBackendBaseUrl = () => activeBaseUrl;

const getCurrentSubnetPrefix = async () => {
  const ipAddress = await Network.getIpAddressAsync();
  return {
    ipAddress,
    subnetPrefix: getSubnetPrefix(ipAddress),
  };
};

export const getActiveBackendBaseUrl = async () => {
  if (activeBaseUrl) {
    return activeBaseUrl;
  }

  const storedBaseUrl = await AsyncStorage.getItem(STORAGE_KEYS.baseUrl);

  if (storedBaseUrl) {
    const storedSubnet = await AsyncStorage.getItem(STORAGE_KEYS.subnet);
    const { subnetPrefix } = await getCurrentSubnetPrefix();

    if (!storedSubnet || storedSubnet === subnetPrefix) {
      const isStoredBackendReachable = await checkBackend(storedBaseUrl);

      if (isStoredBackendReachable) {
        activeBaseUrl = storedBaseUrl;
        activeSubnet = storedSubnet;
        notifyListeners();
        return activeBaseUrl;
      }
    }

    await setActiveBackend(null, null);
  }

  if (!discoveryPromise) {
    discoveryPromise = discoverBackend({ force: true, keepExistingOnFailure: false })
      .finally(() => {
        discoveryPromise = null;
      });
  }

  const result = await discoveryPromise;
  return result?.baseUrl || activeBaseUrl;
};

export const getCachedBackendBaseUrl = async () => {
  if (activeBaseUrl) {
    return activeBaseUrl;
  }

  const storedBaseUrl = await AsyncStorage.getItem(STORAGE_KEYS.baseUrl);

  if (storedBaseUrl) {
    activeBaseUrl = storedBaseUrl;
    activeSubnet = await AsyncStorage.getItem(STORAGE_KEYS.subnet);
    notifyListeners();
    return activeBaseUrl;
  }

  return null;
};

const setActiveBackend = async (baseUrl, subnet) => {
  activeBaseUrl = baseUrl;
  activeSubnet = subnet;

  if (baseUrl) {
    await AsyncStorage.multiSet([
      [STORAGE_KEYS.baseUrl, baseUrl],
      [STORAGE_KEYS.subnet, subnet || ""],
    ]);
  } else {
    await AsyncStorage.multiRemove([STORAGE_KEYS.baseUrl, STORAGE_KEYS.subnet]);
  }

  notifyListeners();
};

const getSubnetPrefix = (ipAddress) => {
  const parts = String(ipAddress || "").split(".");

  if (parts.length !== 4 || parts.some((part) => Number.isNaN(Number(part)))) {
    return null;
  }

  return `${parts[0]}.${parts[1]}.${parts[2]}`;
};

const getDevelopmentBackendBaseUrl = () => {
  if (!__DEV__) {
    return null;
  }

  const hostUri =
    Constants.expoConfig?.hostUri ||
    Constants.manifest2?.extra?.expoClient?.hostUri ||
    Constants.manifest?.debuggerHost ||
    Constants.manifest?.hostUri;
  const host = String(hostUri || "").split(":")[0];

  return host ? `http://${host}:${BACKEND_PORT}` : null;
};

const fetchJsonWithTimeout = async (url, timeoutMs = REQUEST_TIMEOUT_MS) => {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  const timeoutPromise = new Promise((resolve) => {
    setTimeout(() => resolve(null), timeoutMs + 100);
  });

  try {
    const response = await Promise.race([
      fetch(url, {
        method: "GET",
        signal: controller.signal,
      }),
      timeoutPromise,
    ]);

    if (!response?.ok) {
      return null;
    }

    return await response.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
};

const checkBackend = async (baseUrl) => {
  const payload = await fetchJsonWithTimeout(`${baseUrl}${HEALTH_PATH}`);
  return payload?.service === EXPECTED_SERVICE;
};

const scanSubnet = async (subnetPrefix, onProgress) => {
  const candidates = Array.from(
    { length: 254 },
    (_, index) => `http://${subnetPrefix}.${index + 1}:${BACKEND_PORT}`
  );

  for (let index = 0; index < candidates.length; index += SCAN_BATCH_SIZE) {
    const batch = candidates.slice(index, index + SCAN_BATCH_SIZE);
    onProgress?.({
      checked: Math.min(index + batch.length, candidates.length),
      total: candidates.length,
      subnet: subnetPrefix,
    });

    const results = await Promise.all(
      batch.map(async (baseUrl) => ({
        baseUrl,
        found: await checkBackend(baseUrl),
      }))
    );
    const match = results.find((result) => result.found);

    if (match) {
      return match.baseUrl;
    }
  }

  onProgress?.({
    checked: candidates.length,
    total: candidates.length,
    subnet: subnetPrefix,
  });

  return null;
};

export const discoverBackend = async ({ force = false, onProgress, keepExistingOnFailure = false } = {}) => {
  if (CONFIGURED_BASE_URL) {
    const found = await checkBackend(CONFIGURED_BASE_URL);
    await setActiveBackend(found ? CONFIGURED_BASE_URL : null, found ? "configured" : null);

    return {
      baseUrl: found ? CONFIGURED_BASE_URL : null,
      ipAddress: null,
      subnet: null,
      status: found ? "found" : "not-found",
      message: found ? "" : `Device not found at ${CONFIGURED_BASE_URL}`,
    };
  }

  const ipAddress = await Network.getIpAddressAsync();
  const subnetPrefix = getSubnetPrefix(ipAddress);

  if (!subnetPrefix) {
    if (keepExistingOnFailure && activeBaseUrl) {
      return {
        baseUrl: activeBaseUrl,
        ipAddress,
        subnet: activeSubnet,
        status: "stale",
        message: "Keeping last connected device while network settles",
      };
    }

    await setActiveBackend(null, null);
    return {
      baseUrl: null,
      ipAddress,
      subnet: null,
      status: "not-found",
      message: "Device not found on this Network",
    };
  }

  if (activeBaseUrl && (!force || activeSubnet === subnetPrefix)) {
    const isStillReachable = await checkBackend(activeBaseUrl);

    if (isStillReachable) {
      return {
        baseUrl: activeBaseUrl,
        ipAddress,
        subnet: activeSubnet || subnetPrefix,
        status: "found",
      };
    }
  }

  if (!force && activeBaseUrl && activeSubnet === subnetPrefix) {
    return {
      baseUrl: activeBaseUrl,
      ipAddress,
      subnet: subnetPrefix,
      status: "found",
    };
  }

  const developmentBaseUrl = getDevelopmentBackendBaseUrl();

  if (developmentBaseUrl) {
    const found = await checkBackend(developmentBaseUrl);

    if (found) {
      await setActiveBackend(developmentBaseUrl, subnetPrefix);

      return {
        baseUrl: developmentBaseUrl,
        ipAddress,
        subnet: subnetPrefix,
        status: "found",
      };
    }
  }

  const foundBaseUrl = await scanSubnet(subnetPrefix, onProgress);

  if (!foundBaseUrl && keepExistingOnFailure && activeBaseUrl) {
    return {
      baseUrl: activeBaseUrl,
      ipAddress,
      subnet: activeSubnet || subnetPrefix,
      status: "stale",
      message: "Keeping last connected device while network settles",
    };
  }

  await setActiveBackend(foundBaseUrl, foundBaseUrl ? subnetPrefix : null);

  return {
    baseUrl: foundBaseUrl,
    ipAddress,
    subnet: subnetPrefix,
    status: foundBaseUrl ? "found" : "not-found",
    message: foundBaseUrl ? "" : "Device not found on this Network",
  };
};

export const watchBackendNetworkChanges = (onChange, onScanning, onProgress) => {
  const subscription = Network.addNetworkStateListener?.((networkState) => {
    if (networkState?.isConnected === false) {
      return;
    }

    if (networkRescanTimer) {
      clearTimeout(networkRescanTimer);
    }

    networkRescanTimer = setTimeout(() => {
      onScanning?.();
      discoverBackend({ force: true, onProgress, keepExistingOnFailure: true })
      .then(onChange)
      .catch(() => {
        onChange?.({
          baseUrl: null,
          subnet: null,
          status: "not-found",
          message: "Device not found on this Network",
        });
      });
    }, NETWORK_RESCAN_DEBOUNCE_MS);
  });

  return () => {
    if (networkRescanTimer) {
      clearTimeout(networkRescanTimer);
      networkRescanTimer = null;
    }
    subscription?.remove?.();
  };
};
