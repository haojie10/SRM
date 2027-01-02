import React, { useEffect, useState } from 'react'
import {
  Wallet,
  Search,
  Calendar,
  CalendarDays,
  CheckCircle2,
  X,
  ExternalLink,
  Layers,
  List,
  Archive,
  RotateCcw,
  Tag,
} from 'lucide-react'
import { api } from '../api'
import { previewMonthlySchedule } from '../paymentRules'
import {
  FactoryPaymentLedgerItem,
  FactoryPaymentSummary,
  UserInfo,
} from '../types'

interface Props {
  user: UserInfo
  refreshTick: number
  onSelectOrder: (id: number) => void
  onToast: (msg: string) => void
  onChanged?: () => void
}

const DEPARTMENTS = ['ALL', '71司', '73司', '76司', '79司', '80司']

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

function formatDateWithWeekday(iso: string): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso
  const [y, m, d] = iso.split('-').map(Number)
  const dt = new Date(y, m - 1, d)
  return `${iso}（${WEEKDAYS[dt.getDay()]}）`
}

function getBadgeClass(light: string): string {
  switch (light) {
    case 'green':
      return 'bg-[#00C875] text-white'
    case 'red':
      return 'bg-[#E2445C] text-white'
    case 'yellow':
      return 'bg-[#FDAB3D] text-white'
    case 'idle':
      return 'bg-[#EBF5FF] text-[#0073EA]'
    default:
      return 'bg-[#F1F4F9] text-slate-600'
  }
}

function getTypePillClass(t: string): string {
  if (t === 'monthly') return 'bg-blue-50 text-[#0073EA] border-blue-200'
  if (t === 'deposit_balance') return 'bg-purple-50 text-purple-700 border-purple-200'
  return 'bg-amber-50 text-amber-800 border-amber-200'
}

