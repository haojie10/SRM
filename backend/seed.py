"""初始化账号体系（优先读取未入库的 roster.local.json，否则回退到脱敏 roster.example.json）、客户节点模板与脱敏演示订单"""
from datetime import date, datetime, timedelta
import json
from pathlib import Path
from sqlalchemy.orm import Session

from auth import generate_api_token, hash_password
from config import BASE_DIR, settings
from models import (
    AuditLog,
    CustomerTemplate,
    OrderItem,
    Shipment,
    ShipmentOrderLink,
    Supplier,
    SystemSetting,
    User,
)
from services.alert_engine import (
    DEFAULT_STAGES,
    build_milestones_for_order,
    get_default_owner_name,
    refresh_order_alerts,
    sync_milestone_holder,
)
from services.payment_engine import calculate_monthly_schedule, infer_payment_type_and_days
from services.staging_engine import create_staging_proposal


def get_initial_password() -> str:
    return settings.INITIAL_USER_PASSWORD or "ChangeMe123!"


def _load_roster_users() -> list[dict]:
    """加载员工花名册：显式 ROSTER_FILE > 本地私有 roster.local.json > 脱敏示例 roster.example.json"""
    candidates: list[Path] = []
    if settings.ROSTER_FILE:
        candidates.append(Path(settings.ROSTER_FILE))
    candidates.append(BASE_DIR / "roster.local.json")
    candidates.append(BASE_DIR / "roster.example.json")

    for path in candidates:
        if path.exists():
            with open(path, "r", encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, list) and data:
                return data
    return [
        {
            "username": "admin",
            "full_name": "管理员",
            "role": "admin",
            "department": "ALL",
            "title": "总经理",
            "employee_no": "E001",
        }
    ]


def _pick_user_name(db: Session, role: str, department: str | None = None, fallback: str = "") -> str:
    q = db.query(User).filter(User.role == role, User.is_active == True)
    if department:
        q = q.filter(User.department == department)
    u = q.order_by(User.id.asc()).first()
    return u.full_name if u else (fallback or get_default_owner_name(db, role))


