"""10 节点统一跨角色接力状态机、视角红黄绿灯计算、节点计划日倒推与企微每日异常日报引擎"""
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

# 系统内置标准 10 节点模板（合并工艺单为 1 节点，清理冗余货款结算节点改由独立供方付款台账承接）
DEFAULT_STAGES = [
    {"key": "contract_sign", "name": "合同回签", "enabled": True, "anchor": "order_date", "offset_days": 3, "owner_role": "finance", "owner_default": "", "sort_order": 1},
    {"key": "artwork", "name": "工艺单", "enabled": True, "anchor": "etd", "offset_days": -40, "owner_role": "merchandiser", "owner_default": "", "sort_order": 2},
    {"key": "pre_sample", "name": "产前样", "enabled": True, "anchor": "etd", "offset_days": -35, "owner_role": "qa", "owner_default": "", "sort_order": 3},
    {"key": "lab_test", "name": "第三方检测", "enabled": True, "anchor": "etd", "offset_days": -30, "owner_role": "qa", "owner_default": "", "sort_order": 4},
    {"key": "material_ready", "name": "物料齐套", "enabled": True, "anchor": "etd", "offset_days": -30, "owner_role": "merchandiser", "owner_default": "", "sort_order": 5},
    {"key": "production_start", "name": "大货上线", "enabled": True, "anchor": "etd", "offset_days": -25, "owner_role": "merchandiser", "owner_default": "", "sort_order": 6},
    {"key": "bulk_sample", "name": "大货样", "enabled": True, "anchor": "etd", "offset_days": -12, "owner_role": "qa", "owner_default": "", "sort_order": 7},
    {"key": "goods_ready", "name": "工厂完货", "enabled": True, "anchor": "etd", "offset_days": -7, "owner_role": "merchandiser", "owner_default": "", "sort_order": 8},
    {"key": "inspection", "name": "验货报告", "enabled": True, "anchor": "etd", "offset_days": -5, "owner_role": "qa", "owner_default": "", "sort_order": 9},
    {"key": "shipping_docs", "name": "出运交单", "enabled": True, "anchor": "etd", "offset_days": 3, "owner_role": "finance", "owner_default": "", "sort_order": 10},
]

ROLE_DEFAULT_OWNERS = {
    "merchandiser": "跟单",
    "supply_manager": "供管经理",
    "qa": "品质(QA)",
    "finance": "财务",
    "sales": "业务",
    "admin": "管理层",
}

ROLE_SHORT_LABELS = {
    "merchandiser": "跟单",
    "supply_manager": "供管",
    "qa": "品质",
    "finance": "财务",
    "sales": "业务",
    "admin": "管理层",
}

