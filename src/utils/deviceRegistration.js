import { Platform } from "react-native";
import { userService } from "../services/userService";

export const getLoggedInChildId = (user) =>
  user?.child_id ||
  user?.childId ||
  user?.child_profile_id ||
  user?.childProfileId ||
  user?.child?.id ||
  user?.child_profile?.id ||
  user?.childProfile?.id ||
  user?.profile?.id ||
  null;

export const isChildAccount = (user) =>
  String(user?.account_type || user?.accountType || "").toLowerCase() === "child" ||
  Boolean(user?.parent_id && getLoggedInChildId(user));

const registeredDeviceIdByUserKey = new Map();

const getUserDeviceCacheKey = (user) =>
  user?.id || user?.username || user?.email || null;

const rememberRegisteredDeviceId = (user, deviceId) => {
  const key = getUserDeviceCacheKey(user);
  if (key && deviceId) {
    registeredDeviceIdByUserKey.set(String(key), deviceId);
  }
  return deviceId || null;
};

const getRememberedRegisteredDeviceId = (user) => {
  const key = getUserDeviceCacheKey(user);
  return key ? registeredDeviceIdByUserKey.get(String(key)) || null : null;
};

export const getRegisteredDeviceId = (user, parentDevices) =>
  user?.device_id ||
  user?.deviceId ||
  user?.device?.id ||
  getRememberedRegisteredDeviceId(user) ||
  parentDevices?.[0]?.id ||
  null;

const normalizeMacAddress = (value) => String(value || "").trim().toUpperCase();

const getDeviceMacAddress = (device) =>
  normalizeMacAddress(device?.mac_address || device?.macAddress || device?.mac || "");

const makeMacAddress = (seed) => {
  const normalized = String(seed || "family-hub");
  const bytes = Array.from({ length: 6 }, (_, idx) => {
    let value = 0;

    for (let index = idx; index < normalized.length; index += 6) {
      value = (value + normalized.charCodeAt(index) * (idx + 1)) & 0xff;
    }

    return value;
  });

  return bytes.map((byte) => byte.toString(16).padStart(2, "0")).join(":").toUpperCase();
};

export const createDevicePayload = (user) => {
  const deviceName =
    Platform.OS === "android"
      ? "Android phone"
      : Platform.OS === "ios"
        ? "iPhone"
        : "Current device";
  const userKey = user?.id || user?.username || "user";

  return {
    device_name: deviceName,
    name: deviceName,
    device_type: Platform.OS === "android" || Platform.OS === "ios" ? Platform.OS : "web",
    platform: Platform.OS || "mobile",
    serial_number: `family-hub-${userKey}-${Platform.OS}`,
    mac_address: makeMacAddress(`${userKey}-${Platform.OS}`),
  };
};

export const findMatchingDevice = (devices, payload) => {
  const targetMac = normalizeMacAddress(payload?.mac_address);
  if (!targetMac || !Array.isArray(devices)) return null;
  return devices.find((device) => getDeviceMacAddress(device) === targetMac) || null;
};

export const ensureRegisteredDevice = async ({
  authToken,
  currentUser,
  parentDevices,
  refreshDevices,
  childId,
  loadDeviceChildren,
}) => {
  const existingDeviceId = getRegisteredDeviceId(currentUser, parentDevices);

  if (existingDeviceId || !authToken || !currentUser) {
    if (existingDeviceId && childId) {
      await ensureDeviceChildAssignment({
        authToken,
        deviceId: existingDeviceId,
        childId,
        loadDeviceChildren,
      }).catch(() => {});
    }
    return rememberRegisteredDeviceId(currentUser, existingDeviceId);
  }

  const devicePayload = createDevicePayload(currentUser);
  const matchingDevice = findMatchingDevice(parentDevices, devicePayload);
  if (matchingDevice?.id) {
    return rememberRegisteredDeviceId(currentUser, matchingDevice.id);
  }

  const backupDevice = await userService.ensureBackupDevice(devicePayload, authToken).catch(() => null);
  if (backupDevice?.id) {
    if (!isChildAccount(currentUser)) {
      await refreshDevices?.().catch(() => {});
    }
    await ensureDeviceChildAssignment({
      authToken,
      deviceId: backupDevice.id,
      childId,
      loadDeviceChildren,
    }).catch(() => {});
    return rememberRegisteredDeviceId(currentUser, backupDevice.id);
  }

  if (isChildAccount(currentUser)) {
    return null;
  }

  try {
    const latestDevices = await refreshDevices?.();
    const latestMatch = findMatchingDevice(latestDevices, devicePayload);
    if (latestMatch?.id) {
      await ensureDeviceChildAssignment({
        authToken,
        deviceId: latestMatch.id,
        childId,
        loadDeviceChildren,
      }).catch(() => {});
      return rememberRegisteredDeviceId(currentUser, latestMatch.id);
    }

    const createdDevice = await userService.createDevice(devicePayload, authToken);
    const devices = await refreshDevices?.();
    const resolvedDeviceId = createdDevice?.id || findMatchingDevice(devices, devicePayload)?.id || devices?.[0]?.id || null;
    await ensureDeviceChildAssignment({
      authToken,
      deviceId: resolvedDeviceId,
      childId,
      loadDeviceChildren,
    }).catch(() => {});
    return rememberRegisteredDeviceId(currentUser, resolvedDeviceId);
  } catch (error) {
    const message = String(error?.message || error?.data?.detail || "").toLowerCase();
    const duplicateDevice =
      message.includes("mac address") ||
      message.includes("already exists") ||
      message.includes("duplicate") ||
      error?.status === 400 ||
      error?.status === 409;

    if (duplicateDevice) {
      const devices = await refreshDevices?.();
      const resolvedDeviceId = findMatchingDevice(devices, devicePayload)?.id || devices?.[0]?.id || null;
      await ensureDeviceChildAssignment({
        authToken,
        deviceId: resolvedDeviceId,
        childId,
        loadDeviceChildren,
      }).catch(() => {});
      return rememberRegisteredDeviceId(currentUser, resolvedDeviceId);
    }

    throw error;
  }
};

export const ensureDeviceChildAssignment = async ({
  authToken,
  deviceId,
  childId,
  loadDeviceChildren,
}) => {
  if (!authToken || !deviceId || !childId) {
    return false;
  }

  const existingChildren = await loadDeviceChildren?.(deviceId).catch(() => []);
  if (Array.isArray(existingChildren) && existingChildren.some((child) => String(child?.id) === String(childId))) {
    return true;
  }

  try {
    await userService.assignChildToDevice(deviceId, childId, authToken);
  } catch (error) {
    const message = String(error?.message || error?.data?.detail || "").toLowerCase();
    const alreadyAssigned =
      error?.status === 400 &&
      (message.includes("already assigned") || message.includes("already"));
    if (!alreadyAssigned) {
      throw error;
    }
  }

  await loadDeviceChildren?.(deviceId).catch(() => []);
  return true;
};
