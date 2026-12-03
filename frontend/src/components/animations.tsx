import { useEffect, useState, type ReactNode } from 'react';
import {
  AccessibilityInfo,
  Animated,
  Easing,
  Platform,
  Pressable,
  StyleSheet,
  type PressableProps,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

// Native driver is not available on React Native Web.
const USE_NATIVE_DRIVER = Platform.OS !== 'web';

type FadeInProps = {
  children: ReactNode;
  /** Milliseconds to wait before starting, used to stagger lists. */
  delay?: number;
  style?: StyleProp<ViewStyle>;
};

const styles = StyleSheet.create({
  page: { flex: 1 },
});

/** Full-screen entrance wrapper for a screen's root ScrollView. */
export function PageFadeIn({ children }: { children: ReactNode }) {
  return <FadeIn style={styles.page}>{children}</FadeIn>;
}

/** Fade + small lift used for page and card entrances. */
export function FadeIn({ children, delay = 0, style }: FadeInProps) {
  const [progress] = useState(() => new Animated.Value(0));
  const [reduceMotion, setReduceMotion] = useState(false);

  useEffect(() => {
    let active = true;

    AccessibilityInfo.isReduceMotionEnabled()
      .then((enabled) => {
        if (active) setReduceMotion(enabled);
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (reduceMotion) {
      progress.setValue(1);
      return;
    }

    const animation = Animated.timing(progress, {
      toValue: 1,
      duration: 280,
      delay,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: USE_NATIVE_DRIVER,
    });

    animation.start();

    return () => animation.stop();
  }, [delay, progress, reduceMotion]);

  return (
    <Animated.View
      style={[
        style,
        {
          opacity: progress,
          transform: [
            {
              translateY: progress.interpolate({
                inputRange: [0, 1],
                outputRange: [14, 0],
              }),
            },
          ],
        },
      ]}
    >
      {children}
    </Animated.View>
  );
}

// Pressable forwards a ref to a View, so it can host an animated transform
// without adding a wrapper that would break row layouts.
const AnimatedPressable = Animated.createAnimatedComponent(
  Pressable
) as unknown as React.ComponentType<PressableProps>;

type PressableScaleProps = PressableProps & {
  /** Scale reached while pressed. */
  scaleTo?: number;
};

/** Pressable that springs down slightly while held. */
export function PressableScale({
  style,
  onPressIn,
  onPressOut,
  scaleTo = 0.96,
  children,
  ...rest
}: PressableScaleProps) {
  const [scale] = useState(() => new Animated.Value(1));
  const [pressed, setPressed] = useState(false);

  const springTo = (toValue: number) =>
    Animated.spring(scale, {
      toValue,
      useNativeDriver: USE_NATIVE_DRIVER,
      speed: 30,
      bounciness: 5,
    }).start();

  // Animated components only accept a plain style, so the state-dependent
  // style is resolved here instead of being handed to Pressable as a callback.
  const resolvedStyle = typeof style === 'function' ? style({ pressed }) : style;

  return (
    <AnimatedPressable
      {...rest}
      onPressIn={(event) => {
        setPressed(true);
        springTo(scaleTo);
        onPressIn?.(event);
      }}
      onPressOut={(event) => {
        setPressed(false);
        springTo(1);
        onPressOut?.(event);
      }}
      style={[resolvedStyle, { transform: [{ scale }] }]}
    >
      {children}
    </AnimatedPressable>
  );
}
