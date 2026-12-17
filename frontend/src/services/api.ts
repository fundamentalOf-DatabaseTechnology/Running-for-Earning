import Constants from 'expo-constants';
import { Platform } from 'react-native';

/**
 * Host of the machine running the backend.
 *
 * - Web: reuse the hostname the page was opened with (localhost or the LAN IP).
 * - Native: Expo exposes the dev machine's address in `hostUri`, which is the
 *   LAN IP when the app is loaded over Wi-Fi, so no edit is needed when the
 *   network changes.
 */
const LAN_IP_FALLBACK = '100.113.198.65';

function resolveApiHost(): string {
  if (typeof window !== 'undefined' && window.location?.hostname) {
    const host = window.location.hostname;
    return host === '127.0.0.1' ? 'localhost' : host;
  }

  const devHost = Constants.expoConfig?.hostUri?.split(':')[0];
  if (devHost && devHost !== 'localhost' && devHost !== '127.0.0.1') {
    return devHost;
  }

  return LAN_IP_FALLBACK;
}

/** Set `EXPO_PUBLIC_API_URL` to pin the API origin (staging, tunnels, prod). */
const ENV_API_URL = process.env.EXPO_PUBLIC_API_URL?.trim().replace(/\/+$/, '');

export const API_BASE_URL = ENV_API_URL || `http://${resolveApiHost()}:5000`;

export type Role = 'admin' | 'runner' | 'third_party';

export type AuthUser = {
  id?: string;
  _id?: string;
  username: string;
  email: string;
  role: Role;
  avatarUrl?: string | null;
  bio?: string;
  isOnboarded?: boolean;
  healthProfile?: HealthProfile | null;
  /** X25519 public key for encrypted chat (null until this device registers one). */
  chatPublicKey?: string | null;
};

export type HealthProfile = {
  age: number;
  gender: 'male' | 'female' | 'other' | 'unspecified';
  weightKg: number;
  heightCm: number;
  weeklyGoalKm: number;
};

export type AuthResponse = {
  token: string;
  role?: Role;
  user: AuthUser;
};

export type RunnerStats = {
  totalRuns: number;
  totalDistanceKm: number;
  totalTimeMinutes: number;
};

export type WeekProgress = {
  startsAt: string;
  endsAt: string;
  runs: number;
  distanceKm: number;
  timeMinutes: number;
  /** 0 when the runner never set a goal. */
  goalKm: number;
  /** 0..1, or null when there is no goal. */
  progress: number | null;
};

export type RunnerStatsResponse = {
  username: string;
  role: Role;
  points: number;
  stats: RunnerStats;
  week?: WeekProgress | null;
};

export type Product = {
  _id: string;
  name: string;
  description?: string;
  imageUrl?: string;
  pointsCost: number;
  stock: number;
  isActive: boolean;
  createdBy?: string | { _id: string; username?: string };
  createdAt: string;
};

export type NewProduct = {
  name: string;
  description?: string;
  imageUrl?: string;
  pointsCost: number;
  stock: number;
};

export type RedemptionStatus = 'active' | 'used' | 'expired';

export type Redemption = {
  _id: string;
  pointsSpent: number;
  status: RedemptionStatus;
  voucherCode: string;
  usedAt: string | null;
  createdAt: string;
  productId: { _id: string; name: string; imageUrl?: string; pointsCost: number } | null;
};

export type RedeemResult = {
  success: boolean;
  replayed: boolean;
  remainingPoints: number;
  redemption: Redemption;
};

/** Derived by the server from distance: < 1 km is a sprint, >= 1 km a run. */
export type ActivityType = 'run' | 'sprint';

const toActivityType = (value: string | null | undefined): ActivityType =>
  value === 'sprint' ? 'sprint' : 'run';

export type LogActivityInput = {
  distanceKm: number;
  durationMinutes: number;
  averagePace?: string;
  routeGeoJSON?: { type: 'LineString'; coordinates: number[][] };
  splits?: { km: number; pace: string }[];
};

/** Lifecycle of a run while the backend processes it out of band. */
export type RunProcessingStatus = 'pending' | 'processing' | 'completed' | 'rejected' | 'failed';

export type LogActivityResult = {
  activityId: string;
  activityType: ActivityType;
  status: RunProcessingStatus;
  /** Points for this run. 0 until the pipeline settles it. */
  earnedPoints: number;
  /** Wallet balance, or null while the run is still queued. */
  points: number | null;
  /** False means the run is queued and points will arrive shortly. */
  settled: boolean;
};

export type ActivityStatusResult = {
  activityId: string;
  activityType?: ActivityType;
  status: RunProcessingStatus;
  earnedPoints: number;
  /** True when a sprint completed after the daily sprint cap was reached. */
  capped?: boolean;
  rejectionReason: string | null;
  processedAt: string | null;
  settled: boolean;
  points: number | null;
};

export type MembershipStatus = 'pending' | 'approved' | 'rejected';
export type OrgRole = 'member' | 'manager' | 'owner';

export type OrganizationSummary = {
  id: string;
  name: string;
  description: string;
  logoUrl: string | null;
  creatorId: string;
  creatorUsername: string;
  memberCount: number;
};

export type OrganizationMemberInfo = {
  id: string;
  userId: string;
  status: MembershipStatus;
  orgRole: OrgRole;
  joinedAt: string;
  username: string;
  avatarUrl: string | null;
};

export type OrganizationDetail = {
  organization: OrganizationSummary;
  members: OrganizationMemberInfo[];
  myStatus: MembershipStatus | null;
  myOrgRole: OrgRole | null;
};

export type NewOrganization = {
  name: string;
  description?: string;
  logoUrl?: string;
};

export type RecentActivity = {
  _id: string;
  distanceKm: number;
  durationMinutes: number;
  averagePace?: string;
  activityType?: ActivityType;
  createdAt: string;
  /** Processing lifecycle; absent on runs created before the async pipeline. */
  status?: RunProcessingStatus;
  earnedPoints?: number;
  sprintCapReached?: boolean;
  rejectionReason?: string | null;
};

type ErrorBody = { message?: string; code?: string };

export class ApiError extends Error {
  status: number;
  /** Machine-readable rejection reason (`code` in the API's error body), if any. */
  code: string | null;

