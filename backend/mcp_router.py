"""内置标准 MCP (Model Context Protocol) HTTP JSON-RPC 端点

支持 Antigravity / WorkBuddy 等外部智能体直接使用每个员工自己的个人 Token（srm_xxx）接入：
- 严格继承该员工的角色与分司行级权限 + 价格字段脱敏权限；
- 任何写入/更新订单的调用（propose_order_update）绝对不直接改正式数据，
  强制进入「预录差异待确认区」由跟单在前台核对覆盖或放弃。
"""
from __future__ import annotations

from typing import Any
from fastapi import APIRouter, Depends, Request
from sqlalchemy import or_
from sqlalchemy.orm import Session

from auth import (
    can_access_department,
    can_view_price,
    get_current_user,
    is_alert_visible_for_user,
    is_milestone_visible_for_user,
)
from database import get_db
from models import OrderAlert, OrderItem, User
from services.alert_engine import compute_milestone_traffic_light, get_base_delivery_date
from services.staging_engine import create_staging_proposal

router = APIRouter(prefix="/api/mcp", tags=["MCP"])

MCP_TOOLS = [
    {
        "name": "search_orders",
        "description": "按合同号、采购单号、客户货号、客户PO、供应商、客户或分司检索当前账号有权查看的订单（自动按分司隔离与价格脱敏）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "query": {"type": "string", "description": "搜索关键词（合同号/货号/PO/供应商/客户）"},
                "department": {"type": "string", "description": "分司筛选，如 71司/73司/76司/79司/80司"},
                "include_archived": {"type": "boolean", "default": False},
                "limit": {"type": "integer", "default": 20},
            },
        },
    },
    {
        "name": "get_order_detail",
        "description": "获取单个订单的完整进度节点、红黄绿状态、验货报告路径、待关闭警示与变更审计时间线。",
        "inputSchema": {
            "type": "object",
            "required": ["po_contract_no"],
            "properties": {
                "po_contract_no": {"type": "string", "description": "采购单号或外销合同号"},
            },
        },
    },
    {
        "name": "list_open_alerts",
        "description": "查询当前账号权限范围内的未关闭红黄灯警示（逾期、未回签、特采待闭环、验货不合格等）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "severity": {"type": "string", "enum": ["red", "yellow", "all"], "default": "all"},
                "owner_name": {"type": "string", "description": "按关闭责任人筛选，如 品质工程师/跟单主管"},
            },
        },
    },
    {
        "name": "propose_order_update",
        "description": "【安全写入】提交订单或节点进度更新建议。不会直接覆盖正式数据，而是合并保留原行所有已有字段，在前台生成「预录差异待确认行」等待跟单确认。",
        "inputSchema": {
            "type": "object",
            "required": ["po_contract_no", "summary"],
            "properties": {
                "po_contract_no": {"type": "string", "description": "目标订单的采购单号"},
                "product_code": {"type": "string", "description": "可选：同一采购单多SKU时精确指定产品编号"},
                "source_label": {"type": "string", "description": "来源标注，例如 'WorkBuddy · 企微跟单同步'"},
                "summary": {"type": "string", "description": "本次变更摘要说明"},
                "fields": {"type": "object", "description": "拟更新的订单字段（如 etd, factory_delivery_date, order_qty, shipment_no, remarks）"},
                "milestones": {
                    "type": "object",
                    "description": "拟更新的节点字典，如 {\"material_ready\": {\"status\": \"done\", \"actual_date\": \"2026-12-31\", \"note\": \"工厂确认齐套\"}}",
                },
            },
        },
    },
]


def _format_order_for_user(order: OrderItem, user: User, db: Session) -> dict[str, Any]:
    show_unit, show_total = can_view_price(user, db)
    base_dt = get_base_delivery_date(order)
    data = {
        "id": order.id,
        "department": order.department,
        "customer_name": order.customer_name,
        "supplier_name": order.supplier_name,
        "contract_no": order.contract_no,
        "po_contract_no": order.po_contract_no,
        "customer_po": order.customer_po,
        "product_code": order.product_code,
        "customer_sku": order.customer_sku,
        "product_name": order.product_name,
        "order_qty": order.order_qty,
        "etd": order.etd.isoformat() if order.etd else None,
        "factory_delivery_date": order.factory_delivery_date.isoformat() if order.factory_delivery_date else None,
        "base_delivery_date": base_dt.isoformat() if base_dt else None,
        "pre_sample_path": order.pre_sample_path,
        "lab_test_report_path": order.lab_test_report_path,
        "inspection_status": order.inspection_status,
        "inspection_report_path": order.inspection_report_path,
        "is_special_concession": order.is_special_concession,
        "shipment_no": order.shipment_no,
        "open_alerts_count": sum(1 for a in order.alerts if a.status == "open"),
        "pending_staging_count": sum(1 for s in order.stagings if s.status == "pending"),
    }
    if show_unit:
        data["unit_price"] = order.unit_price
    if show_total:
        data["total_amount"] = order.total_amount
    return data


