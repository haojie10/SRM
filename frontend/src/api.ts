const TOKEN_KEY = 'srm_auth_token'

export function getStoredToken(): string | null {
  return localStorage.getItem(TOKEN_KEY)
}

export function setStoredToken(token: string | null) {
  if (token) localStorage.setItem(TOKEN_KEY, token)
  else localStorage.removeItem(TOKEN_KEY)
}

export async function apiRequest<T = any>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const token = getStoredToken()
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string> | undefined),
  }
  if (token) {
    headers['Authorization'] = `Bearer ${token}`
  }
  if (!(options.body instanceof FormData) && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json'
  }

  const res = await fetch(path, { ...options, headers })
  if (res.status === 401) {
    setStoredToken(null)
    window.dispatchEvent(new Event('srm-auth-expired'))
    const err = await res.json().catch(() => ({ detail: '登录已失效' }))
    throw new Error(err.detail || '登录已失效')
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: `请求失败 (${res.status})` }))
    throw new Error(err.detail || `请求失败 (${res.status})`)
  }
  return res.json()
}

export const api = {
  login: (username: string, password: string) =>
    apiRequest('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  me: () => apiRequest('/api/auth/me'),
  changePassword: (old_password: string, new_password: string) =>
    apiRequest('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ old_password, new_password }),
    }),
  regenerateToken: () =>
    apiRequest('/api/auth/regenerate-token', { method: 'POST' }),

  listOrders: (params: Record<string, string | boolean | undefined>) => {
    const qs = new URLSearchParams()
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== '') qs.set(k, String(v))
    })
    return apiRequest(`/api/orders?${qs.toString()}`)
  },
  getOrder: (id: number) => apiRequest(`/api/orders/${id}`),
  updateOrder: (id: number, patch: Record<string, any>) =>
    apiRequest(`/api/orders/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  updateMilestone: (id: number, stageKey: string, patch: Record<string, any>) =>
    apiRequest(`/api/orders/${id}/milestones/${stageKey}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  getMilestoneLogs: (id: number, stageKey: string) =>
    apiRequest(`/api/orders/${id}/milestones/${stageKey}/logs`),
  recalculateMilestones: (id: number, include_manual = true, note = '') =>
    apiRequest(`/api/orders/${id}/milestones/recalculate`, {
      method: 'POST',
      body: JSON.stringify({ include_manual, note }),
    }),
  archiveOrder: (id: number) =>
    apiRequest(`/api/orders/${id}/archive`, { method: 'POST' }),
  unarchiveOrder: (id: number) =>
    apiRequest(`/api/orders/${id}/unarchive`, { method: 'POST' }),

  parseContractPdf: (file: File) => {
    const fd = new FormData()
    fd.append('file', file)
    return apiRequest('/api/contracts/parse-pdf', { method: 'POST', body: fd })
  },
  confirmImportContract: (payload: Record<string, any>) =>
    apiRequest('/api/contracts/confirm-import', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  listStagings: (status = 'pending') => apiRequest(`/api/stagings?status=${status}`),
  approveStaging: (id: number, review_note = '') =>
    apiRequest(`/api/stagings/${id}/approve`, {
      method: 'POST',
      body: JSON.stringify({ review_note }),
    }),
  rejectStaging: (id: number, review_note = '') =>
    apiRequest(`/api/stagings/${id}/reject`, {
      method: 'POST',
      body: JSON.stringify({ review_note }),
    }),

  listAlerts: (params: Record<string, string>) => {
    const qs = new URLSearchParams(params)
    return apiRequest(`/api/alerts?${qs.toString()}`)
  },
  createAlert: (payload: Record<string, any>) =>
    apiRequest('/api/alerts', { method: 'POST', body: JSON.stringify(payload) }),
  closeAlert: (
    id: number,
    close_note: string,
    paths?: {
      pre_sample_path?: string
      lab_test_report_path?: string
      inspection_report_path?: string
    }
  ) =>
    apiRequest(`/api/alerts/${id}/close`, {
      method: 'POST',
      body: JSON.stringify({ close_note, ...(paths || {}) }),
    }),
  reassignAlert: (id: number, owner_role: string, owner_name: string) =>
    apiRequest(`/api/alerts/${id}/reassign`, {
      method: 'PATCH',
      body: JSON.stringify({ owner_role, owner_name }),
    }),

  weeklyRisk: () => apiRequest('/api/reports/weekly-risk'),
  dailyAnomaly: () => apiRequest('/api/reports/daily-anomaly'),
  pushWecom: (webhook_url?: string) =>
    apiRequest('/api/reports/push-wecom', {
      method: 'POST',
      body: JSON.stringify({ webhook_url: webhook_url || null }),
    }),

  listTemplates: () => apiRequest('/api/templates'),
  createTemplate: (payload: Record<string, any>) =>
    apiRequest('/api/templates', { method: 'POST', body: JSON.stringify(payload) }),
  updateTemplate: (id: number, payload: Record<string, any>) =>
    apiRequest(`/api/templates/${id}`, { method: 'PUT', body: JSON.stringify(payload) }),
  deleteTemplate: (id: number) =>
    apiRequest(`/api/templates/${id}`, { method: 'DELETE' }),

  listShipments: () => apiRequest('/api/shipments'),
  createShipment: (payload: Record<string, any>) =>
    apiRequest('/api/shipments', { method: 'POST', body: JSON.stringify(payload) }),
  updateShipment: (id: number, patch: Record<string, any>) =>
    apiRequest(`/api/shipments/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  setShipmentOrders: (id: number, order_item_ids: number[]) =>
    apiRequest(`/api/shipments/${id}/orders`, {
      method: 'PUT',
      body: JSON.stringify({ order_item_ids }),
    }),

  listSuppliers: () => apiRequest('/api/suppliers'),
  updateSupplier: (id: number, patch: Record<string, any>) =>
    apiRequest(`/api/suppliers/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),

  listFactoryPayments: (params: Record<string, string | undefined>) => {
    const qs = new URLSearchParams()
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== '') qs.set(k, v)
    })
    return apiRequest(`/api/factory-payments?${qs.toString()}`)
  },

  listUsers: () => apiRequest('/api/users'),
  createUser: (payload: Record<string, any>) =>
    apiRequest('/api/users', { method: 'POST', body: JSON.stringify(payload) }),
  updateUser: (id: number, patch: Record<string, any>) =>
    apiRequest(`/api/users/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),

  getSettings: () => apiRequest('/api/settings'),
  putSettings: (payload: Record<string, string>) =>
    apiRequest('/api/settings', { method: 'PUT', body: JSON.stringify(payload) }),
}
