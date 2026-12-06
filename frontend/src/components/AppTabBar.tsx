import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import type { BottomTabBarProps } from 'expo-router/tabs';
import { useEffect, useState, type ComponentProps, type ReactNode } from 'react';
import {
  Animated,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type ColorValue,
} from 'react-native';

import { GlassCard } from '@/components/GlassCard';
import { useTheme } from '@/context/ThemeContext';
import { useI18n } from '@/i18n';

type IoniconName = ComponentProps<typeof Ionicons>['name'];

const TAB_ICONS: Record<string, { filled: IoniconName; outline: IoniconName }> = {
  index: { filled: 'home', outline: 'home-outline' },
  feed: { filled: 'people', outline: 'people-outline' },
  chats: { filled: 'chatbubbles', outline: 'chatbubbles-outline' },
  settings: { filled: 'settings', outline: 'settings-outline' },
};

/** The run-logging cluster is rendered after this many tabs. */
const ACTION_AFTER_TAB = 2;

const BAR_HEIGHT = 64;
const BAR_INSET = 16;

/** Tab icon that springs up slightly when its tab becomes active. */
function TabIcon({
  filled,
  outline,
  focused,
  color,
}: {
  filled: IoniconName;
  outline: IoniconName;
  focused: boolean;
  color: ColorValue;
}) {
  const [scale] = useState(() => new Animated.Value(focused ? 1.12 : 1));

  useEffect(() => {
    Animated.spring(scale, {
      toValue: focused ? 1.12 : 1,
      speed: 18,
      bounciness: 9,
      useNativeDriver: Platform.OS !== 'web',
    }).start();
  }, [focused, scale]);

  return (
    <Animated.View style={{ transform: [{ scale }] }}>
      <Ionicons name={focused ? filled : outline} size={21} color={color as string} />
    </Animated.View>
  );
}

/**
 * Floating frosted tab bar with the run-logging action built in, replacing the
 * default bottom bar. Press handling mirrors React Navigation's own bar (emit
 * `tabPress`, honour `defaultPrevented`, only navigate when not focused).
 */
