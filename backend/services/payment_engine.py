"""供应商付款规则引擎：付款分类识别（带款提货/月结/定金+尾款）、月结到期日与排款日自动推算、看板状态计算"""
from __future__ import annotations

import calendar
from datetime import date, timedelta
import re
from typing import Optional

from models import OrderItem

FACTORY_PAYMENT_TYPE_LABELS = {
    "cod": "带款提货",
    "monthly": "月结",
    "deposit_balance": "定金+尾款",
}

FACTORY_PAYMENT_STATUS_LABELS = {
    "unscheduled": "待排期",
    "planned": "计划付款",
    "paid": "已付款",
}


def infer_payment_type_and_days(payment_term: str) -> tuple[str, Optional[int]]:
    """根据采购合同付款条款自动识别付款类型与月结天数"""
    text = (payment_term or "").strip()
    if not text:
        return "cod", None

    has_deposit = ("定金" in text) or ("订金" in text) or ("预付" in text)
    credit_days: Optional[int] = None
    # 识别“月结30天”“30天月结”“月结45日”“进仓后30天”等
    m = re.search(r"月结\s*(\d{1,3})\s*[天日]?", text)
    if not m:
        m = re.search(r"(\d{1,3})\s*[天日]\s*月结", text)
    if not m:
        m = re.search(r"(?:进仓|出运|提单|发票|货后)[^\d]{0,4}(\d{1,3})\s*[天日]", text)
    if m:
        try:
            credit_days = int(m.group(1))
        except ValueError:
            credit_days = None
    elif "月结" in text:
        credit_days = 30

    if has_deposit:
        return "deposit_balance", credit_days
    if credit_days is not None:
        return "monthly", credit_days
    return "cod", None


def calculate_monthly_schedule(warehouse_in_date: date, credit_days: int) -> tuple[date, date, str]:
    """月结排款规则（用户确认）：
    1. 到期日 = 进仓日 + 账期天数（如月结 30 天）
    2. 到期日在当月上半月（1~15日）→ 当月月底付款
    3. 到期日在当月下半月（16日及以后）→ 下个月15日（月中）付款
    返回 (due_date, planned_pay_date, rule_explanation)
    """
    days = max(int(credit_days or 30), 0)
    due = warehouse_in_date + timedelta(days=days)
    if due.day <= 15:
        last_day = calendar.monthrange(due.year, due.month)[1]
        planned = date(due.year, due.month, last_day)
        rule_text = f"进仓 {warehouse_in_date.isoformat()} + {days}天 = {due.isoformat()}（上半月到期 → 当月月底 {planned.isoformat()} 付款）"
    else:
        if due.month == 12:
            planned = date(due.year + 1, 1, 15)
        else:
            planned = date(due.year, due.month + 1, 15)
        rule_text = f"进仓 {warehouse_in_date.isoformat()} + {days}天 = {due.isoformat()}（下半月到期 → 下月月中 {planned.isoformat()} 付款）"
    return due, planned, rule_text


def compute_factory_payment_light(order: OrderItem, today: Optional[date] = None) -> dict:
    """计算主看板与付款台账的统一色块灯态（含付款类型提示、带款提货提前申请提醒、月结预计付款日）"""
    today = today or date.today()
    status_val = order.factory_payment_status or "unscheduled"
    ptype = order.factory_payment_type or "cod"
    type_short = (
        f"月结{order.factory_payment_credit_days or 30}天"
        if ptype == "monthly"
        else ("定金+尾" if ptype == "deposit_balance" else "带款提货")
    )

    if status_val == "paid":
        dt = order.factory_payment_date
        label = f"已付 {dt.strftime('%m/%d')}" if dt else "已付款"
        return {
            "light": "green",
            "label": label,
            "sub_label": "已归档" if order.factory_payment_archived else type_short,
            "days_diff": 0,
        }

    if status_val == "planned":
        planned = order.factory_payment_planned_date
        if not planned:
            return {"light": "idle", "label": "计划待定", "sub_label": type_short, "days_diff": None}
        delta = (planned - today).days
        if delta < 0:
            return {
                "light": "red",
                "label": f"超{-delta}天未付",
                "sub_label": f"{type_short}·{planned.strftime('%m/%d')}",
                "days_diff": delta,
            }
        if delta == 0:
            return {
                "light": "yellow",
                "label": "今日付款",
                "sub_label": type_short,
                "days_diff": 0,
            }
        if delta <= 3:
            return {
                "light": "yellow",
                "label": f"{delta}天后付",
                "sub_label": f"{planned.strftime('%m/%d')}·{type_short}",
                "days_diff": delta,
            }
        return {
            "light": "idle",
            "label": f"预计 {planned.strftime('%m/%d')}",
            "sub_label": type_short,
            "days_diff": delta,
        }

    # unscheduled（尚未排具体付款日）：
    # 带款提货 / 定金未付在接近工厂交期（7天内）时主动亮黄灯提醒“需提前申请”
    if ptype == "deposit_balance" and not order.factory_deposit_paid:
        return {
            "light": "yellow",
            "label": "待付定金",
            "sub_label": "定金+尾款",
            "days_diff": None,
        }

    if ptype == "cod" or (ptype == "deposit_balance" and not order.factory_payment_credit_days):
        ref_dt = order.factory_delivery_date or order.etd
        if ref_dt:
            d = (ref_dt - today).days
            if d <= 7:
                return {
                    "light": "yellow",
                    "label": "带款·需申请",
                    "sub_label": f"交期 {ref_dt.strftime('%m/%d')}",
                    "days_diff": d,
                }
        return {
            "light": "gray",
            "label": "带款待申请",
            "sub_label": "提前申请",
            "days_diff": None,
        }

    # 月结但未填进仓日
    return {
        "light": "gray",
        "label": "待进仓排款",
        "sub_label": f"月结{order.factory_payment_credit_days or 30}天",
        "days_diff": None,
    }
