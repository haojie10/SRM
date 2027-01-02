"""节点计划日倒推、红黄绿警示自动扫描与企微每日异常日报引擎"""
from __future__ import annotations

from datetime import date, datetime, timedelta
from typing import Optional
import httpx
from sqlalchemy.orm import Session

from config import settings
from models import (
    CustomerTemplate,
    OrderAlert,
    OrderItem,
    OrderMilestone,
    PendingStaging,
    SystemSetting,
    User,
)

# 系统内置标准 12 节点模板（合同回签与出运交单由财务确认；工艺单分“业务提供+路径”与“跟单发工厂”两步）
DEFAULT_STAGES = [
    {"key": "contract_sign", "name": "合同回签", "enabled": True, "anchor": "order_date", "offset_days": 3, "owner_role": "finance", "owner_default": "", "sort_order": 1},
    {"key": "artwork_provide", "name": "工艺单提供", "enabled": True, "anchor": "etd", "offset_days": -40, "owner_role": "sales", "owner_default": "对应业务", "sort_order": 2},
    {"key": "artwork_send_factory", "name": "工艺单发工厂", "enabled": True, "anchor": "etd", "offset_days": -39, "owner_role": "merchandiser", "owner_default": "", "sort_order": 3},
    {"key": "pre_sample", "name": "产前样确认", "enabled": True, "anchor": "etd", "offset_days": -35, "owner_role": "qa", "owner_default": "", "sort_order": 4},
    {"key": "lab_test", "name": "第三方检测", "enabled": True, "anchor": "etd", "offset_days": -30, "owner_role": "qa", "owner_default": "", "sort_order": 5},
    {"key": "material_ready", "name": "物料齐套", "enabled": True, "anchor": "etd", "offset_days": -30, "owner_role": "merchandiser", "owner_default": "", "sort_order": 6},
    {"key": "production_start", "name": "大货上线", "enabled": True, "anchor": "etd", "offset_days": -25, "owner_role": "merchandiser", "owner_default": "", "sort_order": 7},
    {"key": "bulk_sample", "name": "大货样确认", "enabled": True, "anchor": "etd", "offset_days": -12, "owner_role": "qa", "owner_default": "", "sort_order": 8},
    {"key": "goods_ready", "name": "工厂完货", "enabled": True, "anchor": "etd", "offset_days": -7, "owner_role": "merchandiser", "owner_default": "", "sort_order": 9},
    {"key": "inspection", "name": "验货报告", "enabled": True, "anchor": "etd", "offset_days": -5, "owner_role": "qa", "owner_default": "", "sort_order": 10},
    {"key": "shipping_docs", "name": "出运交单", "enabled": True, "anchor": "etd", "offset_days": 3, "owner_role": "finance", "owner_default": "", "sort_order": 11},
    {"key": "payment", "name": "货款结算", "enabled": True, "anchor": "etd", "offset_days": 15, "owner_role": "finance", "owner_default": "", "sort_order": 12},
]

ROLE_DEFAULT_OWNERS = {
    "merchandiser": "跟单",
    "supply_manager": "供管经理",
    "qa": "品质(QA)",
    "finance": "财务",
    "sales": "对应业务",
    "admin": "管理层",
}


def get_default_owner_name(db: Optional[Session], role: str) -> str:
    """按岗位从当前用户表动态取默认责任人姓名（不在代码里硬编码个人姓名）"""
    if db is not None and role != "sales":
        u = (
            db.query(User)
            .filter(User.role == role, User.is_active == True)
            .order_by(User.id.asc())
            .first()
        )
        if u and u.full_name:
            return u.full_name
    return ROLE_DEFAULT_OWNERS.get(role, "跟单")


def get_base_delivery_date(order: OrderItem) -> Optional[date]:
    """基准交期规则：有 ETD 用 ETD，无 ETD 用工厂交期倒推"""
    return order.etd or order.factory_delivery_date


def get_template_for_customer(db: Session, customer_name: str) -> list[dict]:
    if customer_name:
        tpl = db.query(CustomerTemplate).filter(CustomerTemplate.customer_code == customer_name).first()
        if tpl and tpl.stages_config:
            return tpl.stages_config
        # 模糊匹配（如 EU-A01 匹配 EU-A01（拼柜客户））
        all_tpls = db.query(CustomerTemplate).all()
        for t in all_tpls:
            if not t.is_default and (t.customer_code in customer_name or customer_name in t.customer_code):
                if t.stages_config:
                    return t.stages_config
    default_tpl = db.query(CustomerTemplate).filter(CustomerTemplate.is_default == True).first()
    if default_tpl and default_tpl.stages_config:
        return default_tpl.stages_config
    return DEFAULT_STAGES


