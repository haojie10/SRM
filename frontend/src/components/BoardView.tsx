import React, { useEffect, useState } from 'react'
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
  Clock,
  Send,
  UserCheck,
} from 'lucide-react'
import { api } from '../api'
import { previewMonthlySchedule } from '../paymentRules'
import { AuditLogItem, BoardKpis, MilestoneAction, MilestoneItem, OrderItem, StagingItem, UserInfo } from '../types'

interface Props {
  user: UserInfo
  orders: OrderItem[]
  kpis: BoardKpis
  groupMode: 'urgency' | 'department' | 'customer' | 'supplier'
  focusMode?: 'global' | 'my_todo'
  archivedView?: boolean
  onSelectOrder: (id: number) => void
  onRefresh: () => void
  onToast: (msg: string) => void
  onQuickFilter: (severity: string) => void
  activeSeverity: string
}

// 主看板精简 10 个核心节点（原工艺单两列合为 1 列；每个节点明确持球接力）
const BOARD_STAGE_COLUMNS = [
  { key: 'contract_sign', label: '合同回签' },
  { key: 'artwork', label: '工艺单' },
  { key: 'pre_sample', label: '产前样' },
  { key: 'lab_test', label: '第三方检测' },
  { key: 'material_ready', label: '物料齐套' },
  { key: 'production_start', label: '大货上线' },
  { key: 'bulk_sample', label: '大货样' },
  { key: 'goods_ready', label: '工厂完货' },
  { key: 'inspection', label: '验货报告' },
  { key: 'shipping_docs', label: '出运交单' },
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
  artwork: {
    field: 'artwork_path',
    label: '工艺单内部路径',
    placeholder: '\\\\fileserver\\share\\Artwork\\2027\\工艺单.pdf',
    shortDoneLabel: '已发厂 · 路径',
  },
  pre_sample: {
    field: 'pre_sample_path',
    label: '产前样路径',
    placeholder: '\\\\fileserver\\share\\QA_Samples\\2027\\产前样确认单.pdf',
    shortDoneLabel: '已确认 · 路径',
  },
  lab_test: {
    field: 'lab_test_report_path',
    label: '第三方检测报告路径',
    placeholder: '\\\\fileserver\\share\\QA_LabTests\\2027\\检测报告.pdf',
    shortDoneLabel: '已通过 · 报告',
  },
  inspection: {
    field: 'inspection_report_path',
    label: '验货报告路径',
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
  focusMode = 'global',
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
  const [msPlanned, setMsPlanned] = useState('')
  const [msNote, setMsNote] = useState('')
  const [msReason, setMsReason] = useState('')
  const [msError, setMsError] = useState('')
  const [msReportPath, setMsReportPath] = useState('')
  const [msLogs, setMsLogs] = useState<AuditLogItem[]>([])
  const [loadingMsLogs, setLoadingMsLogs] = useState(false)
  const [savingMs, setSavingMs] = useState(false)

  // 进仓付款快速排期弹窗态
  const [editingPaymentOrder, setEditingPaymentOrder] = useState<OrderItem | null>(null)
  const [fpType, setFpType] = useState<'cod' | 'monthly' | 'deposit_balance'>('cod')
  const [fpCreditDays, setFpCreditDays] = useState('30')
  const [fpWhDate, setFpWhDate] = useState('')
  const [fpDepositPaid, setFpDepositPaid] = useState(false)
  const [fpInvoiceAmt, setFpInvoiceAmt] = useState('')
  const [fpStatus, setFpStatus] = useState<'unscheduled' | 'planned' | 'paid'>('unscheduled')
  const [fpPlanned, setFpPlanned] = useState('')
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

  // 「只看我的待办」模式下，只展示当前责任人是自己的订单行
  const displayOrders =
    focusMode === 'my_todo' && !archivedView
      ? orders.filter((o) => (o.my_todo_count || 0) > 0)
      : orders

  useEffect(() => {
    if (!editingCell) {
      setMsLogs([])
      return
    }
    setLoadingMsLogs(true)
    api
      .getMilestoneLogs(editingCell.order.id, editingCell.ms.stage_key)
      .then((res) => setMsLogs(res.items || []))
      .catch(() => setMsLogs([]))
      .finally(() => setLoadingMsLogs(false))
  }, [editingCell?.order.id, editingCell?.ms.stage_key, editingCell?.ms.updated_at])

  const openMilestoneModal = (order: OrderItem, ms: MilestoneItem) => {
    setEditingCell({ order, ms })
    setMsPlanned(ms.planned_date || '')
    setMsNote(ms.note || '')
    setMsReason('')
    setMsError('')
    const pathMeta = STAGE_PATH_META[ms.stage_key]
    setMsReportPath(pathMeta ? order[pathMeta.field] || '' : '')
  }

  const executeMilestoneAction = async (act: MilestoneAction) => {
    if (!editingCell) return
    setMsError('')
    const pathMeta = STAGE_PATH_META[editingCell.ms.stage_key]
    if (act.requires_path && !msReportPath.trim()) {
      const msg = `执行「${act.label}」前，必须先填写${pathMeta?.label || '对应路径'}`
      setMsError(msg)
      onToast(msg)
      return
    }
    if (act.requires_reason && !msReason.trim()) {
      const msg = `执行「${act.label}」必须填写明确原因`
      setMsError(msg)
      onToast(msg)
      return
    }
    setSavingMs(true)
    try {
      const payload: Record<string, any> = {
        action: act.action,
        note: msNote,
        reason: msReason.trim() || undefined,
      }
      if (editingCell.ms.can_edit_planned_date && msPlanned !== (editingCell.ms.planned_date || '')) {
        payload.planned_date = msPlanned || null
      }
      if (pathMeta && msReportPath.trim() !== (editingCell.order[pathMeta.field] || '')) {
        payload[pathMeta.field] = msReportPath.trim()
      } else if (act.requires_path) {
        payload[act.requires_path] = msReportPath.trim()
      }
      await api.updateMilestone(editingCell.order.id, editingCell.ms.stage_key, payload)
      onToast(`「${editingCell.ms.stage_name}」已执行：${act.label}（系统已自动记录时间与留痕）`)
      setEditingCell(null)
      onRefresh()
    } catch (e: any) {
      const msg = e.message || '操作失败'
      setMsError(msg)
      onToast(msg)
    } finally {
      setSavingMs(false)
    }
  }

  const saveMilestonePlanOnly = async () => {
    if (!editingCell) return
    setSavingMs(true)
    try {
      const payload: Record<string, any> = {
        action: 'update_plan',
        planned_date: msPlanned || null,
        note: msNote,
        reason: msReason.trim() || undefined,
      }
      const pathMeta = STAGE_PATH_META[editingCell.ms.stage_key]
      if (pathMeta && msReportPath.trim() !== (editingCell.order[pathMeta.field] || '')) {
        payload[pathMeta.field] = msReportPath.trim()
      }
      await api.updateMilestone(editingCell.order.id, editingCell.ms.stage_key, payload)
      onToast(`已更新「${editingCell.ms.stage_name}」计划日/备注并写入节点与全局留痕`)
      setEditingCell(null)
      onRefresh()
    } catch (e: any) {
      onToast(e.message || '保存失败')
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
    setFpType(order.factory_payment_type || 'cod')
    setFpCreditDays(String(order.factory_payment_credit_days || 30))
    setFpWhDate(order.warehouse_in_date || '')
    setFpDepositPaid(Boolean(order.factory_deposit_paid))
    setFpInvoiceAmt(order.factory_invoice_amount != null ? String(order.factory_invoice_amount) : '')
    setFpStatus(order.factory_payment_status || 'unscheduled')
    setFpPlanned(order.factory_payment_planned_date || '')
    setFpNote(order.factory_payment_note || '')
  }

  const saveFactoryPayment = async (opts?: { forcePaid?: boolean; archiveAfter?: boolean }) => {
    if (!editingPaymentOrder) return
    const targetStatus = opts?.forcePaid ? 'paid' : fpStatus
    if (targetStatus === 'planned' && !fpPlanned && !(fpType !== 'cod' && fpWhDate)) {
      onToast('标记为「计划付款」时，请先填写计划付款日（月结可直接填进仓日自动推算）')
      return
    }
    setSavingFp(true)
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
      await api.updateOrder(editingPaymentOrder.id, payload)
      onToast(
        opts?.archiveAfter
          ? '付款已归档（可在供方付款台账「已付归档」查看）'
          : targetStatus === 'paid'
          ? '已确认进仓付款完成（系统自动记录今日付款日期）'
          : '进仓付款排期已保存并写入留痕'
      )
      setEditingPaymentOrder(null)
      onRefresh()
    } catch (e: any) {
      onToast(e.message || '保存进仓付款记录失败')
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
      return [{ key: 'archived', title: '已归档历史订单', color: '#64748B', rows: displayOrders }]
    }
    if (focusMode === 'my_todo') {
      return [
        {
          key: 'my_todo',
          title: `当前待我处理的订单（共 ${displayOrders.length} 笔，高亮格为责任人是我的节点）`,
          color: '#EA5504',
          rows: displayOrders,
        },
      ].filter((g) => g.rows.length > 0)
    }
    if (groupMode === 'urgency') {
      const g1 = displayOrders.filter((o) => o.urgency_group === 'urgent')
      const g2 = displayOrders.filter((o) => o.urgency_group === 'upcoming')
      const g3 = displayOrders.filter((o) => o.urgency_group === 'normal')
      return [
        { key: 'urgent', title: '红灯预警 & 急单 / 待确认预录（ETD 15天内）', color: '#E2445C', rows: g1 },
        { key: 'upcoming', title: '近期出运 & 临期盯防（16–30天）', color: '#FDAB3D', rows: g2 },
        { key: 'normal', title: '正常推进订单（30天以上）', color: '#00C875', rows: g3 },
      ].filter((g) => g.rows.length > 0)
    }

    const palette = ['#EA5504', '#0073EA', '#00C875', '#8B5CF6', '#FDAB3D', '#E2445C']
    const map = new Map<string, OrderItem[]>()
    displayOrders.forEach((o) => {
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
                              进仓付款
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

                                  const stagePathMeta = STAGE_PATH_META[col.key]
                                  const stagePathValue = stagePathMeta ? o[stagePathMeta.field] : ''
                                  const isManualLocked =
                                    Boolean(ms.is_manual_date) && ms.status !== 'done' && ms.status !== 'na'
                                  const dimInTodoMode = focusMode === 'my_todo' && !ms.is_my_turn
                                  const highlightMyTurn = focusMode === 'my_todo' && ms.is_my_turn

                                  return (
                                    <td key={col.key} className="p-1">
                                      <button
                                        type="button"
                                        onClick={() => openMilestoneModal(o, ms)}
                                        title={`${ms.stage_name} | 责任人: ${ms.holder_name || '已闭环'} | 计划: ${ms.planned_date || '无'}${isManualLocked ? '（手调锁定）' : ''}${ms.reject_count ? ` | 退回${ms.reject_count}次` : ''}${stagePathValue ? ` | 路径: ${stagePathValue}` : ''}`}
                                        className={`relative w-full h-10 px-1.5 rounded-md text-[11px] font-medium flex flex-col items-center justify-center leading-tight transition ${getPillClass(
                                          ms.traffic_light.light
                                        )} ${dimInTodoMode ? 'opacity-30 hover:opacity-80' : ''} ${
                                          highlightMyTurn ? 'ring-2 ring-[#EA5504] ring-offset-1 shadow-sm' : ''
                                        }`}
                                      >
                                        {ms.reject_count > 0 && ms.status !== 'done' && (
                                          <span className="absolute -top-1 -left-1 text-[9px] px-1 rounded bg-slate-900 text-white font-bold leading-tight">
                                            退{ms.reject_count}
                                          </span>
                                        )}
                                        {isManualLocked && (
                                          <Lock
                                            className="w-2.5 h-2.5 absolute top-1 right-1 opacity-80"
                                            aria-label="已手调锁定"
                                          />
                                        )}
                                        <span className="truncate max-w-full">
                                          {ms.traffic_light.label}
                                        </span>
                                        {stagePathMeta && stagePathValue ? (
                                          <span
                                            onClick={(e) =>
                                              copyLanPath(e, stagePathValue, stagePathMeta.label)
                                            }
                                            className="inline-flex items-center gap-0.5 text-[9px] opacity-90 underline mt-0.5"
                                          >
                                            <Copy className="w-2.5 h-2.5" /> 复制路径
                                          </span>
                                        ) : ms.traffic_light.sub_label ? (
                                          <span className="text-[9px] opacity-85 truncate max-w-full mt-0.5">
                                            {ms.traffic_light.sub_label}
                                          </span>
                                        ) : null}
                                      </button>
                                    </td>
                                  )
                                })}

                                {/* 工厂付款台账列（展示付款类型 + 预计付款日 / 带款需申请 / 已付日期） */}
                                {showFactoryPaymentCol && (
                                  <td className="p-1">
                                    <button
                                      type="button"
                                      onClick={() => openPaymentModal(o)}
                                      title={`进仓付款 | 类型: ${o.factory_payment_type_label || '带款提货'} | 条款: ${o.payment_term || '未填'} | 计划日: ${o.factory_payment_planned_date || '待排'} | 实付日: ${o.factory_payment_date || '未付'}${o.schedule_rule_hint ? ` | ${o.schedule_rule_hint}` : ''}`}
                                      className={`w-full h-10 px-1.5 rounded-md text-[11px] font-medium flex flex-col items-center justify-center leading-tight transition ${getFactoryPaymentPillClass(
                                        o.factory_payment_light?.light || 'gray'
                                      )}`}
                                    >
                                      <span className="truncate max-w-full">
                                        {o.factory_payment_light?.label || '待排期'}
                                      </span>
                                      {o.factory_payment_light?.sub_label && (
                                        <span className="text-[9px] opacity-90 truncate max-w-full mt-0.5">
                                          {o.factory_payment_light.sub_label}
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
                              进仓付款: {o.factory_payment_light?.label || '待排期'}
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

      {/* ========== 点击工厂付款胶囊弹出的紧凑编辑弹窗（带款提货 / 月结自动推算 / 定金+尾款 / 付完归档） ========== */}
      {editingPaymentOrder && (() => {
        const canEditFp = editingPaymentOrder.can_edit_factory_payment ?? canReviewStaging
        const monthlyPreview =
          fpType !== 'cod' && fpWhDate ? previewMonthlySchedule(fpWhDate, Number(fpCreditDays) || 30) : null
        return (
          <div
            onClick={() => setEditingPaymentOrder(null)}
            className="fixed inset-0 z-50 bg-slate-900/35 flex items-center justify-center p-4"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="bg-white rounded-2xl border border-[#E6E9EF] shadow-xl w-full max-w-lg p-5 space-y-4 max-h-[90vh] overflow-y-auto"
            >
              <div className="flex items-start justify-between">
                <div>
                  <h3 className="text-base font-bold text-slate-900">进仓付款排期（跟单台账 · 填完方可归档）</h3>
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
                        disabled={!canEditFp}
                        onClick={() => setFpType(opt.k)}
                        className={`py-2 px-1.5 rounded-lg font-medium border transition ${
                          fpType === opt.k
                            ? 'bg-[#FFF3EC] border-[#EA5504] text-[#EA5504]'
                            : 'bg-white border-[#E6E9EF] text-slate-600 hover:bg-slate-50'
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
                      定金已付{editingPaymentOrder.factory_deposit_date ? `（${editingPaymentOrder.factory_deposit_date}）` : ''}
                    </span>
                    <input
                      type="checkbox"
                      disabled={!canEditFp}
                      checked={fpDepositPaid}
                      onChange={(e) => setFpDepositPaid(e.target.checked)}
                      className="rounded text-[#EA5504] focus:ring-[#EA5504]"
                    />
                  </label>
                )}

                {fpType !== 'cod' && (
                  <div className="bg-[#FFF9F5] border border-[#FFE4D4] rounded-xl p-3 space-y-2">
                    <div className="text-[11px] font-semibold text-[#EA5504]">
                      月结尾款自动排款规则：进仓日 + 账期天数 → 上半月到期当月月底付，下半月到期下月 15 日付
                    </div>
                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-slate-500 mb-1">进仓日期</label>
                        <input
                          type="date"
                          disabled={!canEditFp}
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
                          disabled={!canEditFp}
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
                    <label className="block text-slate-500 mb-1">预计付款日期（可手调）</label>
                    <input
                      type="date"
                      disabled={!canEditFp || fpStatus === 'paid'}
                      value={fpPlanned}
                      onChange={(e) => {
                        setFpPlanned(e.target.value)
                        if (e.target.value && fpStatus === 'unscheduled') setFpStatus('planned')
                      }}
                      className="w-full border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 disabled:bg-slate-50"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-500 mb-1">开票金额（扣款后实付金额）</label>
                    <input
                      type="number"
                      step="0.01"
                      disabled={!canEditFp}
                      value={fpInvoiceAmt}
                      onChange={(e) => setFpInvoiceAmt(e.target.value)}
                      placeholder={
                        editingPaymentOrder.total_amount != null
                          ? `采购额 ${editingPaymentOrder.total_amount}`
                          : '输入开票金额'
                      }
                      className="w-full border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 disabled:bg-slate-50"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-slate-500 mb-1">实际付款日（点按钮自动记录）</label>
                  <div className="w-full border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 bg-slate-50 text-slate-600 font-mono">
                    {editingPaymentOrder.factory_payment_date || '未付款（点击「确认已付款」记录今日）'}
                  </div>
                </div>

                <div>
                  <label className="block text-slate-500 mb-1">付款备注（水单号 / 申请进度 / 对账说明）</label>
                  <textarea
                    rows={2}
                    disabled={!canEditFp}
                    value={fpNote}
                    onChange={(e) => setFpNote(e.target.value)}
                    placeholder="填写付款申请单号、水单号或特殊说明..."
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
                <div className="flex gap-2 flex-wrap justify-end">
                  <button
                    type="button"
                    onClick={() => setEditingPaymentOrder(null)}
                    className="px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-100 rounded-lg"
                  >
                    关闭
                  </button>
                  {canEditFp && (
                    <>
                      {editingPaymentOrder.factory_payment_status === 'paid' && !editingPaymentOrder.factory_payment_archived && (
                        <button
                          type="button"
                          disabled={savingFp}
                          onClick={() => saveFactoryPayment({ forcePaid: true, archiveAfter: true })}
                          className="px-3 py-1.5 text-xs font-medium bg-slate-800 hover:bg-slate-900 text-white rounded-lg inline-flex items-center gap-1"
                        >
                          <Archive className="w-3.5 h-3.5" /> 归档此笔付款
                        </button>
                      )}
                      {fpStatus !== 'paid' && (
                        <button
                          type="button"
                          disabled={savingFp}
                          onClick={() => saveFactoryPayment({ forcePaid: true })}
                          className="px-3.5 py-1.5 text-xs font-medium bg-[#00C875] hover:bg-emerald-600 text-white rounded-lg"
                        >
                          {savingFp ? '提交中...' : '确认已付款'}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={savingFp}
                        onClick={() => saveFactoryPayment()}
                        className="px-4 py-1.5 text-xs font-medium bg-[#EA5504] hover:bg-[#D14900] text-white rounded-lg"
                      >
                        {savingFp ? '保存中...' : '保存排期'}
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>
        )
      })()}

      {/* ========== 点击节点色块弹出的统一接力操作与双处留痕弹窗 ========== */}
      {editingCell && (() => {
        const ms = editingCell.ms
        const pathMeta = STAGE_PATH_META[ms.stage_key]
        const needsReasonForAny = ms.available_actions.some((a) => a.requires_reason)
        const hasPathAction = ms.available_actions.some((a) => !!a.requires_path)
        const actionBtnCls = (style: MilestoneAction['style']) => {
          switch (style) {
            case 'success':
              return 'bg-[#00C875] hover:bg-emerald-600 text-white'
            case 'primary':
              return 'bg-[#EA5504] hover:bg-[#D14900] text-white'
            case 'danger':
              return 'bg-[#E2445C] hover:bg-rose-600 text-white'
            case 'warning':
              return 'bg-[#FDAB3D] hover:bg-amber-500 text-white'
            default:
              return 'bg-white border border-[#E6E9EF] hover:bg-slate-100 text-slate-700'
          }
        }
        return (
          <div
            onClick={() => setEditingCell(null)}
            className="fixed inset-0 z-50 bg-slate-900/35 flex items-center justify-center p-4"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="bg-white rounded-2xl border border-[#E6E9EF] shadow-xl w-full max-w-lg p-5 space-y-4 max-h-[90vh] overflow-y-auto"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="text-base font-bold text-slate-900">{ms.stage_name}</h3>
                    <span
                      className={`text-[11px] px-2 py-0.5 rounded-full font-medium ${getPillClass(
                        ms.traffic_light.light
                      )}`}
                    >
                      {ms.traffic_light.label}
                    </span>
                    {ms.reject_count > 0 && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-red-100 text-[#E2445C] font-semibold">
                        退回 {ms.reject_count} 次
                      </span>
                    )}
                    {ms.revision_count > 0 && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 font-semibold">
                        修订 {ms.revision_count} 次
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {editingCell.order.po_contract_no} · {editingCell.order.product_code}
                  </p>
                </div>
                <button
                  onClick={() => setEditingCell(null)}
                  className="p-1 text-slate-400 hover:bg-slate-100 rounded-lg"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* 当前责任人横幅 */}
              <div className="bg-[#F6F7FB] border border-[#E6E9EF] rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2">
                  <UserCheck className="w-4 h-4 text-[#EA5504] shrink-0" />
                  <span>
                    当前责任人：
                    {ms.status === 'done' ? (
                      <strong className="text-[#00C875]">已闭环完成（{ms.actual_date || '—'}）</strong>
                    ) : ms.status === 'na' ? (
                      <strong className="text-slate-500">无需此项</strong>
                    ) : (
                      <strong className="text-slate-900">
                        {ms.holder_role_label ? `${ms.holder_role_label} · ` : ''}
                        {ms.holder_name || ms.owner_name}
                      </strong>
                    )}
                  </span>
                </div>
                {ms.is_my_turn && (
                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-[#EA5504] text-white font-semibold shrink-0">
                    待我处理
                  </span>
                )}
              </div>

              {/* 最近退回原因红框提示 */}
              {ms.last_reject_reason && (
                <div className="text-xs bg-red-50 border border-red-200 text-red-900 rounded-xl px-3 py-2 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-[#E2445C] shrink-0 mt-0.5" />
                  <div>
                    <div className="font-semibold text-[#E2445C]">退回原因：</div>
                    <div className="mt-0.5">{ms.last_reject_reason}</div>
                  </div>
                </div>
              )}

              <div className="space-y-3 text-xs">
                {/* 计划时间（可手工改） + 完成时间（只读系统时间） */}
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="flex items-center justify-between text-slate-500 mb-1">
                      <span>计划日期（可手工微调）</span>
                      {ms.is_manual_date && ms.status !== 'done' && ms.status !== 'na' && (
                        <span className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded bg-[#FFF3EC] text-[#EA5504] font-medium">
                          <Lock className="w-2.5 h-2.5" /> 已锁定
                        </span>
                      )}
                    </label>
                    <input
                      type="date"
                      disabled={!ms.can_edit_planned_date}
                      value={msPlanned}
                      onChange={(e) => setMsPlanned(e.target.value)}
                      className="w-full border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 disabled:bg-slate-50"
                    />
                    {ms.is_manual_date && ms.status !== 'done' && ms.status !== 'na' && ms.can_edit_planned_date && (
                      <button
                        type="button"
                        disabled={savingMs}
                        onClick={unlockMilestoneDate}
                        className="mt-1 inline-flex items-center gap-0.5 text-[10px] text-[#EA5504] underline hover:text-[#D14900] font-medium"
                      >
                        <Unlock className="w-2.5 h-2.5" /> 解锁并按 ETD 恢复倒推
                      </button>
                    )}
                  </div>
                  <div>
                    <label className="block text-slate-500 mb-1">完成日期（点击按钮自动记录）</label>
                    <div className="w-full border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 bg-slate-50 text-slate-700 font-mono">
                      {ms.actual_date || (ms.submitted_at ? `交接 ${ms.submitted_at.slice(0, 10)}` : '点击下方按钮自动生成')}
                    </div>
                  </div>
                </div>

                {/* 路径输入框（工艺单 / 产前样 / 第三方检测 / 验货报告） */}
                {pathMeta && (
                  <div>
                    <label className="block text-slate-600 font-medium mb-1">
                      {pathMeta.label}
                      {hasPathAction && <span className="text-[#E2445C] ml-1">*</span>}
                    </label>
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        disabled={!ms.can_edit}
                        value={msReportPath}
                        onChange={(e) => setMsReportPath(e.target.value)}
                        placeholder={pathMeta.placeholder}
                        className="flex-1 border border-[#E6E9EF] focus:border-[#EA5504] rounded-lg px-2.5 py-1.5 font-mono text-xs disabled:bg-slate-50 focus:outline-none"
                      />
                      {msReportPath && (
                        <button
                          type="button"
                          onClick={(e) => copyLanPath(e, msReportPath, pathMeta.label)}
                          className="px-2.5 rounded-lg border border-[#E6E9EF] text-slate-600 hover:bg-slate-50"
                          title="复制路径"
                        >
                          <Copy className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {/* 退回 / 修订原因框（有退回/重开/改版按钮时显示） */}
                {(needsReasonForAny || ms.available_actions.some((a) => a.action === 'revise_artwork')) && (
                  <div>
                    <label className="block text-slate-600 font-medium mb-1">
                      退回 / 修订 / 更新说明
                      <span className="text-slate-400 font-normal ml-1">
                        {needsReasonForAny ? '（退回/重开/异常时必填）' : '（选填，不填自动提示跟单重发新版工艺单）'}
                      </span>
                    </label>
                    <input
                      type="text"
                      value={msReason}
                      onChange={(e) => {
                        setMsReason(e.target.value)
                        if (msError) setMsError('')
                      }}
                      placeholder="例如：客户换彩盒Logo / 缺外箱条码 / 合同漏盖骑缝章..."
                      className="w-full border border-[#E6E9EF] focus:border-[#EA5504] rounded-lg px-2.5 py-1.5 text-xs focus:outline-none"
                    />
                  </div>
                )}

                {msError && (
                  <div className="text-xs bg-red-50 border border-red-200 text-[#E2445C] rounded-lg px-3 py-2 font-medium flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    <span>{msError}</span>
                  </div>
                )}

                <div>
                  <label className="block text-slate-500 mb-1">节点备注 / 工厂进展</label>
                  <textarea
                    rows={2}
                    disabled={!ms.can_edit}
                    value={msNote}
                    onChange={(e) => setMsNote(e.target.value)}
                    placeholder="填写工厂对接进展或补充说明..."
                    className="w-full border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 disabled:bg-slate-50"
                  />
                </div>

                {/* 接力动作按钮区 */}
                {ms.available_actions.length > 0 && (
                  <div className="pt-1 flex flex-wrap gap-2">
                    {ms.available_actions.map((act) => (
                      <button
                        key={act.action}
                        type="button"
                        disabled={savingMs}
                        onClick={() => executeMilestoneAction(act)}
                        className={`px-3.5 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition shadow-sm ${actionBtnCls(
                          act.style
                        )}`}
                      >
                        <Send className="w-3.5 h-3.5" />
                        {savingMs ? '提交中...' : act.label}
                      </button>
                    ))}
                  </div>
                )}

                {ms.available_actions.length === 0 && !ms.can_edit_planned_date && (
                  <div className="text-xs bg-slate-50 border border-[#E6E9EF] text-slate-500 rounded-lg px-3 py-2">
                    当前责任人为「{ms.holder_name || '已闭环'}」，你当前仅可查看流转留痕。
                  </div>
                )}
              </div>

              {/* 双处留痕：本节点专属流转记录 */}
              <div className="pt-3 border-t border-[#E6E9EF] space-y-2">
                <div className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-[#EA5504]" />
                  本节点流转与修改留痕（同步记入订单全局时间线）
                </div>
                {loadingMsLogs ? (
                  <div className="text-[11px] text-slate-400 py-2">加载本节点留痕...</div>
                ) : msLogs.length === 0 ? (
                  <div className="text-[11px] text-slate-400 py-2">暂无流转修改记录。</div>
                ) : (
                  <div className="max-h-36 overflow-y-auto space-y-2 border-l-2 border-[#E6E9EF] ml-1.5 pl-3 pr-1">
                    {msLogs.map((log) => (
                      <div key={log.id} className="text-[11px]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-slate-800">
                            {log.action} · <span className="font-normal text-slate-500">{log.actor_name}</span>
                          </span>
                          <span className="text-[10px] text-slate-400 shrink-0">
                            {log.created_at ? log.created_at.replace('T', ' ').slice(5, 16) : ''}
                          </span>
                        </div>
                        {log.new_value && <div className="text-slate-600 mt-0.5">{log.new_value}</div>}
                      </div>
                    ))}
                  </div>
                )}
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
                  {ms.can_edit_planned_date && (
                    <button
                      type="button"
                      disabled={savingMs}
                      onClick={saveMilestonePlanOnly}
                      className="px-3.5 py-1.5 text-xs font-medium border border-[#EA5504] text-[#EA5504] hover:bg-[#FFF3EC] rounded-lg"
                    >
                      仅保存计划日/备注
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        )
      })()}
    </div>
  )
}
