"""核心数据模型：用户权限、客户模板、供应商、订单行、节点、警示闭环、预录差异、拼柜出运与审计时间线"""
from datetime import datetime, date
from sqlalchemy import (
    Boolean,
    Column,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    String,
    Text,
    JSON,
)
from sqlalchemy.orm import relationship
from database import Base


class User(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True, index=True)
    username = Column(String(64), unique=True, nullable=False, index=True)
    full_name = Column(String(64), nullable=False)
    password_hash = Column(String(255), nullable=False)
    # admin / supply_manager / merchandiser / qa / sales / finance
    role = Column(String(32), nullable=False, index=True)
    # 分司：ALL / 71司 / 73司 / 76司 / 79司 / 80司
    department = Column(String(32), nullable=False, default="ALL")
    title = Column(String(64), default="")
    employee_no = Column(String(32), default="")
    wecom_userid = Column(String(64), nullable=True)  # 预留企微扫码绑定
    api_token = Column(String(128), unique=True, nullable=True, index=True)  # 个人 MCP/API Token
    is_active = Column(Boolean, default=True)
    created_at = Column(DateTime, default=datetime.utcnow)


class CustomerTemplate(Base):
    """按客户配置的节点时间倒推模板（跟单/供管经理/管理层维护）"""
    __tablename__ = "customer_templates"

    id = Column(Integer, primary_key=True, index=True)
    customer_code = Column(String(100), unique=True, nullable=False, index=True)  # 如 "DEFAULT"、"EU-A01"、"US-C03"
    display_name = Column(String(120), nullable=False)
    description = Column(Text, default="")
    is_default = Column(Boolean, default=False)
    # JSON list: [{key, name, enabled, offset_days, anchor: "etd"|"order_date", owner_role, sort_order}]
    stages_config = Column(JSON, nullable=False, default=list)
    updated_by = Column(String(64), default="")
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)


class Supplier(Base):
    """供应商主档案（支撑工厂可靠度分级与后续交付评分）"""
    __tablename__ = "suppliers"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String(200), unique=True, nullable=False, index=True)
    factory_code = Column(String(64), default="", index=True)  # 如 F-001
    contact_name = Column(String(64), default="")
    contact_phone = Column(String(64), default="")
    # A(核心可靠) / B(常规) / C(重点盯防) / D(淘汰观察)
    reliability_tier = Column(String(16), default="B")
    delivery_score = Column(Float, default=100.0)
    notes = Column(Text, default="")
    created_at = Column(DateTime, default=datetime.utcnow)