def build_milestones_for_order(db: Session, order: OrderItem, template_stages: Optional[list[dict]] = None) -> list[OrderMilestone]:
    """按客户模板和基准交期生成订单节点计划日"""
    stages = template_stages or get_template_for_customer(db, order.customer_name)
    base_dt = get_base_delivery_date(order)
    ord_dt = order.order_date or date.today()
    created: list[OrderMilestone] = []

    for st in stages:
        if not st.get("enabled", True):
            continue
        key = st["key"]
        anchor = st.get("anchor", "etd")
        offset = int(st.get("offset_days", 0))
        planned: Optional[date] = None
        if anchor == "order_date":
            planned = ord_dt + timedelta(days=offset)
        elif base_dt:
            planned = base_dt + timedelta(days=offset)

        # 若合同明确写了工艺单预计日，优先采纳为“工艺单提供”计划日，发工厂顺延 1 天
        if key == "artwork_provide" and order.artwork_plan_date:
            planned = order.artwork_plan_date
        elif key == "artwork_send_factory" and order.artwork_plan_date:
            planned = order.artwork_plan_date + timedelta(days=1)

        owner_role = st.get("owner_role", "merchandiser")
        owner_name = st.get("owner_default") or get_default_owner_name(db, owner_role)
        if owner_role == "merchandiser" and order.merchandiser_name:
            owner_name = order.merchandiser_name
        elif owner_role == "sales":
            owner_name = order.sales_owner or f"{order.department}业务"

        status = "pending"
        # 不需要第三方检测的订单默认标记无需测试(na)，品质随时可改为开启
        if key == "lab_test" and not order.requires_lab_test:
            status = "na"

        ms = OrderMilestone(
            order_item_id=order.id,
            stage_key=key,
            stage_name=st["name"],
            sort_order=int(st.get("sort_order", 0)),
            owner_role=owner_role,
            owner_name=owner_name,
            planned_date=planned,
            status=status,
        )
        db.add(ms)
        created.append(ms)
    return created


def recalculate_single_milestone(db: Session, order: OrderItem, ms: OrderMilestone) -> Optional[date]:
    """按当前基准交期与客户模板重算单个未完成节点的计划日（用于解除手调锁定时恢复跟随模板）"""
    if ms.status in ("done", "na"):
        return ms.planned_date
    provide_ms = next((m for m in order.milestones if m.stage_key == "artwork_provide"), None)
    if ms.stage_key == "artwork_send_factory" and provide_ms and provide_ms.status == "done":
        provide_date = provide_ms.actual_date or (provide_ms.updated_at.date() if provide_ms.updated_at else date.today())
        ms.planned_date = provide_date + timedelta(days=1)
        return ms.planned_date

    stages = {s["key"]: s for s in get_template_for_customer(db, order.customer_name)}
    st = stages.get(ms.stage_key)
    if not st:
        return ms.planned_date

    anchor = st.get("anchor", "etd")
    offset = int(st.get("offset_days", 0))
    if anchor == "order_date":
        ord_dt = order.order_date or date.today()
        ms.planned_date = ord_dt + timedelta(days=offset)
    else:
        base_dt = get_base_delivery_date(order)
        if base_dt:
            ms.planned_date = base_dt + timedelta(days=offset)
    return ms.planned_date


def recalculate_planned_dates(db: Session, order: OrderItem, force_all: bool = False) -> dict:
    """ETD 或工厂交期变更后重算未完成节点的计划日。

    - force_all=False（默认）：保护跟单/人工已手调锁定（is_manual_date=True）的节点不被覆盖，仅自动重算未手调节点，
      并检测手调节点是否与新基准交期冲突（倒挂或落后于新模板日）。
    - force_all=True（跟单主动一键重算）：全部未完成且锚点为 ETD 的节点按新基准交期重算，并解除手调锁定。
    """
    result = {
        "updated_stages": [],
        "preserved_manual_stages": [],
        "conflict_stages": [],
        "behind_template_stages": [],
    }
    stages = {s["key"]: s for s in get_template_for_customer(db, order.customer_name)}
    base_dt = get_base_delivery_date(order)
    if not base_dt:
        return result
    provide_ms = next((m for m in order.milestones if m.stage_key == "artwork_provide"), None)
    for ms in order.milestones:
        if ms.status in ("done", "na"):
            continue
        # 业务已提供工艺单时，“工艺单发工厂”截止日锁定为提供日 + 1 天，不再被 ETD 倒推覆盖
        if ms.stage_key == "artwork_send_factory" and provide_ms and provide_ms.status == "done":
            provide_date = provide_ms.actual_date or (provide_ms.updated_at.date() if provide_ms.updated_at else date.today())
            ms.planned_date = provide_date + timedelta(days=1)
            continue
        st = stages.get(ms.stage_key)
        if not st or st.get("anchor", "etd") != "etd":
            continue

        offset = int(st.get("offset_days", 0))
        template_date = base_dt + timedelta(days=offset)

        if ms.is_manual_date and not force_all:
            result["preserved_manual_stages"].append(ms.stage_name)
            if ms.planned_date:
                if offset < 0 and ms.planned_date > base_dt:
                    result["conflict_stages"].append(f"{ms.stage_name}({ms.planned_date.isoformat()})")
                elif offset < 0 and ms.planned_date > template_date:
                    result["behind_template_stages"].append(f"{ms.stage_name}({ms.planned_date.isoformat()})")
            continue

        ms.planned_date = template_date
        if force_all and ms.is_manual_date:
            ms.is_manual_date = False
        result["updated_stages"].append(ms.stage_name)
    return result


