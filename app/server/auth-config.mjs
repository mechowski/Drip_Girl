const localHostnames = new Set(['localhost', '127.0.0.1', '[::1]'])
const placeholderPasswords = new Set(['operator-local-test', 'admin-local-test', 'change-me-operator', 'change-me-admin'])

export function parseTrustProxy(value = '0') {
  if (!/^\d+$/.test(String(value).trim())) throw new Error('DRIP_TRUST_PROXY должен быть целым неотрицательным числом')
  return Number(value)
}

export function validateServerAuth({ origin, passwordless, operatorPassword, adminPassword }) {
  const local = localHostnames.has(new URL(origin).hostname)
  if (passwordless) {
    if (!local) throw new Error('Режим без паролей требует локальный APP_ORIGIN')
    return
  }
  if (!operatorPassword || !adminPassword || operatorPassword === adminPassword) {
    throw new Error('Для входа в серверное приложение нужны два разных пароля')
  }
  if (!local && (placeholderPasswords.has(operatorPassword) || placeholderPasswords.has(adminPassword))) {
    throw new Error('Для внешнего доступа задайте собственные пароли вместо тестовых заглушек')
  }
}
