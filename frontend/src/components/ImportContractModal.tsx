import React, { useState } from 'react'
import { Upload, X, FileText, CheckCircle2, AlertTriangle, Sparkles } from 'lucide-react'
import { api } from '../api'
import { CustomerTemplate } from '../types'

interface Props {
  templates: CustomerTemplate[]
  onClose: () => void
  onImported: (msg: string) => void
}

const DEPARTMENTS = ['71司', '73司', '76司', '79司', '80司']

export const ImportContractModal: React.FC<Props> = ({ templates, onClose, onImported }) => {
  const [parsing, setParsing] = useState(false)
  const [isDragging, setIsDragging] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [parsed, setParsed] = useState<any | null>(null)

  const [department, setDepartment] = useState('80司')
  const [customerName, setCustomerName] = useState('')
  const [etd, setEtd] = useState('')
  const [salesOwner, setSalesOwner] = useState('')

  const updatePreviewItem = (idx: number, patch: Record<string, any>) => {
    setParsed((prev: any) => {
      if (!prev) return prev
      const nextItems = prev.items.map((item: any, i: number) =>
        i === idx ? { ...item, ...patch } : item
      )
      return { ...prev, items: nextItems }
    })
  }

  const handleFileChange = async (file: File | null) => {
    if (!file) return
    if (!file.name.toLowerCase().endsWith('.pdf')) {
      setError('请拖入或选择畅想导出的 PDF 采购合同文件（.pdf）')
      return
    }
    setError('')
    setParsing(true)
    try {
      const res = await api.parseContractPdf(file)
      setParsed(res)
      setDepartment(res.header?.suggested_department || '80司')
    } catch (err: any) {
      setError(err.message || 'PDF 解析失败')
    } finally {
      setParsing(false)
    }
  }

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    if (!isDragging) setIsDragging(true)
  }

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    setIsDragging(false)
  }

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    setIsDragging(false)
    const file = e.dataTransfer?.files?.[0] || null
    if (file) handleFileChange(file)
  }

  const handleConfirm = async () => {
    if (!parsed) return
    if (!customerName.trim()) {
      setError('请填写或选择客户编号（采购合同未印客户名，须在此补齐）')
      return
    }
    setError('')
    setSubmitting(true)
    try {
      const res = await api.confirmImportContract({
        filename: parsed.filename,
        department,
        customer_name: customerName.trim(),
        etd: etd || null,
        sales_owner: salesOwner.trim(),
        header: parsed.header,
        items: parsed.items,
      })
      const parts: string[] = []
      if (res.created_count > 0) parts.push(`新建 ${res.created_count} 条订单`)
      if (res.staged_count > 0) parts.push(`生成 ${res.staged_count} 条改单预录差异行（待跟单确认）`)
      if (res.unchanged_count > 0) parts.push(`${res.unchanged_count} 条内容无变化`)
      onImported(parts.join('，') || '导入完成')
    } catch (err: any) {
      setError(err.message || '确认导入失败')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[1px] flex items-center justify-center p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="bg-white rounded-2xl border border-[#E6E9EF] shadow-xl w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden"
      >
        {/* 顶栏 */}
        <div className="px-6 py-4 border-b border-[#E6E9EF] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-[#FFF3EC] text-[#EA5504] flex items-center justify-center">
              <FileText className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-slate-900">导入畅想采购合同（PDF）</h2>
              <p className="text-xs text-slate-500">
                自动提取多行 SKU、产品图片（上传 COS）、交期与审核状态；同采购单重导自动生成预录差异行
              </p>
            </div>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-600">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* 内容区 */}
        <div className="p-6 overflow-y-auto space-y-5 flex-1">
          {!parsed ? (
            <label
              onDragEnter={handleDragOver}
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              className={`block border-2 border-dashed rounded-2xl p-10 text-center cursor-pointer transition ${
                isDragging
                  ? 'border-[#EA5504] bg-[#FFF3EC] scale-[1.01]'
                  : 'border-[#D8DCE6] hover:border-[#EA5504] hover:bg-[#FFF9F6]'
              }`}
            >
              <input
                type="file"
                accept=".pdf"
                className="hidden"
                onChange={(e) => handleFileChange(e.target.files?.[0] || null)}
              />
              <Upload className="w-10 h-10 text-[#EA5504] mx-auto mb-3" />
              <div className="text-sm font-semibold text-slate-800 mb-1">
                {parsing
                  ? '正在精准解析畅想采购合同与内嵌产品图...'
                  : isDragging
                  ? '松开鼠标即可解析该采购合同 PDF'
                  : '点击选择或直接拖入畅想导出的 PDF 采购合同'}
              </div>
              <p className="text-xs text-slate-400">
                支持单 SKU 或多 SKU 动态行项目（如 PO2027001-1.pdf）
              </p>
            </label>
          ) : (
            <>
              {/* 合同头摘要 */}
              <div className="bg-[#F6F7FB] rounded-xl p-4 border border-[#E6E9EF]">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-[#00C875]" />
                    <span className="text-sm font-semibold text-slate-800">已解析：{parsed.filename}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setParsed(null)}
                    className="text-xs text-slate-500 hover:text-[#EA5504] underline"
                  >
                    重新上传文件
                  </button>
                </div>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
                  <div>
                    <span className="text-slate-400 block">外销合同号 / 采购单号</span>
                    <span className="font-semibold text-slate-800">
                      {parsed.header.contract_no} / {parsed.header.po_contract_no}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 block">供应商</span>
                    <span className="font-semibold text-slate-800">{parsed.header.supplier_name || '—'}</span>
                  </div>
                  <div>
                    <span className="text-slate-400 block">工厂交期 / 起运港</span>
                    <span className="font-semibold text-slate-800">
                      {parsed.header.factory_delivery_date || '—'} · {parsed.header.port_of_loading}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 block">付款方式 / 经办跟单</span>
                    <span className="font-semibold text-slate-800">
                      {parsed.header.payment_term || '—'} · {parsed.header.merchandiser_name}
                    </span>
                  </div>
                </div>
              </div>

              {/* 补齐合同外 3 个必填/可选管理信息 */}
              <div className="grid grid-cols-1 md:grid-cols-4 gap-3 bg-[#FFF9F5] border border-[#FFE4D4] rounded-xl p-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    归属分司 <span className="text-[#EA5504]">*</span>
                  </label>
                  <select
                    value={department}
                    onChange={(e) => setDepartment(e.target.value)}
                    className="w-full text-sm bg-white border border-[#E6E9EF] rounded-lg px-2.5 py-2 focus:outline-none focus:border-[#EA5504]"
                  >
                    {DEPARTMENTS.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="md:col-span-1">
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    客户编号 <span className="text-[#EA5504]">*</span>
                  </label>
                  <input
                    type="text"
                    list="customer-template-options"
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    placeholder="如 EU-A01 / US-C03"
                    className="w-full text-sm bg-white border border-[#E6E9EF] rounded-lg px-2.5 py-2 focus:outline-none focus:border-[#EA5504]"
                  />
                  <datalist id="customer-template-options">
                    {templates
                      .filter((t) => !t.is_default)
                      .map((t) => (
                        <option key={t.id} value={t.customer_code} />
                      ))}
                    <option value="US-C03" />
                    <option value="DE-D04" />
                    <option value="EU-B02" />
                  </datalist>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    外销 ETD（选填，留空按工厂交期倒推）
                  </label>
                  <input
                    type="date"
                    value={etd}
                    onChange={(e) => setEtd(e.target.value)}
                    className="w-full text-sm bg-white border border-[#E6E9EF] rounded-lg px-2.5 py-2 focus:outline-none focus:border-[#EA5504]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    对接业务员（选填）
                  </label>
                  <input
                    type="text"
                    value={salesOwner}
                    onChange={(e) => setSalesOwner(e.target.value)}
                    placeholder="如 71司业务A / 80司业务A"
                    className="w-full text-sm bg-white border border-[#E6E9EF] rounded-lg px-2.5 py-2 focus:outline-none focus:border-[#EA5504]"
                  />
                </div>
              </div>

              {/* 解析出的 SKU 明细表 */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-semibold text-slate-600">
                    解析出 {parsed.items.length} 条行项目（同合同同产品编号按行次 #1 / #2 独立建单；可逐行微调客户PO与备注）
                  </span>
                </div>
                <div className="border border-[#E6E9EF] rounded-xl overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-[#F6F7FB] text-slate-500 border-b border-[#E6E9EF]">
                      <tr>
                        <th className="py-2.5 px-3">行次 / 导入模式</th>
                        <th className="py-2.5 px-3">产品图</th>
                        <th className="py-2.5 px-3">产品编号 / 客户货号</th>
                        <th className="py-2.5 px-3">客户PO / 行备注</th>
                        <th className="py-2.5 px-3">订量 / 箱数</th>
                        <th className="py-2.5 px-3">体积 / 毛重</th>
                        <th className="py-2.5 px-3">单价 / 金额(RMB)</th>
                        <th className="py-2.5 px-3">下合同前审核</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E6E9EF]">
                      {parsed.items.map((it: any, idx: number) => {
                        const isStaging = it.import_mode === 'staging_diff' && !it.force_new
                        return (
                          <tr key={idx} className="hover:bg-slate-50/70">
                            <td className="py-2.5 px-3 space-y-1">
                              <div className="flex items-center gap-1.5">
                                <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 font-mono text-[10px] font-semibold">
                                  #{it.line_no ?? idx + 1}
                                </span>
                                {isStaging ? (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#FFF3EC] text-[#EA5504] font-medium">
                                    <Sparkles className="w-3 h-3" />
                                    改单预录对比
                                  </span>
                                ) : (
                                  <span className="inline-flex px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 font-medium">
                                    新建订单
                                  </span>
                                )}
                              </div>
                              {it.exists_order_id && (
                                <button
                                  type="button"
                                  onClick={() => updatePreviewItem(idx, { force_new: !it.force_new })}
                                  className="text-[10px] text-[#0073EA] hover:underline block"
                                >
                                  {it.force_new ? '改为对比原行' : '强制作为新行建单'}
                                </button>
                              )}
                            </td>
                            <td className="py-2.5 px-3">
                              {it.image_preview_b64 ? (
                                <img
                                  src={it.image_preview_b64}
                                  alt={it.product_code}
                                  className="w-11 h-11 rounded-lg object-cover border border-[#E6E9EF]"
                                />
                              ) : (
                                <div className="w-11 h-11 rounded-lg bg-slate-100 flex items-center justify-center text-slate-400 text-[10px]">
                                  无图
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 px-3">
                              <div className="font-semibold text-slate-800">{it.product_code}</div>
                              <div className="text-slate-500">客户货号: {it.customer_sku || '—'}</div>
                              <div className="text-slate-400 truncate max-w-[180px]">{it.product_name}</div>
                            </td>
                            <td className="py-2.5 px-3 space-y-1 min-w-[140px]">
                              <input
                                type="text"
                                value={it.customer_po ?? ''}
                                onChange={(e) => updatePreviewItem(idx, { customer_po: e.target.value })}
                                placeholder="客户PO"
                                className="w-full text-[11px] bg-white border border-[#E6E9EF] rounded px-2 py-1 focus:outline-none focus:border-[#EA5504]"
                              />
                              <input
                                type="text"
                                value={it.remarks ?? ''}
                                onChange={(e) => updatePreviewItem(idx, { remarks: e.target.value })}
                                placeholder="区分备注（选填）"
                                className="w-full text-[11px] bg-white border border-[#E6E9EF] rounded px-2 py-1 focus:outline-none focus:border-[#EA5504]"
                              />
                            </td>
                            <td className="py-2.5 px-3">
                              <div className="font-medium text-slate-800">{it.order_qty?.toLocaleString()} pcs</div>
                              <div className="text-slate-500">{it.cartons ?? '—'} 箱 ({it.pcs_per_ctn ?? '—'}/箱)</div>
                            </td>
                            <td className="py-2.5 px-3">
                              <div>{it.total_cbm ?? '—'} m³</div>
                              <div className="text-slate-500">{it.total_gw ?? '—'} kg</div>
                            </td>
                            <td className="py-2.5 px-3">
                              <div className="font-medium text-slate-800">¥{it.unit_price ?? '—'}</div>
                              <div className="text-slate-500">¥{it.total_amount?.toLocaleString() ?? '—'}</div>
                            </td>
                            <td className="py-2.5 px-3">
                              <span
                                className={`inline-flex px-2 py-0.5 rounded font-medium ${
                                  it.pre_contract_audit_result === '合格'
                                    ? 'bg-[#00C875]/15 text-[#009A59]'
                                    : 'bg-[#E2445C]/15 text-[#E2445C]'
                                }`}
                              >
                                {it.pre_contract_audit_result}
                              </span>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}

          {error && (
            <div className="flex items-center gap-2 text-xs text-[#E2445C] bg-red-50 border border-red-100 rounded-xl px-3.5 py-2.5">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </div>

        {/* 底栏 */}
        <div className="px-6 py-4 border-t border-[#E6E9EF] bg-[#F9FAFC] flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-sm text-slate-600 hover:bg-slate-200/60 rounded-xl transition"
          >
            取消
          </button>
          <button
            type="button"
            disabled={!parsed || submitting}
            onClick={handleConfirm}
            className="px-5 py-2 text-sm font-medium bg-[#EA5504] hover:bg-[#D14900] disabled:opacity-50 text-white rounded-xl transition"
          >
            {submitting ? '正在写入并上传图片...' : '确认导入系统'}
          </button>
        </div>
      </div>
    </div>
  )
}
