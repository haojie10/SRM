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
  const [artworkPathInput, setArtworkPathInput] = useState('')
  const [artworkProvideDateInput, setArtworkProvideDateInput] = useState('')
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
  const [inspectionStatus, setInspectionStatus] = useState<'pending' | 'passed' | 'failed'>('pending')
  const [qcNotes, setQcNotes] = useState('')
  const [specialFlag, setSpecialFlag] = useState(false)
  const [fpStatus, setFpStatus] = useState<'unscheduled' | 'planned' | 'paid'>('unscheduled')
  const [fpPlanned, setFpPlanned] = useState('')
  const [fpPaidDate, setFpPaidDate] = useState('')
  const [fpNote, setFpNote] = useState('')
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
      setArtworkPathInput(data.artwork_path || '')
      const awProvideMs = data.milestones.find((m) => m.stage_key === 'artwork_provide')
      setArtworkProvideDateInput(awProvideMs?.actual_date || new Date().toISOString().slice(0, 10))
      setCartonsInput(data.cartons != null ? String(data.cartons) : '')
      setPcsPerCtnInput(data.pcs_per_ctn != null ? String(data.pcs_per_ctn) : '')
      setUnitGwInput(data.unit_gw != null ? String(data.unit_gw) : '')
      setTotalGwInput(data.total_gw != null ? String(data.total_gw) : '')
      setUnitCbmInput(data.unit_cbm != null ? String(data.unit_cbm) : '')
      setTotalCbmInput(data.total_cbm != null ? String(data.total_cbm) : '')
      setPreSamplePathInput(data.pre_sample_path || '')
      setLabTestPathInput(data.lab_test_report_path || '')
      setReportPathInput(data.inspection_report_path || '')
      setInspectionStatus(data.inspection_status)
      setQcNotes(data.qc_notes || '')
      setSpecialFlag(data.is_special_concession)
      setFpStatus(data.factory_payment_status || 'unscheduled')
      setFpPlanned(data.factory_payment_planned_date || '')
      setFpPaidDate(data.factory_payment_date || '')
      setFpNote(data.factory_payment_note || '')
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

  const handleConfirmFinanceMilestone = async (stageKey: 'contract_sign' | 'shipping_docs') => {
    if (!order) return
    setSaving(true)
    try {
      await api.updateMilestone(order.id, stageKey, { status: 'done' })
      showToast(
        stageKey === 'contract_sign'
          ? '财务已确认收到工厂回签合同并闭环留痕'
          : '财务已确认收到出运交单并闭环留痕'
      )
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
    setSaving(true)
    try {
      const updated: OrderItem = await api.updateOrder(order.id, { etd: etdInput || null })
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

  const handleSaveArtworkProvide = async (markDone: boolean) => {
    if (!order) return
    const trimmedPath = artworkPathInput.trim()
    if (markDone && !trimmedPath) {
      showToast('闭环「工艺单提供」前，必须先填写工艺单内部路径')
      return
    }
    setSaving(true)
    try {
      const awProvideMs = order.milestones.find((m) => m.stage_key === 'artwork_provide')
      if (awProvideMs) {
        const targetStatus = markDone ? 'done' : awProvideMs.status
        await api.updateMilestone(order.id, 'artwork_provide', {
          status: targetStatus,
          actual_date: markDone ? artworkProvideDateInput || new Date().toISOString().slice(0, 10) : artworkProvideDateInput || null,
          artwork_path: trimmedPath,
        })
        showToast(markDone ? '工艺单已提供并闭环，已通知跟单发送工厂' : '工艺单信息已保存')
      } else {
        await api.updateOrder(order.id, { artwork_path: trimmedPath })
        showToast('工艺单内部路径已保存')
      }
      await load()
      onChanged()
    } catch (e: any) {
      showToast(e.message)
    } finally {
      setSaving(false)
    }
  }

  const handleConfirmArtworkSent = async () => {
    if (!order) return
    setSaving(true)
    try {
      await api.updateMilestone(order.id, 'artwork_send_factory', { status: 'done' })
      showToast('已确认工艺单发送工厂，催发警示已自动闭环')
      await load()
      onChanged()
    } catch (e: any) {
      showToast(e.message)
    } finally {
      setSaving(false)
    }
  }

  const handleSaveQa = async () => {
    if (!order) return
    if (inspectionStatus === 'passed' && !reportPathInput.trim()) {
      showToast('验货结论标为「验货合格」闭环前，必须先填写验货报告路径')
      return
    }
    setSaving(true)
    try {
      await api.updateOrder(order.id, {
        pre_sample_path: preSamplePathInput.trim(),
        lab_test_report_path: labTestPathInput.trim(),
        inspection_status: inspectionStatus,
        inspection_report_path: reportPathInput.trim(),
        qc_notes: qcNotes,
        is_special_concession: specialFlag,
      })
      showToast('品质记录与路径已保存')
      await load()
      onChanged()
    } catch (e: any) {
      showToast(e.message)
    } finally {
      setSaving(false)
    }
  }

  const handleSaveFactoryPayment = async (forcePaid = false) => {
    if (!order) return
    const targetStatus = forcePaid ? 'paid' : fpStatus
    if (targetStatus === 'planned' && !fpPlanned) {
      showToast('标记为「计划付款」时，必须选择计划付款日期')
      return
    }
    setSaving(true)
    try {
      await api.updateOrder(order.id, {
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
      showToast(
        targetStatus === 'paid'
          ? '工厂付款已登记为「已付款」并写入时间线'
          : targetStatus === 'planned'
          ? `已保存计划付款日期：${fpPlanned}`
          : '工厂付款已重置为待排期'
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

                {/* ETD 业务维护行 */}
                <div className="pt-3 border-t border-[#E6E9EF] flex flex-wrap items-end justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-4 text-xs">
                    <div>
                      <span className="text-slate-400 block mb-1">
                        外销 ETD（业务维护 · 基准日）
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

                {/* 工艺单提供行（第一步 · 业务填写时间与内部路径，闭环后催促跟单发工厂；品质与财务端口隐藏） */}
                {!isQa && !isFinance && (() => {
                  const awProvideMs = order.milestones.find((m) => m.stage_key === 'artwork_provide')
                  const awDone = awProvideMs?.status === 'done'
                  return (
                    <div className="pt-3 border-t border-[#E6E9EF] space-y-2 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-slate-600 font-medium">
                            工艺单提供（第一步 · 业务维护）
                          </span>
                          <span
                            className={`text-[10px] px-2 py-0.5 rounded-full font-medium ${
                              awDone
                                ? 'bg-emerald-100 text-emerald-700'
                                : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            {awDone ? `已提供 · ${awProvideMs?.actual_date || ''}` : '待业务提供'}
                          </span>
                          {awProvideMs?.planned_date && !awDone && (
                            <span className="text-[11px] text-slate-400">
                              计划：{awProvideMs.planned_date}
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
                              {copiedPathKey === 'artwork_path' ? (
                                <Check className="w-3.5 h-3.5" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                              {copiedPathKey === 'artwork_path' ? '已复制' : '复制路径'}
                            </button>
                          )
                        )}
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
                        <div className="sm:col-span-4">
                          <span className="text-slate-400 block mb-1">工艺单提供时间</span>
                          <input
                            type="date"
                            value={awDone || canEditEtd ? artworkProvideDateInput : ''}
                            disabled={!canEditEtd}
                            onChange={(e) => setArtworkProvideDateInput(e.target.value)}
                            className="w-full bg-white border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 text-xs disabled:bg-slate-100 focus:border-[#EA5504] focus:outline-none"
                          />
                        </div>
                        <div className="sm:col-span-8">
                          <span className="text-slate-400 block mb-1">
                            工艺单内部路径<span className="text-[#E2445C] ml-0.5">*</span>
                          </span>
                          <div className="flex items-center gap-1.5">
                            <input
                              type="text"
                              value={artworkPathInput}
                              disabled={!canEditEtd}
                              onChange={(e) => setArtworkPathInput(e.target.value)}
                              placeholder="例如：\\fileserver\share\Artwork\2027\工艺单.pdf"
                              className="flex-1 bg-white border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 font-mono text-xs disabled:bg-slate-100 focus:border-[#EA5504] focus:outline-none"
                            />
                            {canEditEtd && (
                              <button
                                onClick={() => handleSaveArtworkProvide(true)}
                                disabled={saving}
                                className="px-3 py-1.5 rounded-lg bg-[#EA5504] hover:bg-[#D14900] text-white text-xs font-medium shrink-0"
                              >
                                {awDone ? '更新路径/时间' : '提供并闭环'}
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  )
                })()}
              </div>

              {/* 1.5 财务独立收口确认卡片（财务端口优先展示；确保线下单据交接后由财务闭环） */}
              {isFinance && (
                <div className="bg-white rounded-xl p-4 border border-[#E6E9EF] space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-slate-800 flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4 text-[#EA5504]" />
                      财务收口核销（合同回签 / 出运交单）
                    </h3>
                    <span className="text-[11px] text-slate-400">跟单线下移交单据 · 财务核对闭环</span>
                  </div>
                  <div className="text-[11px] bg-blue-50/70 border border-blue-200 text-blue-900 rounded-lg px-3 py-2">
                    内控机制：合同回签与出运交单由跟单线下集齐后移交财务，统一由财务端口确认关闭，确保系统数据真实留痕、不被随意修改。
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    {(['contract_sign', 'shipping_docs'] as const).map((sk) => {
                      const ms = order.milestones.find((m) => m.stage_key === sk)
                      if (!ms) return null
                      const isDone = ms.status === 'done'
                      return (
                        <div
                          key={sk}
                          className="rounded-xl border border-[#E6E9EF] bg-[#F9FAFC] p-3 flex items-center justify-between gap-2"
                        >
                          <div>
                            <div className="font-semibold text-slate-800">{ms.stage_name}</div>
                            <div className="text-[11px] text-slate-500 mt-0.5">
                              {isDone
                                ? `已确认：${ms.actual_date || ''}（${ms.updated_by || '财务'}）`
                                : `计划日：${ms.planned_date || '待定'} · ${ms.traffic_light.label}`}
                            </div>
                          </div>
                          {isDone ? (
                            <span className="px-2.5 py-1 rounded-lg bg-[#00C875] text-white text-[11px] font-medium shrink-0">
                              已闭环
                            </span>
                          ) : canEditFinanceStage ? (
                            <button
                              type="button"
                              disabled={saving}
                              onClick={() => handleConfirmFinanceMilestone(sk)}
                              className="px-3 py-1.5 rounded-lg bg-[#EA5504] hover:bg-[#D14900] text-white text-[11px] font-medium shrink-0"
                            >
                              收到单据并关闭
                            </button>
                          ) : null}
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}

              {/* 2. 品质双控点 & 三类品质报告路径（产前样 / 第三方检测 / 验货报告；财务端口隐藏） */}
              {!isFinance && (
              <div className="bg-white rounded-xl p-4 border border-[#E6E9EF] space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-slate-800 flex items-center gap-1.5">
                    <FolderOpen className="w-4 h-4 text-[#EA5504]" />
                    品质管控与路径闭环档案（产前样 / 第三方检测 / 验货报告）
                  </h3>
                  <span className="text-[11px] text-slate-400">品质岗位（QA）可编辑</span>
                </div>

                {/* 已填写路径快速复制/打开卡片 */}
                {(
                  [
                    {
                      key: 'pre_sample_path' as QualityPathField,
                      title: '产前样路径',
                      value: order.pre_sample_path,
                    },
                    {
                      key: 'lab_test_report_path' as QualityPathField,
                      title: '第三方检测报告路径',
                      value: order.lab_test_report_path,
                    },
                    {
                      key: 'inspection_report_path' as QualityPathField,
                      title: `验货报告路径（${
                        order.inspection_status === 'passed'
                          ? '验货合格'
                          : order.inspection_status === 'failed'
                          ? '验货不合格'
                          : '待判定'
                      }）`,
                      value: order.inspection_report_path,
                    },
                  ] as const
                )
                  .filter((item) => !!item.value)
                  .map((item) => (
                    <div
                      key={item.key}
                      className="flex items-center justify-between gap-2 bg-emerald-50/70 border border-emerald-200 rounded-xl px-3 py-2"
                    >
                      <div className="min-w-0">
                        <div className="text-[11px] text-emerald-700 font-medium">{item.title}</div>
                        <div className="text-xs font-mono text-slate-800 truncate">{item.value}</div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {item.value.startsWith('http') ? (
                          <a
                            href={item.value}
                            target="_blank"
                            rel="noreferrer"
                            className="px-2.5 py-1.5 rounded-lg bg-[#00C875] text-white text-xs font-medium flex items-center gap-1"
                          >
                            打开 <ExternalLink className="w-3 h-3" />
                          </a>
                        ) : (
                          <button
                            onClick={() => handleCopyPath(item.value, item.key)}
                            className="px-2.5 py-1.5 rounded-lg bg-[#00C875] hover:bg-emerald-600 text-white text-xs font-medium flex items-center gap-1"
                          >
                            {copiedPathKey === item.key ? (
                              <Check className="w-3.5 h-3.5" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                            {copiedPathKey === item.key ? '已复制' : '复制路径'}
                          </button>
                        )}
                      </div>
                    </div>
                  ))}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <div>
                    <label className="text-slate-500 block mb-1">
                      产前样路径<span className="text-[#E2445C] ml-0.5">*</span>
                      <span className="text-[10px] text-slate-400 ml-1">（产前样/特采闭环必填）</span>
                    </label>
                    <input
                      type="text"
                      value={preSamplePathInput}
                      disabled={!canEditQa}
                      onChange={(e) => setPreSamplePathInput(e.target.value)}
                      placeholder={QUALITY_PATH_META.pre_sample_path.placeholder}
                      className="w-full border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 font-mono text-xs bg-white disabled:bg-slate-50"
                    />
                  </div>
                  <div>
                    <label className="text-slate-500 block mb-1">
                      第三方检测报告路径
                      {order.requires_lab_test && <span className="text-[#E2445C] ml-0.5">*</span>}
                      <span className="text-[10px] text-slate-400 ml-1">（检测/涉检特采闭环必填）</span>
                    </label>
                    <input
                      type="text"
                      value={labTestPathInput}
                      disabled={!canEditQa}
                      onChange={(e) => setLabTestPathInput(e.target.value)}
                      placeholder={QUALITY_PATH_META.lab_test_report_path.placeholder}
                      className="w-full border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 font-mono text-xs bg-white disabled:bg-slate-50"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                  <div>
                    <label className="text-slate-500 block mb-1">验货结论</label>
                    <select
                      value={inspectionStatus}
                      disabled={!canEditQa}
                      onChange={(e) => setInspectionStatus(e.target.value as any)}
                      className="w-full border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 bg-white disabled:bg-slate-50"
                    >
                      <option value="pending">待验货</option>
                      <option value="passed">验货合格（需有路径）</option>
                      <option value="failed">验货不合格（触发红灯）</option>
                    </select>
                  </div>
                  <div className="sm:col-span-2">
                    <label className="text-slate-500 block mb-1">
                      验货报告路径<span className="text-[#E2445C] ml-0.5">*</span>
                      <span className="text-[10px] text-slate-400 ml-1">（验货闭环必填）</span>
                    </label>
                    <input
                      type="text"
                      value={reportPathInput}
                      disabled={!canEditQa}
                      onChange={(e) => setReportPathInput(e.target.value)}
                      placeholder={QUALITY_PATH_META.inspection_report_path.placeholder}
                      className={`w-full border rounded-lg px-2.5 py-1.5 font-mono text-xs bg-white disabled:bg-slate-50 ${
                        inspectionStatus === 'passed' && !reportPathInput.trim()
                          ? 'border-[#E2445C] bg-red-50/40'
                          : 'border-[#E6E9EF]'
                      }`}
                    />
                  </div>
                </div>

                {(() => {
                  const hasOpenSpecial = order.open_alerts.some((a) => a.alert_type === 'qa_special')
                  return (
                    <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                      <div>
                        <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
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
                            存在未闭环的特采警示，请在下方补齐路径并点击「关闭警示」完成特采闭环。
                          </p>
                        )}
                      </div>
                      {canEditQa && (
                        <button
                          onClick={handleSaveQa}
                          disabled={saving}
                          className="px-3.5 py-1.5 rounded-lg bg-[#EA5504] hover:bg-[#D14900] text-white text-xs font-medium"
                        >
                          保存品质记录
                        </button>
                      )}
                    </div>
                  )
                })()}
              </div>
              )}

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
                                onClick={handleConfirmArtworkSent}
                                className="shrink-0 px-2.5 py-1 rounded-lg bg-[#EA5504] hover:bg-[#D14900] text-white font-medium"
                              >
                                确认已发工厂并闭环
                              </button>
                            ) : (
                              <span className="shrink-0 text-[11px] px-2.5 py-1 rounded-lg bg-amber-100/80 text-amber-800 border border-amber-200 font-medium">
                                待跟单发送工厂闭环
                              </span>
                            )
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

              {/* 4. 工厂付款台账（跟单维护，独立于归档与全局预警；品质端口隐藏） */}
              {!isQa && (
              <div className="bg-white rounded-xl p-4 border border-[#E6E9EF] space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-slate-800 flex items-center gap-1.5">
                    <Wallet className="w-4 h-4 text-[#EA5504]" />
                    工厂付款台账（跟单维护）
                  </h3>
                  <div className="flex items-center gap-2 text-[11px]">
                    <span className="text-slate-400">
                      合同付款条款：<strong className="text-slate-700">{order.payment_term || '未填'}</strong>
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

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                  <div>
                    <label className="text-slate-500 block mb-1">付款状态</label>
                    <select
                      value={fpStatus}
                      disabled={!canEditFactoryPayment}
                      onChange={(e) => {
                        const v = e.target.value as 'unscheduled' | 'planned' | 'paid'
                        setFpStatus(v)
                        if (v === 'paid' && !fpPaidDate) {
                          setFpPaidDate(new Date().toISOString().slice(0, 10))
                        }
                      }}
                      className="w-full border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 bg-white disabled:bg-slate-50"
                    >
                      <option value="unscheduled">待排期</option>
                      <option value="planned">计划付款</option>
                      <option value="paid">已付款</option>
                    </select>
                  </div>
                  <div>
                    <label className="text-slate-500 block mb-1">
                      计划付款日期{fpStatus === 'planned' && <span className="text-[#E2445C] ml-0.5">*</span>}
                    </label>
                    <input
                      type="date"
                      value={fpPlanned}
                      disabled={!canEditFactoryPayment || fpStatus === 'unscheduled'}
                      onChange={(e) => setFpPlanned(e.target.value)}
                      className="w-full border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 bg-white disabled:bg-slate-50"
                    />
                  </div>
                  <div>
                    <label className="text-slate-500 block mb-1">实际付款日期</label>
                    <input
                      type="date"
                      value={fpPaidDate}
                      disabled={!canEditFactoryPayment || fpStatus !== 'paid'}
                      onChange={(e) => setFpPaidDate(e.target.value)}
                      className="w-full border border-[#E6E9EF] rounded-lg px-2.5 py-1.5 bg-white disabled:bg-slate-50"
                    />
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
                    <div className="flex items-center gap-2 shrink-0">
                      {fpStatus !== 'paid' && (
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => handleSaveFactoryPayment(true)}
                          className="px-3 py-1.5 rounded-lg bg-[#00C875] hover:bg-emerald-600 text-white font-medium"
                        >
                          标记已付款
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => handleSaveFactoryPayment(false)}
                        className="px-3.5 py-1.5 rounded-lg bg-[#EA5504] hover:bg-[#D14900] text-white font-medium"
                      >
                        保存付款记录
                      </button>
                    </div>
                  ) : (
                    <span className="text-[11px] text-slate-400">跟单/供管经理维护，当前只读</span>
                  )}
                </div>
              </div>
              )}

              {/* 5. 规格与技术要求 */}
              {order.spec_text && (
                <div className="bg-white rounded-xl p-4 border border-[#E6E9EF]">
                  <h3 className="text-xs font-semibold text-slate-500 mb-1.5">采购合同规格及技术要求</h3>
                  <pre className="text-xs text-slate-700 whitespace-pre-wrap font-sans leading-relaxed">
                    {order.spec_text}
                  </pre>
                </div>
              )}

              {/* 5. 订单全生命周期时间线（变更留痕 + 未来企微/AI动态汇聚处） */}
              <div className="bg-white rounded-xl p-4 border border-[#E6E9EF]">
                <h3 className="text-sm font-semibold text-slate-800 flex items-center gap-1.5 mb-3">
                  <Clock className="w-4 h-4 text-[#EA5504]" />
                  订单执行时间线与变更留痕
                </h3>
                <div className="space-y-3 border-l-2 border-[#E6E9EF] ml-2 pl-4">
                  {(order.audit_logs || []).map((log) => (
                    <div key={log.id} className="relative text-xs">
                      <span
                        className={`w-2.5 h-2.5 rounded-full absolute -left-[21px] top-1 ring-4 ring-white ${
                          log.source === 'mcp_agent'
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