export function AppTabBar({ state, descriptors, emitter, navigateToTab, insets }: BottomTabBarProps) {
  const { colors } = useTheme();
  const { t } = useI18n();
  const [isAddOpen, setIsAddOpen] = useState(false);

  const bottomInset = insets?.bottom ?? 0;

  const openScreen = (href: string) => {
    setIsAddOpen(false);
    router.push(href as never);
  };

  // One button, two ways to record a run.
  const addOptions: { key: string; label: string; hint: string; icon: IoniconName; href: string }[] =
    [
      {
        key: 'track',
        label: t('track.title'),
        hint: t('track.addTrackHint'),
        icon: 'navigate-outline',
        href: '/(app)/track-run',
      },
      {
        key: 'log',
        label: t('dashboard.logRun'),
        hint: t('track.addLogHint'),
        icon: 'create-outline',
        href: '/(app)/log-run',
      },
    ];

  const actions = (
    <View key="run-actions" style={styles.actionCluster}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('track.addRun')}
        aria-expanded={isAddOpen}
        onPress={() => setIsAddOpen(true)}
        style={({ pressed }) => [styles.actionSlot, pressed && styles.pressed]}
      >
        <View
          style={[
            styles.actionButton,
            { backgroundColor: colors.accent, shadowColor: colors.accent },
          ]}
        >
          <Ionicons name="add" size={26} color={colors.onAccent} />
        </View>
      </Pressable>

      <Modal
        visible={isAddOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setIsAddOpen(false)}
      >
        <View
          style={[
            styles.sheetBackdrop,
            { paddingBottom: bottomInset + BAR_INSET + BAR_HEIGHT + 12 },
          ]}
        >
          <Pressable
            style={styles.sheetDismiss}
            onPress={() => setIsAddOpen(false)}
            accessibilityRole="button"
            accessibilityLabel={t('track.cancel')}
          />
          <View style={[styles.sheet, { backgroundColor: colors.card, borderColor: colors.glassBorder }]}>
            <LinearGradient
              colors={[colors.glassFrom, colors.glassTo] as const}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 1 }}
              style={styles.sheetSurface}
            >
              <Text style={[styles.sheetTitle, { color: colors.text }]}>{t('track.addRun')}</Text>

              {addOptions.map((option, index) => (
                <Pressable
                  key={option.key}
                  accessibilityRole="button"
                  accessibilityLabel={option.label}
                  onPress={() => openScreen(option.href)}
                  style={({ pressed }) => [
                    styles.sheetOption,
                    index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
                    pressed && styles.pressed,
                  ]}
                >
                  <View style={[styles.sheetIcon, { backgroundColor: colors.accentSoft }]}>
                    <Ionicons name={option.icon} size={19} color={colors.accent} />
                  </View>
                  <View style={styles.sheetText}>
                    <Text style={[styles.sheetLabel, { color: colors.text }]}>{option.label}</Text>
                    <Text style={[styles.sheetHint, { color: colors.muted }]}>{option.hint}</Text>
                  </View>
                  <Ionicons name="chevron-forward" size={16} color={colors.muted} />
                </Pressable>
              ))}
            </LinearGradient>
          </View>
        </View>
      </Modal>
    </View>
  );

  const slots: ReactNode[] = [];
  let actionPlaced = false;

  state.routes.forEach((route, index) => {
    if (index === ACTION_AFTER_TAB) {
      slots.push(actions);
      actionPlaced = true;
    }

    const focused = state.index === index;
    const options = descriptors[route.key].options;
    const label = typeof options.title === 'string' ? options.title : route.name;
    const icons = TAB_ICONS[route.name];

    // Routes without a visual (screens reachable from elsewhere) stay out of the bar.
    if (!icons) {
      return;
    }

    const onPress = () => {
      const event = emitter.emit({
        type: 'tabPress',
        target: route.key,
        canPreventDefault: true,
      });

      if (!focused && !event.defaultPrevented) {
        navigateToTab(route.key);
      }
    };

    slots.push(
      <Pressable
        key={route.key}
        accessibilityRole="tab"
        accessibilityState={{ selected: focused }}
        aria-selected={focused}
        accessibilityLabel={label}
        onPress={onPress}
        onLongPress={() => emitter.emit({ type: 'tabLongPress', target: route.key })}
        style={({ pressed }) => [styles.tab, pressed && styles.pressed]}
      >
        <View style={[styles.iconChip, focused && { backgroundColor: colors.accentSoft }]}>
          <TabIcon
            filled={icons.filled}
            outline={icons.outline}
            focused={focused}
            color={focused ? colors.accent : colors.muted}
          />
        </View>
        <Text
          style={[styles.label, { color: focused ? colors.accent : colors.muted }]}
          numberOfLines={1}
        >
          {label}
        </Text>
      </Pressable>
    );
  });

  if (!actionPlaced) {
    slots.push(actions);
  }

  return (
    <View
      style={[
        styles.container,
        { height: bottomInset + BAR_HEIGHT + BAR_INSET + 8, backgroundColor: colors.background },
      ]}
    >
      <View style={[styles.barWrap, { bottom: bottomInset + BAR_INSET }]}>
        <GlassCard radius={26} style={styles.bar} contentStyle={styles.barContent}>
          {slots}
        </GlassCard>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    justifyContent: 'flex-end',
  },
  barWrap: {
    position: 'absolute',
    left: BAR_INSET,
    right: BAR_INSET,
    alignItems: 'center',
  },
  bar: {
    width: '100%',
    maxWidth: 560,
    height: BAR_HEIGHT,
  },
  barContent: {
    flexDirection: 'row',
    alignItems: 'center',
    height: '100%',
  },
  tab: {
    flex: 1,
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  iconChip: {
    minWidth: 40,
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  label: {
    fontSize: 10,
    fontWeight: '600',
    maxWidth: 62,
  },
  actionCluster: {
    flex: 1.4,
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionSlot: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionButton: {
    width: 46,
    height: 46,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
    shadowOpacity: 0.35,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
  sheetBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    alignItems: 'center',
    justifyContent: 'flex-end',
    paddingHorizontal: 16,
  },
  sheetDismiss: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  sheet: {
    width: '100%',
    maxWidth: 420,
    borderRadius: 22,
    borderWidth: 1,
    overflow: 'hidden',
    // Solid base under the glass gradient so the page behind never bleeds
    // through the labels.
    // The dismiss layer is absolutely positioned and would otherwise paint
    // above this in-flow card on web.
    zIndex: 1,
  },
  sheetSurface: { paddingTop: 14, paddingBottom: 8 },
  sheetTitle: {
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    paddingHorizontal: 18,
    paddingBottom: 6,
  },
  sheetOption: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 14,
    paddingHorizontal: 18,
  },
  sheetIcon: {
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheetText: { flex: 1 },
  sheetLabel: { fontSize: 15, fontWeight: '700' },
  sheetHint: { fontSize: 12, marginTop: 2, lineHeight: 16 },
  pressed: {
    opacity: 0.7,
  },
});
