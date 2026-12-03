import { Redirect, Stack } from 'expo-router';

import { useTheme } from '@/context/ThemeContext';
import { useI18n } from '@/i18n';
import { useAuth } from '@/lib/auth';

export default function AppLayout() {
  const { isAuthenticated } = useAuth();
  const { colors } = useTheme();
  const { t } = useI18n();

  // Extra guard on top of the root Stack.Protected: if the token disappears
  // while inside the app (e.g. sign out), send the user back to login.
  if (!isAuthenticated) {
    return <Redirect href="/(auth)/login" />;
  }

  return (
    <Stack
      screenOptions={{
        headerStyle: { backgroundColor: colors.card },
        headerTintColor: colors.text,
        contentStyle: { backgroundColor: colors.background },
      }}
    >
      <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
      <Stack.Screen name="admin-home" options={{ title: 'Admin' }} />
      <Stack.Screen name="third-party-home" options={{ title: t('products.title') }} />
      <Stack.Screen name="redemptions" options={{ title: t('redemptions.title') }} />
      <Stack.Screen
        name="log-run"
        options={{ title: t('logRun.title'), presentation: 'modal' }}
      />
    </Stack>
  );
}