def seed_initial_data(db: Session) -> None:
    # 1. 初始化用户（从外置花名册 JSON 加载，密码来自环境变量 INITIAL_USER_PASSWORD）
    if db.query(User).count() == 0:
        default_hash = hash_password(get_initial_password())
        for item in _load_roster_users():
            db.add(
                User(
                    username=item["username"],
                    full_name=item.get("full_name") or item["username"],
                    password_hash=default_hash,
                    role=item["role"],
                    department=item.get("department", "ALL"),
                    title=item.get("title", ""),
                    employee_no=item.get("employee_no", ""),
                    api_token=generate_api_token(),
                    is_active=True,
                )
            )
        db.commit()

    merch_default = _pick_user_name(db, "merchandiser", fallback="跟单主管")
    qa_default = _pick_user_name(db, "qa", fallback="品质工程师")
    sales_71 = _pick_user_name(db, "sales", "71司", fallback="71司业务")
    sales_73 = _pick_user_name(db, "sales", "73司", fallback="73司业务")
    sales_76 = _pick_user_name(db, "sales", "76司", fallback="76司业务")
    sales_79 = _pick_user_name(db, "sales", "79司", fallback="79司业务")
    sales_80 = _pick_user_name(db, "sales", "80司", fallback="80司业务")

    # 2. 初始化客户节点模板
    if db.query(CustomerTemplate).count() == 0:
        db.add(
            CustomerTemplate(
                customer_code="DEFAULT",
                display_name="默认通用跟单模板",
                description="未单独配置模板的客户自动使用此标准 10 节点全角色接力模板。",
                is_default=True,
                stages_config=DEFAULT_STAGES,
                updated_by="系统初始化",
            )
        )
        # 拼柜快反客户模板示例
        fast_stages = [dict(s) for s in DEFAULT_STAGES]
        for s in fast_stages:
            if s["key"] == "artwork":
                s["offset_days"] = -45
            elif s["key"] == "inspection":
                s["offset_days"] = -7
        db.add(
            CustomerTemplate(
                customer_code="EU-A01",
                display_name="EU-A01（拼柜商超客户）",
                description="欧洲多单拼柜出运节奏紧凑，工艺单提前 45 天、验货提前 7 天完成。",
                is_default=False,
                stages_config=fast_stages,
                updated_by=merch_default,
            )
        )
        # 照明认证客户模板示例
        lighting_stages = [dict(s) for s in DEFAULT_STAGES]
        for s in lighting_stages:
            if s["key"] == "lab_test":
                s["offset_days"] = -35
                s["name"] = "第三方认证/检测"
            elif s["key"] == "pre_sample":
                s["offset_days"] = -42
        db.add(
            CustomerTemplate(
                customer_code="照明认证客户",
                display_name="71司 照明/低压电池客户",
                description="适用于 CE/RoHS/UKCA/电池合规类照明产品，强化产前样与实验室检测卡点。",
                is_default=False,
                stages_config=lighting_stages,
                updated_by=sales_71,
            )
        )
        db.commit()

    # 3. 系统默认设置
    for k, v in [
        ("wecom_webhook_url", settings.WECOM_WEBHOOK_URL),
        ("daily_report_enabled", "true"),
        ("daily_report_time", "17:30"),
        ("finance_view_total_amount", "true"),
    ]:
        if not db.query(SystemSetting).filter(SystemSetting.key == k).first():
            db.add(SystemSetting(key=k, value=v, updated_by="系统初始化"))
    db.commit()

    # 4. 仅在开启演示模式且尚无订单时写入脱敏演示单（生产环境设 SEED_DEMO_ORDERS=false 保持干净）
    if settings.SEED_DEMO_ORDERS and db.query(OrderItem).count() == 0:
        today = date.today()
        suppliers_data = [
            ("示例五金制造有限公司", "FAC-001", "联系人A", "13800000001", "A", 96.0),
            ("示例照明科技有限公司", "FAC-002", "联系人B", "13800000002", "B", 84.0),
            ("示例电器实业有限公司", "FAC-003", "联系人C", "13800000003", "B", 88.0),
            ("示例家居用品制造厂", "FAC-004", "联系人D", "13800000004", "A", 94.0),
            ("示例户外用品有限公司", "FAC-005", "联系人E", "13800000005", "C", 72.0),
        ]
        sup_map = {}
        for name, code, contact, phone, tier, score in suppliers_data:
            s = Supplier(
                name=name,
                factory_code=code,
                contact_name=contact,
                contact_phone=phone,
                reliability_tier=tier,
                delivery_score=score,
            )
            db.add(s)
            db.flush()
            sup_map[name] = s

        demo_orders = [
            {
                "department": "76司",
                "customer_name": "EU-B02",
                "supplier_name": "示例户外用品有限公司",
                "contract_no": "SC2027A001",
                "po_contract_no": "PO2027A001-1",
                "customer_po": "CPO-2027-8841",
                "merchandiser_name": merch_default,
                "sales_owner": sales_76,
                "order_date": today - timedelta(days=32),
                "product_code": "SKU-OUT-001",
                "customer_sku": "CUST-001",
                "product_name": "户外活动式攀爬架（45kg）",
                "spec_text": "户外活动式儿童攀爬架，承重45kg，需通过第三方安全拉力测试。",
                "order_qty": 1200,
                "pcs_per_ctn": 2,
                "cartons": 600,
                "total_gw": 7200,
                "total_cbm": 42.5,
                "unit_price": 86.5,
                "total_amount": 103800.0,
                "payment_term": "30%订金+带款提货",
                "port_of_loading": "NINGBO",
                "etd": today + timedelta(days=14),
                "factory_delivery_date": today + timedelta(days=9),
                "artwork_path": r"\\fileserver\share\Artwork\2027\PO2027A001-1_工艺单.pdf",
                "pre_contract_audit_result": "合格",
                "requires_lab_test": True,
                "lab_test_items": "EN71 拉力与稳定性测试",
                "lab_test_result": "未通过",
                "is_special_concession": True,
                "qc_notes": "大货已投产但第三方拉力测试未过，属于带病下行，须品质跟进整改关闭。",
                "done_stages": ["contract_sign", "artwork", "pre_sample", "material_ready", "production_start"],
                "issue_stages": {"lab_test": "拉力测试未过"},
                "factory_deposit_paid": True,
                "factory_deposit_date": today - timedelta(days=28),
            },
            {
                "department": "73司",
                "customer_name": "EU-A01",
                "supplier_name": "示例家居用品制造厂",
                "contract_no": "SC2027B002",
                "po_contract_no": "PO2027B002-1",
                "customer_po": "CPO-2027-9776",
                "merchandiser_name": merch_default,
                "sales_owner": sales_73,
                "order_date": today - timedelta(days=28),
                "product_code": "SKU-HM-070",
                "customer_sku": "CUST-094",
                "product_name": "家居清洁刷套装（96只/箱）",
                "spec_text": "PP+尼龙刷毛，吸塑背卡，统一商超条码。",
                "order_qty": 2016,
                "pcs_per_ctn": 96,
                "cartons": 21,
                "total_gw": 136.5,
                "total_cbm": 0.75,
                "unit_price": 2.6,
                "total_amount": 5241.6,
                "payment_term": "带款提货",
                "port_of_loading": "NINGBO",
                "etd": today + timedelta(days=6),
                "factory_delivery_date": today + timedelta(days=2),
                "artwork_path": r"\\fileserver\share\Artwork\2027\PO2027B002-1_工艺单.pdf",
                "pre_contract_audit_result": "合格",
                "requires_lab_test": False,
                "inspection_status": "passed",
                "inspection_report_path": r"\\fileserver\share\QA_Reports\2027\PO2027B002-1_PASS.pdf",
                "shipment_no": "SHP-202701-C01",
                "done_stages": ["contract_sign", "artwork", "pre_sample", "material_ready", "production_start", "bulk_sample", "goods_ready", "inspection"],
                "na_stages": ["lab_test"],
                "in_review_stages": ["shipping_docs"],
            },
            {
                "department": "71司",
                "customer_name": "照明认证客户",
                "supplier_name": "示例照明科技有限公司",
                "contract_no": "SC2027C003",
                "po_contract_no": "PO2027C003-1",
                "customer_po": "CPO-LIGHT-2027",
                "merchandiser_name": merch_default,
                "sales_owner": sales_71,
                "order_date": today - timedelta(days=12),
                "product_code": "SKU-LT-008",
                "customer_sku": "CUST-8801",
                "product_name": "可充电氛围灯（含 Type-C 线）",
                "spec_text": "低压锂电 1200mAh，暖光 2200K，彩盒包装，CE+RoHS。",
                "order_qty": 3000,
                "pcs_per_ctn": 24,
                "cartons": 125,
                "total_gw": 875.0,
                "total_cbm": 7.8,
                "unit_price": 32.5,
                "total_amount": 97500.0,
                "payment_term": "30%订金+月结30天",
                "port_of_loading": "NINGBO",
                "etd": today + timedelta(days=34),
                "factory_delivery_date": today + timedelta(days=28),
                "artwork_path": r"\\fileserver\share\Artwork\2027\PO2027C003-1_工艺单.pdf",
                "pre_contract_audit_result": "合格",
                "requires_lab_test": True,
                "lab_test_items": "CE-EMC / RoHS / UN38.3 电池认证",
                "lab_test_result": "测试中",
                "in_review_stages": ["artwork"],
                "waiting_partner_stages": ["pre_sample", "lab_test"],
                "factory_deposit_paid": True,
                "factory_deposit_date": today - timedelta(days=10),
                "warehouse_in_date": today - timedelta(days=5),
            },
            {
                "department": "80司",
                "customer_name": "DE-D04",
                "supplier_name": "示例电器实业有限公司",
                "contract_no": "SC2027D004",
                "po_contract_no": "PO2027D004-1",
                "customer_po": "CPO-FAN-5509",
                "merchandiser_name": merch_default,
                "sales_owner": sales_80,
                "order_date": today - timedelta(days=10),
                "product_code": "SKU-FAN-001",
                "customer_sku": "CUST-302",
                "product_name": "便携手持风扇（可替换电池版）",
                "spec_text": "可拆卸电池结构合规版，彩盒+多语种说明书。",
                "order_qty": 5000,
                "pcs_per_ctn": 40,
                "cartons": 125,
                "total_gw": 1125.0,
                "total_cbm": 9.2,
                "unit_price": 14.8,
                "total_amount": 74000.0,
                "payment_term": "20%订金+带款提货",
                "port_of_loading": "SHANTOU",
                "etd": None,
                "factory_delivery_date": today + timedelta(days=48),
                "pre_contract_audit_result": "未看样特采",
                "requires_lab_test": True,
                "lab_test_items": "欧盟电池法规可替换性 + CE",
                "done_stages": ["contract_sign"],
            },
            {
                "department": "79司",
                "customer_name": "EU-A01",
                "supplier_name": "示例家居用品制造厂",
                "contract_no": "SC2027E005",
                "po_contract_no": "PO2027E005-1",
                "customer_po": "CPO-2027-9921",
                "merchandiser_name": merch_default,
                "sales_owner": sales_79,
                "order_date": today - timedelta(days=20),
                "product_code": "SKU-RK-204",
                "customer_sku": "CUST-913",
                "product_name": "铁艺边桌与收纳架（拼柜批次）",
                "spec_text": "哑光黑喷塑铁艺，邮购盒包装，需与 73 司订单拼柜出运。",
                "order_qty": 1600,
                "pcs_per_ctn": 4,
                "cartons": 400,
                "total_gw": 3200.0,
                "total_cbm": 24.0,
                "unit_price": 24.5,
                "total_amount": 39200.0,
                "payment_term": "月结30天",
                "port_of_loading": "NINGBO",
                "etd": today + timedelta(days=18),
                "factory_delivery_date": today + timedelta(days=12),
                "artwork_path": r"\\fileserver\share\Artwork\2027\PO2027E005-1_工艺单.pdf",
                "pre_contract_audit_result": "合格",
                "requires_lab_test": False,
                "shipment_no": "SHP-202701-C01",
                "done_stages": ["contract_sign", "artwork", "pre_sample", "material_ready"],
                "warehouse_in_date": today - timedelta(days=18),
            },
        ]

        created_orders = []
        for d in demo_orders:
            done_stages = set(d.pop("done_stages", []))
            na_stages = set(d.pop("na_stages", []))
            in_review_stages = set(d.pop("in_review_stages", []))
            waiting_partner_stages = set(d.pop("waiting_partner_stages", []))
            issue_stages = d.pop("issue_stages", {})
            sup = sup_map.get(d["supplier_name"])
            ptype, cdays = infer_payment_type_and_days(d.get("payment_term", ""))
            o = OrderItem(
                supplier_id=sup.id if sup else None,
                factory_code=sup.factory_code if sup else "",
                initial_etd=d.get("etd"),
                factory_payment_type=ptype,
                factory_payment_credit_days=cdays,
                **d,
            )
            if o.warehouse_in_date and cdays:
                due_dt, pay_dt, _ = calculate_monthly_schedule(o.warehouse_in_date, cdays)
                o.factory_payment_due_date = due_dt
                o.factory_payment_planned_date = pay_dt
                o.factory_payment_status = "planned"
            db.add(o)
            db.flush()
            ms_list = build_milestones_for_order(db, o)
            for ms in ms_list:
                if ms.stage_key in done_stages:
                    ms.status = "done"
                    ms.actual_date = today - timedelta(days=2)
                    ms.updated_by = o.merchandiser_name
                elif ms.stage_key in na_stages:
                    ms.status = "na"
                    ms.updated_by = qa_default
                elif ms.stage_key in in_review_stages:
                    ms.status = "in_review"
                    ms.submitted_at = datetime.utcnow()
                    ms.updated_by = o.sales_owner if ms.stage_key == "artwork" else o.merchandiser_name
                elif ms.stage_key in waiting_partner_stages:
                    ms.status = "waiting_partner"
                    ms.submitted_at = datetime.utcnow()
                    ms.updated_by = qa_default
                if ms.stage_key in issue_stages:
                    ms.status = "issue"
                    ms.note = issue_stages[ms.stage_key]
                    ms.updated_by = qa_default
                sync_milestone_holder(db, o, ms)
            db.add(
                AuditLog(
                    order_item_id=o.id,
                    actor_name=o.merchandiser_name,
                    actor_role="merchandiser",
                    source="pdf_import",
                    action="导入采购合同",
                    detail=f"从采购合同 {o.po_contract_no} 建单，套用客户「{o.customer_name}」节点模板",
                )
            )
            db.flush()
            refresh_order_alerts(db, o)
            created_orders.append(o)

        # 为 79 司订单造一条“AI 智能体从企微同步提交的预录变更待确认行”
        if len(created_orders) >= 5:
            create_staging_proposal(
                db=db,
                order=created_orders[4],
                proposed_fields={"factory_delivery_date": (today + timedelta(days=15)).isoformat()},
                proposed_milestones={
                    "production_start": {
                        "status": "done",
                        "actual_date": today.isoformat(),
                        "note": "工厂群反馈今日已上线，完货预计微调 3 天",
                    }
                },
                source_type="mcp_agent",
                source_label="WorkBuddy · 企微跟单同步",
                submitted_by=f"{merch_default} (AI智能体)",
                summary="企微群识别到大货已上线，工厂交期建议顺延 3 天，待跟单核对确认",
            )

        # 建一个拼柜出运单，关联 73 司 + 79 司两笔订单
        ship = Shipment(
            shipment_no="SHP-202701-C01",
            customer_name="EU-A01",
            port_of_loading="NINGBO",
            etd=today + timedelta(days=6),
            container_type="40HQ",
            vessel_voyage="DEMO VESSEL 063W",
            status="booked",
            notes="73司清洁刷 + 79司铁艺边桌合并拼柜出运，节省物流包干费",
        )
        db.add(ship)
        db.flush()
        for idx in (1, 4):
            ord_obj = created_orders[idx]
            db.add(
                ShipmentOrderLink(
                    shipment_id=ship.id,
                    order_item_id=ord_obj.id,
                    allocated_qty=ord_obj.order_qty,
                    allocated_cartons=ord_obj.cartons,
                    allocated_cbm=ord_obj.total_cbm,
                    allocated_gw=ord_obj.total_gw,
                )
            )
        db.commit()
