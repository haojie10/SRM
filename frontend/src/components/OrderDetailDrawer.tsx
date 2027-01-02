import React, { useEffect, useState } from 'react'
import {
  X,
  Copy,
  Check,
  ExternalLink,
  AlertTriangle,
  Clock,
  ShieldAlert,
  Archive,
  RotateCcw,
  FolderOpen,
  CheckCircle2,
  UserCheck,
  Pencil,
  Wallet,
  Lock,
  RefreshCw,
} from 'lucide-react'
import { api } from '../api'
import { previewMonthlySchedule } from '../paymentRules'
import { OrderAlertItem, OrderItem, QualityPathField, UserInfo } from '../types'

const QUALITY_PATH_META: Record<QualityPathField, { label: string; placeholder: string }> = {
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

interface Props {
  orderId: number
  user: UserInfo
  users: UserInfo[]
  onClose: () => void
  onChanged: () => void
}

export const OrderDetailDrawer: React.FC<Props> = ({
  orderId,
  user,
  users,
  onClose,
  onChanged,
}) => {
  const [order, setOrder] = useState<OrderItem | null>(null)
  const [loading, setLoading] = useState(true)
  const [copiedPathKey, setCopiedPathKey] = useState<string>('')

  // 可编辑表单态
  const [etdInput, setEtdInput] = useState('')
  const [etdReasonInput, setEtdReasonInput] = useState('')
  const [artworkPathInput, setArtworkPathInput] = useState('')
  const [artworkActionReason, setArtworkActionReason] = useState('')
  const [financeRejectStage, setFinanceRejectStage] = useState<'contract_sign' | 'shipping_docs' | null>(null)
  const [financeRejectReason, setFinanceRejectReason] = useState('')
  const [logFilter, setLogFilter] = useState<'all' | 'key'>('all')
  const [editingPacking, setEditingPacking] = useState(false)
  const [cartonsInput, setCartonsInput] = useState('')
  const [pcsPerCtnInput, setPcsPerCtnInput] = useState('')
  const [unitGwInput, setUnitGwInput] = useState('')
  const [totalGwInput, setTotalGwInput] = useState('')
  const [unitCbmInput, setUnitCbmInput] = useState('')
  const [totalCbmInput, setTotalCbmInput] = useState('')
  const [preSamplePathInput, setPreSamplePathInput] = useState('')
  const [labTestPathInput, setLabTestPathInput] = useState('')
  const [reportPathInput, setReportPathInput] = useState('')
  const [qcNotes, setQcNotes] = useState('')
  const [specialFlag, setSpecialFlag] = useState(false)
  const [fpType, setFpType] = useState<'cod' | 'monthly' | 'deposit_balance'>('cod')
  const [fpCreditDays, setFpCreditDays] = useState('30')
  const [fpWhDate, setFpWhDate] = useState('')
  const [fpDepositPaid, setFpDepositPaid] = useState(false)
  const [fpInvoiceAmt, setFpInvoiceAmt] = useState('')
  const [fpStatus, setFpStatus] = useState<'unscheduled' | 'planned' | 'paid'>('unscheduled')
  const [fpPlanned, setFpPlanned] = useState('')
  const [fpNote, setFpNote] = useState('')
  const [qaRejectStage, setQaRejectStage] = useState<string | null>(null)
  const [qaRejectReason, setQaRejectReason] = useState('')
  const [saving, setSaving] = useState(false)
  const [toast, setToast] = useState('')

  // 关闭警示弹窗态（支持在关闭处补填必需路径）
  const [closingAlertId, setClosingAlertId] = useState<number | null>(null)
  const [closeNote, setCloseNote] = useState('')
  const [closePaths, setClosePaths] = useState<Record<QualityPathField, string>>({
    pre_sample_path: '',
    lab_test_report_path: '',
    inspection_report_path: '',
  })

  // 新建特采/警示
  const defaultQaName = users.find((u) => u.role === 'qa')?.full_name || users[0]?.full_name || ''
  const [showNewAlert, setShowNewAlert] = useState(false)
  const [newAlertTitle, setNewAlertTitle] = useState('')
  const [newAlertOwner, setNewAlertOwner] = useState(defaultQaName)
  const [newAlertDesc, setNewAlertDesc] = useState('')

  const load = async () => {
    setLoading(true)
    try {
      const data: OrderItem = await api.getOrder(orderId)
      setOrder(data)
      setEtdInput(data.etd || '')
      setEtdReasonInput('')
      setArtworkPathInput(data.artwork_path || '')
      setArtworkActionReason('')
      setFinanceRejectStage(null)
      setFinanceRejectReason('')
      setCartonsInput(data.cartons != null ? String(data.cartons) : '')
      setPcsPerCtnInput(data.pcs_per_ctn != null ? String(data.pcs_per_ctn) : '')
      setUnitGwInput(data.unit_gw != null ? String(data.unit_gw) : '')
      setTotalGwInput(data.total_gw != null ? String(data.total_gw) : '')
      setUnitCbmInput(data.unit_cbm != null ? String(data.unit_cbm) : '')
      setTotalCbmInput(data.total_cbm != null ? String(data.total_cbm) : '')
      setPreSamplePathInput(data.pre_sample_path || '')
      setLabTestPathInput(data.lab_test_report_path || '')
      setReportPathInput(data.inspection_report_path || '')
      setQcNotes(data.qc_notes || '')
      setSpecialFlag(data.is_special_concession)
      setFpType(data.factory_payment_type || 'cod')
      setFpCreditDays(String(data.factory_payment_credit_days || 30))
      setFpWhDate(data.warehouse_in_date || '')
      setFpDepositPaid(Boolean(data.factory_deposit_paid))
      setFpInvoiceAmt(data.factory_invoice_amount != null ? String(data.factory_invoice_amount) : '')
      setFpStatus(data.factory_payment_status || 'unscheduled')
      setFpPlanned(data.factory_payment_planned_date || '')
      setFpNote(data.factory_payment_note || '')
      setQaRejectStage(null)
      setQaRejectReason('')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load()
  }, [orderId])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const showToast = (msg: string) => {
    setToast(msg)
    setTimeout(() => setToast(''), 2600)
  }

  const isQa = user.role === 'qa'
  const isFinance = user.role === 'finance'
  const canEditEtd = user.role === 'admin' || user.role === 'sales' || user.role === 'supply_manager'
  const canConfirmArtworkSend = user.role === 'admin' || user.role === 'supply_manager' || user.role === 'merchandiser'
  const canEditPacking = user.role === 'admin' || user.role === 'supply_manager' || user.role === 'merchandiser'
  const canEditQa = user.role === 'admin' || user.role === 'qa'
  const canEditFinanceStage = user.role === 'admin' || user.role === 'finance'
  const canEditFactoryPayment = user.role === 'admin' || user.role === 'supply_manager' || user.role === 'merchandiser'
  const canArchive = user.role === 'admin' || user.role === 'supply_manager' || user.role === 'merchandiser'

  const handleFinanceMilestoneAction = async (
    stageKey: 'contract_sign' | 'shipping_docs',
    action: 'approve' | 'reject'
  ) => {
    if (!order) return
    if (action === 'reject' && !financeRejectReason.trim()) {
      showToast('退回跟单补件时必须填写原因')
      return
    }
    setSaving(true)
    try {
      await api.updateMilestone(order.id, stageKey, {
        action,
        reason: action === 'reject' ? financeRejectReason.trim() : undefined,
      })
      showToast(
        action === 'reject'
          ? '已退回跟单补件并写入留痕'
          : stageKey === 'contract_sign'
          ? '财务已确认收到工厂回签合同并闭环留痕'
          : '财务已确认收到出运交单并闭环留痕'
      )
      setFinanceRejectStage(null)
      setFinanceRejectReason('')
      await load()
      onChanged()
    } catch (e: any) {
      showToast(e.message)
    } finally {
      setSaving(false)
    }
  }

  const handlePackingCartonsChange = (val: string) => {
    setCartonsInput(val)
    const c = parseFloat(val)
    if (!Number.isNaN(c)) {
      const ugw = parseFloat(unitGwInput)
      if (!Number.isNaN(ugw)) setTotalGwInput(String(Math.round(c * ugw * 100) / 100))
      const ucbm = parseFloat(unitCbmInput)
      if (!Number.isNaN(ucbm)) setTotalCbmInput(String(Math.round(c * ucbm * 1000) / 1000))
    }
  }

  const handleUnitGwChange = (val: string) => {
    setUnitGwInput(val)
    const c = parseFloat(cartonsInput)
    const ugw = parseFloat(val)
    if (!Number.isNaN(c) && !Number.isNaN(ugw)) {
      setTotalGwInput(String(Math.round(c * ugw * 100) / 100))
    }
  }

  const handleUnitCbmChange = (val: string) => {
    setUnitCbmInput(val)
    const c = parseFloat(cartonsInput)
    const ucbm = parseFloat(val)
    if (!Number.isNaN(c) && !Number.isNaN(ucbm)) {
      setTotalCbmInput(String(Math.round(c * ucbm * 1000) / 1000))
    }
  }

  const handleSavePacking = async () => {
    if (!order) return
    setSaving(true)
    try {
      await api.updateOrder(order.id, {
        cartons: cartonsInput.trim() === '' ? null : Number(cartonsInput),
        pcs_per_ctn: pcsPerCtnInput.trim() === '' ? null : Math.round(Number(pcsPerCtnInput)),
        unit_gw: unitGwInput.trim() === '' ? null : Number(unitGwInput),
        total_gw: totalGwInput.trim() === '' ? null : Number(totalGwInput),
        unit_cbm: unitCbmInput.trim() === '' ? null : Number(unitCbmInput),
        total_cbm: totalCbmInput.trim() === '' ? null : Number(totalCbmInput),
      })
      setEditingPacking(false)
      showToast('箱毛体已保存并写入变更时间线')
      await load()
      onChanged()
    } catch (e: any) {
      showToast(e.message)
    } finally {
      setSaving(false)
    }
  }

  const handleSaveEtd = async () => {
    if (!order) return
    const isSecondaryChange = Boolean(order.etd) && etdInput !== (order.etd || '')
    if (isSecondaryChange && !etdReasonInput.trim()) {
      showToast('修改已有外销 ETD 时必须填写变更原因')
      return
    }
    setSaving(true)
    try {
      const updated: OrderItem = await api.updateOrder(order.id, {
        etd: etdInput || null,
        etd_change_reason: etdReasonInput.trim() || undefined,
      })
      const hasEtdReview = updated.open_alerts.some((a) => a.alert_type === 'etd_changed_review')
      const lockedCount = updated.milestones.filter(
        (m) => m.is_manual_date && m.status !== 'done' && m.status !== 'na'
      ).length
      if (hasEtdReview && lockedCount > 0) {
        showToast(`ETD 已保存：已保留 ${lockedCount} 个手调锁定节点，并向跟单发出排期复核提醒`)
      } else if (hasEtdReview) {
        showToast('ETD 已保存并重算未完成节点，已向跟单发出 ETD 变更复核提醒')
      } else {
        showToast('ETD 已保存并自动重算各节点倒推计划日')
      }
      await load()
      onChanged()
    } catch (e: any) {
      showToast(e.message)
    } finally {
      setSaving(false)
    }
  }

  const handleRecalculateMilestones = async () => {
    if (!order) return
    setSaving(true)
    try {
      await api.recalculateMilestones(order.id, true)
      showToast('已按最新基准交期一键重算未完成节点并解除手调锁定，复核提醒已闭环')
      await load()
      onChanged()
    } catch (e: any) {
      showToast(e.message)
    } finally {
      setSaving(false)
    }
  }

  const handleArtworkAction = async (action: 'submit' | 'approve' | 'reject' | 'revise_artwork') => {
    if (!order) return
    const trimmedPath = artworkPathInput.trim()
    if ((action === 'submit' || action === 'revise_artwork') && !trimmedPath) {
      showToast('请先填写工艺单内部路径')
      return
    }
    if (action === 'reject' && !artworkActionReason.trim()) {
      showToast('退回业务修改必须填写退回原因')
      return
    }
    setSaving(true)
    try {
      await api.updateMilestone(order.id, 'artwork', {
        action,
        artwork_path: trimmedPath || undefined,
        reason: artworkActionReason.trim() || undefined,
      })
      showToast(
        action === 'submit'
          ? '工艺单已提交（系统自动记录今日时间），已转交跟单发工厂'
          : action === 'approve'
          ? '已确认工艺单发送工厂并闭环'
          : action === 'reject'
          ? '已退回业务修改，业务端已重新亮红灯'
          : '已更新新版工艺单，已重新转交跟单待办重发工厂'
      )
      await load()
      onChanged()
    } catch (e: any) {
      showToast(e.message)
    } finally {
      setSaving(false)
    }
  }

  const handleSaveSingleQaPath = async (field: QualityPathField, value: string, label: string) => {
    if (!order) return
    setSaving(true)
    try {
      await api.updateOrder(order.id, { [field]: value.trim() })
      showToast(`${label}已独立保存并留痕`)
      await load()
      onChanged()
    } catch (e: any) {
      showToast(e.message)
    } finally {
      setSaving(false)
    }
  }

  const handleQaStageAction = async (
    stageKey: 'pre_sample' | 'lab_test' | 'bulk_sample' | 'inspection',
    action: string,
    extra?: { pathField?: QualityPathField; pathValue?: string; reason?: string }
  ) => {
    if (!order) return
    if (action === 'reject' && !extra?.reason?.trim()) {
      showToast('退回时必须填写原因')
      return
    }
    setSaving(true)
    try {
      const payload: Record<string, any> = { action }
      if (extra?.pathField && extra.pathValue !== undefined) {
        payload[extra.pathField] = extra.pathValue.trim()
      }
      if (extra?.reason) payload.reason = extra.reason.trim()
      await api.updateMilestone(order.id, stageKey, payload)
      setQaRejectStage(null)
      setQaRejectReason('')
      showToast('品质节点状态已独立更新并留痕')
      await load()
      onChanged()
    } catch (e: any) {
      showToast(e.message)
    } finally {
      setSaving(false)
    }
  }

  const handleSaveSpecialFlag = async () => {
    if (!order) return
    setSaving(true)
    try {
      await api.updateOrder(order.id, {
        is_special_concession: specialFlag,
        qc_notes: qcNotes,
      })
      showToast('特采状态已保存')
      await load()
      onChanged()
    } catch (e: any) {
      showToast(e.message)
    } finally {
      setSaving(false)
    }
  }

  const handleSaveFactoryPayment = async (opts?: { forcePaid?: boolean; archiveAfter?: boolean }) => {
    if (!order) return
    const targetStatus = opts?.forcePaid ? 'paid' : fpStatus
    if (targetStatus === 'planned' && !fpPlanned && !(fpType !== 'cod' && fpWhDate)) {
      showToast('标记为「计划付款」时，请先填写计划付款日期（月结可填进仓日自动推算）')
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
      await api.updateOrder(order.id, payload)
      showToast(
        opts?.archiveAfter
          ? '该笔工厂付款已归档'
          : targetStatus === 'paid'
          ? '工厂付款已登记为「已付款」（系统自动记录今日）并写入时间线'
          : '工厂付款排期已保存并写入时间线'
      )
      await load()
      onChanged()
    } catch (e: any) {
      showToast(e.message)
    } finally {
      setSaving(false)
    }
  }

  const handleCopyPath = async (p: string, key: string) => {
    try {
      await navigator.clipboard.writeText(p)
      setCopiedPathKey(key)
      showToast('已复制路径：按 Win+R 或在资源管理器地址栏粘贴打开')
      setTimeout(() => setCopiedPathKey(''), 2000)
    } catch {
      showToast('复制失败，请手动选中路径复制')
    }
  }

  const openCloseAlertForm = (a: OrderAlertItem) => {
    setClosingAlertId(a.id)
    setCloseNote('')
    setClosePaths({
      pre_sample_path: order?.pre_sample_path || '',
      lab_test_report_path: order?.lab_test_report_path || '',
      inspection_report_path: order?.inspection_report_path || '',
    })
  }

  const handleCloseAlert = async (alert: OrderAlertItem) => {
    if (!closeNote.trim()) {
      showToast('请填写关闭依据 / 特采放行说明')
      return
    }
    const reqFields = alert.required_paths || []
    const missing = reqFields
      .filter((f) => !closePaths[f]?.trim())
      .map((f) => QUALITY_PATH_META[f].label)
    if (missing.length > 0) {
      showToast(`闭环前必须先填写：${missing.join('、')}`)
      return
    }
    const pathPayload: Partial<Record<QualityPathField, string>> = {}
    reqFields.forEach((f) => {
      pathPayload[f] = closePaths[f].trim()
    })
    try {
      await api.closeAlert(alert.id, closeNote.trim(), pathPayload)
      setClosingAlertId(null)
      setCloseNote('')
      showToast('警示已闭环关闭并写入留痕')
      await load()
      onChanged()
    } catch (e: any) {
      showToast(e.message)
    }
  }

  const handleCreateAlert = async () => {
    if (!order || !newAlertTitle.trim()) return
    const targetUser = users.find((u) => u.full_name === newAlertOwner)
    try {
      await api.createAlert({
        order_item_id: order.id,
        alert_type: 'qa_special',
        severity: 'red',
        title: newAlertTitle.trim(),
        description: newAlertDesc.trim(),
        owner_role: targetUser?.role || 'qa',
        owner_name: newAlertOwner,
      })
      setShowNewAlert(false)
      setNewAlertTitle('')
      setNewAlertDesc('')
      showToast('已创建特采/异常警示并指派责任人')
      await load()
      onChanged()
    } catch (e: any) {
      showToast(e.message)
    }
  }

  const handleArchiveToggle = async () => {
    if (!order) return
    if (order.is_archived) await api.unarchiveOrder(order.id)
    else await api.archiveOrder(order.id)
    showToast(order.is_archived ? '已恢复至前台看板' : '已归档，不再在前台主看板显示')
    await load()
    onChanged()
  }

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex justify-end bg-slate-900/35 backdrop-blur-[1px]"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl bg-white h-full shadow-2xl border-l border-[#E6E9EF] flex flex-col"
      >
        {/* 抽屉头 */}
        <div className="px-5 py-4 border-b border-[#E6E9EF] flex items-center justify-between bg-white">
          {order ? (
            <div className="flex items-center gap-3 min-w-0">
              {order.image_url ? (
                <img
                  src={order.image_url}
                  alt={order.product_code}
                  className="w-11 h-11 rounded-xl object-cover border border-[#E6E9EF] shrink-0"
                />
              ) : (
                <div className="w-11 h-11 rounded-xl bg-[#FFF3EC] text-[#EA5504] font-bold text-xs flex items-center justify-center shrink-0">
                  SKU
                </div>
              )}
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-bold text-slate-900 text-base">{order.po_contract_no}</span>
                  {(order.line_no ?? 1) > 1 && (
                    <span className="text-[11px] px-1.5 py-0.5 rounded bg-slate-100 border border-[#E6E9EF] text-slate-600 font-mono font-semibold">
                      #{order.line_no}
                    </span>
                  )}
                  <span className="text-xs px-2 py-0.5 rounded-full bg-[#F6F7FB] border border-[#E6E9EF] text-slate-600">
                    {order.department} · {order.customer_name}
                  </span>
                  {order.is_special_concession && (
                    <span className="text-[11px] px-2 py-0.5 rounded-full bg-[#E2445C] text-white font-medium">
                      特采/带病下行
                    </span>
                  )}
                </div>
                <div className="text-xs text-slate-500 truncate mt-0.5">
                  {order.product_code}（客户货号：{order.customer_sku || '—'}）· {order.product_name}
                </div>
              </div>
            </div>
          ) : (
            <div className="text-sm text-slate-400">加载订单详情...</div>
          )}

          <div className="flex items-center gap-1.5 shrink-0">
            {order && canArchive && (order.is_archived || order.can_archive) && (
              <button
                onClick={handleArchiveToggle}
                title={order.is_archived ? '恢复到前台' : '订单全部闭环，归档'}
                className={`text-xs px-3 py-1.5 rounded-lg font-medium flex items-center gap-1 ${
                  order.is_archived
                    ? 'border border-[#E6E9EF] text-slate-600 hover:bg-slate-50'
                    : 'bg-[#EA5504] hover:bg-[#D14900] text-white'
                }`}
              >
                {order.is_archived ? <RotateCcw className="w-3.5 h-3.5" /> : <Archive className="w-3.5 h-3.5" />}
                {order.is_archived ? '恢复' : '归档'}
              </button>
            )}
            <button onClick={onClose} className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100">
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {toast && (
          <div className="mx-5 mt-3 text-xs bg-slate-900 text-white px-3.5 py-2 rounded-xl flex items-center gap-2">
            <CheckCircle2 className="w-3.5 h-3.5 text-[#00C875] shrink-0" />
            <span>{toast}</span>
          </div>
        )}

        {/* 主体内容 */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {loading || !order ? (
            <div className="py-20 text-center text-sm text-slate-400">正在加载订单全生命周期数据...</div>
          ) : (
            <>
              {/* 1. 基础档案与交期卡片 */}
              <div className="bg-[#F6F7FB] rounded-xl p-4 border border-[#E6E9EF] space-y-3">
                {canEditPacking && (
                  <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#E6E9EF]">
                    <span className="text-xs font-semibold text-slate-600">基础档案与箱毛体</span>
                    <button
                      type="button"
                      onClick={() => setEditingPacking((v) => !v)}
                      className={`px-2.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1 transition ${
                        editingPacking
                          ? 'bg-slate-200 hover:bg-slate-300 text-slate-700'
                          : 'bg-[#EA5504] hover:bg-[#D14900] text-white'
                      }`}
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      {editingPacking ? '收起修改' : '修改箱毛体'}
                    </button>
                  </div>
                )}
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
                  <div>
                    <span className="text-slate-400 block">供应商</span>
                    <span className="font-semibold text-slate-800">{order.supplier_name}</span>
                  </div>
                  <div>
                    <span className="text-slate-400 block">外销合同 / 客户PO</span>
                    <span className="font-semibold text-slate-800">
                      {order.contract_no} / {order.customer_po || '—'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 block">跟单 / 起运港</span>
                    <span className="font-semibold text-slate-800">
                      {order.merchandiser_name} · {order.port_of_loading}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 block">订量 / 箱数 / 装箱率</span>
                    <span className="font-semibold text-slate-800">
                      {order.order_qty.toLocaleString()} pcs · {order.cartons ?? '—'} 箱 ({order.pcs_per_ctn ?? '—'}/箱)
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 block">总体积 / 总毛重</span>
                    <span className="font-semibold text-slate-800">
                      {order.total_cbm ?? '—'} m³ / {order.total_gw ?? '—'} kg
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 block">采购单价 / 总金额</span>
                    {order.price_visible ? (
                      <span className="font-semibold text-slate-800">
                        {order.unit_price != null ? `¥${order.unit_price}` : '隐藏'} /{' '}
                        {order.total_amount != null ? `¥${order.total_amount.toLocaleString()}` : '隐藏'}
                      </span>
                    ) : (
                      <span className="text-slate-400 italic">按岗位权限隐藏</span>
                    )}
                  </div>
                </div>

                {/* 箱毛体编辑区（跟单 / 供管 / 管理层可按工厂实测更新） */}
                {editingPacking && canEditPacking && (
                  <div className="bg-white rounded-xl p-3 border border-[#FFE4D4] space-y-2.5 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-slate-800">修改箱毛体（改箱数或单箱数据自动联动总计，也可手动覆盖实测总计）</span>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                      <div>
                        <label className="text-slate-500 block mb-1">箱数（CTNS）</label>
                        <input
                          type="number"
                          step="0.01"
                          value={cartonsInput}
                          onChange={(e) => handlePackingCartonsChange(e.target.value)}
                          className="w-full border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 text-xs focus:border-[#EA5504] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="text-slate-500 block mb-1">装箱率（pcs/箱）</label>
                        <input
                          type="number"
                          step="1"
                          value={pcsPerCtnInput}
                          onChange={(e) => setPcsPerCtnInput(e.target.value)}
                          className="w-full border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 text-xs focus:border-[#EA5504] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="text-slate-500 block mb-1">单箱毛重（kg/箱）</label>
                        <input
                          type="number"
                          step="0.01"
                          value={unitGwInput}
                          onChange={(e) => handleUnitGwChange(e.target.value)}
                          className="w-full border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 text-xs focus:border-[#EA5504] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="text-slate-500 block mb-1">总毛重（kg）</label>
                        <input
                          type="number"
                          step="0.01"
                          value={totalGwInput}
                          onChange={(e) => setTotalGwInput(e.target.value)}
                          className="w-full border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 text-xs focus:border-[#EA5504] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="text-slate-500 block mb-1">单箱体积（m³/箱）</label>
                        <input
                          type="number"
                          step="0.001"
                          value={unitCbmInput}
                          onChange={(e) => handleUnitCbmChange(e.target.value)}
                          className="w-full border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 text-xs focus:border-[#EA5504] focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="text-slate-500 block mb-1">总体积（m³）</label>
                        <input
                          type="number"
                          step="0.001"
                          value={totalCbmInput}
                          onChange={(e) => setTotalCbmInput(e.target.value)}
                          className="w-full border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 text-xs focus:border-[#EA5504] focus:outline-none"
                        />
                      </div>
                    </div>
                    <div className="flex justify-end gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setEditingPacking(false)}
                        className="px-3 py-1.5 rounded-lg text-slate-600 hover:bg-slate-100"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={handleSavePacking}
                        className="px-3.5 py-1.5 rounded-lg bg-[#EA5504] hover:bg-[#D14900] text-white font-medium"
                      >
                        {saving ? '保存中...' : '保存箱毛体'}
                      </button>
                    </div>
                  </div>
                )}

                {/* ETD 业务维护行（已有 ETD 二次修改必填变更原因，追踪偏移次数） */}
                <div className="pt-3 border-t border-[#E6E9EF] space-y-2">
                  <div className="flex flex-wrap items-end justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-4 text-xs">
                      <div>
                        <span className="text-slate-400 flex items-center gap-1.5 mb-1">
                          <span>外销 ETD（业务维护 · 基准日）</span>
                          {(order.etd_change_count || 0) > 0 && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 font-semibold">
                              已改 {order.etd_change_count} 次{order.initial_etd ? ` · 初版 ${order.initial_etd}` : ''}
                            </span>
                          )}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <input
                            type="date"
                            value={etdInput}
                            disabled={!canEditEtd}
                            onChange={(e) => setEtdInput(e.target.value)}
                            className="bg-white border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 text-xs disabled:bg-slate-100 focus:border-[#EA5504] focus:outline-none"
                          />
                          {canEditEtd && (
                            <button
                              onClick={handleSaveEtd}
                              disabled={saving}
                              className="px-3 py-1.5 rounded-lg bg-[#EA5504] hover:bg-[#D14900] text-white text-xs font-medium"
                            >
                              保存 ETD
                            </button>
                          )}
                        </div>
                      </div>
                      <div>
                        <span className="text-slate-400 block mb-1">工厂交期（无ETD时倒推基准）</span>
                        <span className="font-semibold text-slate-800 text-sm">
                          {order.factory_delivery_date || '—'}
                        </span>
                      </div>
                    </div>
                    <div className="text-[11px] text-slate-500">
                      当前倒推基准：<strong className="text-[#EA5504]">{order.base_date_source}</strong> ({order.base_delivery_date || '未定'})
                    </div>
                  </div>
                  {canEditEtd && order.etd && etdInput !== (order.etd || '') && (
                    <div className="bg-[#FFF9F5] border border-[#FFE4D4] rounded-lg p-2 text-xs">
                      <label className="block text-[11px] font-medium text-[#EA5504] mb-1">
                        二次修改 ETD 必须填写变更原因<span className="text-[#E2445C] ml-0.5">*</span>
                      </label>
                      <input
                        type="text"
                        value={etdReasonInput}
                        onChange={(e) => setEtdReasonInput(e.target.value)}
                        placeholder="例如：客户邮件要求提前 7 天出货 / 船公司甩柜推迟一周..."
                        className="w-full bg-white border border-[#EA5504]/40 rounded-lg px-2.5 py-1.5 text-xs focus:outline-none"
                      />
                    </div>
                  )}
                </div>

                {/* 手调锁定节点状态条 & 跟单一键按最新交期重算入口 */}
                {(() => {
                  const lockedNodes = order.milestones.filter(
                    (m) => m.is_manual_date && m.status !== 'done' && m.status !== 'na'
                  )
                  const hasEtdReview = order.open_alerts.some((a) => a.alert_type === 'etd_changed_review')
                  if (lockedNodes.length === 0 && !hasEtdReview) return null
                  return (
                    <div className="bg-[#FFF9F5] border border-[#FFE4D4] rounded-xl px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-1.5 text-slate-700 flex-wrap">
                        <Lock className="w-3.5 h-3.5 text-[#EA5504] shrink-0" />
                        {lockedNodes.length > 0 ? (
                          <span>
                            已手调锁定 <strong className="text-[#EA5504]">{lockedNodes.length}</strong> 个节点（
                            {lockedNodes.map((m) => m.stage_name).join('、')}
                            ），业务改 ETD 时不会自动覆写
                          </span>
                        ) : (
                          <span>ETD 已发生二次变更，请跟单核对节点排期后闭环提醒</span>
                        )}
                      </div>
                      {canConfirmArtworkSend && order.base_delivery_date && (
                        <button
                          type="button"
                          disabled={saving}
                          onClick={handleRecalculateMilestones}
                          className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-[#EA5504]/40 hover:bg-[#EA5504] hover:text-white text-[#EA5504] text-[11px] font-medium transition"
                        >
                          <RefreshCw className="w-3 h-3" />
                          按最新{order.base_date_source}重算未完成节点
                        </button>
                      )}
                    </div>
                  )
                })()}

                {/* 工艺单单节点接力卡片（业务放路径提交 → 跟单发厂闭环或退回业务；品质与财务端口隐藏） */}
                {!isQa && !isFinance && (() => {
                  const awMs = order.milestones.find((m) => m.stage_key === 'artwork')
                  if (!awMs) return null
                  const canSubmitAw = awMs.available_actions.some((a) => a.action === 'submit')
                  const canApproveAw = awMs.available_actions.some((a) => a.action === 'approve')
                  const canRejectAw = awMs.available_actions.some((a) => a.action === 'reject')
                  const canReviseAw = awMs.available_actions.some((a) => a.action === 'revise_artwork')
                  const canEditPath = canSubmitAw || canReviseAw || user.role === 'admin'
                  return (
                    <div className="pt-3 border-t border-[#E6E9EF] space-y-2 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-slate-700 font-semibold">工艺单（业务 → 跟单接力）</span>
                          <span
                            className={`text-[10px] px-2 py-0.5 rounded-full font-medium ${
                              awMs.status === 'done'
                                ? 'bg-emerald-100 text-emerald-700'
                                : awMs.status === 'rejected'
                                ? 'bg-red-100 text-[#E2445C]'
                                : awMs.status === 'in_review'
                                ? 'bg-amber-100 text-amber-800'
                                : 'bg-slate-200 text-slate-700'
                            }`}
                          >
                            {awMs.traffic_light.label}
                          </span>
                          {awMs.holder_name && awMs.status !== 'done' && (
                            <span className="text-[11px] text-slate-500">
                              责任人：{awMs.holder_role_label}·{awMs.holder_name}
                            </span>
                          )}
                        </div>
                        {order.artwork_path && (
                          order.artwork_path.startsWith('http') ? (
                            <a
                              href={order.artwork_path}
                              target="_blank"
                              rel="noreferrer"
                              className="px-2 py-1 rounded-lg bg-[#00C875] text-white text-[11px] font-medium inline-flex items-center gap-1"
                            >
                              打开 <ExternalLink className="w-3 h-3" />
                            </a>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleCopyPath(order.artwork_path, 'artwork_path')}
                              className="px-2.5 py-1.5 rounded-lg bg-[#00C875] hover:bg-emerald-600 text-white text-xs font-medium inline-flex items-center gap-1"
                            >
                              {copiedPathKey === 'artwork_path' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                              {copiedPathKey === 'artwork_path' ? '已复制' : '复制路径'}
                            </button>
                          )
                        )}
                      </div>

                      {awMs.last_reject_reason && (
                        <div className="bg-red-50 border border-red-200 text-red-900 rounded-lg px-2.5 py-1.5 text-[11px]">
                          <strong>跟单退回原因：</strong>{awMs.last_reject_reason}
                        </div>
                      )}

                      <div className="space-y-2">
                        <input
                          type="text"
                          value={artworkPathInput}
                          disabled={!canEditPath}
                          onChange={(e) => setArtworkPathInput(e.target.value)}
                          placeholder="例如：\\fileserver\share\Artwork\2027\工艺单.pdf"
                          className="w-full bg-white border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 font-mono text-xs disabled:bg-slate-100 focus:border-[#EA5504] focus:outline-none"
                        />
                        {(canRejectAw || canReviseAw) && (
                          <input
                            type="text"
                            value={artworkActionReason}
                            onChange={(e) => setArtworkActionReason(e.target.value)}
                            placeholder={
                              canRejectAw
                                ? '退回业务修改时必填原因（如：缺外箱条码/尺寸冲突）...'
                                : '选填：说明本次工艺单更新内容（不填也可直接通知跟单重发）...'
                            }
                            className="w-full bg-white border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 text-xs focus:border-[#EA5504] focus:outline-none"
                          />
                        )}
                        <div className="flex flex-wrap gap-2 justify-end">
                          {canSubmitAw && (
                            <button
                              type="button"
                              disabled={saving}
                              onClick={() => handleArtworkAction('submit')}
                              className="px-3 py-1.5 rounded-lg bg-[#EA5504] hover:bg-[#D14900] text-white text-xs font-medium"
                            >
                              {awMs.status === 'rejected' ? '修改完成·重新提交' : '确认已提供工艺单'}
                            </button>
                          )}
                          {canApproveAw && (
                            <button
                              type="button"
                              disabled={saving}
                              onClick={() => handleArtworkAction('approve')}
                              className="px-3 py-1.5 rounded-lg bg-[#00C875] hover:bg-emerald-600 text-white text-xs font-medium"
                            >
                              确认已发工厂(闭环)
                            </button>
                          )}
                          {canRejectAw && (
                            <button
                              type="button"
                              disabled={saving}
                              onClick={() => handleArtworkAction('reject')}
                              className="px-3 py-1.5 rounded-lg bg-[#E2445C] hover:bg-rose-600 text-white text-xs font-medium"
                            >
                              退回业务修改
                            </button>
                          )}
                          {canReviseAw && (
                            <button
                              type="button"
                              disabled={saving}
                              onClick={() => handleArtworkAction('revise_artwork')}
                              className="px-3 py-1.5 rounded-lg bg-[#FDAB3D] hover:bg-amber-500 text-white text-xs font-medium"
                            >
                              更新新版工艺单·重发工厂
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  )
                })()}
              </div>

              {/* 1.5 财务独立收口确认卡片（跟单移交财务 → 财务亮待办 → 财务确认关闭或退回补件） */}
              {isFinance && (
                <div className="bg-white rounded-xl p-4 border border-[#E6E9EF] space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-slate-800 flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4 text-[#EA5504]" />
                      财务收口核销（合同回签 / 出运交单）
                    </h3>
                    <span className="text-[11px] text-slate-400">跟单移交 → 财务核收或退回补件</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    {(['contract_sign', 'shipping_docs'] as const).map((sk) => {
                      const ms = order.milestones.find((m) => m.stage_key === sk)
                      if (!ms) return null
                      const isDone = ms.status === 'done'
                      const isInReview = ms.status === 'in_review'
                      return (
                        <div
                          key={sk}
                          className="rounded-xl border border-[#E6E9EF] bg-[#F9FAFC] p-3 space-y-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div>
                              <div className="font-semibold text-slate-800">{ms.stage_name}</div>
                              <div className="text-[11px] text-slate-500 mt-0.5">
                                {isDone
                                  ? `已确认：${ms.actual_date || ''}（${ms.updated_by || '财务'}）`
                                  : isInReview
                                  ? `跟单已移交，待财务核收`
                                  : ms.status === 'rejected'
                                  ? `已退回跟单补件：${ms.last_reject_reason}`
                                  : `待跟单移交（计划 ${ms.planned_date || '待定'}）`}
                              </div>
                            </div>
                            {isDone && (
                              <span className="px-2.5 py-1 rounded-lg bg-[#00C875] text-white text-[11px] font-medium shrink-0">
                                已闭环
                              </span>
                            )}
                          </div>
                          {isInReview && canEditFinanceStage && (
                            <div className="flex gap-1.5 flex-wrap">
                              <button
                                type="button"
                                disabled={saving}
                                onClick={() => handleFinanceMilestoneAction(sk, 'approve')}
                                className="px-2.5 py-1 rounded-lg bg-[#00C875] hover:bg-emerald-600 text-white text-[11px] font-medium"
                              >
                                确认收单并关闭
                              </button>
                              <button
                                type="button"
                                disabled={saving}
                                onClick={() => {
                                  setFinanceRejectStage(sk)
                                  setFinanceRejectReason('')
                                }}
                                className="px-2.5 py-1 rounded-lg bg-[#E2445C] hover:bg-rose-600 text-white text-[11px] font-medium"
                              >
                                退回补件
                              </button>
                            </div>
                          )}
                          {financeRejectStage === sk && (
                            <div className="flex gap-1.5 pt-1">
                              <input
                                value={financeRejectReason}
                                onChange={(e) => setFinanceRejectReason(e.target.value)}
                                placeholder="必填：缺公章/箱单错误..."
                                className="flex-1 bg-white border border-red-300 rounded-lg px-2 py-1 text-[11px]"
                              />
                              <button
                                type="button"
                                disabled={saving}
                                onClick={() => handleFinanceMilestoneAction(sk, 'reject')}
                                className="px-2.5 py-1 rounded-lg bg-[#E2445C] text-white text-[11px] font-medium"
                              >
                                确认退回
                              </button>
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}

              {/* 2. 品质模块拆分为独立子模块（产前样 / 第三方检测 / 验货报告 / 大货样，各自独立保存互不阻塞；财务隐藏） */}
              {!isFinance && (() => {
                const qaModules: {
                  key: 'pre_sample' | 'lab_test' | 'inspection' | 'bulk_sample'
                  title: string
                  pathField?: QualityPathField
                  pathValue?: string
                  setPathValue?: (v: string) => void
                }[] = [
                  {
                    key: 'pre_sample',
                    title: '产前样',
                    pathField: 'pre_sample_path',
                    pathValue: preSamplePathInput,
                    setPathValue: setPreSamplePathInput,
                  },
                  {
                    key: 'lab_test',
                    title: '第三方检测',
                    pathField: 'lab_test_report_path',
                    pathValue: labTestPathInput,
                    setPathValue: setLabTestPathInput,
                  },
                  {
                    key: 'inspection',
                    title: '验货报告',
                    pathField: 'inspection_report_path',
                    pathValue: reportPathInput,
                    setPathValue: setReportPathInput,
                  },
                  {
                    key: 'bulk_sample',
                    title: '大货样',
                  },
                ]
                const hasOpenSpecial = order.open_alerts.some((a) => a.alert_type === 'qa_special')
                return (
                  <div className="space-y-3">
                    {qaModules.map((mod) => {
                      const ms = order.milestones.find((m) => m.stage_key === mod.key)
                      if (!ms) return null
                      const savedPath = mod.pathField ? order[mod.pathField] : ''
                      const badgeCls =
                        ms.traffic_light.light === 'green'
                          ? 'bg-emerald-100 text-emerald-700'
                          : ms.traffic_light.light === 'red'
                          ? 'bg-red-100 text-[#E2445C]'
                          : ms.traffic_light.light === 'yellow'
                          ? 'bg-amber-100 text-amber-800'
                          : 'bg-slate-100 text-slate-600'
                      return (
                        <div key={mod.key} className="bg-white rounded-xl p-4 border border-[#E6E9EF] space-y-2.5 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 flex-wrap">
                              <FolderOpen className="w-4 h-4 text-[#EA5504]" />
                              <span className="text-sm font-semibold text-slate-800">{mod.title}</span>
                              <span className={`text-[10px] px-2 py-0.5 rounded-full font-medium ${badgeCls}`}>
                                {ms.traffic_light.label}
                              </span>
                              {ms.holder_name && ms.status !== 'done' && ms.status !== 'na' && (
                                <span className="text-[11px] text-slate-500">
                                  责任人：{ms.holder_role_label}·{ms.holder_name}
                                </span>
                              )}
                              {ms.planned_date && ms.status !== 'done' && ms.status !== 'na' && (
                                <span className="text-[11px] text-slate-400">计划：{ms.planned_date}</span>
                              )}
                            </div>
                            {savedPath && (
                              savedPath.startsWith('http') ? (
                                <a
                                  href={savedPath}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="px-2 py-1 rounded-lg bg-[#00C875] text-white text-[11px] font-medium inline-flex items-center gap-1"
                                >
                                  打开 <ExternalLink className="w-3 h-3" />
                                </a>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => handleCopyPath(savedPath, mod.pathField!)}
                                  className="px-2 py-1 rounded-lg bg-[#00C875] hover:bg-emerald-600 text-white text-[11px] font-medium inline-flex items-center gap-1"
                                >
                                  {copiedPathKey === mod.pathField ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                                  {copiedPathKey === mod.pathField ? '已复制' : '复制路径'}
                                </button>
                              )
                            )}
                          </div>

                          {ms.last_reject_reason && (
                            <div className="bg-red-50 border border-red-200 text-red-900 rounded-lg px-2.5 py-1.5 text-[11px]">
                              <strong>退回原因：</strong>{ms.last_reject_reason}
                            </div>
                          )}

                          {mod.pathField && mod.setPathValue && (
                            <div className="flex items-center gap-1.5">
                              <input
                                type="text"
                                value={mod.pathValue || ''}
                                disabled={!canEditQa}
                                onChange={(e) => mod.setPathValue!(e.target.value)}
                                placeholder={QUALITY_PATH_META[mod.pathField].placeholder}
                                className="flex-1 border border-[#E6E9EF] focus:border-[#EA5504] rounded-lg px-2.5 py-1.5 font-mono text-xs bg-white disabled:bg-slate-50 focus:outline-none"
                              />
                              {canEditQa && (
                                <button
                                  type="button"
                                  disabled={saving}
                                  onClick={() =>
                                    handleSaveSingleQaPath(
                                      mod.pathField!,
                                      mod.pathValue || '',
                                      QUALITY_PATH_META[mod.pathField!].label
                                    )
                                  }
                                  className="px-2.5 py-1.5 rounded-lg border border-[#E6E9EF] hover:border-[#EA5504] hover:text-[#EA5504] text-slate-700 font-medium shrink-0"
                                >
                                  保存路径
                                </button>
                              )}
                            </div>
                          )}

                          {ms.available_actions.length > 0 && (
                            <div className="flex flex-wrap gap-1.5 pt-0.5">
                              {ms.available_actions.map((act) => {
                                const btnStyle =
                                  act.style === 'success'
                                    ? 'bg-[#00C875] hover:bg-emerald-600 text-white'
                                    : act.style === 'primary'
                                    ? 'bg-[#EA5504] hover:bg-[#D14900] text-white'
                                    : act.style === 'danger'
                                    ? 'bg-[#E2445C] hover:bg-rose-600 text-white'
                                    : 'bg-[#F6F7FB] hover:bg-slate-200 text-slate-700 border border-[#E6E9EF]'
                                return (
                                  <button
                                    key={act.action}
                                    type="button"
                                    disabled={saving}
                                    onClick={() => {
                                      if (act.requires_reason) {
                                        setQaRejectStage(`${mod.key}:${act.action}`)
                                        setQaRejectReason('')
                                      } else {
                                        handleQaStageAction(mod.key, act.action, {
                                          pathField: mod.pathField,
                                          pathValue: mod.pathValue,
                                        })
                                      }
                                    }}
                                    className={`px-2.5 py-1.5 rounded-lg text-[11px] font-medium transition ${btnStyle}`}
                                  >
                                    {act.label}
                                  </button>
                                )
                              })}
                            </div>
                          )}

                          {qaRejectStage?.startsWith(`${mod.key}:`) && (
                            <div className="flex gap-1.5 pt-1">
                              <input
                                value={qaRejectReason}
                                onChange={(e) => setQaRejectReason(e.target.value)}
                                placeholder="必填：输入退回/重开原因..."
                                className="flex-1 bg-white border border-red-300 rounded-lg px-2.5 py-1 text-xs focus:outline-none"
                              />
                              <button
                                type="button"
                                disabled={saving}
                                onClick={() =>
                                  handleQaStageAction(
                                    mod.key,
                                    qaRejectStage.split(':')[1],
                                    { reason: qaRejectReason }
                                  )
                                }
                                className="px-3 py-1 rounded-lg bg-[#E2445C] text-white text-xs font-medium"
                              >
                                确认提交
                              </button>
                            </div>
                          )}
                        </div>
                      )
                    })}

                    {/* 独立特采/带病下行标记条 */}
                    <div className="bg-white rounded-xl p-3.5 border border-[#E6E9EF] flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div>
                        <label className="flex items-center gap-2 text-slate-700 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={specialFlag}
                            disabled={!canEditQa || (hasOpenSpecial && specialFlag)}
                            onChange={(e) => setSpecialFlag(e.target.checked)}
                            className="rounded text-[#EA5504] focus:ring-[#EA5504] disabled:opacity-60"
                          />
                          <span>标记为「特采 / 带病下行」（未过测或未看样下单，必须暴露在看板）</span>
                        </label>
                        {hasOpenSpecial && (
                          <p className="text-[11px] text-[#EA5504] mt-0.5 pl-6">
                            存在未闭环的特采警示，请在下方补齐路径并关闭特采警示。
                          </p>
                        )}
                      </div>
                      {canEditQa && (
                        <button
                          type="button"
                          onClick={handleSaveSpecialFlag}
                          disabled={saving}
                          className="px-3 py-1.5 rounded-lg bg-[#EA5504] hover:bg-[#D14900] text-white text-xs font-medium"
                        >
                          保存特采标记
                        </button>
                      )}
                    </div>
                  </div>
                )
              })()}

              {/* 3. 警示闭环单（每个警示必须明确关闭责任人） */}
              <div className="bg-white rounded-xl p-4 border border-[#E6E9EF] space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-slate-800 flex items-center gap-1.5">
                    <ShieldAlert className="w-4 h-4 text-[#E2445C]" />
                    {isQa
                      ? `品质警示与闭环（开放 ${order.open_alerts.length}）`
                      : isFinance
                      ? `财务警示与收口闭环（开放 ${order.open_alerts.length}）`
                      : `风险警示与责任人关闭闭环（开放 ${order.open_alerts.length}）`}
                  </h3>
                  {!isFinance && (
                    <button
                      onClick={() => setShowNewAlert(!showNewAlert)}
                      className="text-xs text-[#EA5504] hover:underline font-medium"
                    >
                      + 发起特采/异常警示
                    </button>
                  )}
                </div>

                {showNewAlert && (
                  <div className="bg-[#FFF9F5] border border-[#FFE4D4] rounded-xl p-3 space-y-2 text-xs">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <input
                        value={newAlertTitle}
                        onChange={(e) => setNewAlertTitle(e.target.value)}
                        placeholder="警示标题（如：TÜV 拉力测试未通过）"
                        className="sm:col-span-2 border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 bg-white"
                      />
                      <select
                        value={newAlertOwner}
                        onChange={(e) => setNewAlertOwner(e.target.value)}
                        className="border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 bg-white"
                      >
                        {users.map((u) => (
                          <option key={u.id} value={u.full_name}>
                            关闭责任人：{u.full_name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <input
                      value={newAlertDesc}
                      onChange={(e) => setNewAlertDesc(e.target.value)}
                      placeholder="补充原因与风险说明..."
                      className="w-full border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 bg-white"
                    />
                    <div className="flex justify-end gap-2">
                      <button onClick={() => setShowNewAlert(false)} className="px-3 py-1 text-slate-500">
                        取消
                      </button>
                      <button
                        onClick={handleCreateAlert}
                        className="px-3 py-1 rounded-lg bg-[#E2445C] text-white font-medium"
                      >
                        挂牌警示
                      </button>
                    </div>
                  </div>
                )}

                {order.open_alerts.length === 0 ? (
                  <div className="text-xs text-slate-400 py-2">当前无开放警示，风险已全部闭环。</div>
                ) : (
                  <div className="space-y-2">
                    {order.open_alerts.map((a) => (
                      <div
                        key={a.id}
                        className={`rounded-xl p-3 border text-xs ${
                          a.severity === 'red'
                            ? 'bg-red-50/60 border-red-200'
                            : 'bg-amber-50/60 border-amber-200'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="font-semibold text-slate-800 flex items-center gap-1.5">
                              <AlertTriangle
                                className={`w-3.5 h-3.5 ${
                                  a.severity === 'red' ? 'text-[#E2445C]' : 'text-[#FDAB3D]'
                                }`}
                              />
                              {a.title}
                            </div>
                            <p className="text-slate-600 mt-0.5">{a.description}</p>
                            <div className="text-[11px] text-slate-500 mt-1 flex items-center gap-1">
                              <UserCheck className="w-3 h-3 text-[#EA5504]" />
                              指定关闭责任人：<strong className="text-slate-800">{a.owner_name}</strong>
                            </div>
                          </div>
                          {a.alert_type === 'etd_missing' ? (
                            <span className="shrink-0 text-[11px] px-2.5 py-1 rounded-lg bg-amber-100/80 text-amber-800 border border-amber-200 font-medium">
                              {canEditEtd ? '请在上方填写 ETD 自动闭环' : '需业务填 ETD 自动闭环'}
                            </span>
                          ) : a.alert_type === 'artwork_send_pending' ? (
                            canConfirmArtworkSend ? (
                              <button
                                disabled={saving}
                                onClick={() => handleArtworkAction('approve')}
                                className="shrink-0 px-2.5 py-1 rounded-lg bg-[#EA5504] hover:bg-[#D14900] text-white font-medium"
                              >
                                确认已发工厂并闭环
                              </button>
                            ) : (
                              <span className="shrink-0 text-[11px] px-2.5 py-1 rounded-lg bg-amber-100/80 text-amber-800 border border-amber-200 font-medium">
                                待跟单发送工厂闭环
                              </span>
                            )
                          ) : a.alert_type === 'handoff_pending' || a.alert_type === 'milestone_rejected' ? (
                            <span className="shrink-0 text-[11px] px-2.5 py-1 rounded-lg bg-amber-100/80 text-amber-800 border border-amber-200 font-medium">
                              请点击对应节点按钮闭环
                            </span>
                          ) : a.alert_type === 'etd_changed_review' ? (
                            (a.can_close ?? canConfirmArtworkSend) ? (
                              <div className="shrink-0 flex flex-col sm:flex-row items-end sm:items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={saving}
                                  onClick={handleRecalculateMilestones}
                                  className="px-2.5 py-1 rounded-lg bg-[#EA5504] hover:bg-[#D14900] text-white font-medium inline-flex items-center gap-1"
                                >
                                  <RefreshCw className="w-3 h-3" />
                                  按新交期重算并闭环
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openCloseAlertForm(a)}
                                  className="px-2.5 py-1 rounded-lg bg-white border border-slate-200 hover:border-[#EA5504] hover:text-[#EA5504] text-slate-700 font-medium"
                                >
                                  保留排期并关闭
                                </button>
                              </div>
                            ) : (
                              <span className="shrink-0 text-[11px] px-2.5 py-1 rounded-lg bg-amber-100/80 text-amber-800 border border-amber-200 font-medium">
                                待跟单复核排期闭环
                              </span>
                            )
                          ) : (a.can_close ?? (user.role === 'admin' || user.role === 'supply_manager' || user.full_name === a.owner_name || user.role === a.owner_role)) ? (
                            <button
                              onClick={() => openCloseAlertForm(a)}
                              className="shrink-0 px-2.5 py-1 rounded-lg bg-white border border-slate-200 hover:border-[#EA5504] hover:text-[#EA5504] text-slate-700 font-medium"
                            >
                              关闭警示
                            </button>
                          ) : (
                            <span className="shrink-0 text-[11px] px-2.5 py-1 rounded-lg bg-slate-100 text-slate-500 border border-slate-200">
                              仅责任人可关闭
                            </span>
                          )}
                        </div>

                        {closingAlertId === a.id && (
                          <div className="mt-2.5 pt-2.5 border-t border-red-200/70 space-y-2">
                            {(a.required_paths || []).length > 0 && (
                              <div className="space-y-1.5 bg-white/80 rounded-lg p-2.5 border border-red-200/60">
                                <div className="text-[11px] font-medium text-[#E2445C]">
                                  闭环该警示需先确认/补齐以下路径（有路径方可闭环）：
                                </div>
                                {(a.required_paths || []).map((field) => (
                                  <div key={field}>
                                    <label className="block text-[11px] text-slate-600 mb-0.5">
                                      {QUALITY_PATH_META[field].label}
                                      <span className="text-[#E2445C] ml-0.5">*</span>
                                    </label>
                                    <input
                                      value={closePaths[field] || ''}
                                      onChange={(e) =>
                                        setClosePaths((prev) => ({ ...prev, [field]: e.target.value }))
                                      }
                                      placeholder={QUALITY_PATH_META[field].placeholder}
                                      className={`w-full bg-white border rounded-lg px-2.5 py-1 font-mono text-xs ${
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
                                placeholder="必填：输入关闭依据 / 特采放行说明..."
                                className="flex-1 bg-white border border-slate-300 rounded-lg px-2.5 py-1 text-xs"
                              />
                              <button
                                onClick={() => handleCloseAlert(a)}
                                className="px-3 py-1 rounded-lg bg-[#00C875] text-white font-medium"
                              >
                                确认关闭
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* 4. 工厂付款台账（带款提货 / 月结自动推算 / 定金+尾款 / 付完归档；品质端口隐藏） */}
              {!isQa && (() => {
                const monthlyPreview =
                  fpType !== 'cod' && fpWhDate ? previewMonthlySchedule(fpWhDate, Number(fpCreditDays) || 30) : null
                return (
                <div className="bg-white rounded-xl p-4 border border-[#E6E9EF] space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-slate-800 flex items-center gap-1.5">
                      <Wallet className="w-4 h-4 text-[#EA5504]" />
                      进仓付款（跟单维护 · 填完方可归档）
                    </h3>
                    <div className="flex items-center gap-2 text-[11px]">
                      <span className="text-slate-400">
                        付款条款：<strong className="text-slate-700">{order.payment_term || '未填'}</strong>
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full font-medium ${
                          order.factory_payment_light?.light === 'green'
                            ? 'bg-emerald-100 text-emerald-700'
                            : order.factory_payment_light?.light === 'red'
                            ? 'bg-red-100 text-[#E2445C]'
                            : order.factory_payment_light?.light === 'yellow'
                            ? 'bg-amber-100 text-amber-800'
                            : order.factory_payment_light?.light === 'idle'
                            ? 'bg-blue-100 text-[#0073EA]'
                            : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {order.factory_payment_light?.label || '待排期'}
                      </span>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                    <div>
                      <label className="text-slate-500 block mb-1">付款分类</label>
                      <select
                        value={fpType}
                        disabled={!canEditFactoryPayment}
                        onChange={(e) => setFpType(e.target.value as any)}
                        className="w-full border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 bg-white disabled:bg-slate-50"
                      >
                        <option value="cod">带款提货（提前申请）</option>
                        <option value="monthly">月结排款</option>
                        <option value="deposit_balance">定金 + 尾款</option>
                      </select>
                    </div>
                    {fpType !== 'cod' ? (
                      <>
                        <div>
                          <label className="text-slate-500 block mb-1">进仓日期（自动算排款日）</label>
                          <input
                            type="date"
                            value={fpWhDate}
                            disabled={!canEditFactoryPayment}
                            onChange={(e) => {
                              const v = e.target.value
                              setFpWhDate(v)
                              const calc = previewMonthlySchedule(v, Number(fpCreditDays) || 30)
                              if (calc) {
                                setFpPlanned(calc.plannedDate)
                                if (fpStatus === 'unscheduled') setFpStatus('planned')
                              }
                            }}
                            className="w-full border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 bg-white disabled:bg-slate-50"
                          />
                        </div>
                        <div>
                          <label className="text-slate-500 block mb-1">月结账期（天）</label>
                          <input
                            type="number"
                            min={0}
                            value={fpCreditDays}
                            disabled={!canEditFactoryPayment}
                            onChange={(e) => {
                              const v = e.target.value
                              setFpCreditDays(v)
                              const calc = previewMonthlySchedule(fpWhDate, Number(v) || 30)
                              if (calc) setFpPlanned(calc.plannedDate)
                            }}
                            className="w-full border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 bg-white disabled:bg-slate-50"
                          />
                        </div>
                      </>
                    ) : (
                      <div className="sm:col-span-2 flex items-end">
                        <div className="w-full text-[11px] bg-amber-50/70 border border-amber-200 text-amber-900 rounded-lg px-2.5 py-1.5">
                          带款提货需在出货前提前申请打款；填写下方预计付款日即可上付款日历看板。
                        </div>
                      </div>
                    )}
                  </div>

                  {fpType === 'deposit_balance' && (
                    <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={fpDepositPaid}
                        disabled={!canEditFactoryPayment}
                        onChange={(e) => setFpDepositPaid(e.target.checked)}
                        className="rounded text-[#EA5504] focus:ring-[#EA5504]"
                      />
                      <span>定金已付{order.factory_deposit_date ? `（${order.factory_deposit_date}）` : ''}</span>
                    </label>
                  )}

                  {monthlyPreview && (
                    <div className="text-[11px] text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-2.5 py-1.5 font-medium">
                      自动推算：{monthlyPreview.explanation}
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                    <div>
                      <label className="text-slate-500 block mb-1">预计付款日期（可手调）</label>
                      <input
                        type="date"
                        value={fpPlanned}
                        disabled={!canEditFactoryPayment || fpStatus === 'paid'}
                        onChange={(e) => {
                          setFpPlanned(e.target.value)
                          if (e.target.value && fpStatus === 'unscheduled') setFpStatus('planned')
                        }}
                        className="w-full border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 bg-white disabled:bg-slate-50"
                      />
                    </div>
                    <div>
                      <label className="text-slate-500 block mb-1">开票金额（扣款后实开）</label>
                      <input
                        type="number"
                        step="0.01"
                        value={fpInvoiceAmt}
                        disabled={!canEditFactoryPayment}
                        onChange={(e) => setFpInvoiceAmt(e.target.value)}
                        placeholder={order.total_amount != null ? `采购 ¥${order.total_amount}` : '填写开票金额'}
                        className="w-full border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 bg-white disabled:bg-slate-50"
                      />
                    </div>
                    <div>
                      <label className="text-slate-500 block mb-1">实际付款日期（点按钮记录）</label>
                      <div className="w-full border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 bg-slate-50 text-slate-600 font-mono">
                        {order.factory_payment_date || '待确认已付款'}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <input
                      type="text"
                      value={fpNote}
                      disabled={!canEditFactoryPayment}
                      onChange={(e) => setFpNote(e.target.value)}
                      placeholder="付款备注（水单号、分批定金/尾款说明等）..."
                      className="flex-1 min-w-[200px] border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 bg-white disabled:bg-slate-50"
                    />
                    {canEditFactoryPayment ? (
                      <div className="flex items-center gap-2 shrink-0 flex-wrap">
                        {order.factory_payment_status === 'paid' && !order.factory_payment_archived && (
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => handleSaveFactoryPayment({ forcePaid: true, archiveAfter: true })}
                            className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-900 text-white font-medium"
                          >
                            归档此笔付款
                          </button>
                        )}
                        {fpStatus !== 'paid' && (
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => handleSaveFactoryPayment({ forcePaid: true })}
                            className="px-3 py-1.5 rounded-lg bg-[#00C875] hover:bg-emerald-600 text-white font-medium"
                          >
                            确认已付款
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => handleSaveFactoryPayment()}
                          className="px-3.5 py-1.5 rounded-lg bg-[#EA5504] hover:bg-[#D14900] text-white font-medium"
                        >
                          保存排期
                        </button>
                      </div>
                    ) : (
                      <span className="text-[11px] text-slate-400">跟单/供管经理维护，当前只读</span>
                    )}
                  </div>
                </div>
                )
              })()}

              {/* 5. 规格与技术要求 */}
              {order.spec_text && (
                <div className="bg-white rounded-xl p-4 border border-[#E6E9EF]">
                  <h3 className="text-xs font-semibold text-slate-500 mb-1.5">采购合同规格及技术要求</h3>
                  <pre className="text-xs text-slate-700 whitespace-pre-wrap font-sans leading-relaxed">
                    {order.spec_text}
                  </pre>
                </div>
              )}

              {/* 5. 订单全生命周期时间线（双处留痕：汇总所有节点与字段变更，支持快筛退回与改期） */}
              <div className="bg-white rounded-xl p-4 border border-[#E6E9EF]">
                <div className="flex items-center justify-between gap-2 mb-3">
                  <h3 className="text-sm font-semibold text-slate-800 flex items-center gap-1.5">
                    <Clock className="w-4 h-4 text-[#EA5504]" />
                    订单执行时间线与全量变更留痕
                  </h3>
                  <div className="flex gap-1 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setLogFilter('all')}
                      className={`px-2 py-0.5 rounded-md font-medium ${
                        logFilter === 'all' ? 'bg-[#EA5504] text-white' : 'bg-[#F6F7FB] text-slate-600'
                      }`}
                    >
                      全部
                    </button>
                    <button
                      type="button"
                      onClick={() => setLogFilter('key')}
                      className={`px-2 py-0.5 rounded-md font-medium ${
                        logFilter === 'key' ? 'bg-[#E2445C] text-white' : 'bg-[#F6F7FB] text-slate-600'
                      }`}
                    >
                      仅退回/改期
                    </button>
                  </div>
                </div>
                <div className="space-y-3 border-l-2 border-[#E6E9EF] ml-2 pl-4">
                  {(order.audit_logs || [])
                    .filter((log) =>
                      logFilter === 'all'
                        ? true
                        : log.action.includes('退回') ||
                          log.action.includes('重开') ||
                          log.action.includes('新版') ||
                          log.field_name === '外销 ETD' ||
                          log.new_value.includes('计划日:')
                    )
                    .map((log) => (
                    <div key={log.id} className="relative text-xs">
                      <span
                        className={`w-2.5 h-2.5 rounded-full absolute -left-[21px] top-1 ring-4 ring-white ${
                          log.action.includes('退回')
                            ? 'bg-[#E2445C]'
                            : log.source === 'mcp_agent'
                            ? 'bg-[#EA5504]'
                            : log.source === 'pdf_import'
                            ? 'bg-[#0073EA]'
                            : 'bg-slate-400'
                        }`}
                      />
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-800">
                          {log.action} · <span className="text-slate-500 font-normal">{log.actor_name}</span>
                        </span>
                        <span className="text-[11px] text-slate-400">
                          {log.created_at ? log.created_at.replace('T', ' ').slice(5, 16) : ''}
                        </span>
                      </div>
                      {(log.old_value || log.new_value) && (
                        <div className="mt-0.5 text-slate-600">
                          {log.field_name && <span className="font-medium">{log.field_name}：</span>}
                          {log.old_value && <span className="line-through text-slate-400 mr-1.5">{log.old_value}</span>}
                          {log.new_value && <span className="text-[#EA5504] font-medium">{log.new_value}</span>}
                        </div>
                      )}
                      {log.detail && <div className="text-slate-500 mt-0.5">{log.detail}</div>}
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
