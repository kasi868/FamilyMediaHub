import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Animated,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
  Platform,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useNavigation } from "@react-navigation/native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import ThemedAvatar from "../common/ThemedAvatar";
import { useProfile } from "../../context/ProfileContext";
import { useTheme } from "../../context/ThemeContext";
import { isChildAccount, isParentAdmin } from "../../utils/auth";

const MENU_SECTIONS = [
  {
    label: "MEDIA",
    items: [
      { id: "Gallery", icon: "images", color: "#3B82F6", title: "All Media", route: "Gallery" },
      { id: "Images", icon: "image", color: "#14B8A6", title: "Images", route: "Gallery", params: { mediaTab: "Images" } },
      { id: "Videos", icon: "videocam", color: "#F97316", title: "Videos", route: "Gallery", params: { mediaTab: "Videos" } },
      { id: "Files", icon: "folder", color: "#22C55E", title: "Documents", route: "Gallery", params: { mediaTab: "Files" } },
    ],
  },
  {
    label: "TOOLS",
    items: [
      { id: "Backup", icon: "cloud-upload", color: "#8B5CF6", title: "Cloud Backup", route: "BackupSettings" },
      { id: "Recycle", icon: "trash", color: "#6366F1", title: "Recycle Bin", route: "RecycleBin" },
    ],
  },
  {
    label: "SYSTEM",
    items: [
      { id: "Settings", icon: "settings", color: "#64748B", title: "Preferences", route: "Appearance" },
    ],
  },
];

const DRAWER_CLOSE_DURATION_MS = 170;

const getProfileRelation = (user, selectedChild) =>
  user?.relationship ||
  user?.child?.relationship ||
  user?.child_profile?.relationship ||
  user?.childProfile?.relationship ||
  user?.profile?.relationship ||
  selectedChild?.relationship ||
  selectedChild?.role ||
  "Member";

function MenuDrawer({ visible, onClose }) {
  const { width: windowWidth } = useWindowDimensions();
  const navigation = useNavigation();
  const { currentUser, profile, selectedChild, logout } = useProfile();
  const { theme } = useTheme();
  const insets = useSafeAreaInsets();

  // Modal state management for exit animations
  const [modalVisible, setModalVisible] = useState(visible);
  const animValue = useRef(new Animated.Value(0)).current;
  const pendingNavigationRef = useRef(null);

  const DRAWER_WIDTH = useMemo(() => Math.min(windowWidth * 0.82, 320), [windowWidth]);

  // Animation cleanup on unmount
  useEffect(() => {
    return () => animValue.stopAnimation();
  }, [animValue]);

  const profileSubtitle = useMemo(() => {
    if (isParentAdmin(currentUser)) {
      return "Owner";
    }

    if (isChildAccount(currentUser)) {
      return getProfileRelation(currentUser, selectedChild);
    }

    return "Member";
  }, [currentUser, selectedChild]);

  const navigateToRoute = useCallback(
    (route, params) => {
      if (!route) {
        return;
      }

      if (route === "Gallery") {
        if (typeof navigation.jumpTo === "function") {
          navigation.jumpTo("Gallery", params);
          return;
        }

        navigation.navigate("MainTabs", {
          screen: "Gallery",
          params,
        });
        return;
      }

      if (route === "Profile") {
        if (typeof navigation.jumpTo === "function") {
          navigation.jumpTo("Profile");
          return;
        }

        navigation.navigate("MainTabs", {
          screen: "Profile",
        });
        return;
      }

      navigation.navigate(route, params);
    },
    [navigation]
  );

  // Synchronize internal visibility with animation
  useEffect(() => {
    if (visible) {
      setModalVisible(true);
      Animated.spring(animValue, {
        toValue: 1,
        damping: 22,
        stiffness: 170,
        mass: 0.9,
        useNativeDriver: true,
      }).start();
    } else {
      Animated.timing(animValue, {
        toValue: 0,
        duration: DRAWER_CLOSE_DURATION_MS,
        useNativeDriver: true,
      }).start(({ finished }) => {
        if (!finished) {
          return;
        }

        setModalVisible(false);
        const pendingNavigation = pendingNavigationRef.current;
        pendingNavigationRef.current = null;

        if (pendingNavigation) {
          requestAnimationFrame(pendingNavigation);
        }
      });
    }
  }, [animValue, navigateToRoute, visible]);

  const handleRoutePress = useCallback(
    (route, params) => {
      if (!route) {
        onClose();
        return;
      }

      pendingNavigationRef.current = () => navigateToRoute(route, params);
      onClose();
    },
    [navigateToRoute, onClose]
  );

  const handleProfilePress = useCallback(
    () => handleRoutePress("Profile"),
    [handleRoutePress]
  );

  const handleSignOut = useCallback(async () => {
    onClose();
    await logout();
    navigation.reset({
      index: 0,
      routes: [{ name: "AuthProfile" }],
    });
  }, [logout, navigation, onClose]);

  const translateX = animValue.interpolate({
    inputRange: [0, 1],
    outputRange: [-DRAWER_WIDTH, 0],
  });

  const scale = animValue.interpolate({
    inputRange: [0, 1],
    outputRange: [0.98, 1], // As requested
  });

  const backdropOpacity = animValue.interpolate({
    inputRange: [0, 1],
    outputRange: [0, 1],
  });

  return (
    <Modal
      animationType="none"
      transparent
      visible={modalVisible}
      onRequestClose={onClose}
      statusBarTranslucent
      presentationStyle="overFullScreen"
    >
      <View style={styles.overlay}>
        <Animated.View
          style={[
            StyleSheet.absoluteFill,
            { backgroundColor: "rgba(0,0,0,0.28)", opacity: backdropOpacity },
          ]}
        />
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />

        <Animated.View
          style={[
            styles.drawer,
            {
              backgroundColor: theme.surface,
              width: DRAWER_WIDTH,
              transform: [{ translateX }, { scale }],
            },
          ]}
        >
          <View style={[styles.header, { paddingTop: insets.top + 8 }]}>
            <TouchableOpacity style={styles.iconButton} onPress={onClose}>
              <Ionicons name="close" size={20} color={theme.primary} />
            </TouchableOpacity>
            <View style={styles.iconButton} />
            <TouchableOpacity 
              style={styles.iconButton}
              onPress={() => handleRoutePress("Notifications")}
            >
              <Ionicons name="notifications-outline" size={18} color={theme.primary} />
            </TouchableOpacity>
          </View>

          <TouchableOpacity
            style={styles.profileCard}
            onPress={handleProfilePress}
            activeOpacity={0.86}
          >
            <ThemedAvatar uri={profile.image} name={profile.name} style={styles.profileImage} />
            <View style={styles.profileText}>
              <Text style={[styles.profileName, { color: theme.text }]}>{profile.name}</Text>
              <Text style={[styles.profileEmail, { color: theme.subText }]}>{profileSubtitle}</Text>
            </View>
          </TouchableOpacity>

          <View style={styles.menuContainer}>
            {MENU_SECTIONS.map((section) => (
              <View key={section.label} style={styles.menuSection}>
                <Text style={[styles.sectionLabel, { color: theme.subText }]}>{section.label}</Text>
                <View style={styles.menuGroup}>
                  {section.items.map((item) => (
                    <TouchableOpacity
                      key={item.id}
                      style={styles.menuItem}
                      onPress={() => handleRoutePress(item.route, item.params)}
                      activeOpacity={0.65}
                    >
                      <View
                        style={[styles.menuIcon, { backgroundColor: `${item.color}15` }]}
                      >
                        <Ionicons name={item.icon} size={18} color={item.color} />
                      </View>
                      <View style={styles.menuText}>
                        <Text style={[styles.menuTitle, { color: theme.text }]}>{item.title}</Text>
                      </View>
                      <Ionicons name="chevron-forward" size={14} color={theme.subText} />
                    </TouchableOpacity>
                  ))}
                </View>
              </View>
            ))}
          </View>

          <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 20) }]}>
            <TouchableOpacity style={styles.signOutButton} onPress={handleSignOut}>
            <Ionicons name="log-out" size={16} color="#EF4444" />
            <Text style={styles.signOutText}>Sign Out</Text>
          </TouchableOpacity>
          </View>
        </Animated.View>
      </View>
    </Modal>
  );
}

