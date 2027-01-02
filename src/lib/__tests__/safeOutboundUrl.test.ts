import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('node:dns/promises', () => ({
  default: { lookup: vi.fn() },
}))

import dns from 'node:dns/promises'
import { assertPublicHttpsUrl, fetchPublicHttps, UnsafeOutboundUrlError } from '../safeOutboundUrl'

const lookupMock = vi.mocked(dns.lookup)

beforeEach(() => {
  lookupMock.mockReset()
  lookupMock.mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as never)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('assertPublicHttpsUrl', () => {
  it('accepts a public https URL whose DNS answers are public', async () => {
    const url = await assertPublicHttpsUrl('https://example.com/lore')
    expect(url.hostname).toBe('example.com')
    expect(lookupMock).toHaveBeenCalledWith('example.com', { all: true })
  })

  it('upgrades http to https before checking the host', async () => {
    const url = await assertPublicHttpsUrl('http://example.com/lore')
    expect(url.protocol).toBe('https:')
    expect(url.hostname).toBe('example.com')
  })

  it('still rejects an upgraded http URL whose host is private', async () => {
    await expect(assertPublicHttpsUrl('http://127.0.0.1/lore')).rejects.toThrow(/public address/)
  })

  it('rejects loopback, private, and metadata hosts before DNS', async () => {
    await expect(assertPublicHttpsUrl('https://127.0.0.1/')).rejects.toThrow(/public address/)
    await expect(assertPublicHttpsUrl('https://localhost/')).rejects.toThrow(/public address/)
    await expect(assertPublicHttpsUrl('https://192.168.1.9/wiki')).rejects.toThrow(/public address/)
    await expect(assertPublicHttpsUrl('https://169.254.169.254/latest/meta-data/')).rejects.toThrow(/public address/)
    await expect(assertPublicHttpsUrl('https://[::1]/')).rejects.toThrow(/public address/)
    expect(lookupMock).not.toHaveBeenCalled()
  })

  it.each([
    '[::ffff:127.0.0.1]', '[::ffff:169.254.169.254]', '[::ffff:a00:8]', '[::127.0.0.1]', '[::]', '[0:0:0:0:0:0:0:1]',
    '[64:ff9b::a9fe:a9fe]', '[2002:7f00:1::]', '[fd00::1]', '[fe80::1]', '[ff02::1]', '100.64.0.1', '2130706433', '0x7f.1',
  ])('rejects %s, however a private address is spelled', async (host) => {
    await expect(assertPublicHttpsUrl(`https://${host}/`)).rejects.toThrow(/public address/)
    expect(lookupMock).not.toHaveBeenCalled()
  })

  it('rejects a name that resolves to a private address inside an IPv6 one, and accepts public ones', async () => {
    lookupMock.mockResolvedValue([{ address: '::ffff:10.0.0.8', family: 6 }] as never)
    await expect(assertPublicHttpsUrl('https://wiki.example/lore')).rejects.toThrow(/public address/)
    for (const address of ['2606:4700::6810:84e5', '::ffff:93.184.216.34', '172.32.0.1', '100.128.0.1']) {
      lookupMock.mockResolvedValue([{ address, family: address.includes(':') ? 6 : 4 }] as never)
      await expect(assertPublicHttpsUrl('https://wiki.example/lore')).resolves.toBeTruthy()
    }
  })

  it('rejects a public hostname that resolves to a private address', async () => {
    lookupMock.mockResolvedValue([{ address: '10.0.0.8', family: 4 }] as never)
    await expect(assertPublicHttpsUrl('https://wiki.example/lore')).rejects.toThrow(/public address/)
  })

  it('rejects a hostname that resolves to link-local metadata', async () => {
    lookupMock.mockResolvedValue([{ address: '169.254.169.254', family: 4 }] as never)
    await expect(assertPublicHttpsUrl('https://wiki.example/lore')).rejects.toThrow(/public address/)
  })
})

describe('fetchPublicHttps', () => {
  it('refuses a redirect onto a private address', async () => {
    const fetchSpy = vi.fn().mockResolvedValue({
      status: 302,
      headers: { get: (name: string) => (name === 'location' ? 'https://169.254.169.254/latest/meta-data/' : null) },
    })
    vi.stubGlobal('fetch', fetchSpy)

    await expect(fetchPublicHttps('https://example.com/lore')).rejects.toThrow(/public address/)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(fetchSpy).toHaveBeenCalledWith('https://example.com/lore', expect.objectContaining({ redirect: 'manual' }))
  })

  it('fetches the https upgrade of an http URL', async () => {
    const fetchSpy = vi.fn().mockResolvedValue({ status: 200, ok: true, headers: { get: () => null } })
    vi.stubGlobal('fetch', fetchSpy)
    await fetchPublicHttps('http://example.com/lore')
    expect(fetchSpy).toHaveBeenCalledWith('https://example.com/lore', expect.objectContaining({ redirect: 'manual' }))
  })

  it('returns a failed https response after upgrading an http URL', async () => {
    const fetchSpy = vi.fn().mockResolvedValue({ status: 404, ok: false, headers: { get: () => null } })
    vi.stubGlobal('fetch', fetchSpy)
    const response = await fetchPublicHttps('http://example.com/missing')
    expect(fetchSpy).toHaveBeenCalledWith('https://example.com/missing', expect.objectContaining({ redirect: 'manual' }))
    expect(response.status).toBe(404)
  })

  it('follows a redirect onto another public https URL', async () => {
    const fetchSpy = vi.fn()
      .mockResolvedValueOnce({
        status: 301,
        headers: { get: (name: string) => (name === 'location' ? 'https://example.com/wiki/Page' : null) },
      })
      .mockResolvedValueOnce({
        status: 200,
        ok: true,
        headers: { get: () => null },
      })
    vi.stubGlobal('fetch', fetchSpy)

    const response = await fetchPublicHttps('https://example.com/lore')
    expect(response.status).toBe(200)
    expect(fetchSpy).toHaveBeenCalledTimes(2)
    expect(lookupMock).toHaveBeenCalledTimes(2)
  })
})
