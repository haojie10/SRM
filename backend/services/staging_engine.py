"""统一「预录差异确认」引擎（畅想改单重导 & 外部 AI 智能体 MCP/API 写入共用）

核心原则（用户明确要求）：
1. 任何改单重导或外部智能体提交的数据，绝不直接覆盖正式行；
2. 自动复制原行全部已有数据，并仅把本次变动的单元格合并进预录快照，确保原来有数据的单元格不会丢失；
3. 逐格算出差异点（旧值 -> 新值）高亮警示给跟单；
4. 跟单确认后，用最新数据覆盖原行（仅保留最新一行），全量变动写入审计时间线；或拒绝沿用原行。
"""
from __future__ import annotations

from datetime import date, datetime
from typing import Any
from sqlalchemy.orm import Session

from models import AuditLog, OrderItem, OrderMilestone, PendingStaging, User
from services.alert_engine import handle_delivery_date_change, refresh_order_alerts

FIELD_LABELS = {
    "department": "分司",
    "customer_name": "客户",
    "supplier_name": "供应商",
    "customer_po": "客户PO号",
    "product_name": "产品名称",
    "customer_sku": "客户货号",
    "spec_text": "规格及技术要求",
    "order_qty": "订单数量",
    "cartons": "箱数",
    "pcs_per_ctn": "装箱率",
    "unit_gw": "单箱毛重",
    "total_gw": "总毛重",
    "unit_cbm": "单箱体积",
    "total_cbm": "总体积",
    "unit_price": "采购单价",
    "total_amount": "采购总价",
    "payment_term": "付款方式",
    "port_of_loading": "起运港",
    "etd": "外销 ETD",
    "sales_delivery_date": "外销交期",
    "factory_delivery_date": "工厂交期",
    "artwork_plan_date": "工艺单预计日",
    "artwork_path": "工艺单路径",
    "pre_contract_audit_result": "下合同前审核",
    "pre_sample_path": "产前样路径",
    "requires_lab_test": "是否需检测",
    "lab_test_items": "检测项目",
    "lab_test_result": "检测结果",
    "lab_test_report_path": "第三方检测报告路径",
    "is_special_concession": "特采标记",
    "inspection_status": "验货状态",
    "inspection_report_path": "验货报告路径",
    "shipment_no": "出运编号",
    "invoice_status": "发票状态",
    "factory_payment_type": "付款方式类型",
    "factory_payment_credit_days": "月结账期天数",
    "warehouse_in_date": "进仓日期",
    "factory_payment_due_date": "账期到期日",
    "factory_deposit_paid": "定金已付",
    "factory_deposit_date": "定金实付日",
    "factory_deposit_amount": "定金金额",
    "factory_invoice_amount": "开票金额",
    "factory_payment_status": "进仓付款状态",
    "factory_payment_planned_date": "计划付款日期",
    "factory_payment_date": "实际付款日期",
    "factory_payment_note": "工厂付款备注",
    "factory_payment_archived": "付款归档状态",
    "remarks": "备注",
}

DATE_FIELDS = {
    "etd",
    "sales_delivery_date",
    "factory_delivery_date",
    "artwork_plan_date",
    "payment_date",
    "warehouse_in_date",
    "factory_payment_due_date",
    "factory_deposit_date",
    "factory_payment_planned_date",
    "factory_payment_date",
}


def _serialize_val(val: Any) -> Any:
    if isinstance(val, (date, datetime)):
        return val.isoformat()[:10]
    return val


def _parse_date_val(val: Any) -> Any:
    if val is None or val == "":
        return None
    if isinstance(val, date) and not isinstance(val, datetime):
        return val
    try:
        return date.fromisoformat(str(val)[:10])
    except ValueError:
        return None


def _snapshot_order(order: OrderItem) -> dict[str, Any]:
    snap: dict[str, Any] = {}
    for f in FIELD_LABELS.keys():
        snap[f] = _serialize_val(getattr(order, f, None))
    # 同时保留所有当前节点的快照
    snap["milestones"] = {
        ms.stage_key: {
            "stage_name": ms.stage_name,
            "status": ms.status,
            "planned_date": _serialize_val(ms.planned_date),
            "actual_date": _serialize_val(ms.actual_date),
            "note": ms.note,
        }
        for ms in order.milestones
    }
    return snap


