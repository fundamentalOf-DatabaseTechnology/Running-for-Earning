import { Redirect, Tabs } from 'expo-router';

import { AppTabBar } from '@/components/AppTabBar';
import { useTheme } from '@/context/ThemeContext';
import { useI18n } from '@/i18n';
import { ROLE_HOME, useAuth } from '@/lib/auth';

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
      tabBar={(props) => <AppTabBar {...props} />}
      screenOptions={{
        headerShown: false,
        animation: 'shift',
        sceneStyle: { backgroundColor: colors.background },
      }}
    >
      <Tabs.Screen name="index" options={{ title: t('tabs.dashboard') }} />
      <Tabs.Screen name="feed" options={{ title: t('feed.title') }} />
      <Tabs.Screen name="chats" options={{ title: t('tabs.chats') }} />
      <Tabs.Screen name="settings" options={{ title: t('tabs.settingsShort') }} />
    </Tabs>
  );
}