def handle_delivery_date_change(
    db: Session,
    order: OrderItem,
    old_etd: Optional[date],
    old_factory_date: Optional[date],
    actor_name: str,
) -> dict:
    """ETD 或工厂交期变更后的统一联动：
    1. 未手调节点自动重算，已手调锁定节点保留原日期；
    2. 二次修改 ETD（或首次补填 ETD 但存在已手调节点，或无 ETD 时修改工厂交期）时，
       向负责跟单挂出「ETD/交期变更待复核」警示（倒挂或提前导致手调排期偏晚直接升红灯）。
    """
    recalc = recalculate_planned_dates(db, order, force_all=False)
    etd_changed = old_etd != order.etd
    factory_changed = old_factory_date != order.factory_delivery_date

    # 判断本次实际触发基准日变化的维度
    if etd_changed:
        is_first_etd_fill = old_etd is None and order.etd is not None
        # 首次补填 ETD 且没有任何手调锁定节点时，直接自动排期，不额外打扰跟单
        if is_first_etd_fill and not recalc["preserved_manual_stages"]:
            return recalc
        label = "外销 ETD"
        old_dt, new_dt = old_etd, order.etd
    elif factory_changed and not order.etd:
        is_first_factory_fill = old_factory_date is None and order.factory_delivery_date is not None
        if is_first_factory_fill and not recalc["preserved_manual_stages"]:
            return recalc
        label = "工厂交期"
        old_dt, new_dt = old_factory_date, order.factory_delivery_date
    else:
        return recalc

    old_str = old_dt.isoformat() if old_dt else "空"
    new_str = new_dt.isoformat() if new_dt else "空"
    old_base = old_etd or old_factory_date
    new_base = get_base_delivery_date(order)
    is_earlier = bool(old_base and new_base and new_base < old_base)
    day_diff_note = ""
    if old_base and new_base and old_base != new_base:
        diff = (new_base - old_base).days
        day_diff_note = f"（提前 {-diff} 天）" if diff < 0 else f"（推迟 {diff} 天）"

    conflict_stages = recalc["conflict_stages"]
    behind_stages = recalc["behind_template_stages"]
    preserved = recalc["preserved_manual_stages"]
    updated = recalc["updated_stages"]

    if conflict_stages:
        severity = "red"
        title = f"{label}变更导致手调排期倒挂（需跟单立即复核）"
    elif is_earlier and (behind_stages or preserved):
        severity = "red"
        title = f"{label}提前且存在手调节点（需跟单复核排期）"
    else:
        severity = "yellow"
        title = f"{label}已变更（{old_str} → {new_str}），请跟单复核排期"

    desc_parts = [f"{actor_name} 将{label}从 {old_str} 变更为 {new_str}{day_diff_note}。"]
    if conflict_stages:
        desc_parts.append(f"⚠️ 严重冲突：以下手调节点计划日已晚于新基准交期：{', '.join(conflict_stages)}。")
    if preserved:
        desc_parts.append(f"已保护保留 {len(preserved)} 个手调锁定节点未覆写：{'、'.join(preserved)}。")
    if updated:
        desc_parts.append(f"其余 {len(updated)} 个未手调节点已按模板自动重算。")
    desc_parts.append("请跟单核对工厂排期后，选择「确认保留原排期并关闭警示」或点击「按最新交期一键重算未完成节点」。")

    _ensure_open_alert(
        db,
        order,
        alert_type="etd_changed_review",
        stage_key="etd",
        severity=severity,
        title=title,
        description=" ".join(desc_parts),
        owner_role="merchandiser",
        owner_name=order.merchandiser_name or get_default_owner_name(db, "merchandiser"),
    )
    return recalc


