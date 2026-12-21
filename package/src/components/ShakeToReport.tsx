import { useCallback, useEffect, useRef, useState } from 'react'
import {
  AccessibilityInfo,
  ActivityIndicator,
  Dimensions,
  Image,
  Modal,
  PixelRatio,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native'
import { useMite } from '../MiteProvider'
import { ShakeDetector, type ShakeDetectorOptions } from '../ShakeDetector'
import { describeAssistiveTech, screenReaderName } from '../a11y/assistiveTech'
import { focusAccessibility } from '../a11y/focus'
import { useAssistiveTech } from '../a11y/useAssistiveTech'
import type { MiteQuotaRefusal, SubmitBugReportResponse } from '../types'
import { loadViewShot } from '../utils/optionalModules'
import { ScreenshotAnnotator } from './ScreenshotAnnotator'

type ReportStep = 'idle' | 'annotate' | 'form'

/**
 * Default for `quotaMessage`. The message from the server is written for the
 * developer who owns the account, not for the person who is holding the phone,
 * so the component does not show it. The limit clears when the billing period
 * turns over, so "later" is accurate.
 */
const DEFAULT_QUOTA_MESSAGE =
  'Reports are not being accepted right now. Please try again later.'

type ReportTrigger = 'shake' | 'button'

export interface ShakeToReportProps {
  /**
   * Listen for shake gestures to open the report flow. Requires expo-sensors.
   * @default true
   */
  shakeEnabled?: boolean
  /**
   * Render a floating bug button as an alternative trigger.
   * @default false
   */
  showFloatingButton?: boolean
  /**
   * Capture a screenshot when the flow opens. Requires react-native-view-shot.
   * @default true
   */
  screenshotEnabled?: boolean
  /**
   * Shake sensitivity and timing overrides passed to the shake detector.
   */
  shakeOptions?: Omit<ShakeDetectorOptions, 'accelerometerModule'>
  /**
   * Called after a bug report is submitted successfully.
   */
  onSubmitted?: (response: SubmitBugReportResponse) => void
  /**
   * Called when submitting the bug report fails.
   */
  onError?: (error: Error) => void
  /**
   * Called when the account is over a plan limit. A `REPORT_QUOTA_EXCEEDED`
   * refusal means no report was created. A `STORAGE_QUOTA_EXCEEDED` refusal
   * means the report was created without its screenshot.
   */
  onQuotaExceeded?: (refusal: MiteQuotaRefusal) => void
  /**
   * Text shown in the form when the account is out of reports. Do not show
   * `refusal.message` here — it is written for you, not for your users.
   * @default 'Reports are not being accepted right now. Please try again later.'
   */
  quotaMessage?: string
}

const MAX_DERIVED_TITLE_LENGTH = 80
const FOCUS_DELAY_MS = 500

/** A title from the first line of the description, for the screen reader flow. */
function deriveTitle(description: string): string {
  const firstLine = description.split('\n')[0]?.trim() ?? ''
  return firstLine.length > MAX_DERIVED_TITLE_LENGTH
    ? `${firstLine.slice(0, MAX_DERIVED_TITLE_LENGTH - 1)}…`
    : firstLine
}

function buildEnvironment(trigger: ReportTrigger): Record<string, unknown> {
  const window = Dimensions.get('window')

  return {
    source: 'shake-to-report',
    trigger,
    platform: Platform.OS,
    os_version: String(Platform.Version),
    screen_width: Math.round(window.width),
    screen_height: Math.round(window.height),
    pixel_ratio: PixelRatio.get(),
    font_scale: PixelRatio.getFontScale(),
  }
}

/**
 * In-app bug reporting overlay. Opens on a shake gesture (expo-sensors) or a
 * floating trigger button, captures a screenshot (react-native-view-shot),
 * lets the user annotate it, and submits the report with device context.
 * Mount once anywhere inside MiteProvider.
 */
export function ShakeToReport({
  shakeEnabled = true,
  showFloatingButton = false,
  screenshotEnabled = true,
  shakeOptions,
  onSubmitted,
  onError,
  onQuotaExceeded,
  quotaMessage = DEFAULT_QUOTA_MESSAGE,
}: ShakeToReportProps) {
  const mite = useMite()
  const assistive = useAssistiveTech()
  // With a screen reader on, the screenshot step is optional and the
  // description asks what the screen reader said (A11Y-1.6).
  const screenReaderOn = assistive?.screen_reader === true
  const assistivePhrases = assistive ? describeAssistiveTech(assistive, Platform.OS) : []

  const [step, setStep] = useState<ReportStep>('idle')
  const [screenshotUri, setScreenshotUri] = useState<string | null>(null)
  const [attachScreenshot, setAttachScreenshot] = useState(true)
  const [includeAssistiveTech, setIncludeAssistiveTech] = useState(true)
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)

  const stepRef = useRef<ReportStep>('idle')
  const triggerRef = useRef<ReportTrigger>('shake')
  const shakeOptionsRef = useRef(shakeOptions)
  const screenReaderOnRef = useRef(screenReaderOn)
  const sheetHeadingRef = useRef<Text>(null)
  const floatingButtonRef = useRef<View>(null)

  stepRef.current = step
  shakeOptionsRef.current = shakeOptions
  screenReaderOnRef.current = screenReaderOn

  const openReport = useCallback(
    async (trigger: ReportTrigger) => {
      if (stepRef.current !== 'idle') {
        return
      }

      triggerRef.current = trigger
      let uri: string | null = null

      if (screenshotEnabled) {
        const viewShot = loadViewShot()
        if (viewShot) {
          try {
            uri = await viewShot.captureScreen({
              format: 'jpg',
              quality: 0.9,
              result: 'tmpfile',
            })
          } catch (err) {
            console.warn('[Mite] Screenshot capture failed:', err)
          }
        }
      }

      const skipAnnotation = screenReaderOnRef.current
      setScreenshotUri(uri)
      setAttachScreenshot(!skipAnnotation)
      setIncludeAssistiveTech(true)
      setStep(uri && !skipAnnotation ? 'annotate' : 'form')
    },
    [screenshotEnabled],
  )

  useEffect(() => {
    if (!shakeEnabled) {
      return
    }

    const detector = new ShakeDetector(shakeOptionsRef.current)
    detector.start(() => {
      void openReport('shake')
    })

    return () => {
      detector.stop()
    }
  }, [shakeEnabled, openReport])

  const closeReport = useCallback(() => {
    setStep('idle')
    setScreenshotUri(null)
    setTitle('')
    setDescription('')
    setSubmitError(null)
    // Give focus back to the button that opened the sheet (A11Y-1.5). A shake
    // has no element to return to, so the platform decides.
    if (triggerRef.current === 'button') {
      setTimeout(() => focusAccessibility(floatingButtonRef), FOCUS_DELAY_MS)
    }
  }, [])

  // Move focus into the sheet when it opens and when the annotator hands over
  // to the form (A11Y-1.5). The delay lets the slide-in animation finish.
  useEffect(() => {
    if (step !== 'form') return
    const timer = setTimeout(() => focusAccessibility(sheetHeadingRef), FOCUS_DELAY_MS)
    return () => clearTimeout(timer)
  }, [step])

  const showError = useCallback((message: string) => {
    setSubmitError(message)
    AccessibilityInfo.announceForAccessibility?.(message)
  }, [])

  const handleSubmit = useCallback(async () => {
    if (submitting) {
      return
    }

    const trimmedDescription = description.trim()
    // The screen reader flow has no title field, so the first line stands in.
    const finalTitle =
      title.trim() || (screenReaderOn ? deriveTitle(trimmedDescription) : '')
    if (!finalTitle || !trimmedDescription) {
      showError(
        screenReaderOn
          ? 'Description is required.'
          : 'Title and description are required.',
      )
      return
    }
    const sendScreenshot = screenshotUri && attachScreenshot

    setSubmitting(true)
    setSubmitError(null)

    try {
      const result = await mite.submitBug({
        title: finalTitle,
        description: trimmedDescription,
        environment: buildEnvironment(triggerRef.current),
        ...(includeAssistiveTech ? {} : { assistive_tech: null }),
        ...(sendScreenshot
          ? {
              attachments: [
                {
                  uri: screenshotUri,
                  type: 'image/jpeg',
                  name: 'screenshot.jpg',
                },
              ],
            }
          : {}),
      })

      if (!result.ok) {
        // No report exists. Keep the form open with what the user wrote, and
        // do not offer a retry, because a retry cannot succeed.
        showError(quotaMessage)
        onQuotaExceeded?.(result.refusal)
        return
      }

      // The report exists. A dropped screenshot is worth telling the
      // developer about, but it is not a reason to hold up the user.
      if (result.droppedAttachments) {
        onQuotaExceeded?.(result.droppedAttachments.refusal)
      }

      closeReport()
      onSubmitted?.(result.report)
    } catch (err) {
      const error = err instanceof Error ? err : new Error('Failed to submit bug report')
      showError('Failed to submit. Please try again.')
      onError?.(error)
    } finally {
      setSubmitting(false)
    }
  }, [
    attachScreenshot,
    closeReport,
    description,
    includeAssistiveTech,
    mite,
    onError,
    onQuotaExceeded,
    onSubmitted,
    quotaMessage,
    screenReaderOn,
    screenshotUri,
    showError,
    submitting,
    title,
  ])

  return (
    <>
      {showFloatingButton && step === 'idle' ? (
        <Pressable
          accessibilityHint="Opens a form to send a report to the app's team"
          accessibilityLabel="Report a bug"
          accessibilityRole="button"
          onPress={() => void openReport('button')}
          ref={floatingButtonRef}
          style={styles.floatingButton}
        >
          <Text importantForAccessibility="no" style={styles.floatingButtonText}>
            🐞
          </Text>
        </Pressable>
      ) : null}

      <Modal
        animationType="slide"
        onRequestClose={closeReport}
        presentationStyle="fullScreen"
        visible={step !== 'idle'}
      >
        {step === 'annotate' && screenshotUri ? (
          <ScreenshotAnnotator
            imageUri={screenshotUri}
            onCancel={closeReport}
            onDone={annotatedUri => {
              setScreenshotUri(annotatedUri)
              setStep('form')
            }}
          />
        ) : (
          <View accessibilityViewIsModal style={styles.formContainer}>
            <View style={styles.formHeader}>
              <Pressable
                accessibilityLabel="Cancel"
                accessibilityHint="Closes the report without sending it"
                accessibilityRole="button"
                onPress={closeReport}
                style={styles.headerButton}
              >
                <Text style={styles.headerButtonText}>Cancel</Text>
              </Pressable>
              <Text
                accessibilityRole="header"
                ref={sheetHeadingRef}
                style={styles.formTitle}
              >
                Report a Bug
              </Text>
              <View style={styles.headerSpacer} />
            </View>

            <ScrollView
              contentContainerStyle={styles.formContent}
              keyboardShouldPersistTaps="handled"
            >
              {screenReaderOn ? (
                <View style={styles.notice}>
                  <Text style={styles.noticeText}>
                    {`${screenReaderName(Platform.OS)} is on. Your accessibility settings go with this report so the team can reproduce the problem.`}
                  </Text>
                </View>
              ) : null}

              {screenshotUri && !screenReaderOn ? (
                <Pressable
                  accessibilityHint="Opens the screenshot to draw on or blur parts of it"
                  accessibilityLabel="Edit screenshot"
                  accessibilityRole="button"
                  onPress={() => setStep('annotate')}
                  style={styles.thumbnailWrapper}
                >
                  <Image
                    accessibilityIgnoresInvertColors
                    resizeMode="cover"
                    source={{ uri: screenshotUri }}
                    style={styles.thumbnail}
                  />
                  <Text style={styles.thumbnailHint}>Tap to edit</Text>
                </Pressable>
              ) : null}

              {screenReaderOn ? null : (
                <>
                  <Text importantForAccessibility="no" style={styles.inputLabel}>
                    Title
                  </Text>
                  <TextInput
                    accessibilityLabel="Title"
                    onChangeText={setTitle}
                    placeholder="Brief summary of the issue"
                    placeholderTextColor="#8A8F98"
                    style={styles.input}
                    value={title}
                  />
                </>
              )}

              <Text importantForAccessibility="no" style={styles.inputLabel}>
                {screenReaderOn ? SCREEN_READER_DESCRIPTION_LABEL : 'Description'}
              </Text>
              <TextInput
                accessibilityHint={
                  screenReaderOn
                    ? 'You can also dictate. A screenshot is optional.'
                    : undefined
                }
                accessibilityLabel={
                  screenReaderOn ? SCREEN_READER_DESCRIPTION_LABEL : 'Description'
                }
                multiline
                numberOfLines={4}
                onChangeText={setDescription}
                placeholder={screenReaderOn ? undefined : 'What happened?'}
                placeholderTextColor="#8A8F98"
                style={[styles.input, styles.textArea]}
                value={description}
              />
              {screenReaderOn ? (
                <Text importantForAccessibility="no" style={styles.helperText}>
                  You can also dictate. A screenshot is optional.
                </Text>
              ) : null}

              {screenReaderOn && assistive ? (
                <View style={styles.optionGroup}>
                  <ToggleRow
                    label="Include accessibility settings"
                    onValueChange={setIncludeAssistiveTech}
                    value={includeAssistiveTech}
                  />
                  {includeAssistiveTech && assistivePhrases.length > 0 ? (
                    <View
                      accessibilityLabel={`Will send: ${assistivePhrases.join(', ')}`}
                      accessible
                      style={styles.badgeRow}
                    >
                      {assistivePhrases.map(phrase => (
                        <Text key={phrase} style={styles.badge}>
                          {phrase}
                        </Text>
                      ))}
                    </View>
                  ) : null}
                  {screenshotUri ? (
                    <ToggleRow
                      label="Attach a screenshot"
                      onValueChange={setAttachScreenshot}
                      value={attachScreenshot}
                    />
                  ) : null}
                </View>
              ) : null}

              {submitError ? (
                <Text
                  accessibilityLiveRegion="polite"
                  accessibilityRole="alert"
                  style={styles.errorText}
                >
                  {submitError}
                </Text>
              ) : null}

              <Pressable
                accessibilityLabel={screenReaderOn ? 'Send report' : 'Submit Report'}
                accessibilityRole="button"
                accessibilityState={{ disabled: submitting, busy: submitting }}
                disabled={submitting}
                onPress={() => void handleSubmit()}
                style={[styles.submitButton, submitting && styles.submitDisabled]}
              >
                {submitting ? (
                  <ActivityIndicator color="#FFFFFF" size="small" />
                ) : (
                  <Text style={styles.submitButtonText}>
                    {screenReaderOn ? 'Send report' : 'Submit Report'}
                  </Text>
                )}
              </Pressable>
            </ScrollView>
          </View>
        )}
      </Modal>
    </>
  )
}

