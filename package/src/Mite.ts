import * as Device from 'expo-device'
import { BugReporter, type ReportPath } from './BugReporter'
import { type CaptureOptions, ErrorTracker, type SendOutcome } from './ErrorTracker'
import { navigationTracker } from './NavigationTracker'
import { OfflineQueue } from './OfflineQueue'
import { triageContext } from './TriageContext'
import { assistiveTech } from './a11y/assistiveTech'
import type { AccessibilityScanResult, AccessibilityScanner } from './a11y/scan/scanner'
import type { ScanPayload } from './a11y/scan/types'
import type {
  Announcement,
  AnnouncementsResponse,
  CreateFeatureRequestPayload,
  CreateFeatureRequestResponse,
  FeatureRequest,
  FeatureRequestVotesResponse,
  GetAnnouncementsOptions,
  GetReleasesOptions,
  IdentifyUserPayload,
  IdentifyUserResponse,
  MiteAnnouncementsApi,
  MiteConfig,
  MiteErrorEvent,
  MiteErrorsApi,
  MiteFeaturesApi,
  MiteFeedbackApi,
  MiteIdentityStorage,
  MiteQuotaRefusal,
  MiteReleasesApi,
  MiteStoreReviewApi,
  MiteUserApi,
  Release,
  ReleasesResponse,
  ReportWirePayload,
  SendFeedbackInput,
  SubmitBugReportPayload,
  SubmitBugResult,
  VoteFeatureRequestPayload,
  VoteFeatureRequestResponse,
} from './types'
import { type BuildInfo, getBuildInfo } from './utils/buildInfo'
import { ApiClient, quietStatuses } from './utils/client'
import { type FlatStringRecord, normalizeDeviceInfo } from './utils/deviceInfo'
import { generateAnonymousId } from './utils/identity'
import { trackUnhandledRejections } from './utils/rejectionTracking'
import { resolveIdentityStorage } from './utils/storage'
import { isStoreReviewAvailable, requestStoreReview } from './utils/storeReview'

const IDENTITY_STORAGE_KEY = '@mite/sdk-identity'
const LAST_SEEN_RELEASE_STORAGE_KEY = '@mite/sdk-last-seen-release'
const SEEN_ANNOUNCEMENTS_STORAGE_KEY = '@mite/sdk-seen-announcements'
// Announcements are ephemeral, so the seen list only needs to cover the
// recent past. The cap keeps the stored JSON from growing forever.
const MAX_SEEN_ANNOUNCEMENT_IDS = 100

interface PersistedIdentityState {
  anonymousId: string
  userIdentifier?: string
  identificationOptOut: boolean
}

function getDeviceInfo(): FlatStringRecord {
  const deviceTypeMap: Record<number, string> = {
    0: 'UNKNOWN',
    1: 'PHONE',
    2: 'TABLET',
    3: 'DESKTOP',
    4: 'TV',
  }

  return normalizeDeviceInfo({
    brand: Device.brand,
    designName: Device.designName,
    deviceName: Device.deviceName,
    deviceType: deviceTypeMap[Device.deviceType ?? 0] ?? 'UNKNOWN',
    deviceYearClass: Device.deviceYearClass,
    isDevice: Device.isDevice,
    manufacturer: Device.manufacturer,
    modelId: Device.modelId,
    modelName: Device.modelName,
    osName: Device.osName,
    osVersion: Device.osVersion,
    osBuildId: Device.osBuildId,
    osInternalBuildId: Device.osInternalBuildId,
    osBuildFingerprint: Device.osBuildFingerprint,
    platformApiLevel: Device.platformApiLevel,
    productName: Device.productName,
    supportedCpuArchitectures: Device.supportedCpuArchitectures,
    totalMemory: Device.totalMemory,
  })
}

function subscribeToBackground(onBackground: () => void): { remove(): void } | null {
  try {
    const { AppState } = require('react-native') as {
      AppState?: {
        addEventListener?: (
          type: 'change',
          listener: (state: string) => void,
        ) => { remove(): void }
      }
    }
    return (
      AppState?.addEventListener?.('change', state => {
        if (state === 'background' || state === 'inactive') onBackground()
      }) ?? null
    )
  } catch {
    return null
  }
}

/** Maps the camelCase SDK input to the snake_case body the API takes. */
function toFeedbackWire(input: SendFeedbackInput): ReportWirePayload {
  const attachments = [
    ...(input.screenshot ? [{ uri: input.screenshot }] : []),
    ...(input.attachments ?? []),
  ]
  return {
    kind: input.type ?? 'other',
    title: input.title,
    description: input.message,
    steps_to_reproduce: input.steps,
    expected_behavior: input.expected,
    actual_behavior: input.actual,
    reporter_name: input.reporter?.name,
    reporter_email: input.reporter?.email,
    environment: input.context,
    attachments: attachments.length > 0 ? attachments : undefined,
    ...(input.includeAssistiveTech === false ? { assistive_tech: null } : {}),
  }
}

