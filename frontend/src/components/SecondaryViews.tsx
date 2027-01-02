import React, { useEffect, useState } from 'react'
import {
  AlertTriangle,
  Send,
  Copy,
  Check,
  Plus,
  Truck,
  Settings2,
  Award,
  KeyRound,
  RefreshCw,
  FileWarning,
  Users,
  CheckCircle2,
  Trash2,
} from 'lucide-react'
import { api } from '../api'
import { CustomerTemplate, OrderAlertItem, QualityPathField, StageConfig, UserInfo } from '../types'

const ALERT_PATH_META: Record<QualityPathField, { label: string; placeholder: string }> = {
  pre_sample_path: {
    label: '产前样路径',
    placeholder: '例如：\\\\fileserver\\share\\QA_Samples\\2027\\产前样确认单.pdf',
  },
  lab_test_report_path: {
    label: '第三方检测报告路径',
    placeholder: '例如：\\\\fileserver\\share\\QA_LabTests\\2027\\检测报告.pdf',
  },
  inspection_report_path: {
    label: '验货报告路径',
    placeholder: '例如：\\\\fileserver\\share\\QA_Reports\\2027\\验货报告.pdf',
  },
}

/* ======================== 1. 预警中心 & 企微每日异常日报 ======================== */
export const AlertsCenterView: React.FC<{
  user: UserInfo
  onSelectOrder: (id: number) => void
  onToast: (msg: string) => void
  onChanged?: () => void
}> = ({ user, onSelectOrder, onToast, onChanged }) => {
  const [alerts, setAlerts] = useState<OrderAlertItem[]>([])
  const [filterStatus, setFilterStatus] = useState('open')
  const [closingId, setClosingId] = useState<number | null>(null)
  const [closeNote, setCloseNote] = useState('')
  const [closePaths, setClosePaths] = useState<Record<QualityPathField, string>>({
    pre_sample_path: '',
    lab_test_report_path: '',
    inspection_report_path: '',
  })
  const [dailyPreview, setDailyPreview] = useState<any>(null)
  const [webhook, setWebhook] = useState('')
  const [pushing, setPushing] = useState(false)

  const canPush = ['admin', 'supply_manager', 'merchandiser'].includes(user.role)
  // 财务与品质端口预警中心专注本职能异常，不展示全公司每日推企微面板
  const showWecomPanel = !['finance', 'qa'].includes(user.role)

  const load = async () => {
    const res = await api.listAlerts({ status: filterStatus })
    setAlerts(res.items || [])
    if (showWecomPanel) {
      const rep = await api.dailyAnomaly()
      setDailyPreview(rep)
    }
    if (canPush) {
      const st = await api.getSettings().catch(() => ({}))
      setWebhook(st.wecom_webhook_url || '')
    }
  }

  useEffect(() => {
    load()
  }, [filterStatus])

  const openCloseForm = (a: OrderAlertItem) => {
    setClosingId(a.id)
    setCloseNote('')
    setClosePaths({
      pre_sample_path: a.order?.pre_sample_path || '',
      lab_test_report_path: a.order?.lab_test_report_path || '',
      inspection_report_path: a.order?.inspection_report_path || '',
    })
  }

  const handleClose = async (alert: OrderAlertItem) => {
    if (!closeNote.trim()) {
      onToast('请填写关闭依据')
      return
    }
    const reqFields = alert.required_paths || []
    const missing = reqFields
      .filter((f) => !closePaths[f]?.trim())
      .map((f) => ALERT_PATH_META[f].label)
    if (missing.length > 0) {
      onToast(`闭环前必须先填写：${missing.join('、')}`)
      return
    }
    const pathPayload: Partial<Record<QualityPathField, string>> = {}
    reqFields.forEach((f) => {
      pathPayload[f] = closePaths[f].trim()
    })
    try {
      await api.closeAlert(alert.id, closeNote.trim(), pathPayload)
      setClosingId(null)
      setCloseNote('')
      onToast('警示已闭环关闭')
      await load()
      onChanged?.()
    } catch (e: any) {
      onToast(e.message)
    }
  }

  const handleConfirmArtworkSent = async (orderId: number) => {
    try {
      await api.updateMilestone(orderId, 'artwork', { action: 'approve' })
      onToast('已确认工艺单发送工厂，警示已自动闭环')
      await load()
      onChanged?.()
    } catch (e: any) {
      onToast(e.message)
    }
  }

  const handleRecalculateOrder = async (orderId: number) => {
    try {
      await api.recalculateMilestones(orderId, true)
      onToast('已按最新基准交期重算未完成节点并闭环 ETD 变更提醒')
      await load()
      onChanged?.()
    } catch (e: any) {
      onToast(e.message)
    }
  }

  const handlePushWecom = async () => {
    setPushing(true)
    try {
      if (webhook.trim() && ['admin', 'supply_manager'].includes(user.role)) {
        await api.putSettings({ wecom_webhook_url: webhook.trim() })
      }
      const res = await api.pushWecom(webhook.trim() || undefined)
      if (res.pushed) onToast('每日异常日报已成功推送到企微工作群！')
      else onToast(`未推送：${res.reason || '请检查 Webhook 配置'}`)
    } catch (e: any) {
      onToast(e.message)
    } finally {
      setPushing(false)
    }
  }

  const alertsTitle =
    user.role === 'qa'
      ? '品质预警台账（产前样 / 检测 / 验货 / 特采）'
      : user.role === 'finance'
      ? '财务预警台账（合同回签 / 出运交单异常）'
      : user.role === 'sales'
      ? `${user.department} 专属风险警示台账`
      : '风险警示与责任人关闭台账'

  return (
    <div className={`grid grid-cols-1 ${showWecomPanel ? 'lg:grid-cols-3' : ''} gap-4`}>
      <div className={`${showWecomPanel ? 'lg:col-span-2' : ''} bg-white rounded-2xl border border-[#E6E9EF] overflow-hidden`}>
        <div className="px-5 py-4 border-b border-[#E6E9EF] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-[#E2445C]" />
            <h2 className="font-bold text-slate-900 text-sm">{alertsTitle}</h2>
          </div>
          <div className="flex gap-1.5 text-xs">
            {[
              { k: 'open', l: '待关闭' },
              { k: 'closed', l: '已闭环' },
            ].map((t) => (
              <button
                key={t.k}
                onClick={() => setFilterStatus(t.k)}
                className={`px-3 py-1 rounded-lg font-medium ${
                  filterStatus === t.k ? 'bg-[#EA5504] text-white' : 'bg-[#F6F7FB] text-slate-600'
                }`}
              >
                {t.l}
              </button>
            ))}
          </div>
        </div>

        <div className="divide-y divide-[#E6E9EF]">
          {alerts.length === 0 ? (
            <div className="p-12 text-center text-sm text-slate-400">当前无此类警示记录</div>
          ) : (
            alerts.map((a) => (
              <div key={a.id} className="p-4 hover:bg-slate-50/70 transition space-y-2">
                <div className="flex items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span
                        className={`text-[10px] px-2 py-0.5 rounded font-semibold text-white ${
                          a.severity === 'red' ? 'bg-[#E2445C]' : 'bg-[#FDAB3D]'
                        }`}
                      >
                        {a.severity === 'red' ? '红灯紧急' : '黄灯临期'}
                      </span>
                      <span className="font-semibold text-sm text-slate-900">{a.title}</span>
                      {a.order && (
                        <button
                          onClick={() => onSelectOrder(a.order!.id)}
                          className="text-xs text-[#0073EA] hover:underline font-medium"
                        >
                          [{a.order.department}·{a.order.customer_name}] {a.order.po_contract_no} ({a.order.customer_sku || a.order.product_code})
                        </button>
                      )}
                    </div>
                    <p className="text-xs text-slate-600">{a.description}</p>
                    <div className="text-[11px] text-slate-500">
                      指定关闭责任人：<strong className="text-slate-800">{a.owner_name}</strong>
                      {a.status === 'closed' && (
                        <span className="ml-3 text-[#00C875]">
                          ✓ 已由 {a.closed_by} 关闭：{a.close_note}
                        </span>
                      )}
                    </div>
                  </div>
                  {a.status === 'open' && (
                    a.alert_type === 'etd_missing' ? (
                      <span className="shrink-0 text-[11px] px-2.5 py-1.5 rounded-lg bg-amber-100/80 text-amber-800 border border-amber-200 font-medium">
                        需业务填 ETD 自动闭环
                      </span>
                    ) : a.alert_type === 'artwork_send_pending' ? (
                      canPush && a.order ? (
                        <button
                          onClick={() => handleConfirmArtworkSent(a.order!.id)}
                          className="shrink-0 text-xs px-3 py-1.5 rounded-lg bg-[#EA5504] hover:bg-[#D14900] text-white font-medium"
                        >
                          确认已发工厂并闭环
                        </button>
                      ) : (
                        <span className="shrink-0 text-[11px] px-2.5 py-1.5 rounded-lg bg-amber-100/80 text-amber-800 border border-amber-200 font-medium">
                          待跟单发送工厂闭环
                        </span>
                      )
                    ) : a.alert_type === 'handoff_pending' || a.alert_type === 'milestone_rejected' ? (
                      a.order ? (
                        <button
                          onClick={() => onSelectOrder(a.order!.id)}
                          className="shrink-0 text-xs px-3 py-1.5 rounded-lg border border-[#EA5504]/40 text-[#EA5504] hover:bg-[#FFF3EC] font-medium"
                        >
                          前往节点处理
                        </button>
                      ) : (
                        <span className="shrink-0 text-[11px] px-2.5 py-1.5 rounded-lg bg-amber-100/80 text-amber-800 border border-amber-200 font-medium">
                          请到对应节点处理闭环
                        </span>
                      )
                    ) : a.alert_type === 'etd_changed_review' ? (
                      (a.can_close ?? canPush) && a.order ? (
                        <div className="shrink-0 flex flex-col sm:flex-row items-end sm:items-center gap-1.5">
                          <button
                            onClick={() => handleRecalculateOrder(a.order!.id)}
                            className="text-xs px-3 py-1.5 rounded-lg bg-[#EA5504] hover:bg-[#D14900] text-white font-medium inline-flex items-center gap-1"
                          >
                            <RefreshCw className="w-3 h-3" />
                            按新交期重算并闭环
                          </button>
                          <button
                            onClick={() => openCloseForm(a)}
                            className="text-xs px-3 py-1.5 rounded-lg border border-[#E6E9EF] hover:border-[#EA5504] hover:text-[#EA5504] font-medium"
                          >
                            保留排期并关闭
                          </button>
                        </div>
                      ) : (
                        <span className="shrink-0 text-[11px] px-2.5 py-1.5 rounded-lg bg-amber-100/80 text-amber-800 border border-amber-200 font-medium">
                          待跟单复核排期闭环
                        </span>
                      )
                    ) : (a.can_close ?? (user.role === 'admin' || user.role === 'supply_manager' || user.full_name === a.owner_name || user.role === a.owner_role)) ? (
                      <button
                        onClick={() => openCloseForm(a)}
                        className="shrink-0 text-xs px-3 py-1.5 rounded-lg border border-[#E6E9EF] hover:border-[#EA5504] hover:text-[#EA5504] font-medium"
                      >
                        关闭警示
                      </button>
                    ) : (
                      <span className="shrink-0 text-[11px] px-2.5 py-1.5 rounded-lg bg-slate-100 text-slate-500 border border-slate-200">
                        仅责任人可关闭
                      </span>
                    )
                  )}
                </div>

                {closingId === a.id && (
                  <div className="space-y-2 pt-1">
                    {(a.required_paths || []).length > 0 && (
                      <div className="bg-[#FFF9F5] border border-[#FFE4D4] rounded-xl p-3 space-y-2">
                        <div className="text-[11px] font-medium text-[#EA5504]">
                          闭环该警示需先确认/补齐以下路径（有路径方可闭环）：
                        </div>
                        {(a.required_paths || []).map((field) => (
                          <div key={field}>
                            <label className="block text-[11px] text-slate-600 mb-0.5">
                              {ALERT_PATH_META[field].label}
                              <span className="text-[#E2445C] ml-0.5">*</span>
                            </label>
                            <input
                              value={closePaths[field] || ''}
                              onChange={(e) =>
                                setClosePaths((prev) => ({ ...prev, [field]: e.target.value }))
                              }
                              placeholder={ALERT_PATH_META[field].placeholder}
                              className={`w-full text-xs font-mono bg-white border rounded-lg px-3 py-1.5 ${
                                !closePaths[field]?.trim()
                                  ? 'border-[#E2445C]'
                                  : 'border-emerald-400'
                              }`}
                            />
                          </div>
                        ))}
                      </div>
                    )}
                    <div className="flex gap-2">
                      <input
                        value={closeNote}
                        onChange={(e) => setCloseNote(e.target.value)}
                        placeholder="必填：输入关闭原因/特采确认依据..."
                        className="flex-1 text-xs border border-slate-300 rounded-lg px-3 py-1.5"
                      />
                      <button
                        onClick={() => handleClose(a)}
                        className="px-3.5 py-1.5 rounded-lg bg-[#00C875] text-white text-xs font-medium"
                      >
                        确认闭环
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </div>

      {/* 右侧：企微每日异常汇报清爽预览与 Webhook 配置（财务与品质隐藏） */}
      {showWecomPanel && (
        <div className="bg-white rounded-2xl border border-[#E6E9EF] p-5 space-y-4 h-fit">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
              <Send className="w-4 h-4 text-[#EA5504]" />
              {user.role === 'sales'
                ? `${user.department} 今日异常汇总预览`
                : '每日异常推企微群（17:30）'}
            </h3>
          </div>
          <p className="text-xs text-slate-500">
            {user.role === 'sales'
              ? `仅汇总 ${user.department} 名下订单的红灯逾期、未回签合同、特采与待确认预录（按分司严格隔离）。`
              : '每天下班前自动汇总红灯逾期、未回签合同、未关闭特采与待确认预录行，推送至企微工作群（无异常不刷屏）。'}
          </p>

          {canPush && (
            <div className="space-y-2">
              <label className="text-xs font-medium text-slate-600 block">企微群机器人 Webhook 地址</label>
              <input
                type="text"
                value={webhook}
                onChange={(e) => setWebhook(e.target.value)}
                placeholder="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=..."
                className="w-full text-xs border border-[#E6E9EF] rounded-lg px-3 py-2 font-mono"
              />
              <button
                disabled={pushing}
                onClick={handlePushWecom}
                className="w-full py-2 rounded-xl bg-[#EA5504] hover:bg-[#D14900] text-white text-xs font-medium flex items-center justify-center gap-1.5"
              >
                <Send className="w-3.5 h-3.5" />
                {pushing ? '推送中...' : '保存并立即测试推送今日异常日报'}
              </button>
            </div>
          )}

          {dailyPreview && (
            <div className="bg-[#F6F7FB] rounded-xl p-3.5 border border-[#E6E9EF] space-y-3 text-xs">
              <div className="flex items-center justify-between border-b border-[#E6E9EF] pb-2">
                <span className="font-bold text-slate-900">今日异常日报预览</span>
                <span className="text-[11px] text-slate-400">{dailyPreview.date}</span>
              </div>

              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="bg-white rounded-lg py-1.5 border border-[#E6E9EF]">
                  <div className="text-sm font-bold text-[#E2445C]">{dailyPreview.red_count}</div>
                  <div className="text-[10px] text-slate-500">红灯异常</div>
                </div>
                <div className="bg-white rounded-lg py-1.5 border border-[#E6E9EF]">
                  <div className="text-sm font-bold text-[#FDAB3D]">{dailyPreview.yellow_count}</div>
                  <div className="text-[10px] text-slate-500">黄灯临期</div>
                </div>
                <div className="bg-white rounded-lg py-1.5 border border-[#E6E9EF]">
                  <div className="text-sm font-bold text-[#0073EA]">{dailyPreview.staging_count}</div>
                  <div className="text-[10px] text-slate-500">待确认预录</div>
                </div>
              </div>

              {!dailyPreview.has_anomalies ? (
                <div className="text-center text-emerald-700 bg-emerald-50 rounded-lg py-3 font-medium">
                  今日所有在执行订单状态正常，无异常项
                </div>
              ) : (
                <div className="space-y-2.5 max-h-72 overflow-y-auto pr-0.5">
                  {(dailyPreview.red_items || []).length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-semibold text-[#E2445C]">红灯逾期 / 未回签 / 特采</div>
                      {dailyPreview.red_items.slice(0, 6).map((it: any, idx: number) => (
                        <div
                          key={idx}
                          onClick={() => onSelectOrder(it.order_id)}
                          className="bg-white rounded-lg p-2 border border-red-100 hover:border-red-300 cursor-pointer space-y-0.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-slate-800 truncate">
                              [{it.department}] {it.po_contract_no}
                            </span>
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-red-50 text-[#E2445C] shrink-0">
                              责任人：{it.owner_name}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-600">{it.title}</div>
                        </div>
                      ))}
                    </div>
                  )}

                  {(dailyPreview.staging_items || []).length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-semibold text-[#EA5504]">待跟单确认预录</div>
                      {dailyPreview.staging_items.map((it: any, idx: number) => (
                        <div
                          key={idx}
                          onClick={() => onSelectOrder(it.order_id)}
                          className="bg-white rounded-lg p-2 border border-orange-100 hover:border-orange-300 cursor-pointer"
                        >
                          <div className="font-semibold text-slate-800">{it.po_contract_no} · {it.source_label}</div>
                          <div className="text-[11px] text-slate-500">变动：{it.diff_summary}</div>
                        </div>
                      ))}
                    </div>
                  )}

                  {(dailyPreview.yellow_items || []).length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-semibold text-amber-600">临期提醒</div>
                      {dailyPreview.yellow_items.slice(0, 5).map((it: any, idx: number) => (
                        <div
                          key={idx}
                          onClick={() => onSelectOrder(it.order_id)}
                          className="bg-white rounded-lg p-2 border border-amber-100 hover:border-amber-300 cursor-pointer flex items-center justify-between gap-2"
                        >
                          <span className="truncate text-slate-700">
                            [{it.department}] {it.po_contract_no} · {it.title}
                          </span>
                          <span className="text-[10px] text-slate-400 shrink-0">{it.owner_name}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/* ======================== 2. 周会风险直出页 ======================== */
export const WeeklyRiskView: React.FC<{ user: UserInfo; onSelectOrder: (id: number) => void }> = ({
  user,
  onSelectOrder,
}) => {
  const [data, setData] = useState<any>(null)

  useEffect(() => {
    api.weeklyRisk().then(setData)
  }, [])

  if (!data) return <div className="p-10 text-center text-sm text-slate-400">正在汇总周会风险数据...</div>

  const scope: string = data.role_scope || (user.role === 'qa' || user.role === 'finance' || user.role === 'sales' ? user.role : 'all')
  const isQa = scope === 'qa'
  const isFinance = scope === 'finance'
  const isSales = scope === 'sales'

  const headerTitle = isQa
    ? '周三管理周会 · 品质风险直出页'
    : isFinance
    ? '周三管理周会 · 财务风控直出页'
    : isSales
    ? `周三管理周会 · ${user.department} 风险直出页`
    : '周三管理周会 · 供应链与品质风险直出页'

  const headerDesc = isQa
    ? `数据实时生成于 ${data.generated_at}（品质专属视角：仅统计产前样/检测/大货样/验货红灯与特采未关闭台账）`
    : isFinance
    ? `数据实时生成于 ${data.generated_at}（财务专属视角：仅统计合同未回签、出运交单异常与供方付款超期未付）`
    : isSales
    ? `数据实时生成于 ${data.generated_at}（仅统计 ${user.department} 订单：在产、红灯逾期、未回签合同、特采与缺 ETD 清单）`
    : `数据实时生成于 ${data.generated_at}（覆盖在产、红灯逾期、工厂未回签合同、品质特采未关闭台账、缺 ETD 与超期未付）`

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-2xl border border-[#E6E9EF] p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <FileWarning className="w-5 h-5 text-[#EA5504]" />
            {headerTitle}
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">{headerDesc}</p>
        </div>
        <div className="flex flex-wrap gap-3 text-center">
          <div className="px-4 py-2 rounded-xl bg-[#F6F7FB]">
            <div className="text-lg font-bold text-slate-900">{data.summary.active_orders}</div>
            <div className="text-[11px] text-slate-500">在执行</div>
          </div>
          <div className="px-4 py-2 rounded-xl bg-red-50">
            <div className="text-lg font-bold text-[#E2445C]">{data.summary.red_orders}</div>
            <div className="text-[11px] text-[#E2445C]">
              {isQa ? '品质红灯' : isFinance ? '财务红灯' : '红灯单'}
            </div>
          </div>
          {!isFinance && (
            <div className="px-4 py-2 rounded-xl bg-[#FFF3EC]">
              <div className="text-lg font-bold text-[#EA5504]">{data.summary.special_concessions}</div>
              <div className="text-[11px] text-[#EA5504]">特采未闭环</div>
            </div>
          )}
          {!isQa && (
            <div className="px-4 py-2 rounded-xl bg-amber-50">
              <div className="text-lg font-bold text-amber-600">{data.summary.unsigned_contracts}</div>
              <div className="text-[11px] text-amber-700">未回签合同</div>
            </div>
          )}
          {isFinance && (
            <div className="px-4 py-2 rounded-xl bg-red-50/70">
              <div className="text-lg font-bold text-[#E2445C]">
                {data.summary.overdue_factory_payments ?? 0}
              </div>
              <div className="text-[11px] text-[#E2445C]">超期未付工厂</div>
            </div>
          )}
        </div>
      </div>

      {/* 各分司风控概览 */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        {data.by_department.map((d: any) => (
          <div key={d.department} className="bg-white rounded-xl border border-[#E6E9EF] p-4">
            <div className="font-bold text-slate-800 text-sm">{d.department}</div>
            <div className="mt-2 flex items-center justify-between text-xs text-slate-500">
              <span>在产 {d.count}</span>
              <span className="text-[#E2445C] font-semibold">红灯 {d.red}</span>
              {!isFinance ? (
                <span className="text-[#EA5504] font-semibold">特采 {d.special}</span>
              ) : (
                <span className="text-amber-700 font-semibold">未回签 {d.unsigned ?? 0}</span>
              )}
            </div>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* 特采 / 带病下行台账（财务端口隐藏） */}
        {!isFinance && (
          <div className="bg-white rounded-2xl border border-[#E6E9EF] overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#E6E9EF] bg-[#FFF8F5] font-bold text-sm text-[#EA5504]">
              品质双控点 · 特采/带病下行清单（{data.special_concessions.length}）
            </div>
            <div className="divide-y divide-[#E6E9EF] text-xs">
              {data.special_concessions.length === 0 ? (
                <div className="p-6 text-center text-slate-400">暂无未关闭特采订单</div>
              ) : (
                data.special_concessions.map((it: any) => (
                  <div
                    key={it.id}
                    onClick={() => onSelectOrder(it.id)}
                    className="p-3.5 hover:bg-slate-50 cursor-pointer space-y-1"
                  >
                    <div className="font-semibold text-slate-900">
                      [{it.department}·{it.customer_name}] {it.po_contract_no} · {it.product_name}
                    </div>
                    <div className="text-slate-500">
                      合同前审核：{it.audit_result} ｜ 检测：{it.lab_test_result || '未填'}
                    </div>
                    {it.qc_notes && <div className="text-[#E2445C]">{it.qc_notes}</div>}
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* 品质红灯异常清单（品质端口展示在右栏） */}
        {isQa && (
          <div className="bg-white rounded-2xl border border-[#E6E9EF] overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#E6E9EF] bg-red-50/70 font-bold text-sm text-[#E2445C]">
              品质节点红灯异常清单（{data.overdue_orders.length}）
            </div>
            <div className="divide-y divide-[#E6E9EF] text-xs">
              {data.overdue_orders.length === 0 ? (
                <div className="p-6 text-center text-slate-400">当前无品质节点红灯异常</div>
              ) : (
                data.overdue_orders.map((it: any) => (
                  <div
                    key={it.id}
                    onClick={() => onSelectOrder(it.id)}
                    className="p-3.5 hover:bg-slate-50 cursor-pointer space-y-1"
                  >
                    <div className="font-semibold text-slate-900">
                      [{it.department}·{it.customer_name}] {it.po_contract_no} · {it.product_name}
                    </div>
                    <div className="text-[#E2445C]">{(it.red_titles || []).join('；')}</div>
                    <div className="text-slate-400">交期：{it.base_delivery_date || '待定'}</div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* 未回签采购合同（品质端口隐藏） */}
        {!isQa && (
          <div className="bg-white rounded-2xl border border-[#E6E9EF] overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#E6E9EF] bg-red-50/70 font-bold text-sm text-[#E2445C]">
              工厂采购合同逾期未回签清单 · 财务收口（{data.unsigned_contracts.length}）
            </div>
            <div className="divide-y divide-[#E6E9EF] text-xs">
              {data.unsigned_contracts.length === 0 ? (
                <div className="p-6 text-center text-slate-400">全部合同均已按期回签</div>
              ) : (
                data.unsigned_contracts.map((it: any) => (
                  <div
                    key={it.id}
                    onClick={() => onSelectOrder(it.id)}
                    className="p-3.5 hover:bg-slate-50 cursor-pointer flex items-center justify-between gap-2"
                  >
                    <div>
                      <div className="font-semibold text-slate-900">
                        [{it.department}] {it.po_contract_no} · {it.supplier_name}
                      </div>
                      <div className="text-slate-500 mt-0.5">
                        下单日期：{it.order_date} · 经办跟单：{it.merchandiser}
                        {it.total_amount != null ? ` · 总额 ¥${Number(it.total_amount).toLocaleString()}` : ''}
                      </div>
                    </div>
                    <span className="px-2 py-0.5 rounded bg-[#E2445C] text-white font-medium shrink-0">待交财务</span>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* 财务端口：供方付款超期未付清单 */}
        {isFinance && (
          <div className="bg-white rounded-2xl border border-[#E6E9EF] overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#E6E9EF] bg-[#FFF8F5] font-bold text-sm text-[#EA5504]">
              供方付款已超计划日未付清单（{(data.overdue_factory_payments || []).length}）
            </div>
            <div className="divide-y divide-[#E6E9EF] text-xs">
              {(data.overdue_factory_payments || []).length === 0 ? (
                <div className="p-6 text-center text-slate-400">暂无超期未付工厂款项</div>
              ) : (
                (data.overdue_factory_payments || []).map((it: any) => (
                  <div
                    key={it.id}
                    onClick={() => onSelectOrder(it.id)}
                    className="p-3.5 hover:bg-slate-50 cursor-pointer flex items-center justify-between gap-2"
                  >
                    <div>
                      <div className="font-semibold text-slate-900">
                        [{it.department}] {it.po_contract_no} · {it.supplier_name}
                      </div>
                      <div className="text-slate-500 mt-0.5">
                        计划付款：{it.planned_date}（超 {it.overdue_days} 天）· {it.payment_term || '未填条款'}
                        {it.total_amount != null ? ` · 总额 ¥${Number(it.total_amount).toLocaleString()}` : ''}
                      </div>
                    </div>
                    <span className="px-2 py-0.5 rounded bg-[#E2445C] text-white font-medium shrink-0">超期未付</span>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

/* ======================== 3. 拼柜出运视图（一合同多批 & 多合同拼一柜） ======================== */
export const ShipmentsView: React.FC<{
  user: UserInfo
  onSelectOrder: (id: number) => void
  onToast: (msg: string) => void
}> = ({ user, onSelectOrder, onToast }) => {
  const [shipments, setShipments] = useState<any[]>([])
  const [availableOrders, setAvailableOrders] = useState<any[]>([])
  const [showAdd, setShowAdd] = useState(false)
  const [orderSearch, setOrderSearch] = useState('')
  const [selectedOrderIds, setSelectedOrderIds] = useState<number[]>([])
  const [managingShip, setManagingShip] = useState<any | null>(null)
  const [managingIds, setManagingIds] = useState<number[]>([])
  const [form, setForm] = useState({
    shipment_no: '',
    customer_name: '',
    port_of_loading: 'NINGBO',
    etd: '',
    container_type: '40HQ',
    vessel_voyage: '',
    notes: '',
  })

  const canEdit = ['admin', 'supply_manager', 'merchandiser'].includes(user.role)
  const load = async () => {
    const [sRes, oRes] = await Promise.all([
      api.listShipments(),
      api.listOrders({ archived: false }),
    ])
    setShipments(sRes.items || [])
    setAvailableOrders(oRes.items || [])
  }
  useEffect(() => {
    load()
  }, [])

  const toggleSelect = (id: number, list: number[], setter: (v: number[]) => void) => {
    if (list.includes(id)) setter(list.filter((x) => x !== id))
    else setter([...list, id])
  }

  const filteredCandidates = availableOrders.filter((o) => {
    const kw = orderSearch.trim().toLowerCase()
    const cust = form.customer_name.trim().toLowerCase()
    if (kw) {
      const hay = `${o.po_contract_no} ${o.contract_no} ${o.customer_name} ${o.customer_sku} ${o.product_code} ${o.product_name} ${o.department}`.toLowerCase()
      return hay.includes(kw)
    }
    if (cust && !managingShip) {
      return o.customer_name.toLowerCase().includes(cust)
    }
    return true
  })

  const selectedSummary = availableOrders
    .filter((o) => selectedOrderIds.includes(o.id))
    .reduce(
      (acc, o) => ({
        cartons: acc.cartons + (o.cartons || 0),
        cbm: acc.cbm + (o.total_cbm || 0),
        gw: acc.gw + (o.total_gw || 0),
      }),
      { cartons: 0, cbm: 0, gw: 0 }
    )

  const handleCreate = async () => {
    if (!form.shipment_no.trim()) {
      onToast('请填写出运/拼柜编号')
      return
    }
    try {
      await api.createShipment({ ...form, order_item_ids: selectedOrderIds })
      setShowAdd(false)
      setSelectedOrderIds([])
      setOrderSearch('')
      setForm({ ...form, shipment_no: '', vessel_voyage: '', notes: '' })
      onToast(`已创建拼柜单（已关联 ${selectedOrderIds.length} 条订单行）`)
      load()
    } catch (e: any) {
      onToast(e.message)
    }
  }

  const handleSaveManagedOrders = async () => {
    if (!managingShip) return
    try {
      await api.setShipmentOrders(managingShip.id, managingIds)
      onToast(`已更新拼柜单「${managingShip.shipment_no}」的装柜行项目`)
      setManagingShip(null)
      load()
    } catch (e: any) {
      onToast(e.message)
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div>
          <h2 className="text-base font-bold text-slate-900">拼柜与出运管理（多合同并柜 / 装运后 3 天交单监控）</h2>
          <p className="text-xs text-slate-500">支持新建拼柜单时直接勾选在执行订单行项目，自动汇总箱数、CBM 与毛重</p>
        </div>
        {canEdit && (
          <button
            onClick={() => setShowAdd(!showAdd)}
            className="px-4 py-2 rounded-xl bg-[#EA5504] hover:bg-[#D14900] text-white text-xs font-medium flex items-center gap-1.5"
          >
            <Plus className="w-4 h-4" /> 新建出运/拼柜单
          </button>
        )}
      </div>

      {showAdd && (
        <div className="bg-white rounded-2xl border border-[#FFE4D4] p-5 space-y-4 text-xs">
          <div className="font-bold text-sm text-slate-800">第一步：填写拼柜基本信息</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3">
            <input
              placeholder="出运编号（如 SHP-202702-C02）*"
              value={form.shipment_no}
              onChange={(e) => setForm({ ...form, shipment_no: e.target.value })}
              className="border border-[#E6E9EF] rounded-lg px-3 py-2"
            />
            <input
              placeholder="客户编号筛选（留空显示全部在产单）"
              value={form.customer_name}
              onChange={(e) => setForm({ ...form, customer_name: e.target.value })}
              className="border border-[#E6E9EF] rounded-lg px-3 py-2"
            />
            <input
              type="date"
              value={form.etd}
              onChange={(e) => setForm({ ...form, etd: e.target.value })}
              className="border border-[#E6E9EF] rounded-lg px-3 py-2"
            />
            <select
              value={form.container_type}
              onChange={(e) => setForm({ ...form, container_type: e.target.value })}
              className="border border-[#E6E9EF] rounded-lg px-3 py-2 bg-white"
            >
              <option value="40HQ">40HQ</option>
              <option value="40GP">40GP</option>
              <option value="20GP">20GP</option>
              <option value="LCL">拼箱 LCL</option>
            </select>
          </div>

          <div className="space-y-2 pt-2 border-t border-[#F1F3F6]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-bold text-sm text-slate-800">
                第二步：勾选装入本柜的订单行项目（已选 {selectedOrderIds.length} 条）
              </div>
              <div className="flex items-center gap-3 text-[11px] bg-[#FFF3EC] text-[#EA5504] px-3 py-1 rounded-lg font-medium">
                <span>合计箱数：{selectedSummary.cartons.toFixed(1)} CTNS</span>
                <span>合计体积：{selectedSummary.cbm.toFixed(2)} CBM</span>
                <span>合计毛重：{selectedSummary.gw.toFixed(1)} KG</span>
              </div>
            </div>
            <input
              placeholder="按采购单号 / 客户货号 / 品名 / 客户快速检索..."
              value={orderSearch}
              onChange={(e) => setOrderSearch(e.target.value)}
              className="w-full border border-[#E6E9EF] rounded-lg px-3 py-2 bg-[#F9FAFC]"
            />
            <div className="max-h-56 overflow-y-auto border border-[#E6E9EF] rounded-xl divide-y divide-[#E6E9EF]">
              {filteredCandidates.length === 0 ? (
                <div className="p-4 text-center text-slate-400">没有匹配的在执行订单（清空上方客户筛选可看全部订单）</div>
              ) : (
                filteredCandidates.map((o) => {
                  const checked = selectedOrderIds.includes(o.id)
                  return (
                    <label
                      key={o.id}
                      className={`flex items-center justify-between gap-3 px-3 py-2.5 cursor-pointer hover:bg-slate-50 ${
                        checked ? 'bg-[#FFF9F5]' : ''
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleSelect(o.id, selectedOrderIds, setSelectedOrderIds)}
                          className="rounded text-[#EA5504] focus:ring-[#EA5504]"
                        />
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-800 truncate">
                            [{o.department}·{o.customer_name}] {o.po_contract_no} · {o.customer_sku || o.product_code}
                          </div>
                          <div className="text-[11px] text-slate-500 truncate">
                            {o.product_name} · 交期 {o.base_delivery_date || '待定'}
                            {o.shipment_no ? ` · 原柜号 ${o.shipment_no}` : ''}
                          </div>
                        </div>
                      </div>
                      <div className="text-right text-[11px] text-slate-600 shrink-0">
                        <div>{o.order_qty?.toLocaleString()} pcs / {o.cartons ?? 0} 箱</div>
                        <div className="text-slate-400">{o.total_cbm ?? 0} m³ · {o.total_gw ?? 0} kg</div>
                      </div>
                    </label>
                  )
                })
              )}
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <button onClick={() => setShowAdd(false)} className="px-4 py-2 text-slate-600 hover:bg-slate-100 rounded-xl">
              取消
            </button>
            <button onClick={handleCreate} className="px-5 py-2 bg-[#EA5504] hover:bg-[#D14900] text-white rounded-xl font-medium">
              确认创建拼柜单
            </button>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4">
        {shipments.map((s) => (
          <div key={s.id} className="bg-white rounded-2xl border border-[#E6E9EF] p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-[#FFF3EC] text-[#EA5504] flex items-center justify-center">
                  <Truck className="w-4 h-4" />
                </div>
                <div>
                  <div className="font-bold text-slate-900 text-sm flex items-center gap-2">
                    {s.shipment_no}
                    <span className="text-xs px-2 py-0.5 rounded-full bg-blue-50 text-[#0073EA] font-medium">
                      {s.container_type} · {s.port_of_loading}
                    </span>
                    {s.doc_overdue_3d && (
                      <span className="text-xs px-2 py-0.5 rounded-full bg-[#E2445C] text-white">
                        装运超3天未交单
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-slate-500">
                    客户：{s.customer_name || '多客户拼柜'} · ETD：{s.etd || '待定'} · 船名航次：{s.vessel_voyage || '待定'}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-3">
                <div className="flex gap-4 text-xs bg-[#F6F7FB] px-4 py-2 rounded-xl">
                  <div>
                    <span className="text-slate-400 block">总箱数</span>
                    <strong>{s.total_cartons} CTNS</strong>
                  </div>
                  <div>
                    <span className="text-slate-400 block">总体积</span>
                    <strong>{s.total_cbm} CBM</strong>
                  </div>
                  <div>
                    <span className="text-slate-400 block">总毛重</span>
                    <strong>{s.total_gw} KG</strong>
                  </div>
                </div>
                {canEdit && (
                  <button
                    onClick={() => {
                      setManagingShip(s)
                      setManagingIds((s.orders || []).map((x: any) => x.order_item_id))
                    }}
                    className="px-3 py-2 rounded-xl border border-[#E6E9EF] hover:border-[#EA5504] hover:text-[#EA5504] text-xs font-medium text-slate-700"
                  >
                    + 管理装柜行项目
                  </button>
                )}
              </div>
            </div>

            {s.notes && <div className="text-xs text-slate-500 bg-slate-50 px-3 py-2 rounded-lg">{s.notes}</div>}

            <div className="border border-[#E6E9EF] rounded-xl overflow-hidden">
              <table className="w-full text-xs text-left">
                <thead className="bg-[#F9FAFC] text-slate-500 border-b border-[#E6E9EF]">
                  <tr>
                    <th className="py-2 px-3">分司 / 采购单号</th>
                    <th className="py-2 px-3">客户货号 / 品名</th>
                    <th className="py-2 px-3">装柜数量</th>
                    <th className="py-2 px-3">箱数 / 体积</th>
                    <th className="py-2 px-3">验货状态</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E6E9EF]">
                  {s.orders.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-6 text-center text-slate-400">
                        暂未关联订单行项目，点击右上角「+ 管理装柜行项目」即可勾选带入
                      </td>
                    </tr>
                  ) : (
                    s.orders.map((o: any) => (
                      <tr
                        key={o.order_item_id}
                        onClick={() => onSelectOrder(o.order_item_id)}
                        className="hover:bg-slate-50 cursor-pointer"
                      >
                        <td className="py-2 px-3 font-medium text-slate-800">
                          {o.department} · {o.po_contract_no}
                        </td>
                        <td className="py-2 px-3 text-slate-600">
                          {o.customer_sku} · {o.product_name}
                        </td>
                        <td className="py-2 px-3">{o.qty?.toLocaleString()} pcs</td>
                        <td className="py-2 px-3">
                          {o.cartons} 箱 / {o.cbm} m³
                        </td>
                        <td className="py-2 px-3">
                          <span
                            className={`px-2 py-0.5 rounded text-[11px] font-medium ${
                              o.inspection_status === 'passed'
                                ? 'bg-[#00C875] text-white'
                                : o.inspection_status === 'failed'
                                ? 'bg-[#E2445C] text-white'
                                : 'bg-slate-100 text-slate-500'
                            }`}
                          >
                            {o.inspection_status === 'passed' ? '已合格' : o.inspection_status === 'failed' ? '不合格' : '待验货'}
                          </span>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        ))}
      </div>

      {/* 管理已有拼柜单的装柜订单弹窗 */}
      {managingShip && (
        <div
          onClick={() => setManagingShip(null)}
          className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-2xl border border-[#E6E9EF] shadow-xl w-full max-w-2xl p-5 space-y-4 text-xs"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-sm text-slate-900">
                管理拼柜单「{managingShip.shipment_no}」的装柜行项目（已选 {managingIds.length} 条）
              </h3>
            </div>
            <div className="max-h-80 overflow-y-auto border border-[#E6E9EF] rounded-xl divide-y divide-[#E6E9EF]">
              {availableOrders.map((o) => {
                const checked = managingIds.includes(o.id)
                return (
                  <label key={o.id} className="flex items-center justify-between gap-3 px-3 py-2.5 hover:bg-slate-50 cursor-pointer">
                    <div className="flex items-center gap-2.5">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleSelect(o.id, managingIds, setManagingIds)}
                        className="rounded text-[#EA5504]"
                      />
                      <div>
                        <div className="font-semibold text-slate-800">
                          [{o.department}·{o.customer_name}] {o.po_contract_no} · {o.customer_sku || o.product_code}
                        </div>
                        <div className="text-[11px] text-slate-500">{o.product_name}</div>
                      </div>
                    </div>
                    <div className="text-right text-[11px] text-slate-500">
                      {o.cartons ?? 0} 箱 / {o.total_cbm ?? 0} m³
                    </div>
                  </label>
                )
              })}
            </div>
            <div className="flex justify-end gap-2">
              <button onClick={() => setManagingShip(null)} className="px-4 py-2 text-slate-600 hover:bg-slate-100 rounded-xl">
                取消
              </button>
              <button onClick={handleSaveManagedOrders} className="px-4 py-2 bg-[#EA5504] text-white rounded-xl font-medium">
                保存装柜清单
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

/* ======================== 4. 客户节点模板配置（跟单权限） ======================== */
export const TemplatesView: React.FC<{
  user: UserInfo
  onToast: (msg: string) => void
  onUpdated: () => void
}> = ({ user, onToast, onUpdated }) => {
  const [templates, setTemplates] = useState<CustomerTemplate[]>([])
  const [defaultStages, setDefaultStages] = useState<StageConfig[]>([])
  const [activeTpl, setActiveTpl] = useState<CustomerTemplate | null>(null)
  const [newMode, setNewMode] = useState(false)
  const [code, setCode] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [desc, setDesc] = useState('')
  const [stages, setStages] = useState<StageConfig[]>([])

  const canEdit = ['admin', 'supply_manager', 'merchandiser'].includes(user.role)

  const load = async () => {
    const res = await api.listTemplates()
    setTemplates(res.items || [])
    setDefaultStages(res.default_stages || [])
    if (!activeTpl && res.items?.length) {
      selectTpl(res.items[0])
    }
  }

  useEffect(() => {
    load()
  }, [])

  const selectTpl = (t: CustomerTemplate) => {
    setNewMode(false)
    setActiveTpl(t)
    setCode(t.customer_code)
    setDisplayName(t.display_name)
    setDesc(t.description)
    setStages(JSON.parse(JSON.stringify(t.stages_config)))
  }

  const startNew = () => {
    setNewMode(true)
    setActiveTpl(null)
    setCode('')
    setDisplayName('')
    setDesc('')
    setStages(JSON.parse(JSON.stringify(defaultStages)))
  }

  const save = async () => {
    if (!code.trim() || !displayName.trim()) {
      onToast('请填写客户编码和模板名称')
      return
    }
    try {
      if (newMode) {
        await api.createTemplate({ customer_code: code, display_name: displayName, description: desc, stages_config: stages })
        onToast('新客户节点模板已创建')
      } else if (activeTpl) {
        await api.updateTemplate(activeTpl.id, { customer_code: code, display_name: displayName, description: desc, stages_config: stages })
        onToast('模板已保存更新')
      }
      await load()
      onUpdated()
    } catch (e: any) {
      onToast(e.message)
    }
  }

  const remove = async (id: number) => {
    try {
      await api.deleteTemplate(id)
      onToast('已删除客户模板')
      setActiveTpl(null)
      await load()
      onUpdated()
    } catch (e: any) {
      onToast(e.message)
    }
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
      <div className="bg-white rounded-2xl border border-[#E6E9EF] p-4 space-y-3 h-fit">
        <div className="flex items-center justify-between">
          <h3 className="font-bold text-sm text-slate-900 flex items-center gap-1.5">
            <Settings2 className="w-4 h-4 text-[#EA5504]" /> 客户节点模板列表
          </h3>
          {canEdit && (
            <button onClick={startNew} className="text-xs px-2.5 py-1 rounded-lg bg-[#EA5504] text-white font-medium">
              + 新增客户模板
            </button>
          )}
        </div>
        <div className="space-y-1.5">
          {templates.map((t) => (
            <button
              key={t.id}
              onClick={() => selectTpl(t)}
              className={`w-full text-left p-3 rounded-xl border transition ${
                activeTpl?.id === t.id && !newMode
                  ? 'border-[#EA5504] bg-[#FFF9F5]'
                  : 'border-[#E6E9EF] hover:bg-slate-50'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="font-semibold text-xs text-slate-800">{t.display_name}</span>
                {t.is_default && (
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-500">默认</span>
                )}
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">匹配客户：{t.customer_code}</div>
            </button>
          ))}
        </div>
      </div>

      <div className="lg:col-span-2 bg-white rounded-2xl border border-[#E6E9EF] p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="font-bold text-sm text-slate-900">
            {newMode ? '新增客户跟单模板' : `编辑客户模板：${code}`}
          </h3>
          {!newMode && activeTpl && !activeTpl.is_default && canEdit && (
            <button onClick={() => remove(activeTpl.id)} className="text-xs text-[#E2445C] flex items-center gap-1 hover:underline">
              <Trash2 className="w-3.5 h-3.5" /> 删除模板
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <div>
            <label className="text-slate-500 block mb-1">绑定客户编号（导入合同自动匹配）</label>
            <input
              value={code}
              disabled={!canEdit || (!newMode && activeTpl?.is_default)}
              onChange={(e) => setCode(e.target.value)}
              placeholder="如 EU-A01 / US-C03"
              className="w-full border border-[#E6E9EF] rounded-lg px-3 py-2 disabled:bg-slate-50"
            />
          </div>
          <div>
            <label className="text-slate-500 block mb-1">模板备注名称</label>
            <input
              value={displayName}
              disabled={!canEdit}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="如 EU-A01（拼柜客户）"
              className="w-full border border-[#E6E9EF] rounded-lg px-3 py-2 disabled:bg-slate-50"
            />
          </div>
        </div>

        <div className="border border-[#E6E9EF] rounded-xl overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-[#F6F7FB] text-slate-500 border-b border-[#E6E9EF]">
              <tr>
                <th className="py-2 px-3">启用</th>
                <th className="py-2 px-3">节点名称</th>
                <th className="py-2 px-3">倒推基准</th>
                <th className="py-2 px-3">偏移天数（负数为提前）</th>
                <th className="py-2 px-3">默认关闭责任人</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E6E9EF]">
              {stages.map((st, idx) => (
                <tr key={st.key}>
                  <td className="py-2 px-3">
                    <input
                      type="checkbox"
                      disabled={!canEdit}
                      checked={st.enabled}
                      onChange={(e) => {
                        const cp = [...stages]
                        cp[idx].enabled = e.target.checked
                        setStages(cp)
                      }}
                    />
                  </td>
                  <td className="py-2 px-3 font-medium text-slate-800">{st.name}</td>
                  <td className="py-2 px-3">
                    <select
                      disabled={!canEdit}
                      value={st.anchor}
                      onChange={(e) => {
                        const cp = [...stages]
                        cp[idx].anchor = e.target.value as any
                        setStages(cp)
                      }}
                      className="border border-[#E6E9EF] rounded px-2 py-1 bg-white disabled:bg-slate-50"
                    >
                      <option value="etd">按 ETD / 工厂交期</option>
                      <option value="order_date">按下单日期</option>
                    </select>
                  </td>
                  <td className="py-2 px-3">
                    <input
                      type="number"
                      disabled={!canEdit}
                      value={st.offset_days}
                      onChange={(e) => {
                        const cp = [...stages]
                        cp[idx].offset_days = Number(e.target.value)
                        setStages(cp)
                      }}
                      className="w-20 border border-[#E6E9EF] rounded px-2 py-1 disabled:bg-slate-50"
                    />{' '}
                    天
                  </td>
                  <td className="py-2 px-3 text-slate-600">{st.owner_default || st.owner_role}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {canEdit && (
          <div className="flex justify-end">
            <button onClick={save} className="px-5 py-2 rounded-xl bg-[#EA5504] hover:bg-[#D14900] text-white text-xs font-medium">
              保存客户节点模板
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

/* ======================== 5. 供应商可靠度分级与交付评分 ======================== */
export const SuppliersView: React.FC<{ user: UserInfo; onToast: (msg: string) => void }> = ({ user, onToast }) => {
  const [list, setList] = useState<any[]>([])
  const canEdit = ['admin', 'supply_manager', 'merchandiser'].includes(user.role)
  const load = () => api.listSuppliers().then((r) => setList(r.items || []))
  useEffect(() => {
    load()
  }, [])

  const updateTier = async (id: number, reliability_tier: string) => {
    await api.updateSupplier(id, { reliability_tier })
    onToast('供应商可靠度分级已更新')
    load()
  }

  return (
    <div className="bg-white rounded-2xl border border-[#E6E9EF] overflow-hidden">
      <div className="px-5 py-4 border-b border-[#E6E9EF] flex items-center justify-between">
        <h2 className="font-bold text-sm text-slate-900 flex items-center gap-2">
          <Award className="w-4 h-4 text-[#EA5504]" />
          供应商可靠度分级与交付评分（结合 173 家核心供应商梳理）
        </h2>
        <span className="text-xs text-slate-400">后续将结合归档订单准时率自动计算交付得分</span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-xs text-left">
          <thead className="bg-[#F6F7FB] text-slate-500 border-b border-[#E6E9EF]">
            <tr>
              <th className="py-3 px-4">供应商名称</th>
              <th className="py-3 px-4">工厂编号</th>
              <th className="py-3 px-4">联系人 / 电话</th>
              <th className="py-3 px-4">可靠度分级</th>
              <th className="py-3 px-4">在产 / 红灯单</th>
              <th className="py-3 px-4">综合交付分</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#E6E9EF]">
            {list.map((s) => (
              <tr key={s.id} className="hover:bg-slate-50">
                <td className="py-3 px-4 font-semibold text-slate-800">{s.name}</td>
                <td className="py-3 px-4 text-slate-500">{s.factory_code || '—'}</td>
                <td className="py-3 px-4 text-slate-600">
                  {s.contact_name || '—'} {s.contact_phone}
                </td>
                <td className="py-3 px-4">
                  <select
                    disabled={!canEdit}
                    value={s.reliability_tier}
                    onChange={(e) => updateTier(s.id, e.target.value)}
                    className="border border-[#E6E9EF] rounded-lg px-2 py-1 bg-white font-semibold"
                  >
                    <option value="A">A 级（核心可靠）</option>
                    <option value="B">B 级（常规跟进）</option>
                    <option value="C">C 级（重点盯防）</option>
                    <option value="D">D 级（淘汰观察）</option>
                  </select>
                </td>
                <td className="py-3 px-4">
                  在产 <strong>{s.active_orders}</strong> / 红灯 <strong className="text-[#E2445C]">{s.red_orders}</strong>
                </td>
                <td className="py-3 px-4">
                  <span className="px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 font-bold">
                    {s.delivery_score} 分
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

/* ======================== 6. 账号权限 & 个人 MCP 智能体接入中心 ======================== */
export const McpAndUsersView: React.FC<{
  user: UserInfo
  onToast: (msg: string) => void
  onUserUpdated: (u: UserInfo) => void
}> = ({ user, onToast, onUserUpdated }) => {
  const [users, setUsers] = useState<UserInfo[]>([])
  const [copied, setCopied] = useState(false)
  const [token, setToken] = useState(user.api_token || '')
  const [oldPwd, setOldPwd] = useState('')
  const [newPwd, setNewPwd] = useState('')

  const showMcpCard = !['qa', 'finance'].includes(user.role)
  const showTeamTable = !['qa', 'finance', 'sales'].includes(user.role)

  const load = () => {
    if (showTeamTable) api.listUsers().then((r) => setUsers(r.items || []))
  }
  useEffect(() => {
    load()
  }, [showTeamTable])

  const origin = window.location.origin
  const mcpConfigSnippet = JSON.stringify(
    {
      mcpServers: {
        'order-srm': {
          url: `${origin}/api/mcp`,
          headers: {
            Authorization: `Bearer ${token || '请先生成个人Token'}`,
          },
        },
      },
    },
    null,
    2
  )

  const copyConfig = async () => {
    await navigator.clipboard.writeText(mcpConfigSnippet)
    setCopied(true)
    onToast('已复制 MCP 配置 JSON，可直接粘贴至 Antigravity / WorkBuddy')
    setTimeout(() => setCopied(false), 2000)
  }

  const regenToken = async () => {
    const res = await api.regenerateToken()
    setToken(res.api_token)
    onUserUpdated({ ...user, api_token: res.api_token })
    onToast('已重新生成您的个人 MCP Token（旧 Token 立即失效）')
  }

  const changePwd = async (e: React.FormEvent) => {
    e.preventDefault()
    try {
      await api.changePassword(oldPwd, newPwd)
      setOldPwd('')
      setNewPwd('')
      onToast('密码修改成功')
    } catch (err: any) {
      onToast(err.message)
    }
  }

  const toggleUserActive = async (u: UserInfo) => {
    await api.updateUser(u.id, { is_active: !u.is_active })
    onToast(`已${u.is_active ? '停用' : '启用'}账号 ${u.full_name}`)
    load()
  }

  return (
    <div className="space-y-4">
      <div className={`grid grid-cols-1 ${showMcpCard ? 'lg:grid-cols-2' : 'max-w-lg'} gap-4`}>
        {/* 个人 MCP 智能体接入卡片（品质与财务端口隐藏） */}
        {showMcpCard && (
          <div className="bg-white rounded-2xl border border-[#E6E9EF] p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-sm text-slate-900 flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-[#EA5504]" />
                我的 AI 智能体 MCP 接入凭据（Antigravity / WorkBuddy）
              </h3>
              <button
                onClick={regenToken}
                className="text-xs text-slate-500 hover:text-[#EA5504] flex items-center gap-1"
              >
                <RefreshCw className="w-3.5 h-3.5" /> 重置 Token
              </button>
            </div>
            <p className="text-xs text-slate-500 leading-relaxed">
              此凭据严格绑定您的账号权限（<strong>{user.full_name} · {user.role_label} · {user.department}</strong>）。
              智能体只能检索您有权查看的分司订单与字段，任何通过智能体提交的更新都会进入「预录待确认行」等待跟单审核。
            </p>
            <pre className="bg-slate-900 text-slate-100 text-[11px] p-3.5 rounded-xl overflow-x-auto font-mono">
              {mcpConfigSnippet}
            </pre>
            <button
              onClick={copyConfig}
              className="w-full py-2 rounded-xl bg-[#EA5504] hover:bg-[#D14900] text-white text-xs font-medium flex items-center justify-center gap-1.5"
            >
              {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
              {copied ? '已复制 MCP 接入配置' : '一键复制 MCP 配置（给 Antigravity / WorkBuddy）'}
            </button>
          </div>
        )}

        {/* 修改个人登录密码 */}
        <div className="bg-white rounded-2xl border border-[#E6E9EF] p-5 space-y-3">
          <h3 className="font-bold text-sm text-slate-900 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-[#00C875]" />
            修改当前账号密码（{user.full_name} · {user.role_label}）
          </h3>
          <form onSubmit={changePwd} className="space-y-3 text-xs">
            <div>
              <label className="text-slate-500 block mb-1">原密码</label>
              <input
                type="password"
                required
                value={oldPwd}
                onChange={(e) => setOldPwd(e.target.value)}
                className="w-full border border-[#E6E9EF] rounded-lg px-3 py-2"
              />
            </div>
            <div>
              <label className="text-slate-500 block mb-1">新密码（至少 6 位）</label>
              <input
                type="password"
                required
                value={newPwd}
                onChange={(e) => setNewPwd(e.target.value)}
                className="w-full border border-[#E6E9EF] rounded-lg px-3 py-2"
              />
            </div>
            <button
              type="submit"
              className="px-5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium"
            >
              更新登录密码
            </button>
          </form>
        </div>
      </div>

      {/* 团队组织与账号权限列表（品质、业务、财务端口隐藏） */}
      {showTeamTable && (
        <div className="bg-white rounded-2xl border border-[#E6E9EF] overflow-hidden">
          <div className="px-5 py-4 border-b border-[#E6E9EF] flex items-center justify-between">
            <h3 className="font-bold text-sm text-slate-900 flex items-center gap-2">
              <Users className="w-4 h-4 text-[#EA5504]" />
              团队账号与权限表（共 {users.length} 人）
            </h3>
            <span className="text-xs text-slate-400">业务分司隔离 · 采购价仅本司业务/跟单/供管/财务/管理可见（品质屏蔽价格）</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-[#F6F7FB] text-slate-500 border-b border-[#E6E9EF]">
                <tr>
                  <th className="py-2.5 px-4">姓名 / 账号</th>
                  <th className="py-2.5 px-4">岗位</th>
                  <th className="py-2.5 px-4">系统角色</th>
                  <th className="py-2.5 px-4">数据可见分司</th>
                  <th className="py-2.5 px-4">状态</th>
                  {user.role === 'admin' && <th className="py-2.5 px-4">操作</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E6E9EF]">
                {users.map((u) => (
                  <tr key={u.id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-4 font-semibold text-slate-800">
                      {u.full_name}
                      {u.username !== u.full_name && (
                        <span className="font-normal text-slate-400"> ({u.username})</span>
                      )}
                    </td>
                    <td className="py-2.5 px-4 text-slate-600">{u.title || '—'}</td>
                    <td className="py-2.5 px-4">
                      <span className="px-2 py-0.5 rounded bg-[#F6F7FB] border border-[#E6E9EF] font-medium">
                        {u.role_label}
                      </span>
                    </td>
                    <td className="py-2.5 px-4">{u.department === 'ALL' ? '全公司' : u.department}</td>
                    <td className="py-2.5 px-4">
                      <span className={u.is_active ? 'text-[#00C875] font-medium' : 'text-slate-400'}>
                        {u.is_active ? '启用' : '已停用'}
                      </span>
                    </td>
                    {user.role === 'admin' && (
                      <td className="py-2.5 px-4">
                        {u.id !== user.id && (
                          <button
                            onClick={() => toggleUserActive(u)}
                            className="text-xs text-[#EA5504] hover:underline"
                          >
                            {u.is_active ? '停用' : '启用'}
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  )
}