  constructor(message: string, status: number, code: string | null = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

type RequestOptions = {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
  token?: string | null;
};

async function request<TResponse>(
  path: string,
  { method = 'GET', body, token }: RequestOptions = {}
): Promise<TResponse> {
  const headers: Record<string, string> = {};

  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  let response: Response;

  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(
      `Cannot reach the server at ${API_BASE_URL}. Is the backend running?`,
      0
    );
  }

  const text = await response.text();
  const data: unknown = text ? safeParse(text) : null;

  if (!response.ok) {
    const body = data && typeof data === 'object' ? (data as ErrorBody) : null;
    const message =
      body && body.message !== undefined
        ? String(body.message)
        : `Request failed with status ${response.status}`;
    const code = body && typeof body.code === 'string' ? body.code : null;
    throw new ApiError(message, response.status, code);
  }

  return data as TResponse;
}

function safeParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function postJson<TResponse>(
  path: string,
  body: unknown,
  token?: string | null
): Promise<TResponse> {
  return request<TResponse>(path, { method: 'POST', body, token });
}

export function getJson<TResponse>(path: string, token?: string | null): Promise<TResponse> {
  return request<TResponse>(path, { method: 'GET', token });
}

export function putJson<TResponse>(
  path: string,
  body: unknown,
  token?: string | null
): Promise<TResponse> {
  return request<TResponse>(path, { method: 'PUT', body, token });
}

export function delJson<TResponse>(path: string, token?: string | null): Promise<TResponse> {
  return request<TResponse>(path, { method: 'DELETE', token });
}

const EMPTY_STATS: RunnerStats = {
  totalRuns: 0,
  totalDistanceKm: 0,
  totalTimeMinutes: 0,
};

type StatsPayload = {
  username?: string;
  role?: Role;
  points?: number;
  stats?: Partial<RunnerStats>;
  week?: WeekProgress | null;
  user?: {
    username?: string;
    role?: Role;
    points?: number;
    stats?: Partial<RunnerStats>;
  };
};

export async function fetchRunnerStats(
  token?: string | null
): Promise<RunnerStatsResponse> {
  const data = await getJson<StatsPayload>('/api/users/me/stats', token);
  const rawStats = data.stats ?? data.user?.stats ?? {};

  return {
    username: data.username ?? data.user?.username ?? '',
    role: data.role ?? data.user?.role ?? 'runner',
    points: Number(data.points ?? data.user?.points) || 0,
    stats: {
      totalRuns: Number(rawStats.totalRuns) || EMPTY_STATS.totalRuns,
      totalDistanceKm: Number(rawStats.totalDistanceKm) || EMPTY_STATS.totalDistanceKm,
      totalTimeMinutes: Number(rawStats.totalTimeMinutes) || EMPTY_STATS.totalTimeMinutes,
    },
    week: data.week ?? null,
  };
}

export async function fetchRecentActivities(
  token?: string | null
): Promise<RecentActivity[]> {
  const data = await getJson<RecentActivity[] | { activities?: RecentActivity[] }>(
    '/api/activities/recent',
    token
  );

  return Array.isArray(data) ? data : data.activities ?? [];
}

/** One aggregated H3 hexagon from `GET /api/heatmap`. */
export type HeatmapCell = {
  center_lat: number;
  center_lng: number;
  point_count: number;
  user_count: number;
};

export type HeatmapResponse = {
  cells: HeatmapCell[];
  limit: number;
  /** Approximate collection size, used only to report that the view is capped. */
  total: number;
  truncated: boolean;
};

export async function fetchHeatmap(token?: string | null): Promise<HeatmapResponse> {
  const data = await getJson<Partial<HeatmapResponse>>('/api/heatmap', token);

  // The endpoint is generated by the Spark job and is legitimately empty before
  // it has ever run, so a missing `cells` is a normal empty state, not an error.
  const cells = Array.isArray(data.cells) ? data.cells : [];

  return {
    cells: cells.filter(
      (cell): cell is HeatmapCell =>
        typeof cell?.center_lat === 'number' &&
        typeof cell?.center_lng === 'number' &&
        Number.isFinite(cell.center_lat) &&
        Number.isFinite(cell.center_lng)
    ),
    limit: Number(data.limit) || 0,
    total: Number(data.total) || cells.length,
    truncated: Boolean(data.truncated),
  };
}

function unwrapList<T>(data: T[] | { products?: T[]; redemptions?: T[] }): T[] {
  if (Array.isArray(data)) {
    return data;
  }

  return data.products ?? data.redemptions ?? [];
}

export async function fetchProducts(token?: string | null): Promise<Product[]> {
  const data = await getJson<Product[] | { products?: Product[] }>('/api/products', token);
  return unwrapList<Product>(data);
}

export async function fetchMyProducts(token?: string | null): Promise<Product[]> {
  const data = await getJson<Product[] | { products?: Product[] }>(
    '/api/products/mine',
    token
  );
  return unwrapList<Product>(data);
}

export async function createProduct(
  token: string | null | undefined,
  product: NewProduct
): Promise<Product> {
  const data = await postJson<Product | { product: Product }>(
    '/api/products',
    product,
    token
  );

  return 'product' in data ? data.product : data;
}

export function redeemProduct(
  token: string | null | undefined,
  productId: string,
  idempotencyKey: string
): Promise<RedeemResult> {
  return postJson<RedeemResult>(
    '/api/redemptions',
    { productId, idempotencyKey },
    token
  );
}

export async function fetchMyRedemptions(
  token?: string | null
): Promise<Redemption[]> {
  const data = await getJson<Redemption[] | { redemptions?: Redemption[] }>(
    '/api/redemptions/my',
    token
  );

  return unwrapList<Redemption>(data);
}

type LogActivityPayload = {
  activity?: { _id?: string; earnedPoints?: number; status?: RunProcessingStatus };
  activityId?: string;
  activityType?: ActivityType;
  status?: RunProcessingStatus;
  earnedPoints?: number;
  points?: number | null;
  processing?: 'async' | 'inline';
  stats?: Partial<RunnerStats> | null;
};

/**
 * Submits a run. The backend accepts it (202) and settles it asynchronously,
 * so `settled` is false on the normal path and the caller should poll
 * `getActivityStatus` for the awarded points.
 */
export async function logActivity(
  token: string | null | undefined,
  input: LogActivityInput
): Promise<LogActivityResult> {
  const data = await postJson<LogActivityPayload>('/api/activities', input, token);
  const status = data.status ?? data.activity?.status ?? 'completed';

  return {
    activityId: data.activityId ?? data.activity?._id ?? '',
    activityType: toActivityType(data.activityType),
    status,
    earnedPoints: Number(data.earnedPoints ?? data.activity?.earnedPoints) || 0,
    points: typeof data.points === 'number' ? data.points : null,
    settled: status === 'completed' || status === 'rejected',
  };
}

/** Poll target for a queued run; cheap enough to call every couple of seconds. */
export async function getActivityStatus(
  token: string | null | undefined,
  activityId: string
): Promise<ActivityStatusResult> {
  return getJson<ActivityStatusResult>(`/api/activities/${activityId}/status`, token);
}

type OrganizationPayload = {
  _id: string;
  name: string;
  description?: string;
  logoUrl?: string;
  createdBy?: string | { _id?: string; username?: string };
  memberCount?: number;
};

type MemberPayload = {
  _id: string;
  status: MembershipStatus;
  orgRole?: OrgRole;
  joinedAt: string;
  userId?: string | { _id?: string; username?: string; avatarUrl?: string | null };
};

function toOrganizationSummary(organization: OrganizationPayload): OrganizationSummary {
  const creator =
    organization.createdBy && typeof organization.createdBy === 'object'
      ? organization.createdBy
      : null;

  return {
    id: organization._id,
    name: organization.name,
    description: organization.description ?? '',
    logoUrl: organization.logoUrl ?? null,
    creatorId:
      creator?._id ?? (typeof organization.createdBy === 'string' ? organization.createdBy : ''),
    creatorUsername: creator?.username ?? '',
    memberCount: organization.memberCount ?? 0,
  };
}

function toMemberInfo(member: MemberPayload): OrganizationMemberInfo {
  const user = member.userId && typeof member.userId === 'object' ? member.userId : null;

  return {
    id: member._id,
    userId: user?._id ?? '',
    status: member.status,
    orgRole: member.orgRole ?? 'member',
    joinedAt: member.joinedAt,
    username: user?.username ?? '',
    avatarUrl: user?.avatarUrl ?? null,
  };
}

export async function fetchOrganizations(
  token?: string | null
): Promise<OrganizationSummary[]> {
  const data = await getJson<OrganizationPayload[] | { organizations?: OrganizationPayload[] }>(
    '/api/organizations',
    token
  );
  const list = Array.isArray(data) ? data : data.organizations ?? [];

  return list.map(toOrganizationSummary);
}

export async function fetchOrganization(
  token: string | null | undefined,
  id: string
): Promise<OrganizationDetail> {
  const data = await getJson<{
    organization: OrganizationPayload;
    members?: MemberPayload[];
    myStatus?: MembershipStatus | null;
    myOrgRole?: OrgRole | null;
  }>(`/api/organizations/${id}`, token);

  const members = (data.members ?? []).map(toMemberInfo);
  const organization = toOrganizationSummary(data.organization);

  return {
    // The detail endpoint does not send memberCount; the approved member list
    // is authoritative and matches what the list endpoint counts.
    organization: { ...organization, memberCount: data.organization.memberCount ?? members.length },
    members,
    myStatus: data.myStatus ?? null,
    myOrgRole: data.myOrgRole ?? null,
  };
}

export async function createOrganization(
  token: string | null | undefined,
  input: NewOrganization
): Promise<OrganizationSummary> {
  const data = await postJson<{ organization: OrganizationPayload }>(
    '/api/organizations',
    input,
    token
  );

  return toOrganizationSummary(data.organization);
}

export function joinOrganization(
  token: string | null | undefined,
  id: string
): Promise<unknown> {
  return postJson(`/api/organizations/${id}/join`, {}, token);
}

export async function fetchJoinRequests(
  token: string | null | undefined,
  id: string
): Promise<OrganizationMemberInfo[]> {
  const data = await getJson<{ requests?: MemberPayload[] }>(
    `/api/organizations/${id}/requests`,
    token
  );

  return (data.requests ?? []).map(toMemberInfo);
}

export function decideJoinRequest(
  token: string | null | undefined,
  id: string,
  memberId: string,
  status: 'approved' | 'rejected'
): Promise<unknown> {
  return putJson(`/api/organizations/${id}/requests/${memberId}`, { status }, token);
}

/** Owner-only: move a member between "member" and "manager". */
export async function updateOrganizationMemberRole(
  token: string | null | undefined,
  organizationId: string,
  memberId: string,
  orgRole: Extract<OrgRole, 'member' | 'manager'>
): Promise<OrganizationMemberInfo> {
  const data = await putJson<{ member: MemberPayload }>(
    `/api/organizations/${organizationId}/members/${memberId}/role`,
    { orgRole },
    token
  );

  return toMemberInfo(data.member);
}

export function leaveOrganization(
  token: string | null | undefined,
  id: string
): Promise<unknown> {
  return delJson(`/api/organizations/${id}/leave`, token);
}

export type EventCoordinates = {
  latitude: number;
  longitude: number;
};

export type EventPhoto = {
  url: string;
  uploadedBy: string;
  createdAt: string | null;
};

export type EventSummary = {
  id: string;
  title: string;
  description: string;
  date: string;
  location: string;
  distanceKm: number;
  organizationId: string | null;
  organizationName: string | null;
  creatorUsername: string;
  maxParticipants: number;
  participantCount: number;
  isRegistered: boolean;
  coverPhotoUrl: string | null;
  photos: EventPhoto[];
  locationCoordinates: EventCoordinates | null;
};

export type EventParticipantInfo = {
  id: string;
  userId: string;
  username: string;
  avatarUrl: string | null;
};

export type EventDetail = {
  event: EventSummary;
  participants: EventParticipantInfo[];
  myStatus: 'registered' | 'cancelled' | null;
};

type EventPayload = {
  _id: string;
  title: string;
  description?: string;
  date: string;
  location: string;
  distanceKm: number;
  organizationId?: string | { _id?: string; name?: string } | null;
  createdBy?: string | { _id?: string; username?: string };
  maxParticipants?: number;
  participantCount?: number;
  isRegistered?: boolean;
  coverPhotoUrl?: string | null;
  photos?: {
    url?: string;
    uploadedBy?: string | { _id?: string };
    createdAt?: string | null;
  }[];
  locationCoordinates?: {
    type?: string;
    coordinates?: number[] | null;
  } | null;
};

/** GeoJSON stores [longitude, latitude]; the app works with lat/lng objects. */
function toCoordinates(
  geo: EventPayload['locationCoordinates']
): EventCoordinates | null {
  const values = geo?.coordinates;
  if (!Array.isArray(values) || values.length !== 2) return null;

  const [longitude, latitude] = values;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;

  return { latitude, longitude };
}

function toEventPhotos(photos: EventPayload['photos']): EventPhoto[] {
  return (photos ?? []).flatMap((photo) => {
    if (!photo?.url) return [];
    const uploader = typeof photo.uploadedBy === 'object' ? photo.uploadedBy?._id : photo.uploadedBy;

    return [
      {
        url: photo.url,
        uploadedBy: uploader ?? '',
        createdAt: photo.createdAt ?? null,
      },
    ];
  });
}

function toEventSummary(event: EventPayload): EventSummary {
  const org = event.organizationId && typeof event.organizationId === 'object' ? event.organizationId : null;
  const creator = event.createdBy && typeof event.createdBy === 'object' ? event.createdBy : null;

  return {
    id: event._id,
    title: event.title,
    description: event.description ?? '',
    date: event.date,
    location: event.location,
    distanceKm: event.distanceKm,
    organizationId:
      org?._id ?? (typeof event.organizationId === 'string' ? event.organizationId : null),
    organizationName: org?.name ?? null,
    creatorUsername: creator?.username ?? '',
    maxParticipants: event.maxParticipants ?? 0,
    participantCount: event.participantCount ?? 0,
    isRegistered: event.isRegistered ?? false,
    coverPhotoUrl: event.coverPhotoUrl ?? null,
    photos: toEventPhotos(event.photos),
    locationCoordinates: toCoordinates(event.locationCoordinates),
  };
}

export async function fetchEvents(token?: string | null): Promise<EventSummary[]> {
  const data = await getJson<EventPayload[] | { events?: EventPayload[] }>('/api/events', token);
  return (Array.isArray(data) ? data : data.events ?? []).map(toEventSummary);
}

export async function fetchMyEvents(token?: string | null): Promise<EventSummary[]> {
  const data = await getJson<EventPayload[] | { events?: EventPayload[] }>('/api/events/my', token);
  return (Array.isArray(data) ? data : data.events ?? []).map(toEventSummary);
}

export async function fetchEvent(
  token: string | null | undefined,
  id: string
): Promise<EventDetail> {
  const data = await getJson<{
    event: EventPayload;
    participants?: { _id: string; userId?: { _id?: string; username?: string; avatarUrl?: string | null } }[];
    participantCount?: number;
    myStatus?: 'registered' | 'cancelled' | null;
  }>(`/api/events/${id}`, token);

  const participants = (data.participants ?? []).map((row) => ({
    id: row._id,
    userId: row.userId?._id ?? '',
    username: row.userId?.username ?? '',
    avatarUrl: row.userId?.avatarUrl ?? null,
  }));

  const event = toEventSummary(data.event);

  return {
    event: { ...event, participantCount: data.participantCount ?? participants.length },
    participants,
    myStatus: data.myStatus ?? null,
  };
}

export type NewEvent = {
  title: string;
  description?: string;
  date: string;
  location: string;
  distanceKm: number;
  maxParticipants?: number;
  organizationId?: string;
};

export async function createEvent(
  token: string | null | undefined,
  input: NewEvent
): Promise<EventSummary> {
  const data = await postJson<{ event: EventPayload }>('/api/events', input, token);
  return toEventSummary(data.event);
}

export function registerForEvent(
  token: string | null | undefined,
  id: string
): Promise<unknown> {
  return postJson(`/api/events/${id}/register`, {}, token);
}

export function cancelEventRegistration(
  token: string | null | undefined,
  id: string
): Promise<unknown> {
  return delJson(`/api/events/${id}/register`, token);
}

export type PresignedUpload = {
  uploadUrl: string;
  fileUrl: string;
  key: string;
  expiresIn: number;
  /** `r2` uploads go straight to the bucket; `local` hits the dev fallback. */
  mode?: 'r2' | 'local';
};

/** Where an image belongs: profile avatar, product photo or event gallery. */
export type UploadScope = 'avatars' | 'products' | 'events';

export type ConfirmPhotoResult = {
  success: boolean;
  photo: EventPhoto;
  coverPhotoUrl: string | null;
  photoCount: number;
};

/** Asks the API for a short-lived URL the device uploads the image to. */
export function presignUpload(
  token: string | null | undefined,
  input: { fileName: string; contentType: string; scope: UploadScope; eventId?: string }
): Promise<PresignedUpload> {
  return postJson('/api/uploads/presign', input, token);
}

/** Records an uploaded image so it shows up in the gallery. */
export function confirmEventPhoto(
  token: string | null | undefined,
  eventId: string,
  fileUrl: string
): Promise<ConfirmPhotoResult> {
  return postJson(`/api/events/${eventId}/photos/confirm`, { fileUrl }, token);
}

export type DeletePhotoResult = {
  success: boolean;
  coverPhotoUrl: string | null;
  photoCount: number;
  photos: EventPhoto[];
};

/** Removes one photo from an event gallery (creator or admin only). */
export function deleteEventPhoto(
  token: string | null | undefined,
  eventId: string,
  url: string
): Promise<DeletePhotoResult> {
  return request(`/api/events/${eventId}/photos`, { method: 'DELETE', body: { url }, token });
}

/** Clears the signed-in user's avatar and deletes the stored file. */
export function deleteMyAvatar(
  token: string | null | undefined
): Promise<{ success: boolean; avatarUrl: null }> {
  return delJson('/api/users/me/avatar', token);
}

/** Attaches or replaces a vendor's product photo. */
export function setProductImage(
  token: string | null | undefined,
  productId: string,
  imageUrl: string
): Promise<{ success: boolean; product: Product }> {
  return request(`/api/products/${productId}/image`, {
    method: 'PUT',
    body: { imageUrl },
    token,
  });
}

/** Removes a vendor's product photo and deletes the stored file. */
export function deleteProductImage(
  token: string | null | undefined,
  productId: string
): Promise<{ success: boolean; product: Product }> {
  return delJson(`/api/products/${productId}/image`, token);
}

export function updateEventLocation(
  token: string | null | undefined,
  eventId: string,
  coordinates: EventCoordinates
): Promise<unknown> {
  return request(`/api/events/${eventId}/location`, {
    method: 'PUT',
    body: coordinates,
    token,
  });
}

export type UploadFile = {
  uri: string;
  fileName: string;
  contentType: string;
};

/**
 * PUTs a local file straight to R2 with XMLHttpRequest. On native the file URI
 * is streamed natively (no base64 round-trip), which keeps large photos off the
 * JS heap; on web the `blob:` URI is uploaded as a Blob for the same reason.
 */
export function uploadToPresignedUrl(
  uploadUrl: string,
  file: UploadFile,
  onProgress?: (fraction: number) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', uploadUrl);
    xhr.setRequestHeader('Content-Type', file.contentType);

    xhr.upload.onprogress = (progress) => {
      if (onProgress && progress.lengthComputable && progress.total > 0) {
        onProgress(progress.loaded / progress.total);
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve();
        return;
      }
      reject(new ApiError(`Upload failed with status ${xhr.status}`, xhr.status));
    };
    xhr.onerror = () => reject(new ApiError('Cannot reach the upload URL', 0));
    xhr.onabort = () => reject(new ApiError('Upload cancelled', 0));

    if (Platform.OS === 'web') {
      fetch(file.uri)
        .then((response) => response.blob())
        .then((blob) => xhr.send(blob))
        .catch(() => reject(new ApiError('Cannot read the selected image', 0)));
      return;
    }

    xhr.send({ uri: file.uri, name: file.fileName, type: file.contentType } as unknown as Blob);
  });
}

