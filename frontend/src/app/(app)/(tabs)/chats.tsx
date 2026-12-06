import { StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import ChatListScreen from '@/components/ChatListScreen';
import { useTheme } from '@/context/ThemeContext';

/** Messages tab (runners). Third-party users reach the same screen at /chats. */
export default function ChatsTab() {
  const { colors } = useTheme();

  // The tab header is hidden, so this screen owns the status-bar inset.
  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]} edges={['top']}>
      <ChatListScreen />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
});
