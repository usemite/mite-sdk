import { BugReporter } from '../BugReporter'
import type { ApiClient } from '../utils/client'

const fetchMock = jest.fn()
const originalFetch = global.fetch

afterAll(() => {
  global.fetch = originalFetch
})

/** What Expo's fetch answers for a file that does not exist. */
const fileNotFound = {
  ok: false,
  status: 404,
  blob: async () => ({ type: 'text/plain' }),
}

describe('uploadScreenshot', () => {
  beforeEach(() => {
    fetchMock.mockReset()
    fetchMock.mockResolvedValue({
      ok: true,
      blob: async () => ({ type: 'image/jpeg' }),
      json: async () => ({ storageId: 'stored' }),
    })
    global.fetch = fetchMock
  })

  const upload = (uri: string) => {
    const apiClient = {
      post: async () => ({ uploadUrl: 'https://upload.test' }),
    } as unknown as ApiClient
    return new BugReporter({ apiClient, deviceInfo: {} }).uploadScreenshot(uri)
  }

  it('reads the bare path view-shot returns on iOS as a file', async () => {
    await expect(upload('/private/var/tmp/shot.jpg')).resolves.toBe('stored')
    expect(fetchMock).toHaveBeenNthCalledWith(1, 'file:///private/var/tmp/shot.jpg')
  })

  it.each(['file:///data/shot.jpg', 'content://media/1'])(
    'leaves %s alone',
    async uri => {
      await upload(uri)
      expect(fetchMock).toHaveBeenNthCalledWith(1, uri)
    },
  )

  it('throws and uploads nothing when the file cannot be read', async () => {
    fetchMock.mockResolvedValue(fileNotFound)
    await expect(upload('file:///gone.jpg')).rejects.toThrow('Could not read the file')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('sendBugReportToServer with an unreadable attachment', () => {
  const post = jest.fn()
  let warn: jest.SpyInstance

  beforeEach(() => {
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    post.mockReset()
    post.mockImplementation(async (path: string) =>
      path === '/api/v1/upload-url'
        ? { uploadUrl: 'https://upload.test' }
        : { id: 'report' },
    )
    fetchMock.mockReset()
    global.fetch = fetchMock
  })
  afterEach(() => {
    warn.mockRestore()
  })

  const send = (uris: string[]) =>
    new BugReporter({
      apiClient: { post } as unknown as ApiClient,
      deviceInfo: {},
    }).sendBugReportToServer({
      title: 'Broken',
      description: 'It broke',
      attachments: uris.map(uri => ({ uri, type: 'image/jpeg' })),
    } as Parameters<BugReporter['sendBugReportToServer']>[0])

  it.each([
    ['answers 404', () => Promise.resolve(fileNotFound)],
    ['rejects', () => Promise.reject(new TypeError('Network request failed'))],
  ])('sends the report without it when the read %s', async (_, read) => {
    fetchMock.mockImplementation(read)

    await expect(send(['file:///gone.jpg'])).resolves.toEqual({
      ok: true,
      report: { id: 'report' },
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(post).toHaveBeenLastCalledWith(
      '/api/v1/bug-reports',
      expect.objectContaining({ title: 'Broken', attachments: undefined }),
    )
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('[Mite] Skipped an attachment'),
      expect.any(Error),
    )
  })

  it('still uploads the attachments that can be read', async () => {
    fetchMock.mockImplementation(async (uri: string) =>
      uri === 'file:///gone.jpg'
        ? fileNotFound
        : {
            ok: true,
            blob: async () => ({ type: 'image/jpeg' }),
            json: async () => ({ storageId: 'stored' }),
          },
    )

    await send(['file:///gone.jpg', 'file:///shot.jpg'])

    expect(post).toHaveBeenLastCalledWith(
      '/api/v1/bug-reports',
      expect.objectContaining({
        attachments: [expect.objectContaining({ storage_id: 'stored' })],
      }),
    )
  })
})