class OrderItem(Base):
    """订单执行明细行（粒度 = 采购单号 × SKU × 交期批次）"""
    __tablename__ = "order_items"

    id = Column(Integer, primary_key=True, index=True)
    department = Column(String(32), nullable=False, index=True)  # 71司 / 73司 / 76司 / 79司 / 80司
    customer_name = Column(String(120), nullable=False, index=True)  # 如 EU-A01 / US-C03
    supplier_id = Column(Integer, ForeignKey("suppliers.id"), nullable=True)
    supplier_name = Column(String(200), nullable=False, index=True)
    factory_code = Column(String(64), default="")

    contract_no = Column(String(80), nullable=False, index=True)  # 外销合同号 SC2027001
    po_contract_no = Column(String(80), nullable=False, index=True)  # 采购单号 PO2027001-1
    customer_po = Column(String(100), default="", index=True)  # 客户订单号 CUST-PO-001
    merchandiser_name = Column(String(64), default="")
    sales_owner = Column(String(64), default="")
    order_date = Column(Date, nullable=True)

    # 产品与包装信息（来自采购合同）
    product_code = Column(String(120), nullable=False, index=True)  # SKU-001
    line_no = Column(Integer, nullable=False, default=1)  # 同采购单内同产品编号的行次（1, 2...）
    customer_sku = Column(String(120), default="", index=True)  # CUST-SKU-001
    product_name = Column(String(200), default="")
    spec_text = Column(Text, default="")
    image_url = Column(String(500), default="")
    packaging = Column(String(64), default="")
    inner_box = Column(String(32), default="")
    pcs_per_ctn = Column(Integer, nullable=True)
    order_qty = Column(Integer, nullable=False, default=0)
    cartons = Column(Float, nullable=True)
    unit_gw = Column(Float, nullable=True)
    total_gw = Column(Float, nullable=True)
    unit_cbm = Column(Float, nullable=True)
    total_cbm = Column(Float, nullable=True)
    shipping_sample_qty = Column(Integer, nullable=True)

    # 价格与条款（按角色权限脱敏）
    unit_price = Column(Float, nullable=True)
    total_amount = Column(Float, nullable=True)
    currency = Column(String(16), default="RMB")
    payment_term = Column(String(200), default="")
    port_of_loading = Column(String(64), default="NINGBO")
    remarks = Column(Text, default="")

    # 核心交期基准：有 ETD 用 ETD，无 ETD 用工厂交期倒推
    etd = Column(Date, nullable=True, index=True)
    initial_etd = Column(Date, nullable=True)  # 首次确认的外销 ETD（用于追踪 ETD 偏移）
    etd_change_count = Column(Integer, default=0, nullable=False)  # ETD 二次修改次数
    sales_delivery_date = Column(Date, nullable=True)
    factory_delivery_date = Column(Date, nullable=True, index=True)
    artwork_plan_date = Column(Date, nullable=True)
    artwork_path = Column(String(500), default="")  # 业务提供的工艺单内部路径（局域网路径或 URL）

    # 品质双控点 & 产前样/第三方检测/验货报告路径
    pre_contract_audit_result = Column(String(64), default="合格")  # 合格 / 未看样特采 / 待补审核
    pre_sample_path = Column(String(500), default="")  # 产前样路径（局域网路径或 URL）
    requires_lab_test = Column(Boolean, default=False)
    lab_test_items = Column(Text, default="")
    lab_test_result = Column(String(64), default="")  # 通过 / 未通过 / 测试中 / 无需测试
    lab_test_report_path = Column(String(500), default="")  # 第三方检测报告路径（局域网路径或 URL）
    is_special_concession = Column(Boolean, default=False)  # 特采 / 带病下行
    inspection_status = Column(String(32), default="pending")  # pending / passed / failed
    inspection_report_path = Column(String(500), default="")  # 局域网路径或 URL
    qc_notes = Column(Text, default="")

    # 出运与财务
    shipment_no = Column(String(80), default="", index=True)
    payment_date = Column(Date, nullable=True)
    invoice_status = Column(String(64), default="未开票")  # 未开票 / 已交 / 已核销

    # 跟单供应商付款台账（支持带款提货 / 月结自动算排款日 / 定金+尾款 / 付完独立归档）
    factory_payment_type = Column(String(24), default="cod", index=True)  # cod(带款提货) / monthly(月结) / deposit_balance(定金+尾款)
    factory_payment_credit_days = Column(Integer, nullable=True)  # 月结账期天数（如 30/45/60）
    warehouse_in_date = Column(Date, nullable=True)  # 进仓日（月结推算到期日基准）
    factory_payment_due_date = Column(Date, nullable=True)  # 账期到期日（进仓日 + 账期天数）
    factory_deposit_paid = Column(Boolean, default=False, nullable=False)  # 定金是否已付
    factory_deposit_date = Column(Date, nullable=True)  # 定金实付日
    factory_deposit_amount = Column(Float, nullable=True)  # 定金金额（可选）
    factory_invoice_amount = Column(Float, nullable=True)  # 开票金额（跟单按实际扣款/结算金额填写）
    factory_payment_status = Column(String(24), default="unscheduled", index=True)  # unscheduled / planned / paid
    factory_payment_planned_date = Column(Date, nullable=True, index=True)
    factory_payment_date = Column(Date, nullable=True)
    factory_payment_note = Column(Text, default="")
    factory_payment_archived = Column(Boolean, default=False, nullable=False, index=True)  # 付完后跟单可独立归档此笔付款

    # 状态与归档
    is_archived = Column(Boolean, default=False, index=True)
    archived_at = Column(DateTime, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    milestones = relationship(
        "OrderMilestone",
        back_populates="order_item",
        cascade="all, delete-orphan",
        order_by="OrderMilestone.sort_order",
    )
    alerts = relationship(
        "OrderAlert",
        back_populates="order_item",
        cascade="all, delete-orphan",
        order_by="OrderAlert.created_at.desc()",
    )
    stagings = relationship(
        "PendingStaging",
        back_populates="order_item",
        cascade="all, delete-orphan",
        order_by="PendingStaging.created_at.desc()",
    )
    audit_logs = relationship(
        "AuditLog",
        back_populates="order_item",
        cascade="all, delete-orphan",
        order_by="AuditLog.created_at.desc()",
    )


class OrderMilestone(Base):
    """订单进度节点（不同客户对应不同模板与倒推计划日）"""
    __tablename__ = "order_milestones"

    id = Column(Integer, primary_key=True, index=True)
    order_item_id = Column(Integer, ForeignKey("order_items.id", ondelete="CASCADE"), nullable=False, index=True)
    stage_key = Column(String(48), nullable=False)
    stage_name = Column(String(64), nullable=False)
    sort_order = Column(Integer, default=0)
    owner_role = Column(String(32), default="merchandiser")  # 节点最终收口/主责岗位
    owner_name = Column(String(64), default="")
    holder_role = Column(String(32), default="")  # 当前责任人岗位（sales/merchandiser/qa/finance，闭环为空）
    holder_name = Column(String(64), default="")  # 当前责任人姓名
    planned_date = Column(Date, nullable=True)
    is_manual_date = Column(Boolean, default=False, nullable=False)  # True 表示人工已手调锁定，改 ETD 不自动覆盖
    actual_date = Column(Date, nullable=True)  # 严格由点击确认按钮时的系统日期写入
    submitted_at = Column(DateTime, nullable=True)  # 最近一次交接/推送/提交的系统时间戳（防倒填）
    # pending / waiting_partner / in_review / rejected / done / issue / na
    status = Column(String(24), default="pending")
    reject_count = Column(Integer, default=0, nullable=False)  # 退回次数
    revision_count = Column(Integer, default=0, nullable=False)  # 改期/重开修改次数
    last_reject_reason = Column(Text, default="")  # 最近一次退回原因
    note = Column(Text, default="")
    updated_by = Column(String(64), default="")
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    order_item = relationship("OrderItem", back_populates="milestones")


class OrderAlert(Base):
    """警示闭环单：核心原则“不硬卡，但必须明确责任人关闭并留痕”"""
    __tablename__ = "order_alerts"

    id = Column(Integer, primary_key=True, index=True)
    order_item_id = Column(Integer, ForeignKey("order_items.id", ondelete="CASCADE"), nullable=False, index=True)
    # overdue / contract_unsigned / qa_special / qa_lab_test / qc_failed / etd_missing / artwork_send_pending / staging_pending
    alert_type = Column(String(48), nullable=False, index=True)
    severity = Column(String(16), nullable=False, default="red")  # red / yellow
    title = Column(String(200), nullable=False)
    description = Column(Text, default="")
    stage_key = Column(String(48), default="")
    owner_role = Column(String(32), nullable=False)
    owner_name = Column(String(64), nullable=False)
    status = Column(String(16), default="open", index=True)  # open / closed
    close_note = Column(Text, default="")
    closed_by = Column(String(64), default="")
    closed_at = Column(DateTime, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)

    order_item = relationship("OrderItem", back_populates="alerts")


class PendingStaging(Base):
    """预录差异待确认行（畅想合同改单重导 & 外部 AI 智能体 MCP 写入共用此机制）"""
    __tablename__ = "pending_stagings"

    id = Column(Integer, primary_key=True, index=True)
    order_item_id = Column(Integer, ForeignKey("order_items.id", ondelete="CASCADE"), nullable=False, index=True)
    # contract_reimport / mcp_agent / wecom_sync
    source_type = Column(String(32), nullable=False)
    source_label = Column(String(200), nullable=False)
    submitted_by = Column(String(64), nullable=False)
    summary = Column(Text, default="")
    # 合并原行所有已有数据 + 新变更数据后的完整预览
    merged_payload = Column(JSON, nullable=False, default=dict)
    # 差异明细：{"order_qty": {"label": "订量", "old": 10032, "new": 12000}, ...}
    diff_fields = Column(JSON, nullable=False, default=dict)
    # pending / approved / rejected
    status = Column(String(24), default="pending", index=True)
    reviewed_by = Column(String(64), default="")
    reviewed_at = Column(DateTime, nullable=True)
    review_note = Column(Text, default="")
    created_at = Column(DateTime, default=datetime.utcnow)

    order_item = relationship("OrderItem", back_populates="stagings")


class AuditLog(Base):
    """订单全生命周期变更留痕与时间线"""
    __tablename__ = "audit_logs"

    id = Column(Integer, primary_key=True, index=True)
    order_item_id = Column(Integer, ForeignKey("order_items.id", ondelete="CASCADE"), nullable=False, index=True)
    stage_key = Column(String(48), default="", index=True)  # 关联节点 key（用于双处留痕：节点内+订单全局）
    actor_name = Column(String(64), nullable=False)
    actor_role = Column(String(32), default="")
    source = Column(String(32), default="web")  # web / pdf_import / mcp_agent / system
    action = Column(String(64), nullable=False)
    field_name = Column(String(64), default="")
    old_value = Column(Text, default="")
    new_value = Column(Text, default="")
    detail = Column(Text, default="")
    created_at = Column(DateTime, default=datetime.utcnow, index=True)

    order_item = relationship("OrderItem", back_populates="audit_logs")


class Shipment(Base):
    """出运/拼柜管理（支持一合同多批出运 & 多合同拼一柜）"""
    __tablename__ = "shipments"

    id = Column(Integer, primary_key=True, index=True)
    shipment_no = Column(String(80), unique=True, nullable=False, index=True)
    customer_name = Column(String(120), default="")
    port_of_loading = Column(String(64), default="NINGBO")
    etd = Column(Date, nullable=True)
    atd = Column(Date, nullable=True)  # 实际开船日
    container_type = Column(String(32), default="40HQ")
    vessel_voyage = Column(String(120), default="")
    bl_no = Column(String(80), default="")
    doc_submitted_at = Column(Date, nullable=True)  # 出运交单日期（周会要求装运后3天内）
    status = Column(String(32), default="planning")  # planning / booked / loaded / shipped / docs_done
    notes = Column(Text, default="")
    created_at = Column(DateTime, default=datetime.utcnow)

    items = relationship("ShipmentOrderLink", back_populates="shipment", cascade="all, delete-orphan")


class ShipmentOrderLink(Base):
    __tablename__ = "shipment_order_links"

    id = Column(Integer, primary_key=True, index=True)
    shipment_id = Column(Integer, ForeignKey("shipments.id", ondelete="CASCADE"), nullable=False)
    order_item_id = Column(Integer, ForeignKey("order_items.id", ondelete="CASCADE"), nullable=False)
    allocated_qty = Column(Integer, nullable=True)
    allocated_cartons = Column(Float, nullable=True)
    allocated_cbm = Column(Float, nullable=True)
    allocated_gw = Column(Float, nullable=True)

    shipment = relationship("Shipment", back_populates="items")
    order_item = relationship("OrderItem")


class SystemSetting(Base):
    """系统配置键值对（企微 Webhook、日报时间、财务价格开关等）"""
    __tablename__ = "system_settings"

    key = Column(String(64), primary_key=True)
    value = Column(Text, default="")
    updated_by = Column(String(64), default="")
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)