# 10 个节点的跨角色接力配置表（单一真相源）
STAGE_WORKFLOW: dict[str, dict] = {
    "contract_sign": {
        "kind": "handoff",
        "submitter_role": "merchandiser",
        "closer_role": "finance",
        "submit_label": "已移交财务",
        "resubmit_label": "补件完成·重交财务",
        "close_label": "确认收到并关闭",
        "reject_label": "退回跟单补件",
        "waiting_submit_text": "待跟单移交",
        "waiting_close_text": "待财务核收",
        "submitted_done_text": "已交财务",
        "rejected_text": "退回补件",
        "done_text": "已回签",
        "sla_days": 2,
    },
    "artwork": {
        "kind": "handoff",
        "submitter_role": "sales",
        "closer_role": "merchandiser",
        "submit_label": "确认已提供工艺单",
        "resubmit_label": "修改完成·重新提交",
        "close_label": "确认已发工厂(闭环)",
        "reject_label": "退回业务修改",
        "waiting_submit_text": "待业务提供",
        "waiting_close_text": "待发工厂",
        "submitted_done_text": "已提交·待发厂",
        "rejected_text": "退回重提",
        "done_text": "已发厂",
        "sla_days": 1,  # 业务提交后超 1 天未发工厂自动升红灯
        "submit_path_field": "artwork_path",
    },
    "pre_sample": {
        "kind": "qa_coop",
        "partner_role": "sales",
        "closer_role": "qa",
        "push_label": "推送给业务提供",
        "submit_label": "确认已交样给品质",
        "resubmit_label": "重送样品给品质",
        "close_label": "确认合格并关闭",
        "reject_label": "退回业务重送",
        "waiting_push_text": "待品质推送",
        "waiting_partner_text": "待业务提供",
        "waiting_close_text": "待品质审样",
        "submitted_done_text": "已交品质",
        "rejected_text": "品质退回",
        "done_text": "已确认",
        "sla_days": 2,
        "close_path_field": "pre_sample_path",
    },
    "lab_test": {
        "kind": "qa_coop",
        "partner_role": "sales",
        "closer_role": "qa",
        "push_label": "推送给业务明确",
        "submit_label": "已明确并交品质",
        "resubmit_label": "已补齐·重交品质",
        "close_label": "检测通过并关闭",
        "reject_label": "退回业务补齐",
        "waiting_push_text": "待品质推送",
        "waiting_partner_text": "待业务明确",
        "waiting_close_text": "待品质出报告",
        "submitted_done_text": "已明确·检测中",
        "rejected_text": "退回补齐",
        "done_text": "检测通过",
        "sla_days": 3,
        "close_path_field": "lab_test_report_path",
    },
    "material_ready": {
        "kind": "solo",
        "closer_role": "merchandiser",
        "close_label": "确认物料齐套",
        "done_text": "已齐套",
    },
    "production_start": {
        "kind": "solo",
        "closer_role": "merchandiser",
        "close_label": "确认大货上线",
        "done_text": "已上线",
    },
    "bulk_sample": {
        "kind": "qa_coop",
        "partner_role": "merchandiser",
        "closer_role": "qa",
        "push_label": "推送给跟单提供",
        "submit_label": "已交大货样给品质",
        "resubmit_label": "重送大货样给品质",
        "close_label": "确认合格并关闭",
        "reject_label": "退回跟单重送",
        "waiting_push_text": "待品质推送",
        "waiting_partner_text": "待跟单提供",
        "waiting_close_text": "待品质审样",
        "submitted_done_text": "已交品质",
        "rejected_text": "品质退回",
        "done_text": "已确认",
        "sla_days": 2,
    },
    "goods_ready": {
        "kind": "solo",
        "closer_role": "merchandiser",
        "close_label": "确认工厂完货",
        "done_text": "已完货",
    },
    "inspection": {
        "kind": "handoff",
        "submitter_role": "merchandiser",
        "closer_role": "qa",
        "submit_label": "已排验货·通知品质",
        "resubmit_label": "整改完成·重排验货",
        "close_label": "验货合格并关闭",
        "reject_label": "验货不合格·退回跟单整改",
        "waiting_submit_text": "待跟单排验货",
        "waiting_close_text": "待品质验货",
        "submitted_done_text": "已排验货",
        "rejected_text": "不合格·待整改",
        "done_text": "验货合格",
        "sla_days": 2,
        "close_path_field": "inspection_report_path",
    },
    "shipping_docs": {
        "kind": "handoff",
        "submitter_role": "merchandiser",
        "closer_role": "finance",
        "submit_label": "已移交财务",
        "resubmit_label": "补件完成·重交财务",
        "close_label": "确认收单并关闭",
        "reject_label": "退回跟单补件",
        "waiting_submit_text": "待跟单交单",
        "waiting_close_text": "待财务核收",
        "submitted_done_text": "已交财务",
        "rejected_text": "退回补件",
        "done_text": "已交单",
        "sla_days": 2,
    },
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


def resolve_role_person_name(db: Optional[Session], order: OrderItem, role: str) -> str:
    """为指定岗位解析本订单对应的具体责任人姓名"""
    if not role:
        return ""
    if role == "sales":
        return order.sales_owner or f"{order.department}业务"
    if role == "merchandiser":
        return order.merchandiser_name or get_default_owner_name(db, "merchandiser")
    return get_default_owner_name(db, role)


def get_stage_workflow(stage_key: str) -> dict:
    return STAGE_WORKFLOW.get(
        stage_key,
        {
            "kind": "solo",
            "closer_role": "merchandiser",
            "close_label": "确认完成",
            "done_text": "已完成",
        },
    )


def compute_initial_holder_role(stage_key: str, status: str) -> str:
    """按节点配置与当前状态计算当前责任人岗位"""
    if status in ("done", "na"):
        return ""
    wf = get_stage_workflow(stage_key)
    kind = wf["kind"]
    if kind == "handoff":
        if status == "in_review":
            return wf["closer_role"]
        return wf["submitter_role"]
    if kind == "qa_coop":
        if status in ("waiting_partner", "rejected"):
            return wf["partner_role"]
        return wf["closer_role"]
    return wf["closer_role"]


def sync_milestone_holder(db: Optional[Session], order: OrderItem, ms: OrderMilestone) -> None:
    """确保节点的 holder_role / holder_name 与当前状态一致"""
    role = compute_initial_holder_role(ms.stage_key, ms.status)
    ms.holder_role = role
    ms.holder_name = resolve_role_person_name(db, order, role) if role else ""


def get_base_delivery_date(order: OrderItem) -> Optional[date]:
    """基准交期规则：有 ETD 用 ETD，无 ETD 用工厂交期倒推"""
    return order.etd or order.factory_delivery_date


def get_template_for_customer(db: Session, customer_name: str) -> list[dict]:
    if customer_name:
        tpl = db.query(CustomerTemplate).filter(CustomerTemplate.customer_code == customer_name).first()
        if tpl and tpl.stages_config:
            return tpl.stages_config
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
    """按客户模板和基准交期生成 10 个订单节点计划日与当前责任人"""
    stages = template_stages or get_template_for_customer(db, order.customer_name)
    base_dt = get_base_delivery_date(order)
    ord_dt = order.order_date or date.today()
    created: list[OrderMilestone] = []

    for st in stages:
        if not st.get("enabled", True):
            continue
        key = st["key"]
        if key == "payment":
            continue
        anchor = st.get("anchor", "etd")
        offset = int(st.get("offset_days", 0))
        planned: Optional[date] = None
        if anchor == "order_date":
            planned = ord_dt + timedelta(days=offset)
        elif base_dt:
            planned = base_dt + timedelta(days=offset)

        # 若合同明确写了工艺单预计日，优先采纳为“工艺单”计划日
        if key == "artwork" and order.artwork_plan_date:
            planned = order.artwork_plan_date

        wf = get_stage_workflow(key)
        owner_role = wf.get("closer_role", st.get("owner_role", "merchandiser"))
        owner_name = resolve_role_person_name(db, order, owner_role)

        # 只要下单，品质的产前样、第三方检测、大货样均以 pending 形成品质待办（品质定计划推送或点无需此项后消灯）
        status = "pending"

        holder_role = compute_initial_holder_role(key, status)
        holder_name = resolve_role_person_name(db, order, holder_role) if holder_role else ""

        ms = OrderMilestone(
            order_item_id=order.id,
            stage_key=key,
            stage_name=st["name"],
            sort_order=int(st.get("sort_order", 0)),
            owner_role=owner_role,
            owner_name=owner_name,
            holder_role=holder_role,
            holder_name=holder_name,
            planned_date=planned,
            status=status,
        )
        db.add(ms)
        created.append(ms)
    return created


def recalculate_single_milestone(db: Session, order: OrderItem, ms: OrderMilestone) -> Optional[date]:
    """按当前基准交期与客户模板重算单个未完成节点的计划日"""
    if ms.status in ("done", "na"):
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
    """ETD 或工厂交期变更后重算未完成节点的计划日（保护手调锁定节点不被覆盖）"""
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

    for ms in order.milestones:
        if ms.status in ("done", "na"):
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
    reason: str = "",
) -> dict:
    """ETD 或工厂交期变更后的统一联动：保护手调锁定节点 + 向跟单发出排期复核提醒（附变更原因）"""
    recalc = recalculate_planned_dates(db, order, force_all=False)
    etd_changed = old_etd != order.etd
    factory_changed = old_factory_date != order.factory_delivery_date

    if etd_changed:
        is_first_etd_fill = old_etd is None and order.etd is not None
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
    if reason:
        desc_parts.append(f"变更原因：{reason}。")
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