export class Mite {
  /** Anything a user sends, from a bug to a question. */
  readonly feedback: MiteFeedbackApi
  /** The public feature request board. */
  readonly features: MiteFeaturesApi
  /** Errors your code caught. Uncaught errors and rejections are sent for you. */
  readonly errors: MiteErrorsApi
  /** Who is using the app. */
  readonly user: MiteUserApi
  readonly releases: MiteReleasesApi
  readonly announcements: MiteAnnouncementsApi
  readonly storeReview: MiteStoreReviewApi

  private deviceInfo: FlatStringRecord
  private buildInfo: BuildInfo
  private apiClient: ApiClient
  private bugReporter: BugReporter
  private apiKey?: string
  private config: MiteConfig
  private offlineQueue: OfflineQueue | null = null
  private errorTracker: ErrorTracker | null = null
  private appStateSubscription: { remove(): void } | null = null
  private initialized = false
  private identityStorage: MiteIdentityStorage
  private hasPersistentIdentityStorage: boolean
  private identityReady: Promise<void>
  private currentAnonymousId: string
  private currentUserIdentifier?: string
  private identificationOptOut: boolean
  /**
   * The last report quota refusal. While it is set, `submitBug` refuses
   * locally instead of sending a request that cannot succeed. Not persisted,
   * so an app restart costs at most one wasted request.
   */
  private reportQuotaRefusal: MiteQuotaRefusal | null = null
  /**
   * Bumped by every call that changes who the user is. A call that awaits
   * the network applies its result only if no later call has run since.
   */
  private identityVersion = 0
  private accessibilityScanner: AccessibilityScanner | null = null
  /** Whether the plan tracks scans. Null until the platform has answered. */
  private scanTracking: Promise<boolean> | null = null

  constructor(config: MiteConfig) {
    this.config = config
    this.apiKey = config.apiKey
    this.currentAnonymousId = config.anonymousId ?? generateAnonymousId()
    this.identificationOptOut = config.identificationOptOut ?? false
    const identityStorage = resolveIdentityStorage(config.identityStorage)
    this.identityStorage = identityStorage.storage
    this.hasPersistentIdentityStorage = identityStorage.isPersistent
    this.deviceInfo = getDeviceInfo()
    this.buildInfo = getBuildInfo()
    this.apiClient = new ApiClient({
      baseUrl: config.endpoint,
      timeout: config.timeout || 5000,
      maxRetries: config.retries,
    })

    if (this.apiKey) {
      this.apiClient.updateHeaders({
        Authorization: `Bearer ${this.apiKey}`,
      })
    }

    this.bugReporter = new BugReporter({
      deviceInfo: this.deviceInfo,
      apiClient: this.apiClient,
    })
    navigationTracker.configure({
      enabled: config.enableNavigationBreadcrumbs !== false,
      maxBreadcrumbs: config.maxNavigationBreadcrumbs,
    })
    if (this.apiKey && config.enableErrorTracking !== false) {
      this.errorTracker = new ErrorTracker({
        send: events => this.sendErrorEvents(events),
        contextFor: () => this.errorContext(),
        storage: this.identityStorage,
        ignoreErrors: config.ignoreErrors,
        beforeSend: config.beforeSendError,
      })
    }
    triageContext.start({
      captureUncaughtErrors: config.captureUncaughtErrors !== false,
      errorSink: (error, options) => this.errorTracker?.capture(error, options),
    })
    assistiveTech.start()
    // Also started here, not only in init(), so an app that never calls
    // init() still reports rejections the way it reports uncaught errors.
    this.trackRejections()
    this.identityReady = this.hydrateIdentityState()

    // Plain objects of bound functions over the same internals as the 1.0.0
    // methods, so each area autocompletes on its own.
    this.feedback = {
      send: input => this.submitReport(toFeedbackWire(input), '/api/v1/feedback'),
    }
    this.features = {
      list: () => this.getFeatureRequests(),
      request: ({ title, description, author }) =>
        this.createFeatureRequest({
          title,
          description,
          author_email: author.email,
          author_name: author.name,
        }),
      vote: id => this.voteFeatureRequest({ feature_request_id: id }),
      myVotes: () => this.getFeatureRequestVotes(),
    }
    this.errors = {
      capture: (error, options) => triageContext.recordError(error, options),
      flush: () => this.flushErrors(),
    }
    const mite = this
    this.user = {
      identify: (id, options = {}) =>
        this.identify({
          user_identifier: id,
          email: options.email,
          name: options.name,
          isPaying: options.isPaying,
          metadata: options.traits,
        }),
      reset: () => this.logout(),
      optOut: () => this.setIdentificationOptOut(true),
      optIn: () => this.setIdentificationOptOut(false),
      get id() {
        return mite.currentUserIdentifier
      },
      get anonymousId() {
        return mite.currentAnonymousId
      },
      get isOptedOut() {
        return mite.identificationOptOut
      },
    }
    this.releases = {
      list: options => this.getReleases(options),
      lastSeen: () => this.getLastSeenReleaseVersion(),
      markSeen: version => this.setLastSeenReleaseVersion(version),
    }
    this.announcements = {
      list: options => this.getAnnouncements(options),
      markSeen: id => this.markAnnouncementSeen(id),
      seenIds: () => this.getSeenAnnouncementIds(),
      clearSeen: () => this.clearSeenAnnouncements(),
    }
    this.storeReview = {
      isAvailable: () => isStoreReviewAvailable(),
      request: () => requestStoreReview(),
    }
  }