def _artwork_send_urgency(provide_ms: OrderMilestone, today: Optional[date] = None) -> tuple[bool, int, date]:
    """计算业务闭环工艺单后，跟单发工厂是否已超 1 天（返回 is_over_one_day, days_elapsed, provide_date）"""
    today = today or date.today()
    provide_date = provide_ms.actual_date or (provide_ms.updated_at.date() if provide_ms.updated_at else today)
    days_elapsed = (today - provide_date).days
    hours_since_update = (
        (datetime.utcnow() - provide_ms.updated_at).total_seconds() / 3600.0
        if provide_ms.updated_at
        else 0.0
    )
    # 超过 1 天判定：实际提供日距今 > 1 天，或实际提供日早于今天且闭环满 24 小时
    is_over_one_day = (days_elapsed > 1) or (days_elapsed >= 1 and hours_since_update > 24.0)
    return is_over_one_day, max(days_elapsed, 0), provide_date


def compute_milestone_traffic_light(
    ms: OrderMilestone,
    today: Optional[date] = None,
    all_milestones: Optional[list[OrderMilestone]] = None,
) -> dict:
    """计算单个节点的红黄绿灯态（供 monday.com 全格填色胶囊渲染）"""
    today = today or date.today()
    if ms.status == "na":
        return {"light": "gray", "label": "无需", "days_diff": None}
    if ms.status == "done":
        return {
            "light": "green",
            "label": ms.actual_date.strftime("%m/%d 完成") if ms.actual_date else "已完成",
            "days_diff": 0,
        }
    if ms.status == "issue":
        return {"light": "red", "label": ms.note[:10] if ms.note else "异常待闭环", "days_diff": -99}

    # 第二步“工艺单发工厂”联动第一步“工艺单提供”的闭环状态与 1 天红灯升级规则
    if ms.stage_key == "artwork_send_factory" and all_milestones is not None:
        provide_ms = next((m for m in all_milestones if m.stage_key == "artwork_provide"), None)
        if provide_ms:
            if provide_ms.status not in ("done", "na"):
                return {"light": "gray", "label": "待业务提供", "days_diff": None}
            if provide_ms.status == "done":
                is_over_one_day, days_elapsed, _ = _artwork_send_urgency(provide_ms, today)
                if is_over_one_day:
                    return {"light": "red", "label": f"超{max(days_elapsed, 1)}天未发厂", "days_diff": -max(days_elapsed, 1)}
                return {"light": "yellow", "label": "待发工厂", "days_diff": 0}

    if not ms.planned_date:
        return {"light": "gray", "label": "未排期", "days_diff": None}

    delta = (ms.planned_date - today).days
    if delta < 0:
        return {"light": "red", "label": f"逾期 {-delta}天", "days_diff": delta}
    if delta <= 3:
        return {"light": "yellow", "label": f"临期 {delta}天" if delta > 0 else "今日截止", "days_diff": delta}
    return {"light": "idle", "label": ms.planned_date.strftime("%m/%d 计划"), "days_diff": delta}


def _ensure_open_alert(
    db: Session,
    order: OrderItem,
    alert_type: str,
    stage_key: str,
    severity: str,
    title: str,
    description: str,
    owner_role: str,
    owner_name: str,
) -> OrderAlert:
    existing = (
        db.query(OrderAlert)
        .filter(
            OrderAlert.order_item_id == order.id,
            OrderAlert.alert_type == alert_type,
            OrderAlert.stage_key == stage_key,
            OrderAlert.status == "open",
        )
        .first()
    )
    if existing:
        existing.severity = severity
        existing.title = title
        existing.description = description
        return existing

    alert = OrderAlert(
        order_item_id=order.id,
        alert_type=alert_type,
        stage_key=stage_key,
        severity=severity,
        title=title,
        description=description,
        owner_role=owner_role,
        owner_name=owner_name,
        status="open",
    )
    db.add(alert)
    return alert


