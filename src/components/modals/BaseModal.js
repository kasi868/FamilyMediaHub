import React, { useCallback, useEffect, useMemo, useRef } from "react";
import {
  Animated,
  Modal,
  PanResponder,
  Pressable,
  StyleSheet,
  View,
} from "react-native";

export default function BaseModal({
  visible,
  children,
  onClose,
  position = "center",
  dismissOnBackdropPress = true,
  swipeToDismiss = true,
  contentStyle,
}) {
  const progress = useRef(new Animated.Value(0)).current;
  const dragY = useRef(new Animated.Value(0)).current;
  const handleClose = useCallback(() => {
    onClose?.();
  }, [onClose]);

  useEffect(() => {
    Animated.spring(progress, {
      toValue: visible ? 1 : 0,
      damping: 18,
      stiffness: 180,
      mass: 0.8,
      useNativeDriver: true,
    }).start();

    if (visible) {
      dragY.setValue(0);
    }
  }, [dragY, progress, visible]);

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_, gesture) =>
          swipeToDismiss && Math.abs(gesture.dy) > 10 && Math.abs(gesture.dy) > Math.abs(gesture.dx),
        onPanResponderMove: (_, gesture) => {
          dragY.setValue(Math.max(0, gesture.dy));
        },
        onPanResponderRelease: (_, gesture) => {
          if (gesture.dy > 90 || gesture.vy > 1.1) {
            handleClose();
            return;
          }

          Animated.spring(dragY, {
            toValue: 0,
            damping: 18,
            stiffness: 180,
            useNativeDriver: true,
          }).start();
        },
      }),
    [dragY, handleClose, swipeToDismiss]
  );

  const scale = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [0.94, 1],
  });
  const translateY = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [position === "bottom" ? 90 : 18, 0],
  });

  return (
    <Modal
      visible={visible}
      transparent
      animationType="none"
      onRequestClose={handleClose}
      presentationStyle="overFullScreen"
      statusBarTranslucent
    >
      <View style={[styles.root, position === "bottom" && styles.rootBottom]}>
        <Animated.View style={[styles.backdrop, { opacity: progress }]} />
        <Pressable
          style={StyleSheet.absoluteFill}
          disabled={!dismissOnBackdropPress}
          onPress={handleClose}
        />
        <Animated.View
          {...(swipeToDismiss ? panResponder.panHandlers : {})}
          style={[
            styles.card,
            position === "bottom" && styles.bottomCard,
            contentStyle,
            {
              opacity: progress,
              transform: [{ translateY }, { translateY: dragY }, { scale }],
            },
          ]}
        >
          {children}
        </Animated.View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 22,
  },
  rootBottom: {
    justifyContent: "flex-end",
    paddingBottom: 18,
  },
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(0,0,0,0.74)",
  },
  card: {
    width: "100%",
    maxWidth: 380,
    borderRadius: 22,
    padding: 20,
    backgroundColor: "rgba(255,255,255,0.97)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.38)",
    shadowColor: "#000",
    shadowOpacity: 0.22,
    shadowRadius: 22,
    shadowOffset: { width: 0, height: 14 },
    elevation: 18,
  },
  bottomCard: {
    maxWidth: 520,
    borderBottomLeftRadius: 18,
    borderBottomRightRadius: 18,
  },
});
