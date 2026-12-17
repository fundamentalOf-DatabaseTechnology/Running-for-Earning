import { Ionicons } from '@expo/vector-icons';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useState } from 'react';
import { ActivityIndicator, Platform, StyleSheet, Text, View } from 'react-native';

import { PressableScale } from '@/components/animations';
import type { ThemeColors } from '@/lib/theme';

type QrScannerPanelProps = {
  canScan: boolean;
  colors: ThemeColors;
  isBusy?: boolean;
  onScan: (data: string) => void;
  labels: {
    permission: string;
    grant: string;
    webHint: string;
    cameraUnavailable: string;
  };
};

/** Camera preview with permission + web fallbacks, shared by every QR scanner. */
export default function QrScannerPanel({
  canScan,
  colors,
  isBusy = false,
  onScan,
  labels,
}: QrScannerPanelProps) {
  const [permission, requestPermission] = useCameraPermissions();
  const [cameraFailed, setCameraFailed] = useState(false);

  if (Platform.OS === 'web' || cameraFailed) {
    return (
      <View
        style={[
          styles.cameraFallback,
          { backgroundColor: colors.cardMuted, borderColor: colors.border },
        ]}
      >
        <Ionicons name="qr-code-outline" size={34} color={colors.muted} />
        <Text style={[styles.fallbackText, { color: colors.muted }]}>
          {cameraFailed ? labels.cameraUnavailable : labels.webHint}
        </Text>
      </View>
    );
  }

  if (!permission) {
    return (
      <View
        style={[
          styles.cameraFallback,
          { backgroundColor: colors.cardMuted, borderColor: colors.border },
        ]}
      >
        <ActivityIndicator size="small" color={colors.accent} />
      </View>
    );
  }

  if (!permission.granted) {
    return (
      <View
        style={[
          styles.cameraFallback,
          { backgroundColor: colors.cardMuted, borderColor: colors.border },
        ]}
      >
        <Ionicons name="camera-outline" size={30} color={colors.muted} />
        <Text style={[styles.fallbackText, { color: colors.muted }]}>{labels.permission}</Text>
        <PressableScale
          scaleTo={0.96}
          style={[styles.permissionButton, { backgroundColor: colors.accent }]}
          onPress={requestPermission}
          accessibilityRole="button"
        >
          <Text style={[styles.permissionText, { color: colors.onAccent }]}>{labels.grant}</Text>
        </PressableScale>
      </View>
    );
  }

  return (
    <View style={[styles.cameraWrap, { borderColor: colors.border }]}>
      <CameraView
        style={styles.camera}
        facing="back"
        barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
        onMountError={() => setCameraFailed(true)}
        onBarcodeScanned={canScan ? ({ data }) => onScan(data) : undefined}
      />
      <View style={styles.scanOverlay} pointerEvents="none">
        <View style={[styles.scanFrame, { borderColor: colors.accent }]} />
      </View>

      {isBusy ? (
        <View style={styles.scanBusy}>
          <ActivityIndicator color="#ffffff" />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  cameraWrap: {
    borderRadius: 20,
    borderWidth: 1,
    overflow: 'hidden',
    height: 280,
    backgroundColor: '#000000',
  },
  camera: { flex: 1 },
  scanOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scanFrame: {
    width: 180,
    height: 180,
    borderRadius: 18,
    borderWidth: 2,
  },
  scanBusy: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.35)',
  },
  cameraFallback: {
    borderRadius: 20,
    borderWidth: 1,
    height: 200,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    padding: 24,
  },
  fallbackText: { fontSize: 13, textAlign: 'center', lineHeight: 18 },
  permissionButton: {
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 18,
    marginTop: 4,
  },
  permissionText: { fontSize: 13, fontWeight: '700' },
});