def refresh_order_alerts(db: Session, order: OrderItem) -> None:
    """扫描单个订单并同步自动警示（不自动关闭特采/异常，必须由责任人显式关闭；仅当节点已正常完成时自动消灯逾期提醒）"""
    if order.is_archived:
        return
    today = date.today()

    # 1. 检查合同下达前审核结果（第一道品质控点；若已显式闭环过则不再重复拉起）
    qa_owner_default = get_default_owner_name(db, "qa")
    merch_owner_default = get_default_owner_name(db, "merchandiser")
    if order.pre_contract_audit_result and order.pre_contract_audit_result not in ("合格", "PASS"):
        already_closed_pre_audit = (
            db.query(OrderAlert)
            .filter(
                OrderAlert.order_item_id == order.id,
                OrderAlert.alert_type == "qa_special",
                OrderAlert.stage_key == "pre_contract_audit",
                OrderAlert.status == "closed",
            )
            .first()
        )
        if not already_closed_pre_audit:
            order.is_special_concession = True
            _ensure_open_alert(
                db,
                order,
                alert_type="qa_special",
                stage_key="pre_contract_audit",
                severity="red",
                title="下合同前未合格/特采下单",
                description=f"采购合同产品审核结果为「{order.pre_contract_audit_result}」，需品质确认并闭环特采。",
                owner_role="qa",
                owner_name=qa_owner_default,
            )

    # 2. 检查特采标志（大货生产前未过测/产前样未过“带病下行”）
    if order.is_special_concession:
        _ensure_open_alert(
            db,
            order,
            alert_type="qa_special",
            stage_key="special_concession",
            severity="red",
            title="特采/带病下行待关闭",
            description=order.qc_notes or "订单标记为特采或测试/产前样未过即推进，须由品质负责人跟进闭环。",
            owner_role="qa",
            owner_name=qa_owner_default,
        )

    # 3. 验货不合格
    if order.inspection_status == "failed":
        _ensure_open_alert(
            db,
            order,
            alert_type="qc_failed",
            stage_key="inspection",
            severity="red",
            title="验货不合格待整改复验",
            description=order.qc_notes or "QC 验货结果为不合格，需品质跟进整改并重新上传合格验货报告路径。",
            owner_role="qa",
            owner_name=qa_owner_default,
        )

    # 4. ETD 缺失提醒（交由业务维护）
    if not order.etd:
        _ensure_open_alert(
            db,
            order,
            alert_type="etd_missing",
            stage_key="etd",
            severity="yellow",
            title="未填外销 ETD（暂按工厂交期倒推）",
            description="请本分司业务确认客户外销 ETD 并填回系统。",
            owner_role="sales",
            owner_name=order.sales_owner or f"{order.department}业务",
        )
    else:
        # 已填 ETD 时自动消掉缺失提醒
        missing_alerts = (
            db.query(OrderAlert)
            .filter(
                OrderAlert.order_item_id == order.id,
                OrderAlert.alert_type == "etd_missing",
                OrderAlert.status == "open",
            )
            .all()
        )
        for a in missing_alerts:
            a.status = "closed"
            a.close_note = f"已补充 ETD: {order.etd.isoformat()}"
            a.closed_by = "系统自动闭环"
            a.closed_at = datetime.utcnow()

    # 5. 工艺单两步联动：业务闭环「工艺单提供」后立即催促跟单发工厂，超过 1 天升级为红灯警示
    provide_ms = next((m for m in order.milestones if m.stage_key == "artwork_provide"), None)
    send_ms = next((m for m in order.milestones if m.stage_key == "artwork_send_factory"), None)
    artwork_handoff_managed = False
    if provide_ms and send_ms:
        if send_ms.status in ("done", "na"):
            open_send_alerts = (
                db.query(OrderAlert)
                .filter(
                    OrderAlert.order_item_id == order.id,
                    OrderAlert.alert_type == "artwork_send_pending",
                    OrderAlert.status == "open",
                )
                .all()
            )
            for a in open_send_alerts:
                a.status = "closed"
                a.close_note = "跟单已完成「工艺单发工厂」"
                a.closed_by = send_ms.updated_by or "系统自动闭环"
                a.closed_at = datetime.utcnow()
        elif provide_ms.status == "done":
            artwork_handoff_managed = True
            is_over_one_day, days_elapsed, provide_date = _artwork_send_urgency(provide_ms, today)
            send_ms.planned_date = provide_date + timedelta(days=1)
            path_tip = f"（路径：{order.artwork_path}）" if order.artwork_path else ""
            if is_over_one_day:
                severity = "red"
                title = f"工艺单已提供超 {max(days_elapsed, 1)} 天，跟单尚未发送工厂"
                desc = f"业务已于 {provide_date.isoformat()} 提供工艺单{path_tip}，已超过 1 天未发工厂，请跟单立即发送并闭环。"
            else:
                severity = "yellow"
                title = "业务已提供工艺单，请跟单尽快发送工厂"
                desc = f"业务已于 {provide_date.isoformat()} 提供工艺单{path_tip}，请跟单 1 天内发送工厂并闭环（超 1 天自动升红灯）。"
            _ensure_open_alert(
                db,
                order,
                alert_type="artwork_send_pending",
                stage_key="artwork_send_factory",
                severity=severity,
                title=title,
                description=desc,
                owner_role="merchandiser",
                owner_name=send_ms.owner_name or order.merchandiser_name or merch_owner_default,
            )
        else:
            # 第一步尚未完成时，不提前催跟单发工厂；若第一步被撤回则清掉旧催发警示
            artwork_handoff_managed = True
            stale_send_alerts = (
                db.query(OrderAlert)
                .filter(
                    OrderAlert.order_item_id == order.id,
                    OrderAlert.stage_key == "artwork_send_factory",
                    OrderAlert.alert_type.in_(["artwork_send_pending", "overdue"]),
                    OrderAlert.status == "open",
                )
                .all()
            )
            for a in stale_send_alerts:
                a.status = "closed"
                a.close_note = "业务尚未完成工艺单提供，暂不催发工厂"
                a.closed_by = "系统自动闭环"
                a.closed_at = datetime.utcnow()

    # 6. 遍历节点检查逾期/临期/合同未回签
    for ms in order.milestones:
        if ms.stage_key == "artwork_send_factory" and artwork_handoff_managed and ms.status not in ("done", "na", "issue"):
            # 已由上方两步工艺单联动逻辑托管，避免重复生成普通逾期警示
            continue
        if ms.status in ("done", "na"):
            # 节点完成，自动闭环其逾期/临期警示
            done_alerts = (
                db.query(OrderAlert)
                .filter(
                    OrderAlert.order_item_id == order.id,
                    OrderAlert.stage_key == ms.stage_key,
                    OrderAlert.alert_type.in_(["overdue", "contract_unsigned", "artwork_send_pending"]),
                    OrderAlert.status == "open",
                )
                .all()
            )
            for a in done_alerts:
                a.status = "closed"
                a.close_note = f"节点「{ms.stage_name}」已完成"
                a.closed_by = ms.updated_by or "系统自动闭环"
                a.closed_at = datetime.utcnow()
            continue

        if ms.status == "issue":
            _ensure_open_alert(
                db,
                order,
                alert_type="qa_lab_test" if ms.stage_key == "lab_test" else "overdue",
                stage_key=ms.stage_key,
                severity="red",
                title=f"「{ms.stage_name}」标记异常",
                description=ms.note or "该节点存在阻塞异常，请责任人处理后关闭。",
                owner_role=ms.owner_role,
                owner_name=ms.owner_name or get_default_owner_name(db, ms.owner_role),
            )
            continue

        if not ms.planned_date:
            continue
        # 非主看板闭环节点（大货样/货款结算）不自动产生被动逾期警示，避免阻塞出运交单后的归档闭环
        if ms.stage_key in ("bulk_sample", "payment"):
            continue
        delta = (ms.planned_date - today).days
        if delta < 0:
            a_type = "contract_unsigned" if ms.stage_key == "contract_sign" else "overdue"
            title = (
                f"采购合同逾期 {-delta} 天未回签"
                if ms.stage_key == "contract_sign"
                else f"「{ms.stage_name}」已逾期 {-delta} 天"
            )
            owner_name = ms.owner_name or get_default_owner_name(db, ms.owner_role)
            if ms.stage_key == "contract_sign":
                desc = f"计划日 {ms.planned_date.isoformat()}，请跟单催工厂回签合同并提交财务，由财务（{owner_name}）收到核对后在系统确认闭环。"
            elif ms.stage_key == "shipping_docs":
                desc = f"计划日 {ms.planned_date.isoformat()}，请跟单集齐出运单据提交财务，由财务（{owner_name}）核对后在系统关闭交单。"
            else:
                desc = f"计划日 {ms.planned_date.isoformat()}，当前尚未完成，责任人：{owner_name}。"
            _ensure_open_alert(
                db,
                order,
                alert_type=a_type,
                stage_key=ms.stage_key,
                severity="red",
                title=title,
                description=desc,
                owner_role=ms.owner_role,
                owner_name=owner_name,
            )
            if ms.stage_key == "contract_sign":
                # 合同回签由临期(overdue)升级为逾期未回签(contract_unsigned)时，关闭旧的临期记录避免并存
                stale_yellow = (
                    db.query(OrderAlert)
                    .filter(
                        OrderAlert.order_item_id == order.id,
                        OrderAlert.stage_key == ms.stage_key,
                        OrderAlert.alert_type == "overdue",
                        OrderAlert.status == "open",
                    )
                    .all()
                )
                for a in stale_yellow:
                    a.status = "closed"
                    a.close_note = "已升级为合同逾期未回签警示"
                    a.closed_by = "系统自动闭环"
                    a.closed_at = datetime.utcnow()
        elif delta <= 3:
            owner_name = ms.owner_name or get_default_owner_name(db, ms.owner_role)
            if ms.stage_key == "contract_sign":
                yellow_desc = f"计划日 {ms.planned_date.isoformat()}，请跟单尽快回收合同提交财务，由财务（{owner_name}）收齐后确认闭环。"
            elif ms.stage_key == "shipping_docs":
                yellow_desc = f"计划日 {ms.planned_date.isoformat()}，请跟单尽快集齐出运单据提交财务，由财务（{owner_name}）核对后关闭交单。"
            else:
                yellow_desc = f"计划日 {ms.planned_date.isoformat()}，请每日盯防推进。"
            _ensure_open_alert(
                db,
                order,
                alert_type="overdue",
                stage_key=ms.stage_key,
                severity="yellow",
                title=f"「{ms.stage_name}」临期（剩余 {delta} 天）",
                description=yellow_desc,
                owner_role=ms.owner_role,
                owner_name=owner_name,
            )
            if ms.stage_key == "contract_sign":
                stale_unsigned = (
                    db.query(OrderAlert)
                    .filter(
                        OrderAlert.order_item_id == order.id,
                        OrderAlert.stage_key == ms.stage_key,
                        OrderAlert.alert_type == "contract_unsigned",
                        OrderAlert.status == "open",
                    )
                    .all()
                )
                for a in stale_unsigned:
                    a.status = "closed"
                    a.close_note = f"计划日调整为 {ms.planned_date.isoformat()}，已降级为临期提醒"
                    a.closed_by = "系统自动闭环"
                    a.closed_at = datetime.utcnow()
        else:
            # 改 ETD/交期或调整计划日后，若节点已不再逾期或临期，自动闭环此前残留的时间类警示
            stale_time_alerts = (
                db.query(OrderAlert)
                .filter(
                    OrderAlert.order_item_id == order.id,
                    OrderAlert.stage_key == ms.stage_key,
                    OrderAlert.alert_type.in_(["overdue", "contract_unsigned"]),
                    OrderAlert.status == "open",
                )
                .all()
            )
            for a in stale_time_alerts:
                a.status = "closed"
                a.close_note = f"节点「{ms.stage_name}」计划日调整为 {ms.planned_date.isoformat()}（未逾期），系统自动闭环"
                a.closed_by = "系统自动闭环"
                a.closed_at = datetime.utcnow()


