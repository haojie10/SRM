import React, { useEffect, useState } from 'react'
import {
  Wallet,
  Search,
  Calendar,
  CheckCircle2,
  X,
  ExternalLink,
  Layers,
  List,
} from 'lucide-react'
import { api } from '../api'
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
}

const DEPARTMENTS = ['ALL', '71司', '73司', '76司', '79司', '80司']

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

export const FactoryPaymentLedgerView: React.FC<Props> = ({
  user,
  refreshTick,
  onSelectOrder,
  onToast,
}) => {
  const [items, setItems] = useState<FactoryPaymentLedgerItem[]>([])
  const [suppliers, setSuppliers] = useState<string[]>([])
  const [canEdit, setCanEdit] = useState(false)
  const [loading, setLoading] = useState(true)
  const [summary, setSummary] = useState<FactoryPaymentSummary>({
    total_count: 0,
    active_count: 0,
    archived_count: 0,
    overdue_count: 0,
    planned_count: 0,
    due_soon_count: 0,
    unscheduled_count: 0,
    paid_count: 0,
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
  const [archiveScope, setArchiveScope] = useState<'all' | 'active' | 'archived'>('all')
  const [viewMode, setViewMode] = useState<'list' | 'supplier'>('list')

  // 编辑弹窗态
  const [editing, setEditing] = useState<FactoryPaymentLedgerItem | null>(null)
  const [fpStatus, setFpStatus] = useState<'unscheduled' | 'planned' | 'paid'>('unscheduled')
  const [fpPlanned, setFpPlanned] = useState('')
  const [fpPaidDate, setFpPaidDate] = useState('')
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
        archive_scope: archiveScope,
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
  }, [q, supplier, department, statusFilter, archiveScope, refreshTick])

  const openEditor = (row: FactoryPaymentLedgerItem, presetPaid = false) => {
    setEditing(row)
    if (presetPaid) {
      setFpStatus('paid')
      setFpPlanned(row.factory_payment_planned_date || '')
      setFpPaidDate(row.factory_payment_date || new Date().toISOString().slice(0, 10))
    } else {
      setFpStatus(row.factory_payment_status || 'unscheduled')
      setFpPlanned(row.factory_payment_planned_date || '')
      setFpPaidDate(row.factory_payment_date || '')
    }
    setFpNote(row.factory_payment_note || '')
  }

  const handleSave = async (forcePaid = false) => {
    if (!editing) return
    const targetStatus = forcePaid ? 'paid' : fpStatus
    if (targetStatus === 'planned' && !fpPlanned) {
      onToast('标记为「计划付款」时，请先选择计划付款日期')
      return
    }
    setSaving(true)
    try {
      await api.updateOrder(editing.id, {
        factory_payment_status: targetStatus,
        factory_payment_planned_date: targetStatus === 'unscheduled' ? null : fpPlanned || null,
        factory_payment_date:
          targetStatus === 'paid'
            ? fpPaidDate || new Date().toISOString().slice(0, 10)
            : targetStatus === 'unscheduled'
            ? null
            : fpPaidDate || null,
        factory_payment_note: fpNote.trim(),
      })
      onToast(
        targetStatus === 'paid'
          ? `已登记 ${editing.po_contract_no} 付款完成`
          : targetStatus === 'planned'
          ? `已登记 ${editing.po_contract_no} 计划付款日：${fpPlanned}`
          : `已重置 ${editing.po_contract_no} 为待排期`
      )
      setEditing(null)
      load()
    } catch (e: any) {
      onToast(e.message || '保存失败')
    } finally {
      setSaving(false)
    }
  }

  // 按供应商分组汇总（方便跟单按工厂核对款项）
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
      const unpaidAmt = summary.price_visible
        ? unpaidRows.reduce((acc, r) => acc + (r.total_amount || 0), 0)
        : null
      return { name, rows, overdue, unpaidCount: unpaidRows.length, unpaidAmt }
    })
  })()

  const renderTable = (rows: FactoryPaymentLedgerItem[]) => (
    <>
      {/* PC 端表格 */}
      <div className="hidden md:block overflow-x-auto">
        <table className="w-full text-xs border-collapse">
          <thead>
            <tr className="bg-[#F9FAFC] text-slate-500 border-b border-[#E6E9EF] text-[11px]">
              <th className="py-2.5 px-3 text-left font-medium min-w-[175px]">供应商</th>
              <th className="py-2.5 px-3 text-left font-medium min-w-[175px]">采购单号 / SKU / 品名</th>
              <th className="py-2.5 px-2.5 text-left font-medium min-w-[100px]">分司 / 客户</th>
              <th className="py-2.5 px-2.5 text-left font-medium min-w-[115px]">付款条款</th>
              {summary.price_visible && (
                <th className="py-2.5 px-2.5 text-right font-medium min-w-[95px]">采购总额</th>
              )}
              <th className="py-2.5 px-2.5 text-left font-medium min-w-[105px]">出运 / 归档</th>
              <th className="py-2.5 px-2.5 text-center font-medium min-w-[105px]">计划付款日</th>
              <th className="py-2.5 px-2.5 text-center font-medium min-w-[105px]">实际付款日</th>
              <th className="py-2.5 px-2.5 text-center font-medium min-w-[110px]">付款状态</th>
              <th className="py-2.5 px-2.5 text-left font-medium min-w-[140px]">付款备注</th>
              <th className="py-2.5 px-3 text-right font-medium min-w-[125px]">操作</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#E6E9EF]">
            {rows.map((r) => (
              <tr key={r.id} className="hover:bg-[#FAFBFE] transition">
                <td className="py-2.5 px-3">
                  <div className="font-semibold text-slate-800">{r.supplier_name}</div>
                  {r.factory_code && (
                    <div className="text-[10px] text-slate-400">{r.factory_code}</div>
                  )}
                </td>
                <td
                  onClick={() => onSelectOrder(r.id)}
                  className="py-2.5 px-3 cursor-pointer group"
                >
                  <div className="font-semibold text-slate-900 group-hover:text-[#EA5504] flex items-center gap-1.5">
                    <span>{r.po_contract_no}</span>
                    {r.line_no > 1 && (
                      <span className="text-[10px] px-1 rounded bg-slate-100 text-slate-600 font-mono">
                        #{r.line_no}
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-slate-500 truncate max-w-[190px]">
                    {r.customer_sku || r.product_code} · {r.product_name}
                  </div>
                </td>
                <td className="py-2.5 px-2.5">
                  <div className="font-medium text-slate-800">{r.department}</div>
                  <div className="text-[11px] text-slate-500 truncate max-w-[105px]">
                    {r.customer_name}
                  </div>
                </td>
                <td className="py-2.5 px-2.5 text-slate-600">
                  {r.payment_term || <span className="text-slate-300">—</span>}
                </td>
                {summary.price_visible && (
                  <td className="py-2.5 px-2.5 text-right font-semibold text-slate-800 tabular-nums">
                    {r.total_amount != null ? `¥${r.total_amount.toLocaleString()}` : '—'}
                  </td>
                )}
                <td className="py-2.5 px-2.5">
                  <div className="flex flex-col gap-0.5">
                    <span
                      className={`inline-flex w-fit text-[10px] px-1.5 py-0.5 rounded font-medium ${
                        r.shipping_docs_done
                          ? 'bg-emerald-50 text-emerald-700'
                          : 'bg-slate-100 text-slate-500'
                      }`}
                    >
                      {r.shipping_docs_done
                        ? `已交单${r.shipping_docs_date ? ` ${r.shipping_docs_date.slice(5)}` : ''}`
                        : '未交单'}
                    </span>
                    {r.is_archived && (
                      <span className="inline-flex w-fit text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-500">
                        订单已归档
                      </span>
                    )}
                  </div>
                </td>
                <td className="py-2.5 px-2.5 text-center font-mono text-slate-700">
                  {r.factory_payment_planned_date || <span className="text-slate-300">—</span>}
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
                <td className="py-2.5 px-2.5 text-slate-600 max-w-[180px] truncate" title={r.factory_payment_note}>
                  {r.factory_payment_note || <span className="text-slate-300">—</span>}
                </td>
                <td className="py-2.5 px-3 text-right">
                  {canEdit ? (
                    <div className="inline-flex items-center gap-1.5">
                      {r.factory_payment_status !== 'paid' && (
                        <button
                          type="button"
                          onClick={() => openEditor(r, true)}
                          className="px-2 py-1 rounded-md bg-[#00C875] hover:bg-emerald-600 text-white text-[11px] font-medium"
                        >
                          已付
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => openEditor(r, false)}
                        className="px-2 py-1 rounded-md border border-[#E6E9EF] hover:border-[#EA5504] hover:text-[#EA5504] text-slate-600 text-[11px] font-medium"
                      >
                        排期/编辑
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
                <div className="font-bold text-slate-900 flex items-center gap-1.5">
                  <span>{r.po_contract_no}</span>
                  {r.is_archived && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-500">已归档</span>
                  )}
                </div>
                <div className="text-slate-700 font-medium truncate">{r.supplier_name}</div>
                <div className="text-[11px] text-slate-400 truncate">
                  {r.department} · {r.customer_name} · {r.payment_term || '未填条款'}
                </div>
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
              <span>计划：{r.factory_payment_planned_date || '—'}</span>
              <span>实付：{r.factory_payment_date || '—'}</span>
              {summary.price_visible && r.total_amount != null && (
                <span className="font-semibold text-slate-800">¥{r.total_amount.toLocaleString()}</span>
              )}
            </div>

            {r.factory_payment_note && (
              <div className="text-[11px] text-slate-600">备注：{r.factory_payment_note}</div>
            )}

            {canEdit && (
              <div className="flex gap-2 pt-0.5">
                {r.factory_payment_status !== 'paid' && (
                  <button
                    type="button"
                    onClick={() => openEditor(r, true)}
                    className="flex-1 py-1.5 rounded-lg bg-[#00C875] text-white font-medium"
                  >
                    标记已付款
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => openEditor(r, false)}
                  className="flex-1 py-1.5 rounded-lg border border-[#E6E9EF] text-slate-700 font-medium"
                >
                  设置计划日期
                </button>
              </div>
            )}
          </div>
        ))}
      </div>
    </>
  )

  return (
    <div className="space-y-4">
      {/* 标题头 */}
      <div className="bg-white rounded-2xl border border-[#E6E9EF] p-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <Wallet className="w-5 h-5 text-[#EA5504]" />
            供应商付款台账（跟单自主维护）
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            登记每笔工厂订单的「计划付款日期」或「已付款」状态；独立于订单归档与全局红灯预警，已归档订单的尾款也可继续跟进。
            {!canEdit && <span className="ml-1.5 text-amber-700 font-medium">（当前账号为只读查看）</span>}
          </p>
        </div>
        <div className="flex items-center gap-1.5 text-xs bg-[#F6F7FB] p-1 rounded-xl border border-[#E6E9EF]">
          <button
            type="button"
            onClick={() => setViewMode('list')}
            className={`px-3 py-1.5 rounded-lg font-medium inline-flex items-center gap-1.5 transition ${
              viewMode === 'list' ? 'bg-white text-[#EA5504] shadow-sm' : 'text-slate-600'
            }`}
          >
            <List className="w-3.5 h-3.5" /> 按急迫度列表
          </button>
          <button
            type="button"
            onClick={() => setViewMode('supplier')}
            className={`px-3 py-1.5 rounded-lg font-medium inline-flex items-center gap-1.5 transition ${
              viewMode === 'supplier' ? 'bg-white text-[#EA5504] shadow-sm' : 'text-slate-600'
            }`}
          >
            <Layers className="w-3.5 h-3.5" /> 按供应商汇总
          </button>
        </div>
      </div>

      {/* 顶部 4 张汇总 KPI 卡（支持点击快筛） */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <button
          type="button"
          onClick={() => setStatusFilter('all')}
          className={`text-left bg-white rounded-xl border p-4 transition ${
            statusFilter === 'all'
              ? 'border-[#EA5504] ring-2 ring-[#EA5504]/10'
              : 'border-[#E6E9EF] hover:border-slate-300'
          }`}
        >
          <div className="text-xs text-slate-500">台账总笔数</div>
          <div className="text-2xl font-bold text-slate-900 mt-1">{summary.total_count}</div>
          <div className="text-[11px] text-slate-400 mt-0.5">
            在执行 {summary.active_count} · 已归档 {summary.archived_count} · 待排期 {summary.unscheduled_count}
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
              : '仅在台账内高亮提醒'}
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
          <div className="text-xs text-slate-500">已排计划付款</div>
          <div className="text-2xl font-bold text-[#0073EA] mt-1">{summary.planned_count}</div>
          <div className="text-[11px] text-slate-400 mt-0.5">
            3天内临期 {summary.due_soon_count} 笔
            {summary.price_visible && summary.unpaid_amount != null
              ? ` · 未付总计 ¥${summary.unpaid_amount.toLocaleString()}`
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
              ? `已付总计 ¥${summary.paid_amount.toLocaleString()}`
              : '已完成供应商结算登记'}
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
              placeholder="搜采购单号 / 供应商 / 客户 / 备注..."
              className="w-full pl-8 pr-3 py-1.5 bg-[#F6F7FB] border border-transparent focus:bg-white focus:border-[#EA5504] rounded-xl focus:outline-none"
            />
          </div>

          <select
            value={supplier}
            onChange={(e) => setSupplier(e.target.value)}
            className="border border-[#E6E9EF] rounded-xl px-3 py-1.5 bg-white text-slate-700 max-w-[220px]"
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

          <select
            value={archiveScope}
            onChange={(e) => setArchiveScope(e.target.value as any)}
            className="border border-[#E6E9EF] rounded-xl px-3 py-1.5 bg-white text-slate-700"
          >
            <option value="all">全部订单（含已归档）</option>
            <option value="active">仅在执行订单</option>
            <option value="archived">仅已归档订单</option>
          </select>
        </div>

        <div className="flex items-center gap-1 flex-wrap">
          {[
            { k: 'all' as const, l: '全部' },
            { k: 'overdue' as const, l: '超期未付' },
            { k: 'planned' as const, l: '计划付款' },
            { k: 'unscheduled' as const, l: '待排期' },
            { k: 'paid' as const, l: '已付款' },
          ].map((tab) => (
            <button
              key={tab.k}
              type="button"
              onClick={() => setStatusFilter(tab.k)}
              className={`px-2.5 py-1.5 rounded-lg font-medium transition ${
                statusFilter === tab.k
                  ? 'bg-[#EA5504] text-white'
                  : 'bg-[#F6F7FB] text-slate-600 hover:bg-slate-200/70'
              }`}
            >
              {tab.l}
            </button>
          ))}
        </div>
      </div>

      {/* 主列表 / 按供应商分组列表 */}
      {loading ? (
        <div className="bg-white rounded-2xl border border-[#E6E9EF] py-16 text-center text-sm text-slate-400">
          正在加载供应商付款台账...
        </div>
      ) : items.length === 0 ? (
        <div className="bg-white rounded-2xl border border-[#E6E9EF] py-16 text-center">
          <Calendar className="w-10 h-10 text-slate-300 mx-auto mb-2" />
          <div className="text-sm text-slate-500">当前筛选条件下暂无付款台账记录</div>
        </div>
      ) : viewMode === 'list' ? (
        <div className="bg-white rounded-2xl border border-[#E6E9EF] overflow-hidden shadow-[0_1px_2px_rgba(16,24,40,0.03)]">
          {renderTable(items)}
        </div>
      ) : (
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
                <div className="flex items-center gap-2">
                  <span className="font-bold text-sm text-slate-900">{grp.name}</span>
                  <span className="text-xs px-2 py-0.5 rounded-full bg-white border border-[#E6E9EF] text-slate-600">
                    共 {grp.rows.length} 笔
                  </span>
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
      )}

      {/* 工厂付款编辑弹窗 */}
      {editing && (
        <div
          onClick={() => setEditing(null)}
          className="fixed inset-0 z-50 bg-slate-900/35 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-2xl border border-[#E6E9EF] shadow-xl w-full max-w-md p-5 space-y-4"
          >
            <div className="flex items-start justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900">更新工厂付款台账</h3>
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
                付款条款：<strong className="text-slate-800">{editing.payment_term || '未填写'}</strong>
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
                <label className="block text-slate-500 mb-1.5">付款状态</label>
                <div className="grid grid-cols-3 gap-1.5">
                  {[
                    { k: 'unscheduled' as const, label: '待排期', cls: 'bg-[#F1F4F9] text-slate-700' },
                    { k: 'planned' as const, label: '计划付款', cls: 'bg-[#0073EA] text-white' },
                    { k: 'paid' as const, label: '已付款', cls: 'bg-[#00C875] text-white' },
                  ].map((opt) => (
                    <button
                      key={opt.k}
                      type="button"
                      disabled={!canEdit}
                      onClick={() => {
                        setFpStatus(opt.k)
                        if (opt.k === 'paid' && !fpPaidDate) {
                          setFpPaidDate(new Date().toISOString().slice(0, 10))
                        }
                      }}
                      className={`py-2 rounded-lg font-medium transition ${opt.cls} ${
                        fpStatus === opt.k ? 'ring-2 ring-offset-1 ring-slate-900' : 'opacity-70 hover:opacity-100'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-500 mb-1">
                    计划付款日期{fpStatus === 'planned' && <span className="text-[#E2445C] ml-0.5">*</span>}
                  </label>
                  <input
                    type="date"
                    disabled={!canEdit || fpStatus === 'unscheduled'}
                    value={fpPlanned}
                    onChange={(e) => setFpPlanned(e.target.value)}
                    className="w-full border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 disabled:bg-slate-50"
                  />
                </div>
                <div>
                  <label className="block text-slate-500 mb-1">实际付款日期</label>
                  <input
                    type="date"
                    disabled={!canEdit || fpStatus !== 'paid'}
                    value={fpPaidDate}
                    onChange={(e) => setFpPaidDate(e.target.value)}
                    className="w-full border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 disabled:bg-slate-50"
                  />
                </div>
              </div>

              <div>
                <label className="block text-slate-500 mb-1">付款备注</label>
                <textarea
                  rows={2}
                  disabled={!canEdit}
                  value={fpNote}
                  onChange={(e) => setFpNote(e.target.value)}
                  placeholder="填写水单号、定金/尾款比例或对账说明..."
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
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setEditing(null)}
                  className="px-3.5 py-1.5 text-xs text-slate-600 hover:bg-slate-100 rounded-lg"
                >
                  关闭
                </button>
                {canEdit && (
                  <>
                    {fpStatus !== 'paid' && (
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => handleSave(true)}
                        className="px-3.5 py-1.5 text-xs font-medium bg-[#00C875] hover:bg-emerald-600 text-white rounded-lg inline-flex items-center gap-1"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        {saving ? '提交中...' : '标记已付款'}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => handleSave(false)}
                      className="px-4 py-1.5 text-xs font-medium bg-[#EA5504] hover:bg-[#D14900] text-white rounded-lg"
                    >
                      {saving ? '保存中...' : '保存'}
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
