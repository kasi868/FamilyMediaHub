import AsyncStorage from "@react-native-async-storage/async-storage";
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { InteractionManager } from "react-native";
import { APP_AVATAR_FALLBACK } from "../config/env";
import { authService } from "../services/authService";
import { backupMediaEvents } from "../services/backupMediaEvents";
import { backupService } from "../services/backupService";
import { galleryCacheManager } from "../services/gallery/GalleryCacheManager";
import { mediaService } from "../services/mediaService";
import { mediaFilterService } from "../services/media/MediaFilterService";
import { userService } from "../services/userService";
import { logError, logEvent } from "../utils/logger";
import {
  getDefaultAuthenticatedRoute,
  isChildAccount,
  isParentAdmin,
  isParentAdminReady,
  requiresFirstLoginSetup,
} from "../utils/auth";

const STORAGE_KEYS = {
  token: "@family-media-hub/token",
  user: "@family-media-hub/user",
};

const defaultProfile = {
  id: null,
  name: "Family Hub",
  username: "",
  email: "",
  phone: "",
  role: "Guest",
  image: APP_AVATAR_FALLBACK,
  accountType: "",
};

const getAvatarUrl = (entity) =>
  entity?.avatar_url ||
  entity?.avatarUrl ||
  entity?.profile_image ||
  entity?.profileImage ||
  entity?.image ||
  entity?.photo_url ||
  entity?.photoUrl ||
  "";

const getDisplayName = (entity, fallback = "Family Hub") =>
  entity?.full_name ||
  entity?.fullName ||
  entity?.name ||
  entity?.username ||
  fallback;

const getLoggedInChildId = (user) => {
  if (!isChildAccount(user)) {
    return null;
  }

  return (
    user?.child_id ||
    user?.childId ||
    user?.child_profile_id ||
    user?.childProfileId ||
    user?.child?.id ||
    user?.child_profile?.id ||
    user?.childProfile?.id ||
    user?.profile?.id ||
    user?.id ||
    null
  );
};

const ProfileContext = createContext({
  profile: defaultProfile,
  viewerProfile: defaultProfile,
  authToken: "",
  currentUser: null,
  selectedChild: null,
  selectedParentView: null,
  isAuthenticated: false,
  isBootstrapping: true,
  isSubmitting: false,
  children: [],
  parentDevices: [],
  deviceChildrenByDevice: {},
  selectedChildId: null,
  canManageMedia: true,
  mediaItems: [],
  syncState: { media: { items: [], images: [], videos: [], files: [] }, refreshNonce: 0 },
  recycleBinItems: [],
  postLoginRoute: "Welcome",
  isParentAdmin: false,
  isParentAdminReady: false,
  isChildAccount: false,
  requiresFirstLoginSetup: false,
  updateProfile: () => {},
  login: async () => {},
  logout: async () => {},
  refreshSession: async () => {},
  completeFirstLogin: async () => {},
  createChild: async () => {},
  updateOwnChildProfile: async () => {},
  refreshChildren: async () => {},
  refreshDevices: async () => {},
  loadDeviceChildren: async () => {},
  loadChildMedia: async () => {},
  requestGlobalRefresh: async () => {},
  uploadMedia: async () => {},
  cancelMediaUpload: async () => {},
  loadRecycleBin: async () => {},
  moveMediaToRecycleBin: async () => {},
  restoreMediaFromRecycleBin: async () => {},
  permanentlyDeleteMedia: async () => {},
  selectChild: async () => {},
  selectParentAccount: () => {},
});

const toChildProfile = (child) => ({
  id: child?.id ?? null,
  name: getDisplayName(child, "Child"),
  username: child?.username || "",
  email: child?.email || "",
  phone: child?.phone_number || "",
  role: child?.relationship || "Child",
  image:
    getAvatarUrl(child) ||
    `https://ui-avatars.com/api/?background=3B82F6&color=fff&name=${encodeURIComponent(
      getDisplayName(child, "Child")
    )}`,
  accountType: "child",
});

const toProfile = (user) => ({
  id: user?.id ?? null,
  name: getDisplayName(user),
  username: user?.username || "",
  email: user?.email || "",
  phone: user?.phone_number || "",
  role: isParentAdmin(user)
    ? "Parent Admin"
    : isChildAccount(user)
    ? "Child"
    : user?.role || "Member",
  image:
    getAvatarUrl(user) ||
    `https://ui-avatars.com/api/?background=2563EB&color=fff&name=${encodeURIComponent(
      getDisplayName(user)
    )}`,
  accountType: user?.account_type || "",
});

const getFamilyParentId = (user) => {
  if (!user) {
    return null;
  }

  if (isParentAdmin(user)) {
    return user.id;
  }

  return (
    user.parent_id ||
    user.parentId ||
    user.parent_user_id ||
    user.parent?.id ||
    null
  );
};

const getParentProfile = (user) =>
  user?.parent ||
  user?.parent_profile ||
  user?.parentProfile ||
  user?.parent_user ||
  user?.parentUser ||
  null;

const getCurrentChildProfile = (user) =>
  user?.child ||
  user?.child_profile ||
  user?.childProfile ||
  user?.profile ||
  user;