export type ReactionType = 'like' | 'clap' | 'fire';

export type ReactionSummary = {
  reactions: Record<ReactionType, number>;
  reactionCount: number;
  myReaction: ReactionType | null;
};

export type FeedItem = {
  id: string;
  userId: string;
  username: string;
  avatarUrl: string | null;
  distanceKm: number;
  durationMinutes: number;
  averagePace: string | null;
  activityType: ActivityType;
  createdAt: string;
  reactions: Record<ReactionType, number>;
  reactionCount: number;
  commentCount: number;
  myReaction: ReactionType | null;
};

export type FeedPage = {
  items: FeedItem[];
  page: number;
  totalPages: number;
  hasMore: boolean;
  filter: FeedFilter;
};

export type FeedComment = {
  id: string;
  text: string;
  createdAt: string;
  userId: string;
  username: string;
  avatarUrl: string | null;
};

type FeedActivityPayload = {
  _id: string;
  user?: { _id?: string; username?: string; avatarUrl?: string | null } | null;
  distanceKm: number;
  durationMinutes: number;
  averagePace?: string | null;
  activityType?: string | null;
  createdAt: string;
  reactions?: Partial<Record<ReactionType, number>>;
  reactionCount?: number;
  commentCount?: number;
  myReaction?: ReactionType | null;
};

