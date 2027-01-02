"""SRM 订单全生命周期协同系统 — FastAPI 后端主入口"""
from __future__ import annotations

import base64
from datetime import date, datetime, timedelta
import threading
import time
from typing import Any, Optional

from fastapi import Depends, FastAPI, File, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from sqlalchemy import inspect, or_, text
from sqlalchemy.orm import Session, joinedload

from auth import (
    ROLE_EDITABLE_FIELDS,
    ROLE_LABELS,
    can_access_department,
    can_edit_field,
    can_edit_milestone,
    can_view_price,
    create_access_token,
    generate_api_token,
    get_current_user,
    hash_password,
    is_alert_visible_for_user,
    is_milestone_visible_for_user,
    require_roles,
    verify_password,
)
from config import settings
from database import Base, SessionLocal, engine, get_db
from mcp_router import router as mcp_router
from models import (
    AuditLog,
    CustomerTemplate,
    OrderAlert,
    OrderItem,
    OrderMilestone,
    PendingStaging,
    Shipment,
    ShipmentOrderLink,
    Supplier,
    SystemSetting,
    User,
)
from seed import (
    get_initial_password,
    seed_initial_data,
)
from services.alert_engine import (
    DEFAULT_STAGES,
    ROLE_SHORT_LABELS,
    STAGE_WORKFLOW,
    build_daily_anomaly_markdown,
    build_milestones_for_order,
    compute_initial_holder_role,
    compute_milestone_traffic_light,
    get_base_delivery_date,
    get_default_owner_name,
    get_stage_workflow,
    handle_delivery_date_change,
    push_wecom_daily_report,
    recalculate_planned_dates,
    recalculate_single_milestone,
    refresh_order_alerts,
    resolve_role_person_name,
    sync_handoff_alerts,
    sync_milestone_holder,
)
from services.payment_engine import (
    FACTORY_PAYMENT_STATUS_LABELS,
    FACTORY_PAYMENT_TYPE_LABELS,
    calculate_monthly_schedule,
    compute_factory_payment_light,
    infer_payment_type_and_days,
)
from services.cos_storage import save_image_bytes
from services.pdf_parser import parse_changxiang_contract_pdf
from services.staging_engine import (
    DATE_FIELDS,
    FIELD_LABELS,
    approve_staging,
    create_staging_proposal,
    reject_staging,
)

Base.metadata.create_all(bind=engine)

