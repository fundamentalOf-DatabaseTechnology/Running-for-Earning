import * as ImagePicker from 'expo-image-picker';
import { Platform } from 'react-native';

import {
  confirmEventPhoto,
  presignEventPhoto,
  uploadToPresignedUrl,
  type ConfirmPhotoResult,
} from '@/services/api';

export type PickedImage = {
  uri: string;
  fileName: string;
  contentType: string;
};

export type PickImageResult =
  | { status: 'picked'; image: PickedImage }
  | { status: 'cancelled' }
  | { status: 'denied' };

// The API only signs these types, so anything else is normalised to JPEG.
const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'image/heif': 'heif',
};

const extensionOf = (value: string) => {
  const match = /\.([a-z0-9]+)$/i.exec(value.split('?')[0] ?? '');
  return match ? match[1].toLowerCase() : '';
};

const typeForExtension = (extension: string) => {
  const match = Object.entries(EXTENSIONS).find(([, ext]) => ext === extension);
  return match?.[0] ?? null;
};

function resolveType(asset: ImagePicker.ImagePickerAsset) {
  const mime = asset.mimeType?.toLowerCase();
  if (mime && ALLOWED_TYPES.includes(mime)) return mime;

  const fromUri = typeForExtension(extensionOf(asset.uri));
  if (fromUri) return fromUri;

  return 'image/jpeg';
}

function resolveFileName(asset: ImagePicker.ImagePickerAsset, contentType: string) {
  const fallback = `photo-${Date.now()}.${EXTENSIONS[contentType] ?? 'jpg'}`;
  const name = asset.fileName?.trim();

  if (!name) return fallback;
  return extensionOf(name) ? name : `${name}.${EXTENSIONS[contentType] ?? 'jpg'}`;
}

/** Opens the system photo library and normalises the picked asset. */
export async function pickImageFromLibrary(): Promise<PickImageResult> {
  if (Platform.OS !== 'web') {
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) return { status: 'denied' };
  }

  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsMultipleSelection: false,
    quality: 0.85,
  });

  const asset = result.canceled ? null : result.assets?.[0];
  if (!asset) return { status: 'cancelled' };

  const contentType = resolveType(asset);

  return {
    status: 'picked',
    image: {
      uri: asset.uri,
      fileName: resolveFileName(asset, contentType),
      contentType,
    },
  };
}

/** presign → PUT to R2 → confirm, so the photo lands in the event gallery. */
export async function uploadEventPhoto(
  token: string | null | undefined,
  eventId: string,
  image: PickedImage,
  onProgress?: (fraction: number) => void
): Promise<ConfirmPhotoResult> {
  const presigned = await presignEventPhoto(token, eventId, {
    fileName: image.fileName,
    contentType: image.contentType,
  });

  await uploadToPresignedUrl(presigned.uploadUrl, image, onProgress);

  return confirmEventPhoto(token, eventId, presigned.fileUrl);
}