type CommentPayload = {
  _id: string;
  text: string;
  createdAt: string;
  user?: { _id?: string; username?: string; avatarUrl?: string | null } | null;
};

export type FeedFilter = 'following' | 'global';

export async function fetchFeed(
  page: number,
  limit: number,
  token?: string | null,
  filter: FeedFilter = 'following'
): Promise<FeedPage> {
  const data = await getJson<{
    activities?: FeedActivityPayload[];
    page?: number;
    totalPages?: number;
    filter?: FeedFilter;
  }>(`/api/feed?page=${page}&limit=${limit}&filter=${filter}`, token);

  const items = (data.activities ?? []).map((activity) => ({
    id: activity._id,
    userId: activity.user?._id ?? '',
    username: activity.user?.username ?? '',
    avatarUrl: activity.user?.avatarUrl ?? null,
    distanceKm: activity.distanceKm,
    durationMinutes: activity.durationMinutes,
    averagePace: activity.averagePace ?? null,
    activityType: toActivityType(activity.activityType),
    createdAt: activity.createdAt,
    reactions: {
      like: activity.reactions?.like ?? 0,
      clap: activity.reactions?.clap ?? 0,
      fire: activity.reactions?.fire ?? 0,
    },
    reactionCount: activity.reactionCount ?? 0,
    commentCount: activity.commentCount ?? 0,
    myReaction: activity.myReaction ?? null,
  }));

  const totalPages = data.totalPages ?? 1;
  const currentPage = data.page ?? page;

  return {
    items,
    page: currentPage,
    totalPages,
    hasMore: currentPage < totalPages,
    filter: data.filter ?? filter,
  };
}