def _exec_tool(name: str, args: dict[str, Any], user: User, db: Session) -> Any:
    if name == "search_orders":
        q = db.query(OrderItem)
        if not args.get("include_archived", False):
            q = q.filter(OrderItem.is_archived == False)
        if user.role == "sales":
            q = q.filter(OrderItem.department == user.department)
        elif args.get("department"):
            q = q.filter(OrderItem.department == args["department"])
        kw = (args.get("query") or "").strip()
        if kw:
            like = f"%{kw}%"
            q = q.filter(
                or_(
                    OrderItem.contract_no.ilike(like),
                    OrderItem.po_contract_no.ilike(like),
                    OrderItem.customer_po.ilike(like),
                    OrderItem.customer_sku.ilike(like),
                    OrderItem.product_code.ilike(like),
                    OrderItem.product_name.ilike(like),
                    OrderItem.supplier_name.ilike(like),
                    OrderItem.customer_name.ilike(like),
                    OrderItem.shipment_no.ilike(like),
                )
            )
        rows = q.limit(min(int(args.get("limit", 20)), 50)).all()
        return {
            "viewer": f"{user.full_name} ({user.role}/{user.department})",
            "count": len(rows),
            "orders": [_format_order_for_user(o, user, db) for o in rows],
        }

    if name == "get_order_detail":
        key = (args.get("po_contract_no") or "").strip()
        order = (
            db.query(OrderItem)
            .filter(or_(OrderItem.po_contract_no == key, OrderItem.contract_no == key))
            .first()
        )
        if not order or not can_access_department(user, order.department):
            return {"error": "未找到该订单或当前账号无权限查看"}
        base = _format_order_for_user(order, user, db)
        base["milestones"] = [
            {
                "stage_key": ms.stage_key,
                "stage_name": ms.stage_name,
                "owner_name": ms.owner_name,
                "holder_role": ms.holder_role,
                "holder_name": ms.holder_name,
                "planned_date": ms.planned_date.isoformat() if ms.planned_date else None,
                "actual_date": ms.actual_date.isoformat() if ms.actual_date else None,
                "status": ms.status,
                "traffic_light": compute_milestone_traffic_light(ms, viewer_role=user.role),
                "note": ms.note,
            }
            for ms in order.milestones
            if is_milestone_visible_for_user(user, ms.stage_key)
        ]
        base["open_alerts"] = [
            {
                "id": a.id,
                "severity": a.severity,
                "title": a.title,
                "owner_name": a.owner_name,
                "description": a.description,
            }
            for a in order.alerts
            if a.status == "open" and is_alert_visible_for_user(user, a)
        ]
        base["recent_timeline"] = [
            {
                "time": log.created_at.isoformat()[:16],
                "actor": log.actor_name,
                "action": log.action,
                "detail": log.detail or f"{log.field_name}: {log.old_value} -> {log.new_value}",
            }
            for log in order.audit_logs[:15]
        ]
        return base

    if name == "list_open_alerts":
        q = db.query(OrderAlert).join(OrderItem).filter(OrderAlert.status == "open", OrderItem.is_archived == False)
        if user.role == "sales":
            q = q.filter(OrderItem.department == user.department)
        sev = args.get("severity", "all")
        if sev in ("red", "yellow"):
            q = q.filter(OrderAlert.severity == sev)
        if args.get("owner_name"):
            q = q.filter(OrderAlert.owner_name.ilike(f"%{args['owner_name']}%"))
        alerts = [a for a in q.limit(100).all() if is_alert_visible_for_user(user, a)][:50]
        return {
            "count": len(alerts),
            "alerts": [
                {
                    "id": a.id,
                    "severity": a.severity,
                    "department": a.order_item.department,
                    "po_contract_no": a.order_item.po_contract_no,
                    "customer_sku": a.order_item.customer_sku,
                    "title": a.title,
                    "owner_name": a.owner_name,
                    "description": a.description,
                }
                for a in alerts
            ],
        }

    if name == "propose_order_update":
        key = (args.get("po_contract_no") or "").strip()
        q = db.query(OrderItem).filter(or_(OrderItem.po_contract_no == key, OrderItem.contract_no == key))
        if args.get("product_code"):
            q = q.filter(OrderItem.product_code == args["product_code"])
        order = q.first()
        if not order or not can_access_department(user, order.department):
            return {"error": "未找到对应订单或无权操作该分司订单"}

        staging = create_staging_proposal(
            db=db,
            order=order,
            proposed_fields=args.get("fields") or {},
            proposed_milestones=args.get("milestones") or {},
            source_type="mcp_agent",
            source_label=args.get("source_label") or f"MCP 智能体 ({user.full_name})",
            submitted_by=f"{user.full_name} (AI智能体)",
            summary=args.get("summary") or "智能体提交进度更新，等待跟单确认",
        )
        if not staging:
            return {"status": "no_changes", "message": "提交内容与现有数据一致，未生成预录行"}
        db.commit()
        return {
            "status": "staged_for_review",
            "staging_id": staging.id,
            "po_contract_no": order.po_contract_no,
            "diff_count": len(staging.diff_fields or {}),
            "diff_fields": staging.diff_fields,
            "message": "已在前台生成橙色「预录差异待确认行」，等待跟单核对确认后才会覆盖正式订单。",
        }

    return {"error": f"未知工具: {name}"}


@router.post("")
async def mcp_jsonrpc_endpoint(
    request: Request,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """兼容 MCP Streamable HTTP JSON-RPC 2.0 协议"""
    body = await request.json()
    req_id = body.get("id")
    method = body.get("method")
    params = body.get("params") or {}

    if method == "initialize":
        result = {
            "protocolVersion": "2024-11-05",
            "capabilities": {"tools": {}},
            "serverInfo": {"name": "srm-mcp", "version": "1.0.0"},
        }
    elif method == "tools/list":
        result = {"tools": MCP_TOOLS}
    elif method == "tools/call":
        tool_name = params.get("name", "")
        tool_args = params.get("arguments") or {}
        output = _exec_tool(tool_name, tool_args, user, db)
        import json
        result = {
            "content": [{"type": "text", "text": json.dumps(output, ensure_ascii=False, indent=2)}]
        }
    else:
        return {"jsonrpc": "2.0", "id": req_id, "error": {"code": -32601, "message": f"Method not found: {method}"}}

    return {"jsonrpc": "2.0", "id": req_id, "result": result}