app = FastAPI(title=settings.APP_NAME, version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.CORS_ORIGINS + ["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.mount("/uploads", StaticFiles(directory=str(settings.UPLOAD_DIR)), name="uploads")
app.include_router(mcp_router)


# ======================== 定时任务（每日企微异常推送） ========================
_last_pushed_date: Optional[str] = None


def _daily_report_scheduler():
    global _last_pushed_date
    while True:
        try:
            now = datetime.now()
            today_str = now.strftime("%Y-%m-%d")
            if _last_pushed_date != today_str:
                db = SessionLocal()
                try:
                    en = db.query(SystemSetting).filter(SystemSetting.key == "daily_report_enabled").first()
                    tm = db.query(SystemSetting).filter(SystemSetting.key == "daily_report_time").first()
                    wh = db.query(SystemSetting).filter(SystemSetting.key == "wecom_webhook_url").first()
                    enabled = (en.value == "true") if en else True
                    target_hm = tm.value if tm and tm.value else "17:30"
                    if enabled and wh and wh.value.strip() and now.strftime("%H:%M") == target_hm:
                        res = push_wecom_daily_report(db, wh.value.strip())
                        print(f"[DailyReport] {today_str} pushed={res.get('pushed')}")
                        _last_pushed_date = today_str
                finally:
                    db.close()
        except Exception as exc:
            print(f"[DailyReport] scheduler error: {exc}")
        time.sleep(30)


def _migrate_finance_stage_ownership(db: Session) -> None:
    """平滑迁移：确保合同回签与出运交单节点归属财务独立收口"""
    from models import CustomerTemplate, OrderAlert, OrderMilestone

    finance_owner = get_default_owner_name(db, "finance")
    changed = False
    for ms in db.query(OrderMilestone).filter(OrderMilestone.stage_key.in_(["contract_sign", "shipping_docs"])).all():
        if ms.owner_role != "finance":
            ms.owner_role = "finance"
            ms.owner_name = finance_owner
            changed = True

    for alert in (
        db.query(OrderAlert)
        .filter(
            OrderAlert.status == "open",
            or_(
                OrderAlert.stage_key.in_(["contract_sign", "shipping_docs"]),
                OrderAlert.alert_type == "contract_unsigned",
            ),
        )
        .all()
    ):
        if alert.owner_role != "finance":
            alert.owner_role = "finance"
            alert.owner_name = finance_owner
            changed = True

    for tpl in db.query(CustomerTemplate).all():
        cfg = list(tpl.stages_config or [])
        tpl_changed = False
        for st in cfg:
            if st.get("key") in ("contract_sign", "shipping_docs") and st.get("owner_role") != "finance":
                st["owner_role"] = "finance"
                st["owner_default"] = finance_owner
                tpl_changed = True
        if tpl_changed:
            tpl.stages_config = cfg
            changed = True

    if changed:
        db.commit()


def _migrate_quality_path_columns(db: Session) -> None:
    """平滑迁移：为已有数据库补充合同行次、品质路径列、全角色接力字段、双处留痕字段与供方付款规则列"""
    inspector = inspect(engine)
    if "order_items" not in inspector.get_table_names():
        return
    cols = {c["name"] for c in inspector.get_columns("order_items")}
    alter_stmts = []
    if "line_no" not in cols:
        alter_stmts.append("ALTER TABLE order_items ADD COLUMN line_no INTEGER NOT NULL DEFAULT 1")
    if "initial_etd" not in cols:
        alter_stmts.append("ALTER TABLE order_items ADD COLUMN initial_etd DATE")
    if "etd_change_count" not in cols:
        alter_stmts.append("ALTER TABLE order_items ADD COLUMN etd_change_count INTEGER NOT NULL DEFAULT 0")
    if "artwork_path" not in cols:
        alter_stmts.append("ALTER TABLE order_items ADD COLUMN artwork_path VARCHAR(500) DEFAULT ''")
    if "pre_sample_path" not in cols:
        alter_stmts.append("ALTER TABLE order_items ADD COLUMN pre_sample_path VARCHAR(500) DEFAULT ''")
    if "lab_test_report_path" not in cols:
        alter_stmts.append("ALTER TABLE order_items ADD COLUMN lab_test_report_path VARCHAR(500) DEFAULT ''")
    if "factory_payment_type" not in cols:
        alter_stmts.append("ALTER TABLE order_items ADD COLUMN factory_payment_type VARCHAR(24) DEFAULT 'cod'")
    if "factory_payment_credit_days" not in cols:
        alter_stmts.append("ALTER TABLE order_items ADD COLUMN factory_payment_credit_days INTEGER")
    if "warehouse_in_date" not in cols:
        alter_stmts.append("ALTER TABLE order_items ADD COLUMN warehouse_in_date DATE")
    if "factory_payment_due_date" not in cols:
        alter_stmts.append("ALTER TABLE order_items ADD COLUMN factory_payment_due_date DATE")
    if "factory_deposit_paid" not in cols:
        alter_stmts.append("ALTER TABLE order_items ADD COLUMN factory_deposit_paid BOOLEAN NOT NULL DEFAULT FALSE")
    if "factory_deposit_date" not in cols:
        alter_stmts.append("ALTER TABLE order_items ADD COLUMN factory_deposit_date DATE")
    if "factory_deposit_amount" not in cols:
        alter_stmts.append("ALTER TABLE order_items ADD COLUMN factory_deposit_amount FLOAT")
    if "factory_invoice_amount" not in cols:
        alter_stmts.append("ALTER TABLE order_items ADD COLUMN factory_invoice_amount FLOAT")
    if "factory_payment_status" not in cols:
        alter_stmts.append("ALTER TABLE order_items ADD COLUMN factory_payment_status VARCHAR(24) DEFAULT 'unscheduled'")
    if "factory_payment_planned_date" not in cols:
        alter_stmts.append("ALTER TABLE order_items ADD COLUMN factory_payment_planned_date DATE")
    if "factory_payment_date" not in cols:
        alter_stmts.append("ALTER TABLE order_items ADD COLUMN factory_payment_date DATE")
    if "factory_payment_note" not in cols:
        alter_stmts.append("ALTER TABLE order_items ADD COLUMN factory_payment_note TEXT DEFAULT ''")
    if "factory_payment_archived" not in cols:
        alter_stmts.append("ALTER TABLE order_items ADD COLUMN factory_payment_archived BOOLEAN NOT NULL DEFAULT FALSE")
    for stmt in alter_stmts:
        db.execute(text(stmt))

    if "order_milestones" in inspector.get_table_names():
        ms_cols = {c["name"] for c in inspector.get_columns("order_milestones")}
        ms_alters = [
            ("is_manual_date", "ALTER TABLE order_milestones ADD COLUMN is_manual_date BOOLEAN NOT NULL DEFAULT FALSE"),
            ("holder_role", "ALTER TABLE order_milestones ADD COLUMN holder_role VARCHAR(32) DEFAULT ''"),
            ("holder_name", "ALTER TABLE order_milestones ADD COLUMN holder_name VARCHAR(64) DEFAULT ''"),
            ("submitted_at", "ALTER TABLE order_milestones ADD COLUMN submitted_at TIMESTAMP"),
            ("reject_count", "ALTER TABLE order_milestones ADD COLUMN reject_count INTEGER NOT NULL DEFAULT 0"),
            ("revision_count", "ALTER TABLE order_milestones ADD COLUMN revision_count INTEGER NOT NULL DEFAULT 0"),
            ("last_reject_reason", "ALTER TABLE order_milestones ADD COLUMN last_reject_reason TEXT DEFAULT ''"),
        ]
        for cname, stmt in ms_alters:
            if cname not in ms_cols:
                db.execute(text(stmt))
                alter_stmts.append(f"order_milestones.{cname}")

    if "audit_logs" in inspector.get_table_names():
        al_cols = {c["name"] for c in inspector.get_columns("audit_logs")}
        if "stage_key" not in al_cols:
            db.execute(text("ALTER TABLE audit_logs ADD COLUMN stage_key VARCHAR(48) DEFAULT ''"))
            alter_stmts.append("audit_logs.stage_key")

    if alter_stmts:
        db.commit()


def _migrate_v2_ten_stage_handoff(db: Session) -> None:
    """平滑迁移至 10 节点全角色接力模型：
    1. 将旧版「工艺单提供 + 工艺单发工厂」（或 artwork_confirm）合并为单一「工艺单(artwork)」节点；
    2. 清理模板和订单中冗余的「货款结算(payment)」节点；
    3. 补齐所有节点的 holder_role/holder_name 与订单的 initial_etd / factory_payment_type。
    """
    changed = False

    # 1. 迁移客户模板
    for tpl in db.query(CustomerTemplate).all():
        cfg = list(tpl.stages_config or [])
        keys = [st.get("key") for st in cfg]
        needs_tpl_mig = (
            "artwork_provide" in keys
            or "artwork_send_factory" in keys
            or "artwork_confirm" in keys
            or "payment" in keys
        )
        if needs_tpl_mig:
            new_cfg = []
            artwork_added = False
            for st in cfg:
                k = st.get("key")
                if k == "payment":
                    continue
                if k in ("artwork_provide", "artwork_send_factory", "artwork_confirm"):
                    if not artwork_added:
                        new_cfg.append({
                            "key": "artwork",
                            "name": "工艺单",
                            "enabled": bool(st.get("enabled", True)),
                            "anchor": st.get("anchor", "etd"),
                            "offset_days": int(st.get("offset_days", -40)),
                            "owner_role": "merchandiser",
                            "owner_default": "",
                            "sort_order": 2,
                        })
                        artwork_added = True
                    continue
                item = dict(st)
                if k == "pre_sample":
                    item["name"] = "产前样"
                elif k == "bulk_sample":
                    item["name"] = "大货样"
                new_cfg.append(item)
            for idx, item in enumerate(new_cfg, start=1):
                item["sort_order"] = idx
            tpl.stages_config = new_cfg
            changed = True

    # 2. 迁移订单节点与订单级字段
    orders = db.query(OrderItem).options(joinedload(OrderItem.milestones)).all()
    for order in orders:
        if order.etd and not order.initial_etd:
            order.initial_etd = order.etd
            changed = True
        if not order.factory_payment_type or (order.factory_payment_type == "cod" and order.payment_term and ("月结" in order.payment_term or "定金" in order.payment_term or "订金" in order.payment_term)):
            ptype, cdays = infer_payment_type_and_days(order.payment_term or "")
            order.factory_payment_type = ptype
            if cdays and not order.factory_payment_credit_days:
                order.factory_payment_credit_days = cdays
            changed = True

        ms_by_key = {m.stage_key: m for m in order.milestones}
        # 删除冗余 payment 节点
        if "payment" in ms_by_key:
            db.delete(ms_by_key["payment"])
            changed = True

        # 合并旧工艺单节点 -> artwork
        if "artwork" not in ms_by_key and (
            "artwork_provide" in ms_by_key or "artwork_send_factory" in ms_by_key or "artwork_confirm" in ms_by_key
        ):
            p_ms = ms_by_key.get("artwork_provide") or ms_by_key.get("artwork_confirm")
            s_ms = ms_by_key.get("artwork_send_factory")
            if s_ms and s_ms.status == "done":
                st = "done"
                actual_dt = s_ms.actual_date or (p_ms.actual_date if p_ms else None)
                sub_at = s_ms.updated_at
            elif p_ms and p_ms.status == "done":
                st = "in_review"
                actual_dt = None
                sub_at = p_ms.updated_at or datetime.utcnow()
            else:
                st = "pending"
                actual_dt = None
                sub_at = None
            new_aw = OrderMilestone(
                order_item_id=order.id,
                stage_key="artwork",
                stage_name="工艺单",
                sort_order=2,
                owner_role="merchandiser",
                owner_name=resolve_role_person_name(db, order, "merchandiser"),
                planned_date=(p_ms.planned_date if p_ms else (s_ms.planned_date if s_ms else None)),
                is_manual_date=bool(p_ms.is_manual_date) if p_ms else False,
                actual_date=actual_dt,
                submitted_at=sub_at,
                status=st,
                note=(s_ms.note if s_ms and s_ms.note else (p_ms.note if p_ms else "")),
                updated_by=(s_ms.updated_by if s_ms and s_ms.updated_by else (p_ms.updated_by if p_ms else "")),
                updated_at=(s_ms.updated_at if s_ms else (p_ms.updated_at if p_ms else datetime.utcnow())),
            )
            sync_milestone_holder(db, order, new_aw)
            db.add(new_aw)
            for old_k in ("artwork_provide", "artwork_send_factory", "artwork_confirm"):
                if old_k in ms_by_key:
                    db.delete(ms_by_key[old_k])
            changed = True

        # 补齐当前持球人
        for m in order.milestones:
            if m.stage_key in ("artwork_provide", "artwork_send_factory", "artwork_confirm", "payment"):
                continue
            expected_role = compute_initial_holder_role(m.stage_key, m.status)
            if m.holder_role != expected_role or (expected_role and not m.holder_name):
                sync_milestone_holder(db, order, m)
                changed = True

    if changed:
        db.flush()
        for o in db.query(OrderItem).filter(OrderItem.is_archived == False).all():
            refresh_order_alerts(db, o)
        db.commit()


@app.on_event("startup")
def on_startup():
    db = SessionLocal()
    try:
        _migrate_quality_path_columns(db)
        seed_initial_data(db)
        _migrate_finance_stage_ownership(db)
        _migrate_v2_ten_stage_handoff(db)
    finally:
        db.close()
    t = threading.Thread(target=_daily_report_scheduler, daemon=True)
    t.start()


# ======================== 品质与工艺单路径闭环校验规则 ========================
QUALITY_PATH_LABELS = {
    "pre_sample_path": "产前样路径",
    "lab_test_report_path": "第三方检测报告路径",
    "inspection_report_path": "验货报告路径",
}

STAGE_PATH_LABELS = {
    **QUALITY_PATH_LABELS,
    "artwork_path": "工艺单路径",
}


def _requires_lab_test_for_order(order: OrderItem) -> bool:
    """判断订单当前是否需要第三方检测（节点未标记 na 则视为需要）"""
    lab_ms = next((m for m in order.milestones if m.stage_key == "lab_test"), None)
    if lab_ms is not None:
        return lab_ms.status != "na"
    return bool(order.requires_lab_test)


def _required_path_fields_for_alert(alert: OrderAlert, order: OrderItem) -> list[str]:
    """返回关闭该警示前必须已填写的路径字段列表"""
    if alert.stage_key == "pre_sample":
        return ["pre_sample_path"]
    if alert.stage_key == "lab_test" or alert.alert_type == "qa_lab_test":
        return ["lab_test_report_path"] if _requires_lab_test_for_order(order) else []
    if alert.stage_key == "inspection" or alert.alert_type == "qc_failed":
        return ["inspection_report_path"]
    if alert.alert_type == "qa_special":
        req = ["pre_sample_path"]
        if _requires_lab_test_for_order(order):
            req.append("lab_test_report_path")
        return req
    return []


def _missing_path_labels(values: dict[str, Any], required_fields: list[str]) -> list[str]:
    missing = []
    for f in required_fields:
        if not str(values.get(f) or "").strip():
            missing.append(QUALITY_PATH_LABELS.get(f, f))
    return missing


# ======================== 序列化辅助 ========================
def _parse_iso_date(v: Any) -> Optional[date]:
    if not v:
        return None
    if isinstance(v, date) and not isinstance(v, datetime):
        return v
    try:
        return date.fromisoformat(str(v)[:10])
    except ValueError:
        return None


def _serialize_user(u: User, include_token: bool = False) -> dict:
    d = {
        "id": u.id,
        "username": u.username,
        "full_name": u.full_name,
        "role": u.role,
        "role_label": ROLE_LABELS.get(u.role, u.role),
        "department": u.department,
        "title": u.title,
        "employee_no": u.employee_no,
        "is_active": u.is_active,
        "editable_fields": list(ROLE_EDITABLE_FIELDS.get(u.role, set())),
    }
    if include_token:
        d["api_token"] = u.api_token
    return d


def _role_can_act(user: User, target_role: str) -> bool:
    """判断当前用户是否可以代表 target_role 执行接力动作"""
    if user.role == "admin":
        return True
    if user.role == target_role:
        return True
    if user.role == "supply_manager" and target_role in ("merchandiser", "sales"):
        return True
    return False


def _can_edit_milestone_planned_date(ms: OrderMilestone, user: User) -> bool:
    if ms.status in ("done", "na"):
        return False
    if user.role in ("admin", "supply_manager"):
        return True
    wf = get_stage_workflow(ms.stage_key)
    kind = wf["kind"]
    if kind == "handoff":
        return user.role in (wf["submitter_role"], wf["closer_role"])
    if kind == "qa_coop":
        return user.role == "qa"
    return user.role == wf["closer_role"]


def _get_milestone_available_actions(ms: OrderMilestone, order: OrderItem, user: User) -> list[dict]:
    """根据节点类型、当前状态与用户角色计算可执行按钮清单"""
    wf = get_stage_workflow(ms.stage_key)
    kind = wf["kind"]
    actions: list[dict] = []

    if ms.status == "done":
        closer = wf["closer_role"]
        if ms.stage_key == "artwork" and _role_can_act(user, "sales"):
            actions.append({
                "action": "revise_artwork",
                "label": "更新新版工艺单·重发工厂",
                "style": "warning",
                "requires_reason": False,
                "requires_path": "artwork_path",
            })
        if _role_can_act(user, closer):
            actions.append({
                "action": "reopen",
                "label": "重开更正",
                "style": "neutral",
                "requires_reason": True,
                "requires_path": None,
            })
        return actions

    if ms.status == "na":
        if _role_can_act(user, wf["closer_role"]):
            actions.append({
                "action": "reopen",
                "label": "重新启用此节点",
                "style": "neutral",
                "requires_reason": True,
                "requires_path": None,
            })
        return actions

    if kind == "handoff":
        submitter = wf["submitter_role"]
        closer = wf["closer_role"]
        if ms.status in ("pending", "rejected"):
            if _role_can_act(user, submitter):
                actions.append({
                    "action": "submit",
                    "label": wf["resubmit_label"] if ms.status == "rejected" else wf["submit_label"],
                    "style": "primary",
                    "requires_reason": False,
                    "requires_path": wf.get("submit_path_field"),
                })
        elif ms.status == "in_review":
            if _role_can_act(user, closer):
                actions.append({
                    "action": "approve",
                    "label": wf["close_label"],
                    "style": "success",
                    "requires_reason": False,
                    "requires_path": wf.get("close_path_field"),
                })
                actions.append({
                    "action": "reject",
                    "label": wf["reject_label"],
                    "style": "danger",
                    "requires_reason": True,
                    "requires_path": None,
                })
        return actions

    if kind == "qa_coop":
        partner = wf["partner_role"]
        closer = wf["closer_role"]  # qa
        if ms.status == "pending":
            if _role_can_act(user, closer):
                actions.append({
                    "action": "push",
                    "label": wf["push_label"],
                    "style": "primary",
                    "requires_reason": False,
                    "requires_path": None,
                })
                actions.append({
                    "action": "approve",
                    "label": wf["close_label"],
                    "style": "success",
                    "requires_reason": False,
                    "requires_path": wf.get("close_path_field"),
                })
                actions.append({
                    "action": "mark_na",
                    "label": "无需此项",
                    "style": "neutral",
                    "requires_reason": False,
                    "requires_path": None,
                })
        elif ms.status in ("waiting_partner", "rejected"):
            if _role_can_act(user, partner):
                actions.append({
                    "action": "submit",
                    "label": wf["resubmit_label"] if ms.status == "rejected" else wf["submit_label"],
                    "style": "primary",
                    "requires_reason": False,
                    "requires_path": None,
                })
            if _role_can_act(user, closer):
                actions.append({
                    "action": "approve",
                    "label": wf["close_label"],
                    "style": "success",
                    "requires_reason": False,
                    "requires_path": wf.get("close_path_field"),
                })
                actions.append({
                    "action": "mark_na",
                    "label": "无需此项",
                    "style": "neutral",
                    "requires_reason": False,
                    "requires_path": None,
                })
        elif ms.status == "in_review":
            if _role_can_act(user, closer):
                actions.append({
                    "action": "approve",
                    "label": wf["close_label"],
                    "style": "success",
                    "requires_reason": False,
                    "requires_path": wf.get("close_path_field"),
                })
                actions.append({
                    "action": "reject",
                    "label": wf["reject_label"],
                    "style": "danger",
                    "requires_reason": True,
                    "requires_path": None,
                })
        return actions

    # solo（物料齐套 / 大货上线 / 工厂完货）
    closer = wf["closer_role"]
    if _role_can_act(user, closer):
        actions.append({
            "action": "approve",
            "label": wf["close_label"],
            "style": "success",
            "requires_reason": False,
            "requires_path": None,
        })
        if ms.status != "issue":
            actions.append({
                "action": "mark_issue",
                "label": "标记异常",
                "style": "danger",
                "requires_reason": True,
                "requires_path": None,
            })
        actions.append({
            "action": "mark_na",
            "label": "无需此项",
            "style": "neutral",
            "requires_reason": False,
            "requires_path": None,
        })
    return actions


def _serialize_milestone(
    ms: OrderMilestone,
    user: User,
    order: Optional[OrderItem] = None,
) -> dict:
    tl = compute_milestone_traffic_light(ms, viewer_role=user.role)
    actions = _get_milestone_available_actions(ms, order, user) if order is not None else []
    can_edit_plan = _can_edit_milestone_planned_date(ms, user)
    holder_role = ms.holder_role or compute_initial_holder_role(ms.stage_key, ms.status)
    holder_name = ms.holder_name or (resolve_role_person_name(None, order, holder_role) if (order and holder_role) else "")
    is_my_turn = (ms.status not in ("done", "na")) and bool(holder_role) and (
        user.role == holder_role
    )
    return {
        "id": ms.id,
        "stage_key": ms.stage_key,
        "stage_name": ms.stage_name,
        "sort_order": ms.sort_order,
        "owner_role": ms.owner_role,
        "owner_name": ms.owner_name,
        "holder_role": holder_role,
        "holder_role_label": ROLE_SHORT_LABELS.get(holder_role, ""),
        "holder_name": holder_name,
        "is_my_turn": is_my_turn,
        "planned_date": ms.planned_date.isoformat() if ms.planned_date else None,
        "is_manual_date": bool(ms.is_manual_date),
        "actual_date": ms.actual_date.isoformat() if ms.actual_date else None,
        "submitted_at": ms.submitted_at.isoformat() if ms.submitted_at else None,
        "status": ms.status,
        "reject_count": int(ms.reject_count or 0),
        "revision_count": int(ms.revision_count or 0),
        "last_reject_reason": ms.last_reject_reason or "",
        "note": ms.note,
        "updated_by": ms.updated_by,
        "updated_at": ms.updated_at.isoformat() if ms.updated_at else None,
        "traffic_light": tl,
        "available_actions": actions,
        "can_edit_planned_date": can_edit_plan,
        "can_edit": bool(actions) or can_edit_plan,
    }


def _can_close_alert(alert: OrderAlert, user: Optional[User]) -> bool:
    """接力待办/退回/未填 ETD 警示不可手动绕过关闭（必须通过对应节点动作自动闭环）"""
    if user is None or alert.status != "open":
        return False
    if alert.alert_type in ("etd_missing", "artwork_send_pending", "handoff_pending", "milestone_rejected"):
        return False
    return (
        user.role in ("admin", "supply_manager")
        or user.full_name == alert.owner_name
        or user.role == alert.owner_role
    )


def _serialize_alert(a: OrderAlert, order: Optional[OrderItem] = None, user: Optional[User] = None) -> dict:
    target_order = order or a.order_item
    required_paths = _required_path_fields_for_alert(a, target_order) if target_order else []
    return {
        "id": a.id,
        "order_item_id": a.order_item_id,
        "alert_type": a.alert_type,
        "severity": a.severity,
        "title": a.title,
        "description": a.description,
        "stage_key": a.stage_key,
        "owner_role": a.owner_role,
        "owner_name": a.owner_name,
        "status": a.status,
        "close_note": a.close_note,
        "closed_by": a.closed_by,
        "closed_at": a.closed_at.isoformat() if a.closed_at else None,
        "created_at": a.created_at.isoformat() if a.created_at else None,
        "required_paths": required_paths,
        "can_close": _can_close_alert(a, user),
    }


def _serialize_staging(s: PendingStaging) -> dict:
    return {
        "id": s.id,
        "order_item_id": s.order_item_id,
        "source_type": s.source_type,
        "source_label": s.source_label,
        "submitted_by": s.submitted_by,
        "summary": s.summary,
        "merged_payload": s.merged_payload,
        "diff_fields": s.diff_fields,
        "status": s.status,
        "reviewed_by": s.reviewed_by,
        "reviewed_at": s.reviewed_at.isoformat() if s.reviewed_at else None,
        "review_note": s.review_note,
        "created_at": s.created_at.isoformat() if s.created_at else None,
    }


# 主看板闭环核心 10 节点（到财务确认「出运交单」为止，全部完成且无开放警示/预录即视为全部闭环可归档）
BOARD_CLOSURE_STAGE_KEYS = {
    "contract_sign",
    "artwork",
    "pre_sample",
    "lab_test",
    "material_ready",
    "production_start",
    "bulk_sample",
    "goods_ready",
    "inspection",
    "shipping_docs",
}


def _get_closure_milestones(order: OrderItem) -> list[OrderMilestone]:
    # 大货样未由品质主动推送(pending)时不阻塞归档；一旦推送则必须闭环
    core = [
        m
        for m in order.milestones
        if m.stage_key in BOARD_CLOSURE_STAGE_KEYS
        and m.status != "na"
        and not (m.stage_key == "bulk_sample" and m.status == "pending")
    ]
    return core if core else [m for m in order.milestones if m.status != "na"]


def _serialize_order(order: OrderItem, user: User, db: Session, include_logs: bool = False) -> dict:
    show_unit, show_total = can_view_price(user, db)
    base_dt = get_base_delivery_date(order)
    today = date.today()
    days_to_base = (base_dt - today).days if base_dt else None

    all_open_alerts = [a for a in order.alerts if a.status == "open"]
    all_pending_stagings = [s for s in order.stagings if s.status == "pending"]

    # 按岗位边界过滤可见节点、警示与预录（业务已在上层按分司隔离，可见本分司全节点）
    visible_milestones = [m for m in order.milestones if is_milestone_visible_for_user(user, m.stage_key)]
    open_alerts = [a for a in all_open_alerts if is_alert_visible_for_user(user, a)]
    red_alerts = [a for a in open_alerts if a.severity == "red"]
    yellow_alerts = [a for a in open_alerts if a.severity == "yellow"]
    pending_stagings = [] if user.role in ("qa", "finance") else all_pending_stagings

    # 自动计算紧迫分组（用于 monday.com 分组折叠看板）
    if order.is_archived:
        urgency_group = "archived"
    elif red_alerts or pending_stagings or (days_to_base is not None and days_to_base <= 15):
        urgency_group = "urgent"
    elif yellow_alerts or (days_to_base is not None and days_to_base <= 30):
        urgency_group = "upcoming"
    else:
        urgency_group = "normal"

    total_ms = _get_closure_milestones(order)
    done_ms = [m for m in total_ms if m.status == "done"]
    role_active_ms = [m for m in visible_milestones if m.status != "na"]
    role_done_ms = [m for m in role_active_ms if m.status == "done"]
    progress_pct = int(round((len(role_done_ms) / len(role_active_ms)) * 100)) if role_active_ms else 0
    # 仅当主流程启用节点全部完成（含财务确认出运交单）、已填写进仓付款、无未关闭警示、无待确认预录行时才视为全部闭环，允许归档
    payment_filled = (order.factory_payment_status or "unscheduled") in ("planned", "paid")
    can_archive = (
        not order.is_archived
        and len(total_ms) > 0
        and len(done_ms) == len(total_ms)
        and payment_filled
        and len(all_open_alerts) == 0
        and len(all_pending_stagings) == 0
    )

    is_qa = user.role == "qa"
    is_finance = user.role == "finance"
    serialized_ms = [_serialize_milestone(m, user, order) for m in visible_milestones]
    my_todo_stages = [m["stage_key"] for m in serialized_ms if m["is_my_turn"]]
    extra_todo = 0
    if user.role == "sales" and not order.etd:
        extra_todo += 1
    if user.role == "merchandiser":
        if any(a.alert_type == "etd_changed_review" for a in all_open_alerts):
            extra_todo += 1
        if len(all_pending_stagings) > 0:
            extra_todo += 1
    my_todo_count = len(my_todo_stages) + extra_todo

    fp_type = order.factory_payment_type or "cod"
    schedule_rule_hint = ""
    if fp_type in ("monthly", "deposit_balance") and order.warehouse_in_date and order.factory_payment_credit_days:
        _, _, schedule_rule_hint = calculate_monthly_schedule(order.warehouse_in_date, order.factory_payment_credit_days)

    data: dict[str, Any] = {
        "id": order.id,
        "department": order.department,
        "customer_name": order.customer_name,
        "supplier_id": order.supplier_id,
        "supplier_name": order.supplier_name,
        "factory_code": order.factory_code,
        "contract_no": order.contract_no,
        "po_contract_no": order.po_contract_no,
        "customer_po": order.customer_po,
        "merchandiser_name": order.merchandiser_name,
        "sales_owner": order.sales_owner,
        "order_date": order.order_date.isoformat() if order.order_date else None,
        "product_code": order.product_code,
        "line_no": order.line_no or 1,
        "customer_sku": order.customer_sku,
        "product_name": order.product_name,
        "spec_text": order.spec_text,
        "image_url": order.image_url,
        "packaging": order.packaging,
        "inner_box": order.inner_box,
        "pcs_per_ctn": order.pcs_per_ctn,
        "order_qty": order.order_qty,
        "cartons": order.cartons,
        "unit_gw": order.unit_gw,
        "total_gw": order.total_gw,
        "unit_cbm": order.unit_cbm,
        "total_cbm": order.total_cbm,
        "shipping_sample_qty": order.shipping_sample_qty,
        "currency": order.currency,
        "payment_term": "" if is_qa else order.payment_term,
        "port_of_loading": order.port_of_loading,
        "remarks": order.remarks,
        "etd": order.etd.isoformat() if order.etd else None,
        "initial_etd": order.initial_etd.isoformat() if order.initial_etd else None,
        "etd_change_count": int(order.etd_change_count or 0),
        "sales_delivery_date": order.sales_delivery_date.isoformat() if order.sales_delivery_date else None,
        "factory_delivery_date": order.factory_delivery_date.isoformat() if order.factory_delivery_date else None,
        "artwork_plan_date": order.artwork_plan_date.isoformat() if order.artwork_plan_date else None,
        "artwork_path": "" if (is_qa or is_finance) else (order.artwork_path or ""),
        "base_delivery_date": base_dt.isoformat() if base_dt else None,
        "base_date_source": "ETD" if order.etd else "工厂交期",
        "days_to_base": days_to_base,
        "pre_contract_audit_result": "" if is_finance else order.pre_contract_audit_result,
        "pre_sample_path": "" if is_finance else (order.pre_sample_path or ""),
        "requires_lab_test": False if is_finance else order.requires_lab_test,
        "lab_test_items": "" if is_finance else order.lab_test_items,
        "lab_test_result": "" if is_finance else order.lab_test_result,
        "lab_test_report_path": "" if is_finance else (order.lab_test_report_path or ""),
        "is_special_concession": False if is_finance else order.is_special_concession,
        "inspection_status": "pending" if is_finance else order.inspection_status,
        "inspection_report_path": "" if is_finance else (order.inspection_report_path or ""),
        "qc_notes": "" if is_finance else order.qc_notes,
        "shipment_no": "" if is_qa else order.shipment_no,
        "payment_date": None if is_qa else (order.payment_date.isoformat() if order.payment_date else None),
        "invoice_status": "" if is_qa else order.invoice_status,
        "factory_payment_type": "cod" if is_qa else fp_type,
        "factory_payment_type_label": "" if is_qa else FACTORY_PAYMENT_TYPE_LABELS.get(fp_type, "带款提货"),
        "factory_payment_credit_days": None if is_qa else order.factory_payment_credit_days,
        "warehouse_in_date": None if is_qa else (order.warehouse_in_date.isoformat() if order.warehouse_in_date else None),
        "factory_payment_due_date": None if is_qa else (order.factory_payment_due_date.isoformat() if order.factory_payment_due_date else None),
        "factory_deposit_paid": False if is_qa else bool(order.factory_deposit_paid),
        "factory_deposit_date": None if is_qa else (order.factory_deposit_date.isoformat() if order.factory_deposit_date else None),
        "factory_deposit_amount": None if (is_qa or not show_total) else order.factory_deposit_amount,
        "factory_invoice_amount": None if (is_qa or not show_total) else order.factory_invoice_amount,
        "factory_payment_status": "unscheduled" if is_qa else (order.factory_payment_status or "unscheduled"),
        "factory_payment_planned_date": (
            None
            if is_qa
            else (order.factory_payment_planned_date.isoformat() if order.factory_payment_planned_date else None)
        ),
        "factory_payment_date": (
            None if is_qa else (order.factory_payment_date.isoformat() if order.factory_payment_date else None)
        ),
        "factory_payment_note": "" if is_qa else (order.factory_payment_note or ""),
        "factory_payment_archived": False if is_qa else bool(order.factory_payment_archived),
        "schedule_rule_hint": "" if is_qa else schedule_rule_hint,
        "factory_payment_light": (
            {"light": "gray", "label": "—", "sub_label": "", "days_diff": None}
            if is_qa
            else compute_factory_payment_light(order, today)
        ),
        "can_edit_factory_payment": False if is_qa else can_edit_field(user, "factory_payment_status"),
        "is_archived": order.is_archived,
        "archived_at": order.archived_at.isoformat() if order.archived_at else None,
        "can_archive": can_archive,
        "urgency_group": urgency_group,
        "progress_pct": progress_pct,
        "my_todo_count": my_todo_count,
        "my_todo_stages": my_todo_stages,
        "price_visible": show_unit or show_total,
        "unit_price": order.unit_price if show_unit else None,
        "total_amount": order.total_amount if show_total else None,
        "milestones": serialized_ms,
        "open_alerts": [_serialize_alert(a, order, user) for a in open_alerts],
        "all_alerts": (
            [_serialize_alert(a, order, user) for a in order.alerts if is_alert_visible_for_user(user, a)]
            if include_logs
            else None
        ),
        "pending_stagings": [_serialize_staging(s) for s in pending_stagings],
        "red_count": len(red_alerts),
        "yellow_count": len(yellow_alerts),
    }

    if include_logs:
        qa_hidden_fields = {
            "采购单价",
            "采购总价",
            "付款方式",
            "付款方式类型",
            "月结账期天数",
            "进仓日期",
            "账期到期日",
            "定金已付",
            "定金实付日",
            "定金金额",
            "开票金额",
            "发票状态",
            "进仓付款状态",
            "工厂付款状态",
            "计划付款日期",
            "实际付款日期",
            "工厂付款备注",
            "付款归档状态",
            "合同回签",
            "出运交单",
            "货款结算",
        }
        fin_hidden_fields = {
            "产前样",
            "产前样确认",
            "第三方检测",
            "大货样",
            "大货样确认",
            "验货报告",
            "产前样路径",
            "第三方检测报告路径",
            "验货报告路径",
            "工艺单",
            "工艺单提供",
            "工艺单发工厂",
            "工艺单路径",
            "特采标记",
            "下合同前审核",
        }
        filtered_logs = []
        for log in order.audit_logs[:120]:
            if is_qa and log.field_name in qa_hidden_fields:
                continue
            if is_finance and log.field_name in fin_hidden_fields:
                continue
            filtered_logs.append(
                {
                    "id": log.id,
                    "stage_key": log.stage_key or "",
                    "actor_name": log.actor_name,
                    "actor_role": log.actor_role,
                    "source": log.source,
                    "action": log.action,
                    "field_name": log.field_name,
                    "old_value": log.old_value,
                    "new_value": log.new_value,
                    "detail": log.detail,
                    "created_at": log.created_at.isoformat() if log.created_at else None,
                }
            )
        data["audit_logs"] = filtered_logs
    return data


# ======================== 1. 认证与个人中心 ========================
class LoginReq(BaseModel):
    username: str
    password: str


class ChangePasswordReq(BaseModel):
    old_password: str
    new_password: str


@app.get("/api/health")
def health():
    return {"status": "ok", "app": settings.APP_NAME}


@app.post("/api/auth/login")
def login(body: LoginReq, db: Session = Depends(get_db)):
    user = db.query(User).filter(User.username == body.username.strip()).first()
    if not user or not user.is_active or not verify_password(body.password, user.password_hash):
        raise HTTPException(status_code=401, detail="账号或密码错误")
    token = create_access_token(user)
    return {"access_token": token, "user": _serialize_user(user, include_token=True)}


@app.get("/api/auth/me")
def me(user: User = Depends(get_current_user)):
    return {"user": _serialize_user(user, include_token=True)}


@app.post("/api/auth/change-password")
def change_password(body: ChangePasswordReq, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    if not verify_password(body.old_password, user.password_hash):
        raise HTTPException(status_code=400, detail="原密码不正确")
    if len(body.new_password) < 6:
        raise HTTPException(status_code=400, detail="新密码至少 6 位")
    user.password_hash = hash_password(body.new_password)
    db.commit()
    return {"ok": True}


@app.post("/api/auth/regenerate-token")
def regenerate_token(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    user.api_token = generate_api_token()
    db.commit()
    return {"api_token": user.api_token}


# ======================== 2. 订单看板 & 多维检索 ========================
@app.get("/api/orders")
def list_orders(
    q: str = Query(default="", description="多维搜索：合同号/采购单号/客户PO/客户货号/产品编号/供应商/客户/出运号"),
    department: str = Query(default=""),
    customer: str = Query(default=""),
    supplier: str = Query(default=""),
    severity: str = Query(default=""),  # red / yellow / staging / special
    archived: bool = Query(default=False),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    sync_handoff_alerts(db)
    query = (
        db.query(OrderItem)
        .options(
            joinedload(OrderItem.milestones),
            joinedload(OrderItem.alerts),
            joinedload(OrderItem.stagings),
        )
        .filter(OrderItem.is_archived == archived)
    )

    # 强制行级权限隔离：业务仅看本分司
    if user.role == "sales":
        query = query.filter(OrderItem.department == user.department)
    elif department and department != "ALL":
        query = query.filter(OrderItem.department == department)

    if customer:
        query = query.filter(OrderItem.customer_name.ilike(f"%{customer}%"))
    if supplier:
        query = query.filter(
            or_(
                OrderItem.supplier_name.ilike(f"%{supplier}%"),
                OrderItem.factory_code.ilike(f"%{supplier}%"),
            )
        )
    if q.strip():
        like = f"%{q.strip()}%"
        query = query.filter(
            or_(
                OrderItem.contract_no.ilike(like),
                OrderItem.po_contract_no.ilike(like),
                OrderItem.customer_po.ilike(like),
                OrderItem.customer_sku.ilike(like),
                OrderItem.product_code.ilike(like),
                OrderItem.product_name.ilike(like),
                OrderItem.supplier_name.ilike(like),
                OrderItem.factory_code.ilike(like),
                OrderItem.customer_name.ilike(like),
                OrderItem.shipment_no.ilike(like),
            )
        )

    orders = query.all()
    # 按基准交期升序排列（周会要求：急单置顶）
    orders.sort(key=lambda o: (get_base_delivery_date(o) or date(2099, 12, 31), o.id))

    all_items = [_serialize_order(o, user, db) for o in orders]

    # 顶部 4 张 KPI 卡按当前可见范围（分司/搜索）固化汇总，不随点击红灯/特采/预录筛选卡片而变动
    kpis = {
        "total_active": len(all_items),
        "red_orders": sum(1 for it in all_items if it["red_count"] > 0),
        "open_red_alerts": sum(it["red_count"] for it in all_items),
        "special_concession": sum(1 for it in all_items if it["is_special_concession"]),
        "pending_stagings": sum(len(it["pending_stagings"]) for it in all_items),
        "unsigned_contracts": sum(
            1
            for it in all_items
            if any(a["alert_type"] == "contract_unsigned" for a in it["open_alerts"])
        ),
    }

    items = all_items
    if severity == "red":
        items = [it for it in all_items if it["red_count"] > 0]
    elif severity == "yellow":
        items = [it for it in all_items if it["yellow_count"] > 0]
    elif severity == "staging":
        items = [it for it in all_items if len(it["pending_stagings"]) > 0]
    elif severity == "special":
        items = [it for it in all_items if it["is_special_concession"]]

    return {"kpis": kpis, "items": items}


@app.get("/api/orders/{order_id}")
def get_order_detail(order_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    sync_handoff_alerts(db)
    order = (
        db.query(OrderItem)
        .options(
            joinedload(OrderItem.milestones),
            joinedload(OrderItem.alerts),
            joinedload(OrderItem.stagings),
            joinedload(OrderItem.audit_logs),
        )
        .filter(OrderItem.id == order_id)
        .first()
    )
    if not order:
        raise HTTPException(status_code=404, detail="订单不存在")
    if not can_access_department(user, order.department):
        raise HTTPException(status_code=403, detail="无权查看其他分司订单")
    return _serialize_order(order, user, db, include_logs=True)


@app.patch("/api/orders/{order_id}")
def update_order(order_id: int, patch: dict[str, Any], user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    order = db.query(OrderItem).filter(OrderItem.id == order_id).first()
    if not order:
        raise HTTPException(status_code=404, detail="订单不存在")
    if not can_access_department(user, order.department):
        raise HTTPException(status_code=403, detail="无权修改其他分司订单")

    patch = dict(patch)
    etd_change_reason = str(patch.pop("etd_change_reason", "") or "").strip()

    # 预先做字段级权限校验与品质路径闭环硬校验，避免部分落库
    for field in patch.keys():
        if not hasattr(order, field) or field in ("id", "created_at"):
            continue
        if not can_edit_field(user, field):
            raise HTTPException(
                status_code=403,
                detail=f"角色「{ROLE_LABELS.get(user.role)}」无权修改字段「{FIELD_LABELS.get(field, field)}」",
            )

    # 已有 ETD 二次修改时强制填写变更原因（首次补填 ETD 无需原因）
    if "etd" in patch:
        incoming_etd = _parse_iso_date(patch.get("etd"))
        if order.etd is not None and incoming_etd != order.etd and not etd_change_reason:
            raise HTTPException(
                status_code=400,
                detail="修改已有外销 ETD 时必须填写「变更原因」（如：客户要求提前/船期推迟）",
            )

    effective_paths = {
        "pre_sample_path": (
            str(patch["pre_sample_path"]).strip()
            if "pre_sample_path" in patch and patch["pre_sample_path"] is not None
            else (order.pre_sample_path or "")
        ),
        "lab_test_report_path": (
            str(patch["lab_test_report_path"]).strip()
            if "lab_test_report_path" in patch and patch["lab_test_report_path"] is not None
            else (order.lab_test_report_path or "")
        ),
        "inspection_report_path": (
            str(patch["inspection_report_path"]).strip()
            if "inspection_report_path" in patch and patch["inspection_report_path"] is not None
            else (order.inspection_report_path or "")
        ),
    }

    target_inspection_status = patch.get("inspection_status", order.inspection_status)
    if target_inspection_status == "passed" and not effective_paths["inspection_report_path"]:
        raise HTTPException(status_code=400, detail="验货结论标为「验货合格」闭环前，必须先填写「验货报告路径」")

    target_lab_result = patch.get("lab_test_result", order.lab_test_result)
    if target_lab_result == "通过" and not effective_paths["lab_test_report_path"]:
        raise HTTPException(status_code=400, detail="第三方检测标为「通过」闭环前，必须先填写「第三方检测报告路径」")

    if patch.get("is_special_concession") is False and order.is_special_concession:
        has_open_special = any(a.status == "open" and a.alert_type == "qa_special" for a in order.alerts)
        if has_open_special:
            raise HTTPException(
                status_code=400,
                detail="存在未闭环的特采警示，请在「风险警示与责任人关闭闭环」中补齐路径并关闭特采警示",
            )
        req_special = ["pre_sample_path"] + (["lab_test_report_path"] if _requires_lab_test_for_order(order) else [])
        missing = _missing_path_labels(effective_paths, req_special)
        if missing:
            raise HTTPException(
                status_code=400,
                detail=f"取消特采闭环前必须先填写：{'、'.join(missing)}",
            )

    # 跟单工厂付款台账（带款提货 / 月结自动推算排款日 / 定金+尾款 / 付完归档）
    FP_KEYS = (
        "factory_payment_type",
        "factory_payment_credit_days",
        "warehouse_in_date",
        "factory_payment_due_date",
        "factory_deposit_paid",
        "factory_deposit_date",
        "factory_deposit_amount",
        "factory_invoice_amount",
        "factory_payment_status",
        "factory_payment_planned_date",
        "factory_payment_date",
        "factory_payment_note",
        "factory_payment_archived",
    )
    if any(k in patch for k in FP_KEYS):
        incoming_fp_type = patch.get("factory_payment_type")
        if incoming_fp_type is not None and incoming_fp_type not in FACTORY_PAYMENT_TYPE_LABELS:
            raise HTTPException(status_code=400, detail="无效的付款类型（仅支持带款提货/月结/定金+尾款）")
        effective_fp_type = incoming_fp_type or (order.factory_payment_type or "cod")

        incoming_fp_status = patch.get("factory_payment_status")
        if incoming_fp_status is not None and incoming_fp_status not in FACTORY_PAYMENT_STATUS_LABELS:
            raise HTTPException(status_code=400, detail="无效的工厂付款状态（仅支持待排期/计划付款/已付款）")

        effective_credit_days = (
            (int(patch["factory_payment_credit_days"]) if str(patch["factory_payment_credit_days"] or "").strip() != "" else None)
            if "factory_payment_credit_days" in patch
            else order.factory_payment_credit_days
        )
        if effective_fp_type == "monthly" and not effective_credit_days:
            effective_credit_days = 30
            patch["factory_payment_credit_days"] = 30
        elif effective_fp_type == "cod":
            effective_credit_days = None
            if "factory_payment_type" in patch:
                patch["factory_payment_credit_days"] = None

        effective_wh_date = (
            _parse_iso_date(patch["warehouse_in_date"])
            if "warehouse_in_date" in patch
            else order.warehouse_in_date
        )

        # 月结自动排款计算：进仓日 + 账期天数 -> 上半月到期当月月底付，下半月到期下月15日付
        if (
            effective_fp_type in ("monthly", "deposit_balance")
            and effective_credit_days
            and effective_wh_date
            and any(k in patch for k in ("warehouse_in_date", "factory_payment_credit_days", "factory_payment_type"))
        ):
            calc_due, calc_planned, _ = calculate_monthly_schedule(effective_wh_date, effective_credit_days)
            patch["factory_payment_due_date"] = calc_due.isoformat()
            # 仅当用户未手改计划付款日时，自动填入公式推算的排款日
            user_override_planned = (
                "factory_payment_planned_date" in patch
                and _parse_iso_date(patch["factory_payment_planned_date"]) is not None
                and _parse_iso_date(patch["factory_payment_planned_date"]) != order.factory_payment_planned_date
            )
            if not user_override_planned:
                patch["factory_payment_planned_date"] = calc_planned.isoformat()
            if (incoming_fp_status or order.factory_payment_status or "unscheduled") == "unscheduled":
                patch["factory_payment_status"] = "planned"
                incoming_fp_status = "planned"

        # 定金确认：标记定金已付时强制记录系统当天日期
        if patch.get("factory_deposit_paid") is True and not order.factory_deposit_paid:
            patch["factory_deposit_date"] = date.today().isoformat()
        elif patch.get("factory_deposit_paid") is False:
            patch["factory_deposit_date"] = None

        effective_fp_status = incoming_fp_status or (order.factory_payment_status or "unscheduled")
        incoming_planned = (
            _parse_iso_date(patch["factory_payment_planned_date"])
            if "factory_payment_planned_date" in patch
            else order.factory_payment_planned_date
        )

        if incoming_fp_status is None and incoming_planned and effective_fp_status == "unscheduled":
            effective_fp_status = "planned"
            patch["factory_payment_status"] = "planned"

        if effective_fp_status == "planned" and not incoming_planned:
            raise HTTPException(status_code=400, detail="标记为「计划付款」时，必须选择计划付款日期（月结可填进仓日自动推算）")

        # 严格规则：完成付款时间必须以点按钮时的系统日期为准，不允许手工倒填
        if effective_fp_status == "paid":
            if order.factory_payment_status != "paid" or not order.factory_payment_date:
                patch["factory_payment_date"] = date.today().isoformat()
            else:
                patch.pop("factory_payment_date", None)
        if effective_fp_status == "unscheduled":
            if "factory_payment_planned_date" not in patch:
                patch["factory_payment_planned_date"] = None
            patch["factory_payment_date"] = None
            patch["factory_payment_archived"] = False

        if patch.get("factory_payment_archived") is True and effective_fp_status != "paid":
            raise HTTPException(status_code=400, detail="仅「已付款」的供应商付款记录才允许归档")

    INT_FIELDS = {"order_qty", "pcs_per_ctn", "shipping_sample_qty", "factory_payment_credit_days"}
    FLOAT_FIELDS = {
        "cartons", "unit_gw", "total_gw", "unit_cbm", "total_cbm",
        "unit_price", "total_amount", "factory_deposit_amount", "factory_invoice_amount",
    }

    delivery_changed = False
    packing_changed = False
    old_etd = order.etd
    old_factory_date = order.factory_delivery_date
    for field, val in patch.items():
        if not hasattr(order, field) or field in ("id", "created_at"):
            continue
        old_raw = getattr(order, field)
        if field in STAGE_PATH_LABELS:
            new_parsed = str(val).strip() if val is not None else ""
        elif field in DATE_FIELDS:
            new_parsed = _parse_iso_date(val)
        elif field in INT_FIELDS:
            if val is None or str(val).strip() == "":
                new_parsed = None
            else:
                try:
                    new_parsed = int(round(float(val)))
                except (ValueError, TypeError):
                    raise HTTPException(status_code=400, detail=f"字段「{FIELD_LABELS.get(field, field)}」必须为有效数字")
        elif field in FLOAT_FIELDS:
            if val is None or str(val).strip() == "":
                new_parsed = None
            else:
                try:
                    new_parsed = float(val)
                except (ValueError, TypeError):
                    raise HTTPException(status_code=400, detail=f"字段「{FIELD_LABELS.get(field, field)}」必须为有效数字")
        else:
            new_parsed = val
        if str(old_raw if old_raw is not None else "") != str(new_parsed if new_parsed is not None else ""):
            setattr(order, field, new_parsed)
            if field in ("etd", "factory_delivery_date"):
                delivery_changed = True
                if field == "etd":
                    if old_raw is None and new_parsed is not None and order.initial_etd is None:
                        order.initial_etd = new_parsed
                    elif old_raw is not None and new_parsed != old_raw:
                        order.etd_change_count = int(order.etd_change_count or 0) + 1
            if field in ("cartons", "total_gw", "total_cbm"):
                packing_changed = True
            # 若品质填入了合格验货报告路径，同步把 inspection 节点标记为完成
            if field == "inspection_status":
                ms_ins = next((m for m in order.milestones if m.stage_key == "inspection"), None)
                if ms_ins:
                    if new_parsed == "passed":
                        ms_ins.status = "done"
                        ms_ins.actual_date = date.today()
                        ms_ins.updated_by = user.full_name
                        sync_milestone_holder(db, order, ms_ins)
                    elif new_parsed == "failed":
                        ms_ins.status = "rejected"
                        ms_ins.reject_count = int(ms_ins.reject_count or 0) + 1
                        ms_ins.last_reject_reason = order.qc_notes or "验货不合格"
                        ms_ins.note = "验货不合格"
                        ms_ins.updated_by = user.full_name
                        sync_milestone_holder(db, order, ms_ins)

            old_display = (
                FACTORY_PAYMENT_STATUS_LABELS.get(str(old_raw), str(old_raw))
                if field == "factory_payment_status"
                else (
                    FACTORY_PAYMENT_TYPE_LABELS.get(str(old_raw), str(old_raw))
                    if field == "factory_payment_type"
                    else str(old_raw if old_raw is not None else "")
                )
            )
            new_display = (
                FACTORY_PAYMENT_STATUS_LABELS.get(str(new_parsed), str(new_parsed))
                if field == "factory_payment_status"
                else (
                    FACTORY_PAYMENT_TYPE_LABELS.get(str(new_parsed), str(new_parsed))
                    if field == "factory_payment_type"
                    else str(new_parsed if new_parsed is not None else "")
                )
            )
            detail_msg = f"{user.full_name} 修改了 {FIELD_LABELS.get(field, field)}"
            if field == "etd" and etd_change_reason:
                detail_msg = f"变更原因：{etd_change_reason}"
            db.add(
                AuditLog(
                    order_item_id=order.id,
                    stage_key="etd" if field == "etd" else "",
                    actor_name=user.full_name,
                    actor_role=user.role,
                    source="web",
                    action="修改订单字段",
                    field_name=FIELD_LABELS.get(field, field),
                    old_value=old_display,
                    new_value=new_display,
                    detail=detail_msg,
                )
            )

    if delivery_changed:
        handle_delivery_date_change(db, order, old_etd, old_factory_date, user.full_name, reason=etd_change_reason)
    if packing_changed:
        # 整单装柜（仅关联 1 条拼柜记录）时同步更新该拼柜的箱毛体分配，避免与实测数据脱节
        links = db.query(ShipmentOrderLink).filter(ShipmentOrderLink.order_item_id == order.id).all()
        if len(links) == 1:
            links[0].allocated_cartons = order.cartons
            links[0].allocated_cbm = order.total_cbm
            links[0].allocated_gw = order.total_gw
    refresh_order_alerts(db, order)
    db.commit()
    db.refresh(order)
    return _serialize_order(order, user, db, include_logs=True)


class MilestonePatchReq(BaseModel):
    action: Optional[str] = None                  # push / submit / approve / reject / revise_artwork / mark_na / mark_issue / reopen / update_plan
    status: Optional[str] = None                  # 兼容旧调用，优先由 action 驱动状态机
    planned_date: Optional[str] = None            # 计划时间可手工修改（自动手调锁定）
    is_manual_date: Optional[bool] = None         # 可显式锁定或解除手调锁定
    owner_name: Optional[str] = None
    note: Optional[str] = None
    reason: Optional[str] = None                  # 退回 / 重开 / 已发厂改工艺单 / 逾期改期原因
    artwork_path: Optional[str] = None            # 工艺单内部路径
    pre_sample_path: Optional[str] = None         # 产前样路径
    lab_test_report_path: Optional[str] = None    # 第三方检测报告路径
    inspection_report_path: Optional[str] = None  # 验货报告路径


class RecalculateMilestonesReq(BaseModel):
    include_manual: bool = True
    note: str = ""


@app.get("/api/orders/{order_id}/milestones/{stage_key}/logs")
def get_milestone_logs(
    order_id: int,
    stage_key: str,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """获取单个节点的专属流转留痕（双处留痕：节点弹窗内 + 订单抽屉全局）"""
    order = db.query(OrderItem).filter(OrderItem.id == order_id).first()
    if not order:
        raise HTTPException(status_code=404, detail="订单不存在")
    if not can_access_department(user, order.department):
        raise HTTPException(status_code=403, detail="无权查看其他分司订单")
    if not is_milestone_visible_for_user(user, stage_key):
        raise HTTPException(status_code=403, detail="当前岗位无权查看此节点留痕")
    ms = next((m for m in order.milestones if m.stage_key == stage_key), None)
    stage_name = ms.stage_name if ms else ""
    logs = (
        db.query(AuditLog)
        .filter(
            AuditLog.order_item_id == order_id,
            or_(
                AuditLog.stage_key == stage_key,
                AuditLog.field_name == stage_name,
            ),
        )
        .order_by(AuditLog.created_at.desc())
        .limit(40)
        .all()
    )
    return {
        "stage_key": stage_key,
        "stage_name": stage_name,
        "items": [
            {
                "id": log.id,
                "stage_key": log.stage_key or stage_key,
                "actor_name": log.actor_name,
                "actor_role": log.actor_role,
                "source": log.source,
                "action": log.action,
                "field_name": log.field_name,
                "old_value": log.old_value,
                "new_value": log.new_value,
                "detail": log.detail,
                "created_at": log.created_at.isoformat() if log.created_at else None,
            }
            for log in logs
        ],
    }


@app.patch("/api/orders/{order_id}/milestones/{stage_key}")
def update_milestone(
    order_id: int,
    stage_key: str,
    body: MilestonePatchReq,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    order = (
        db.query(OrderItem)
        .options(
            joinedload(OrderItem.milestones),
            joinedload(OrderItem.alerts),
            joinedload(OrderItem.stagings),
            joinedload(OrderItem.audit_logs),
        )
        .filter(OrderItem.id == order_id)
        .first()
    )
    if not order:
        raise HTTPException(status_code=404, detail="订单不存在")
    if not can_access_department(user, order.department):
        raise HTTPException(status_code=403, detail="无权操作其他分司订单")

    ms = next((m for m in order.milestones if m.stage_key == stage_key), None)
    if not ms:
        raise HTTPException(status_code=404, detail="节点不存在")

    wf = get_stage_workflow(stage_key)
    reason_text = (body.reason or "").strip()
    note_text = (body.note or "").strip() if body.note is not None else None
    effective_reason = reason_text or (note_text or "")

    # 兼容未显式传 action 仅传 status 的调用
    action = (body.action or "").strip()
    if not action and body.status:
        if body.status == "done":
            action = "approve"
        elif body.status == "na":
            action = "mark_na"
        elif body.status == "issue":
            action = "mark_issue"
        elif body.status == "pending" and ms.status in ("done", "na"):
            action = "reopen"

    available = _get_milestone_available_actions(ms, order, user)
    available_map = {a["action"]: a for a in available}
    can_edit_plan = _can_edit_milestone_planned_date(ms, user)

    if action and action != "update_plan":
        if action not in available_map:
            raise HTTPException(
                status_code=403,
                detail=f"当前角色「{ROLE_LABELS.get(user.role)}」在节点「{ms.stage_name}」当前状态下无权执行此操作",
            )
    elif not can_edit_plan and not available:
        raise HTTPException(status_code=403, detail=f"当前角色无权更新「{ms.stage_name}」节点")

    # 路径字段提前校验
    path_inputs = {
        "artwork_path": body.artwork_path,
        "pre_sample_path": body.pre_sample_path,
        "lab_test_report_path": body.lab_test_report_path,
        "inspection_report_path": body.inspection_report_path,
    }
    if action in available_map:
        act_meta = available_map[action]
        req_path = act_meta.get("requires_path")
        if req_path:
            incoming_p = path_inputs.get(req_path)
            eff_p = (
                incoming_p.strip()
                if incoming_p is not None
                else (getattr(order, req_path) or "").strip()
            )
            if not eff_p:
                raise HTTPException(
                    status_code=400,
                    detail=f"执行「{act_meta['label']}」前，必须先填写「{STAGE_PATH_LABELS.get(req_path, req_path)}」",
                )
        if act_meta.get("requires_reason") and not effective_reason:
            raise HTTPException(
                status_code=400,
                detail=f"执行「{act_meta['label']}」必须填写明确原因",
            )

    changes: list[str] = []
    action_title = f"更新节点·{ms.stage_name}"
    old_status_val = ms.status

    # 1. 计划时间调整（允许手工调整，自动手调锁定）
    planned_date_changed = False
    if body.planned_date is not None:
        if not can_edit_plan and action not in ("push", "submit"):
            raise HTTPException(status_code=403, detail=f"当前角色无权修改「{ms.stage_name}」的计划日期")
        pd = _parse_iso_date(body.planned_date)
        if pd != ms.planned_date:
            was_overdue = bool(ms.planned_date and ms.planned_date < date.today() and ms.status not in ("done", "na"))
            if was_overdue and pd and pd > ms.planned_date and not effective_reason and action not in ("push", "submit"):
                raise HTTPException(status_code=400, detail="延后已逾期节点的计划日期时，必须填写改期原因")
            if ms.planned_date is not None:
                ms.revision_count = int(ms.revision_count or 0) + 1
            changes.append(f"计划日: {ms.planned_date or '空'} → {pd or '空'}")
            ms.planned_date = pd
            planned_date_changed = True
            if body.is_manual_date is False:
                ms.is_manual_date = False
            elif pd is not None:
                ms.is_manual_date = True
                changes.append("已锁定计划日")
            else:
                ms.is_manual_date = False

    if body.is_manual_date is not None and not planned_date_changed:
        if not can_edit_plan:
            raise HTTPException(status_code=403, detail=f"当前角色无权调整「{ms.stage_name}」计划日锁定状态")
        if body.is_manual_date and not ms.is_manual_date:
            ms.is_manual_date = True
            changes.append("已锁定计划日（改 ETD 不自动覆盖）")
        elif (not body.is_manual_date) and ms.is_manual_date:
            ms.is_manual_date = False
            old_pd = ms.planned_date
            recalculate_single_milestone(db, order, ms)
            if ms.planned_date != old_pd:
                changes.append(f"解除手调锁定并恢复模板计划日: {old_pd or '空'} → {ms.planned_date or '空'}")
            else:
                changes.append("解除手调锁定（后续将跟随 ETD 自动更新）")

    # 2. 保存随手传入的路径字段
    for pf, raw_val in path_inputs.items():
        if raw_val is not None:
            new_p = raw_val.strip()
            if new_p != (getattr(order, pf) or ""):
                setattr(order, pf, new_p)
                changes.append(f"{STAGE_PATH_LABELS.get(pf, pf)}: {new_p or '空'}")

    if body.owner_name is not None and body.owner_name != ms.owner_name:
        changes.append(f"主责人: {ms.owner_name} → {body.owner_name}")
        ms.owner_name = body.owner_name

    if body.note is not None and body.note != ms.note:
        ms.note = body.note
        if not action or action == "update_plan":
            changes.append("备注更新")

    # 3. 执行状态机流转动作（完成日期严格取系统当天 date.today()，严禁倒填）
    now_utc = datetime.utcnow()
    today_dt = date.today()

    if action == "push":
        ms.status = "waiting_partner"
        ms.submitted_at = now_utc
        ms.last_reject_reason = ""
        sync_milestone_holder(db, order, ms)
        action_title = f"推送待办·{ms.stage_name}"
        changes.append(f"品质已推送给{ROLE_SHORT_LABELS.get(ms.holder_role, '')}（{ms.holder_name}）处理")

    elif action == "submit":
        ms.status = "in_review"
        ms.submitted_at = now_utc
        ms.last_reject_reason = ""
        sync_milestone_holder(db, order, ms)
        if stage_key == "inspection":
            order.inspection_status = "pending"
        action_title = f"{available_map[action]['label']}·{ms.stage_name}"
        changes.append(
            f"{user.full_name} 点击「{available_map[action]['label']}」（系统时间 {today_dt.isoformat()}），转交{ROLE_SHORT_LABELS.get(ms.holder_role, '')}（{ms.holder_name}）"
        )

    elif action == "approve":
        ms.status = "done"
        ms.actual_date = today_dt  # 铁律：完成时间严格以点按钮的系统日期为准
        ms.submitted_at = now_utc
        ms.last_reject_reason = ""
        sync_milestone_holder(db, order, ms)
        action_title = f"闭环完成·{ms.stage_name}"
        changes.append(f"确认闭环（系统完成日 {today_dt.isoformat()}）")

        if stage_key == "lab_test":
            order.requires_lab_test = True
            order.lab_test_result = "通过"
        elif stage_key == "inspection":
            order.inspection_status = "passed"
        elif stage_key == "production_start":
            # 12/23 周会铁律：产前样或第三方检测未闭环即大货上线 -> 自动暴露为「特采/带病下行」
            ps_ms = next((m for m in order.milestones if m.stage_key == "pre_sample"), None)
            lab_ms = next((m for m in order.milestones if m.stage_key == "lab_test"), None)
            unclosed_qa = []
            if ps_ms and ps_ms.status not in ("done", "na"):
                unclosed_qa.append("产前样未闭环")
            if lab_ms and _requires_lab_test_for_order(order) and lab_ms.status not in ("done", "na"):
                unclosed_qa.append("第三方检测未通过")
            if unclosed_qa:
                order.is_special_concession = True
                tip = f"大货上线时存在未闭环品质控点（{'、'.join(unclosed_qa)}），系统已自动标记为特采/带病下行并通知品质。"
                order.qc_notes = f"{order.qc_notes}；{tip}".strip("；")
                changes.append(f"⚠️ 自动标特采：{'、'.join(unclosed_qa)}")

    elif action == "reject":
        ms.status = "rejected"
        ms.submitted_at = None
        ms.reject_count = int(ms.reject_count or 0) + 1
        ms.last_reject_reason = effective_reason
        ms.note = effective_reason
        sync_milestone_holder(db, order, ms)
        if stage_key == "inspection":
            order.inspection_status = "failed"
        action_title = f"退回修改·{ms.stage_name}"
        changes.append(
            f"退回给{ROLE_SHORT_LABELS.get(ms.holder_role, '')}（{ms.holder_name}），第 {ms.reject_count} 次退回，原因：{effective_reason}"
        )

    elif action == "revise_artwork":
        rev_reason = effective_reason or "业务更新新版工艺单，请跟单重新发送工厂"
        ms.status = "in_review"
        ms.actual_date = None
        ms.submitted_at = now_utc
        ms.revision_count = int(ms.revision_count or 0) + 1
        ms.last_reject_reason = ""
        ms.note = rev_reason
        sync_milestone_holder(db, order, ms)
        action_title = f"更新新版工艺单·重发工厂"
        changes.append(f"业务更新工艺单（第 {ms.revision_count} 次修订），重新转交跟单重发工厂，说明：{rev_reason}")

    elif action == "mark_na":
        ms.status = "na"
        ms.actual_date = None
        ms.submitted_at = None
        sync_milestone_holder(db, order, ms)
        if stage_key == "lab_test":
            order.requires_lab_test = False
            order.lab_test_result = "无需测试"
        action_title = f"标记无需·{ms.stage_name}"
        changes.append("标记为无需此项")

    elif action == "mark_issue":
        ms.status = "issue"
        ms.note = effective_reason
        sync_milestone_holder(db, order, ms)
        if stage_key == "lab_test":
            order.requires_lab_test = True
            order.lab_test_result = "未通过"
        action_title = f"标记异常·{ms.stage_name}"
        changes.append(f"标记异常：{effective_reason}")

    elif action == "reopen":
        ms.status = "pending"
        ms.actual_date = None
        ms.submitted_at = None
        ms.revision_count = int(ms.revision_count or 0) + 1
        sync_milestone_holder(db, order, ms)
        if stage_key == "lab_test":
            order.requires_lab_test = True
            order.lab_test_result = "测试中"
        elif stage_key == "inspection":
            order.inspection_status = "pending"
        action_title = f"重开更正·{ms.stage_name}"
        changes.append(f"从 {old_status_val} 重开（第 {ms.revision_count} 次修改），原因：{effective_reason}")

    ms.updated_by = user.full_name
    ms.updated_at = now_utc
    if changes:
        db.add(
            AuditLog(
                order_item_id=order.id,
                stage_key=ms.stage_key,
                actor_name=user.full_name,
                actor_role=user.role,
                source="web",
                action=action_title,
                field_name=ms.stage_name,
                old_value=old_status_val if old_status_val != ms.status else "",
                new_value="；".join(changes),
                detail=effective_reason or "；".join(changes),
            )
        )

    refresh_order_alerts(db, order)
    db.commit()
    db.refresh(order)
    return _serialize_order(order, user, db, include_logs=True)


@app.post("/api/orders/{order_id}/milestones/recalculate")
def recalculate_order_milestones(
    order_id: int,
    body: RecalculateMilestonesReq = RecalculateMilestonesReq(),
    user: User = Depends(require_roles("admin", "supply_manager", "merchandiser")),
    db: Session = Depends(get_db),
):
    """跟单/供管经理/管理层主动按最新基准交期（ETD/工厂交期）一键重算未完成节点，并自动闭环 ETD 变更待复核警示"""
    order = (
        db.query(OrderItem)
        .options(
            joinedload(OrderItem.milestones),
            joinedload(OrderItem.alerts),
            joinedload(OrderItem.stagings),
        )
        .filter(OrderItem.id == order_id)
        .first()
    )
    if not order:
        raise HTTPException(status_code=404, detail="订单不存在")
    if not can_access_department(user, order.department):
        raise HTTPException(status_code=403, detail="无权操作其他分司订单")

    base_dt = get_base_delivery_date(order)
    if not base_dt:
        raise HTTPException(status_code=400, detail="订单尚未设置外销 ETD 或工厂交期，无法按模板重算")

    recalc = recalculate_planned_dates(db, order, force_all=body.include_manual)
    updated_count = len(recalc["updated_stages"])
    preserved_count = len(recalc["preserved_manual_stages"])

    # 自动闭环开放中的「ETD 变更待复核」警示
    open_etd_reviews = (
        db.query(OrderAlert)
        .filter(
            OrderAlert.order_item_id == order.id,
            OrderAlert.alert_type == "etd_changed_review",
            OrderAlert.status == "open",
        )
        .all()
    )
    close_reason = body.note.strip() or (
        f"已按最新基准交期（{base_dt.isoformat()}）一键重算 {updated_count} 个未完成节点"
        + ("并解除手调锁定" if body.include_manual else f"（保留 {preserved_count} 个手调节点）")
    )
    for a in open_etd_reviews:
        a.status = "closed"
        a.close_note = close_reason
        a.closed_by = user.full_name
        a.closed_at = datetime.utcnow()

    db.add(
        AuditLog(
            order_item_id=order.id,
            actor_name=user.full_name,
            actor_role=user.role,
            source="web",
            action="按最新交期重算节点",
            field_name="节点排期",
            new_value=f"重算 {updated_count} 项" + (f"，保留手调 {preserved_count} 项" if preserved_count else ""),
            detail=close_reason,
        )
    )

    refresh_order_alerts(db, order)
    db.commit()
    db.refresh(order)
    return _serialize_order(order, user, db, include_logs=True)


@app.post("/api/orders/{order_id}/archive")
def archive_order(
    order_id: int,
    user: User = Depends(require_roles("admin", "supply_manager", "merchandiser")),
    db: Session = Depends(get_db),
):
    order = (
        db.query(OrderItem)
        .options(
            joinedload(OrderItem.milestones),
            joinedload(OrderItem.alerts),
            joinedload(OrderItem.stagings),
        )
        .filter(OrderItem.id == order_id)
        .first()
    )
    if not order:
        raise HTTPException(status_code=404, detail="订单不存在")
    active_ms = _get_closure_milestones(order)
    unfinished = [m.stage_name for m in active_ms if m.status != "done"]
    open_alerts = [a for a in order.alerts if a.status == "open"]
    pending_stagings = [s for s in order.stagings if s.status == "pending"]
    payment_filled = (order.factory_payment_status or "unscheduled") in ("planned", "paid")
    if not payment_filled:
        raise HTTPException(
            status_code=400,
            detail="请先填写「进仓付款」（排定付款日或标记已付款）后再归档订单",
        )
    if unfinished or open_alerts or pending_stagings:
        raise HTTPException(
            status_code=400,
            detail="订单尚未全部闭环（存在未完成节点、未关闭警示或待确认预录），暂不可归档",
        )
    order.is_archived = True
    order.archived_at = datetime.utcnow()
    db.add(
        AuditLog(
            order_item_id=order.id,
            actor_name=user.full_name,
            actor_role=user.role,
            source="web",
            action="订单归档",
            detail="订单全部节点与警示已闭环，执行归档并不再在前台主看板显示",
        )
    )
    db.commit()
    return {"ok": True}


@app.post("/api/orders/{order_id}/unarchive")
def unarchive_order(
    order_id: int,
    user: User = Depends(require_roles("admin", "supply_manager", "merchandiser")),
    db: Session = Depends(get_db),
):
    order = db.query(OrderItem).filter(OrderItem.id == order_id).first()
    if not order:
        raise HTTPException(status_code=404, detail="订单不存在")
    order.is_archived = False
    order.archived_at = None
    db.add(
        AuditLog(
            order_item_id=order.id,
            actor_name=user.full_name,
            actor_role=user.role,
            source="web",
            action="恢复订单",
            detail="从归档区恢复至前台执行看板",
        )
    )
    db.commit()
    return {"ok": True}


# ======================== 3. 畅想采购合同 PDF 导入 & 改单差异比对 ========================
@app.post("/api/contracts/parse-pdf")
async def parse_contract_pdf(
    file: UploadFile = File(...),
    user: User = Depends(require_roles("admin", "supply_manager", "merchandiser")),
    db: Session = Depends(get_db),
):
    if not file.filename.lower().endswith(".pdf"):
        raise HTTPException(status_code=400, detail="请上传畅想导出的 PDF 采购合同文件")
    pdf_bytes = await file.read()
    parsed = parse_changxiang_contract_pdf(pdf_bytes)
    header = parsed["header"]
    po_no = header.get("po_contract_no") or header.get("contract_no")

    # 检查每个 SKU（按采购单号 + 产品编号 + 合同内行次 line_no）是否已存在，避免同合同同 SKU 多行误判重复
    preview_items = []
    sku_seq: dict[str, int] = {}
    for it in parsed["items"]:
        img_bytes = it.pop("image_bytes", None)
        img_ext = it.pop("image_ext", None)
        img_b64 = (
            f"data:image/{img_ext or 'jpeg'};base64,{base64.b64encode(img_bytes).decode('ascii')}"
            if img_bytes
            else ""
        )
        code = it["product_code"]
        sku_seq[code] = sku_seq.get(code, 0) + 1
        line_no = int(it.get("line_no") or sku_seq[code])
        existing = (
            db.query(OrderItem)
            .filter(
                OrderItem.po_contract_no == po_no,
                OrderItem.product_code == code,
                OrderItem.line_no == line_no,
            )
            .first()
        )
        preview_items.append({
            **it,
            "line_no": line_no,
            "image_preview_b64": img_b64,
            "exists_order_id": existing.id if existing else None,
            "import_mode": "staging_diff" if existing else "create_new",
            "force_new": False,
        })

    return {
        "filename": file.filename,
        "header": header,
        "items": preview_items,
    }


class ConfirmImportReq(BaseModel):
    filename: str = ""
    department: str
    customer_name: str
    etd: Optional[str] = None
    sales_owner: Optional[str] = ""
    header: dict[str, Any]
    items: list[dict[str, Any]]


@app.post("/api/contracts/confirm-import")
def confirm_import_contract(
    body: ConfirmImportReq,
    user: User = Depends(require_roles("admin", "supply_manager", "merchandiser")),
    db: Session = Depends(get_db),
):
    hdr = body.header
    supplier_name = (hdr.get("supplier_name") or "未知供应商").strip()
    supplier = db.query(Supplier).filter(Supplier.name == supplier_name).first()
    if not supplier:
        supplier = Supplier(
            name=supplier_name,
            contact_name=hdr.get("contact_name", ""),
            contact_phone=hdr.get("contact_phone", ""),
        )
        db.add(supplier)
        db.flush()

    created_ids: list[int] = []
    staged_ids: list[int] = []
    unchanged_count = 0

    po_contract_no = hdr.get("po_contract_no") or hdr.get("contract_no") or ""
    contract_no = hdr.get("contract_no") or po_contract_no
    sku_seq: dict[str, int] = {}

    for it in body.items:
        # 处理预览传回的 base64 图片 -> 上传 COS / 本地 uploads
        image_url = it.get("image_url", "")
        b64_data = it.get("image_preview_b64", "")
        if b64_data and b64_data.startswith("data:image/"):
            try:
                meta, raw_b64 = b64_data.split(",", 1)
                ext = meta.split("/")[1].split(";")[0]
                image_url = save_image_bytes(base64.b64decode(raw_b64), ext=ext, prefix="products")
            except Exception as exc:
                print(f"[Import] image save failed: {exc}")

        p_code = it.get("product_code", "")
        sku_seq[p_code] = sku_seq.get(p_code, 0) + 1
        target_line_no = int(it.get("line_no") or sku_seq[p_code])
        row_customer_po = (it.get("customer_po") if it.get("customer_po") is not None else hdr.get("customer_po", "")) or ""
        force_new = bool(it.get("force_new", False))

        existing = None
        if not force_new:
            existing = (
                db.query(OrderItem)
                .filter(
                    OrderItem.po_contract_no == po_contract_no,
                    OrderItem.product_code == p_code,
                    OrderItem.line_no == target_line_no,
                )
                .first()
            )
        else:
            # 用户显式选择「强制新建行」时，自动分配新的递增行次避免覆盖旧行
            max_line = (
                db.query(OrderItem.line_no)
                .filter(
                    OrderItem.po_contract_no == po_contract_no,
                    OrderItem.product_code == p_code,
                )
                .order_by(OrderItem.line_no.desc())
                .first()
            )
            if max_line and max_line[0] >= target_line_no:
                target_line_no = max_line[0] + 1

        if existing:
            # 改单重导：不直接覆盖，而是生成橙色「预录差异待确认行」由跟单核对！
            proposed = {
                "department": body.department,
                "customer_name": body.customer_name,
                "supplier_name": supplier_name,
                "customer_po": row_customer_po,
                "product_name": it.get("product_name", ""),
                "customer_sku": it.get("customer_sku", ""),
                "spec_text": it.get("spec_text", ""),
                "order_qty": it.get("order_qty"),
                "cartons": it.get("cartons"),
                "pcs_per_ctn": it.get("pcs_per_ctn"),
                "unit_gw": it.get("unit_gw"),
                "total_gw": it.get("total_gw"),
                "unit_cbm": it.get("unit_cbm"),
                "total_cbm": it.get("total_cbm"),
                "unit_price": it.get("unit_price"),
                "total_amount": it.get("total_amount"),
                "payment_term": hdr.get("payment_term", ""),
                "port_of_loading": hdr.get("port_of_loading", ""),
                "factory_delivery_date": hdr.get("factory_delivery_date"),
                "artwork_plan_date": hdr.get("artwork_plan_date"),
                "pre_contract_audit_result": it.get("pre_contract_audit_result"),
                "remarks": it.get("remarks", ""),
            }
            if body.etd:
                proposed["etd"] = body.etd
            if image_url and not existing.image_url:
                existing.image_url = image_url

            staging = create_staging_proposal(
                db=db,
                order=existing,
                proposed_fields=proposed,
                proposed_milestones=None,
                source_type="contract_reimport",
                source_label=f"畅想合同重导 · {body.filename or po_contract_no}",
                submitted_by=user.full_name,
                summary=f"检测到采购合同 {po_contract_no}（#{existing.line_no}）重新导入，已保留原行进度数据并标出差异项",
            )
            if staging:
                db.flush()
                staged_ids.append(staging.id)
            else:
                unchanged_count += 1
        else:
            audit_res = it.get("pre_contract_audit_result") or "合格"
            parsed_etd = _parse_iso_date(body.etd)
            fp_type, fp_days = infer_payment_type_and_days(hdr.get("payment_term", ""))
            order = OrderItem(
                department=body.department,
                customer_name=body.customer_name,
                supplier_id=supplier.id,
                supplier_name=supplier_name,
                factory_code=supplier.factory_code,
                contract_no=contract_no,
                po_contract_no=po_contract_no,
                customer_po=row_customer_po,
                merchandiser_name=hdr.get("merchandiser_name") or user.full_name,
                sales_owner=body.sales_owner or "",
                order_date=_parse_iso_date(hdr.get("order_date")) or date.today(),
                product_code=p_code,
                line_no=target_line_no,
                customer_sku=it.get("customer_sku", ""),
                product_name=it.get("product_name", ""),
                spec_text=it.get("spec_text", ""),
                image_url=image_url,
                packaging=it.get("packaging", ""),
                inner_box=it.get("inner_box", ""),
                pcs_per_ctn=it.get("pcs_per_ctn"),
                order_qty=it.get("order_qty") or 0,
                cartons=it.get("cartons"),
                unit_gw=it.get("unit_gw"),
                total_gw=it.get("total_gw"),
                unit_cbm=it.get("unit_cbm"),
                total_cbm=it.get("total_cbm"),
                shipping_sample_qty=it.get("shipping_sample_qty"),
                unit_price=it.get("unit_price"),
                total_amount=it.get("total_amount"),
                payment_term=hdr.get("payment_term", ""),
                factory_payment_type=fp_type,
                factory_payment_credit_days=fp_days,
                port_of_loading=hdr.get("port_of_loading", "NINGBO"),
                remarks=it.get("remarks", ""),
                etd=parsed_etd,
                initial_etd=parsed_etd,
                factory_delivery_date=_parse_iso_date(hdr.get("factory_delivery_date")),
                artwork_plan_date=_parse_iso_date(hdr.get("artwork_plan_date")),
                pre_contract_audit_result=audit_res,
                requires_lab_test=bool(it.get("requires_lab_test", False)),
                lab_test_items=it.get("lab_test_items", ""),
                is_special_concession=(audit_res not in ("合格", "PASS")),
            )
            db.add(order)
            db.flush()
            build_milestones_for_order(db, order)
            db.add(
                AuditLog(
                    order_item_id=order.id,
                    actor_name=user.full_name,
                    actor_role=user.role,
                    source="pdf_import",
                    action="导入采购合同建单",
                    detail=f"从 {body.filename or po_contract_no} 导入 SKU {order.product_code}，套用客户「{order.customer_name}」节点模板",
                )
            )
            db.flush()
            refresh_order_alerts(db, order)
            created_ids.append(order.id)

    db.commit()
    return {
        "created_count": len(created_ids),
        "created_ids": created_ids,
        "staged_count": len(staged_ids),
        "staged_ids": staged_ids,
        "unchanged_count": unchanged_count,
    }


# ======================== 4. 预录差异确认队列 ========================
class StagingDecisionReq(BaseModel):
    review_note: str = ""


class RestStagingProposalReq(BaseModel):
    order_item_id: int
    source_type: str = "mcp_agent"
    source_label: str = "外部智能体提交"
    summary: str = ""
    fields: dict[str, Any] = {}
    milestones: dict[str, dict[str, Any]] = {}


@app.get("/api/stagings")
def list_stagings(
    status: str = Query(default="pending"),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    # 品质与财务端口不涉及合同改单/智能体预录确认队列
    if user.role in ("qa", "finance"):
        return {"items": []}
    q = db.query(PendingStaging).join(OrderItem).filter(PendingStaging.status == status)
    if user.role == "sales":
        q = q.filter(OrderItem.department == user.department)
    rows = q.order_by(PendingStaging.created_at.desc()).all()
    out = []
    for s in rows:
        d = _serialize_staging(s)
        d["order_summary"] = {
            "id": s.order_item.id,
            "po_contract_no": s.order_item.po_contract_no,
            "department": s.order_item.department,
            "customer_name": s.order_item.customer_name,
            "product_code": s.order_item.product_code,
            "customer_sku": s.order_item.customer_sku,
        }
        out.append(d)
    return {"items": out}


@app.post("/api/stagings/propose")
def propose_staging_rest(body: RestStagingProposalReq, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    order = db.query(OrderItem).filter(OrderItem.id == body.order_item_id).first()
    if not order:
        raise HTTPException(status_code=404, detail="订单不存在")
    if not can_access_department(user, order.department):
        raise HTTPException(status_code=403, detail="无权操作其他分司订单")
    staging = create_staging_proposal(
        db=db,
        order=order,
        proposed_fields=body.fields,
        proposed_milestones=body.milestones,
        source_type=body.source_type,
        source_label=body.source_label,
        submitted_by=user.full_name,
        summary=body.summary,
    )
    if not staging:
        return {"staged": False, "message": "未检测到数据差异"}
    db.commit()
    db.refresh(staging)
    return {"staged": True, "staging": _serialize_staging(staging)}


@app.post("/api/stagings/{staging_id}/approve")
def approve_staging_endpoint(
    staging_id: int,
    body: StagingDecisionReq,
    user: User = Depends(require_roles("admin", "supply_manager", "merchandiser")),
    db: Session = Depends(get_db),
):
    staging = db.query(PendingStaging).filter(PendingStaging.id == staging_id).first()
    if not staging or staging.status != "pending":
        raise HTTPException(status_code=404, detail="预录记录不存在或已处理")
    order = approve_staging(db, staging, user, body.review_note)
    db.commit()
    db.refresh(order)
    return {"ok": True, "order": _serialize_order(order, user, db)}


@app.post("/api/stagings/{staging_id}/reject")
def reject_staging_endpoint(
    staging_id: int,
    body: StagingDecisionReq,
    user: User = Depends(require_roles("admin", "supply_manager", "merchandiser")),
    db: Session = Depends(get_db),
):
    staging = db.query(PendingStaging).filter(PendingStaging.id == staging_id).first()
    if not staging or staging.status != "pending":
        raise HTTPException(status_code=404, detail="预录记录不存在或已处理")
    reject_staging(db, staging, user, body.review_note)
    db.commit()
    return {"ok": True}


# ======================== 5. 警示中心与责任人闭环 ========================
class CreateAlertReq(BaseModel):
    order_item_id: int
    alert_type: str = "qa_special"
    severity: str = "red"
    title: str
    description: str = ""
    owner_role: str = "qa"
    owner_name: str = ""


class CloseAlertReq(BaseModel):
    close_note: str
    pre_sample_path: Optional[str] = None
    lab_test_report_path: Optional[str] = None
    inspection_report_path: Optional[str] = None


class ReassignAlertReq(BaseModel):
    owner_role: str
    owner_name: str


@app.get("/api/alerts")
def list_alerts(
    status: str = Query(default="open"),
    severity: str = Query(default=""),
    owner_name: str = Query(default=""),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    sync_handoff_alerts(db)
    q = db.query(OrderAlert).join(OrderItem).filter(OrderItem.is_archived == False)
    if status != "all":
        q = q.filter(OrderAlert.status == status)
    if severity:
        q = q.filter(OrderAlert.severity == severity)
    if owner_name:
        q = q.filter(OrderAlert.owner_name.ilike(f"%{owner_name}%"))
    if user.role == "sales":
        q = q.filter(OrderItem.department == user.department)
    elif user.role == "qa":
        # 品质端口只显示与品质相关的预警（产前样/第三方检测/大货样/验货/特采）
        q = q.filter(
            or_(
                OrderAlert.owner_role == "qa",
                OrderAlert.alert_type.in_(["qa_special", "qa_lab_test", "qc_failed"]),
                OrderAlert.stage_key.in_(
                    ["pre_sample", "lab_test", "bulk_sample", "inspection", "pre_contract_audit", "special_concession"]
                ),
            )
        )
    elif user.role == "finance":
        # 财务端口只显示财务相关异常（合同回签、出运交单、货款结算）
        q = q.filter(
            or_(
                OrderAlert.owner_role == "finance",
                OrderAlert.alert_type == "contract_unsigned",
                OrderAlert.stage_key.in_(["contract_sign", "shipping_docs", "payment"]),
            )
        )

    alerts = q.order_by(OrderAlert.severity.asc(), OrderAlert.created_at.desc()).all()
    items = []
    for a in alerts:
        o = a.order_item
        d = _serialize_alert(a, o, user)
        d["order"] = {
            "id": o.id,
            "department": o.department,
            "customer_name": o.customer_name,
            "po_contract_no": o.po_contract_no,
            "customer_sku": o.customer_sku,
            "product_code": o.product_code,
            "product_name": o.product_name,
            "base_delivery_date": (get_base_delivery_date(o).isoformat() if get_base_delivery_date(o) else None),
            "artwork_path": "" if user.role in ("qa", "finance") else (o.artwork_path or ""),
            "pre_sample_path": "" if user.role == "finance" else (o.pre_sample_path or ""),
            "lab_test_report_path": "" if user.role == "finance" else (o.lab_test_report_path or ""),
            "inspection_report_path": "" if user.role == "finance" else (o.inspection_report_path or ""),
            "requires_lab_test": False if user.role == "finance" else _requires_lab_test_for_order(o),
        }
        items.append(d)
    return {"items": items}


@app.post("/api/alerts")
def create_alert(body: CreateAlertReq, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    order = db.query(OrderItem).filter(OrderItem.id == body.order_item_id).first()
    if not order:
        raise HTTPException(status_code=404, detail="订单不存在")
    if not can_access_department(user, order.department):
        raise HTTPException(status_code=403, detail="无权操作其他分司订单")
    if body.alert_type == "qa_special":
        order.is_special_concession = True
    resolved_owner_name = body.owner_name.strip() or get_default_owner_name(db, body.owner_role)
    alert = OrderAlert(
        order_item_id=order.id,
        alert_type=body.alert_type,
        severity=body.severity,
        title=body.title,
        description=body.description,
        owner_role=body.owner_role,
        owner_name=resolved_owner_name,
        status="open",
    )
    db.add(alert)
    db.add(
        AuditLog(
            order_item_id=order.id,
            actor_name=user.full_name,
            actor_role=user.role,
            source="web",
            action="发起警示",
            detail=f"[{body.severity.upper()}] {body.title}（指派关闭责任人：{resolved_owner_name}）",
        )
    )
    db.commit()
    db.refresh(alert)
    return _serialize_alert(alert, order, user)


@app.post("/api/alerts/{alert_id}/close")
def close_alert(alert_id: int, body: CloseAlertReq, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    alert = db.query(OrderAlert).filter(OrderAlert.id == alert_id).first()
    if not alert:
        raise HTTPException(status_code=404, detail="警示不存在")

    order = alert.order_item
    if not can_access_department(user, order.department):
        raise HTTPException(status_code=403, detail="无权操作其他分司订单")

    if alert.alert_type == "etd_missing":
        raise HTTPException(
            status_code=400,
            detail="「未填外销 ETD」警示不可手动关闭，请由业务在订单详情中填写外销 ETD 后由系统自动闭环",
        )
    if alert.alert_type in ("artwork_send_pending", "handoff_pending", "milestone_rejected"):
        raise HTTPException(
            status_code=400,
            detail="跨角色接力待办/退回警示不可绕过关闭，请到对应节点点击确认、提交或退回按钮完成闭环",
        )

    if not body.close_note.strip():
        raise HTTPException(status_code=400, detail="关闭警示必须填写关闭依据或处理说明")

    if not _can_close_alert(alert, user):
        raise HTTPException(status_code=403, detail=f"该警示须由责任人「{alert.owner_name}」或管理层关闭")
    # 支持在关闭警示时顺手补填品质路径，再做必填路径闭环校验
    incoming_paths = {
        "pre_sample_path": body.pre_sample_path,
        "lab_test_report_path": body.lab_test_report_path,
        "inspection_report_path": body.inspection_report_path,
    }
    effective_paths = {
        k: (v.strip() if v is not None else (getattr(order, k) or "").strip())
        for k, v in incoming_paths.items()
    }
    required_paths = _required_path_fields_for_alert(alert, order)
    missing_labels = _missing_path_labels(effective_paths, required_paths)
    if missing_labels:
        raise HTTPException(
            status_code=400,
            detail=f"闭环「{alert.title}」必须先填写：{'、'.join(missing_labels)}",
        )

    saved_path_notes = []
    for k, v in incoming_paths.items():
        if v is not None and v.strip():
            new_val = v.strip()
            if new_val != (getattr(order, k) or ""):
                setattr(order, k, new_val)
                saved_path_notes.append(f"{QUALITY_PATH_LABELS[k]}={new_val}")

    alert.status = "closed"
    alert.close_note = body.close_note.strip()
    alert.closed_by = user.full_name
    alert.closed_at = datetime.utcnow()

    # 若关闭了特采警示且该订单已无其它开放的特采警示，清除特采红标
    if alert.alert_type == "qa_special":
        still_open = any(a.id != alert.id and a.status == "open" and a.alert_type == "qa_special" for a in order.alerts)
        if not still_open:
            order.is_special_concession = False

    path_suffix = f"；补填路径：{'，'.join(saved_path_notes)}" if saved_path_notes else ""
    db.add(
        AuditLog(
            order_item_id=order.id,
            actor_name=user.full_name,
            actor_role=user.role,
            source="web",
            action="关闭警示",
            detail=f"关闭「{alert.title}」，说明：{alert.close_note}{path_suffix}",
        )
    )
    db.commit()
    return _serialize_alert(alert, order, user)


@app.patch("/api/alerts/{alert_id}/reassign")
def reassign_alert(
    alert_id: int,
    body: ReassignAlertReq,
    user: User = Depends(require_roles("admin", "supply_manager", "merchandiser", "qa")),
    db: Session = Depends(get_db),
):
    alert = db.query(OrderAlert).filter(OrderAlert.id == alert_id).first()
    if not alert:
        raise HTTPException(status_code=404, detail="警示不存在")
    old_owner = alert.owner_name
    alert.owner_role = body.owner_role
    alert.owner_name = body.owner_name
    db.add(
        AuditLog(
            order_item_id=alert.order_item_id,
            actor_name=user.full_name,
            actor_role=user.role,
            source="web",
            action="改派警示责任人",
            detail=f"警示「{alert.title}」关闭责任人：{old_owner} → {body.owner_name}",
        )
    )
    db.commit()
    return _serialize_alert(alert, alert.order_item, user)


# ======================== 6. 周会风险直出 & 每日企微异常日报 ========================
@app.get("/api/reports/weekly-risk")
def weekly_risk_report(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    sync_handoff_alerts(db)
    q = (
        db.query(OrderItem)
        .options(joinedload(OrderItem.milestones), joinedload(OrderItem.alerts))
        .filter(OrderItem.is_archived == False)
    )
    if user.role == "sales":
        q = q.filter(OrderItem.department == user.department)
    orders = q.all()

    role_scope = user.role if user.role in ("qa", "finance", "sales") else "all"
    include_qa = role_scope in ("all", "sales", "qa")
    include_finance = role_scope in ("all", "sales", "finance")
    include_etd_missing = role_scope in ("all", "sales")
    today = date.today()
    _, show_total = can_view_price(user, db)

    dept_stats: dict[str, dict] = {}
    unsigned_contracts = []
    special_concessions = []
    overdue_orders = []
    missing_etd_orders = []
    overdue_factory_payments = []

    for o in orders:
        ds = dept_stats.setdefault(
            o.department,
            {"department": o.department, "count": 0, "red": 0, "special": 0, "unsigned": 0, "overdue_payment": 0},
        )
        ds["count"] += 1
        # 严格按岗位边界过滤该订单下的开放警示（避免品质看到财务警示、财务看到品质特采）
        open_alerts = [a for a in o.alerts if a.status == "open" and is_alert_visible_for_user(user, a)]
        reds = [a for a in open_alerts if a.severity == "red"]
        if reds:
            ds["red"] += 1
            overdue_orders.append({
                "id": o.id,
                "department": o.department,
                "customer_name": o.customer_name,
                "po_contract_no": o.po_contract_no,
                "customer_sku": o.customer_sku,
                "product_name": o.product_name,
                "supplier_name": o.supplier_name,
                "base_delivery_date": get_base_delivery_date(o).isoformat() if get_base_delivery_date(o) else None,
                "red_titles": [r.title for r in reds],
                "owners": list(dict.fromkeys(r.owner_name for r in reds)),
            })
        if include_qa and o.is_special_concession:
            ds["special"] += 1
            special_concessions.append({
                "id": o.id,
                "department": o.department,
                "customer_name": o.customer_name,
                "po_contract_no": o.po_contract_no,
                "product_name": o.product_name,
                "audit_result": o.pre_contract_audit_result,
                "lab_test_result": o.lab_test_result,
                "qc_notes": o.qc_notes,
            })
        if include_finance and any(a.alert_type == "contract_unsigned" for a in open_alerts):
            ds["unsigned"] += 1
            unsigned_contracts.append({
                "id": o.id,
                "department": o.department,
                "po_contract_no": o.po_contract_no,
                "supplier_name": o.supplier_name,
                "order_date": o.order_date.isoformat() if o.order_date else None,
                "merchandiser": o.merchandiser_name,
                "total_amount": o.total_amount if show_total else None,
            })
        if include_finance and o.factory_payment_status == "planned" and o.factory_payment_planned_date and o.factory_payment_planned_date < today:
            ds["overdue_payment"] += 1
            overdue_factory_payments.append({
                "id": o.id,
                "department": o.department,
                "po_contract_no": o.po_contract_no,
                "supplier_name": o.supplier_name,
                "payment_term": o.payment_term or "",
                "planned_date": o.factory_payment_planned_date.isoformat(),
                "overdue_days": (today - o.factory_payment_planned_date).days,
                "total_amount": o.total_amount if show_total else None,
                "merchandiser": o.merchandiser_name,
            })
        if include_etd_missing and not o.etd:
            missing_etd_orders.append({
                "id": o.id,
                "department": o.department,
                "po_contract_no": o.po_contract_no,
                "customer_name": o.customer_name,
                "factory_delivery_date": o.factory_delivery_date.isoformat() if o.factory_delivery_date else None,
                "sales_owner": o.sales_owner,
            })

    return {
        "role_scope": role_scope,
        "department_scope": user.department if user.role == "sales" else "ALL",
        "generated_at": datetime.now().strftime("%Y-%m-%d %H:%M"),
        "summary": {
            "active_orders": len(orders),
            "red_orders": len(overdue_orders),
            "unsigned_contracts": len(unsigned_contracts),
            "special_concessions": len(special_concessions),
            "missing_etd": len(missing_etd_orders),
            "overdue_factory_payments": len(overdue_factory_payments),
        },
        "by_department": sorted(dept_stats.values(), key=lambda x: x["department"]),
        "overdue_orders": overdue_orders,
        "unsigned_contracts": unsigned_contracts,
        "special_concessions": special_concessions,
        "missing_etd_orders": missing_etd_orders,
        "overdue_factory_payments": overdue_factory_payments,
    }


@app.get("/api/reports/daily-anomaly")
def preview_daily_anomaly(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    if user.role in ("qa", "finance"):
        raise HTTPException(status_code=403, detail="当前岗位请在预警中心查看本职能专属预警")
    if user.role == "sales":
        return build_daily_anomaly_markdown(db, department=user.department)
    return build_daily_anomaly_markdown(db)


class PushWecomReq(BaseModel):
    webhook_url: Optional[str] = None


@app.post("/api/reports/push-wecom")
def trigger_wecom_push(
    body: PushWecomReq,
    user: User = Depends(require_roles("admin", "supply_manager", "merchandiser")),
    db: Session = Depends(get_db),
):
    return push_wecom_daily_report(db, body.webhook_url)


# ======================== 7. 客户节点模板管理（跟单权限） ========================
class TemplateUpsertReq(BaseModel):
    customer_code: str
    display_name: str
    description: str = ""
    is_default: bool = False
    stages_config: list[dict[str, Any]]


@app.get("/api/templates")
def list_templates(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    rows = db.query(CustomerTemplate).order_by(CustomerTemplate.is_default.desc(), CustomerTemplate.id.asc()).all()
    return {
        "default_stages": DEFAULT_STAGES,
        "items": [
            {
                "id": t.id,
                "customer_code": t.customer_code,
                "display_name": t.display_name,
                "description": t.description,
                "is_default": t.is_default,
                "stages_config": t.stages_config,
                "updated_by": t.updated_by,
                "updated_at": t.updated_at.isoformat() if t.updated_at else None,
            }
            for t in rows
        ],
    }


@app.post("/api/templates")
def create_template(
    body: TemplateUpsertReq,
    user: User = Depends(require_roles("admin", "supply_manager", "merchandiser")),
    db: Session = Depends(get_db),
):
    exists = db.query(CustomerTemplate).filter(CustomerTemplate.customer_code == body.customer_code.strip()).first()
    if exists:
        raise HTTPException(status_code=400, detail="该客户模板编码已存在")
    tpl = CustomerTemplate(
        customer_code=body.customer_code.strip(),
        display_name=body.display_name.strip(),
        description=body.description,
        is_default=body.is_default,
        stages_config=body.stages_config,
        updated_by=user.full_name,
    )
    db.add(tpl)
    db.commit()
    db.refresh(tpl)
    return {"id": tpl.id, "customer_code": tpl.customer_code}


@app.put("/api/templates/{tpl_id}")
def update_template(
    tpl_id: int,
    body: TemplateUpsertReq,
    user: User = Depends(require_roles("admin", "supply_manager", "merchandiser")),
    db: Session = Depends(get_db),
):
    tpl = db.query(CustomerTemplate).filter(CustomerTemplate.id == tpl_id).first()
    if not tpl:
        raise HTTPException(status_code=404, detail="模板不存在")
    tpl.customer_code = body.customer_code.strip()
    tpl.display_name = body.display_name.strip()
    tpl.description = body.description
    tpl.stages_config = body.stages_config
    tpl.updated_by = user.full_name
    db.commit()
    return {"ok": True}


@app.delete("/api/templates/{tpl_id}")
def delete_template(
    tpl_id: int,
    user: User = Depends(require_roles("admin", "supply_manager", "merchandiser")),
    db: Session = Depends(get_db),
):
    tpl = db.query(CustomerTemplate).filter(CustomerTemplate.id == tpl_id).first()
    if not tpl:
        raise HTTPException(status_code=404, detail="模板不存在")
    if tpl.is_default:
        raise HTTPException(status_code=400, detail="默认标准模板不可删除")
    db.delete(tpl)
    db.commit()
    return {"ok": True}


# ======================== 8. 拼柜出运管理 ========================
class ShipmentCreateReq(BaseModel):
    shipment_no: str
    customer_name: str = ""
    port_of_loading: str = "NINGBO"
    etd: Optional[str] = None
    container_type: str = "40HQ"
    vessel_voyage: str = ""
    bl_no: str = ""
    notes: str = ""
    order_item_ids: list[int] = []


@app.get("/api/shipments")
def list_shipments(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    if user.role == "qa":
        raise HTTPException(status_code=403, detail="品质端口不涉及拼柜出运模块")
    ships = db.query(Shipment).options(joinedload(Shipment.items).joinedload(ShipmentOrderLink.order_item)).order_by(Shipment.etd.asc()).all()
    out = []
    for s in ships:
        linked = []
        total_cartons = 0.0
        total_cbm = 0.0
        total_gw = 0.0
        for link in s.items:
            o = link.order_item
            if not o or not can_access_department(user, o.department):
                continue
            ctns = link.allocated_cartons or o.cartons or 0
            cbm = link.allocated_cbm or o.total_cbm or 0
            gw = link.allocated_gw or o.total_gw or 0
            total_cartons += ctns
            total_cbm += cbm
            total_gw += gw
            linked.append({
                "order_item_id": o.id,
                "department": o.department,
                "po_contract_no": o.po_contract_no,
                "customer_sku": o.customer_sku,
                "product_name": o.product_name,
                "qty": link.allocated_qty or o.order_qty,
                "cartons": ctns,
                "cbm": cbm,
                "gw": gw,
                "inspection_status": o.inspection_status,
            })
        if user.role == "sales" and not linked:
            continue
        # 检查装运后3天未交单预警
        doc_overdue = False
        if s.atd and not s.doc_submitted_at and (date.today() - s.atd).days > 3:
            doc_overdue = True
        out.append({
            "id": s.id,
            "shipment_no": s.shipment_no,
            "customer_name": s.customer_name,
            "port_of_loading": s.port_of_loading,
            "etd": s.etd.isoformat() if s.etd else None,
            "atd": s.atd.isoformat() if s.atd else None,
            "container_type": s.container_type,
            "vessel_voyage": s.vessel_voyage,
            "bl_no": s.bl_no,
            "doc_submitted_at": s.doc_submitted_at.isoformat() if s.doc_submitted_at else None,
            "doc_overdue_3d": doc_overdue,
            "status": s.status,
            "notes": s.notes,
            "total_cartons": round(total_cartons, 1),
            "total_cbm": round(total_cbm, 2),
            "total_gw": round(total_gw, 1),
            "orders": linked,
        })
    return {"items": out}


@app.post("/api/shipments")
def create_shipment(
    body: ShipmentCreateReq,
    user: User = Depends(require_roles("admin", "supply_manager", "merchandiser")),
    db: Session = Depends(get_db),
):
    if db.query(Shipment).filter(Shipment.shipment_no == body.shipment_no.strip()).first():
        raise HTTPException(status_code=400, detail="出运编号已存在")
    ship = Shipment(
        shipment_no=body.shipment_no.strip(),
        customer_name=body.customer_name,
        port_of_loading=body.port_of_loading,
        etd=_parse_iso_date(body.etd),
        container_type=body.container_type,
        vessel_voyage=body.vessel_voyage,
        bl_no=body.bl_no,
        notes=body.notes,
    )
    db.add(ship)
    db.flush()
    for oid in body.order_item_ids:
        o = db.query(OrderItem).filter(OrderItem.id == oid).first()
        if o:
            o.shipment_no = ship.shipment_no
            db.add(
                ShipmentOrderLink(
                    shipment_id=ship.id,
                    order_item_id=o.id,
                    allocated_qty=o.order_qty,
                    allocated_cartons=o.cartons,
                    allocated_cbm=o.total_cbm,
                    allocated_gw=o.total_gw,
                )
            )
    db.commit()
    return {"id": ship.id, "shipment_no": ship.shipment_no}


@app.patch("/api/shipments/{ship_id}")
def update_shipment(
    ship_id: int,
    patch: dict[str, Any],
    user: User = Depends(require_roles("admin", "supply_manager", "merchandiser")),
    db: Session = Depends(get_db),
):
    ship = db.query(Shipment).filter(Shipment.id == ship_id).first()
    if not ship:
        raise HTTPException(status_code=404, detail="出运单不存在")
    for f in ("customer_name", "port_of_loading", "container_type", "vessel_voyage", "bl_no", "status", "notes"):
        if f in patch:
            setattr(ship, f, patch[f])
    for df in ("etd", "atd", "doc_submitted_at"):
        if df in patch:
            setattr(ship, df, _parse_iso_date(patch[df]))
    db.commit()
    return {"ok": True}


class ShipmentOrdersReq(BaseModel):
    order_item_ids: list[int]


@app.put("/api/shipments/{ship_id}/orders")
def set_shipment_orders(
    ship_id: int,
    body: ShipmentOrdersReq,
    user: User = Depends(require_roles("admin", "supply_manager", "merchandiser")),
    db: Session = Depends(get_db),
):
    """覆盖/维护某拼柜单关联的订单行项目"""
    ship = db.query(Shipment).filter(Shipment.id == ship_id).first()
    if not ship:
        raise HTTPException(status_code=404, detail="出运单不存在")

    old_links = db.query(ShipmentOrderLink).filter(ShipmentOrderLink.shipment_id == ship.id).all()
    new_set = set(body.order_item_ids)
    for lk in old_links:
        if lk.order_item_id not in new_set and lk.order_item and lk.order_item.shipment_no == ship.shipment_no:
            lk.order_item.shipment_no = ""
        db.delete(lk)
    db.flush()

    for oid in body.order_item_ids:
        o = db.query(OrderItem).filter(OrderItem.id == oid).first()
        if o:
            o.shipment_no = ship.shipment_no
            db.add(
                ShipmentOrderLink(
                    shipment_id=ship.id,
                    order_item_id=o.id,
                    allocated_qty=o.order_qty,
                    allocated_cartons=o.cartons,
                    allocated_cbm=o.total_cbm,
                    allocated_gw=o.total_gw,
                )
            )
    db.commit()
    return {"ok": True, "count": len(body.order_item_ids)}


@app.get("/api/factory-payments")
def list_factory_payments(
    q: str = Query(default=""),
    supplier: str = Query(default=""),
    department: str = Query(default=""),
    status: str = Query(default="all"),  # all / overdue / planned / unscheduled / paid
    payment_type: str = Query(default="all"),  # all / cod / monthly / deposit_balance
    payment_archived: str = Query(default="active"),  # active(未归档付款) / archived(已付归档) / all
    archive_scope: str = Query(default="all"),  # all / active / archived (订单本身归档态)
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """跟单供应商付款台账汇总接口（支持带款提货/月结自动算排款日/定金+尾款分类、付款日看板与付完归档）"""
    if user.role == "qa":
        raise HTTPException(status_code=403, detail="品质端口仅查看品质相关信息，不访问供应商付款台账")
    query = db.query(OrderItem).options(joinedload(OrderItem.milestones))
    if user.role == "sales":
        query = query.filter(OrderItem.department == user.department)
    elif department and department != "ALL":
        query = query.filter(OrderItem.department == department)

    if archive_scope == "active":
        query = query.filter(OrderItem.is_archived == False)
    elif archive_scope == "archived":
        query = query.filter(OrderItem.is_archived == True)

    all_suppliers = sorted(
        {
            row[0]
            for row in query.with_entities(OrderItem.supplier_name).distinct().all()
            if row[0]
        }
    )

    if supplier:
        query = query.filter(OrderItem.supplier_name == supplier)

    if q.strip():
        like = f"%{q.strip()}%"
        query = query.filter(
            or_(
                OrderItem.contract_no.ilike(like),
                OrderItem.po_contract_no.ilike(like),
                OrderItem.customer_po.ilike(like),
                OrderItem.customer_sku.ilike(like),
                OrderItem.product_code.ilike(like),
                OrderItem.product_name.ilike(like),
                OrderItem.supplier_name.ilike(like),
                OrderItem.customer_name.ilike(like),
                OrderItem.payment_term.ilike(like),
                OrderItem.factory_payment_note.ilike(like),
            )
        )

    orders = query.all()
    today = date.today()
    show_unit, show_total = can_view_price(user, db)
    can_edit = can_edit_field(user, "factory_payment_status")

    paid_count = 0
    planned_count = 0
    overdue_count = 0
    due_soon_count = 0
    unscheduled_count = 0
    active_count = 0
    archived_count = 0
    payment_archived_count = 0
    cod_count = 0
    monthly_count = 0
    deposit_balance_count = 0
    anomaly_count = 0
    paid_amount = 0.0
    unpaid_amount = 0.0
    overdue_amount = 0.0

    rows = []
    for o in orders:
        fp_status = o.factory_payment_status or "unscheduled"
        fp_type = o.factory_payment_type or "cod"
        fp_archived = bool(o.factory_payment_archived)
        light = compute_factory_payment_light(o, today)
        is_overdue = fp_status == "planned" and light["light"] == "red"
        is_due_soon = fp_status == "planned" and light["light"] == "yellow"
        is_anomaly = (not fp_archived) and (light["light"] in ("red", "yellow"))
        amt = float(o.factory_invoice_amount) if o.factory_invoice_amount is not None else (
            float(o.total_amount) if o.total_amount is not None else 0.0
        )

        if o.is_archived:
            archived_count += 1
        else:
            active_count += 1
        if fp_archived:
            payment_archived_count += 1
        if is_anomaly:
            anomaly_count += 1

        # 未归档付款范围下统计核心 KPI（当切到 archived 或 all 时也保持清晰统计）
        if payment_archived == "active" and fp_archived:
            continue
        if payment_archived == "archived" and not fp_archived:
            continue

        if fp_type == "cod":
            cod_count += 1
        elif fp_type == "monthly":
            monthly_count += 1
        else:
            deposit_balance_count += 1

        if fp_status == "paid":
            paid_count += 1
            paid_amount += amt
        elif fp_status == "planned":
            planned_count += 1
            unpaid_amount += amt
            if is_overdue:
                overdue_count += 1
                overdue_amount += amt
            elif is_due_soon:
                due_soon_count += 1
        else:
            unscheduled_count += 1
            unpaid_amount += amt

        if payment_type != "all" and fp_type != payment_type:
            continue
        if status == "overdue" and not is_overdue:
            continue
        if status == "planned" and fp_status != "planned":
            continue
        if status == "unscheduled" and fp_status != "unscheduled":
            continue
        if status == "paid" and fp_status != "paid":
            continue

        docs_ms = next((m for m in o.milestones if m.stage_key == "shipping_docs"), None)
        base_dt = get_base_delivery_date(o)
        rule_hint = ""
        if fp_type in ("monthly", "deposit_balance") and o.warehouse_in_date and o.factory_payment_credit_days:
            _, _, rule_hint = calculate_monthly_schedule(o.warehouse_in_date, o.factory_payment_credit_days)

        rows.append(
            {
                "id": o.id,
                "department": o.department,
                "customer_name": o.customer_name,
                "supplier_name": o.supplier_name,
                "factory_code": o.factory_code,
                "contract_no": o.contract_no,
                "po_contract_no": o.po_contract_no,
                "line_no": o.line_no or 1,
                "product_code": o.product_code,
                "customer_sku": o.customer_sku,
                "product_name": o.product_name,
                "merchandiser_name": o.merchandiser_name,
                "order_qty": o.order_qty,
                "currency": o.currency or "RMB",
                "payment_term": o.payment_term or "",
                "price_visible": show_unit or show_total,
                "total_amount": o.total_amount if show_total else None,
                "base_delivery_date": base_dt.isoformat() if base_dt else None,
                "factory_delivery_date": o.factory_delivery_date.isoformat() if o.factory_delivery_date else None,
                "shipping_docs_done": bool(docs_ms and docs_ms.status == "done"),
                "shipping_docs_date": (
                    docs_ms.actual_date.isoformat() if docs_ms and docs_ms.actual_date else None
                ),
                "is_archived": o.is_archived,
                "factory_payment_type": fp_type,
                "factory_payment_type_label": FACTORY_PAYMENT_TYPE_LABELS.get(fp_type, "带款提货"),
                "factory_payment_credit_days": o.factory_payment_credit_days,
                "warehouse_in_date": o.warehouse_in_date.isoformat() if o.warehouse_in_date else None,
                "factory_payment_due_date": (
                    o.factory_payment_due_date.isoformat() if o.factory_payment_due_date else None
                ),
                "factory_deposit_paid": bool(o.factory_deposit_paid),
                "factory_deposit_date": (
                    o.factory_deposit_date.isoformat() if o.factory_deposit_date else None
                ),
                "factory_deposit_amount": o.factory_deposit_amount if show_total else None,
                "factory_invoice_amount": o.factory_invoice_amount if show_total else None,
                "factory_payment_status": fp_status,
                "factory_payment_planned_date": (
                    o.factory_payment_planned_date.isoformat() if o.factory_payment_planned_date else None
                ),
                "factory_payment_date": (
                    o.factory_payment_date.isoformat() if o.factory_payment_date else None
                ),
                "factory_payment_note": o.factory_payment_note or "",
                "factory_payment_archived": fp_archived,
                "schedule_rule_hint": rule_hint,
                "factory_payment_light": light,
                "is_overdue": is_overdue,
                "can_edit_factory_payment": can_edit,
                "_sort_key": (
                    0 if is_overdue else (1 if fp_status == "planned" else (2 if fp_status == "unscheduled" else 3)),
                    o.factory_payment_planned_date or date(2099, 12, 31)
                    if fp_status == "planned"
                    else (
                        date(2099, 12, 31)
                        if fp_status == "paid"
                        else (base_dt or date(2099, 12, 31))
                    ),
                    -(o.factory_payment_date.toordinal() if fp_status == "paid" and o.factory_payment_date else 0),
                    o.id,
                ),
            }
        )

    rows.sort(key=lambda r: r["_sort_key"])
    for r in rows:
        r.pop("_sort_key", None)

    return {
        "summary": {
            "total_count": paid_count + planned_count + unscheduled_count,
            "active_count": active_count,
            "archived_count": archived_count,
            "payment_archived_count": payment_archived_count,
            "overdue_count": overdue_count,
            "planned_count": planned_count,
            "due_soon_count": due_soon_count,
            "unscheduled_count": unscheduled_count,
            "paid_count": paid_count,
            "cod_count": cod_count,
            "monthly_count": monthly_count,
            "deposit_balance_count": deposit_balance_count,
            "anomaly_count": anomaly_count,
            "price_visible": show_total,
            "paid_amount": round(paid_amount, 2) if show_total else None,
            "unpaid_amount": round(unpaid_amount, 2) if show_total else None,
            "overdue_amount": round(overdue_amount, 2) if show_total else None,
        },
        "suppliers": all_suppliers,
        "can_edit": can_edit,
        "items": rows,
    }


# ======================== 9. 供应商分级与交付评分 ========================
@app.get("/api/suppliers")
def list_suppliers(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    if user.role in ("qa", "finance"):
        raise HTTPException(status_code=403, detail="当前岗位不涉及供方评级档案")
    sups = db.query(Supplier).order_by(Supplier.reliability_tier.asc(), Supplier.delivery_score.desc()).all()
    items = []
    for s in sups:
        q = db.query(OrderItem).filter(OrderItem.supplier_name == s.name)
        if user.role == "sales":
            q = q.filter(OrderItem.department == user.department)
        orders = q.all()
        # 业务角色按分司隔离，仅显示本分司有订单往来的供应商
        if user.role == "sales" and len(orders) == 0:
            continue
        active_cnt = sum(1 for o in orders if not o.is_archived)
        red_cnt = sum(1 for o in orders if not o.is_archived and any(a.status == "open" and a.severity == "red" for a in o.alerts))
        items.append({
            "id": s.id,
            "name": s.name,
            "factory_code": s.factory_code,
            "contact_name": s.contact_name,
            "contact_phone": s.contact_phone,
            "reliability_tier": s.reliability_tier,
            "delivery_score": s.delivery_score,
            "notes": s.notes,
            "total_orders": len(orders),
            "active_orders": active_cnt,
            "red_orders": red_cnt,
        })
    return {"items": items}


@app.patch("/api/suppliers/{sup_id}")
def update_supplier(
    sup_id: int,
    patch: dict[str, Any],
    user: User = Depends(require_roles("admin", "supply_manager", "merchandiser")),
    db: Session = Depends(get_db),
):
    sup = db.query(Supplier).filter(Supplier.id == sup_id).first()
    if not sup:
        raise HTTPException(status_code=404, detail="供应商不存在")
    for f in ("factory_code", "contact_name", "contact_phone", "reliability_tier", "delivery_score", "notes"):
        if f in patch:
            setattr(sup, f, patch[f])
    db.commit()
    return {"ok": True}


# ======================== 10. 用户管理 & 系统设置 ========================
class UserCreateReq(BaseModel):
    username: str
    full_name: str
    password: Optional[str] = None
    role: str
    department: str = "ALL"
    title: str = ""
    employee_no: str = ""


@app.get("/api/users")
def list_users(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    users = db.query(User).order_by(User.id.asc()).all()
    # 非管理员仅返回基础姓名/部门/角色清单供下拉指派责任人
    return {"items": [_serialize_user(u, include_token=False) for u in users]}


@app.post("/api/users")
def create_user(body: UserCreateReq, user: User = Depends(require_roles("admin")), db: Session = Depends(get_db)):
    if db.query(User).filter(User.username == body.username.strip()).first():
        raise HTTPException(status_code=400, detail="登录账号已存在")
    u = User(
        username=body.username.strip(),
        full_name=body.full_name.strip(),
        password_hash=hash_password(body.password or get_initial_password()),
        role=body.role,
        department=body.department,
        title=body.title,
        employee_no=body.employee_no,
        api_token=generate_api_token(),
        is_active=True,
    )
    db.add(u)
    db.commit()
    db.refresh(u)
    return _serialize_user(u)


@app.patch("/api/users/{uid}")
def update_user(uid: int, patch: dict[str, Any], user: User = Depends(require_roles("admin")), db: Session = Depends(get_db)):
    u = db.query(User).filter(User.id == uid).first()
    if not u:
        raise HTTPException(status_code=404, detail="用户不存在")
    for f in ("full_name", "role", "department", "title", "is_active"):
        if f in patch:
            setattr(u, f, patch[f])
    if patch.get("reset_password"):
        u.password_hash = hash_password(str(patch["reset_password"]))
    db.commit()
    return _serialize_user(u)


@app.get("/api/settings")
def get_settings(user: User = Depends(require_roles("admin", "supply_manager", "merchandiser")), db: Session = Depends(get_db)):
    rows = db.query(SystemSetting).all()
    return {r.key: r.value for r in rows}


@app.put("/api/settings")
def put_settings(body: dict[str, str], user: User = Depends(require_roles("admin", "supply_manager")), db: Session = Depends(get_db)):
    for k, v in body.items():
        row = db.query(SystemSetting).filter(SystemSetting.key == k).first()
        if row:
            row.value = str(v)
            row.updated_by = user.full_name
        else:
            db.add(SystemSetting(key=k, value=str(v), updated_by=user.full_name))
    db.commit()
    return {"ok": True}
