import React from 'react';
import { Dimensions, StyleSheet } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';

const { width: screenWidth, height: screenHeight } = Dimensions.get('window');

/**
 * A production-quality, reusable component that adds pinch-to-zoom and pan
 * functionality to its children, similar to Google Photos.
 *
 * It handles:
 * - Pinch to zoom in and out.
 * - Pan to move the content when zoomed in.
 * - Double-tap to toggle zoom.
 * - Smooth, animated transitions for a professional feel.
 * - Boundary checks to prevent panning outside the content area.
 *
 * @param {object} props
 * @param {React.ReactNode} props.children The content to make zoomable (e.g., an Image or Video).
 */
export function ZoomableMedia({ children }) {
  const scale = useSharedValue(1);
  const focalX = useSharedValue(0);
  const focalY = useSharedValue(0);
  const translateX = useSharedValue(0);
  const translateY = useSharedValue(0);
  const savedTranslateX = useSharedValue(0);
  const savedTranslateY = useSharedValue(0);
  const savedScale = useSharedValue(1);

  const pinchGesture = Gesture.Pinch()
    .onUpdate((event) => {
      // Clamp scale to prevent zooming too far in or out
      scale.value = Math.max(1, Math.min(savedScale.value * event.scale, 4));
    })
    .onEnd(() => {
      // If scale is less than a threshold, snap back to 1
      if (scale.value < 1.2) {
        scale.value = withTiming(1);
        translateX.value = withTiming(0);
        translateY.value = withTiming(0);
        savedTranslateX.value = 0;
        savedTranslateY.value = 0;
      }
      savedScale.value = scale.value;
    });

  const panGesture = Gesture.Pan()
    .onStart(() => {
      savedTranslateX.value = translateX.value;
      savedTranslateY.value = translateY.value;
    })
    .onUpdate((event) => {
      if (scale.value > 1) {
        // Calculate boundaries to prevent panning outside the image
        const maxTranslateX = (screenWidth * (scale.value - 1)) / 2;
        const maxTranslateY = (screenHeight * (scale.value - 1)) / 2;

        const newTranslateX = savedTranslateX.value + event.translationX;
        const newTranslateY = savedTranslateY.value + event.translationY;

        // Clamp translation values within the calculated boundaries
        translateX.value = Math.max(-maxTranslateX, Math.min(maxTranslateX, newTranslateX));
        translateY.value = Math.max(-maxTranslateY, Math.min(maxTranslateY, newTranslateY));
      }
    })
    .onEnd(() => {
      if (scale.value <= 1) {
        translateX.value = withTiming(0);
        translateY.value = withTiming(0);
      }
    });

  const doubleTapGesture = Gesture.Tap()
    .numberOfTaps(2)
    .onStart((event) => {
      if (scale.value > 1) {
        // If already zoomed in, zoom out
        scale.value = withTiming(1);
        translateX.value = withTiming(0);
        translateY.value = withTiming(0);
        savedScale.value = 1;
        savedTranslateX.value = 0;
      } else {
        // If zoomed out, zoom in to a fixed scale (e.g., 2.5x)
        const newScale = 2.5;
        const newFocalX = event.x;
        const newFocalY = event.y;

        // Calculate translation to center the zoom on the tap point
        const newTranslateX = (screenWidth / 2 - newFocalX) * (newScale - 1);
        const newTranslateY = (screenHeight / 2 - newFocalY) * (newScale - 1);

        scale.value = withTiming(newScale);
        translateX.value = withTiming(newTranslateX);
        translateY.value = withTiming(newTranslateY);
        savedScale.value = newScale;
        savedTranslateX.value = newTranslateX;
      }
    });

  const animatedStyle = useAnimatedStyle(() => {
    return {
      transform: [
        { translateX: translateX.value },
        { translateY: translateY.value },
        { scale: scale.value },
      ],
    };
  });

  // Combine gestures for simultaneous handling
  const composedGesture = Gesture.Race(
    doubleTapGesture,
    Gesture.Simultaneous(pinchGesture, panGesture)
  );

  return (
    <GestureDetector gesture={composedGesture}>
      <Animated.View style={[styles.container, animatedStyle]}>
        {children}
      </Animated.View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    width: '100%',
    height: '100%',
    justifyContent: 'center',
    alignItems: 'center',
  },
});


// Example usage in a hypothetical ImageViewer.js
import { Image } from 'expo-image';
import { ZoomableMedia } from './ZoomableMedia'; // Import the new component

export function ImageViewer({ source }) {
  return (
    <ZoomableMedia>
      <Image
        source={source}
        style={{ width: '100%', height: '100%' }}
        contentFit="contain"
      />
    </ZoomableMedia>
  );
}
