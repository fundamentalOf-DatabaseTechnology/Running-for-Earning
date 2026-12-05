import { Ionicons } from '@expo/vector-icons';
import { Redirect, Tabs } from 'expo-router';
import { useEffect, useState, type ComponentProps } from 'react';
import { Animated, Platform, type ColorValue } from 'react-native';

import { useTheme } from '@/context/ThemeContext';
import { useI18n } from '@/i18n';
import { ROLE_HOME, useAuth } from '@/lib/auth';

type IoniconName = ComponentProps<typeof Ionicons>['name'];

/** Tab icon that springs up slightly when its tab becomes active. */
function TabIcon({
  filled,
  outline,
  focused,
  color,
  size,
}: {
  filled: IoniconName;
  outline: IoniconName;
  focused: boolean;
  color: ColorValue;
  size: number;
}) {
  const [scale] = useState(() => new Animated.Value(focused ? 1.1 : 1));

  useEffect(() => {
    Animated.spring(scale, {
      toValue: focused ? 1.1 : 1,
      speed: 18,
      bounciness: 9,
      useNativeDriver: Platform.OS !== 'web',
    }).start();
  }, [focused, scale]);

  return (
    <Animated.View style={{ transform: [{ scale }] }}>
      <Ionicons name={focused ? filled : outline} size={size} color={color as string} />
    </Animated.View>
  );
}

export default function TabsLayout() {
  const { colors } = useTheme();
  const { t } = useI18n();
  const { user } = useAuth();

  // The tabs belong to the runner experience; other roles have their own
  // screens, so a typed URL (e.g. /feed) must not land them here.
  if (user && user.role !== 'runner') {
    return <Redirect href={ROLE_HOME[user.role] as never} />;
  }

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        animation: 'shift',
        tabBarActiveTintColor: colors.accent,
        tabBarInactiveTintColor: colors.muted,
        tabBarStyle: {
          backgroundColor: colors.card,
          borderTopColor: colors.border,
          height: 72,
          paddingTop: 8,
          paddingBottom: 12,
        },
        tabBarLabelStyle: { fontSize: 11, fontWeight: '600' },
        sceneStyle: { backgroundColor: colors.background },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: t('tabs.dashboard'),
          tabBarIcon: ({ color, size, focused }) => (
            <TabIcon filled="home" outline="home-outline" focused={focused} color={color} size={size} />
          ),
        }}
      />
      <Tabs.Screen
        name="feed"
        options={{
          title: t('feed.title'),
          tabBarIcon: ({ color, size, focused }) => (
            <TabIcon filled="people" outline="people-outline" focused={focused} color={color} size={size} />
          ),
        }}
      />
      <Tabs.Screen
        name="chats"
        options={{
          title: t('chats.title'),
          tabBarIcon: ({ color, size, focused }) => (
            <TabIcon
              filled="chatbubbles"
              outline="chatbubbles-outline"
              focused={focused}
              color={color}
              size={size}
            />
          ),
        }}
      />
      <Tabs.Screen
        name="redeem"
        options={{
          title: t('tabs.redeem'),
          tabBarIcon: ({ color, size, focused }) => (
            <TabIcon filled="gift" outline="gift-outline" focused={focused} color={color} size={size} />
          ),
        }}
      />
      <Tabs.Screen
        name="settings"
        options={{
          title: t('tabs.settings'),
          tabBarIcon: ({ color, size, focused }) => (
            <TabIcon
              filled="settings"
              outline="settings-outline"
              focused={focused}
              color={color}
              size={size}
            />
          ),
        }}
      />
    </Tabs>
  );
}
