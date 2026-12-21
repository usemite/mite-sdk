import { BugReporter } from '../BugReporter'
import type { ApiClient } from '../utils/client'

describe('uploadScreenshot', () => {
  const fetchMock = jest.fn()
  const originalFetch = global.fetch

  beforeEach(() => {
    fetchMock.mockReset()
    fetchMock.mockResolvedValue({
      blob: async () => ({ type: 'image/jpeg' }),
      json: async () => ({ storageId: 'stored' }),
    })
    global.fetch = fetchMock
  })
  afterAll(() => {
    global.fetch = originalFetch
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
})
