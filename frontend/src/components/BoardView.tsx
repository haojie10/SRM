import React, { useState } from 'react'
import {
  ChevronDown,
  ChevronRight,
  Zap,
  Check,
  X,
  Copy,
  AlertTriangle,
  ExternalLink,
  Calendar,
  Package,
  Archive,
  RotateCcw,
  Lock,
  Unlock,
} from 'lucide-react'
import { api } from '../api'
import { BoardKpis, MilestoneItem, OrderItem, StagingItem, UserInfo } from '../types'

interface Props {
  user: UserInfo
  orders: OrderItem[]
  kpis: BoardKpis
  groupMode: 'urgency' | 'department' | 'customer' | 'supplier'
  archivedView?: boolean
  onSelectOrder: (id: number) => void
  onRefresh: () => void
  onToast: (msg: string) => void
  onQuickFilter: (severity: string) => void
  activeSeverity: string
}

// 表格主展示的核心节点列顺序（合同回签与出运交单由财务确认；工艺单分业务提供+路径与跟单发厂两步）
const BOARD_STAGE_COLUMNS = [
  { key: 'contract_sign', label: '合同回签(财务)' },
  { key: 'artwork_provide', label: '工艺单提供(业务)' },
  { key: 'artwork_send_factory', label: '工艺单发厂(跟单)' },
  { key: 'pre_sample', label: '产前样(品质)' },
  { key: 'lab_test', label: '第三方检测' },
  { key: 'material_ready', label: '物料齐套' },
  { key: 'production_start', label: '大货上线' },
  { key: 'bulk_sample', label: '大货样(品质)' },
  { key: 'goods_ready', label: '工厂完货' },
  { key: 'inspection', label: '验货报告' },
  { key: 'shipping_docs', label: '出运交单(财务)' },
]

const STAGE_PATH_META: Record<
  string,
  {
    field: 'artwork_path' | 'pre_sample_path' | 'lab_test_report_path' | 'inspection_report_path'
    label: string
    placeholder: string
    shortDoneLabel: string
  }
> = {
  artwork_provide: {
    field: 'artwork_path',
    label: '工艺单内部路径（闭环必填）',
    placeholder: '\\\\fileserver\\share\\Artwork\\2027\\工艺单.pdf',
    shortDoneLabel: '已提供 · 路径',
  },
  pre_sample: {
    field: 'pre_sample_path',
    label: '产前样路径（闭环必填）',
    placeholder: '\\\\fileserver\\share\\QA_Samples\\2027\\产前样确认单.pdf',
    shortDoneLabel: '已确认 · 路径',
  },
  lab_test: {
    field: 'lab_test_report_path',
    label: '第三方检测报告路径（闭环必填）',
    placeholder: '\\\\fileserver\\share\\QA_LabTests\\2027\\检测报告.pdf',
    shortDoneLabel: '已通过 · 报告',
  },
  inspection: {
    field: 'inspection_report_path',
    label: '验货报告路径（闭环必填）',
    placeholder: '\\\\fileserver\\share\\QA_Reports\\2027\\验货报告.pdf',
    shortDoneLabel: '合格 · 报告',
  },
}

function getPillClass(light: string): string {
  switch (light) {
    case 'green':
      return 'bg-[#00C875] text-white hover:brightness-95'
    case 'yellow':
      return 'bg-[#FDAB3D] text-white hover:brightness-95'
    case 'red':
      return 'bg-[#E2445C] text-white hover:brightness-95'
    case 'gray':
      return 'bg-[#EEF0F4] text-slate-400 hover:bg-slate-200'
    default:
      return 'bg-[#F1F4F9] text-slate-600 hover:bg-[#E5EAF2]'
  }
}

function getFactoryPaymentPillClass(light: string): string {
  switch (light) {
    case 'green':
      return 'bg-[#00C875] text-white hover:brightness-95'
    case 'red':
      return 'bg-[#E2445C] text-white hover:brightness-95'
    case 'yellow':
      return 'bg-[#FDAB3D] text-white hover:brightness-95'
    case 'idle':
      return 'bg-[#EBF5FF] text-[#0073EA] hover:bg-[#DCEEFF]'
    default:
      return 'bg-[#F1F4F9] text-slate-500 hover:bg-[#E5EAF2]'
  }
}