  /**
   * Initialize the SDK. Sets up offline queue.
   * Call this once after creating the Mite instance.
   */
  init(): void {
    if (this.initialized) {
      console.warn('[Mite] SDK already initialized')
      return
    }

    const enableOfflineQueue = this.config.enableOfflineQueue !== false

    if (enableOfflineQueue) {
      this.offlineQueue = new OfflineQueue(
        this.apiClient,
        undefined,
        refusal => {
          // A queued report can meet a quota refusal long after the call that
          // created it returned. Report it through the same channel, and close
          // the gate so the next call sends nothing that cannot succeed.
          this.rememberReportQuotaRefusal(refusal)
          this.notifyQuotaExceeded(refusal)
        },
        data => this.applyOptOutToQueued(data),
      )
      console.log('[Mite] Offline queue enabled')
    }

    if (this.errorTracker) {
      const tracker = this.errorTracker
      void this.ensureIdentityReady().then(() => tracker.restore())
      this.trackRejections()
      this.appStateSubscription = subscribeToBackground(() => {
        void this.errorTracker?.flush()
      })
    }

    this.initialized = true
    console.log('[Mite] SDK initialized')
    if (!this.hasPersistentIdentityStorage) {
      console.warn(
        '[Mite] No persistent identity storage configured. Anonymous IDs will reset on full app reload. Pass identityStorage (for example AsyncStorage) to persist users across launches.',
      )
    }
    void this.syncIdentityState().catch(() => {
      // Ignore startup identity failures. Later identify calls and bug reports
      // will continue to use the latest local identity state.
    })
  }

  /** Swaps the listener when already installed, so calling it again is safe. */
  private trackRejections(): void {
    if (this.errorTracker && this.config.captureUnhandledRejections !== false) {
      trackUnhandledRejections(rejection =>
        this.errorTracker?.capture(rejection, { handled: false }),
      )
    }
  }

  /**
   * Tear down the SDK. Clears queues.
   */
  destroy(): void {
    if (this.offlineQueue) {
      this.offlineQueue.destroy()
      this.offlineQueue = null
    }

    triageContext.stop()
    assistiveTech.stop()
    trackUnhandledRejections(null)
    this.errorTracker?.destroy()
    this.appStateSubscription?.remove()
    this.appStateSubscription = null
    this.reportQuotaRefusal = null
    this.initialized = false
  }

  /**
   * Record an error the app caught. It is sent to Mite, grouped with every
   * other occurrence of the same error, and triaged; the latest one is also
   * attached to bug reports. Useful inside a catch block.
   *
   * @deprecated Use `mite.errors.capture(error)`. Removed in 2.0.
   */
  recordError(error: unknown, options?: CaptureOptions): void {
    triageContext.recordError(error, options)
  }

  /**
   * Alias of `recordError`.
   *
   * @deprecated Use `mite.errors.capture(error)`. Removed in 2.0.
   */
  captureError(error: unknown, options?: CaptureOptions): void {
    triageContext.recordError(error, options)
  }

  /**
   * Send captured errors now rather than on the next batch.
   *
   * @deprecated Use `mite.errors.flush()`. Removed in 2.0.
   */
  async flushErrors(): Promise<void> {
    await this.errorTracker?.flush()
  }

  /**
   * Submit a bug report to the server.
   *
   * The result tells you what happened. `ok: false` means the account is over
   * a plan limit and the server made no report. A quota refusal does not
   * throw, because it is an expected state and not a fault. Network faults and
   * bad configuration still throw.
   *
   * If the request fails with a network error and the offline queue is
   * enabled, the report is queued for a later retry. A quota refusal is never
   * queued and never retried.
   *
   * @deprecated Use `mite.feedback.send({ type: 'bug', ... })`. Removed in 2.0.
   */
  async submitBug(
    payload: Omit<SubmitBugReportPayload, 'appId' | 'deviceInfo'>,
  ): Promise<SubmitBugResult> {
    return await this.submitReport(payload, '/api/v1/bug-reports')
  }

  private async submitReport(
    payload: ReportWirePayload,
    path: ReportPath,
  ): Promise<SubmitBugResult> {
    this.requireApiKey('submit bug reports')

    const gated = this.getActiveReportQuotaRefusal()
    if (gated) {
      // The account is out of reports and the period has not turned over.
      // Send nothing.
      this.notifyQuotaExceeded(gated)
      return { ok: false, refusal: gated }
    }

    await this.ensureIdentityReady()
    const payloadWithIdentity = this.buildBugReportPayload(payload)

    try {
      const result = await this.bugReporter.sendBugReportToServer(payloadWithIdentity, {
        includeDefaultDeviceInfo: !this.identificationOptOut,
        path,
      })

      if (!result.ok) {
        this.rememberReportQuotaRefusal(result.refusal)
        this.notifyQuotaExceeded(result.refusal)
      } else if (result.droppedAttachments) {
        console.warn(
          `[Mite] ${result.droppedAttachments.count} attachment(s) were dropped: ${result.droppedAttachments.refusal.message}`,
        )
        this.notifyQuotaExceeded(result.droppedAttachments.refusal)
      }

      return result
    } catch (err) {
      if (this.offlineQueue && this.isNetworkError(err)) {
        const { attachments, ...payloadWithoutAttachments } = payloadWithIdentity
        const queuedPayload: Record<string, unknown> = {
          ...payloadWithoutAttachments,
        }

        if (!this.identificationOptOut) {
          queuedPayload.device_info = normalizeDeviceInfo(
            payloadWithIdentity.device_info ?? this.deviceInfo,
          )
        }

        this.offlineQueue.enqueue('post', path, {
          ...queuedPayload,
        })
        if (attachments && attachments.length > 0) {
          console.warn(
            '[Mite] Attachments cannot be uploaded while offline and were dropped from the queued bug report',
          )
        }
        console.log('[Mite] Bug report queued for retry')
      }
      throw err
    }
  }

