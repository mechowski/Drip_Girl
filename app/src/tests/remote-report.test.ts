import { afterEach, expect, it, vi } from 'vitest'
import { serverCommand } from '@/persistence/remote'

afterEach(() => vi.unstubAllGlobals())

it('после потери ответа повторно отправляет отчёт с прежним ключом и создаёт новый ключ для следующего факта', async () => {
  const keys: string[] = []
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('fetch', vi.fn(async (_url: string, request: RequestInit) => {
    keys.push(new Headers(request.headers).get('Idempotency-Key')!)
    if (keys.length <= 2) throw new TypeError('Ответ потерян после записи')
    return Response.json({ id: 'report' })
  }))
  const args = ['task', ['employee'], 2, '', false, '2026-12-26']
  await expect(serverCommand('reportAssembly', args)).rejects.toThrow('Ответ потерян')
  await expect(serverCommand('reportAssembly', args)).resolves.toEqual({ id: 'report' })
  await expect(serverCommand('reportAssembly', args)).resolves.toEqual({ id: 'report' })
  expect(keys).toEqual([keys[0], keys[0], keys[0], expect.any(String)])
  expect(keys[3]).not.toBe(keys[0])
})