export const BoardView: React.FC<Props> = ({
  user,
  orders,
  kpis,
  groupMode,
  archivedView = false,
  onSelectOrder,
  onRefresh,
  onToast,
  onQuickFilter,
  activeSeverity,
}) => {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
  const [editingCell, setEditingCell] = useState<{
    order: OrderItem
    ms: MilestoneItem
  } | null>(null)
  const [msStatus, setMsStatus] = useState('pending')
  const [msPlanned, setMsPlanned] = useState('')
  const [msActual, setMsActual] = useState('')
  const [msNote, setMsNote] = useState('')
  const [msReportPath, setMsReportPath] = useState('')
  const [savingMs, setSavingMs] = useState(false)
  const [editingPaymentOrder, setEditingPaymentOrder] = useState<OrderItem | null>(null)
  const [fpStatus, setFpStatus] = useState<'unscheduled' | 'planned' | 'paid'>('unscheduled')
  const [fpPlanned, setFpPlanned] = useState('')
  const [fpPaidDate, setFpPaidDate] = useState('')
  const [fpNote, setFpNote] = useState('')
  const [savingFp, setSavingFp] = useState(false)
  const [stagingBusyId, setStagingBusyId] = useState<number | null>(null)
  const [archivingId, setArchivingId] = useState<number | null>(null)
  const [confirmStaging, setConfirmStaging] = useState<{
    order: OrderItem
    staging: StagingItem
    action: 'approve' | 'reject'
  } | null>(null)

  const canReviewStaging =
    user.role === 'admin' || user.role === 'supply_manager' || user.role === 'merchandiser'
  const isQa = user.role === 'qa'
  const isFinance = user.role === 'finance'
  const visibleStageColumns = isQa
    ? BOARD_STAGE_COLUMNS.filter((c) =>
        ['pre_sample', 'lab_test', 'bulk_sample', 'inspection'].includes(c.key)
      )
    : isFinance
    ? BOARD_STAGE_COLUMNS.filter((c) => ['contract_sign', 'shipping_docs'].includes(c.key))
    : BOARD_STAGE_COLUMNS
  const showFactoryPaymentCol = !isQa
  const showFinancePriceCol = isFinance

  const openMilestoneModal = (order: OrderItem, ms: MilestoneItem) => {
    setEditingCell({ order, ms })
    setMsStatus(ms.status)
    setMsPlanned(ms.planned_date || '')
    // 业务在列表点击未闭环的「工艺单提供」时默认预填今日，便于直接输入路径+时间一步闭环
    const defaultActual =
      ms.stage_key === 'artwork_provide' && ms.can_edit && !ms.actual_date
        ? new Date().toISOString().slice(0, 10)
        : ms.actual_date || ''
    setMsActual(defaultActual)
    setMsNote(ms.note || '')
    const pathMeta = STAGE_PATH_META[ms.stage_key]
    setMsReportPath(pathMeta ? order[pathMeta.field] || '' : '')
  }

  const saveMilestone = async (forceDone = false) => {
    if (!editingCell) return
    const finalStatus = forceDone ? 'done' : msStatus
    const pathMeta = STAGE_PATH_META[editingCell.ms.stage_key]
    if (pathMeta && finalStatus === 'done' && !msReportPath.trim()) {
      onToast(`「${editingCell.ms.stage_name}」标记为已完成闭环前，必须先填写${pathMeta.label.replace('（闭环必填）', '')}`)
      return
    }
    setSavingMs(true)
    try {
      const payload: Record<string, any> = {
        status: finalStatus,
        planned_date: msPlanned || null,
        actual_date:
          finalStatus === 'done'
            ? msActual || new Date().toISOString().slice(0, 10)
            : msActual || null,
        note: msNote,
      }
      if (pathMeta) {
        payload[pathMeta.field] = msReportPath.trim()
      }
      await api.updateMilestone(editingCell.order.id, editingCell.ms.stage_key, payload)
      const plannedChanged = (msPlanned || '') !== (editingCell.ms.planned_date || '')
      onToast(
        editingCell.ms.stage_key === 'artwork_provide' && finalStatus === 'done'
          ? '工艺单提供已闭环，已生成催促跟单发工厂警示'
          : plannedChanged && msPlanned
          ? `已更新「${editingCell.ms.stage_name}」计划日并自动手调锁定（改 ETD 不覆盖）`
          : `已更新「${editingCell.ms.stage_name}」并记录时间线`
      )
      setEditingCell(null)
      onRefresh()
    } catch (e: any) {
      onToast(e.message || '更新失败')
    } finally {
      setSavingMs(false)
    }
  }

  const unlockMilestoneDate = async () => {
    if (!editingCell) return
    setSavingMs(true)
    try {
      const updatedOrder: OrderItem = await api.updateMilestone(
        editingCell.order.id,
        editingCell.ms.stage_key,
        { is_manual_date: false }
      )
      const updatedMs = updatedOrder.milestones.find(
        (m) => m.stage_key === editingCell.ms.stage_key
      )
      if (updatedMs) {
        setEditingCell({ order: updatedOrder, ms: updatedMs })
        setMsPlanned(updatedMs.planned_date || '')
      }
      onToast(`已解除「${editingCell.ms.stage_name}」手调锁定并恢复按基准交期倒推`)
      onRefresh()
    } catch (e: any) {
      onToast(e.message || '解除锁定失败')
    } finally {
      setSavingMs(false)
    }
  }

  const openPaymentModal = (order: OrderItem) => {
    setEditingPaymentOrder(order)
    setFpStatus(order.factory_payment_status || 'unscheduled')
    setFpPlanned(order.factory_payment_planned_date || '')
    setFpPaidDate(order.factory_payment_date || '')
    setFpNote(order.factory_payment_note || '')
  }

  const saveFactoryPayment = async (forcePaid = false) => {
    if (!editingPaymentOrder) return
    const targetStatus = forcePaid ? 'paid' : fpStatus
    if (targetStatus === 'planned' && !fpPlanned) {
      onToast('标记为「计划付款」时，请先选择计划付款日期')
      return
    }
    setSavingFp(true)
    try {
      const payload: Record<string, any> = {
        factory_payment_status: targetStatus,
        factory_payment_planned_date: targetStatus === 'unscheduled' ? null : fpPlanned || null,
        factory_payment_date:
          targetStatus === 'paid'
            ? fpPaidDate || new Date().toISOString().slice(0, 10)
            : targetStatus === 'unscheduled'
            ? null
            : fpPaidDate || null,
        factory_payment_note: fpNote.trim(),
      }
      await api.updateOrder(editingPaymentOrder.id, payload)
      onToast(
        targetStatus === 'paid'
          ? '已登记工厂付款完成并写入时间线'
          : targetStatus === 'planned'
          ? `已登记计划付款日期：${fpPlanned}`
          : '已重置为待排期'
      )
      setEditingPaymentOrder(null)
      onRefresh()
    } catch (e: any) {
      onToast(e.message || '保存工厂付款记录失败')
    } finally {
      setSavingFp(false)
    }
  }

  const executeStagingAction = async () => {
    if (!confirmStaging) return
    const { staging: st, action } = confirmStaging
    setStagingBusyId(st.id)
    try {
      if (action === 'approve') {
        await api.approveStaging(st.id)
        onToast('已确认覆盖原订单行（保留原有数据），旧值已写入审计时间线')
      } else {
        await api.rejectStaging(st.id)
        onToast('已拒绝预录变更，继续沿用原订单数据')
      }
      setConfirmStaging(null)
      onRefresh()
    } catch (e: any) {
      onToast(e.message || '操作失败')
    } finally {
      setStagingBusyId(null)
    }
  }

  const handleArchiveToggle = async (e: React.MouseEvent, o: OrderItem) => {
    e.stopPropagation()
    setArchivingId(o.id)
    try {
      if (o.is_archived) {
        await api.unarchiveOrder(o.id)
        onToast(`已将 ${o.po_contract_no} 恢复至前台执行看板`)
      } else {
        await api.archiveOrder(o.id)
        onToast(`已将 ${o.po_contract_no} 归档（可在左侧「归档订单」查看）`)
      }
      onRefresh()
    } catch (err: any) {
      onToast(err.message || '操作失败')
    } finally {
      setArchivingId(null)
    }
  }

  const copyLanPath = async (e: React.MouseEvent, path: string, label = '路径') => {
    e.stopPropagation()
    try {
      await navigator.clipboard.writeText(path)
      onToast(`已复制${label}：` + path)
    } catch {
      onToast('请点击订单详情复制路径')
    }
  }

  // 根据 groupMode 生成分组
  const buildGroups = (): { key: string; title: string; color: string; rows: OrderItem[] }[] => {
    if (archivedView) {
      return [{ key: 'archived', title: '已归档历史订单', color: '#64748B', rows: orders }]
    }
    if (groupMode === 'urgency') {
      const g1 = orders.filter((o) => o.urgency_group === 'urgent')
      const g2 = orders.filter((o) => o.urgency_group === 'upcoming')
      const g3 = orders.filter((o) => o.urgency_group === 'normal')
      return [
        { key: 'urgent', title: '红灯预警 & 急单 / 待确认预录（ETD 15天内）', color: '#E2445C', rows: g1 },
        { key: 'upcoming', title: '近期出运 & 临期盯防（16–30天）', color: '#FDAB3D', rows: g2 },
        { key: 'normal', title: '正常推进订单（30天以上）', color: '#00C875', rows: g3 },
      ].filter((g) => g.rows.length > 0)
    }

    const palette = ['#EA5504', '#0073EA', '#00C875', '#8B5CF6', '#FDAB3D', '#E2445C']
    const map = new Map<string, OrderItem[]>()
    orders.forEach((o) => {
      const k =
        groupMode === 'department'
          ? o.department
          : groupMode === 'customer'
          ? o.customer_name
          : o.supplier_name
      if (!map.has(k)) map.set(k, [])
      map.get(k)!.push(o)
    })
    return Array.from(map.entries()).map(([k, rows], i) => ({
      key: k,
      title: k,
      color: palette[i % palette.length],
      rows,
    }))
  }

  const groups = buildGroups()

  // 统计同一采购单+产品编号出现多行的情况，便于界面展示 #1 / #2 行次区分
  const sameSkuCountMap = new Map<string, number>()
  orders.forEach((o) => {
    const k = `${o.po_contract_no}__${o.product_code}`
    sameSkuCountMap.set(k, (sameSkuCountMap.get(k) || 0) + 1)
  })

  return (
    <div className="space-y-4">
      {/* 顶部方案 A 简洁白底 KPI 卡片（按岗位边界展示，支持点击快筛） */}
      {!archivedView && (
        <div
          className={`grid grid-cols-2 ${
            isQa || isFinance ? 'lg:grid-cols-3' : 'lg:grid-cols-4'
          } gap-3`}
        >
          <button
            onClick={() => onQuickFilter('')}
            className={`text-left bg-white rounded-xl border p-4 transition ${
              activeSeverity === ''
                ? 'border-[#EA5504] ring-2 ring-[#EA5504]/10'
                : 'border-[#E6E9EF] hover:border-slate-300'
            }`}
          >
            <div className="text-xs text-slate-500">
              {user.role === 'sales' ? `${user.department}在执行订单` : '在执行订单'}
            </div>
            <div className="text-2xl font-bold text-slate-900 mt-1">{kpis.total_active}</div>
            <div className="text-[11px] text-slate-400 mt-0.5">
              {isQa
                ? '品质管控全公司订单'
                : `未回签合同 ${kpis.unsigned_contracts} 笔`}
            </div>
          </button>

          <button
            onClick={() => onQuickFilter(activeSeverity === 'red' ? '' : 'red')}
            className={`text-left bg-white rounded-xl border p-4 transition ${
              activeSeverity === 'red'
                ? 'border-[#E2445C] ring-2 ring-[#E2445C]/15'
                : 'border-[#E6E9EF] hover:border-[#E2445C]/50'
            }`}
          >
            <div className="text-xs text-slate-500">
              {isQa
                ? '品质红灯异常订单'
                : isFinance
                ? '财务红灯异常订单'
                : '红灯逾期 / 异常订单'}
            </div>
            <div className="text-2xl font-bold text-[#E2445C] mt-1">{kpis.red_orders}</div>
            <div className="text-[11px] text-slate-400 mt-0.5">
              共 {kpis.open_red_alerts} 条待责任人关闭
            </div>
          </button>

          {!isFinance && (
            <button
              onClick={() => onQuickFilter(activeSeverity === 'special' ? '' : 'special')}
              className={`text-left bg-white rounded-xl border p-4 transition ${
                activeSeverity === 'special'
                  ? 'border-[#EA5504] ring-2 ring-[#EA5504]/15'
                  : 'border-[#E6E9EF] hover:border-[#EA5504]/50'
              }`}
            >
              <div className="text-xs text-slate-500">特采 / 带病下行</div>
              <div className="text-2xl font-bold text-[#EA5504] mt-1">{kpis.special_concession}</div>
              <div className="text-[11px] text-slate-400 mt-0.5">品质双控点暴露 · 须闭环</div>
            </button>
          )}

          {isFinance && (
            <div className="text-left bg-white rounded-xl border border-[#E6E9EF] p-4">
              <div className="text-xs text-slate-500">逾期未回签合同（待财务收口）</div>
              <div className="text-2xl font-bold text-[#EA5504] mt-1">{kpis.unsigned_contracts}</div>
              <div className="text-[11px] text-slate-400 mt-0.5">跟单线下交单 · 财务核对闭环</div>
            </div>
          )}

          {!isQa && !isFinance && (
            <button
              onClick={() => onQuickFilter(activeSeverity === 'staging' ? '' : 'staging')}
              className={`text-left bg-white rounded-xl border p-4 transition ${
                activeSeverity === 'staging'
                  ? 'border-[#0073EA] ring-2 ring-[#0073EA]/15'
                  : 'border-[#E6E9EF] hover:border-[#0073EA]/50'
              }`}
            >
              <div className="text-xs text-slate-500">待确认预录变更</div>
              <div className="text-2xl font-bold text-[#0073EA] mt-1">{kpis.pending_stagings}</div>
              <div className="text-[11px] text-slate-400 mt-0.5">改单重导 / AI 智能体提交</div>
            </button>
          )}
        </div>
      )}

      {groups.length === 0 ? (
        <div className="bg-white rounded-2xl border border-[#E6E9EF] py-16 text-center">
          <Package className="w-10 h-10 text-slate-300 mx-auto mb-2" />
          <div className="text-sm text-slate-500">当前筛选条件下暂无订单</div>
        </div>
      ) : (
        groups.map((grp) => {
          const isCollapsed = !!collapsed[grp.key]
          return (
            <div
              key={grp.key}
              className="bg-white rounded-2xl border border-[#E6E9EF] overflow-hidden shadow-[0_1px_2px_rgba(16,24,40,0.03)]"
            >
              {/* 分组头部 */}
              <button
                type="button"
                onClick={() => setCollapsed((p) => ({ ...p, [grp.key]: !p[grp.key] }))}
                className="w-full px-4 py-3 flex items-center justify-between hover:bg-slate-50/70 transition border-b border-[#E6E9EF]"
                style={{ borderLeft: `4px solid ${grp.color}` }}
              >
                <div className="flex items-center gap-2">
                  {isCollapsed ? (
                    <ChevronRight className="w-4 h-4 text-slate-400" />
                  ) : (
                    <ChevronDown className="w-4 h-4 text-slate-400" />
                  )}
                  <span className="text-sm font-bold" style={{ color: grp.color }}>
                    {grp.title}
                  </span>
                  <span className="text-xs px-2 py-0.5 rounded-full bg-[#F6F7FB] text-slate-500 font-medium">
                    {grp.rows.length}
                  </span>
                </div>
                <span className="hidden md:inline text-[11px] text-slate-400">
                  点击色块更新节点 · 点击合同号打开右侧时间线抽屉
                </span>
              </button>

              {!isCollapsed && (
                <>
                  {/* ========== PC 端：monday.com 整格填色分组矩阵表格 ========== */}
                  <div className="hidden md:block overflow-x-auto">
                    <table className="w-full text-xs border-collapse">
                      <thead>
                        <tr className="bg-[#F9FAFC] text-slate-500 border-b border-[#E6E9EF] text-[11px]">
                          <th className="py-2.5 px-3 text-left font-medium sticky left-0 z-10 bg-[#F9FAFC] min-w-[230px] sticky-col-shadow">
                            产品 / 采购单号 / 客户货号
                          </th>
                          <th className="py-2.5 px-2.5 text-left font-medium min-w-[115px]">分司 / 客户</th>
                          <th className="py-2.5 px-2.5 text-left font-medium min-w-[102px]">基准交期</th>
                          {showFinancePriceCol && (
                            <th className="py-2.5 px-2.5 text-left font-medium min-w-[140px]">单价 / 总额 / 条款</th>
                          )}
                          {visibleStageColumns.map((col) => (
                            <th key={col.key} className="py-2.5 px-1 text-center font-medium min-w-[92px]">
                              {col.label}
                            </th>
                          ))}
                          {showFactoryPaymentCol && (
                            <th className="py-2.5 px-1 text-center font-medium min-w-[100px]">
                              工厂付款(跟单)
                            </th>
                          )}
                          <th className="py-2.5 px-2.5 text-left font-medium min-w-[132px]">状态 / 责任人</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E6E9EF]">
                        {grp.rows.map((o) => {
                          const msMap = new Map(o.milestones.map((m) => [m.stage_key, m]))
                          const owners = Array.from(new Set(o.open_alerts.map((a) => a.owner_name)))
                          const showLineBadge =
                            (o.line_no ?? 1) > 1 ||
                            (sameSkuCountMap.get(`${o.po_contract_no}__${o.product_code}`) || 0) > 1
                          return (
                            <React.Fragment key={o.id}>
                              <tr className="hover:bg-[#FAFBFE] transition group">
                                {/* 左侧固定信息列 */}
                                <td
                                  onClick={() => onSelectOrder(o.id)}
                                  className="py-2.5 px-3 sticky left-0 z-10 bg-white group-hover:bg-[#FAFBFE] cursor-pointer sticky-col-shadow"
                                >
                                  <div className="flex items-center gap-2.5">
                                    {o.image_url ? (
                                      <img
                                        src={o.image_url}
                                        alt={o.product_code}
                                        className="w-10 h-10 rounded-lg object-cover border border-[#E6E9EF] shrink-0"
                                      />
                                    ) : (
                                      <div className="w-10 h-10 rounded-lg bg-[#FFF3EC] text-[#EA5504] font-semibold text-[10px] flex items-center justify-center shrink-0">
                                        {o.department}
                                      </div>
                                    )}
                                    <div className="min-w-0">
                                      <div className="flex items-center gap-1.5">
                                        <span className="font-semibold text-slate-900 group-hover:text-[#EA5504] transition">
                                          {o.po_contract_no}
                                        </span>
                                        {showLineBadge && (
                                          <span className="text-[10px] px-1.5 py-0.2 rounded bg-slate-100 text-slate-600 border border-[#E6E9EF] font-mono font-semibold">
                                            #{o.line_no ?? 1}
                                          </span>
                                        )}
                                        {o.is_special_concession && (
                                          <span className="text-[10px] px-1.5 py-0.2 rounded bg-[#E2445C] text-white font-medium">
                                            特采
                                          </span>
                                        )}
                                      </div>
                                      <div className="text-[11px] text-slate-600 truncate max-w-[175px]">
                                        {o.customer_sku || o.product_code} · {o.product_name}
                                      </div>
                                      <div className="text-[10px] text-slate-400 truncate max-w-[175px]">
                                        {showLineBadge && o.customer_po ? `PO:${o.customer_po} · ` : ''}
                                        {o.supplier_name} · {o.order_qty.toLocaleString()} pcs
                                      </div>
                                    </div>
                                  </div>
                                </td>

                                {/* 分司 / 客户 */}
                                <td onClick={() => onSelectOrder(o.id)} className="py-2.5 px-2.5 cursor-pointer">
                                  <div className="font-medium text-slate-800">{o.department}</div>
                                  <div className="text-[11px] text-slate-500 truncate max-w-[115px]">
                                    {o.customer_name}
                                  </div>
                                  {o.shipment_no && (
                                    <div className="text-[10px] text-[#0073EA] font-mono mt-0.5">
                                      柜:{o.shipment_no}
                                    </div>
                                  )}
                                </td>

                                {/* ETD / 工厂交期 */}
                                <td onClick={() => onSelectOrder(o.id)} className="py-2.5 px-2.5 cursor-pointer">
                                  <div className="font-semibold text-slate-800">
                                    {o.base_delivery_date || '待定'}
                                  </div>
                                  <div className="flex items-center gap-1 mt-0.5">
                                    <span
                                      className={`text-[10px] px-1.5 py-0.2 rounded ${
                                        o.etd
                                          ? 'bg-emerald-50 text-emerald-700'
                                          : 'bg-amber-50 text-amber-700'
                                      }`}
                                    >
                                      {o.base_date_source}
                                    </span>
                                    {o.days_to_base !== null && (
                                      <span
                                        className={`text-[10px] font-medium ${
                                          o.days_to_base <= 15 ? 'text-[#E2445C]' : 'text-slate-400'
                                        }`}
                                      >
                                        {o.days_to_base >= 0 ? `剩${o.days_to_base}天` : `超${-o.days_to_base}天`}
                                      </span>
                                    )}
                                  </div>
                                </td>

                                {/* 财务专属：采购单价 / 总额 / 付款条款列 */}
                                {showFinancePriceCol && (
                                  <td onClick={() => onSelectOrder(o.id)} className="py-2.5 px-2.5 cursor-pointer">
                                    <div className="font-semibold text-slate-900 tabular-nums">
                                      {o.total_amount != null ? `¥${o.total_amount.toLocaleString()}` : '—'}
                                    </div>
                                    <div className="text-[10px] text-slate-500 tabular-nums">
                                      单价：{o.unit_price != null ? `¥${o.unit_price}` : '—'}
                                    </div>
                                    <div className="text-[10px] text-slate-400 truncate max-w-[140px]">
                                      {o.payment_term || '未填条款'}
                                    </div>
                                  </td>
                                )}

                                {/* monday.com 整格填色状态胶囊列 */}
                                {visibleStageColumns.map((col) => {
                                  const ms = msMap.get(col.key)
                                  if (!ms) {
                                    return (
                                      <td key={col.key} className="p-1 text-center">
                                        <div className="h-9 rounded-md bg-slate-50 text-slate-300 flex items-center justify-center text-[10px]">
                                          —
                                        </div>
                                      </td>
                                    )
                                  }

                                  // 工艺单提供 / 产前样 / 第三方检测 / 验货报告：已有路径时展示快捷复制入口；业务在列表可直接点击填工艺单路径与时间
                                  const stagePathMeta = STAGE_PATH_META[col.key]
                                  const stagePathValue = stagePathMeta ? o[stagePathMeta.field] : ''
                                  const isQuickArtworkProvide =
                                    col.key === 'artwork_provide' && ms.can_edit && ms.status !== 'done'

                                  const isManualLocked =
                                    Boolean(ms.is_manual_date) && ms.status !== 'done' && ms.status !== 'na'

                                  return (
                                    <td key={col.key} className="p-1">
                                      <button
                                        type="button"
                                        onClick={() => openMilestoneModal(o, ms)}
                                        title={`${ms.stage_name} | 计划: ${ms.planned_date || '无'}${isManualLocked ? '（已手调锁定，改ETD不自动覆写）' : ''} | 责任人: ${ms.owner_name}${stagePathValue ? ` | 路径: ${stagePathValue}` : isQuickArtworkProvide ? ' | 点击直接填写工艺单时间与内部路径' : ''}`}
                                        className={`relative w-full h-9 px-1.5 rounded-md text-[11px] font-medium flex flex-col items-center justify-center leading-tight transition ${getPillClass(
                                          ms.traffic_light.light
                                        )}`}
                                      >
                                        {isManualLocked && (
                                          <Lock
                                            className="w-2.5 h-2.5 absolute top-1 right-1 opacity-80"
                                            aria-label="已手调锁定"
                                          />
                                        )}
                                        <span className="truncate max-w-full">
                                          {col.key === 'artwork_provide' && stagePathValue && ms.status === 'done'
                                            ? `${ms.actual_date ? `${ms.actual_date.slice(5).replace('-', '/')} ` : ''}已提供`
                                            : stagePathMeta && stagePathValue && ms.status === 'done'
                                            ? stagePathMeta.shortDoneLabel
                                            : ms.traffic_light.label}
                                        </span>
                                        {stagePathMeta && stagePathValue ? (
                                          <span
                                            onClick={(e) =>
                                              copyLanPath(
                                                e,
                                                stagePathValue,
                                                stagePathMeta.label.replace('（闭环必填）', '')
                                              )
                                            }
                                            className="inline-flex items-center gap-0.5 text-[9px] opacity-90 underline mt-0.5"
                                          >
                                            <Copy className="w-2.5 h-2.5" /> 复制路径
                                          </span>
                                        ) : isQuickArtworkProvide ? (
                                          <span className="text-[9px] opacity-85 underline mt-0.5">
                                            填时间/路径
                                          </span>
                                        ) : null}
                                      </button>
                                    </td>
                                  )
                                })}

                                {/* 工厂付款台账列（跟单维护，独立于归档与全局红灯；品质端口隐藏） */}
                                {showFactoryPaymentCol && (
                                  <td className="p-1">
                                    <button
                                      type="button"
                                      onClick={() => openPaymentModal(o)}
                                      title={`工厂付款台账 | 供应商: ${o.supplier_name} | 付款条款: ${o.payment_term || '未填'} | 计划日: ${o.factory_payment_planned_date || '无'} | 实付日: ${o.factory_payment_date || '无'}${o.factory_payment_note ? ` | 备注: ${o.factory_payment_note}` : ''}`}
                                      className={`w-full h-9 px-1.5 rounded-md text-[11px] font-medium flex flex-col items-center justify-center leading-tight transition ${getFactoryPaymentPillClass(
                                        o.factory_payment_light?.light || 'gray'
                                      )}`}
                                    >
                                      <span className="truncate max-w-full">
                                        {o.factory_payment_light?.label || '待排期'}
                                      </span>
                                      {o.factory_payment_status === 'planned' &&
                                        o.factory_payment_planned_date &&
                                        (o.factory_payment_light?.light === 'red' ||
                                          o.factory_payment_light?.light === 'yellow') && (
                                          <span className="text-[9px] opacity-90 mt-0.5">
                                            计划 {o.factory_payment_planned_date.slice(5).replace('-', '/')}
                                          </span>
                                        )}
                                    </button>
                                  </td>
                                )}

                                {/* 状态 / 责任人 / 闭环归档列 */}
                                <td onClick={() => onSelectOrder(o.id)} className="py-2.5 px-2.5 cursor-pointer">
                                  {o.is_archived ? (
                                    <div className="flex items-center gap-1.5 flex-wrap">
                                      <span className="text-[11px] text-slate-500 font-medium">已归档</span>
                                      {canReviewStaging && (
                                        <button
                                          type="button"
                                          disabled={archivingId === o.id}
                                          onClick={(e) => handleArchiveToggle(e, o)}
                                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-[#E6E9EF] bg-white hover:border-[#EA5504] hover:text-[#EA5504] text-slate-600 text-[11px] font-medium"
                                        >
                                          <RotateCcw className="w-3 h-3" />
                                          恢复
                                        </button>
                                      )}
                                    </div>
                                  ) : owners.length > 0 ? (
                                    <div className="flex flex-wrap gap-1">
                                      {owners.slice(0, 2).map((name) => (
                                        <span
                                          key={name}
                                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-red-50 text-[#E2445C] text-[11px] font-medium"
                                        >
                                          <AlertTriangle className="w-3 h-3" />
                                          {name}
                                        </span>
                                      ))}
                                    </div>
                                  ) : o.can_archive ? (
                                    <div className="flex items-center gap-1.5 flex-wrap">
                                      <span className="text-[11px] text-[#00C875] font-semibold">全部闭环</span>
                                      {canReviewStaging && (
                                        <button
                                          type="button"
                                          disabled={archivingId === o.id}
                                          onClick={(e) => handleArchiveToggle(e, o)}
                                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#EA5504] hover:bg-[#D14900] text-white text-[11px] font-medium"
                                        >
                                          <Archive className="w-3 h-3" />
                                          {archivingId === o.id ? '归档中' : '归档'}
                                        </button>
                                      )}
                                    </div>
                                  ) : (
                                    <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-[#F1F4F9] text-slate-600 text-[11px] font-medium">
                                      进行中
                                    </span>
                                  )}
                                </td>
                              </tr>

                              {/* ========== 橙色虚线悬浮「预录变更待确认行」（改单重导 & MCP 智能体共用） ========== */}
                              {o.pending_stagings.map((st) => (
                                <tr key={`staging-${st.id}`} className="bg-[#FFF6F0]">
                                  <td
                                    colSpan={
                                      visibleStageColumns.length +
                                      4 +
                                      (showFactoryPaymentCol ? 1 : 0) +
                                      (showFinancePriceCol ? 1 : 0)
                                    }
                                    className="px-4 py-2.5 border-y border-dashed border-[#EA5504]/60"
                                  >
                                    <div className="flex flex-wrap items-center justify-between gap-3">
                                      <div className="flex flex-wrap items-center gap-2 text-xs">
                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#EA5504] text-white font-semibold text-[11px]">
                                          <Zap className="w-3 h-3" />
                                          预录变更待确认
                                        </span>
                                        <span className="font-medium text-slate-700">{st.source_label}</span>
                                        <span className="text-slate-400">·</span>
                                        <div className="flex flex-wrap items-center gap-1.5">
                                          {Object.entries(st.diff_fields || {}).map(([k, v]) => (
                                            <span
                                              key={k}
                                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white border border-[#EA5504]/30 text-[11px]"
                                            >
                                              <span className="text-slate-500">{v.label}:</span>
                                              <span className="line-through text-slate-400">
                                                {String(v.old ?? '空')}
                                              </span>
                                              <span className="text-[#EA5504] font-semibold">
                                                → {String(v.new ?? '')}
                                              </span>
                                            </span>
                                          ))}
                                        </div>
                                      </div>

                                      {canReviewStaging ? (
                                        <div className="flex items-center gap-2 shrink-0">
                                          <button
                                            disabled={stagingBusyId === st.id}
                                            onClick={() => setConfirmStaging({ order: o, staging: st, action: 'approve' })}
                                            className="px-3 py-1.5 rounded-lg bg-[#EA5504] hover:bg-[#D14900] text-white text-xs font-medium inline-flex items-center gap-1"
                                          >
                                            <Check className="w-3.5 h-3.5" />
                                            确认覆盖原行
                                          </button>
                                          <button
                                            disabled={stagingBusyId === st.id}
                                            onClick={() => setConfirmStaging({ order: o, staging: st, action: 'reject' })}
                                            className="px-3 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-100 text-slate-600 text-xs font-medium inline-flex items-center gap-1"
                                          >
                                            <X className="w-3.5 h-3.5" />
                                            沿用原数据
                                          </button>
                                        </div>
                                      ) : (
                                        <span className="text-[11px] text-[#EA5504]">等待跟单核对确认</span>
                                      )}
                                    </div>
                                  </td>
                                </tr>
                              ))}
                            </React.Fragment>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>

                  {/* ========== 手机端 H5 自适应卡片视图（参考 monday.com 移动端） ========== */}
                  <div className="md:hidden divide-y divide-[#E6E9EF]">
                    {grp.rows.map((o) => (
                      <div key={o.id} className="p-3.5 space-y-2.5 bg-white">
                        <div className="flex items-start justify-between gap-2" onClick={() => onSelectOrder(o.id)}>
                          <div className="flex items-center gap-2.5 min-w-0">
                            {o.image_url ? (
                              <img
                                src={o.image_url}
                                alt={o.product_code}
                                className="w-11 h-11 rounded-xl object-cover border border-[#E6E9EF] shrink-0"
                              />
                            ) : (
                              <div className="w-11 h-11 rounded-xl bg-[#FFF3EC] text-[#EA5504] font-bold text-xs flex items-center justify-center shrink-0">
                                {o.department}
                              </div>
                            )}
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="font-bold text-sm text-slate-900">{o.po_contract_no}</span>
                                {o.is_special_concession && (
                                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#E2445C] text-white">特采</span>
                                )}
                              </div>
                              <div className="text-xs text-slate-600 truncate">
                                {o.customer_sku || o.product_code} · {o.product_name}
                              </div>
                              <div className="text-[11px] text-slate-400">
                                {o.department} · {o.customer_name} · {o.order_qty.toLocaleString()} pcs
                              </div>
                            </div>
                          </div>
                          <div className="text-right shrink-0">
                            <div className="text-xs font-semibold text-slate-800 flex items-center gap-1 justify-end">
                              <Calendar className="w-3 h-3 text-[#EA5504]" />
                              {o.base_delivery_date || '待定'}
                            </div>
                            <div className="text-[10px] text-slate-400">{o.base_date_source}</div>
                          </div>
                        </div>

                        {/* 手机端横向滚动状态胶囊 */}
                        <div className="flex gap-1.5 overflow-x-auto pb-1">
                          {o.milestones
                            .filter((m) => m.status !== 'na')
                            .map((ms) => (
                              <button
                                key={ms.stage_key}
                                onClick={() => openMilestoneModal(o, ms)}
                                className={`shrink-0 px-2.5 py-1.5 rounded-lg text-[11px] font-medium inline-flex items-center gap-1 ${getPillClass(
                                  ms.traffic_light.light
                                )}`}
                              >
                                {ms.is_manual_date && ms.status !== 'done' && (
                                  <Lock className="w-2.5 h-2.5 opacity-85" />
                                )}
                                {ms.stage_name}: {ms.traffic_light.label}
                              </button>
                            ))}
                          {showFactoryPaymentCol && (
                            <button
                              onClick={() => openPaymentModal(o)}
                              className={`shrink-0 px-2.5 py-1.5 rounded-lg text-[11px] font-medium ${getFactoryPaymentPillClass(
                                o.factory_payment_light?.light || 'gray'
                              )}`}
                            >
                              工厂付款: {o.factory_payment_light?.label || '待排期'}
                            </button>
                          )}
                        </div>

                        {/* 手机端验货报告快捷复制 */}
                        {o.inspection_report_path && (
                          <button
                            onClick={(e) => copyLanPath(e, o.inspection_report_path)}
                            className="w-full text-left px-2.5 py-1.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] flex items-center justify-between"
                          >
                            <span className="truncate font-mono">验货报告：{o.inspection_report_path}</span>
                            <Copy className="w-3.5 h-3.5 shrink-0 ml-2" />
                          </button>
                        )}

                        {/* 手机端待确认预录卡 */}
                        {o.pending_stagings.map((st) => (
                          <div
                            key={st.id}
                            className="rounded-xl bg-[#FFF6F0] border border-dashed border-[#EA5504] p-2.5 space-y-2 text-xs"
                          >
                            <div className="font-semibold text-[#EA5504] flex items-center gap-1">
                              <Zap className="w-3.5 h-3.5" />
                              待确认预录 · {st.source_label}
                            </div>
                            <div className="flex flex-wrap gap-1">
                              {Object.entries(st.diff_fields || {}).map(([k, v]) => (
                                <span key={k} className="bg-white px-2 py-0.5 rounded border border-orange-200 text-[11px]">
                                  {v.label}: {String(v.old ?? '空')} → <strong>{String(v.new)}</strong>
                                </span>
                              ))}
                            </div>
                            {canReviewStaging && (
                              <div className="flex gap-2">
                                <button
                                  onClick={() => setConfirmStaging({ order: o, staging: st, action: 'approve' })}
                                  className="flex-1 py-1.5 rounded-lg bg-[#EA5504] text-white font-medium"
                                >
                                  确认覆盖
                                </button>
                                <button
                                  onClick={() => setConfirmStaging({ order: o, staging: st, action: 'reject' })}
                                  className="flex-1 py-1.5 rounded-lg bg-white border border-slate-300 text-slate-600"
                                >
                                  沿用原数据
                                </button>
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
          )
        })
      )}

      {/* ========== 预录覆盖 / 沿用原数据 二次确认防误操作弹窗 ========== */}
      {confirmStaging && (
        <div
          onClick={() => setConfirmStaging(null)}
          className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[1px] flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-2xl border border-[#E6E9EF] shadow-xl w-full max-w-md p-5 space-y-4"
          >
            <div className="flex items-start gap-3">
              <div
                className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                  confirmStaging.action === 'approve'
                    ? 'bg-[#FFF3EC] text-[#EA5504]'
                    : 'bg-slate-100 text-slate-600'
                }`}
              >
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  {confirmStaging.action === 'approve'
                    ? '二次确认：覆盖原订单数据？'
                    : '二次确认：放弃预录并沿用原数据？'}
                </h3>
                <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                  {confirmStaging.action === 'approve'
                    ? `确认后将使用最新变更覆盖订单「${confirmStaging.order.po_contract_no}」（原行其余已有数据完整保留，旧值自动记入审计时间线）。`
                    : `确认后将丢弃来自「${confirmStaging.staging.source_label}」的预录变更，保持订单「${confirmStaging.order.po_contract_no}」原数据不变。`}
                </p>
              </div>
            </div>

            <div className="bg-[#F6F7FB] rounded-xl p-3 border border-[#E6E9EF] space-y-1.5 text-xs">
              <div className="text-[11px] font-semibold text-slate-500">本次涉及差异明细：</div>
              {Object.entries(confirmStaging.staging.diff_fields || {}).map(([k, v]) => (
                <div key={k} className="flex items-center justify-between gap-2 bg-white px-2.5 py-1.5 rounded-lg border border-[#E6E9EF]">
                  <span className="text-slate-600 font-medium">{v.label}</span>
                  <span className="text-right">
                    <span className="line-through text-slate-400 mr-1.5">{String(v.old ?? '空')}</span>
                    <span className="text-[#EA5504] font-semibold">→ {String(v.new ?? '')}</span>
                  </span>
                </div>
              ))}
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setConfirmStaging(null)}
                className="px-4 py-2 text-xs text-slate-600 hover:bg-slate-100 rounded-xl"
              >
                返回再检查
              </button>
              <button
                type="button"
                disabled={stagingBusyId === confirmStaging.staging.id}
                onClick={executeStagingAction}
                className={`px-4 py-2 text-xs font-medium text-white rounded-xl ${
                  confirmStaging.action === 'approve'
                    ? 'bg-[#EA5504] hover:bg-[#D14900]'
                    : 'bg-slate-800 hover:bg-slate-900'
                }`}
              >
                {stagingBusyId === confirmStaging.staging.id
                  ? '处理中...'
                  : confirmStaging.action === 'approve'
                  ? '确认无误，覆盖原数据'
                  : '确认放弃，沿用原数据'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========== 点击工厂付款胶囊弹出的紧凑编辑弹窗 ========== */}
      {editingPaymentOrder && (() => {
        const canEditFp = editingPaymentOrder.can_edit_factory_payment ?? canReviewStaging
        return (
          <div
            onClick={() => setEditingPaymentOrder(null)}
            className="fixed inset-0 z-50 bg-slate-900/35 flex items-center justify-center p-4"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="bg-white rounded-2xl border border-[#E6E9EF] shadow-xl w-full max-w-md p-5 space-y-4"
            >
              <div className="flex items-start justify-between">
                <div>
                  <h3 className="text-base font-bold text-slate-900">工厂付款日期（跟单台账）</h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {editingPaymentOrder.po_contract_no} · {editingPaymentOrder.supplier_name}
                  </p>
                </div>
                <button
                  onClick={() => setEditingPaymentOrder(null)}
                  className="p-1 text-slate-400 hover:bg-slate-100 rounded-lg"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="text-xs bg-[#F6F7FB] border border-[#E6E9EF] rounded-xl px-3 py-2 flex items-center justify-between gap-2">
                <span className="text-slate-500">
                  合同付款条款：<strong className="text-slate-800">{editingPaymentOrder.payment_term || '未填写'}</strong>
                </span>
                {editingPaymentOrder.price_visible && editingPaymentOrder.total_amount != null && (
                  <span className="font-semibold text-slate-800 shrink-0">
                    ¥{editingPaymentOrder.total_amount.toLocaleString()}
                  </span>
                )}
              </div>

              {!canEditFp && (
                <div className="text-xs bg-amber-50 border border-amber-200 text-amber-800 rounded-lg px-3 py-2">
                  当前角色（{user.role_label}）仅可查看工厂付款台账，仅跟单 / 供管经理 / 管理层可编辑。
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
                        disabled={!canEditFp}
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
                      disabled={!canEditFp || fpStatus === 'unscheduled'}
                      value={fpPlanned}
                      onChange={(e) => {
                        setFpPlanned(e.target.value)
                        if (e.target.value && fpStatus === 'unscheduled') setFpStatus('planned')
                      }}
                      className="w-full border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 disabled:bg-slate-50"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-500 mb-1">实际付款日期</label>
                    <input
                      type="date"
                      disabled={!canEditFp || fpStatus !== 'paid'}
                      value={fpPaidDate}
                      onChange={(e) => setFpPaidDate(e.target.value)}
                      className="w-full border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 disabled:bg-slate-50"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-slate-500 mb-1">付款备注（如水单号 / 尾款说明）</label>
                  <textarea
                    rows={2}
                    disabled={!canEditFp}
                    value={fpNote}
                    onChange={(e) => setFpNote(e.target.value)}
                    placeholder="填写定金/尾款安排、发票核对情况或打款说明..."
                    className="w-full border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 disabled:bg-slate-50"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between pt-2 border-t border-[#E6E9EF]">
                <button
                  type="button"
                  onClick={() => {
                    const oid = editingPaymentOrder.id
                    setEditingPaymentOrder(null)
                    onSelectOrder(oid)
                  }}
                  className="text-xs text-[#0073EA] hover:underline flex items-center gap-1"
                >
                  打开完整订单详情 <ExternalLink className="w-3 h-3" />
                </button>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setEditingPaymentOrder(null)}
                    className="px-3.5 py-1.5 text-xs text-slate-600 hover:bg-slate-100 rounded-lg"
                  >
                    关闭
                  </button>
                  {canEditFp && (
                    <>
                      {fpStatus !== 'paid' && (
                        <button
                          type="button"
                          disabled={savingFp}
                          onClick={() => saveFactoryPayment(true)}
                          className="px-3.5 py-1.5 text-xs font-medium bg-[#00C875] hover:bg-emerald-600 text-white rounded-lg"
                        >
                          {savingFp ? '提交中...' : '标记已付款'}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={savingFp}
                        onClick={() => saveFactoryPayment(false)}
                        className="px-4 py-1.5 text-xs font-medium bg-[#EA5504] hover:bg-[#D14900] text-white rounded-lg"
                      >
                        {savingFp ? '保存中...' : '保存'}
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>
        )
      })()}

      {/* ========== 点击节点色块弹出的紧凑编辑弹窗 ========== */}
      {editingCell && (
        <div
          onClick={() => setEditingCell(null)}
          className="fixed inset-0 z-50 bg-slate-900/35 flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-2xl border border-[#E6E9EF] shadow-xl w-full max-w-md p-5 space-y-4"
          >
            <div className="flex items-start justify-between">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  {editingCell.ms.stage_name}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {editingCell.order.po_contract_no} · {editingCell.order.product_code} · 责任人：{editingCell.ms.owner_name}
                </p>
              </div>
              <button onClick={() => setEditingCell(null)} className="p-1 text-slate-400 hover:bg-slate-100 rounded-lg">
                <X className="w-4 h-4" />
              </button>
            </div>

            {(editingCell.ms.stage_key === 'contract_sign' ||
              editingCell.ms.stage_key === 'shipping_docs') && (
              <div className="text-xs bg-blue-50/80 border border-blue-200 text-blue-900 rounded-lg px-3 py-2 leading-relaxed">
                <strong>财务独立收口内控：</strong>
                {editingCell.ms.stage_key === 'contract_sign'
                  ? '跟单将工厂回签合同提交财务后，统一由财务核对并在系统点击关闭，确保线上状态与线下纸质/档案留痕严格一致，不可随意修改。'
                  : '跟单集齐全部出运单据提交财务后，统一由财务核对并在系统关闭交单按钮，确保线上状态与线下单据留痕严格一致，不可随意修改。'}
              </div>
            )}

            {!editingCell.ms.can_edit && (
              <div className="text-xs bg-amber-50 border border-amber-200 text-amber-800 rounded-lg px-3 py-2">
                当前角色（{user.role_label}）仅可查看此节点，无修改权限。
              </div>
            )}

            <div className="space-y-3 text-xs">
              <div>
                <label className="block text-slate-500 mb-1.5">节点状态</label>
                <div className="grid grid-cols-4 gap-1.5">
                  {[
                    { k: 'pending', label: '进行中', cls: 'bg-[#F1F4F9] text-slate-700' },
                    { k: 'done', label: '已完成', cls: 'bg-[#00C875] text-white' },
                    { k: 'issue', label: '异常/红灯', cls: 'bg-[#E2445C] text-white' },
                    { k: 'na', label: '无需此项', cls: 'bg-slate-200 text-slate-600' },
                  ].map((opt) => (
                    <button
                      key={opt.k}
                      type="button"
                      disabled={!editingCell.ms.can_edit}
                      onClick={() => setMsStatus(opt.k)}
                      className={`py-2 rounded-lg font-medium transition ${opt.cls} ${
                        msStatus === opt.k ? 'ring-2 ring-offset-1 ring-slate-900' : 'opacity-70 hover:opacity-100'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="flex items-center justify-between text-slate-500 mb-1">
                    <span>计划日期（可按单微调）</span>
                    {editingCell.ms.is_manual_date && editingCell.ms.status !== 'done' && editingCell.ms.status !== 'na' && (
                      <span className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded bg-[#FFF3EC] text-[#EA5504] font-medium">
                        <Lock className="w-2.5 h-2.5" /> 已手调锁定
                      </span>
                    )}
                  </label>
                  <input
                    type="date"
                    disabled={!editingCell.ms.can_edit}
                    value={msPlanned}
                    onChange={(e) => setMsPlanned(e.target.value)}
                    className="w-full border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 disabled:bg-slate-50"
                  />
                  {editingCell.ms.is_manual_date && editingCell.ms.status !== 'done' && editingCell.ms.status !== 'na' ? (
                    <div className="mt-1 flex items-center justify-between gap-1 text-[10px] text-[#EA5504]">
                      <span>改 ETD 不自动覆盖</span>
                      {editingCell.ms.can_edit && (
                        <button
                          type="button"
                          disabled={savingMs}
                          onClick={unlockMilestoneDate}
                          className="inline-flex items-center gap-0.5 underline hover:text-[#D14900] font-medium"
                        >
                          <Unlock className="w-2.5 h-2.5" />
                          解锁并按 ETD 重算
                        </button>
                      )}
                    </div>
                  ) : (
                    editingCell.ms.can_edit && (
                      <p className="mt-1 text-[10px] text-slate-400">
                        手动改期保存后将自动锁定，避免改 ETD 误覆写
                      </p>
                    )
                  )}
                </div>
                <div>
                  <label className="block text-slate-500 mb-1">
                    {editingCell.ms.stage_key === 'artwork_provide' ? '工艺单提供时间（实际日期）' : '实际完成日期'}
                  </label>
                  <input
                    type="date"
                    disabled={!editingCell.ms.can_edit}
                    value={msActual}
                    onChange={(e) => setMsActual(e.target.value)}
                    className="w-full border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 disabled:bg-slate-50"
                  />
                </div>
              </div>

              {STAGE_PATH_META[editingCell.ms.stage_key] && (() => {
                const pathMeta = STAGE_PATH_META[editingCell.ms.stage_key]
                const missingRequired = msStatus === 'done' && !msReportPath.trim()
                return (
                  <div>
                    <label className="block text-slate-600 font-medium mb-1">
                      {pathMeta.label}
                      <span className="text-[#E2445C] ml-1">*</span>
                    </label>
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        autoFocus={editingCell.ms.stage_key === 'artwork_provide' && editingCell.ms.can_edit}
                        disabled={!editingCell.ms.can_edit}
                        value={msReportPath}
                        onChange={(e) => setMsReportPath(e.target.value)}
                        placeholder={pathMeta.placeholder}
                        className={`flex-1 border rounded-lg px-2.5 py-1.5 font-mono text-xs disabled:bg-slate-50 focus:outline-none ${
                          missingRequired
                            ? 'border-[#E2445C] bg-red-50/40 focus:border-[#E2445C]'
                            : 'border-[#E6E9EF] focus:border-[#EA5504]'
                        }`}
                      />
                      {msReportPath && (
                        <button
                          type="button"
                          onClick={(e) =>
                            copyLanPath(e, msReportPath, pathMeta.label.replace('（闭环必填）', ''))
                          }
                          className="px-2.5 rounded-lg border border-[#E6E9EF] text-slate-600 hover:bg-slate-50"
                          title="复制路径"
                        >
                          <Copy className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                    {missingRequired && (
                      <p className="text-[11px] text-[#E2445C] mt-1">
                        仅在填写路径后才可标记「已完成」闭环（兼容局域网路径、共享盘或 URL）。
                      </p>
                    )}
                  </div>
                )
              })()}

              {editingCell.ms.stage_key === 'artwork_send_factory' && (() => {
                const provideMs = editingCell.order.milestones.find((m) => m.stage_key === 'artwork_provide')
                const provideDone = !provideMs || provideMs.status === 'done' || provideMs.status === 'na'
                return (
                  <div className="space-y-2">
                    {!provideDone && (
                      <div className="text-[11px] bg-amber-50 border border-amber-200 text-amber-800 rounded-lg px-3 py-2">
                        业务尚未完成第一步「工艺单提供」，需待业务提供工艺单及内部路径后方可闭环发送工厂。
                      </div>
                    )}
                    {editingCell.order.artwork_path && (
                      <div className="bg-emerald-50/70 border border-emerald-200 rounded-lg px-3 py-2 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-[10px] text-emerald-700 font-medium">业务提供的工艺单内部路径</div>
                          <div className="text-[11px] font-mono text-slate-800 truncate">{editingCell.order.artwork_path}</div>
                        </div>
                        <button
                          type="button"
                          onClick={(e) => copyLanPath(e, editingCell.order.artwork_path, '工艺单路径')}
                          className="shrink-0 px-2 py-1 rounded bg-[#00C875] text-white text-[11px] font-medium inline-flex items-center gap-1"
                        >
                          <Copy className="w-3 h-3" /> 复制
                        </button>
                      </div>
                    )}
                  </div>
                )
              })()}

              <div>
                <label className="block text-slate-500 mb-1">节点备注 / 异常说明</label>
                <textarea
                  rows={2}
                  disabled={!editingCell.ms.can_edit}
                  value={msNote}
                  onChange={(e) => setMsNote(e.target.value)}
                  placeholder="填写工厂反馈、测试结果或延期说明..."
                  className="w-full border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 disabled:bg-slate-50"
                />
              </div>
            </div>

            <div className="flex items-center justify-between pt-2 border-t border-[#E6E9EF]">
              <button
                type="button"
                onClick={() => {
                  const oid = editingCell.order.id
                  setEditingCell(null)
                  onSelectOrder(oid)
                }}
                className="text-xs text-[#0073EA] hover:underline flex items-center gap-1"
              >
                打开完整订单详情 <ExternalLink className="w-3 h-3" />
              </button>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setEditingCell(null)}
                  className="px-3.5 py-1.5 text-xs text-slate-600 hover:bg-slate-100 rounded-lg"
                >
                  关闭
                </button>
                {editingCell.ms.can_edit && (
                  <>
                    {editingCell.ms.stage_key === 'artwork_provide' && msStatus !== 'done' && (
                      <button
                        type="button"
                        disabled={savingMs}
                        onClick={() => saveMilestone(true)}
                        className="px-3.5 py-1.5 text-xs font-medium bg-[#00C875] hover:bg-emerald-600 text-white rounded-lg"
                      >
                        {savingMs ? '提交中...' : '提供并闭环'}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={savingMs}
                      onClick={() => saveMilestone(false)}
                      className="px-4 py-1.5 text-xs font-medium bg-[#EA5504] hover:bg-[#D14900] text-white rounded-lg"
                    >
                      {savingMs ? '保存中...' : '保存并留痕'}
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