export const FactoryPaymentLedgerView: React.FC<Props> = ({
  user,
  refreshTick,
  onSelectOrder,
  onToast,
  onChanged,
}) => {
  const [items, setItems] = useState<FactoryPaymentLedgerItem[]>([])
  const [suppliers, setSuppliers] = useState<string[]>([])
  const [canEdit, setCanEdit] = useState(false)
  const [loading, setLoading] = useState(true)
  const [summary, setSummary] = useState<FactoryPaymentSummary>({
    total_count: 0,
    active_count: 0,
    archived_count: 0,
    payment_archived_count: 0,
    overdue_count: 0,
    planned_count: 0,
    due_soon_count: 0,
    unscheduled_count: 0,
    paid_count: 0,
    cod_count: 0,
    monthly_count: 0,
    deposit_balance_count: 0,
    price_visible: false,
    paid_amount: null,
    unpaid_amount: null,
    overdue_amount: null,
  })

  // 筛选态
  const [q, setQ] = useState('')
  const [supplier, setSupplier] = useState('')
  const [department, setDepartment] = useState('ALL')
  const [statusFilter, setStatusFilter] = useState<'all' | 'overdue' | 'planned' | 'unscheduled' | 'paid'>('all')
  const [typeFilter, setTypeFilter] = useState<'all' | 'cod' | 'monthly' | 'deposit_balance'>('all')
  const [paymentArchiveTab, setPaymentArchiveTab] = useState<'active' | 'archived'>('active')
  const [viewMode, setViewMode] = useState<'calendar' | 'type' | 'supplier' | 'list'>('calendar')

  // 编辑弹窗态
  const [editing, setEditing] = useState<FactoryPaymentLedgerItem | null>(null)
  const [fpType, setFpType] = useState<'cod' | 'monthly' | 'deposit_balance'>('cod')
  const [fpCreditDays, setFpCreditDays] = useState('30')
  const [fpWhDate, setFpWhDate] = useState('')
  const [fpDepositPaid, setFpDepositPaid] = useState(false)
  const [fpInvoiceAmt, setFpInvoiceAmt] = useState('')
  const [fpStatus, setFpStatus] = useState<'unscheduled' | 'planned' | 'paid'>('unscheduled')
  const [fpPlanned, setFpPlanned] = useState('')
  const [fpNote, setFpNote] = useState('')
  const [saving, setSaving] = useState(false)

  const load = async () => {
    setLoading(true)
    try {
      const res = await api.listFactoryPayments({
        q: q.trim() || undefined,
        supplier: supplier || undefined,
        department: user.role !== 'sales' && department !== 'ALL' ? department : undefined,
        status: statusFilter,
        payment_type: typeFilter,
        payment_archived: paymentArchiveTab,
      })
      setItems(res.items || [])
      setSuppliers(res.suppliers || [])
      setCanEdit(!!res.can_edit)
      if (res.summary) setSummary(res.summary)
    } catch (e: any) {
      onToast(e.message || '加载供应商付款台账失败')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load()
  }, [q, supplier, department, statusFilter, typeFilter, paymentArchiveTab, refreshTick])

  const openEditor = (row: FactoryPaymentLedgerItem, presetPaid = false) => {
    setEditing(row)
    setFpType(row.factory_payment_type || 'cod')
    setFpCreditDays(String(row.factory_payment_credit_days || 30))
    setFpWhDate(row.warehouse_in_date || '')
    setFpDepositPaid(Boolean(row.factory_deposit_paid))
    setFpInvoiceAmt(row.factory_invoice_amount != null ? String(row.factory_invoice_amount) : '')
    setFpStatus(presetPaid ? 'paid' : row.factory_payment_status || 'unscheduled')
    setFpPlanned(row.factory_payment_planned_date || '')
    setFpNote(row.factory_payment_note || '')
  }

  const handleSave = async (opts?: { forcePaid?: boolean; archiveAfter?: boolean }) => {
    if (!editing) return
    const targetStatus = opts?.forcePaid ? 'paid' : fpStatus
    if (targetStatus === 'planned' && !fpPlanned && !(fpType !== 'cod' && fpWhDate)) {
      onToast('标记为「计划付款」时，请先填写计划付款日期（月结可填进仓日自动推算）')
      return
    }
    setSaving(true)
    try {
      const payload: Record<string, any> = {
        factory_payment_type: fpType,
        factory_payment_credit_days: fpType === 'cod' ? null : Number(fpCreditDays) || 30,
        warehouse_in_date: fpWhDate || null,
        factory_deposit_paid: fpType === 'deposit_balance' ? fpDepositPaid : false,
        factory_invoice_amount: fpInvoiceAmt.trim() === '' ? null : Number(fpInvoiceAmt),
        factory_payment_status: targetStatus,
        factory_payment_planned_date: targetStatus === 'unscheduled' ? null : fpPlanned || null,
        factory_payment_note: fpNote.trim(),
      }
      if (opts?.archiveAfter !== undefined) {
        payload.factory_payment_archived = opts.archiveAfter
      }
      await api.updateOrder(editing.id, payload)
      onToast(
        opts?.archiveAfter
          ? `已归档 ${editing.po_contract_no} 付款记录`
          : targetStatus === 'paid'
          ? `已登记 ${editing.po_contract_no} 付款完成（系统已记录今日付款日期）`
          : `已更新 ${editing.po_contract_no} 付款排期`
      )
      setEditing(null)
      await load()
      onChanged?.()
    } catch (e: any) {
      onToast(e.message || '保存失败')
    } finally {
      setSaving(false)
    }
  }

  const handleQuickArchiveToggle = async (row: FactoryPaymentLedgerItem) => {
    try {
      await api.updateOrder(row.id, {
        factory_payment_archived: !row.factory_payment_archived,
      })
      onToast(
        row.factory_payment_archived
          ? `已恢复 ${row.po_contract_no} 至待跟进付款台账`
          : `已将 ${row.po_contract_no} 付款记录归档`
      )
      await load()
      onChanged?.()
    } catch (e: any) {
      onToast(e.message || '归档操作失败')
    }
  }

  // 1. 按付款日期看板分组（最直观：哪一天要付哪些工厂多少钱，工厂查款 2 秒答复）
  const dateGroups = (() => {
    if (viewMode !== 'calendar') return []
    const overdue: FactoryPaymentLedgerItem[] = []
    const byDate = new Map<string, FactoryPaymentLedgerItem[]>()
    const unscheduledCod: FactoryPaymentLedgerItem[] = []
    const unscheduledMonthly: FactoryPaymentLedgerItem[] = []
    const paidRows: FactoryPaymentLedgerItem[] = []

    items.forEach((it) => {
      if (it.factory_payment_status === 'paid') {
        paidRows.push(it)
      } else if (it.is_overdue) {
        overdue.push(it)
      } else if (it.factory_payment_status === 'planned' && it.factory_payment_planned_date) {
        const dt = it.factory_payment_planned_date
        if (!byDate.has(dt)) byDate.set(dt, [])
        byDate.get(dt)!.push(it)
      } else if (it.factory_payment_type === 'monthly') {
        unscheduledMonthly.push(it)
      } else {
        unscheduledCod.push(it)
      }
    })

    const groups: {
      key: string
      title: string
      subtitle: string
      color: string
      rows: FactoryPaymentLedgerItem[]
      totalAmt: number | null
    }[] = []

    const sumAmt = (rows: FactoryPaymentLedgerItem[]) =>
      summary.price_visible
        ? rows.reduce((acc, r) => acc + (r.factory_invoice_amount ?? r.total_amount ?? 0), 0)
        : null

    if (overdue.length > 0) {
      groups.push({
        key: 'overdue',
        title: '⚠️ 已超计划付款日（需立即打款）',
        subtitle: `涉及 ${new Set(overdue.map((r) => r.supplier_name)).size} 家工厂`,
        color: '#E2445C',
        rows: overdue,
        totalAmt: sumAmt(overdue),
      })
    }

    Array.from(byDate.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .forEach(([dt, rows]) => {
        const factories = Array.from(new Set(rows.map((r) => r.supplier_name)))
        groups.push({
          key: `date-${dt}`,
          title: `📅 ${formatDateWithWeekday(dt)}`,
          subtitle: `当日应付 ${factories.length} 家工厂：${factories.slice(0, 3).join('、')}${factories.length > 3 ? '等' : ''}`,
          color: '#0073EA',
          rows,
          totalAmt: sumAmt(rows),
        })
      })

    if (unscheduledCod.length > 0) {
      groups.push({
        key: 'unscheduled-cod',
        title: '🔔 带款提货 / 定金待排期（需提前申请）',
        subtitle: '出货前需提前走付款申请并排定打款日',
        color: '#FDAB3D',
        rows: unscheduledCod,
        totalAmt: sumAmt(unscheduledCod),
      })
    }

    if (unscheduledMonthly.length > 0) {
      groups.push({
        key: 'unscheduled-monthly',
        title: '📦 月结待填进仓日（填进仓日后自动按规则排款）',
        subtitle: '上半月到期 → 当月月底付；下半月到期 → 下月 15 日付',
        color: '#64748B',
        rows: unscheduledMonthly,
        totalAmt: sumAmt(unscheduledMonthly),
      })
    }

    if (paidRows.length > 0) {
      groups.push({
        key: 'paid',
        title: paymentArchiveTab === 'archived' ? '✅ 已付归档历史记录' : '✅ 已付款（核对无误可一键归档）',
        subtitle: `共 ${paidRows.length} 笔已登记付款`,
        color: '#00C875',
        rows: paidRows,
        totalAmt: sumAmt(paidRows),
      })
    }

    return groups
  })()

  // 2. 按付款类型分组（带款提货 / 月结 / 定金+尾款）
  const typeGroups = (() => {
    if (viewMode !== 'type') return []
    const defs = [
      {
        key: 'cod',
        title: '带款提货（出货前需提前申请）',
        color: '#FDAB3D',
        rows: items.filter((r) => r.factory_payment_type === 'cod'),
      },
      {
        key: 'monthly',
        title: '月结排款（进仓日 + 账期 → 上半月月底付 / 下半月下月15日付）',
        color: '#0073EA',
        rows: items.filter((r) => r.factory_payment_type === 'monthly'),
      },
      {
        key: 'deposit_balance',
        title: '定金 + 尾款（定金核销 + 尾款按条款排款）',
        color: '#8B5CF6',
        rows: items.filter((r) => r.factory_payment_type === 'deposit_balance'),
      },
    ]
    return defs.filter((g) => g.rows.length > 0)
  })()

  // 3. 按供应商分组汇总（方便按工厂答复查款）
  const supplierGroups = (() => {
    if (viewMode !== 'supplier') return []
    const map = new Map<string, FactoryPaymentLedgerItem[]>()
    items.forEach((it) => {
      const k = it.supplier_name || '未知供应商'
      if (!map.has(k)) map.set(k, [])
      map.get(k)!.push(it)
    })
    return Array.from(map.entries()).map(([name, rows]) => {
      const overdue = rows.filter((r) => r.is_overdue).length
      const unpaidRows = rows.filter((r) => r.factory_payment_status !== 'paid')
      const nextDate = unpaidRows
        .map((r) => r.factory_payment_planned_date)
        .filter(Boolean)
        .sort()[0]
      const unpaidAmt = summary.price_visible
        ? unpaidRows.reduce((acc, r) => acc + (r.factory_invoice_amount ?? r.total_amount ?? 0), 0)
        : null
      return { name, rows, overdue, unpaidCount: unpaidRows.length, unpaidAmt, nextDate }
    })
  })()

  const renderTable = (rows: FactoryPaymentLedgerItem[]) => (
    <>
      <div className="hidden md:block overflow-x-auto">
        <table className="w-full text-xs border-collapse">
          <thead>
            <tr className="bg-[#F9FAFC] text-slate-500 border-b border-[#E6E9EF] text-[11px]">
              <th className="py-2.5 px-3 text-left font-medium min-w-[165px]">供应商</th>
              <th className="py-2.5 px-3 text-left font-medium min-w-[165px]">采购单号 / SKU</th>
              <th className="py-2.5 px-2.5 text-left font-medium min-w-[115px]">付款类型 / 条款</th>
              <th className="py-2.5 px-2.5 text-left font-medium min-w-[120px]">进仓 / 到期日</th>
              {summary.price_visible && (
                <>
                  <th className="py-2.5 px-2.5 text-right font-medium min-w-[92px]">采购总额</th>
                  <th className="py-2.5 px-2.5 text-right font-medium min-w-[100px]">开票金额</th>
                </>
              )}
              <th className="py-2.5 px-2.5 text-center font-medium min-w-[100px]">预计付款日</th>
              <th className="py-2.5 px-2.5 text-center font-medium min-w-[98px]">实际付款日</th>
              <th className="py-2.5 px-2.5 text-center font-medium min-w-[108px]">状态</th>
              <th className="py-2.5 px-2.5 text-left font-medium min-w-[125px]">备注</th>
              <th className="py-2.5 px-3 text-right font-medium min-w-[140px]">操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#E6E9EF]">
            {rows.map((r) => (
              <tr key={r.id} className="hover:bg-[#FAFBFE] transition">
                <td className="py-2.5 px-3">
                  <div className="font-semibold text-slate-800">{r.supplier_name}</div>
                  <div className="text-[10px] text-slate-400">
                    {r.department} · {r.customer_name}
                  </div>
                </td>
                <td onClick={() => onSelectOrder(r.id)} className="py-2.5 px-3 cursor-pointer group">
                  <div className="font-semibold text-slate-900 group-hover:text-[#EA5504] flex items-center gap-1.5">
                    <span>{r.po_contract_no}</span>
                    {r.line_no > 1 && (
                      <span className="text-[10px] px-1 rounded bg-slate-100 text-slate-600 font-mono">
                        #{r.line_no}
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-slate-500 truncate max-w-[180px]">
                    {r.customer_sku || r.product_code} · {r.product_name}
                  </div>
                </td>
                <td className="py-2.5 px-2.5">
                  <div className="flex items-center gap-1 flex-wrap">
                    <span
                      className={`text-[10px] px-1.5 py-0.5 rounded border font-medium ${getTypePillClass(
                        r.factory_payment_type
                      )}`}
                    >
                      {r.factory_payment_type_label}
                      {r.factory_payment_credit_days ? ` ${r.factory_payment_credit_days}天` : ''}
                    </span>
                    {r.factory_payment_type === 'deposit_balance' && (
                      <span
                        className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${
                          r.factory_deposit_paid
                            ? 'bg-emerald-50 text-emerald-700'
                            : 'bg-amber-50 text-amber-700'
                        }`}
                      >
                        {r.factory_deposit_paid ? '定金已付' : '定金未付'}
                      </span>
                    )}
                  </div>
                  <div className="text-[10px] text-slate-400 truncate max-w-[140px] mt-0.5">
                    {r.payment_term || '未填条款'}
                  </div>
                </td>
                <td className="py-2.5 px-2.5 text-[11px]">
                  {r.warehouse_in_date ? (
                    <>
                      <div className="text-slate-700 font-mono">进仓 {r.warehouse_in_date.slice(5)}</div>
                      {r.factory_payment_due_date && (
                        <div className="text-[10px] text-slate-400 font-mono">
                          到期 {r.factory_payment_due_date.slice(5)}
                        </div>
                      )}
                    </>
                  ) : (
                    <span className="text-slate-300">
                      {r.factory_payment_type === 'cod'
                        ? `交期 ${r.factory_delivery_date ? r.factory_delivery_date.slice(5) : '待定'}`
                        : '待填进仓日'}
                    </span>
                  )}
                </td>
                {summary.price_visible && (
                  <>
                    <td className="py-2.5 px-2.5 text-right font-medium text-slate-600 tabular-nums">
                      {r.total_amount != null ? `¥${r.total_amount.toLocaleString()}` : '—'}
                    </td>
                    <td className="py-2.5 px-2.5 text-right tabular-nums">
                      {r.factory_invoice_amount != null ? (
                        <div>
                          <div className="font-semibold text-slate-900">
                            ¥{r.factory_invoice_amount.toLocaleString()}
                          </div>
                          {r.total_amount != null && r.factory_invoice_amount !== r.total_amount && (
                            <div className="text-[10px] text-[#EA5504]">
                              差额 {r.factory_invoice_amount - r.total_amount > 0 ? '+' : ''}
                              {(r.factory_invoice_amount - r.total_amount).toFixed(2)}
                            </div>
                          )}
                        </div>
                      ) : canEdit ? (
                        <button
                          type="button"
                          onClick={() => openEditor(r, false)}
                          className="text-[11px] text-[#0073EA] hover:underline"
                        >
                          填写开票额
                        </button>
                      ) : (
                        <span className="text-slate-300">—</span>
                      )}
                    </td>
                  </>
                )}
                <td className="py-2.5 px-2.5 text-center font-mono font-semibold text-slate-800">
                  {r.factory_payment_planned_date || <span className="text-slate-300 font-normal">待排期</span>}
                </td>
                <td className="py-2.5 px-2.5 text-center font-mono text-emerald-700 font-medium">
                  {r.factory_payment_date || <span className="text-slate-300">—</span>}
                </td>
                <td className="py-2.5 px-2.5 text-center">
                  <button
                    type="button"
                    onClick={() => openEditor(r, false)}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition hover:brightness-95 ${getBadgeClass(
                      r.factory_payment_light?.light || 'gray'
                    )}`}
                  >
                    {r.factory_payment_light?.label || '待排期'}
                  </button>
                </td>
                <td className="py-2.5 px-2.5 text-slate-600 max-w-[160px] truncate" title={r.factory_payment_note}>
                  {r.factory_payment_note || <span className="text-slate-300">—</span>}
                </td>
                <td className="py-2.5 px-3 text-right">
                  {canEdit ? (
                    <div className="inline-flex items-center gap-1.5">
                      {r.factory_payment_status !== 'paid' ? (
                        <button
                          type="button"
                          onClick={() => openEditor(r, true)}
                          className="px-2 py-1 rounded-md bg-[#00C875] hover:bg-emerald-600 text-white text-[11px] font-medium"
                        >
                          已付
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => handleQuickArchiveToggle(r)}
                          className="px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-900 text-white text-[11px] font-medium inline-flex items-center gap-1"
                        >
                          {r.factory_payment_archived ? (
                            <>
                              <RotateCcw className="w-3 h-3" /> 恢复
                            </>
                          ) : (
                            <>
                              <Archive className="w-3 h-3" /> 归档
                            </>
                          )}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => openEditor(r, false)}
                        className="px-2 py-1 rounded-md border border-[#E6E9EF] hover:border-[#EA5504] hover:text-[#EA5504] text-slate-600 text-[11px] font-medium"
                      >
                        排期
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onSelectOrder(r.id)}
                      className="text-[11px] text-[#0073EA] hover:underline"
                    >
                      查看订单
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* 手机端卡片 */}
      <div className="md:hidden divide-y divide-[#E6E9EF]">
        {rows.map((r) => (
          <div key={r.id} className="p-3.5 space-y-2 bg-white text-xs">
            <div className="flex items-start justify-between gap-2">
              <div onClick={() => onSelectOrder(r.id)} className="min-w-0 cursor-pointer">
                <div className="font-bold text-slate-900 flex items-center gap-1.5 flex-wrap">
                  <span>{r.po_contract_no}</span>
                  <span className={`text-[10px] px-1.5 py-0.5 rounded border ${getTypePillClass(r.factory_payment_type)}`}>
                    {r.factory_payment_type_label}
                  </span>
                </div>
                <div className="text-slate-700 font-medium truncate">{r.supplier_name}</div>
              </div>
              <button
                type="button"
                onClick={() => openEditor(r, false)}
                className={`shrink-0 px-2.5 py-1 rounded-lg text-[11px] font-medium ${getBadgeClass(
                  r.factory_payment_light?.light || 'gray'
                )}`}
              >
                {r.factory_payment_light?.label || '待排期'}
              </button>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 bg-[#F6F7FB] rounded-lg px-2.5 py-1.5">
              <span>预计：{r.factory_payment_planned_date || '待排'}</span>
              <span>实付：{r.factory_payment_date || '—'}</span>
              {summary.price_visible && (
                <span className="font-semibold text-slate-800">
                  {r.factory_invoice_amount != null
                    ? `开票 ¥${r.factory_invoice_amount.toLocaleString()}`
                    : r.total_amount != null
                    ? `采购 ¥${r.total_amount.toLocaleString()}`
                    : '—'}
                </span>
              )}
            </div>
            {canEdit && (
              <div className="flex gap-2">
                {r.factory_payment_status !== 'paid' ? (
                  <button
                    type="button"
                    onClick={() => openEditor(r, true)}
                    className="flex-1 py-1.5 rounded-lg bg-[#00C875] text-white font-medium"
                  >
                    确认已付款
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => handleQuickArchiveToggle(r)}
                    className="flex-1 py-1.5 rounded-lg bg-slate-800 text-white font-medium"
                  >
                    {r.factory_payment_archived ? '恢复到台账' : '归档此笔付款'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => openEditor(r, false)}
                  className="flex-1 py-1.5 rounded-lg border border-[#E6E9EF] text-slate-700 font-medium"
                >
                  排款设置
                </button>
              </div>
            )}
          </div>
        ))}
      </div>
    </>
  )

  const monthlyPreview =
    fpType !== 'cod' && fpWhDate ? previewMonthlySchedule(fpWhDate, Number(fpCreditDays) || 30) : null

  return (
    <div className="space-y-4">
      {/* 标题头 + 视图切换 + 待跟进/已付归档切换 */}
      <div className="bg-white rounded-2xl border border-[#E6E9EF] p-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <Wallet className="w-5 h-5 text-[#EA5504]" />
            供应商付款排款看板（跟单专属）
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            支持「带款提货（提前申请）/ 月结（进仓日+账期自动算月底或下月15日）/ 定金+尾款」分类管理；按日期直出付款日历，工厂查款秒答复，付完一键归档。
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap text-xs">
          <div className="inline-flex bg-[#F6F7FB] p-1 rounded-xl border border-[#E6E9EF]">
            <button
              type="button"
              onClick={() => setPaymentArchiveTab('active')}
              className={`px-3 py-1.5 rounded-lg font-medium transition ${
                paymentArchiveTab === 'active' ? 'bg-white text-[#EA5504] shadow-sm' : 'text-slate-600'
              }`}
            >
              待跟进付款
            </button>
            <button
              type="button"
              onClick={() => setPaymentArchiveTab('archived')}
              className={`px-3 py-1.5 rounded-lg font-medium transition inline-flex items-center gap-1 ${
                paymentArchiveTab === 'archived' ? 'bg-slate-800 text-white shadow-sm' : 'text-slate-600'
              }`}
            >
              <Archive className="w-3.5 h-3.5" />
              已付归档 ({summary.payment_archived_count})
            </button>
          </div>

          <div className="inline-flex bg-[#F6F7FB] p-1 rounded-xl border border-[#E6E9EF]">
            {[
              { k: 'calendar' as const, label: '付款日期看板', icon: <CalendarDays className="w-3.5 h-3.5" /> },
              { k: 'type' as const, label: '按付款类型', icon: <Tag className="w-3.5 h-3.5" /> },
              { k: 'supplier' as const, label: '按工厂查款', icon: <Layers className="w-3.5 h-3.5" /> },
              { k: 'list' as const, label: '明细列表', icon: <List className="w-3.5 h-3.5" /> },
            ].map((v) => (
              <button
                key={v.k}
                type="button"
                onClick={() => setViewMode(v.k)}
                className={`px-2.5 py-1.5 rounded-lg font-medium inline-flex items-center gap-1 transition ${
                  viewMode === v.k ? 'bg-white text-[#EA5504] shadow-sm' : 'text-slate-600'
                }`}
              >
                {v.icon}
                <span className="hidden sm:inline">{v.label}</span>
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* 顶部 4 张汇总 KPI 卡 */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <button
          type="button"
          onClick={() => {
            setStatusFilter('all')
            setTypeFilter('all')
          }}
          className={`text-left bg-white rounded-xl border p-4 transition ${
            statusFilter === 'all' && typeFilter === 'all'
              ? 'border-[#EA5504] ring-2 ring-[#EA5504]/10'
              : 'border-[#E6E9EF] hover:border-slate-300'
          }`}
        >
          <div className="text-xs text-slate-500">当前视图笔数</div>
          <div className="text-2xl font-bold text-slate-900 mt-1">{summary.total_count}</div>
          <div className="text-[11px] text-slate-400 mt-0.5">
            带款 {summary.cod_count} · 月结 {summary.monthly_count} · 定金+尾 {summary.deposit_balance_count}
          </div>
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter(statusFilter === 'overdue' ? 'all' : 'overdue')}
          className={`text-left bg-white rounded-xl border p-4 transition ${
            statusFilter === 'overdue'
              ? 'border-[#E2445C] ring-2 ring-[#E2445C]/15'
              : 'border-[#E6E9EF] hover:border-[#E2445C]/50'
          }`}
        >
          <div className="text-xs text-slate-500">已超计划日未付</div>
          <div className="text-2xl font-bold text-[#E2445C] mt-1">{summary.overdue_count}</div>
          <div className="text-[11px] text-slate-400 mt-0.5">
            {summary.price_visible && summary.overdue_amount != null
              ? `超期应付 ¥${summary.overdue_amount.toLocaleString()}`
              : '需优先安排打款'}
          </div>
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter(statusFilter === 'planned' ? 'all' : 'planned')}
          className={`text-left bg-white rounded-xl border p-4 transition ${
            statusFilter === 'planned'
              ? 'border-[#0073EA] ring-2 ring-[#0073EA]/15'
              : 'border-[#E6E9EF] hover:border-[#0073EA]/50'
          }`}
        >
          <div className="text-xs text-slate-500">已排具体付款日</div>
          <div className="text-2xl font-bold text-[#0073EA] mt-1">{summary.planned_count}</div>
          <div className="text-[11px] text-slate-400 mt-0.5">
            3天内临期 {summary.due_soon_count} 笔
            {summary.price_visible && summary.unpaid_amount != null
              ? ` · 未付 ¥${summary.unpaid_amount.toLocaleString()}`
              : ''}
          </div>
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter(statusFilter === 'paid' ? 'all' : 'paid')}
          className={`text-left bg-white rounded-xl border p-4 transition ${
            statusFilter === 'paid'
              ? 'border-[#00C875] ring-2 ring-[#00C875]/15'
              : 'border-[#E6E9EF] hover:border-[#00C875]/50'
          }`}
        >
          <div className="text-xs text-slate-500">已付款</div>
          <div className="text-2xl font-bold text-[#00C875] mt-1">{summary.paid_count}</div>
          <div className="text-[11px] text-slate-400 mt-0.5">
            {summary.price_visible && summary.paid_amount != null
              ? `已付合计 ¥${summary.paid_amount.toLocaleString()}`
              : '付完可点击归档'}
          </div>
        </button>
      </div>

      {/* 筛选工具栏 */}
      <div className="bg-white rounded-2xl border border-[#E6E9EF] p-3.5 flex flex-wrap items-center justify-between gap-2.5 text-xs">
        <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[240px]">
          <div className="relative flex-1 min-w-[200px] max-w-xs">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
            <input
              type="text"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="工厂来电查款：搜工厂名 / 采购单号 / 条款..."
              className="w-full pl-8 pr-3 py-1.5 bg-[#F6F7FB] border border-transparent focus:bg-white focus:border-[#EA5504] rounded-xl focus:outline-none"
            />
          </div>

          <select
            value={supplier}
            onChange={(e) => setSupplier(e.target.value)}
            className="border border-[#E6E9EF] rounded-xl px-3 py-1.5 bg-white text-slate-700 max-w-[210px]"
          >
            <option value="">全部供应商</option>
            {suppliers.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>

          {user.role !== 'sales' && (
            <select
              value={department}
              onChange={(e) => setDepartment(e.target.value)}
              className="border border-[#E6E9EF] rounded-xl px-3 py-1.5 bg-white text-slate-700"
            >
              {DEPARTMENTS.map((d) => (
                <option key={d} value={d}>
                  {d === 'ALL' ? '全部分司' : d}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="flex items-center gap-1 flex-wrap">
          {[
            { k: 'all' as const, l: '全部类型' },
            { k: 'cod' as const, l: '带款提货' },
            { k: 'monthly' as const, l: '月结' },
            { k: 'deposit_balance' as const, l: '定金+尾款' },
          ].map((tab) => (
            <button
              key={tab.k}
              type="button"
              onClick={() => setTypeFilter(tab.k)}
              className={`px-2.5 py-1.5 rounded-lg font-medium transition ${
                typeFilter === tab.k
                  ? 'bg-[#EA5504] text-white'
                  : 'bg-[#F6F7FB] text-slate-600 hover:bg-slate-200/70'
              }`}
            >
              {tab.l}
            </button>
          ))}
        </div>
      </div>

      {/* 主视图渲染区 */}
      {loading ? (
        <div className="bg-white rounded-2xl border border-[#E6E9EF] py-16 text-center text-sm text-slate-400">
          正在加载供应商付款排款看板...
        </div>
      ) : items.length === 0 ? (
        <div className="bg-white rounded-2xl border border-[#E6E9EF] py-16 text-center">
          <Calendar className="w-10 h-10 text-slate-300 mx-auto mb-2" />
          <div className="text-sm text-slate-500">当前筛选条件下暂无付款记录</div>
        </div>
      ) : viewMode === 'calendar' ? (
        <div className="space-y-4">
          {dateGroups.map((grp) => (
            <div
              key={grp.key}
              className="bg-white rounded-2xl border border-[#E6E9EF] overflow-hidden shadow-[0_1px_2px_rgba(16,24,40,0.03)]"
            >
              <div
                className="px-4 py-3 border-b border-[#E6E9EF] flex flex-wrap items-center justify-between gap-2 bg-[#FAFBFE]"
                style={{ borderLeft: `4px solid ${grp.color}` }}
              >
                <div>
                  <div className="font-bold text-sm text-slate-900 flex items-center gap-2">
                    <span>{grp.title}</span>
                    <span className="text-xs px-2 py-0.5 rounded-full bg-white border border-[#E6E9EF] text-slate-600 font-medium">
                      {grp.rows.length} 笔
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">{grp.subtitle}</div>
                </div>
                {grp.totalAmt != null && (
                  <div className="text-xs bg-white border border-[#E6E9EF] px-3 py-1.5 rounded-xl font-bold text-slate-900 tabular-nums">
                    合计：¥{grp.totalAmt.toLocaleString()}
                  </div>
                )}
              </div>
              {renderTable(grp.rows)}
            </div>
          ))}
        </div>
      ) : viewMode === 'type' ? (
        <div className="space-y-4">
          {typeGroups.map((grp) => (
            <div
              key={grp.key}
              className="bg-white rounded-2xl border border-[#E6E9EF] overflow-hidden shadow-[0_1px_2px_rgba(16,24,40,0.03)]"
            >
              <div
                className="px-4 py-3 border-b border-[#E6E9EF] flex items-center justify-between bg-[#FAFBFE]"
                style={{ borderLeft: `4px solid ${grp.color}` }}
              >
                <span className="font-bold text-sm text-slate-900">{grp.title}</span>
                <span className="text-xs px-2 py-0.5 rounded-full bg-white border border-[#E6E9EF] text-slate-600">
                  {grp.rows.length} 笔
                </span>
              </div>
              {renderTable(grp.rows)}
            </div>
          ))}
        </div>
      ) : viewMode === 'supplier' ? (
        <div className="space-y-4">
          {supplierGroups.map((grp) => (
            <div
              key={grp.name}
              className="bg-white rounded-2xl border border-[#E6E9EF] overflow-hidden shadow-[0_1px_2px_rgba(16,24,40,0.03)]"
            >
              <div
                className="px-4 py-3 border-b border-[#E6E9EF] flex flex-wrap items-center justify-between gap-2 bg-[#FAFBFE]"
                style={{ borderLeft: `4px solid ${grp.overdue > 0 ? '#E2445C' : '#EA5504'}` }}
              >
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-bold text-sm text-slate-900">{grp.name}</span>
                  <span className="text-xs px-2 py-0.5 rounded-full bg-white border border-[#E6E9EF] text-slate-600">
                    共 {grp.rows.length} 笔
                  </span>
                  {grp.nextDate && (
                    <span className="text-xs px-2 py-0.5 rounded-full bg-blue-50 text-[#0073EA] font-medium">
                      最近排款日：{grp.nextDate}
                    </span>
                  )}
                  {grp.overdue > 0 && (
                    <span className="text-xs px-2 py-0.5 rounded-full bg-red-50 text-[#E2445C] font-semibold">
                      超期未付 {grp.overdue} 笔
                    </span>
                  )}
                </div>
                <div className="text-xs text-slate-500 flex items-center gap-3">
                  <span>未付 {grp.unpaidCount} 笔</span>
                  {grp.unpaidAmt != null && (
                    <span className="font-semibold text-slate-800">
                      未付小计：¥{grp.unpaidAmt.toLocaleString()}
                    </span>
                  )}
                </div>
              </div>
              {renderTable(grp.rows)}
            </div>
          ))}
        </div>
      ) : (
        <div className="bg-white rounded-2xl border border-[#E6E9EF] overflow-hidden shadow-[0_1px_2px_rgba(16,24,40,0.03)]">
          {renderTable(items)}
        </div>
      )}

      {/* 排款编辑弹窗（带月结公式实时推算） */}
      {editing && (
        <div
          onClick={() => setEditing(null)}
          className="fixed inset-0 z-50 bg-slate-900/35 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-2xl border border-[#E6E9EF] shadow-xl w-full max-w-lg p-5 space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-start justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900">更新供应商付款排期</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {editing.po_contract_no} · {editing.supplier_name}
                </p>
              </div>
              <button
                onClick={() => setEditing(null)}
                className="p-1 text-slate-400 hover:bg-slate-100 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="text-xs bg-[#F6F7FB] border border-[#E6E9EF] rounded-xl px-3 py-2 flex items-center justify-between gap-2">
              <span className="text-slate-500">
                合同付款条款：<strong className="text-slate-800">{editing.payment_term || '未填写'}</strong>
              </span>
              {summary.price_visible && editing.total_amount != null && (
                <span className="font-semibold text-slate-800 shrink-0">
                  ¥{editing.total_amount.toLocaleString()}
                </span>
              )}
            </div>

            {!canEdit && (
              <div className="text-xs bg-amber-50 border border-amber-200 text-amber-800 rounded-lg px-3 py-2">
                当前角色（{user.role_label}）仅可查看，仅跟单 / 供管经理 / 管理层可编辑。
              </div>
            )}

            <div className="space-y-3 text-xs">
              <div>
                <label className="block text-slate-500 mb-1.5">付款类型分类</label>
                <div className="grid grid-cols-3 gap-1.5">
                  {[
                    { k: 'cod' as const, label: '带款提货(提前申请)' },
                    { k: 'monthly' as const, label: '月结排款' },
                    { k: 'deposit_balance' as const, label: '定金 + 尾款' },
                  ].map((opt) => (
                    <button
                      key={opt.k}
                      type="button"
                      disabled={!canEdit}
                      onClick={() => setFpType(opt.k)}
                      className={`py-2 px-1.5 rounded-lg font-medium border transition ${
                        fpType === opt.k
                          ? 'bg-[#FFF3EC] border-[#EA5504] text-[#EA5504]'
                          : 'bg-white border-[#E6E9EF] text-slate-600'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {fpType === 'deposit_balance' && (
                <label className="flex items-center justify-between bg-[#F9FAFC] border border-[#E6E9EF] rounded-xl px-3 py-2 cursor-pointer">
                  <span className="text-slate-700 font-medium">
                    定金已付{editing.factory_deposit_date ? `（${editing.factory_deposit_date}）` : ''}
                  </span>
                  <input
                    type="checkbox"
                    disabled={!canEdit}
                    checked={fpDepositPaid}
                    onChange={(e) => setFpDepositPaid(e.target.checked)}
                    className="rounded text-[#EA5504]"
                  />
                </label>
              )}

              {fpType !== 'cod' && (
                <div className="bg-[#FFF9F5] border border-[#FFE4D4] rounded-xl p-3 space-y-2">
                  <div className="text-[11px] font-semibold text-[#EA5504]">
                    月结排款公式：进仓日 + 账期 → 上半月到期当月月底付；下半月到期下月 15 日付
                  </div>
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="block text-slate-500 mb-1">进仓日期</label>
                      <input
                        type="date"
                        disabled={!canEdit}
                        value={fpWhDate}
                        onChange={(e) => {
                          const v = e.target.value
                          setFpWhDate(v)
                          const calc = previewMonthlySchedule(v, Number(fpCreditDays) || 30)
                          if (calc) {
                            setFpPlanned(calc.plannedDate)
                            if (fpStatus === 'unscheduled') setFpStatus('planned')
                          }
                        }}
                        className="w-full bg-white border border-[#E6E9EF] rounded-lg px-2.5 py-1.5"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-500 mb-1">月结账期（天）</label>
                      <input
                        type="number"
                        min={0}
                        disabled={!canEdit}
                        value={fpCreditDays}
                        onChange={(e) => {
                          const v = e.target.value
                          setFpCreditDays(v)
                          const calc = previewMonthlySchedule(fpWhDate, Number(v) || 30)
                          if (calc) setFpPlanned(calc.plannedDate)
                        }}
                        className="w-full bg-white border border-[#E6E9EF] rounded-lg px-2.5 py-1.5"
                      />
                    </div>
                  </div>
                  {monthlyPreview && (
                    <div className="text-[11px] text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-2.5 py-1.5 font-medium">
                      自动推算：{monthlyPreview.explanation}
                    </div>
                  )}
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-500 mb-1">预计付款日期</label>
                  <input
                    type="date"
                    disabled={!canEdit || fpStatus === 'paid'}
                    value={fpPlanned}
                    onChange={(e) => {
                      setFpPlanned(e.target.value)
                      if (e.target.value && fpStatus === 'unscheduled') setFpStatus('planned')
                    }}
                    className="w-full border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 disabled:bg-slate-50"
                  />
                </div>
                <div>
                  <label className="block text-slate-500 mb-1">开票金额（跟单按扣款后实开填写）</label>
                  <input
                    type="number"
                    step="0.01"
                    disabled={!canEdit}
                    value={fpInvoiceAmt}
                    onChange={(e) => setFpInvoiceAmt(e.target.value)}
                    placeholder={
                      editing.total_amount != null
                        ? `采购总额 ¥${editing.total_amount}`
                        : '输入实际开票金额'
                    }
                    className="w-full border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 disabled:bg-slate-50"
                  />
                </div>
              </div>

              <div>
                <label className="block text-slate-500 mb-1">实际付款日（点按钮自动记录）</label>
                <div className="w-full border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 bg-slate-50 text-slate-600 font-mono">
                  {editing.factory_payment_date || '待确认已付款'}
                </div>
              </div>

              <div>
                <label className="block text-slate-500 mb-1">付款备注</label>
                <textarea
                  rows={2}
                  disabled={!canEdit}
                  value={fpNote}
                  onChange={(e) => setFpNote(e.target.value)}
                  placeholder="填写付款申请单号、水单号、定金/尾款比例或对账说明..."
                  className="w-full border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 disabled:bg-slate-50"
                />
              </div>
            </div>

            <div className="flex items-center justify-between pt-2 border-t border-[#E6E9EF]">
              <button
                type="button"
                onClick={() => {
                  const oid = editing.id
                  setEditing(null)
                  onSelectOrder(oid)
                }}
                className="text-xs text-[#0073EA] hover:underline flex items-center gap-1"
              >
                打开订单详情 <ExternalLink className="w-3 h-3" />
              </button>
              <div className="flex gap-2 flex-wrap justify-end">
                <button
                  type="button"
                  onClick={() => setEditing(null)}
                  className="px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-100 rounded-lg"
                >
                  关闭
                </button>
                {canEdit && (
                  <>
                    {editing.factory_payment_status === 'paid' && !editing.factory_payment_archived && (
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => handleSave({ forcePaid: true, archiveAfter: true })}
                        className="px-3 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-900 text-white rounded-lg inline-flex items-center gap-1"
                      >
                        <Archive className="w-3.5 h-3.5" /> 归档此笔付款
                      </button>
                    )}
                    {fpStatus !== 'paid' && (
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => handleSave({ forcePaid: true })}
                        className="px-3.5 py-1.5 text-xs font-medium bg-[#00C875] hover:bg-emerald-600 text-white rounded-lg inline-flex items-center gap-1"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        {saving ? '提交中...' : '确认已付款'}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => handleSave()}
                      className="px-4 py-1.5 text-xs font-medium bg-[#EA5504] hover:bg-[#D14900] text-white rounded-lg"
                    >
                      {saving ? '保存中...' : '保存排期'}
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