def sync_artwork_send_alerts(db: Session) -> None:
    """查看看板/预警前即时校准所有开放中的「待发工厂」警示，确保满 1 天自动升红灯"""
    open_alerts = (
        db.query(OrderAlert)
        .join(OrderItem)
        .filter(
            OrderAlert.alert_type == "artwork_send_pending",
            OrderAlert.status == "open",
            OrderItem.is_archived == False,
        )
        .all()
    )
    if not open_alerts:
        return
    today = date.today()
    changed = False
    for a in open_alerts:
        o = a.order_item
        provide_ms = next((m for m in o.milestones if m.stage_key == "artwork_provide"), None)
        if not provide_ms or provide_ms.status != "done":
            continue
        is_over_one_day, days_elapsed, provide_date = _artwork_send_urgency(provide_ms, today)
        target_severity = "red" if is_over_one_day else "yellow"
        path_tip = f"（路径：{o.artwork_path}）" if o.artwork_path else ""
        target_title = (
            f"工艺单已提供超 {max(days_elapsed, 1)} 天，跟单尚未发送工厂"
            if is_over_one_day
            else "业务已提供工艺单，请跟单尽快发送工厂"
        )
        target_desc = (
            f"业务已于 {provide_date.isoformat()} 提供工艺单{path_tip}，已超过 1 天未发工厂，请跟单立即发送并闭环。"
            if is_over_one_day
            else f"业务已于 {provide_date.isoformat()} 提供工艺单{path_tip}，请跟单 1 天内发送工厂并闭环（超 1 天自动升红灯）。"
        )
        if a.severity != target_severity or a.title != target_title or a.description != target_desc:
            a.severity = target_severity
            a.title = target_title
            a.description = target_desc
            changed = True
    if changed:
        db.commit()