export function reactToActivity(
  token: string | null | undefined,
  id: string,
  type: ReactionType
): Promise<ReactionSummary> {
  return postJson<ReactionSummary>(`/api/activities/${id}/react`, { type }, token);
}

export async function fetchComments(
  token: string | null | undefined,
  activityId: string
): Promise<FeedComment[]> {
  const data = await getJson<{ comments?: CommentPayload[] }>(
    `/api/activities/${activityId}/comments`,
    token
  );

  return (data.comments ?? []).map((comment) => ({
    id: comment._id,
    text: comment.text,
    createdAt: comment.createdAt,
    userId: comment.user?._id ?? '',
    username: comment.user?.username ?? '',
    avatarUrl: comment.user?.avatarUrl ?? null,
  }));
}

export async function addComment(
  token: string | null | undefined,
  activityId: string,
  text: string
): Promise<FeedComment> {
  const data = await postJson<{ comment: CommentPayload }>(
    `/api/activities/${activityId}/comments`,
    { text },
    token
  );

  return {
    id: data.comment._id,
    text: data.comment.text,
    createdAt: data.comment.createdAt,
    userId: data.comment.user?._id ?? '',
    username: data.comment.user?.username ?? '',
    avatarUrl: data.comment.user?.avatarUrl ?? null,
  };
}

export function deleteComment(
  token: string | null | undefined,
  commentId: string
): Promise<unknown> {
  return delJson(`/api/comments/${commentId}`, token);
}

export type ActivityDetailData = {
  id: string;
  username: string;
  avatarUrl: string | null;
  distanceKm: number;
  durationMinutes: number;
  averagePace: string | null;
  activityType: ActivityType;
  earnedPoints: number;
  status?: RunProcessingStatus;
  sprintCapReached: boolean;
  createdAt: string;
  isOwner: boolean;
};

export type ActivityRoute = {
  routeGeoJSON: { type: string; coordinates: number[][] } | null;
  splits: { km: number; pace: string }[];
};

export async function fetchActivity(
  token: string | null | undefined,
  id: string
): Promise<ActivityDetailData> {
  const data = await getJson<{
    activity: {
      _id: string;
      userId?: { username?: string; avatarUrl?: string | null } | string;
      distanceKm: number;
      durationMinutes: number;
      averagePace?: string | null;
      activityType?: string | null;
      earnedPoints?: number;
      status?: RunProcessingStatus;
      sprintCapReached?: boolean;
      createdAt: string;
    };
    isOwner?: boolean;
  }>(`/api/activities/${id}`, token);

  const user =
    data.activity.userId && typeof data.activity.userId === 'object' ? data.activity.userId : null;

  return {
    id: data.activity._id,
    username: user?.username ?? '',
    avatarUrl: user?.avatarUrl ?? null,
    distanceKm: data.activity.distanceKm,
    durationMinutes: data.activity.durationMinutes,
    averagePace: data.activity.averagePace ?? null,
    activityType: toActivityType(data.activity.activityType),
    earnedPoints: Number(data.activity.earnedPoints) || 0,
    status: data.activity.status,
    sprintCapReached: Boolean(data.activity.sprintCapReached),
    createdAt: data.activity.createdAt,
    isOwner: data.isOwner ?? false,
  };
}

