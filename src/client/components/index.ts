/**
 * Presentational component library (Sprint 1). Props + callbacks only:
 * no fetch, no API calls, no global state, no router. See README.md.
 */

// Types, constants, helpers
export * from './types';
export * from './constants';
export * from './shared/validation';
export * from './shared/format';
export { cx } from './shared/cx';
export { useCountdown } from './shared/useCountdown';

// Shared primitives
export { Button, type ButtonProps, type ButtonVariant, type ButtonSize } from './shared/Button';
export { TextField, type TextFieldProps } from './shared/TextField';
export { SelectField, type SelectFieldProps, type SelectOption } from './shared/SelectField';
export { Modal, type ModalProps } from './shared/Modal';
export { Badge, type BadgeProps, type BadgeTone } from './shared/Badge';
export { Alert, type AlertProps, type AlertTone } from './shared/Alert';
export { Spinner, type SpinnerProps } from './shared/Spinner';
export { Toggle, type ToggleProps } from './shared/Toggle';
export { EmptyState, type EmptyStateProps } from './shared/EmptyState';
export { ItemImage, type ItemImageProps } from './shared/ItemImage';
export { CopyButton, type CopyButtonProps } from './shared/CopyButton';
export { BrandMark, DEFAULT_APP_NAME, type BrandMarkProps } from './shared/BrandMark';
export { AppShell, type AppShellProps, type AppSection } from './shared/AppShell';

// Auth
export { AuthScreen, type AuthScreenProps, type AuthTab } from './Auth/AuthScreen';
export { LoginForm, type LoginFormProps } from './Auth/LoginForm';
export { RegisterForm, type RegisterFormProps } from './Auth/RegisterForm';
export { PasswordField, type PasswordFieldProps } from './Auth/PasswordField';
export { PasswordPolicyChecklist, type PasswordPolicyChecklistProps } from './Auth/PasswordPolicyChecklist';
export { LockoutBanner, type LockoutBannerProps } from './Auth/LockoutBanner';
export { SessionExpiredNotice, type SessionExpiredNoticeProps } from './Auth/SessionExpiredNotice';
export { AUTH_ERROR_COPY } from './Auth/authErrorCopy';

// Onboarding
export { OnboardingLayout, type OnboardingLayoutProps } from './Onboarding/OnboardingLayout';
export { StepProgress, type StepProgressProps } from './Onboarding/StepProgress';
export { OnboardingCarousel, CAROUSEL_SLIDES, type OnboardingCarouselProps } from './Onboarding/OnboardingCarousel';
export { ProfileForm, type ProfileFormProps } from './Onboarding/ProfileForm';
export { WeeklyGoalSlider, type WeeklyGoalSliderProps } from './Onboarding/WeeklyGoalSlider';
export { PermissionsStep, type PermissionsStepProps } from './Onboarding/PermissionsStep';

// Dashboard
export { ProfileHeader, type ProfileHeaderProps } from './Dashboard/ProfileHeader';
export { WeeklyGoalProgress, type WeeklyGoalProgressProps } from './Dashboard/WeeklyGoalProgress';
export { BalanceCard, type BalanceCardProps } from './Dashboard/BalanceCard';
export { ExpiringSoonBanner, type ExpiringSoonBannerProps } from './Dashboard/ExpiringSoonBanner';
export { LedgerList, type LedgerListProps } from './Dashboard/LedgerList';
export { EditProfileModal, type EditProfileModalProps } from './Dashboard/EditProfileModal';

// Catalog
export { CatalogGrid, type CatalogGridProps } from './Catalog/CatalogGrid';
export { CatalogCard, type CatalogCardProps } from './Catalog/CatalogCard';
export { StockBadge, type StockBadgeProps } from './Catalog/StockBadge';
export { ItemDetailModal, type ItemDetailModalProps } from './Catalog/ItemDetailModal';
export { RedeemButton, type RedeemButtonProps } from './Catalog/RedeemButton';
export { AddressForm, type AddressFormProps } from './Catalog/AddressForm';
export {
  ConfirmRedemptionModal,
  type ConfirmRedemptionModalProps,
  type RedemptionPhase,
} from './Catalog/ConfirmRedemptionModal';
export { getRedeemEligibility, FULFILLMENT_LABEL, type RedeemEligibility } from './Catalog/eligibility';

// Wallet (My Rewards, FR-4.5)
export { WalletList, type WalletListProps, type WalletFilter } from './Wallet/WalletList';
export { WalletVoucherCard, type WalletVoucherCardProps } from './Wallet/WalletVoucherCard';
export { VoucherStatusBadge, type VoucherStatusBadgeProps } from './Wallet/VoucherStatusBadge';
export { VoucherDetail, type VoucherDetailProps } from './Wallet/VoucherDetail';
export { VoucherQrCode, type VoucherQrCodeProps } from './Wallet/VoucherQrCode';
export { MarkUsedConfirmModal, type MarkUsedConfirmModalProps } from './Wallet/MarkUsedConfirmModal';
export { voucherValidityText } from './Wallet/voucherDates';
// Sprint 4 E11: staff voucher validation (the camera <Scanner> is injected by the container via `scannerSlot`).
export {
  StaffVoucherScannerModal,
  STAFF_SCAN_COPY,
  displayScannedValue,
  type StaffVoucherScannerModalProps,
} from './Wallet/StaffVoucherScannerModal';

// Live GPS run (Sprint 4, E9). LiveRunMap imports Leaflet, so ONLY its props type is exported here (erased at
// build time). Load the component itself lazily: lazy(() => import('../components/LiveRun/LiveRunMap')).
export {
  LiveRunScreen,
  LiveRunMapFallback,
  GpsQualityChip,
  LIVE_RUN_COPY,
  getLiveRunErrorView,
  type LiveRunScreenProps,
} from './LiveRun/LiveRunScreen';
export type { LiveRunMapProps } from './LiveRun/LiveRunMap';

// Runs (Sprint 2, E6)
export { RunLogForm, type RunLogFormProps, type RunLogPhase } from './Runs/RunLogForm';
export { LogRunModal, type LogRunModalProps } from './Runs/LogRunModal';
export { RunPreview, type RunPreviewProps } from './Runs/RunPreview';
export { RunSummary, type RunSummaryProps } from './Runs/RunSummary';
export { DurationField, type DurationFieldProps } from './Runs/DurationField';
export { StartDateTimeField, type StartDateTimeFieldProps } from './Runs/StartDateTimeField';
export { getRunErrorCopy, type RunErrorCopy } from './Runs/runErrorCopy';

// Historical maps (Sprint 5, E12). RunRouteMap imports Leaflet, so ONLY its props type is exported here (erased at
// build time). Load the component itself lazily: lazy(() => import('../components/Runs/RunRouteMap')).
export {
  RunDetailModal,
  RunRouteMapFallback,
  RunStatsPanel,
  RUN_DETAIL_COPY,
  type RunDetailModalProps,
  type RunStatsPanelProps,
} from './Runs/RunDetailModal';
export type { RunRouteMapProps } from './Runs/RunRouteMap';
export { MapIcon } from './shared/MapIcon';