def build_daily_anomaly_markdown(db: Session, department: Optional[str] = None) -> dict:
    """生成每日下班前企微群异常日报（支持按分司隔离；全公司定时推送时 department=None）"""
    order_q = db.query(OrderItem).filter(OrderItem.is_archived == False)
    if department:
        order_q = order_q.filter(OrderItem.department == department)
    orders = order_q.all()
    for o in orders:
        refresh_order_alerts(db, o)
    db.commit()

    red_q = (
        db.query(OrderAlert)
        .join(OrderItem)
        .filter(OrderAlert.status == "open", OrderAlert.severity == "red", OrderItem.is_archived == False)
    )
    yellow_q = (
        db.query(OrderAlert)
        .join(OrderItem)
        .filter(OrderAlert.status == "open", OrderAlert.severity == "yellow", OrderItem.is_archived == False)
    )
    staging_q = (
        db.query(PendingStaging)
        .join(OrderItem)
        .filter(PendingStaging.status == "pending", OrderItem.is_archived == False)
    )
    if department:
        red_q = red_q.filter(OrderItem.department == department)
        yellow_q = yellow_q.filter(OrderItem.department == department)
        staging_q = staging_q.filter(OrderItem.department == department)

    open_red = red_q.all()
    open_yellow = yellow_q.all()
    pending_stagings = staging_q.all()

    today_str = date.today().isoformat()
    scope_prefix = f"{department} " if department else ""
    lines = [
        f"## 🟧 {settings.APP_NAME} · {scope_prefix}每日异常汇报（{today_str}）",
        f"> 在执行订单 **{len(orders)}** 条 ｜ 🔴 红灯异常 **{len(open_red)}** ｜ 🟡 黄灯临期 **{len(open_yellow)}** ｜ ⚡ 待确认预录 **{len(pending_stagings)}**",
        "",
    ]

    if not open_red and not open_yellow and not pending_stagings:
        lines.append("✅ 今日所有在执行订单无逾期、无未闭环特采、无待确认预录。")
    else:
        if open_red:
            lines.append("### 🔴 红灯逾期 / 未回签 / 特采未闭环（需责任人立即处理）")
            for a in open_red[:20]:
                o = a.order_item
                base_dt = get_base_delivery_date(o)
                dt_str = base_dt.isoformat() if base_dt else "未定"
                lines.append(
                    f"- **[{o.department}·{o.customer_name}] `{o.po_contract_no}` ({o.customer_sku or o.product_code})**｜{a.title}｜交期 `{dt_str}`｜关闭责任人：<font color=\"warning\">{a.owner_name}</font>"
                )
            if len(open_red) > 20:
                lines.append(f"- ... 另有 {len(open_red) - 20} 条红灯，请登录系统查看完整列表")
            lines.append("")

        if pending_stagings:
            lines.append("### ⚡ 待跟单确认的预录变更（改单重导 / AI 智能体提交）")
            for s in pending_stagings[:10]:
                o = s.order_item
                diff_keys = "、".join(v.get("label", k) for k, v in (s.diff_fields or {}).items())
                lines.append(
                    f"- **`{o.po_contract_no}` ({o.product_code})**｜来源：{s.source_label}｜变动项：{diff_keys or s.summary}"
                )
            lines.append("")

        if open_yellow:
            lines.append(f"### 🟡 临期 3 天内预警（共 {len(open_yellow)} 项，抽列前 10）")
            for a in open_yellow[:10]:
                o = a.order_item
                lines.append(
                    f"- [{o.department}] `{o.po_contract_no}`｜{a.title}｜责任人：{a.owner_name}"
                )

    markdown = "\n".join(lines)
    red_items = [
        {
            "order_id": a.order_item.id,
            "department": a.order_item.department,
            "customer_name": a.order_item.customer_name,
            "po_contract_no": a.order_item.po_contract_no,
            "sku": a.order_item.customer_sku or a.order_item.product_code,
            "title": a.title,
            "delivery_date": (get_base_delivery_date(a.order_item).isoformat() if get_base_delivery_date(a.order_item) else "未定"),
            "owner_name": a.owner_name,
        }
        for a in open_red[:20]
    ]
    staging_items = [
        {
            "order_id": s.order_item.id,
            "po_contract_no": s.order_item.po_contract_no,
            "product_code": s.order_item.product_code,
            "source_label": s.source_label,
            "diff_summary": "、".join(v.get("label", k) for k, v in (s.diff_fields or {}).items()) or s.summary,
        }
        for s in pending_stagings[:10]
    ]
    yellow_items = [
        {
            "order_id": a.order_item.id,
            "department": a.order_item.department,
            "po_contract_no": a.order_item.po_contract_no,
            "title": a.title,
            "owner_name": a.owner_name,
        }
        for a in open_yellow[:10]
    ]
    return {
        "date": today_str,
        "department": department or "ALL",
        "active_orders": len(orders),
        "red_count": len(open_red),
        "yellow_count": len(open_yellow),
        "staging_count": len(pending_stagings),
        "has_anomalies": bool(open_red or open_yellow or pending_stagings),
        "red_items": red_items,
        "staging_items": staging_items,
        "yellow_items": yellow_items,
        "markdown": markdown,
    }


def push_wecom_daily_report(db: Session, webhook_override: Optional[str] = None) -> dict:
    report = build_daily_anomaly_markdown(db)
    webhook = webhook_override
    if not webhook:
        setting = db.query(SystemSetting).filter(SystemSetting.key == "wecom_webhook_url").first()
        webhook = setting.value.strip() if setting and setting.value else ""
    if not webhook:
        return {"pushed": False, "reason": "未配置企微群机器人 Webhook", "report": report}

    payload = {"msgtype": "markdown", "markdown": {"content": report["markdown"]}}
    try:
        resp = httpx.post(webhook, json=payload, timeout=10.0)
        data = resp.json()
        ok = resp.status_code == 200 and data.get("errcode") == 0
        return {"pushed": ok, "response": data, "report": report}
    except Exception as exc:
        return {"pushed": False, "reason": str(exc), "report": report}