export async function fetchActivityRoute(
  token: string | null | undefined,
  id: string
): Promise<ActivityRoute> {
  const data = await getJson<{
    routeGeoJSON?: { type?: string; coordinates?: number[][] } | null;
    splits?: { km: number; pace: string }[];
  }>(`/api/activities/${id}/route`, token);

  const route = data.routeGeoJSON;
  const coordinates = Array.isArray(route?.coordinates) ? route.coordinates : [];

  return {
    routeGeoJSON:
      route && coordinates.length > 0
        ? { type: route.type ?? 'LineString', coordinates }
        : null,
    splits: data.splits ?? [],
  };
}

export type AdminUser = {
  id: string;
  username: string;
  email: string;
  role: Role;
  points: number;
  totalRuns: number;
  isBanned: boolean;
  bannedAt: string | null;
  createdAt: string;
};

export type AdminUsersPage = {
  users: AdminUser[];
  page: number;
  total: number;
  totalPages: number;
};

export type AdminTrendPoint = {
  /** `YYYY-MM-DD` (UTC day). */
  date: string;
  runs: number;
  distanceKm: number;
};

export type AdminPoints = {
  issued: number;
  redeemed: number;
  outstanding: number;
};

export type AdminRecentUser = {
  id: string;
  username: string;
  role: Role;
  avatarUrl: string | null;
  isBanned: boolean;
  createdAt: string;
};

export type AdminRecentActivity = {
  id: string;
  username: string;
  distanceKm: number;
  durationMinutes: number;
  activityType?: ActivityType;
  createdAt: string;
};

export type AdminRecentRedemption = {
  id: string;
  username: string;
  productName: string;
  pointsSpent: number;
  status: RedemptionStatus;
  createdAt: string;
};

export type AdminStats = {
  totalUsers: number;
  usersByRole: Record<Role, number>;
  totalActivities: number;
  totalDistanceKm: number;
  totalRedemptions: number;
  totalOrganizations: number;
  totalEvents: number;
  bannedUsers: number;
  newUsers7d: number;
  activeVouchers: number;
  upcomingEvents: number;
  pendingClubRequests: number;
  totalProducts: number;
  lowStockProducts: number;
  points: AdminPoints;
  trend: AdminTrendPoint[];
  recentUsers: AdminRecentUser[];
  recentActivities: AdminRecentActivity[];
  recentRedemptions: AdminRecentRedemption[];
};

export function fetchAdminStats(token?: string | null): Promise<AdminStats> {
  return getJson<AdminStats>('/api/admin/stats', token);
}

export async function fetchAdminUsers(
  token: string | null | undefined,
  params: { page: number; limit: number; role?: Role | 'all'; search?: string }
): Promise<AdminUsersPage> {
  const query = new URLSearchParams({ page: String(params.page), limit: String(params.limit) });
  if (params.role && params.role !== 'all') query.set('role', params.role);
  if (params.search?.trim()) query.set('search', params.search.trim());

  const data = await getJson<{
    users?: AdminUser[];
    page?: number;
    total?: number;
    totalPages?: number;
  }>(`/api/admin/users?${query.toString()}`, token);

  return {
    users: data.users ?? [],
    page: data.page ?? params.page,
    total: data.total ?? 0,
    totalPages: data.totalPages ?? 1,
  };
}

export async function updateUserRole(
  token: string | null | undefined,
  id: string,
  role: Role
): Promise<AdminUser> {
  const data = await putJson<{ user: AdminUser }>(`/api/admin/users/${id}/role`, { role }, token);
  return data.user;
}

export async function setUserBanned(
  token: string | null | undefined,
  id: string,
  isBanned: boolean
): Promise<AdminUser> {
  const data = await putJson<{ user: AdminUser }>(`/api/admin/users/${id}/ban`, { isBanned }, token);
  return data.user;
}

export function deleteAdminUser(
  token: string | null | undefined,
  id: string
): Promise<{ success: boolean }> {
  return delJson(`/api/admin/users/${id}`, token);
}

// --- onboarding, badges, organizer scanning ---------------------------------

export type EarnedBadge = {
  id: string;
  name: string;
  description: string;
  iconUrl: string | null;
  eventId: string | null;
  awardedAt: string;
};

type RawBadge = {
  id?: string | null;
  name?: string;
  description?: string;
  iconUrl?: string | null;
  eventId?: string | null;
  awardedAt?: string;
};

const toEarnedBadge = (badge: RawBadge): EarnedBadge => ({
  id: badge.id ?? '',
  name: badge.name ?? 'Badge',
  description: badge.description ?? '',
  iconUrl: badge.iconUrl ?? null,
  eventId: badge.eventId ?? null,
  awardedAt: badge.awardedAt ?? new Date().toISOString(),
});

export async function onboardUser(
  token: string | null | undefined,
  profile: Omit<HealthProfile, 'gender'> & { gender: HealthProfile['gender'] }
): Promise<AuthUser> {
  const data = await putJson<{ success: boolean; user: AuthUser }>(
    '/api/users/onboard',
    profile,
    token
  );

  return data.user;
}

export async function fetchMyBadges(token?: string | null): Promise<EarnedBadge[]> {
  const data = await getJson<{ badges?: RawBadge[] }>('/api/users/me/badges', token);
  return (data.badges ?? []).map(toEarnedBadge);
}

export type ScanResult = {
  success: boolean;
  message: string;
  user: { id: string; username: string; avatarUrl: string | null; registeredForEvent?: boolean };
  badge: { id: string; name: string; awardedAt: string };
  event: { id: string; title: string; date: string };
};

export function scanUser(
  token: string | null | undefined,
  scannedUserId: string,
  eventId: string
): Promise<ScanResult> {
  return postJson<ScanResult>('/api/organizer/scan-user', { scannedUserId, eventId }, token);
}

// --- user profiles & follows ------------------------------------------------

export type UserProfile = {
  id: string;
  username: string;
  avatarUrl: string | null;
  bio: string;
  role: Role;
  createdAt: string;
  healthProfile: HealthProfile | null;
  stats: RunnerStats;
  badges: EarnedBadge[];
  followersCount: number;
  followingCount: number;
  isFollowing: boolean;
  isSelf: boolean;
  /** Only present on your own profile (private). */
  points?: number;
};