def _handoff_elapsed(ms: OrderMilestone, today: Optional[date] = None) -> tuple[int, float]:
    """基于系统提交时间戳（submitted_at）计算交接后已经过天数与小时数，杜绝手工倒填日期"""
    today = today or date.today()
    ref_dt = ms.submitted_at or ms.updated_at or datetime.utcnow()
    hours = max((datetime.utcnow() - ref_dt).total_seconds() / 3600.0, 0.0)
    cal_days = max((today - ref_dt.date()).days, 0)
    return cal_days, hours


def _is_in_review_overdue(ms: OrderMilestone, today: Optional[date] = None) -> tuple[bool, int]:
    """判断 in_review 状态的交接节点是否已超接力 SLA（工艺单超 1 天升红灯，其余超 sla_days 或超计划日升红灯）"""
    today = today or date.today()
    wf = get_stage_workflow(ms.stage_key)
    sla = int(wf.get("sla_days", 2))
    cal_days, hours = _handoff_elapsed(ms, today)
    if ms.stage_key == "artwork":
        over = (cal_days > sla) or (cal_days >= sla and hours > 24.0 * sla)
        return over, max(cal_days, 1)
    if cal_days > sla or hours > 24.0 * sla:
        return True, max(cal_days, 1)
    if ms.planned_date and (ms.planned_date - today).days < 0:
        return True, (today - ms.planned_date).days
    return False, cal_days


