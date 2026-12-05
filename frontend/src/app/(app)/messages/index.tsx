import { Stack } from 'expo-router';

import ChatListScreen from '@/components/ChatListScreen';
import { useI18n } from '@/i18n';

/**
 * Stack twin of the Messages tab, so roles without the tab bar (third party)
 * reach the same inbox. The tab owns `/chats`, so this one lives at `/messages`.
 */
export default function MessagesScreen() {
  const { t } = useI18n();

  return (
    <>
      <Stack.Screen options={{ title: t('chats.title') }} />
      <ChatListScreen />
    </>
  );
}
