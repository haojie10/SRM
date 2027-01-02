"""认证、个人 MCP Token 鉴权、行级分司隔离与字段级读写权限控制"""
from datetime import datetime, timedelta
import secrets
from typing import Optional
import bcrypt
from fastapi import Depends, HTTPException, Header, status
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from jose import JWTError, jwt
from sqlalchemy.orm import Session

from config import settings
from database import get_db
from models import User, SystemSetting

bearer_scheme = HTTPBearer(auto_error=False)

ROLE_LABELS = {
    "admin": "管理层",
    "supply_manager": "供管经理",
    "merchandiser": "跟单",
    "qa": "品质(QA)",
    "sales": "业务",
    "finance": "财务",
}

# 可查看采购单价与总金额的角色（本司业务、跟单、供管经理、财务、管理层；品质不看价格）
PRICE_VISIBLE_ROLES = {"admin", "supply_manager", "merchandiser", "sales", "finance"}

# 岗位信息边界定义：
# - 管理层/供管经理/跟单：全公司、全节点（主控）
# - 业务：仅本分司订单，但可看本分司订单的全部节点信息（品质、生产、财务交单等）
# - 品质端口（QA）：全公司订单，但仅看品质相关节点与预警（不看价格/付款/财务/生产排期）
# - 财务端口（Finance）：全公司订单，但仅看财务相关节点与预警（合同回签、出运交单、付款、单价/总额、拼柜出运）
QA_STAGE_KEYS = {"pre_sample", "lab_test", "bulk_sample", "inspection"}
QA_ALERT_STAGE_KEYS = {
    "pre_sample",
    "lab_test",
    "bulk_sample",
    "inspection",
    "pre_contract_audit",
    "special_concession",
}
QA_ALERT_TYPES = {"qa_special", "qa_lab_test", "qc_failed"}

FINANCE_STAGE_KEYS = {"contract_sign", "shipping_docs"}
FINANCE_ALERT_STAGE_KEYS = {"contract_sign", "shipping_docs"}
FINANCE_ALERT_TYPES = {"contract_unsigned"}

# 不同角色可编辑的主订单字段白名单（字段级权限）
ROLE_EDITABLE_FIELDS = {
    "admin": {"*"},
    "supply_manager": {
        "department", "customer_name", "supplier_name", "factory_code", "customer_po",
        "merchandiser_name", "sales_owner", "etd", "sales_delivery_date",
        "factory_delivery_date", "artwork_plan_date", "artwork_path", "order_qty",
        "pcs_per_ctn", "cartons", "unit_gw", "total_gw", "unit_cbm", "total_cbm",
        "unit_price", "total_amount", "payment_term", "port_of_loading",
        "shipment_no", "remarks", "is_archived",
        "factory_payment_type", "factory_payment_credit_days", "warehouse_in_date",
        "factory_payment_due_date", "factory_deposit_paid", "factory_deposit_date",
        "factory_deposit_amount", "factory_invoice_amount", "factory_payment_status", "factory_payment_planned_date",
        "factory_payment_date", "factory_payment_note", "factory_payment_archived",
    },
    "merchandiser": {
        "department", "customer_name", "supplier_name", "factory_code", "customer_po",
        "merchandiser_name", "sales_delivery_date", "factory_delivery_date",
        "artwork_plan_date", "order_qty", "pcs_per_ctn", "cartons", "unit_gw",
        "total_gw", "unit_cbm", "total_cbm", "unit_price", "total_amount",
        "payment_term", "port_of_loading", "shipment_no", "remarks", "is_archived",
        "factory_payment_type", "factory_payment_credit_days", "warehouse_in_date",
        "factory_payment_due_date", "factory_deposit_paid", "factory_deposit_date",
        "factory_deposit_amount", "factory_invoice_amount", "factory_payment_status", "factory_payment_planned_date",
        "factory_payment_date", "factory_payment_note", "factory_payment_archived",
    },
    "qa": {
        "pre_contract_audit_result", "pre_sample_path", "requires_lab_test",
        "lab_test_items", "lab_test_result", "lab_test_report_path",
        "is_special_concession", "inspection_status", "inspection_report_path",
        "qc_notes",
    },
    "sales": {
        "etd", "sales_delivery_date", "sales_owner", "artwork_path", "remarks",
    },
    "finance": {
        "payment_term", "payment_date", "invoice_status", "remarks",
    },
}

