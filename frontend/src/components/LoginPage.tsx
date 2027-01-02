import React, { useState } from 'react'
import { Lock, User, ArrowRight } from 'lucide-react'
import { api, setStoredToken } from '../api'
import { UserInfo } from '../types'

interface Props {
  onSuccess: (user: UserInfo) => void
}

const BRAND_LOGO = (import.meta as any).env?.VITE_BRAND_LOGO || '/brand/srm-logo.svg'
const BRAND_NAME = (import.meta as any).env?.VITE_BRAND_NAME || 'OrderSRM'

export const LoginPage: React.FC<Props> = ({ onSuccess }) => {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    setLoading(true)
    try {
      const res = await api.login(username, password)
      setStoredToken(res.access_token)
      onSuccess(res.user)
    } catch (err: any) {
      setError(err.message || '登录失败')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="min-h-screen bg-[#F6F7FB] flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white rounded-2xl border border-[#E6E9EF] shadow-sm p-8">
        <div className="flex flex-col items-center mb-7">
          <img
            src={BRAND_LOGO}
            alt={BRAND_NAME}
            className="h-9 object-contain mb-3"
          />
          <p className="text-sm font-medium text-slate-600">
            外贸订单全生命周期协同看板 · SRM
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-500 mb-1.5">
              员工账号
            </label>
            <div className="relative">
              <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-3" />
              <input
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="请输入员工账号"
                className="w-full pl-10 pr-3.5 py-2.5 text-sm border border-[#E6E9EF] rounded-xl focus:outline-none focus:border-[#EA5504] focus:ring-2 focus:ring-[#EA5504]/15"
                required
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-500 mb-1.5">
              登录密码
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-3" />
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="请输入登录密码"
                className="w-full pl-10 pr-3.5 py-2.5 text-sm border border-[#E6E9EF] rounded-xl focus:outline-none focus:border-[#EA5504] focus:ring-2 focus:ring-[#EA5504]/15"
                required
              />
            </div>
          </div>

          {error && (
            <div className="text-xs text-[#E2445C] bg-red-50 border border-red-100 rounded-lg px-3 py-2">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full bg-[#EA5504] hover:bg-[#D14900] disabled:opacity-60 text-white font-medium text-sm py-2.5 rounded-xl flex items-center justify-center gap-2 transition"
          >
            {loading ? '正在登录...' : '登录订单协同系统'}
            <ArrowRight className="w-4 h-4" />
          </button>
        </form>
      </div>
    </div>
  )
}