  /**
   * Identify an end user in your application.
   * Uses the current anonymous identifier automatically when needed.
   *
   * @deprecated Use `mite.user.identify(id, options)`. Removed in 2.0.
   */
  async identify(payload: IdentifyUserPayload): Promise<IdentifyUserResponse> {
    this.requireApiKey('identify users')
    await this.ensureIdentityReady()
    const version = ++this.identityVersion
    const payloadWithIdentity = this.buildIdentifyPayload(payload)

    const response = await this.apiClient.post<IdentifyUserResponse>('/api/v1/identify', {
      ...payloadWithIdentity,
    })

    this.currentAnonymousId = payloadWithIdentity.anonymous_id
    if (this.identificationOptOut) {
      this.currentUserIdentifier = undefined
    } else if (version === this.identityVersion) {
      // Skipped when logout() or another identify() ran during the request:
      // the later call decides who the user is.
      this.currentUserIdentifier = payloadWithIdentity.user_identifier
    }
    await this.persistIdentityState()

    return response
  }

  /**
   * Remove the identified user while keeping the anonymous id stable.
   *
   * @deprecated Use `mite.user.reset()`. Removed in 2.0.
   */
  async logout(): Promise<void> {
    await this.ensureIdentityReady()
    const version = ++this.identityVersion
    const previousUserIdentifier = this.currentUserIdentifier
    this.currentUserIdentifier = undefined

    try {
      await this.persistIdentityState()
    } catch (err) {
      if (version === this.identityVersion) {
        this.currentUserIdentifier = previousUserIdentifier
      }
      throw err
    }

    void this.syncIdentityState().catch(() => {
      // Ignore logout sync failures. Local state has already been updated.
    })
  }

  /**
   * Toggle whether identified data should be sent to Mite.
   *
   * @deprecated Use `mite.user.optOut() or mite.user.optIn()`. Removed in 2.0.
   */
  async setIdentificationOptOut(optedOut: boolean): Promise<void> {
    await this.ensureIdentityReady()
    const version = ++this.identityVersion
    const previousOptOut = this.identificationOptOut
    const previousUserIdentifier = this.currentUserIdentifier
    this.identificationOptOut = optedOut

    if (optedOut) {
      this.currentUserIdentifier = undefined
    }

    try {
      await this.persistIdentityState()
    } catch (err) {
      if (version === this.identityVersion) {
        this.identificationOptOut = previousOptOut
        this.currentUserIdentifier = previousUserIdentifier
      }
      throw err
    }

    void this.syncIdentityState().catch(() => {
      // Ignore preference sync failures. Local privacy state is already applied.
    })
  }

  /**
   * Fetch published releases for the application
   *
   * @deprecated Use `mite.releases.list()`. Removed in 2.0.
   */
  async getReleases(options: GetReleasesOptions = {}): Promise<Release[]> {
    const apiKey = this.requireApiKey('fetch releases')

    const params = new URLSearchParams()
    if (options.platform) {
      params.append('platform', options.platform)
    }
    if (options.limit) {
      params.append('limit', options.limit.toString())
    }

    const queryString = params.toString()
    const url = `/api/v1/releases${queryString ? `?${queryString}` : ''}`

    const response = await this.apiClient.get<ReleasesResponse>(url, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
    })