# 节点所属模块与角色可编辑映射
# 内控原则：合同回签(contract_sign)与出运交单(shipping_docs)归属财务独立收口——
# 跟单线下催回签/集齐单据提交财务，必须由财务在系统点击关闭，防止人为随意修改并确保线下留痕一致。
ROLE_EDITABLE_MILESTONE_ROLES = {
    "admin": {"*"},
    "supply_manager": {"merchandiser", "supply_manager", "sales"},
    "merchandiser": {"merchandiser", "supply_manager"},
    "qa": {"qa"},
    "sales": {"sales"},
    "finance": {"finance"},
}


def hash_password(password: str) -> str:
    return bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")


def verify_password(password: str, password_hash: str) -> bool:
    try:
        return bcrypt.checkpw(password.encode("utf-8"), password_hash.encode("utf-8"))
    except Exception:
        return False


def create_access_token(user: User) -> str:
    expire = datetime.utcnow() + timedelta(hours=settings.JWT_EXPIRE_HOURS)
    payload = {
        "sub": str(user.id),
        "username": user.username,
        "role": user.role,
        "dept": user.department,
        "exp": expire,
    }
    return jwt.encode(payload, settings.JWT_SECRET_KEY, algorithm=settings.JWT_ALGORITHM)


def generate_api_token() -> str:
    return f"srm_{secrets.token_urlsafe(32)}"


def get_current_user(
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
    x_api_token: Optional[str] = Header(default=None, alias="X-API-Token"),
    db: Session = Depends(get_db),
) -> User:
    token_str = None
    if x_api_token:
        user = db.query(User).filter(User.api_token == x_api_token, User.is_active == True).first()
        if not user:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="无效的个人 API/MCP Token")
        return user

    if credentials and credentials.credentials:
        token_str = credentials.credentials
        # 也允许在 Bearer 里直接传个人 MCP Token（无 JWT 点号结构）
        if "." not in token_str:
            user = db.query(User).filter(User.api_token == token_str, User.is_active == True).first()
            if not user:
                raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="无效的个人 API/MCP Token")
            return user

        try:
            payload = jwt.decode(token_str, settings.JWT_SECRET_KEY, algorithms=[settings.JWT_ALGORITHM])
            user_id = int(payload.get("sub"))
        except (JWTError, ValueError, TypeError):
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="登录已失效，请重新登录")

        user = db.query(User).filter(User.id == user_id, User.is_active == True).first()
        if not user:
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="账号不存在或已停用")
        return user

    raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="未登录或缺少认证凭据")


def can_view_price(user: User, db: Optional[Session] = None) -> tuple[bool, bool]:
    """返回 (可看单价, 可看总价)"""
    if user.role in PRICE_VISIBLE_ROLES:
        return True, True
    if user.role == "finance" and db is not None:
        setting = db.query(SystemSetting).filter(SystemSetting.key == "finance_view_total_amount").first()
        if setting and setting.value == "true":
            return False, True
    return False, False


def can_access_department(user: User, department: str) -> bool:
    if user.role == "sales":
        return user.department == department
    return True


def can_edit_field(user: User, field_name: str) -> bool:
    allowed = ROLE_EDITABLE_FIELDS.get(user.role, set())
    return "*" in allowed or field_name in allowed


def can_edit_milestone(user: User, milestone_owner_role: str) -> bool:
    allowed = ROLE_EDITABLE_MILESTONE_ROLES.get(user.role, set())
    return "*" in allowed or milestone_owner_role in allowed


def is_milestone_visible_for_user(user: User, stage_key: str) -> bool:
    """按岗位边界判断订单进度节点是否对该角色可见"""
    if user.role == "qa":
        return stage_key in QA_STAGE_KEYS
    if user.role == "finance":
        return stage_key in FINANCE_STAGE_KEYS
    return True


def is_alert_visible_for_user(user: User, alert) -> bool:
    """按岗位边界判断警示是否对该角色可见（业务的分司隔离由外层订单查询保证）"""
    if user.role == "qa":
        return (
            alert.owner_role == "qa"
            or alert.alert_type in QA_ALERT_TYPES
            or alert.stage_key in QA_ALERT_STAGE_KEYS
        )
    if user.role == "finance":
        return (
            alert.owner_role == "finance"
            or alert.alert_type in FINANCE_ALERT_TYPES
            or alert.stage_key in FINANCE_ALERT_STAGE_KEYS
        )
    return True


def require_roles(*roles: str):
    def checker(user: User = Depends(get_current_user)) -> User:
        if user.role not in roles:
            raise HTTPException(status_code=403, detail="当前账号无权执行此操作")
        return user
    return checker
