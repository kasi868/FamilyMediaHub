import React, { useCallback, useEffect, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";

const MIN_SCALE = 1;
const MAX_SCALE = 4;
const DOUBLE_TAP_SCALE = 2;
const WHEEL_ZOOM_STEP = 0.18;
const SWIPE_DOWN_THRESHOLD = 120;
const SWIPE_DOWN_MAX_X_DELTA = 100;

const clamp = (value, min, max) => {
  "worklet";
  return Math.min(Math.max(value, min), max);
};

export default function ZoomableMedia({
  children,
  style,
  contentStyle,
  resetKey,
  onZoomChange,
  onSingleTap,
  onSwipeDown,
  controls = true,
  panActivation = "always",
}) {
  const scale = useSharedValue(1);
  const savedScale = useSharedValue(1);
  const translateX = useSharedValue(0);
  const translateY = useSharedValue(0);
  const savedTranslateX = useSharedValue(0);
  const savedTranslateY = useSharedValue(0);
  const containerWidth = useSharedValue(0);
  const containerHeight = useSharedValue(0);
  const [isZoomed, setIsZoomed] = useState(false);

  const notifyZoomChange = useCallback(
    (nextScale) => {
      const zoomed = nextScale > MIN_SCALE;
      setIsZoomed(zoomed);
      onZoomChange?.(zoomed ? nextScale : 1);
    },
    [onZoomChange]
  );

  const handleSwipeDown = useCallback(() => {
    onSwipeDown?.();
  }, [onSwipeDown]);

  const handleSingleTap = useCallback(() => {
    onSingleTap?.();
  }, [onSingleTap]);

  const resetZoom = useCallback(() => {
    scale.value = withTiming(1);
    savedScale.value = 1;
    translateX.value = withTiming(0);
    translateY.value = withTiming(0);
    savedTranslateX.value = 0;
    savedTranslateY.value = 0;
    setIsZoomed(false);
    notifyZoomChange(1);
  }, [notifyZoomChange, savedScale, savedTranslateX, savedTranslateY, scale, translateX, translateY]);

  useEffect(() => {
    resetZoom();
  }, [resetKey, resetZoom]);

  const onLayout = useCallback(
    (event) => {
      const { width, height } = event.nativeEvent.layout;
      containerWidth.value = width;
      containerHeight.value = height;
    },
    [containerHeight, containerWidth]
  );

  const getBoundedPan = useCallback(
    (nextX, nextY, nextScale = savedScale.value) => {
      "worklet";

      if (nextScale <= MIN_SCALE || containerWidth.value <= 0 || containerHeight.value <= 0) {
        return { x: 0, y: 0 };
      }

      const maxX = (containerWidth.value * (nextScale - 1)) / 2;
      const maxY = (containerHeight.value * (nextScale - 1)) / 2;

      return {
        x: clamp(nextX, -maxX, maxX),
        y: clamp(nextY, -maxY, maxY),
      };
    },
    [containerHeight, containerWidth, savedScale]
  );

  const setZoomScale = useCallback(
    (nextScale, point) => {
      const clampedScale = clamp(nextScale, MIN_SCALE, MAX_SCALE);
      const previousScale = savedScale.value;

      if (clampedScale > MIN_SCALE && point && containerWidth.value > 0 && containerHeight.value > 0) {
        const centerX = containerWidth.value / 2;
        const centerY = containerHeight.value / 2;
        const scaleRatio = clampedScale / Math.max(previousScale, MIN_SCALE);
        const nextPan = getBoundedPan(
          savedTranslateX.value + (point.x - centerX) * (1 - scaleRatio),
          savedTranslateY.value + (point.y - centerY) * (1 - scaleRatio),
          clampedScale
        );
        savedTranslateX.value = nextPan.x;
        savedTranslateY.value = nextPan.y;
        translateX.value = withTiming(nextPan.x);
        translateY.value = withTiming(nextPan.y);
      }

      scale.value = withTiming(clampedScale);
      savedScale.value = clampedScale;

      if (clampedScale <= MIN_SCALE) {
        translateX.value = withTiming(0);
        translateY.value = withTiming(0);
        savedTranslateX.value = 0;
        savedTranslateY.value = 0;
      }

      notifyZoomChange(clampedScale);
    },
    [
      containerHeight,
      containerWidth,
      getBoundedPan,
      notifyZoomChange,
      savedScale,
      savedTranslateX,
      savedTranslateY,
      scale,
      translateX,
      translateY,
    ]
  );

  const handleWheel = useCallback(
    (event) => {
      if (Platform.OS !== "web") {
        return;
      }

      const nativeEvent = event?.nativeEvent || event;
      const deltaY = Number(nativeEvent?.deltaY || 0);
      if (!deltaY) {
        return;
      }

      event?.preventDefault?.();
      event?.stopPropagation?.();

      setZoomScale(savedScale.value + (deltaY < 0 ? WHEEL_ZOOM_STEP : -WHEEL_ZOOM_STEP), {
        x: nativeEvent?.offsetX ?? nativeEvent?.clientX,
        y: nativeEvent?.offsetY ?? nativeEvent?.clientY,
      });
    },
    [savedScale, setZoomScale]
  );

  const pinchGesture = Gesture.Pinch()
    .onBegin(() => {
      savedScale.value = scale.value;
      savedTranslateX.value = translateX.value;
      savedTranslateY.value = translateY.value;
    })
    .onUpdate((event) => {
      const nextScale = clamp(savedScale.value * event.scale, MIN_SCALE, MAX_SCALE);
      const centerX = containerWidth.value / 2;
      const centerY = containerHeight.value / 2;
      const scaleRatio = nextScale / Math.max(savedScale.value, MIN_SCALE);
      const nextPan = getBoundedPan(
        savedTranslateX.value + (event.focalX - centerX) * (1 - scaleRatio),
        savedTranslateY.value + (event.focalY - centerY) * (1 - scaleRatio),
        nextScale
      );

      scale.value = nextScale;
      translateX.value = nextPan.x;
      translateY.value = nextPan.y;
    })
    .onEnd(() => {
      const nextScale = scale.value < 1.05 ? 1 : clamp(scale.value, MIN_SCALE, MAX_SCALE);
      const nextPan = getBoundedPan(translateX.value, translateY.value, nextScale);

      scale.value = withTiming(nextScale);
      savedScale.value = nextScale;
      translateX.value = withTiming(nextPan.x);
      translateY.value = withTiming(nextPan.y);
      savedTranslateX.value = nextPan.x;
      savedTranslateY.value = nextPan.y;

      if (nextScale <= MIN_SCALE) {
        savedTranslateX.value = 0;
        savedTranslateY.value = 0;
      }

      runOnJS(notifyZoomChange)(nextScale);
    });

  const zoomPanGesture = Gesture.Pan()
    .enabled(panActivation === "always" || isZoomed)
    .minPointers(1)
    .maxPointers(1)
    .onBegin(() => {
      savedTranslateX.value = translateX.value;
      savedTranslateY.value = translateY.value;
    })
    .onUpdate((event) => {
      if (savedScale.value <= MIN_SCALE && panActivation !== "always") {
        return;
      }

      if (scale.value <= MIN_SCALE) {
        translateX.value = event.translationX;
        translateY.value = event.translationY;
        return;
      }

      const nextPan = getBoundedPan(
        savedTranslateX.value + event.translationX,
        savedTranslateY.value + event.translationY,
        scale.value
      );
      translateX.value = nextPan.x;
      translateY.value = nextPan.y;
    })
    .onEnd((event) => {
      if (scale.value <= MIN_SCALE) {
        const shouldSwipeDown =
          Boolean(onSwipeDown) &&
          event.translationY > SWIPE_DOWN_THRESHOLD &&
          Math.abs(event.translationX) < SWIPE_DOWN_MAX_X_DELTA;

        translateX.value = withTiming(0);
        translateY.value = withTiming(0);
        savedTranslateX.value = 0;
        savedTranslateY.value = 0;

        if (shouldSwipeDown) {
          runOnJS(handleSwipeDown)();
        }

        return;
      }

      const nextPan = getBoundedPan(translateX.value, translateY.value, scale.value);
      translateX.value = withTiming(nextPan.x);
      translateY.value = withTiming(nextPan.y);
      savedTranslateX.value = nextPan.x;
      savedTranslateY.value = nextPan.y;
    });

  const swipeDownGesture = Gesture.Pan()
    .enabled(Boolean(onSwipeDown) && panActivation !== "always" && !isZoomed)
    .minPointers(1)
    .maxPointers(1)
    .activeOffsetY([-9999, 16])
    .failOffsetX([-SWIPE_DOWN_MAX_X_DELTA, SWIPE_DOWN_MAX_X_DELTA])
    .onEnd((event) => {
      const shouldSwipeDown =
        event.translationY > SWIPE_DOWN_THRESHOLD &&
        Math.abs(event.translationX) < SWIPE_DOWN_MAX_X_DELTA;

      if (shouldSwipeDown) {
        runOnJS(handleSwipeDown)();
      }
    });

  const doubleTapGesture = Gesture.Tap()
    .numberOfTaps(2)
    .onStart((event) => {
      if (scale.value > MIN_SCALE) {
        scale.value = withTiming(1);
        savedScale.value = 1;
        translateX.value = withTiming(0);
        translateY.value = withTiming(0);
        savedTranslateX.value = 0;
        savedTranslateY.value = 0;
        runOnJS(notifyZoomChange)(1);
        return;
      }

      const nextScale = DOUBLE_TAP_SCALE;
      const nextPan = getBoundedPan(
        (containerWidth.value / 2 - event.x) * (nextScale - 1),
        (containerHeight.value / 2 - event.y) * (nextScale - 1),
        nextScale
      );

      scale.value = withTiming(nextScale);
      savedScale.value = nextScale;
      translateX.value = withTiming(nextPan.x);
      translateY.value = withTiming(nextPan.y);
      savedTranslateX.value = nextPan.x;
      savedTranslateY.value = nextPan.y;
      runOnJS(notifyZoomChange)(nextScale);
    });

  const singleTapGesture = Gesture.Tap()
    .numberOfTaps(1)
    .maxDuration(250)
    .onEnd((_event, success) => {
      if (success && savedScale.value <= MIN_SCALE) {
        runOnJS(handleSingleTap)();
      }
    });

  const tapGesture = Gesture.Exclusive(doubleTapGesture, singleTapGesture);
  const composedGesture = Gesture.Simultaneous(
    pinchGesture,
    zoomPanGesture,
    swipeDownGesture,
    tapGesture
  );

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: translateX.value },
      { translateY: translateY.value },
      { scale: scale.value },
    ],
  }));
  const wheelProps = Platform.OS === "web" ? { onWheel: handleWheel } : null;

  return (
    <View style={[styles.container, style]} onLayout={onLayout} {...wheelProps}>
      <GestureDetector gesture={composedGesture}>
        <Animated.View collapsable={false} style={[styles.content, contentStyle, animatedStyle]}>
          {children}
        </Animated.View>
      </GestureDetector>
      {controls ? <View style={styles.controls} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    overflow: "hidden",
  },
  content: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  controls: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 4,
    overflow: "hidden",
    backgroundColor: "rgba(17,24,39,0.78)",
    borderTopWidth: 1,
    borderTopColor: "rgba(255,255,255,0.16)",
  },
});
