import { Redirect, Stack } from 'expo-router';

import { useTheme } from '@/context/ThemeContext';
import { NotificationProvider } from '@/context/NotificationContext';
import { RunStatusProvider } from '@/context/RunStatusContext';
import { useI18n } from '@/i18n';
import { useAuth } from '@/lib/auth';

export default function AppLayout() {
  const { isAuthenticated, user } = useAuth();
  const { colors } = useTheme();
  const { t } = useI18n();

  // Extra guard on top of the root Stack.Protected: if the token disappears
  // while inside the app (e.g. sign out), send the user back to login.
  if (!isAuthenticated) {
    return <Redirect href="/(auth)/login" />;
  }

  // Runners finish the health-profile step before they reach the dashboard.
  if (user?.role === 'runner' && user.isOnboarded === false) {
    return <Redirect href="/onboarding" />;
  }

  return (
    <NotificationProvider>
      <RunStatusProvider>
        <Stack
        screenOptions={{
          headerStyle: { backgroundColor: colors.card },
          headerTintColor: colors.text,
          headerTitleStyle: { fontWeight: '700' },
          headerShadowVisible: false,
          headerBackButtonDisplayMode: 'minimal',
          animation: 'slide_from_right',
          animationDuration: 260,
          contentStyle: { backgroundColor: colors.background },
        }}
      >
        <Stack.Screen name="(tabs)" options={{ headerShown: false, title: t('tabs.dashboard') }} />
      <Stack.Screen name="admin-home" options={{ title: 'Admin' }} />
      <Stack.Screen name="admin/users" options={{ title: t('admin.usersTitle') }} />
      <Stack.Screen name="third-party-home" options={{ title: t('products.title') }} />
      <Stack.Screen name="redemptions" options={{ title: t('redemptions.title') }} />
      <Stack.Screen name="redeem" options={{ title: t('redeem.title') }} />
      <Stack.Screen
        name="log-run"
        options={{ title: t('logRun.title'), presentation: 'modal', animation: 'slide_from_bottom' }}
      />
      <Stack.Screen name="clubs/index" options={{ title: t('clubs.title') }} />
      <Stack.Screen
        name="clubs/new"
        options={{ title: t('clubs.createTitle'), presentation: 'modal', animation: 'slide_from_bottom' }}
      />
      <Stack.Screen name="clubs/[id]/index" options={{ title: t('clubs.detailTitle') }} />
      <Stack.Screen name="clubs/[id]/requests" options={{ title: t('clubs.requestsTitle') }} />
      <Stack.Screen name="events/index" options={{ title: t('events.title') }} />
      <Stack.Screen
        name="events/new"
        options={{ title: t('events.createTitle'), presentation: 'modal', animation: 'slide_from_bottom' }}
      />
      <Stack.Screen name="events/my" options={{ title: t('events.myTitle') }} />
      <Stack.Screen name="events/[id]/index" options={{ title: t('events.detailTitle') }} />
      <Stack.Screen
        name="comments/[id]"
        options={{ title: t('feed.commentsTitle'), presentation: 'modal', animation: 'slide_from_bottom' }}
      />
      <Stack.Screen
        name="track-run"
        options={{ title: t('track.title'), headerShown: false, animation: 'slide_from_bottom' }}
      />
      <Stack.Screen name="activities/[id]" options={{ title: t('activity.title') }} />
      <Stack.Screen name="achievements" options={{ title: t('achievements.title') }} />
      <Stack.Screen name="heatmap" options={{ title: t('heatmap.title') }} />
      <Stack.Screen
        name="profile/[id]"
        options={{ title: t('profile.title') }}
      />
      <Stack.Screen
        name="profile/edit"
        options={{ title: t('profile.edit'), animation: 'slide_from_bottom' }}
      />
      <Stack.Screen name="profile/connections" options={{ title: t('profile.followers') }} />
      <Stack.Screen name="messages/index" options={{ title: t('chats.title') }} />
      <Stack.Screen name="chats/new" options={{ title: t('chats.newChat') }} />
      <Stack.Screen name="chats/[chatId]" options={{ title: t('chats.title') }} />
      <Stack.Screen name="my-qr" options={{ title: t('myQr.title'), presentation: 'modal', animation: 'slide_from_bottom' }} />
      <Stack.Screen name="scanner" options={{ title: t('scanner.title') }} />
      <Stack.Screen name="notifications" options={{ title: t('notifications.title') }} />
      </Stack>
      </RunStatusProvider>
    </NotificationProvider>
  );
}
