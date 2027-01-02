/** 供应商月结排款公式前端实时预览（与后端 services/payment_engine.py 严格一致） */
export function previewMonthlySchedule(
  warehouseInDateStr: string,
  creditDays: number
): { dueDate: string; plannedDate: string; explanation: string } | null {
  if (!warehouseInDateStr || !/^\d{4}-\d{2}-\d{2}$/.test(warehouseInDateStr)) return null
  const [y, m, d] = warehouseInDateStr.split('-').map(Number)
  const days = Math.max(Number(creditDays) || 30, 0)
  const dt = new Date(Date.UTC(y, m - 1, d))
  dt.setUTCDate(dt.getUTCDate() + days)

  const dueY = dt.getUTCFullYear()
  const dueM = dt.getUTCMonth() + 1
  const dueD = dt.getUTCDate()
  const pad = (n: number) => String(n).padStart(2, '0')
  const dueDate = `${dueY}-${pad(dueM)}-${pad(dueD)}`

  let plannedDate: string
  let explanation: string
  if (dueD <= 15) {
    // 当月上半月到期 -> 当月月底付款
    const lastDay = new Date(Date.UTC(dueY, dueM, 0)).getUTCDate()
    plannedDate = `${dueY}-${pad(dueM)}-${pad(lastDay)}`
    explanation = `到期日 ${dueDate}（上半月）→ 排当月月底 ${plannedDate} 付款`
  } else {
    // 当月下半月到期 -> 下个月月中（15日）付款
    const nextY = dueM === 12 ? dueY + 1 : dueY
    const nextM = dueM === 12 ? 1 : dueM + 1
    plannedDate = `${nextY}-${pad(nextM)}-15`
    explanation = `到期日 ${dueDate}（下半月）→ 排下月月中 ${plannedDate} 付款`
  }
  return { dueDate, plannedDate, explanation }
}