def _deadline_light(planned_date: Optional[date], today: date, idle_prefix: str = "") -> dict:
    if not planned_date:
        return {"light": "gray", "label": f"{idle_prefix}未排期" if idle_prefix else "未排期", "days_diff": None}
    delta = (planned_date - today).days
    if delta < 0:
        return {"light": "red", "label": f"逾期 {-delta}天", "days_diff": delta}
    if delta <= 3:
        return {"light": "yellow", "label": f"临期 {delta}天" if delta > 0 else "今日截止", "days_diff": delta}
    dt_str = planned_date.strftime("%m/%d")
    return {
        "light": "idle",
        "label": f"{idle_prefix}{dt_str}" if idle_prefix else f"{dt_str} 计划",
        "days_diff": delta,
    }


def compute_milestone_traffic_light(
    ms: OrderMilestone,
    today: Optional[date] = None,
    viewer_role: str = "admin",
) -> dict:
    """按观察者角色计算单节点视角红黄绿灯态：
    - 球已交出：交出方看绿灯（副标显示待对方处理），接收方看黄/红灯；
    - 球被退回：退回方看灰灯（计时清空），被退回方看红灯；
    - 管理层/供管经理看全局真实卡点灯色与当前持球人。
    """
    today = today or date.today()
    wf = get_stage_workflow(ms.stage_key)
    kind = wf["kind"]
    is_global_observer = viewer_role in ("admin", "supply_manager")

    if ms.status == "na":
        return {"light": "gray", "label": "无需", "sub_label": "", "days_diff": None}

    if ms.status == "done":
        dt_part = ms.actual_date.strftime("%m/%d ") if ms.actual_date else ""
        return {
            "light": "green",
            "label": f"{dt_part}{wf.get('done_text', '已完成')}".strip(),
            "sub_label": "",
            "days_diff": 0,
        }

    if ms.status == "issue":
        return {
            "light": "red",
            "label": (ms.note[:10] if ms.note else "异常待闭环"),
            "sub_label": ROLE_SHORT_LABELS.get(ms.holder_role or ms.owner_role, ""),
            "days_diff": -99,
        }

    # ---------- 1. 两段接力节点（合同回签 / 工艺单 / 验货报告 / 出运交单） ----------
    if kind == "handoff":
        submitter = wf["submitter_role"]
        closer = wf["closer_role"]

        if ms.status == "pending":
            # 球在提交方
            if viewer_role == closer:
                # 还没交到收口方手里：收口方看灰灯（若提交方已逾期，仅在副标提示不给收口方亮红）
                sub = ""
                if ms.planned_date and (ms.planned_date - today).days < 0:
                    sub = f"对方逾{(today - ms.planned_date).days}天"
                return {
                    "light": "gray",
                    "label": wf["waiting_submit_text"],
                    "sub_label": sub,
                    "days_diff": None,
                }
            dl = _deadline_light(ms.planned_date, today)
            sub = wf["waiting_submit_text"] if is_global_observer else ""
            if viewer_role == submitter and dl["light"] == "idle":
                sub = wf["waiting_submit_text"]
            return {**dl, "sub_label": sub}

        if ms.status == "in_review":
            # 已交到收口方
            is_over, days_over = _is_in_review_overdue(ms, today)
            is_artwork_revised = ms.stage_key == "artwork" and int(ms.revision_count or 0) > 0
            if viewer_role == submitter:
                sub = (
                    f"{ROLE_SHORT_LABELS.get(closer, '')}超{days_over}天"
                    if is_over
                    else ("待跟单重发" if is_artwork_revised else wf["waiting_close_text"])
                )
                return {
                    "light": "green",
                    "label": "新版已提·待重发" if is_artwork_revised else wf["submitted_done_text"],
                    "sub_label": sub,
                    "days_diff": 0,
                }
            # 收口方 & 管理层/其他全局视角：亮黄灯或红灯
            if is_over:
                label = (
                    f"超{days_over}天未重发"
                    if is_artwork_revised
                    else (
                        f"超{days_over}天未发厂"
                        if ms.stage_key == "artwork"
                        else f"超{days_over}天{wf['waiting_close_text']}"
                    )
                )
                return {
                    "light": "red",
                    "label": label,
                    "sub_label": f"责任人:{ROLE_SHORT_LABELS.get(closer, '')}" if is_global_observer else "",
                    "days_diff": -days_over,
                }
            return {
                "light": "yellow",
                "label": "新版待重发厂" if is_artwork_revised else wf["waiting_close_text"],
                "sub_label": f"责任人:{ROLE_SHORT_LABELS.get(closer, '')}" if is_global_observer else "",
                "days_diff": 0,
            }

        if ms.status == "rejected":
            # 球被收口方退回给提交方
            if viewer_role == closer:
                return {
                    "light": "gray",
                    "label": f"已退回{ROLE_SHORT_LABELS.get(submitter, '')}",
                    "sub_label": f"退回{ms.reject_count}次" if ms.reject_count else "",
                    "days_diff": None,
                }
            return {
                "light": "red",
                "label": wf["rejected_text"],
                "sub_label": f"待{ROLE_SHORT_LABELS.get(submitter, '')}处理",
                "days_diff": -1,
            }

    # ---------- 2. 品质协作三段节点（产前样 / 第三方检测 / 大货样） ----------
    if kind == "qa_coop":
        partner = wf["partner_role"]
        closer = wf["closer_role"]  # qa

        if ms.status == "pending":
            # 初始态：下单即形成品质待办（黄灯待推送 / 逾期红灯），推送给业务或跟单后品质端待办结束变灰
            if viewer_role == partner:
                return {
                    "light": "gray",
                    "label": wf["waiting_push_text"],
                    "sub_label": ms.planned_date.strftime("计%m/%d") if ms.planned_date else "",
                    "days_diff": None,
                }
            dl = _deadline_light(ms.planned_date, today)
            if dl["light"] == "red":
                return {**dl, "sub_label": wf["waiting_push_text"]}
            return {
                "light": "yellow",
                "label": wf["waiting_push_text"],
                "sub_label": ms.planned_date.strftime("计%m/%d") if ms.planned_date else "待定计划日",
                "days_diff": dl["days_diff"],
            }

        if ms.status == "waiting_partner":
            # 品质已推送，球在业务/跟单手里
            if viewer_role == closer:
                sub = ""
                if ms.planned_date and (ms.planned_date - today).days < 0:
                    sub = f"{ROLE_SHORT_LABELS.get(partner, '')}逾{(today - ms.planned_date).days}天"
                elif ms.planned_date:
                    sub = ms.planned_date.strftime("计%m/%d")
                return {
                    "light": "gray",
                    "label": wf["waiting_partner_text"],
                    "sub_label": sub,
                    "days_diff": None,
                }
            dl = _deadline_light(ms.planned_date, today)
            sub = wf["waiting_partner_text"]
            return {**dl, "sub_label": sub}

        if ms.status == "in_review":
            # 配合方已交品质，球回品质核验关闭
            is_over, days_over = _is_in_review_overdue(ms, today)
            if viewer_role == partner:
                return {
                    "light": "green",
                    "label": wf["submitted_done_text"],
                    "sub_label": f"品质超{days_over}天" if is_over else wf["waiting_close_text"],
                    "days_diff": 0,
                }
            if is_over:
                return {
                    "light": "red",
                    "label": f"超{days_over}天未确认",
                    "sub_label": wf["waiting_close_text"],
                    "days_diff": -days_over,
                }
            return {
                "light": "yellow",
                "label": wf["waiting_close_text"],
                "sub_label": "待品质关闭" if is_global_observer else "",
                "days_diff": 0,
            }

        if ms.status == "rejected":
            if viewer_role == closer:
                return {
                    "light": "gray",
                    "label": f"已退回{ROLE_SHORT_LABELS.get(partner, '')}",
                    "sub_label": f"退回{ms.reject_count}次" if ms.reject_count else "",
                    "days_diff": None,
                }
            return {
                "light": "red",
                "label": wf["rejected_text"],
                "sub_label": f"待{ROLE_SHORT_LABELS.get(partner, '')}重送",
                "days_diff": -1,
            }

    # ---------- 3. 跟单独责节点（物料齐套 / 大货上线 / 工厂完货） ----------
    dl = _deadline_light(ms.planned_date, today)
    return {**dl, "sub_label": ""}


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
        existing.owner_role = owner_role
        existing.owner_name = owner_name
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