const SCREEN_READER_DESCRIPTION_LABEL = 'Describe what your screen reader said or did'

interface ToggleRowProps {
  label: string
  value: boolean
  onValueChange: (value: boolean) => void
}

/** A labelled switch that reads as one control: "label, switch, on". */
function ToggleRow({ label, value, onValueChange }: ToggleRowProps) {
  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="switch"
      accessibilityState={{ checked: value }}
      onPress={() => onValueChange(!value)}
      style={styles.toggleRow}
    >
      <Text style={styles.toggleLabel}>{label}</Text>
      <Switch
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        onValueChange={onValueChange}
        value={value}
      />
    </Pressable>
  )
}

const styles = StyleSheet.create({
  floatingButton: {
    position: 'absolute',
    right: 20,
    bottom: 96,
    minWidth: 52,
    minHeight: 52,
    padding: 8,
    borderRadius: 9999,
    backgroundColor: '#16181D',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 6,
    zIndex: 999,
  },
  floatingButtonText: {
    fontSize: 24,
  },
  formContainer: {
    flex: 1,
    backgroundColor: '#0B0C0F',
  },
  formHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 56,
    paddingBottom: 12,
    paddingHorizontal: 16,
  },
  headerButton: {
    justifyContent: 'center',
    paddingVertical: 8,
    paddingHorizontal: 4,
    minWidth: 64,
    minHeight: 44,
  },
  headerSpacer: {
    minWidth: 64,
  },
  headerButtonText: {
    color: '#E7E9EE',
    fontSize: 16,
  },
  formTitle: {
    flexShrink: 1,
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '600',
    textAlign: 'center',
  },
  notice: {
    padding: 14,
    borderRadius: 14,
    backgroundColor: '#17223A',
    marginBottom: 8,
  },
  noticeText: {
    color: '#E7E9EE',
    fontSize: 14,
    lineHeight: 20,
  },
  helperText: {
    color: '#A3A8B3',
    fontSize: 12,
  },
  optionGroup: {
    marginTop: 8,
    gap: 4,
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 44,
    gap: 12,
  },
  toggleLabel: {
    flexShrink: 1,
    color: '#E7E9EE',
    fontSize: 14,
  },
  badgeRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  badge: {
    color: '#E7E9EE',
    backgroundColor: '#262A33',
    borderRadius: 9999,
    fontSize: 12,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  formContent: {
    paddingHorizontal: 20,
    paddingBottom: 48,
    gap: 8,
  },
  thumbnailWrapper: {
    alignSelf: 'flex-start',
    marginBottom: 12,
  },
  thumbnail: {
    width: 96,
    height: 170,
    borderRadius: 10,
    backgroundColor: '#1D2027',
  },
  thumbnailHint: {
    color: '#8A8F98',
    fontSize: 12,
    marginTop: 6,
  },
  inputLabel: {
    color: '#E7E9EE',
    fontSize: 14,
    fontWeight: '500',
    marginTop: 8,
  },
  input: {
    backgroundColor: '#16181D',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#262A33',
    color: '#FFFFFF',
    fontSize: 15,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  textArea: {
    minHeight: 110,
    textAlignVertical: 'top',
  },
  errorText: {
    color: '#FF6B6B',
    fontSize: 14,
    marginTop: 4,
  },
  submitButton: {
    marginTop: 16,
    minHeight: 48,
    justifyContent: 'center',
    paddingVertical: 15,
    borderRadius: 12,
    alignItems: 'center',
    backgroundColor: '#3D6DEB',
  },
  submitDisabled: {
    opacity: 0.6,
  },
  submitButtonText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '600',
  },
})