export default memo(MenuDrawer);

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    flexDirection: "row",
  },

  drawer: {
    height: "100%",
    backgroundColor: "#fff",
    paddingHorizontal: 22,
    borderTopRightRadius: 30,
    borderBottomRightRadius: 30,
    overflow: "hidden",
    ...Platform.select({
      ios: {
        shadowColor: "#000",
        shadowOpacity: 0.12,
        shadowRadius: 20,
        shadowOffset: {
          width: 0,
          height: 6,
        },
      },
      android: {
        elevation: 20,
      },
    }),
  },

  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginHorizontal: -20,
    paddingHorizontal: 16,
    marginBottom: 16,
  },

  iconButton: {
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
  },

  profileCard: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "rgba(99,102,241,0.05)", // Refined opacity
    borderRadius: 18,
    padding: 12,
    gap: 12,
    marginBottom: 22,
  },

  profileText: {
    flex: 1,
  },

  profileImage: {
    width: 42,
    height: 42,
    borderRadius: 21,
  },

  profileName: {
    fontSize: 12,
    fontWeight: "700",
    color: "#111827",
  },

  profileEmail: {
    fontSize: 10,
    color: "#6B7280",
    marginTop: 2,
  },

  menuContainer: {
    flex: 1, // Allows menu to scroll if content is long
  },

  menuSection: {
    marginBottom: 20,
  },

  sectionLabel: {
    fontSize: 9,
    fontWeight: "800",
    letterSpacing: 1.2,
    marginBottom: 8,
    marginLeft: 4,
    textTransform: "uppercase",
  },

  menuGroup: {
    gap: 6,
  },

  menuItem: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 48, // Slightly reduced height for better density
    borderRadius: 16,
    paddingHorizontal: 8, // Adjusted padding
  },

  menuIcon: {
    width: 32, // Adjusted size
    height: 32, // Adjusted size
    borderRadius: 12, // Adjusted radius
    alignItems: "center",
    justifyContent: "center",
    marginRight: 14,
  },

  menuText: {
    flex: 1,
  },

  menuTitle: {
    fontSize: 14, // Slightly increased font size
    fontWeight: "700",
    color: "#111827",
  },

  footer: {
    paddingTop: 12,
  },

  signOutButton: {
    minHeight: 48,
    borderRadius: 16, // More rounded
    backgroundColor: "#FEF2F2",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },

  signOutText: {
    fontSize: 13,
    fontWeight: "700",
    color: "#EF4444",
  },
});