def _close_stage_alerts(
    db: Session,
    order_id: int,
    stage_key: str,
    alert_types: list[str],
    close_note: str,
    closed_by: str = "系统自动闭环",
) -> None:
    rows = (
        db.query(OrderAlert)
        .filter(
            OrderAlert.order_item_id == order_id,
            OrderAlert.stage_key == stage_key,
            OrderAlert.alert_type.in_(alert_types),
            OrderAlert.status == "open",
        )
        .all()
    )
    for a in rows:
        a.status = "closed"
        a.close_note = close_note
        a.closed_by = closed_by
        a.closed_at = datetime.utcnow()


def refresh_order_alerts(db: Session, order: OrderItem) -> None:
    """扫描单个订单并同步自动警示：所有节点警示严格绑定当前持球人（holder_role / holder_name）"""
    if order.is_archived:
        return
    today = date.today()
    qa_owner_default = get_default_owner_name(db, "qa")

    # 1. 下合同前审核结果（第一道品质控点；若已显式闭环过则不再重复拉起）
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

    # 2. 特采标志（大货生产前未过测/产前样未过“带病下行”）
    if order.is_special_concession:
        _ensure_open_alert(
            db,
            order,
            alert_type="qa_special",
            stage_key="special_concession",
            severity="red",
            title="特采/带病下行待关闭",
            description=order.qc_notes or "订单标记为特采或产前样/检测未过即上线，须由品质负责人跟进闭环。",
            owner_role="qa",
            owner_name=qa_owner_default,
        )

    # 3. ETD 缺失提醒（交由业务维护，不可手动关闭）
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
        _close_stage_alerts(
            db,
            order.id,
            "etd",
            ["etd_missing"],
            f"已补充 ETD: {order.etd.isoformat()}",
        )

    # 4. 遍历 10 个节点，按当前持球人同步接力待办 / 退回红灯 / 逾期临期提醒
    ALL_AUTO_STAGE_ALERT_TYPES = [
        "overdue",
        "contract_unsigned",
        "artwork_send_pending",
        "handoff_pending",
        "milestone_rejected",
        "qc_failed",
    ]
    for ms in order.milestones:
        sync_milestone_holder(db, order, ms)
        wf = get_stage_workflow(ms.stage_key)
        holder_role = ms.holder_role or ms.owner_role
        holder_name = ms.holder_name or resolve_role_person_name(db, order, holder_role)

        # 4.1 已完成 / 无需：自动闭环该节点全部流转与逾期警示
        if ms.status in ("done", "na"):
            _close_stage_alerts(
                db,
                order.id,
                ms.stage_key,
                ALL_AUTO_STAGE_ALERT_TYPES,
                f"节点「{ms.stage_name}」已闭环",
                closed_by=ms.updated_by or "系统自动闭环",
            )
            continue

        # 4.2 异常阻塞（solo 或手动标异常）
        if ms.status == "issue":
            _ensure_open_alert(
                db,
                order,
                alert_type="qa_lab_test" if ms.stage_key == "lab_test" else "overdue",
                stage_key=ms.stage_key,
                severity="red",
                title=f"「{ms.stage_name}」标记异常",
                description=ms.note or "该节点存在阻塞异常，请责任人处理后闭环。",
                owner_role=holder_role,
                owner_name=holder_name,
            )
            continue

        # 4.3 已退回状态（rejected）：清理上游待核警示，给被退回方挂红灯
        if ms.status == "rejected":
            _close_stage_alerts(
                db,
                order.id,
                ms.stage_key,
                ["artwork_send_pending", "handoff_pending", "overdue", "contract_unsigned"],
                f"节点「{ms.stage_name}」已退回给{ROLE_SHORT_LABELS.get(holder_role, '')}处理",
            )
            is_qc_fail = ms.stage_key == "inspection"
            a_type = "qc_failed" if is_qc_fail else "milestone_rejected"
            reason_txt = ms.last_reject_reason or ms.note or "需核对整改"
            title = (
                f"验货不合格·退回跟单整改"
                if is_qc_fail
                else f"「{ms.stage_name}」被退回（待{ROLE_SHORT_LABELS.get(holder_role, '')}重提）"
            )
            desc = f"退回原因：{reason_txt}。请 {holder_name} 处理完成后重新提交，提交后自动解除红灯。"
            _ensure_open_alert(
                db,
                order,
                alert_type=a_type,
                stage_key=ms.stage_key,
                severity="red",
                title=title,
                description=desc,
                owner_role=holder_role,
                owner_name=holder_name,
            )
            continue

        # 4.4 已交接待收口确认状态（in_review）：清理退回与旧逾期警示，向收口方亮待办/超期红灯
        if ms.status == "in_review":
            _close_stage_alerts(
                db,
                order.id,
                ms.stage_key,
                ["milestone_rejected", "qc_failed", "overdue", "contract_unsigned"],
                f"节点「{ms.stage_name}」已进入待{ROLE_SHORT_LABELS.get(holder_role, '')}确认阶段",
            )
            is_over, days_over = _is_in_review_overdue(ms, today)
            ref_str = (ms.submitted_at or ms.updated_at or datetime.utcnow()).strftime("%Y-%m-%d")
            if ms.stage_key == "artwork":
                path_tip = f"（路径：{order.artwork_path}）" if order.artwork_path else ""
                is_revised = int(ms.revision_count or 0) > 0
                sev = "red" if is_over else "yellow"
                if is_revised:
                    title = (
                        f"新版工艺单已更新超 {days_over} 天，跟单尚未重发工厂"
                        if is_over
                        else "业务已更新新版工艺单，请跟单重新发送工厂"
                    )
                    desc = (
                        f"业务已于 {ref_str} 更新新版工艺单{path_tip}（修订第 {ms.revision_count} 次），请跟单核对后重新发给工厂并点击「确认已发工厂(闭环)」或「退回业务修改」。"
                    )
                else:
                    title = (
                        f"工艺单已提供超 {days_over} 天，跟单尚未发送工厂"
                        if is_over
                        else "业务已提供工艺单，请跟单 1 天内发送工厂"
                    )
                    desc = (
                        f"业务已于 {ref_str} 提交工艺单{path_tip}，请跟单核对后点击「确认已发工厂」或「退回业务修改」（超 1 天自动升红灯）。"
                    )
                _ensure_open_alert(
                    db,
                    order,
                    alert_type="artwork_send_pending",
                    stage_key="artwork",
                    severity=sev,
                    title=title,
                    description=desc,
                    owner_role="merchandiser",
                    owner_name=holder_name,
                )
            else:
                sev = "red" if is_over else "yellow"
                title = (
                    f"「{ms.stage_name}」已移交超 {days_over} 天，{wf.get('waiting_close_text', '待确认')}"
                    if is_over
                    else f"「{ms.stage_name}」已提交，{wf.get('waiting_close_text', '待确认')}"
                )
                desc = f"上游已于 {ref_str} 提交，请 {holder_name} 核对后点击「{wf.get('close_label', '确认关闭')}」或「{wf.get('reject_label', '退回')}」。"
                _ensure_open_alert(
                    db,
                    order,
                    alert_type="handoff_pending",
                    stage_key=ms.stage_key,
                    severity=sev,
                    title=title,
                    description=desc,
                    owner_role=holder_role,
                    owner_name=holder_name,
                )
            continue

        # 4.5 pending / waiting_partner：清理退回和待核警示，按计划日检查逾期/临期（责任人严格挂当前持球人！）
        _close_stage_alerts(
            db,
            order.id,
            ms.stage_key,
            ["artwork_send_pending", "handoff_pending", "milestone_rejected", "qc_failed"],
            f"节点「{ms.stage_name}」状态已更新",
        )

        if not ms.planned_date:
            continue
        # 大货样未推送前不自动产生被动逾期红灯，避免无大货样要求订单阻塞归档；品质推送后进入正常到期监控
        if ms.stage_key == "bulk_sample" and ms.status == "pending":
            continue

        delta = (ms.planned_date - today).days
        if delta < 0:
            a_type = "contract_unsigned" if ms.stage_key == "contract_sign" else "overdue"
            if ms.stage_key == "contract_sign":
                title = f"采购合同逾期 {-delta} 天未移交回签"
                desc = f"计划日 {ms.planned_date.isoformat()}，请跟单（{holder_name}）催工厂回签并移交财务核收。"
            elif ms.stage_key == "shipping_docs":
                title = f"出运交单已逾期 {-delta} 天未移交财务"
                desc = f"计划日 {ms.planned_date.isoformat()}，请跟单（{holder_name}）集齐出运单据后点「已移交财务」。"
            elif ms.stage_key == "inspection":
                title = f"验货已逾期 {-delta} 天未排期通知品质"
                desc = f"计划日 {ms.planned_date.isoformat()}，请跟单（{holder_name}）安排验货并点「已排验货·通知品质」。"
            else:
                stage_tip = wf.get("waiting_partner_text") if ms.status == "waiting_partner" else wf.get("waiting_push_text") or wf.get("waiting_submit_text") or ""
                title = f"「{ms.stage_name}」已逾期 {-delta} 天" + (f"（{stage_tip}）" if stage_tip else "")
                desc = f"计划日 {ms.planned_date.isoformat()}，当前责任人：{holder_name}。"
            _ensure_open_alert(
                db,
                order,
                alert_type=a_type,
                stage_key=ms.stage_key,
                severity="red",
                title=title,
                description=desc,
                owner_role=holder_role,
                owner_name=holder_name,
            )
            if ms.stage_key == "contract_sign":
                _close_stage_alerts(db, order.id, "contract_sign", ["overdue"], "已升级为合同逾期未回签警示")
        elif delta <= 3:
            _ensure_open_alert(
                db,
                order,
                alert_type="overdue",
                stage_key=ms.stage_key,
                severity="yellow",
                title=f"「{ms.stage_name}」临期（剩余 {delta} 天）",
                description=f"计划日 {ms.planned_date.isoformat()}，当前责任人：{holder_name}，请及时推进。",
                owner_role=holder_role,
                owner_name=holder_name,
            )
            if ms.stage_key == "contract_sign":
                _close_stage_alerts(db, order.id, "contract_sign", ["contract_unsigned"], "计划日调整，已降级为临期提醒")
        else:
            _close_stage_alerts(
                db,
                order.id,
                ms.stage_key,
                ["overdue", "contract_unsigned"],
                f"节点「{ms.stage_name}」计划日调整为 {ms.planned_date.isoformat()}（未逾期），系统自动闭环",
            )