export type ProfileUpdate = {
  bio?: string;
  avatarUrl?: string | null;
  healthProfile?: Partial<HealthProfile>;
};

type RawProfile = {
  id?: string;
  username?: string;
  avatarUrl?: string | null;
  bio?: string;
  role?: Role;
  createdAt?: string;
  healthProfile?: Partial<HealthProfile> | null;
  stats?: Partial<RunnerStats>;
  badges?: RawBadge[];
  followersCount?: number;
  followingCount?: number;
  isFollowing?: boolean;
  isSelf?: boolean;
  points?: number;
};

export async function fetchUserProfile(
  token: string | null | undefined,
  userId: string
): Promise<UserProfile> {
  const data = await getJson<{ profile: RawProfile }>(`/api/users/${userId}/profile`, token);
  const profile = data.profile ?? {};
  const health = profile.healthProfile;

  return {
    id: profile.id ?? userId,
    username: profile.username ?? '',
    avatarUrl: profile.avatarUrl ?? null,
    bio: profile.bio ?? '',
    role: profile.role ?? 'runner',
    createdAt: profile.createdAt ?? new Date().toISOString(),
    healthProfile: health
      ? {
          age: Number(health.age) || 0,
          gender: health.gender ?? 'unspecified',
          weightKg: Number(health.weightKg) || 0,
          heightCm: Number(health.heightCm) || 0,
          weeklyGoalKm: Number(health.weeklyGoalKm) || 0,
        }
      : null,
    stats: {
      totalRuns: Number(profile.stats?.totalRuns) || 0,
      totalDistanceKm: Number(profile.stats?.totalDistanceKm) || 0,
      totalTimeMinutes: Number(profile.stats?.totalTimeMinutes) || 0,
    },
    badges: (profile.badges ?? []).map(toEarnedBadge),
    followersCount: Number(profile.followersCount) || 0,
    followingCount: Number(profile.followingCount) || 0,
    isFollowing: profile.isFollowing === true,
    isSelf: profile.isSelf === true,
    points: typeof profile.points === 'number' ? profile.points : undefined,
  };
}

export async function updateMyProfile(
  token: string | null | undefined,
  update: ProfileUpdate
): Promise<AuthUser> {
  const data = await putJson<{ success: boolean; user: AuthUser }>(
    '/api/users/me/profile',
    update,
    token
  );

  return data.user;
}

export type FollowResult = {
  success: boolean;
  isFollowing: boolean;
  followersCount: number;
};

export function followUser(
  token: string | null | undefined,
  userId: string
): Promise<FollowResult> {
  return postJson<FollowResult>(`/api/users/${userId}/follow`, {}, token);
}

export function unfollowUser(
  token: string | null | undefined,
  userId: string
): Promise<FollowResult> {
  return delJson<FollowResult>(`/api/users/${userId}/unfollow`, token);
}

export type ConnectionUser = {
  id: string;
  username: string;
  avatarUrl: string | null;
};

async function fetchConnections(
  token: string | null | undefined,
  userId: string,
  type: 'followers' | 'following'
): Promise<ConnectionUser[]> {
  const data = await getJson<{ users?: { id?: string; username?: string; avatarUrl?: string | null }[] }>(
    `/api/users/${userId}/${type}`,
    token
  );

  return (data.users ?? [])
    .filter((user) => Boolean(user.id))
    .map((user) => ({
      id: user.id ?? '',
      username: user.username ?? '',
      avatarUrl: user.avatarUrl ?? null,
    }));
}

export function fetchFollowers(
  token: string | null | undefined,
  userId: string
): Promise<ConnectionUser[]> {
  return fetchConnections(token, userId, 'followers');
}

export function fetchFollowing(
  token: string | null | undefined,
  userId: string
): Promise<ConnectionUser[]> {
  return fetchConnections(token, userId, 'following');
}

export type ChatUser = {
  id: string;
  username: string;
  avatarUrl: string | null;
  chatPublicKey: string | null;
};

export type ChatKind = 'direct' | 'group' | 'organization';

/** Opaque encrypted message; only the participants' devices can open it. */
export type ChatEnvelope = {
  scheme: string;
  ciphertext: string;
  nonce: string;
  senderKey: string;
  wrappedKey: string;
  keyNonce: string;
};

/** Groups wrap one random content key per member instead of a single one. */
export type ChatKeyWrap = {
  userId: string;
  key: string;
  nonce: string;
};

export type GroupEnvelope = {
  scheme: string;
  ciphertext: string;
  nonce: string;
  senderKey: string;
  wrappedKeys: ChatKeyWrap[];
};

export type ChatLastMessage = {
  id: string;
  text: string | null;
  senderId: string | null;
  createdAt: string | null;
  // Envelope fields are kept for messages written by older clients.
  scheme?: string;
  ciphertext?: string | null;
  nonce?: string | null;
  senderKey?: string | null;
  wrappedKey?: string | null;
  keyNonce?: string | null;
  wrappedKeys?: ChatKeyWrap[];
};

export type ChatSummary = {
  id: string;
  kind: ChatKind;
  name: string | null;
  organizationId: string | null;
  createdBy: string | null;
  participants: ChatUser[];
  participantCount: number;
  otherUser: ChatUser | null;
  lastMessage: ChatLastMessage | null;
  updatedAt: string | null;
};

export type ChatMessage = {
  id: string;
  chatId: string;
  senderId: string | null;
  sender: ChatUser | null;
  text: string | null;
  readBy: string[];
  createdAt: string | null;
  // Envelope fields are kept for messages written by older clients.
  scheme?: string;
  ciphertext?: string | null;
  nonce?: string | null;
  senderKey?: string | null;
  wrappedKey?: string | null;
  keyNonce?: string | null;
  wrappedKeys?: ChatKeyWrap[];
};

/** Someone you follow who follows you back — the only 1:1 chat candidates. */
export type ChatContact = {
  id: string;
  username: string;
  avatarUrl: string | null;
  chatId: string | null;
};

/** A club the caller can run a chat for (owner or manager). */
export type ChatOrganization = {
  id: string;
  name: string;
  logoUrl: string | null;
  orgRole: string;
  chatId: string | null;
};

type ChatPayload = {
  id?: string;
  kind?: ChatKind;
  name?: string | null;
  organizationId?: string | null;
  createdBy?: string | null;
  participants?: ChatUser[];
  participantCount?: number;
  otherUser?: ChatUser | null;
  lastMessage?: ChatLastMessage | null;
  updatedAt?: string | null;
};

