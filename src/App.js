import React from "react";
import {
  Alert,
  BackHandler,
  StyleSheet,
  Text,
  View,
} from "react-native";
import {
  DarkTheme,
  DefaultTheme,
  NavigationContainer,
} from "@react-navigation/native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { enableFreeze, enableScreens } from "react-native-screens";
import StackNavigator from "./navigation/StackNavigator";
import { ProfileProvider, useProfile } from "./context/ProfileContext";
import { ThemeProvider, useTheme } from "./context/ThemeContext";
import { useBackupAutoSync } from "./hooks/useBackupAutoSync";
import {
  discoverBackend,
  watchBackendNetworkChanges,
} from "./services/backendDiscoveryService";
import { resetTransientBackupSessionState } from "./services/backupAutoSyncService";
import {
  installGlobalErrorHandlers,
  logError,
  logEvent,
} from "./utils/logger";

enableScreens(true);
enableFreeze(true);
installGlobalErrorHandlers();
logEvent("[APP_START]");

function BackupAutoSyncController() {
  const { authToken, currentUser, parentDevices, refreshDevices, loadDeviceChildren } = useProfile();

  useBackupAutoSync({ authToken, currentUser, parentDevices, refreshDevices, loadDeviceChildren });

  return null;
}

const navigationRef = React.createRef();

function SilentBackendDiscoveryController() {
  React.useEffect(() => {
    let isMounted = true;

    discoverBackend({ keepExistingOnFailure: true }).catch((error) => {
      if (isMounted) {
        logError("[BACKEND_DISCOVERY_FAILED]", error, { phase: "startup" });
      }
    });

    const unsubscribe = watchBackendNetworkChanges(
      () => {},
      () => {},
      undefined
    );

    return () => {
      isMounted = false;
      unsubscribe?.();
    };
  }, []);

  return null;
}

function ThemedNavigation() {
  const { theme } = useTheme();
  const baseNavigationTheme = theme.isDark ? DarkTheme : DefaultTheme;
  const navigationTheme = {
    ...baseNavigationTheme,
    dark: Boolean(theme.isDark),
    colors: {
      ...baseNavigationTheme.colors,
      primary: theme.primary,
      background: theme.background,
      card: theme.header,
      text: theme.text,
      border: theme.border,
      notification: theme.accent,
    },
  };

  return (
    <NavigationContainer
      ref={navigationRef}
      theme={navigationTheme}
      onReady={() => logEvent("[CURRENT_ROUTE]", "Splash")}
      onStateChange={(state) => {
        const route = state?.routes?.[state.index || 0];
        logEvent("[CURRENT_ROUTE]", route?.name || "unknown");
      }}
    >
      <StackNavigator />
    </NavigationContainer>
  );
}

class AppErrorBoundary extends React.Component {
  state = { error: null };

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    logError("[UNHANDLED_ERROR]", error, {
      componentStack: info?.componentStack,
    });
  }

  render() {
    if (this.state.error) {
      return (
        <View style={styles.backendGate}>
          <View style={styles.backendCard}>
            <Text style={styles.backendTitle}>Something went wrong</Text>
            <Text style={styles.backendMessage}>
              Restart the app and check the production logs for [UNHANDLED_ERROR].
            </Text>
          </View>
        </View>
      );
    }

    return this.props.children;
  }
}

export default function App() {
  const exitBackPressRef = React.useRef(0);

  React.useEffect(() => {
    resetTransientBackupSessionState().catch(() => {});

    const backSubscription = BackHandler.addEventListener("hardwareBackPress", () => {
      if (navigationRef.current?.canGoBack?.()) {
        navigationRef.current.goBack();
        return true;
      }

      const now = Date.now();
      if (now - exitBackPressRef.current < 2000) {
        BackHandler.exitApp();
        return true;
      }

      exitBackPressRef.current = now;
      Alert.alert("Exit App", "Are you sure you want to exit Family Media Hub?", [
        { text: "Cancel", style: "cancel" },
        { text: "Exit", onPress: () => BackHandler.exitApp() },
      ]);
      return true;
    });

    return () => backSubscription.remove();
  }, []);

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <AppErrorBoundary>
          <ThemeProvider>
            <ProfileProvider>
              <SilentBackendDiscoveryController />
              <BackupAutoSyncController />
              <ThemedNavigation />
            </ProfileProvider>
          </ThemeProvider>
        </AppErrorBoundary>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  backendGate: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 24,
    backgroundColor: "#FCF9FF",
  },
  backendCard: {
    width: "100%",
    maxWidth: 360,
    borderRadius: 24,
    paddingHorizontal: 22,
    paddingVertical: 26,
    alignItems: "center",
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: "#F2EAFF",
  },
  backendTitle: {
    marginTop: 14,
    color: "#2D158B",
    fontSize: 21,
    fontWeight: "900",
    textAlign: "center",
  },
  backendMessage: {
    marginTop: 8,
    color: "#8C80B8",
    fontSize: 13,
    lineHeight: 19,
    textAlign: "center",
  },
});
