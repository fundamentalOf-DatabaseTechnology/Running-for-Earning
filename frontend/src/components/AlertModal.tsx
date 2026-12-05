import { Ionicons } from '@expo/vector-icons';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';

import { useTheme } from '@/context/ThemeContext';

type AlertModalProps = {
  visible: boolean;
  title: string;
  message: string;
  /** Label of the single dismiss button; the caller owns the translation. */
  dismissLabel: string;
  onClose: () => void;
  icon?: keyof typeof Ionicons.glyphMap;
  tone?: 'danger' | 'accent';
};

/**
 * Themed blocking alert. `Alert.alert` does nothing on React Native Web, so
 * blocking messages are rendered as a modal instead.
 */
export function AlertModal({
  visible,
  title,
  message,
  dismissLabel,
  onClose,
  icon = 'alert-circle',
  tone = 'danger',
}: AlertModalProps) {
  const { colors } = useTheme();
  const tint = tone === 'danger' ? colors.danger : colors.accent;
  const tintSoft = tone === 'danger' ? colors.dangerSoft : colors.accentSoft;

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <Pressable
          style={styles.dismissArea}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel={dismissLabel}
        />
        <View
          style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}
          accessibilityViewIsModal
          accessibilityRole="alert"
        >
          <View style={[styles.iconBadge, { backgroundColor: tintSoft }]}>
            <Ionicons name={icon} size={26} color={tint} />
          </View>

          <Text style={[styles.title, { color: colors.text }]}>{title}</Text>
          <Text style={[styles.message, { color: colors.muted }]}>{message}</Text>

          <Pressable
            style={({ pressed }) => [
              styles.button,
              { backgroundColor: colors.accent },
              pressed && styles.pressed,
            ]}
            onPress={onClose}
            accessibilityRole="button"
          >
            <Text style={[styles.buttonText, { color: colors.onAccent }]}>{dismissLabel}</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  dismissArea: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  card: {
    width: '100%',
    maxWidth: 420,
    borderRadius: 18,
    borderWidth: 1,
    padding: 18,
    gap: 12,
  },
  iconBadge: {
    width: 48,
    height: 48,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { fontSize: 20, fontWeight: '700', lineHeight: 26 },
  message: { fontSize: 15, lineHeight: 21 },
  button: {
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 13,
    paddingVertical: 13,
    marginTop: 4,
  },
  buttonText: { fontSize: 16, fontWeight: '700' },
  pressed: { opacity: 0.85 },
});