type MessagePayload = {
  id?: string;
  chatId?: string;
  senderId?: string | null;
  sender?: ChatUser | null;
  text?: string | null;
  scheme?: string;
  ciphertext?: string | null;
  nonce?: string | null;
  senderKey?: string | null;
  wrappedKey?: string | null;
  keyNonce?: string | null;
  wrappedKeys?: ChatKeyWrap[];
  readBy?: string[];
  createdAt?: string | null;
};

function toChatSummary(chat: ChatPayload): ChatSummary {
  return {
    id: chat.id ?? '',
    kind: chat.kind ?? 'direct',
    name: chat.name ?? null,
    organizationId: chat.organizationId ?? null,
    createdBy: chat.createdBy ?? null,
    participants: chat.participants ?? [],
    participantCount: chat.participantCount ?? (chat.participants ?? []).length,
    otherUser: chat.otherUser ?? null,
    lastMessage: chat.lastMessage ?? null,
    updatedAt: chat.updatedAt ?? null,
  };
}

function toChatMessage(message: MessagePayload): ChatMessage {
  return {
    id: message.id ?? '',
    chatId: message.chatId ?? '',
    senderId: message.senderId ?? message.sender?.id ?? null,
    sender: message.sender ?? null,
    text: message.text ?? null,
    readBy: message.readBy ?? [],
    createdAt: message.createdAt ?? null,
  };
}

export async function fetchChats(token?: string | null): Promise<ChatSummary[]> {
  const data = await getJson<{ chats?: ChatPayload[] }>('/api/chats', token);
  return (data.chats ?? []).map(toChatSummary);
}

export async function fetchChat(
  token: string | null | undefined,
  chatId: string
): Promise<ChatSummary> {
  const data = await getJson<{ chat: ChatPayload }>(`/api/chats/${chatId}`, token);
  return toChatSummary(data.chat);
}

/** Mutual follows, so "new chat" only offers people who can reply. */
export async function fetchChatContacts(
  token?: string | null
): Promise<ChatContact[]> {
  const data = await getJson<{ contacts?: ChatContact[] }>('/api/chats/contacts', token);
  return data.contacts ?? [];
}

/** Clubs the caller owns or manages — the only ones they can start a chat for. */
export async function fetchChatOrganizations(
  token?: string | null
): Promise<ChatOrganization[]> {
  const data = await getJson<{ organizations?: ChatOrganization[] }>(
    '/api/chats/organizations',
    token
  );
  return data.organizations ?? [];
}

/** Opens the 1-on-1 room with a user; the API reuses it when it exists. */
export async function openChat(
  token: string | null | undefined,
  recipientId: string
): Promise<ChatSummary> {
  const data = await postJson<{ chat: ChatPayload }>('/api/chats', { recipientId }, token);
  return toChatSummary(data.chat);
}

export async function createGroupChat(
  token: string | null | undefined,
  name: string,
  memberIds: string[]
): Promise<ChatSummary> {
  const data = await postJson<{ chat: ChatPayload }>(
    '/api/chats/group',
    { name, memberIds },
    token
  );
  return toChatSummary(data.chat);
}

/** Owners/managers open the club room; every approved member is added. */
export async function openOrganizationChat(
  token: string | null | undefined,
  organizationId: string
): Promise<ChatSummary> {
  const data = await postJson<{ chat: ChatPayload }>(
    '/api/chats/organization',
    { organizationId },
    token
  );
  return toChatSummary(data.chat);
}

export async function fetchChatMessages(
  token: string | null | undefined,
  chatId: string
): Promise<ChatMessage[]> {
  const data = await getJson<{ messages?: MessagePayload[] }>(
    `/api/chats/${chatId}/messages`,
    token
  );
  return (data.messages ?? []).map(toChatMessage);
}

export async function sendChatMessage(
  token: string | null | undefined,
  chatId: string,
  text: string
): Promise<ChatMessage> {
  const data = await postJson<{ message: MessagePayload }>(
    `/api/chats/${chatId}/messages`,
    { text },
    token
  );
  return toChatMessage(data.message);
}

/**
 * Publishes this device's X25519 public key. `rotate` explicitly replaces a
 * key registered elsewhere (self-healing after app data was wiped or on a new
 * device); without it the server refuses to replace an existing key.
 */
export function registerChatKey(
  token: string | null | undefined,
  chatPublicKey: string,
  options?: { rotate?: boolean }
): Promise<{ success: boolean; chatPublicKey: string; rotated?: boolean }> {
  return putJson(
    '/api/users/me/chat-key',
    options?.rotate ? { chatPublicKey, rotate: true } : { chatPublicKey },
    token
  );
}

export type NotificationType = 'comment' | 'badge' | 'redemption' | 'message' | 'system';

export type AppNotification = {
  id: string;
  type: NotificationType;
  title: string;
  body: string;
  data: Record<string, string>;
  readAt: string | null;
  createdAt: string | null;
};

export type NotificationInbox = {
  notifications: AppNotification[];
  unreadCount: number;
};

type NotificationPayload = {
  id?: string;
  type?: NotificationType;
  title?: string;
  body?: string;
  data?: Record<string, string>;
  readAt?: string | null;
  createdAt?: string | null;
};

function toNotification(payload: NotificationPayload): AppNotification {
  return {
    id: payload.id ?? '',
    type: payload.type ?? 'system',
    title: payload.title ?? '',
    body: payload.body ?? '',
    data: payload.data ?? {},
    readAt: payload.readAt ?? null,
    createdAt: payload.createdAt ?? null,
  };
}

export async function fetchNotifications(
  token: string | null | undefined
): Promise<NotificationInbox> {
  const data = await getJson<{ notifications?: NotificationPayload[]; unreadCount?: number }>(
    '/api/notifications',
    token
  );

  return {
    notifications: (data.notifications ?? []).map(toNotification),
    unreadCount: data.unreadCount ?? 0,
  };
}

export async function markNotificationRead(
  token: string | null | undefined,
  id: string
): Promise<AppNotification> {
  const data = await putJson<{ notification: NotificationPayload }>(
    `/api/notifications/${id}/read`,
    {},
    token
  );

  return toNotification(data.notification);
}

export async function markAllNotificationsRead(
  token: string | null | undefined
): Promise<number> {
  const data = await putJson<{ updated?: number }>('/api/notifications/read-all', {}, token);
  return data.updated ?? 0;
}

/** Stores (or clears, with null) this device's push token on the account. */
export function registerDeviceToken(
  token: string | null | undefined,
  deviceToken: string | null
): Promise<{ success: boolean; deviceToken: string | null }> {
  return postJson('/api/users/device-token', { deviceToken }, token);
}
