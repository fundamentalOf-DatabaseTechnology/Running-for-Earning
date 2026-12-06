import { LinearGradient } from 'expo-linear-gradient';
import type { ReactNode } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { useTheme } from '@/context/ThemeContext';

type GlassCardProps = {
  children: ReactNode;
  /** Corner radius of the frosted surface. */
  radius?: number;
  /** Applied to the outer view (positioning, margins). */
  style?: StyleProp<ViewStyle>;
  /** Applied to the gradient surface — use it for padding and layout. */
  contentStyle?: StyleProp<ViewStyle>;
};

/**
 * Frosted surface: gradient sheen plus a hairline border, with a soft shadow in
 * light mode only. Deliberately no BlurView - blur is unreliable on web and
 * expensive on Android - so the glass look holds on every platform.
 */
export function GlassCard({ children, radius = 22, style, contentStyle }: GlassCardProps) {
  const { colors, isDark } = useTheme();

  return (
    <View
      style={[
        { borderRadius: radius, shadowColor: colors.shadow },
        isDark ? styles.shadowDark : styles.shadowLight,
        style,
      ]}
    >
      <LinearGradient
        colors={[colors.glassFrom, colors.glassTo] as const}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={[
          styles.surface,
          { borderRadius: radius, borderColor: colors.glassBorder },
          contentStyle,
        ]}
      >
        {children}
      </LinearGradient>
    </View>
  );
}

const styles = StyleSheet.create({
  shadowLight: {
    shadowOpacity: 0.12,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
    elevation: 3,
  },
  shadowDark: {
    shadowOpacity: 0,
    elevation: 0,
  },
  surface: {
    borderWidth: 1,
    overflow: 'hidden',
  },
});
