import React from "react";
import {
  ActivityIndicator,
  Platform,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { createBottomTabNavigator } from "@react-navigation/bottom-tabs";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { TabView } from "react-native-tab-view";

import SplashScreen from "../screens/auth/SplashScreen";
import WelcomeScreen from "../screens/auth/WelcomeScreen";
import AuthProfileScreen from "../screens/auth/ProfileScreen";
import AddFamilyMember from "../screens/auth/AddFamilyMember";
import FirstLoginSetupScreen from "../screens/auth/FirstLoginSetupScreen";
import VerifyIdentity from "../screens/auth/VerifyIdentity";
import VerifyOTP from "../screens/auth/VerifyOTP";
import GalleryScreen from "../screens/media/GalleryScreen";
import ImagesScreen from "../screens/media/ImagesScreen";
import VideosScreen from "../screens/media/VideosScreen";
import FilesScreen from "../screens/media/FilesScreen";
import FullScreenVideoScreen from "../screens/media/FullScreenVideoScreen";
import RecycleBinScreen from "../screens/media/RecycleBinScreen";
import UploadScreen from "../screens/media/UploadScreen";
import ProfileScreen from "../screens/profile/ProfileScreen";
import EditProfileScreen from "../screens/profile/EditProfileScreen";
import NotificationsScreen from "../screens/profile/NotificationsScreen";
import AppearanceScreen from "../screens/profile/AppearanceScreen";
import BackupDashboardScreen from "../screens/backup/BackupDashboardScreen";
import BackupSettingsScreen from "../screens/backup/BackupSettingsScreen";
import BottomNav from "../components/navigation/BottomNav";
import MenuDrawer from "../components/navigation/MenuDrawer";
import { useProfile } from "../context/ProfileContext";
import { useTheme } from "../context/ThemeContext";
import {
  getDefaultAuthenticatedRoute,
  isChildAccount,
  isParentAdmin,
  requiresFirstLoginSetup,
} from "../utils/auth";

const Stack = createNativeStackNavigator();
const Tab = createBottomTabNavigator();

const MEDIA_ROUTES = [
  { key: "Gallery", title: "Gallery" },
  { key: "Images", title: "Images" },
  { key: "Videos", title: "Videos" },
  { key: "Files", title: "Files" },
];

const getMediaRouteIndex = (routeName) =>
  Math.max(
    0,
    MEDIA_ROUTES.findIndex((mediaRoute) => mediaRoute.key === routeName)
  );

const withRouteGuard = (ScreenComponent, options = {}) => {
  const GuardedScreen = React.memo(function GuardedScreen(props) {
    const { isAuthenticated, isBootstrapping, currentUser } = useProfile();
    const { theme } = useTheme();
    const routeName = props.route?.name;

    let redirectRoute = null;

    if (!isBootstrapping) {
      if (options.guestOnly && isAuthenticated) {
        redirectRoute = getDefaultAuthenticatedRoute(currentUser);
      } else if (options.firstLoginOnly) {
        if (!isAuthenticated) {
          redirectRoute = "AuthProfile";
        } else if (!requiresFirstLoginSetup(currentUser)) {
          redirectRoute = getDefaultAuthenticatedRoute(currentUser);
        }
      } else if (options.requireAuth && !isAuthenticated) {
        redirectRoute = "AuthProfile";
      } else if (options.parentAdminOnly) {
        if (!isAuthenticated) {
          redirectRoute = "AuthProfile";
        } else if (!isParentAdmin(currentUser)) {
          redirectRoute = getDefaultAuthenticatedRoute(currentUser);
        } else if (requiresFirstLoginSetup(currentUser)) {
          redirectRoute = "FirstLoginSetup";
        }
      } else if (
        options.requireAuth &&
        requiresFirstLoginSetup(currentUser) &&
        routeName !== "FirstLoginSetup"
      ) {
        redirectRoute = "FirstLoginSetup";
      }

      if (
        options.childOnly &&
        isAuthenticated &&
        !isChildAccount(currentUser)
      ) {
        redirectRoute = getDefaultAuthenticatedRoute(currentUser);
      }
    }

    React.useEffect(() => {
      if (!redirectRoute || redirectRoute === routeName) {
        return;
      }

      props.navigation.reset({
        index: 0,
        routes: [{ name: redirectRoute }],
      });
    }, [props.navigation, redirectRoute, routeName]);

    if (isBootstrapping || (redirectRoute && redirectRoute !== routeName)) {
      return (
        <View style={[styles.guardScreen, { backgroundColor: theme.background }]}>
          <ActivityIndicator color={theme.primary} size="large" />
        </View>
      );
    }

    return <ScreenComponent {...props} />;
  });

  return GuardedScreen;
};

const withMenuDrawer = (ScreenComponent) => {
  const ScreenWithMenuDrawer = React.memo(function ScreenWithMenuDrawer(props) {
    const [menuVisible, setMenuVisible] = React.useState(false);
    const { theme } = useTheme();
    const openMenu = React.useCallback(() => setMenuVisible(true), []);
    const closeMenu = React.useCallback(() => setMenuVisible(false), []);

    return (
      <View style={[styles.mainScreen, { backgroundColor: theme.background }]}>
        <View style={[styles.scene, { backgroundColor: theme.background }]}>
          <ScreenComponent
            {...props}
            onOpenMenu={openMenu}
          />
        </View>
        <MenuDrawer
          visible={menuVisible}
          onClose={closeMenu}
        />
      </View>
    );
  });

  return ScreenWithMenuDrawer;
};

const ProfileTabScreen = withMenuDrawer(ProfileScreen);
const BackupDashboardTabScreen = withMenuDrawer(BackupDashboardScreen);
const BackupSettingsTabScreen = withMenuDrawer(BackupSettingsScreen);
const RecycleBinWithMenuDrawer = withMenuDrawer(RecycleBinScreen);
const UploadWithMenuDrawer = withMenuDrawer(UploadScreen);
const EditProfileWithMenuDrawer = withMenuDrawer(EditProfileScreen);
const NotificationsWithMenuDrawer = withMenuDrawer(NotificationsScreen);
const AppearanceWithMenuDrawer = withMenuDrawer(AppearanceScreen);
const GuardedFirstLoginSetupScreen = withRouteGuard(FirstLoginSetupScreen, {
  firstLoginOnly: true,
});
const GuardedAddFamilyMember = withRouteGuard(AddFamilyMember, {
  requireAuth: true,
  parentAdminOnly: true,
});
const GuardedRecycleBin = withRouteGuard(RecycleBinWithMenuDrawer, { requireAuth: true });
const GuardedUpload = withRouteGuard(UploadWithMenuDrawer, { requireAuth: true });
const GuardedEditProfile = withRouteGuard(EditProfileWithMenuDrawer, { requireAuth: true });
const GuardedNotifications = withRouteGuard(NotificationsWithMenuDrawer, { requireAuth: true });
const GuardedAppearance = withRouteGuard(AppearanceWithMenuDrawer, { requireAuth: true });

const MediaTabs = React.memo(function MediaTabs({ navigation, route }) {
  const [menuVisible, setMenuVisible] = React.useState(false);
  const layout = useWindowDimensions();
  const { theme } = useTheme();
  const targetMediaTab = route.params?.mediaTab || "Gallery";
  const [index, setIndex] = React.useState(() => getMediaRouteIndex(targetMediaTab));
  const [animationEnabled, setAnimationEnabled] = React.useState(false);
  const routes = React.useMemo(() => MEDIA_ROUTES, []);
  const [loadedRoutes, setLoadedRoutes] = React.useState(() => [routes[getMediaRouteIndex(targetMediaTab)]?.key || "Gallery"]);
  const isSwipeRef = React.useRef(false);
  const swipeResetTimerRef = React.useRef(null);
  const touchResetTimerRef = React.useRef(null);
  const latestIndexRef = React.useRef(index);
  const targetIndex = React.useMemo(() => getMediaRouteIndex(targetMediaTab), [targetMediaTab]);
  
  // Gesture tracking to prevent vertical scrolls from triggering horizontal swipes
  // Issue: Users accidentally switch tabs when scrolling vertically
  // Solution: Detect gesture direction and disable swipe if primarily vertical
  const gestureStateRef = React.useRef({
    startX: 0,
    startY: 0,
    currentX: 0,
    currentY: 0,
    isVerticalScroll: false,
  });
  const [swipeEnabledState, setSwipeEnabledState] = React.useState(true);
  const swipeEnabledRef = React.useRef(true);

  // Update ref whenever state changes
  React.useEffect(() => {
    swipeEnabledRef.current = swipeEnabledState;
  }, [swipeEnabledState]);

  React.useEffect(() => {
    latestIndexRef.current = index;
  }, [index]);
  
  const openMenu = React.useCallback(() => setMenuVisible(true), []);
  const closeMenu = React.useCallback(() => setMenuVisible(false), []);

  React.useEffect(() => {
    return () => {
      if (swipeResetTimerRef.current) {
        clearTimeout(swipeResetTimerRef.current);
      }
      if (touchResetTimerRef.current) {
        clearTimeout(touchResetTimerRef.current);
      }
    };
  }, [routes]);

  React.useEffect(() => {
    if (targetIndex === index) {
      return;
    }

    // Params-driven change: disable animation
    if (!isSwipeRef.current) {
      setAnimationEnabled(false);
    }

    setIndex(targetIndex);
  }, [index, targetIndex, targetMediaTab]);

  React.useEffect(() => {
    const nextKey = routes[index]?.key || "Gallery";
    setLoadedRoutes((previous) =>
      previous.includes(nextKey) ? previous : [...previous, nextKey]
    );
  }, [index, routes]);

  const handleIndexChange = React.useCallback(
    (nextIndex) => {
      const nextRoute = MEDIA_ROUTES[nextIndex]?.key || "Gallery";
      if (nextIndex === index) {
        return;
      }
      isSwipeRef.current = true;
      setAnimationEnabled(true);
      setIndex(nextIndex);
      navigation.setParams({ mediaTab: nextRoute });
      if (swipeResetTimerRef.current) {
        clearTimeout(swipeResetTimerRef.current);
      }
      swipeResetTimerRef.current = setTimeout(() => {
        isSwipeRef.current = false;
      }, 50);
    },
    [index, navigation]
  );

  const sceneProps = React.useMemo(
    () => ({
      navigation,
      onOpenMenu: openMenu,
    }),
    [navigation, openMenu]
  );

  const renderScene = React.useCallback(
    ({ route: mediaRoute }) => {
      const isLoaded = loadedRoutes.includes(mediaRoute.key);
      if (!isLoaded) {
        return <View style={styles.scene} />;
      }

      switch (mediaRoute.key) {
        case "Images":
          return <ImagesScreen {...sceneProps} />;
        case "Videos":
          return <VideosScreen {...sceneProps} />;
        case "Files":
          return <FilesScreen {...sceneProps} />;
        case "Gallery":
        default:
          return <GalleryScreen {...sceneProps} />;
      }
    },
    [loadedRoutes, sceneProps, index]
  );

  const handleTabViewTouchStart = React.useCallback((e) => {
    const { pageX, pageY } = e.nativeEvent;
    gestureStateRef.current = {
      startX: pageX,
      startY: pageY,
      currentX: pageX,
      currentY: pageY,
      isVerticalScroll: false,
    };
  }, []);

  const handleTabViewTouchMove = React.useCallback((e) => {
    const { pageX, pageY } = e.nativeEvent;
    const { startX, startY, isVerticalScroll } = gestureStateRef.current;
    if (isVerticalScroll) return;

    const dx = Math.abs(pageX - startX);
    const dy = Math.abs(pageY - startY);

    if (dy > dx * 1.5 && dy > 10) {
      gestureStateRef.current.isVerticalScroll = true;
      if (swipeEnabledRef.current) setSwipeEnabledState(false);
    } else if (dx > dy * 1.5 && dx > 30) {
      if (!swipeEnabledRef.current) setSwipeEnabledState(true);
    }
  }, []);

  const handleTabViewTouchEnd = React.useCallback(() => {
    if (touchResetTimerRef.current) {
      clearTimeout(touchResetTimerRef.current);
    }
    touchResetTimerRef.current = setTimeout(() => {
      setSwipeEnabledState((current) => (current ? current : true));
      gestureStateRef.current.isVerticalScroll = false;
    }, 100);
  }, []);

  return (
    <View 
      style={[styles.mainScreen, { backgroundColor: theme.background }]}
      onTouchStart={handleTabViewTouchStart}
      onTouchMove={handleTabViewTouchMove}
      onTouchEnd={handleTabViewTouchEnd}
    >
      <TabView
        navigationState={{ index, routes }}
        renderScene={renderScene}
        renderTabBar={() => null}
        onIndexChange={handleIndexChange}
        initialLayout={{ width: layout.width }}
        lazy
        lazyPreloadDistance={0}
        renderLazyPlaceholder={() => <View style={styles.scene} />}
        swipeEnabled={swipeEnabledState}
        animationEnabled={animationEnabled}
        style={styles.scene}
      />
      <MenuDrawer visible={menuVisible} onClose={closeMenu} />
    </View>
  );
});

function MainTabs() {
  const renderTabBar = React.useCallback((tabBarProps) => <BottomNav {...tabBarProps} />, []);

  const tabScreenOptions = React.useMemo(
    () => ({
      headerShown: false,
      lazy: true,
      freezeOnBlur: true,
      animation: "none",
    }),
    []
  );

  return (
    <View style={{ flex: 1 }}>
      <Tab.Navigator
      initialRouteName="Gallery"
      tabBar={renderTabBar}
      detachInactiveScreens
      screenOptions={tabScreenOptions}
    >
      <Tab.Screen name="Gallery" component={MediaTabs} />
      <Tab.Screen name="Profile" component={ProfileTabScreen} />
      <Tab.Screen name="BackupDashboard" component={BackupDashboardTabScreen} />
      <Tab.Screen name="BackupSettings" component={BackupSettingsTabScreen} />
    </Tab.Navigator>
    </View>
  );
}

const GuardedMainTabs = withRouteGuard(MainTabs, { requireAuth: true });

const noSwipeBackScreens = [
  "MainTabs",
  "Gallery",
  "Images",
  "Videos",
  "Files",
  "RecycleBin",
  "Upload",
  "Profile",
  "EditProfile",
  "Notifications",
];

const verticalRoutes = ["FirstLoginSetup", "AddFamilyMember", "VerifyIdentity", "VerifyOTP"];

export default function StackNavigator() {
  return (
    <Stack.Navigator
      initialRouteName="Splash"
      screenOptions={({ route }) => {
        const isVerticalScreen = verticalRoutes.includes(route.name);

        return {
          headerShown: false,
          gestureEnabled: !noSwipeBackScreens.includes(route.name),
          animation: isVerticalScreen
            ? "slide_from_bottom"
            : route.name === "FullScreenVideo"
              ? "fade"
              : Platform.select({
                  ios: "slide_from_right",
                  android: "slide_from_right",
                  default: "slide_from_right",
                }),
          animationDuration: isVerticalScreen ? 260 : route.name === "FullScreenVideo" ? 180 : 220,
          fullScreenGestureEnabled: Platform.OS === "ios" && !noSwipeBackScreens.includes(route.name),
          freezeOnBlur: true,
          contentStyle: { backgroundColor: "#F5F6FA" },
          presentation: route.name === "FullScreenVideo" ? "fullScreenModal" : "card",
        };
      }}
    >
      <Stack.Screen
        name="Splash"
        component={SplashScreen}
        options={{ gestureEnabled: false }}
      />
      <Stack.Screen name="Welcome" component={WelcomeScreen} />
      <Stack.Screen name="AuthProfile" component={AuthProfileScreen} />
      <Stack.Screen name="FirstLoginSetup" component={GuardedFirstLoginSetupScreen} />
      <Stack.Screen name="AddFamilyMember" component={GuardedAddFamilyMember} />
      <Stack.Screen name="VerifyIdentity" component={VerifyIdentity} />
      <Stack.Screen name="VerifyOTP" component={VerifyOTP} />
      <Stack.Screen name="MainTabs" component={GuardedMainTabs} />
      <Stack.Screen name="FullScreenVideo" component={FullScreenVideoScreen} />
      <Stack.Screen name="RecycleBin" component={GuardedRecycleBin} />
      <Stack.Screen name="Upload" component={GuardedUpload} />
      <Stack.Screen name="EditProfile" component={GuardedEditProfile} />
      <Stack.Screen name="Notifications" component={GuardedNotifications} />
      <Stack.Screen name="Appearance" component={GuardedAppearance} />
    </Stack.Navigator>
  );
}

const styles = StyleSheet.create({
  mainScreen: {
    flex: 1,
    backgroundColor: "#F5F6FA",
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(32, 21, 88, 0.34)",
    justifyContent: "center",
    padding: 24,
  },
  modalKeyboardWrap: {
    width: "100%",
    alignItems: "center",
    justifyContent: "center",
  },
  modalCard: {
    width: "100%",
    maxWidth: 340,
    paddingHorizontal: 18,
    paddingVertical: 20,
  },
  modalIllustrationWrap: {
    alignItems: "center",
    marginBottom: 10,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: "900",
    color: "#2D158B",
    textAlign: "center",
  },
  modalSubtitle: {
    marginTop: 8,
    marginBottom: 16,
    fontSize: 12,
    lineHeight: 18,
    color: "#8C80B8",
    textAlign: "center",
  },
  scene: {
    flex: 1,
    backgroundColor: "#F5F6FA",
  },
  guardScreen: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
});