def sync_handoff_alerts(db: Session) -> None:
    """查看看板/预警前即时校准所有处于 in_review 的交接警示（确保工艺单满 1 天自动升红灯）"""
    open_alerts = (
        db.query(OrderAlert)
        .join(OrderItem)
        .filter(
            OrderAlert.alert_type.in_(["artwork_send_pending", "handoff_pending"]),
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
        ms = next((m for m in o.milestones if m.stage_key == a.stage_key), None)
        if not ms or ms.status != "in_review":
            continue
        is_over, days_over = _is_in_review_overdue(ms, today)
        target_sev = "red" if is_over else "yellow"
        wf = get_stage_workflow(ms.stage_key)
        ref_str = (ms.submitted_at or ms.updated_at or datetime.utcnow()).strftime("%Y-%m-%d")
        if ms.stage_key == "artwork":
            path_tip = f"（路径：{o.artwork_path}）" if o.artwork_path else ""
            is_revised = int(ms.revision_count or 0) > 0
            if is_revised:
                target_title = (
                    f"新版工艺单已更新超 {days_over} 天，跟单尚未重发工厂"
                    if is_over
                    else "业务已更新新版工艺单，请跟单重新发送工厂"
                )
                target_desc = (
                    f"业务已于 {ref_str} 更新新版工艺单{path_tip}（修订第 {ms.revision_count} 次），请跟单核对后重新发给工厂并点击「确认已发工厂(闭环)」或「退回业务修改」。"
                )
            else:
                target_title = (
                    f"工艺单已提供超 {days_over} 天，跟单尚未发送工厂"
                    if is_over
                    else "业务已提供工艺单，请跟单 1 天内发送工厂"
                )
                target_desc = f"业务已于 {ref_str} 提交工艺单{path_tip}，请跟单核对后点击「确认已发工厂」或「退回业务修改」（超 1 天自动升红灯）。"
        else:
            target_title = (
                f"「{ms.stage_name}」已移交超 {days_over} 天，{wf.get('waiting_close_text', '待确认')}"
                if is_over
                else f"「{ms.stage_name}」已提交，{wf.get('waiting_close_text', '待确认')}"
            )
            target_desc = a.description
        if a.severity != target_sev or a.title != target_title or a.description != target_desc:
            a.severity = target_sev
            a.title = target_title
            a.description = target_desc
            changed = True
    if changed:
        db.commit()


# 保留旧别名以兼容导入
sync_artwork_send_alerts = sync_handoff_alerts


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
        lines.append("✅ 今日所有在执行订单无逾期、无退回积压、无未闭环特采、无待确认预录。")
    else:
        if open_red:
            lines.append("### 🔴 红灯逾期 / 退回重提 / 未回签 / 特采未闭环（需责任人立即处理）")
            for a in open_red[:20]:
                o = a.order_item
                base_dt = get_base_delivery_date(o)
                dt_str = base_dt.isoformat() if base_dt else "未定"
                lines.append(
                    f"- **[{o.department}·{o.customer_name}] `{o.po_contract_no}` ({o.customer_sku or o.product_code})**｜{a.title}｜交期 `{dt_str}`｜责任人：<font color=\"warning\">{a.owner_name}</font>"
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
            lines.append(f"### 🟡 临期 / 待核收提醒（共 {len(open_yellow)} 项，抽列前 10）")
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