def create_staging_proposal(
    db: Session,
    order: OrderItem,
    proposed_fields: dict[str, Any],
    proposed_milestones: dict[str, dict[str, Any]] | None,
    source_type: str,
    source_label: str,
    submitted_by: str,
    summary: str = "",
) -> PendingStaging | None:
    """将变更提案与现有订单行合并，计算逐格差异，创建一条待跟单确认的预录记录"""
    merged = _snapshot_order(order)
    diff: dict[str, dict[str, Any]] = {}

    for field, new_raw in (proposed_fields or {}).items():
        if field not in FIELD_LABELS:
            continue
        # 若新提交的值为 None 或空字符串，则保持原行已有数据不清空（符合“保持原来有数据的单元格新数据也有”）
        if new_raw is None or (isinstance(new_raw, str) and new_raw.strip() == ""):
            continue
        old_val = merged.get(field)
        new_val = _serialize_val(new_raw)
        if str(old_val or "").strip() != str(new_val or "").strip():
            merged[field] = new_val
            diff[field] = {
                "label": FIELD_LABELS[field],
                "old": old_val,
                "new": new_val,
            }

    # 合并节点进度变更（如 AI 从企微提炼“物料已齐套 2026-12-31”）
    if proposed_milestones:
        ms_map = merged.get("milestones", {})
        for stage_key, patch in proposed_milestones.items():
            if stage_key not in ms_map:
                continue
            cur = dict(ms_map[stage_key])
            changed_parts = []
            for k in ("status", "planned_date", "actual_date", "note"):
                if k in patch and patch[k] not in (None, ""):
                    nv = _serialize_val(patch[k])
                    ov = cur.get(k)
                    if str(ov or "") != str(nv or ""):
                        changed_parts.append(f"{k}: {ov or '空'} → {nv}")
                        cur[k] = nv
            if changed_parts:
                ms_map[stage_key] = cur
                diff[f"milestone.{stage_key}"] = {
                    "label": f"节点·{cur['stage_name']}",
                    "old": ms_map[stage_key].get("status"),
                    "new": "；".join(changed_parts),
                }
        merged["milestones"] = ms_map

    if not diff:
        return None

    staging = PendingStaging(
        order_item_id=order.id,
        source_type=source_type,
        source_label=source_label,
        submitted_by=submitted_by,
        summary=summary or f"检测到 {len(diff)} 项字段变动，等待跟单确认",
        merged_payload=merged,
        diff_fields=diff,
        status="pending",
    )
    db.add(staging)
    db.add(
        AuditLog(
            order_item_id=order.id,
            actor_name=submitted_by,
            actor_role="agent" if source_type != "contract_reimport" else "merchandiser",
            source=source_type,
            action="提交预录变更",
            detail=f"[{source_label}] 涉及 {len(diff)} 项差异：" + "、".join(v["label"] for v in diff.values()),
        )
    )
    return staging


def approve_staging(db: Session, staging: PendingStaging, reviewer: User, review_note: str = "") -> OrderItem:
    """跟单确认采纳预录行：覆盖原行数据（保留其余未变数据）并全量写审计时间线"""
    order = staging.order_item
    diff = staging.diff_fields or {}
    merged = staging.merged_payload or {}
    delivery_changed = False
    old_etd = order.etd
    old_factory_date = order.factory_delivery_date

    for field, info in diff.items():
        if field.startswith("milestone."):
            stage_key = field.split(".", 1)[1]
            ms_data = (merged.get("milestones") or {}).get(stage_key)
            ms = next((m for m in order.milestones if m.stage_key == stage_key), None)
            if ms and ms_data:
                old_summary = f"{ms.status}/{ms.actual_date or ms.planned_date or ''}"
                ms.status = ms_data.get("status", ms.status)
                if ms_data.get("planned_date"):
                    new_pd = _parse_date_val(ms_data["planned_date"])
                    if new_pd != ms.planned_date:
                        ms.planned_date = new_pd
                        ms.is_manual_date = True
                if ms_data.get("actual_date"):
                    ms.actual_date = _parse_date_val(ms_data["actual_date"])
                if ms_data.get("note") is not None:
                    ms.note = ms_data["note"]
                ms.updated_by = reviewer.full_name
                db.add(
                    AuditLog(
                        order_item_id=order.id,
                        stage_key=ms.stage_key,
                        actor_name=reviewer.full_name,
                        actor_role=reviewer.role,
                        source=staging.source_type,
                        action="采纳预录·更新节点",
                        field_name=ms.stage_name,
                        old_value=old_summary,
                        new_value=f"{ms.status}/{ms.actual_date or ms.planned_date or ''}",
                        detail=f"采纳自 {staging.source_label}",
                    )
                )
        elif field in FIELD_LABELS:
            new_val = merged.get(field)
            old_val = _serialize_val(getattr(order, field, None))
            if field in DATE_FIELDS:
                setattr(order, field, _parse_date_val(new_val))
                if field in ("etd", "factory_delivery_date"):
                    delivery_changed = True
            else:
                setattr(order, field, new_val)
            db.add(
                AuditLog(
                    order_item_id=order.id,
                    actor_name=reviewer.full_name,
                    actor_role=reviewer.role,
                    source=staging.source_type,
                    action="采纳预录·覆盖字段",
                    field_name=FIELD_LABELS[field],
                    old_value=str(old_val if old_val is not None else ""),
                    new_value=str(new_val if new_val is not None else ""),
                    detail=f"采纳自 {staging.source_label}" + (f"（{review_note}）" if review_note else ""),
                )
            )

    if delivery_changed:
        handle_delivery_date_change(db, order, old_etd, old_factory_date, reviewer.full_name)

    staging.status = "approved"
    staging.reviewed_by = reviewer.full_name
    staging.reviewed_at = datetime.utcnow()
    staging.review_note = review_note

    refresh_order_alerts(db, order)
    return order


def reject_staging(db: Session, staging: PendingStaging, reviewer: User, review_note: str = "") -> None:
    """跟单拒绝预录行：沿用原行数据并留痕"""
    staging.status = "rejected"
    staging.reviewed_by = reviewer.full_name
    staging.reviewed_at = datetime.utcnow()
    staging.review_note = review_note
    db.add(
        AuditLog(
            order_item_id=staging.order_item_id,
            actor_name=reviewer.full_name,
            actor_role=reviewer.role,
            source=staging.source_type,
            action="拒绝预录·保留原数据",
            detail=f"来源：{staging.source_label}" + (f"，说明：{review_note}" if review_note else ""),
        )
    )