const normalizeChildrenResponse = (response) => {
  if (Array.isArray(response)) {
    return response;
  }

  if (Array.isArray(response?.children)) {
    return response.children;
  }

  if (Array.isArray(response?.family_children)) {
    return response.family_children;
  }

  if (Array.isArray(response?.data)) {
    return response.data;
  }

  if (Array.isArray(response?.data?.children)) {
    return response.data.children;
  }

  if (Array.isArray(response?.data?.family_children)) {
    return response.data.family_children;
  }

  if (Array.isArray(response?.data?.users)) {
    return response.data.users;
  }

  if (Array.isArray(response?.data?.data)) {
    return response.data.data;
  }

  if (Array.isArray(response?.data?.items)) {
    return response.data.items;
  }

  if (Array.isArray(response?.users)) {
    return response.users;
  }

  if (Array.isArray(response?.children)) {
    return response.children;
  }

  if (Array.isArray(response?.family_children)) {
    return response.family_children;
  }

  if (Array.isArray(response?.user?.children)) {
    return response.user.children;
  }

  if (Array.isArray(response?.user?.family_children)) {
    return response.user.family_children;
  }

  if (Array.isArray(response?.parent?.children)) {
    return response.parent.children;
  }

  if (Array.isArray(response?.parent_profile?.children)) {
    return response.parent_profile.children;
  }

  if (Array.isArray(response?.parent_profile?.family_children)) {
    return response.parent_profile.family_children;
  }

  return [];
};

const mergeChildren = (groups) => {
  const childrenByKey = new Map();

  groups.flat().forEach((child, index) => {
    if (!child) {
      return;
    }

    const key =
      child.id ??
      child._id ??
      child.username ??
      child.email ??
      `${child.name || child.full_name || "child"}-${index}`;

    childrenByKey.set(String(key), {
      ...childrenByKey.get(String(key)),
      ...child,
      id: child.id ?? child._id ?? childrenByKey.get(String(key))?.id,
    });
  });

  return Array.from(childrenByKey.values());
};

const sortByDateDesc = (items) =>
  [...items].sort(
    (first, second) =>
      new Date(second.created_at || second.createdAt || 0).getTime() -
      new Date(first.created_at || first.createdAt || 0).getTime()
  );

const normalizeMediaResponse = (response) =>
  Array.isArray(response) ? response : response?.items || response?.media || [];

const isCompletedMediaItem = (item) => {
  const status = String(item?.status || item?.state || "").toUpperCase();
  return !status || status === "COMPLETE" || status === "SUCCESS";
};

const loadBackupMedia = async (token, childId = null) => {
  if (!token) {
    return [];
  }

  try {
    const backups = await backupService.listBackups(token);
    return normalizeMediaResponse(backups)
      .filter(isCompletedMediaItem)
      .filter((item) => {
        if (!childId) {
          return true;
        }

        const itemChildId = item?.child_id ?? item?.childId ?? item?.child_profile_id ?? item?.childProfileId ?? null;
        return itemChildId === null || String(itemChildId) === String(childId);
      });
  } catch (error) {
    logError("[BACKUP_MEDIA_LIST_FAILED]", error, { childId });
    return [];
  }
};

const getMediaRecycleKey = (item) =>
  String(
    item?.id ??
      item?.file_path ??
      item?.previewUri ??
      item?.stored_file_name ??
      item?.original_file_name ??
      ""
  );

const mergeMediaItems = (groups) => {
  const mediaByKey = new Map();

  groups.flat().forEach((item, index) => {
    if (!item) {
      return;
    }

    const key = getMediaRecycleKey(item) || `media-${index}`;

    mediaByKey.set(String(key), {
      ...mediaByKey.get(String(key)),
      ...item,
    });
  });

  return Array.from(mediaByKey.values());
};

const mergeUserPayload = (baseUser, incomingUser) => ({
  ...baseUser,
  ...incomingUser,
  parent_id:
    incomingUser?.parent_id ||
    incomingUser?.parentId ||
    incomingUser?.parent_user_id ||
    incomingUser?.parent?.id ||
    baseUser?.parent_id ||
    baseUser?.parent?.id ||
    null,
  parent:
    incomingUser?.parent ||
    incomingUser?.parent_profile ||
    incomingUser?.parentProfile ||
    incomingUser?.parent_user ||
    incomingUser?.parentUser ||
    baseUser?.parent ||
    null,
});

const markUserForFirstLoginSetup = (user) => ({
  ...user,
  account_type: user?.account_type || "user",
  role: user?.role || "parent_admin",
  is_first_login: true,
});

const getUserFromProfilesResponse = (response) =>
  response?.user ||
  response?.parent ||
  response?.parent_profile ||
  response?.parentProfile ||
  response?.data?.user ||
  response?.data ||
  response;