    return response.releases
  }

  /**
   * Fetch currently active announcements for the application, newest first.
   * Only published announcements inside their schedule window are returned.
   *
   * @deprecated Use `mite.announcements.list()`. Removed in 2.0.
   */
  async getAnnouncements(options: GetAnnouncementsOptions = {}): Promise<Announcement[]> {
    const apiKey = this.requireApiKey('fetch announcements')

    const params = new URLSearchParams()
    if (options.platform) {
      params.append('platform', options.platform)
    }
    if (options.limit) {
      params.append('limit', options.limit.toString())
    }

    const queryString = params.toString()
    const url = `/api/v1/announcements${queryString ? `?${queryString}` : ''}`

    const response = await this.apiClient.get<AnnouncementsResponse>(url, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
    })

    return response.announcements
  }

  /**
   * Get the ids of announcements this device has already seen.
   * Returns an empty list when nothing has been seen or storage fails.
   *
   * @deprecated Use `mite.announcements.seenIds()`. Removed in 2.0.
   */
  async getSeenAnnouncementIds(): Promise<string[]> {
    try {
      const raw = await this.identityStorage.getItem(SEEN_ANNOUNCEMENTS_STORAGE_KEY)
      if (!raw) {
        return []
      }
      const parsed: unknown = JSON.parse(raw)
      if (!Array.isArray(parsed)) {
        return []
      }
      return parsed.filter((id): id is string => typeof id === 'string')
    } catch {
      return []
    }
  }

  /**
   * Persist an announcement id as seen so it is not shown again on this device.
   *
   * @deprecated Use `mite.announcements.markSeen(id)`. Removed in 2.0.
   */
  async markAnnouncementSeen(id: string): Promise<void> {
    try {
      const seen = await this.getSeenAnnouncementIds()
      if (seen.includes(id)) {
        return
      }
      const next = [...seen, id].slice(-MAX_SEEN_ANNOUNCEMENT_IDS)
      await this.identityStorage.setItem(
        SEEN_ANNOUNCEMENTS_STORAGE_KEY,
        JSON.stringify(next),
      )
    } catch {
      console.warn('[Mite] Failed to persist the seen announcements')
    }
  }

  /**
   * Forget every seen announcement, so active announcements show again.
   *
   * @deprecated Use `mite.announcements.clearSeen()`. Removed in 2.0.
   */
  async clearSeenAnnouncements(): Promise<void> {
    try {
      await this.identityStorage.removeItem(SEEN_ANNOUNCEMENTS_STORAGE_KEY)
    } catch {
      console.warn('[Mite] Failed to clear the seen announcements')
    }
  }

  /**
   * Fetch feature requests for the current application.
   *
   * @deprecated Use `mite.features.list()`. Removed in 2.0.
   */
  async getFeatureRequests(): Promise<FeatureRequest[]> {
    this.requireApiKey('fetch feature requests')

    const response = await this.apiClient.get<{
      requests: FeatureRequest[]
    }>('/api/v1/feature-requests')

    return response.requests
  }

  /**
   * Create a feature request for the current application.
   * The request is tied to the SDK's identified/anonymous end user.
   *
   * @deprecated Use `mite.features.request({ title, author: { email } })`. Removed in 2.0.
   */
  async createFeatureRequest(
    payload: CreateFeatureRequestPayload,
  ): Promise<CreateFeatureRequestResponse> {
    this.requireApiKey('create feature requests')
    await this.ensureIdentityReady()

    const body: Record<string, unknown> = {
      title: payload.title.trim(),
      description: payload.description?.trim() ?? '',
      author_email: payload.author_email.trim().toLowerCase(),
      anonymous_id: payload.anonymous_id ?? this.currentAnonymousId,
    }

    if (payload.author_name?.trim()) {
      body.author_name = payload.author_name.trim()
    }

    if (!this.identificationOptOut) {
      const user_identifier = payload.user_identifier ?? this.currentUserIdentifier
      if (user_identifier) {
        body.user_identifier = user_identifier
      }
    }

    return await this.apiClient.post<CreateFeatureRequestResponse>(
      '/api/v1/feature-requests',
      body,
    )
  }

  /**
   * Toggle a vote on a feature request for the current application.
   * The vote is tied to the SDK's identified/anonymous end user.
   *
   * @deprecated Use `mite.features.vote(id)`. Removed in 2.0.
   */
  async voteFeatureRequest(
    payload: VoteFeatureRequestPayload,
  ): Promise<VoteFeatureRequestResponse> {
    this.requireApiKey('vote on feature requests')
    await this.ensureIdentityReady()

    const body: Record<string, unknown> = {
      feature_request_id: payload.feature_request_id,
      anonymous_id: payload.anonymous_id ?? this.currentAnonymousId,
    }

    if (!this.identificationOptOut) {
      const user_identifier = payload.user_identifier ?? this.currentUserIdentifier
      if (user_identifier) {
        body.user_identifier = user_identifier
      }
      if (payload.voter_email?.trim()) {
        body.voter_email = payload.voter_email.trim().toLowerCase()
      }
    }

    return await this.apiClient.post<VoteFeatureRequestResponse>(
      '/api/v1/feature-requests/vote',
      body,
    )
  }

  /**
   * Fetch the feature requests already voted on by the SDK's
   * identified/anonymous end user, or by an email address when provided.
   *
   * @deprecated Use `mite.features.myVotes()`. Removed in 2.0.
   */
  async getFeatureRequestVotes(voterEmail?: string): Promise<string[]> {
    this.requireApiKey('fetch feature request votes')
    await this.ensureIdentityReady()

    const params = new URLSearchParams()

    if (voterEmail?.trim()) {
      params.append('voter_email', voterEmail.trim().toLowerCase())
    } else {
      params.append('anonymous_id', this.currentAnonymousId)
      if (!this.identificationOptOut && this.currentUserIdentifier) {
        params.append('user_identifier', this.currentUserIdentifier)
      }
    }

    const response = await this.apiClient.get<FeatureRequestVotesResponse>(
      `/api/v1/feature-requests/votes?${params.toString()}`,
    )

    return response.featureRequestIds
  }

  /**
   * Check whether the native store review dialog can be requested.
   * Requires the optional expo-store-review peer dependency.
   *
   * @deprecated Use `mite.storeReview.isAvailable()`. Removed in 2.0.
   */
  async isStoreReviewAvailable(): Promise<boolean> {
    return await isStoreReviewAvailable()
  }

  /**
   * Request the native store review dialog (App Store / Play Store).
   * Resolves to true when the request was made. Safely no-ops and resolves
   * to false when the optional expo-store-review peer dependency is missing.
   *
   * @deprecated Use `mite.storeReview.request()`. Removed in 2.0.
   */
  async requestStoreReview(): Promise<boolean> {
    return await requestStoreReview()
  }

  /**
   * Get the app version last acknowledged by the "What's New" widget.
   * Returns null when no version has been seen yet.
   *
   * @deprecated Use `mite.releases.lastSeen()`. Removed in 2.0.
   */
  async getLastSeenReleaseVersion(): Promise<string | null> {
    try {
      return await this.identityStorage.getItem(LAST_SEEN_RELEASE_STORAGE_KEY)
    } catch {
      return null
    }
  }

  /**
   * Persist the app version acknowledged by the "What's New" widget.
   *
   * @deprecated Use `mite.releases.markSeen(version)`. Removed in 2.0.
   */
  async setLastSeenReleaseVersion(version: string): Promise<void> {
    try {
      await this.identityStorage.setItem(LAST_SEEN_RELEASE_STORAGE_KEY, version)
    } catch {
      console.warn('[Mite] Failed to persist the last seen release version')
    }
  }

  /**
   * Scan the current screen for accessibility problems now and print them in
   * the dev console, even if this screen was already scanned this session. On
   * paid plans the findings also go to the Mite dashboard. Needs
   * `accessibilityScan={{ enabled: true }}` on MiteProvider; resolves to null
   * otherwise.
   *
   * @param screen Name to file the findings under. Defaults to the current
   * screen from navigation tracking.
   */
  async scanScreen(screen?: string): Promise<AccessibilityScanResult | null> {
    if (!this.accessibilityScanner) {
      console.warn(
        '[Mite] Accessibility scan is not enabled. Pass accessibilityScan={{ enabled: __DEV__ }} to MiteProvider.',
      )
      return null
    }
    return await this.accessibilityScanner.scan({ screen, force: true })
  }

  /** @internal Called by MiteProvider when the scan is enabled. */
  attachAccessibilityScanner(scanner: AccessibilityScanner): () => void {
    this.accessibilityScanner = scanner
    return () => {
      if (this.accessibilityScanner === scanner) this.accessibilityScanner = null
    }
  }

  /**
   * @internal Ask the platform whether the app's plan tracks scans. The request
   * carries the API key and nothing about the scan. A definite answer holds for
   * the session; a network failure counts as no, and the next scan asks again.
   */
  tracksAccessibilityScans(): Promise<boolean> {
    if (!this.apiKey) return Promise.resolve(false)
    if (this.scanTracking) return this.scanTracking
    const answer = this.apiClient
      .get<{ tracking?: boolean }>(
        '/api/v1/accessibility/access',
        quietStatuses([403, 404]),
      )
      .then(
        access => access?.tracking === true,
        err => {
          const status = (err as { response?: { status?: number } })?.response?.status
          const definite =
            status !== undefined && status >= 400 && status < 500 && status !== 429
          if (!definite && this.scanTracking === answer) this.scanTracking = null
          return false
        },
      )
    this.scanTracking = answer
    return answer
  }

  /** @internal Upload one scan (A11Y-2.3). True when the platform stored it. */
  async sendAccessibilityScan(
    payload: ScanPayload,
    screenshotUri: string | null,
  ): Promise<boolean> {
    let screenshotStorageId: string | undefined
    if (screenshotUri) {
      try {
        screenshotStorageId = await this.bugReporter.uploadScreenshot(screenshotUri)
      } catch {
        // Best effort. The findings matter more than the picture.
      }
    }

    try {
      await this.apiClient.post(
        '/api/v1/accessibility/scans',
        {
          ...payload,
          ...(this.buildInfo.app_version
            ? { app_version: this.buildInfo.app_version }
            : {}),
          ...(screenshotStorageId ? { screenshot_storage_id: screenshotStorageId } : {}),
        },
        quietStatuses([403]),
      )
      return true
    } catch (err) {
      const response = (
        err as { response?: { status?: number; data?: { error?: string } } }
      )?.response
      if (response?.status === 403) {
        // The plan changed mid-session. Keep later scans on the device.
        this.scanTracking = Promise.resolve(false)
        console.warn(
          `[Mite] Accessibility findings are no longer uploaded: ${response.data?.error ?? 'your plan or API key does not allow it.'}`,
        )
      } else {
        console.warn('[Mite] Accessibility scan upload failed:', err)
      }
      return false
    }
  }

  /**
   * Manually flush the offline queue.
   */
  async flushOfflineQueue(): Promise<void> {
    if (this.offlineQueue) {
      await this.offlineQueue.flush()
    }
  }

  /**
   * Get the number of pending requests in the offline queue.
   */
  get pendingRequestCount(): number {
    return this.offlineQueue?.pendingCount ?? 0
  }

  /** @deprecated Use `mite.user.anonymousId`. Removed in 2.0. */
  get anonymousId(): string {
    return this.currentAnonymousId
  }

  /**
   * The currently identified end user, when one exists.
   *
   * @deprecated Use `mite.user.id`. Removed in 2.0.
   */
  get userIdentifier(): string | undefined {
    return this.currentUserIdentifier
  }

  /**
   * Resolves once persisted identity state has been restored from storage.
   * Await this before reading identity getters on app startup.
   */
  async whenIdentityReady(): Promise<void> {
    await this.identityReady
  }

  /** @deprecated Use `mite.user.isOptedOut`. Removed in 2.0. */
  get isIdentificationOptedOut(): boolean {
    return this.identificationOptOut
  }

  /**
   * Close the gate, but only when the refusal says when it should open again.
   * The gate saves a request that cannot succeed. It must never be the reason
   * a report is lost, so a refusal with no reset time does not close it.
   */
  /**
   * Everything an error carries besides itself, read at capture time so the
   * route and trail are the ones the user was on. Identity is stamped at send
   * time instead, once the persisted identity has loaded.
   */
  private errorContext(): Omit<
    MiteErrorEvent,
    'name' | 'message' | 'stack' | 'is_fatal' | 'handled' | 'occurred_at'
  > {
    const { last_error_message, last_error_stack, ...environment } =
      triageContext.snapshot()
    const trail = navigationTracker.getTrail()
    return {
      ...this.buildInfo,
      ...(this.identificationOptOut ? {} : { device_info: this.deviceInfo }),
      ...(Object.keys(environment).length > 0 ? { environment } : {}),
      ...(trail.length > 0 ? { navigation_trail: trail } : {}),
    }
  }

  private async sendErrorEvents(events: MiteErrorEvent[]): Promise<SendOutcome> {
    await this.ensureIdentityReady()
    const identity = {
      anonymous_id: this.currentAnonymousId,
      ...(this.identificationOptOut || !this.currentUserIdentifier
        ? {}
        : { user_identifier: this.currentUserIdentifier }),
    }
    const stamped = events.map(
      ({ user_identifier: _user, anonymous_id: _anonymous, device_info, ...rest }) => ({
        ...rest,
        ...identity,
        // An event captured before the user opted out still loses its device.
        ...(device_info && !this.identificationOptOut ? { device_info } : {}),
      }),
    )
    try {
      await this.apiClient.post('/api/v1/errors', { events: stamped })
      return 'sent'
    } catch (err) {
      const status = (err as { response?: { status?: number } })?.response?.status
      if (typeof status === 'number' && status >= 400 && status < 500 && status !== 429) {
        console.warn(
          `[Mite] Dropped ${events.length} error event(s): server said ${status}`,
        )
        return 'drop'
      }
      return 'retry'
    }
  }

  /**
   * A queued report was built under the opt-out setting of its time. Before a
   * retry, drop what identifies the user if they have opted out since, the
   * same way error events lose their identity at send time.
   */
  private applyOptOutToQueued(data: unknown): unknown {
    if (!this.identificationOptOut || !data || typeof data !== 'object') return data
    const {
      user_identifier: _user,
      reporter_name: _name,
      reporter_email: _email,
      device_info: _device,
      assistive_tech: _assistiveTech,
      ...rest
    } = data as Record<string, unknown>
    return rest
  }

  private rememberReportQuotaRefusal(refusal: MiteQuotaRefusal): void {
    if (refusal.code !== 'REPORT_QUOTA_EXCEEDED') return
    if (typeof refusal.quota.resetsAt !== 'number') return

    this.reportQuotaRefusal = refusal
  }

  /**
   * The report quota refusal that is still in force, if any. The gate opens
   * again once the billing period turns over.
   */
  private getActiveReportQuotaRefusal(): MiteQuotaRefusal | null {
    const refusal = this.reportQuotaRefusal
    if (!refusal) return null

    const resetsAt = refusal.quota.resetsAt
    if (typeof resetsAt !== 'number' || Date.now() >= resetsAt) {
      this.reportQuotaRefusal = null
      return null
    }

    return refusal
  }

  private notifyQuotaExceeded(refusal: MiteQuotaRefusal): void {
    try {
      this.config.onQuotaExceeded?.(refusal)
    } catch (err) {
      console.error('[Mite] onQuotaExceeded handler threw:', err)
    }
  }

  private isNetworkError(err: unknown): boolean {
    if (err && typeof err === 'object' && 'code' in err) {
      const code = (err as { code: string }).code
      return code === 'ERR_NETWORK' || code === 'ECONNABORTED' || code === 'ETIMEDOUT'
    }
    return false
  }

  private requireApiKey(action: string): string {
    const apiKey = this.apiKey

    if (!apiKey) {
      throw new Error(
        `[Mite] API key is required to ${action}. Please provide apiKey in MiteConfig.`,
      )
    }

    return apiKey
  }

  private async hydrateIdentityState(): Promise<void> {
    let storedState: string | null

    try {
      storedState = await this.identityStorage.getItem(IDENTITY_STORAGE_KEY)
    } catch {
      // The read failed, so we do not know what is on disk. Returning here keeps
      // whatever is stored intact so a later launch can still recover the real
      // anonymous id, at the cost of this session using a throwaway one.
      this.handleIdentityStorageFailure('read')
      return
    }

    if (storedState) {
      try {
        const parsed = JSON.parse(storedState) as Partial<PersistedIdentityState>

        if (!this.config.anonymousId && parsed.anonymousId) {
          this.currentAnonymousId = parsed.anonymousId
        }

        if (
          typeof parsed.identificationOptOut === 'boolean' &&
          this.config.identificationOptOut === undefined
        ) {
          this.identificationOptOut = parsed.identificationOptOut
        }

        if (parsed.userIdentifier) {
          this.currentUserIdentifier = parsed.userIdentifier
        }
      } catch {
        // The stored payload is unreadable and cannot be recovered, so fall
        // through and replace it with current state.
      }
    }

    try {
      await this.persistIdentityState()
    } catch {
      this.handleIdentityStorageFailure('write')
    }
  }

  /**
   * Called when identity storage was configured but did not work. The anonymous
   * id is not durable for this session, so this app launch will look like a new
   * end user to the backend.
   */
  private handleIdentityStorageFailure(operation: 'read' | 'write'): void {
    this.hasPersistentIdentityStorage = false

    const consequence =
      operation === 'read'
        ? 'This launch is reported as a new anonymous user.'
        : 'This launch and every later launch are reported as new anonymous users.'

    console.warn(
      `[Mite] Identity storage ${operation} failed. ${consequence} Check the identityStorage adapter passed to new Mite().`,
    )
  }

  private async persistIdentityState(): Promise<void> {
    const state: PersistedIdentityState = {
      anonymousId: this.currentAnonymousId,
      identificationOptOut: this.identificationOptOut,
      ...(this.identificationOptOut || !this.currentUserIdentifier
        ? {}
        : { userIdentifier: this.currentUserIdentifier }),
    }

    await this.identityStorage.setItem(IDENTITY_STORAGE_KEY, JSON.stringify(state))
  }

  private async ensureIdentityReady(): Promise<void> {
    await this.identityReady
  }

  private buildIdentifyPayload(
    payload: IdentifyUserPayload,
  ): IdentifyUserPayload & { anonymous_id: string } {
    const anonymous_id = payload.anonymous_id ?? this.currentAnonymousId

    if (this.identificationOptOut) {
      return { anonymous_id }
    }

    const user_identifier = payload.user_identifier ?? this.currentUserIdentifier
    const appVersion = payload.app_version ?? this.buildInfo.app_version
    const metadata =
      payload.isPaying === undefined
        ? payload.metadata
        : { ...payload.metadata, is_paying: payload.isPaying }

    return {
      anonymous_id,
      ...(user_identifier ? { user_identifier } : {}),
      ...(payload.email ? { email: payload.email } : {}),
      ...(payload.name ? { name: payload.name } : {}),
      ...(appVersion ? { app_version: appVersion } : {}),
      ...(metadata ? { metadata } : {}),
      device_info: normalizeDeviceInfo(payload.device_info ?? this.deviceInfo),
    }
  }

  private buildBugReportPayload(payload: ReportWirePayload): ReportWirePayload {
    const {
      anonymous_id: providedAnonymousId,
      user_identifier: providedUserIdentifier,
      reporter_name: _reporterName,
      reporter_email: _reporterEmail,
      device_info: _deviceInfo,
      navigation_trail: providedTrail,
      environment: providedEnvironment,
      assistive_tech: providedAssistiveTech,
      ...rest
    } = payload
    for (const field of ['priority', 'status', 'assigned_to', 'assignee']) {
      delete (rest as Record<string, unknown>)[field]
    }
    const anonymous_id = providedAnonymousId ?? this.currentAnonymousId
    const trail = providedTrail ?? navigationTracker.getTrail()
    const environment = { ...triageContext.snapshot(), ...(providedEnvironment ?? {}) }

    if (this.identificationOptOut) {
      return {
        ...this.buildInfo,
        ...rest,
        anonymous_id,
        ...(trail.length > 0 ? { navigation_trail: trail } : {}),
        ...(Object.keys(environment).length > 0 ? { environment } : {}),
      }
    }

    const user_identifier = providedUserIdentifier ?? this.currentUserIdentifier
    // Read now, so the report carries the settings at submission time. An
    // explicit null means the user chose not to send them.
    const assistive_tech =
      providedAssistiveTech === undefined
        ? assistiveTech.snapshot()
        : providedAssistiveTech

    return {
      ...this.buildInfo,
      ...rest,
      anonymous_id,
      ...(trail.length > 0 ? { navigation_trail: trail } : {}),
      ...(Object.keys(environment).length > 0 ? { environment } : {}),
      ...(user_identifier ? { user_identifier } : {}),
      ...(_reporterName ? { reporter_name: _reporterName } : {}),
      ...(_reporterEmail ? { reporter_email: _reporterEmail } : {}),
      ...(_deviceInfo ? { device_info: _deviceInfo } : {}),
      ...(assistive_tech ? { assistive_tech } : {}),
    }
  }

  private async syncIdentityState(): Promise<void> {
    if (!this.apiKey) {
      return
    }

    await this.ensureIdentityReady()
    const payload = this.buildIdentifyPayload({})

    await this.apiClient.post<IdentifyUserResponse>('/api/v1/identify', payload)
  }
}
