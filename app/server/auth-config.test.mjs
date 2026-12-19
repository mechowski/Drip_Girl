import assert from 'node:assert/strict'
import test from 'node:test'
import { parseTrustProxy, validateServerAuth } from './auth-config.mjs'

test('DRIP_TRUST_PROXY принимает только целое неотрицательное число', () => {
  assert.equal(parseTrustProxy(undefined), 0)
  assert.equal(parseTrustProxy('0'), 0)
  assert.equal(parseTrustProxy(' 2 '), 2)
  for (const invalid of ['', '-1', '1.5', 'proxy', '1,2']) {
    assert.throws(() => parseTrustProxy(invalid), /DRIP_TRUST_PROXY/)
  }
})

test('парольный режим требует два разных пароля', () => {
  assert.throws(() => validateServerAuth({ origin: 'http://localhost:3000', operatorPassword: 'a', adminPassword: undefined }), /два разных пароля/)
  assert.throws(() => validateServerAuth({ origin: 'http://localhost:3000', operatorPassword: 'a', adminPassword: 'a' }), /два разных пароля/)
  assert.doesNotThrow(() => validateServerAuth({ origin: 'http://localhost:3000', operatorPassword: 'a', adminPassword: 'b' }))
})

test('для внешнего origin запрещены тестовые пароли-заглушки', () => {
  for (const password of ['operator-local-test', 'admin-local-test', 'change-me-operator', 'change-me-admin']) {
    assert.throws(() => validateServerAuth({ origin: 'https://drip.example', operatorPassword: password, adminPassword: 'real-admin-password' }), /собственные пароли/)
    assert.throws(() => validateServerAuth({ origin: 'https://drip.example', operatorPassword: 'real-operator-password', adminPassword: password }), /собственные пароли/)
  }
  assert.doesNotThrow(() => validateServerAuth({ origin: 'https://drip.example', operatorPassword: 'real-operator-password', adminPassword: 'real-admin-password' }))
  assert.doesNotThrow(() => validateServerAuth({ origin: 'http://localhost:3001', operatorPassword: 'operator-local-test', adminPassword: 'admin-local-test' }))
})

test('режим без паролей разрешён только для локального origin', () => {
  assert.doesNotThrow(() => validateServerAuth({ origin: 'http://127.0.0.1:3001', passwordless: true }))
  assert.throws(() => validateServerAuth({ origin: 'https://drip.example', passwordless: true }), /локальный APP_ORIGIN/)
})