export function ProfileProvider({ children }) {
  const [profile, setProfile] = useState(defaultProfile);
  const [globalRefreshNonce, setGlobalRefreshNonce] = useState(0);
  const globalRefreshLockRef = useRef({
    inFlight: false,
    lastKey: "",
    lastAt: 0,
  });
  const [authToken, setAuthToken] = useState("");
  const [currentUser, setCurrentUser] = useState(null);
  const [childrenList, setChildrenList] = useState([]);
  const [parentDevices, setParentDevices] = useState([]);
  const [deviceChildrenByDevice, setDeviceChildrenByDevice] = useState({});
  const [selectedChildId, setSelectedChildId] = useState(null);
  const [selectedChildDetails, setSelectedChildDetails] = useState(null);
  const [selectedParentView, setSelectedParentView] = useState(null);
  const [mediaItems, setMediaItems] = useState([]);
  const [recycleBinItems, setRecycleBinItems] = useState([]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isBootstrapping, setIsBootstrapping] = useState(true);
  const childrenListRef = useRef([]);
  const initialRefreshKeyRef = useRef("");
  const loginInFlightRef = useRef(false);

  logEvent("[PROFILE_CONTEXT_RENDER]", {
    isAuthenticated: Boolean(authToken && currentUser),
    userId: currentUser?.id,
    isBootstrapping,
  });

  useEffect(() => {
    childrenListRef.current = childrenList;
  }, [childrenList]);

  const persistSession = useCallback(async (token, user) => {
    await AsyncStorage.multiSet([
      [STORAGE_KEYS.token, token],
      [STORAGE_KEYS.user, JSON.stringify(user)],
    ]);
    logEvent("[TOKEN_SAVED]", { userId: user?.id });
  }, []);

  const clearPersistedSession = useCallback(async () => {
    await AsyncStorage.multiRemove([STORAGE_KEYS.token, STORAGE_KEYS.user]);
  }, []);

  const applyCurrentUser = useCallback((user) => {
    setCurrentUser(user);
    setProfile(toProfile(user));
    setSelectedParentView(null);
    setSelectedChildDetails(null);
    setSelectedChildId(getLoggedInChildId(user));
    logEvent("[USER_STATE_UPDATED]", {
      userId: user?.id,
      route: getDefaultAuthenticatedRoute(user),
    });
  }, []);

  const markFirstLoginRequired = useCallback(async () => {
    setCurrentUser((current) => {
      if (!current) {
        return current;
      }

      const nextUser = {
        ...current,
        is_first_login: true,
      };

      setProfile(toProfile(nextUser));
      persistSession(authToken, nextUser).catch(() => {});
      return nextUser;
    });
  }, [authToken, persistSession]);

  const handleProtectedError = useCallback(
    async (error) => {
      if (error?.code === "FIRST_LOGIN_INCOMPLETE") {
        await markFirstLoginRequired();
      }

      if (error?.code === "UNAUTHORIZED") {
        await clearPersistedSession();
        setAuthToken("");
        setCurrentUser(null);
        setProfile(defaultProfile);
        setChildrenList([]);
        setParentDevices([]);
        setDeviceChildrenByDevice({});
        setSelectedChildId(null);
        setSelectedChildDetails(null);
        setSelectedParentView(null);
        setMediaItems([]);
        setRecycleBinItems([]);
      }

      throw error;
    },
    [clearPersistedSession, markFirstLoginRequired]
  );

  const selectedChild =
    selectedChildDetails ||
    childrenList.find((child) => String(child.id) === String(selectedChildId)) ||
    null;
  const viewerProfile = selectedParentView
    ? toProfile({ ...selectedParentView, account_type: "user", role: "parent_admin" })
    : selectedChild
    ? toChildProfile(selectedChild)
    : profile;
  const loggedInChildId = getLoggedInChildId(currentUser);
  const parentAdmin = isParentAdmin(currentUser);
  const parentAdminReady = isParentAdminReady(currentUser);
  const childAccount = isChildAccount(currentUser);
  const canManageMedia =
    parentAdminReady ||
    (!selectedParentView &&
      (!selectedChildId ||
        (loggedInChildId && String(selectedChildId) === String(loggedInChildId))));
  const firstLoginRequired = requiresFirstLoginSetup(currentUser);
  const postLoginRoute = getDefaultAuthenticatedRoute(currentUser);

  const updateProfile = useCallback((updates) => {
    setProfile((currentProfile) => ({
      ...currentProfile,
      ...updates,
    }));
  }, []);

  const refreshSession = useCallback(async () => {
    if (!authToken) {
      return null;
    }

    try {
      const me = await authService.getMe(authToken);
      const mergedUser = mergeUserPayload(currentUser, me);
      const nextChildren = mergeChildren([
        normalizeChildrenResponse(me),
        normalizeChildrenResponse(mergedUser),
      ]);
      applyCurrentUser(mergedUser);
      setChildrenList(nextChildren);
      await persistSession(authToken, mergedUser);
      return mergedUser;
    } catch (error) {
      return handleProtectedError(error);
    }
  }, [applyCurrentUser, authToken, currentUser, handleProtectedError, persistSession]);

  const refreshDevices = useCallback(async () => {
    if (!authToken || !parentAdminReady) {
      setParentDevices([]);
      setDeviceChildrenByDevice({});
      return [];
    }

    try {
      const response = await userService.getMyDevices(authToken);
      const devices = Array.isArray(response) ? response : response?.devices || [];
      setParentDevices(devices);
      return devices;
    } catch (error) {
      return handleProtectedError(error);
    }
  }, [authToken, handleProtectedError, parentAdminReady]);

  const loadDeviceChildren = useCallback(
    async (deviceId) => {
      if (!deviceId || !authToken || !parentAdminReady) {
        return [];
      }

      try {
        const response = await userService.getDeviceChildren(deviceId, authToken);
        const linkedChildren = Array.isArray(response) ? response : response?.children || [];

        setDeviceChildrenByDevice((currentMap) => ({
          ...currentMap,
          [deviceId]: linkedChildren,
        }));

        return linkedChildren;
      } catch (error) {
        return handleProtectedError(error);
      }
    },
    [authToken, handleProtectedError, parentAdminReady]
  );

  const fetchChildrenForUser = useCallback(
    async (user, token, overrideParentId) => {
      if (!token || !user) {
        return [];
      }

      const parentId = overrideParentId || getFamilyParentId(user);

      if (!parentId) {
        setChildrenList([]);
        return [];
      }

      try {
        const response = await authService.getProfiles(token);
        const responseUser = getUserFromProfilesResponse(response);
        const mergedUser = mergeUserPayload(user, responseUser);
        const nextChildren = mergeChildren([
          normalizeChildrenResponse(response),
          normalizeChildrenResponse(mergedUser),
        ]);
        applyCurrentUser(mergedUser);
        setChildrenList(nextChildren);
        return nextChildren;
      } catch (error) {
        if (error?.code === "UNAUTHORIZED" || error?.code === "FIRST_LOGIN_INCOMPLETE") {
          return handleProtectedError(error);
        }

        try {
          const response = await userService.getChildren(parentId, token);
          const nextChildren = mergeChildren([normalizeChildrenResponse(response)]);
          setChildrenList(nextChildren);
          return nextChildren;
        } catch (fallbackError) {
          return handleProtectedError(fallbackError);
        }
      }
    },
    [applyCurrentUser, handleProtectedError]
  );

  const refreshChildren = useCallback(
    async (overrideParentId) => {
      if (!authToken) {
        return [];
      }

      const nextChildren = await fetchChildrenForUser(
        currentUser,
        authToken,
        overrideParentId
      );

      setSelectedChildDetails((currentDetails) => {
        if (!currentDetails) {
          return currentDetails;
        }

        return (
          nextChildren.find((child) => String(child.id) === String(currentDetails.id)) ||
          currentDetails
        );
      });

      if (childAccount && loggedInChildId) {
        setSelectedChildId(loggedInChildId);
      } else if (!childAccount) {
        // Keep admin on the parent account by default.
        setSelectedChildId(null);
      }

      return nextChildren;
    },
    [authToken, childAccount, currentUser, fetchChildrenForUser, loggedInChildId]
  );

  const login = useCallback(
    async ({ username, password }) => {
      if (loginInFlightRef.current) {
        logEvent("[LOGIN_START]", { username, skipped: "already_in_flight" });
        return null;
      }

      loginInFlightRef.current = true;
      logEvent("[LOGIN_START]", { username });
      setIsSubmitting(true);

      try {
        const response = await authService.login({ username, password });
        const loginUser = mergeUserPayload(null, response.user);
        let resolvedUser = loginUser;

        try {
          const me = await authService.getMe(response.access_token);
          resolvedUser = mergeUserPayload(loginUser, me);
        } catch (error) {
          if (error?.code === "UNAUTHORIZED") {
            throw error;
          }

          if (error?.code === "FIRST_LOGIN_INCOMPLETE") {
            resolvedUser = markUserForFirstLoginSetup(loginUser);
          }
        }

        setAuthToken(response.access_token);
        applyCurrentUser(resolvedUser);
        const initialChildren = mergeChildren([
          normalizeChildrenResponse(response),
          normalizeChildrenResponse(resolvedUser),
        ]);
        setChildrenList(initialChildren);
        setParentDevices([]);
        setDeviceChildrenByDevice({});
        await persistSession(response.access_token, resolvedUser);

        if (isParentAdminReady(resolvedUser) && !initialChildren.length) {
          await fetchChildrenForUser(resolvedUser, response.access_token);
        }

        const loginResult = {
          ...response,
          user: resolvedUser,
          route: getDefaultAuthenticatedRoute(resolvedUser),
        };

        logEvent("[LOGIN_SUCCESS]", {
          username,
          userId: resolvedUser?.id,
          route: loginResult.route,
        });
        return loginResult;
      } catch (error) {
        logError("[LOGIN_FAILURE]", error, { username });
        throw error;
      } finally {
        loginInFlightRef.current = false;
        setIsSubmitting(false);
      }
    },
    [applyCurrentUser, fetchChildrenForUser, persistSession]
  );

  const logout = useCallback(async () => {
    await clearPersistedSession();
    setAuthToken("");
    setCurrentUser(null);
    setProfile(defaultProfile);
    setChildrenList([]);
    setParentDevices([]);
    setDeviceChildrenByDevice({});
    setSelectedChildId(null);
    setSelectedChildDetails(null);
    setSelectedParentView(null);
    setMediaItems([]);
    setRecycleBinItems([]);
  }, [clearPersistedSession]);

  const completeFirstLogin = useCallback(
    async (payload) => {
      if (!authToken) {
        throw new Error("Please sign in first.");
      }

      setIsSubmitting(true);

      try {
        await authService.verifyFirstLoginOtp(payload, authToken);
        const nextUser = {
          ...currentUser,
          email: payload.email,
          is_first_login: false,
          is_email_verified: true,
        };
        applyCurrentUser(nextUser);
        await persistSession(authToken, nextUser);

        if (isParentAdminReady(nextUser)) {
          await fetchChildrenForUser(nextUser, authToken);
        }

        return nextUser;
      } catch (error) {
        return handleProtectedError(error);
      } finally {
        setIsSubmitting(false);
      }
    },
    [
      applyCurrentUser,
      authToken,
      currentUser,
      fetchChildrenForUser,
      handleProtectedError,
      persistSession,
    ]
  );

  const createChild = useCallback(
    async (payload) => {
      if (!authToken) {
        throw new Error("Please sign in first.");
      }

      setIsSubmitting(true);

      try {
        const createdChild = await userService.createChild(payload, authToken);
        setChildrenList((currentChildren) => mergeChildren([currentChildren, [createdChild]]));
        return createdChild;
      } catch (error) {
        return handleProtectedError(error);
      } finally {
        setIsSubmitting(false);
      }
    },
    [authToken, handleProtectedError]
  );

  const updateOwnChildProfile = useCallback(
    async (payload) => {
      if (!authToken || !childAccount) {
        throw new Error("Only child accounts can update this profile.");
      }

      setIsSubmitting(true);

      try {
        const updatedChild = await userService.updateOwnChildProfile(payload, authToken);
        const nextUser = mergeUserPayload(currentUser, updatedChild);
        applyCurrentUser(nextUser);
        setChildrenList((currentChildren) =>
          currentChildren.map((child) =>
            String(child.id) === String(nextUser.id)
              ? {
                  ...child,
                  ...updatedChild,
                }
              : child
          )
        );
        await persistSession(authToken, nextUser);
        return nextUser;
      } catch (error) {
        return handleProtectedError(error);
      } finally {
        setIsSubmitting(false);
      }
    },
    [
      applyCurrentUser,
      authToken,
      childAccount,
      currentUser,
      handleProtectedError,
      persistSession,
    ]
  );

  const uploadMedia = useCallback(
    async (payload, options = {}) => {
      if (!authToken) {
        throw new Error("Please sign in first.");
      }

      const ownerChildId = getLoggedInChildId(currentUser);
      // If user is a child account, enforce their own ID. 
      const safePayload = ownerChildId
        ? {
            ...payload,
            child_id: ownerChildId,
          }
        : payload;

      setIsSubmitting(true);

      try {
        const uploadedItem = await mediaService.uploadMedia(safePayload, authToken, options);
        const itemWithPreview = {
          ...uploadedItem,
          child_id: uploadedItem?.child_id ?? safePayload.child_id,
          previewUri: safePayload.file.uri,
        };

        if (mediaFilterService.isSupported(itemWithPreview)) {
          setMediaItems((currentItems) => sortByDateDesc([itemWithPreview, ...currentItems]));
        }
        return itemWithPreview;
      } catch (error) {
        return handleProtectedError(error);
      } finally {
        setIsSubmitting(false);
      }
    },
    [authToken, currentUser, handleProtectedError]
  );

  const cancelMediaUpload = useCallback(
    async (uploadId, options = {}) => {
      if (!authToken) {
        throw new Error("Please sign in first.");
      }

      if (!uploadId) {
        throw new Error("Upload id is required to cancel this upload.");
      }

      try {
        return await mediaService.cancelUpload(uploadId, authToken, options);
      } catch (error) {
        return handleProtectedError(error);
      }
    },
    [authToken, handleProtectedError]
  );

  const loadRecycleBin = useCallback(async () => {
    if (!authToken) {
      setRecycleBinItems([]);
      return [];
    }

    try {
      const response = await mediaService.listRecycleBin(authToken);
      const normalizedItems = normalizeMediaResponse(response);
      const sortedItems = [...normalizedItems].sort(
        (first, second) =>
          new Date(second.deleted_at || second.deletedAt || second.updated_at || second.created_at || 0).getTime() -
          new Date(first.deleted_at || first.deletedAt || first.updated_at || first.created_at || 0).getTime()
      );
      setRecycleBinItems(sortedItems);
      return sortedItems;
    } catch (error) {
      return handleProtectedError(error);
    }
  }, [authToken, handleProtectedError]);

  const moveMediaToRecycleBin = useCallback(async (item) => {
    const recycleKey = getMediaRecycleKey(item);
    const mediaId = item?.id ?? item?.media_id ?? item?.mediaId;

    if (!recycleKey || !mediaId) {
      throw new Error("Media id is required to delete this item.");
    }

    const optimisticItem = {
      ...item,
      status: "RECYCLED",
      deleted_at: new Date().toISOString(),
    };

    setMediaItems((currentItems) =>
      currentItems.filter((currentItem) => getMediaRecycleKey(currentItem) !== recycleKey)
    );
    setRecycleBinItems((currentItems) => [
      optimisticItem,
      ...currentItems.filter((currentItem) => getMediaRecycleKey(currentItem) !== recycleKey),
    ]);

    try {
      const recycledItem = await mediaService.moveToRecycleBin(mediaId, authToken);
      const recycledKey = getMediaRecycleKey(recycledItem) || recycleKey;

      setRecycleBinItems((currentItems) => [
        recycledItem,
        ...currentItems.filter((currentItem) => getMediaRecycleKey(currentItem) !== recycledKey),
      ]);
      return recycledItem;
    } catch (error) {
      setRecycleBinItems((currentItems) =>
        currentItems.filter((currentItem) => getMediaRecycleKey(currentItem) !== recycleKey)
      );
      setMediaItems((currentItems) =>
        sortByDateDesc([
          item,
          ...currentItems.filter((currentItem) => getMediaRecycleKey(currentItem) !== recycleKey),
        ])
      );
      return handleProtectedError(error);
    }
  }, [authToken, handleProtectedError]);

  const restoreMediaFromRecycleBin = useCallback(async (item) => {
    const recycleKey = getMediaRecycleKey(item);
    const mediaId = item?.id ?? item?.media_id ?? item?.mediaId;

    if (!recycleKey || !mediaId) {
      throw new Error("Media id is required to restore this item.");
    }

    try {
      const restoredItem = await mediaService.restoreFromRecycleBin(mediaId, authToken);
      const restoredKey = getMediaRecycleKey(restoredItem) || recycleKey;

      setRecycleBinItems((currentItems) =>
        currentItems.filter((currentItem) => getMediaRecycleKey(currentItem) !== recycleKey)
      );

      if (mediaFilterService.isSupported(restoredItem)) {
        setMediaItems((currentItems) =>
          sortByDateDesc([
            restoredItem,
            ...currentItems.filter((currentItem) => getMediaRecycleKey(currentItem) !== restoredKey),
          ])
        );
      }

      return restoredItem;
    } catch (error) {
      return handleProtectedError(error);
    }
  }, [authToken, handleProtectedError]);

  const permanentlyDeleteMedia = useCallback(async (item) => {
    const recycleKey = getMediaRecycleKey(item);
    const mediaId = item?.id ?? item?.media_id ?? item?.mediaId;

    if (!recycleKey || !mediaId) {
      throw new Error("Media id is required to permanently delete this item.");
    }

    try {
      const response = await mediaService.permanentlyDelete(mediaId, authToken);
      setRecycleBinItems((currentItems) =>
        currentItems.filter((currentItem) => getMediaRecycleKey(currentItem) !== recycleKey)
      );
      return response;
    } catch (error) {
      return handleProtectedError(error);
    }
  }, [authToken, handleProtectedError]);

  const loadChildMedia = useCallback(
    async (childId, options = {}) => {
      if (!authToken) {
        setMediaItems([]);
        return [];
      }

      try {
        if (!childId && parentAdminReady) {
          const [parentMediaResponse, backupMedia] = await Promise.all([
            mediaService.listMediaForParent(authToken, undefined, {
              forceRefresh: options.forceRefresh,
            }),
            loadBackupMedia(authToken),
          ]);
          const parentMedia = normalizeMediaResponse(parentMediaResponse);

          let familyChildren = childrenListRef.current;

          if (!familyChildren.length) {
            const parentId = getFamilyParentId(currentUser);

            if (parentId) {
              const childrenResponse = await userService.getChildren(parentId, authToken);
              familyChildren = mergeChildren([normalizeChildrenResponse(childrenResponse)]);
              setChildrenList(familyChildren);
            }
          }

          const childMediaGroups = await Promise.all(
            familyChildren
              .filter((child) => child?.id !== undefined && child?.id !== null)
              .map(async (child) => {
                const childMedia = await mediaService.listMediaForChild(child.id, authToken, undefined, {
                  forceRefresh: options.forceRefresh,
                });
                return normalizeMediaResponse(childMedia).map((item) => ({
                  ...item,
                  child_id: item?.child_id ?? child.id,
                }));
              })
          );

          const normalizedMedia = mediaFilterService.filterSupported(mergeMediaItems([parentMedia, backupMedia, ...childMediaGroups]));
          setMediaItems(sortByDateDesc(normalizedMedia));
          return normalizedMedia;
        }

        const [media, backupMedia] = await Promise.all([
          childId
            ? mediaService.listMediaForChild(childId, authToken, undefined, {
                forceRefresh: options.forceRefresh,
              })
            : mediaService.listMediaForParent(authToken, undefined, {
                forceRefresh: options.forceRefresh,
              }),
          loadBackupMedia(authToken, childId),
        ]);
        const normalizedMedia = mediaFilterService.filterSupported(mergeMediaItems([normalizeMediaResponse(media), backupMedia]));
        setMediaItems(sortByDateDesc(normalizedMedia));
        return normalizedMedia;
      } catch (error) {
        return handleProtectedError(error);
      }
    },
    [authToken, currentUser, handleProtectedError, parentAdminReady]
  );

  const requestGlobalRefresh = useCallback(
    async ({ reason = "upload" } = {}) => {
      const userIdKey = currentUser?.id ?? "unknown";
      const childKey = childAccount ? "child" : "parent";
      const refreshKey = `${userIdKey}:${childKey}:${reason}`;
      const now = Date.now();

      // Dedupe identical refresh requests fired repeatedly in a short window.
      if (globalRefreshLockRef.current.lastKey === refreshKey && now - globalRefreshLockRef.current.lastAt < 1500) {
        return false;
      }

      if (globalRefreshLockRef.current.inFlight) {
        return false;
      }

      globalRefreshLockRef.current.inFlight = true;
      globalRefreshLockRef.current.lastKey = refreshKey;
      globalRefreshLockRef.current.lastAt = now;

      try {
        mediaService.clearCache();
        galleryCacheManager.clear();
        setGlobalRefreshNonce((n) => n + 1);

        if (authToken) {
          const activeChildIdForScope = childAccount ? loggedInChildId : null;
          await loadChildMedia(activeChildIdForScope, { forceRefresh: true }).catch(() => {});
          await loadRecycleBin().catch(() => {});
        }

        return true;
      } finally {
        globalRefreshLockRef.current.inFlight = false;
      }
    },
    [authToken, childAccount, currentUser?.id, loadChildMedia, loadRecycleBin, loggedInChildId]
  );

  useEffect(() => {
    if (!authToken) {
      return undefined;
    }

    let refreshTimer = null;
    const refreshAfterBackupCompletion = () => {
      requestGlobalRefresh({ reason: "backup_completed" }).catch((error) => {
        logError("[BACKUP_MEDIA_REFRESH_FAILED]", error, {
          userId: currentUser?.id,
        });
      });
    };
    const unsubscribe = backupMediaEvents.subscribeCompleted(() => {
      if (refreshTimer) {
        clearTimeout(refreshTimer);
      }

      refreshTimer = setTimeout(refreshAfterBackupCompletion, 800);
    });

    return () => {
      if (refreshTimer) {
        clearTimeout(refreshTimer);
      }

      unsubscribe();
    };
  }, [authToken, currentUser?.id, requestGlobalRefresh]);

  const selectChild = useCallback(
    async (childId) => {
      if (childAccount && loggedInChildId && String(childId || loggedInChildId) !== String(loggedInChildId)) {
        childId = loggedInChildId;
      }

      setIsSubmitting(true);

      try {
        if (!childId) {
          setSelectedChildId(null);
          setSelectedChildDetails(null);
          setSelectedParentView(null);
          if (authToken && parentAdminReady) {
            await loadChildMedia(null).catch(() => {});
            await loadRecycleBin().catch(() => {});
          } else if (!authToken) {
            setMediaItems([]);
            setRecycleBinItems([]);
          }
          return null;
        }

        setSelectedChildId(childId);
        setSelectedParentView(null);

        const cachedChild = childrenList.find((child) => String(child.id) === String(childId));
        if (cachedChild) {
          setSelectedChildDetails((currentDetails) => {
            if (currentDetails?.id === cachedChild.id) {
              return currentDetails;
            }
            return cachedChild;
          });
        }

        if (childAccount && loggedInChildId && String(childId) === String(loggedInChildId)) {
          const ownChild = cachedChild || {
            ...getCurrentChildProfile(currentUser),
            id: childId,
          };

          setSelectedChildDetails((currentDetails) => {
            if (currentDetails?.id === ownChild.id) {
              return currentDetails;
            }
            return ownChild;
          });
          if (authToken) {
            await loadChildMedia(childId);
            await loadRecycleBin().catch(() => {});
          }
          return ownChild;
        }

        if (!authToken) {
          return cachedChild || null;
        }

        try {
          const child = await userService.getChild(childId, authToken);
          setSelectedChildDetails((currentDetails) => {
            if (currentDetails?.id === child.id) {
              return currentDetails;
            }
            return child;
          });
          setChildrenList((currentChildren) =>
            currentChildren.map((currentChild) =>
              String(currentChild.id) === String(child.id)
                ? { ...currentChild, ...child }
                : currentChild
            )
          );
          await loadChildMedia(parentAdminReady ? null : childId);
          await loadRecycleBin().catch(() => {});
          return child;
        } catch (error) {
          await handleProtectedError(error);
          return cachedChild || null;
        }
      } finally {
        setIsSubmitting(false);
      }
    },
    [
      authToken,
      childAccount,
      childrenList,
      currentUser,
      handleProtectedError,
      loadChildMedia,
      loadRecycleBin,
      loggedInChildId,
      parentAdminReady,
    ]
  );

  const selectParentAccount = useCallback(async () => {
    if (!parentAdminReady) {
      return null;
    }

    setIsSubmitting(true);

    try {
      setSelectedChildId(null);
      setSelectedChildDetails(null);
      setSelectedParentView(currentUser);
      if (authToken) {
        await loadChildMedia(null).catch(() => {});
        await loadRecycleBin().catch(() => {});
      } else {
        setMediaItems([]);
        setRecycleBinItems([]);
      }
      return currentUser;
    } finally {
      setIsSubmitting(false);
    }
  }, [authToken, currentUser, loadChildMedia, loadRecycleBin, parentAdminReady]);

  useEffect(() => {
    let isMounted = true;

    const bootstrapSession = async () => {
      try {
        const [[, storedToken], [, storedUser]] = await AsyncStorage.multiGet([
          STORAGE_KEYS.token,
          STORAGE_KEYS.user,
        ]);

        if (!storedToken) {
          logEvent("[NAVIGATE_LOGIN]", { reason: "no_stored_token" });
          return;
        }

        const parsedUser = storedUser ? JSON.parse(storedUser) : null;
        setAuthToken(storedToken);
        logEvent("[TOKEN_RESTORED]", { hasUser: Boolean(parsedUser?.id) });

        if (parsedUser && isMounted) {
          applyCurrentUser(parsedUser);
        }

        let mergedUser = parsedUser;
        let restoredChildren = [];

        try {
          const me = await authService.getMe(storedToken);
          mergedUser = mergeUserPayload(parsedUser, me);
          restoredChildren = mergeChildren([
            normalizeChildrenResponse(me),
            normalizeChildrenResponse(mergedUser),
          ]);
        } catch (error) {
          if (error?.code !== "FIRST_LOGIN_INCOMPLETE") {
            throw error;
          }

          mergedUser = markUserForFirstLoginSetup(parsedUser);
          restoredChildren = mergeChildren([normalizeChildrenResponse(parsedUser)]);
        }

        if (!isMounted) {
          return;
        }

        applyCurrentUser(mergedUser);
        setChildrenList(restoredChildren);
        await persistSession(storedToken, mergedUser);
      } catch (error) {
        if (isMounted) {
          logError("[UNHANDLED_ERROR]", error, { phase: "bootstrap_session" });
          await clearPersistedSession();
          setAuthToken("");
          setCurrentUser(null);
          setProfile(defaultProfile);
        }
      } finally {
        if (isMounted) {
          setIsBootstrapping(false);
        }
      }
    };

    bootstrapSession();

    return () => {
      isMounted = false;
    };
  }, [applyCurrentUser, clearPersistedSession, persistSession]);

  useEffect(() => {
    if (!authToken || !currentUser) {
      initialRefreshKeyRef.current = "";
      return;
    }

    let isCancelled = false;
    const refreshKey = [
      authToken,
      currentUser?.id || "user",
      childAccount ? "child" : "parent",
      loggedInChildId || "all",
      parentAdminReady ? "admin-ready" : "standard",
    ].join(":");

    if (initialRefreshKeyRef.current === refreshKey) {
      return;
    }

    initialRefreshKeyRef.current = refreshKey;
    logEvent("[AUTH_STATE_CHANGED]", {
      refreshKey,
      userId: currentUser?.id,
      isChildAccount: childAccount,
      isParentAdminReady: parentAdminReady,
    });

    if (childAccount && loggedInChildId) {
      selectChild(loggedInChildId).catch(() => {});
      refreshChildren().catch(() => {});
      return () => {
        isCancelled = true;
      };
    }

    if (parentAdminReady) {
      const task = InteractionManager.runAfterInteractions(() => {
        if (isCancelled) {
          return;
        }

        loadChildMedia(null).catch(() => {});
        loadRecycleBin().catch(() => {});
        refreshChildren().catch(() => {});
        refreshDevices().catch(() => {});
      });

      return () => {
        isCancelled = true;
        task.cancel();
      };
    }

    setParentDevices([]);
    setDeviceChildrenByDevice({});
    return () => {
      isCancelled = true;
    };
  }, [
    authToken,
    childAccount,
    currentUser,
    loggedInChildId,
    loadChildMedia,
    loadRecycleBin,
    parentAdminReady,
    refreshChildren,
    refreshDevices,
    selectChild,
  ]);

  const value = useMemo(
    () => {
      const mediaImages = mediaFilterService.filterByType(mediaItems, "images");
      const mediaVideos = mediaFilterService.filterByType(mediaItems, "videos");
      const mediaFiles = mediaFilterService.filterByType(mediaItems, "files");

      return {
        profile,
        viewerProfile,
        authToken,
        currentUser,
        selectedChild,
        selectedParentView,
        isAuthenticated: Boolean(authToken && currentUser),
        isBootstrapping,
        isSubmitting,
        children: childrenList,
        parentDevices,
        deviceChildrenByDevice,
        selectedChildId,
        canManageMedia,
        mediaItems,
        syncState: {
          media: {
            items: mediaItems,
            images: mediaImages,
            videos: mediaVideos,
            files: mediaFiles,
          },
          refreshNonce: globalRefreshNonce,
        },
        recycleBinItems,
        postLoginRoute,
        isParentAdmin: parentAdmin,
        isParentAdminReady: parentAdminReady,
        isChildAccount: childAccount,
        requiresFirstLoginSetup: firstLoginRequired,
        updateProfile,
        login,
        logout,
        refreshSession,
        completeFirstLogin,
        createChild,
        updateOwnChildProfile,
        refreshChildren,
        refreshDevices,
        loadDeviceChildren,
        loadChildMedia,
        requestGlobalRefresh,
        uploadMedia,
        cancelMediaUpload,
        loadRecycleBin,
        moveMediaToRecycleBin,
        restoreMediaFromRecycleBin,
        permanentlyDeleteMedia,
        selectChild,
        selectParentAccount,
      };
    },
    [
      authToken,
      canManageMedia,
      childAccount,
      childrenList,
      completeFirstLogin,
      createChild,
      currentUser,
      deviceChildrenByDevice,
      firstLoginRequired,
      globalRefreshNonce,
      isBootstrapping,
      isSubmitting,
      loadChildMedia,
      loadDeviceChildren,
      loadRecycleBin,
      login,
      logout,
      mediaItems,
      moveMediaToRecycleBin,
      parentAdmin,
      parentAdminReady,
      parentDevices,
      permanentlyDeleteMedia,
      postLoginRoute,
      profile,
      recycleBinItems,
      refreshChildren,
      refreshDevices,
      requestGlobalRefresh,
      refreshSession,
      restoreMediaFromRecycleBin,
      selectChild,
      selectParentAccount,
      selectedChild,
      selectedChildId,
      selectedParentView,
      updateOwnChildProfile,
      updateProfile,
      uploadMedia,
      viewerProfile,
      cancelMediaUpload,
    ]
  );

  return <ProfileContext.Provider value={value}>{children}</ProfileContext.Provider>;
}

export function useProfile() {
  return useContext(ProfileContext);
}
