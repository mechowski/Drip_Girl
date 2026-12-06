export const adminSessionKey = 'drip-girl-admin-test'

export function hasAdminSession() {
  return typeof sessionStorage !== 'undefined' && sessionStorage.getItem(adminSessionKey) === 'yes'
}
