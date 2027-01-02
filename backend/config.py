"""SRM 后端全局配置（支持环境变量覆盖）"""
import os
from pathlib import Path
from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent
load_dotenv(BASE_DIR / ".env")


class Settings:
    APP_NAME: str = os.getenv("APP_NAME", "SRM 订单协同系统")
    DATABASE_URL: str = os.getenv(
        "DATABASE_URL",
        f"sqlite:///{(BASE_DIR / 'data' / 'srm.db').as_posix()}",
    )

    JWT_SECRET_KEY: str = os.getenv(
        "JWT_SECRET_KEY", "srm-dev-change-me-in-production"
    )
    JWT_ALGORITHM: str = "HS256"
    JWT_EXPIRE_HOURS: int = int(os.getenv("JWT_EXPIRE_HOURS", "168"))  # 7 天

    # 首次初始化员工账号使用的初始密码（务必通过 .env 配置，切勿提交真实密码到 Git）
    INITIAL_USER_PASSWORD: str = os.getenv("INITIAL_USER_PASSWORD", "ChangeMe123!")
    # 可选自定义花名册路径；留空时优先加载 backend/roster.local.json，否则加载脱敏模板 backend/roster.example.json
    ROSTER_FILE: str = os.getenv("ROSTER_FILE", "")

    # 腾讯云 COS 配置（留空时自动降级存本地 uploads/，便于本机调试）
    COS_SECRET_ID: str = os.getenv("COS_SECRET_ID", "")
    COS_SECRET_KEY: str = os.getenv("COS_SECRET_KEY", "")
    COS_REGION: str = os.getenv("COS_REGION", "ap-shanghai")
    COS_BUCKET: str = os.getenv("COS_BUCKET", "")
    COS_CDN_DOMAIN: str = os.getenv("COS_CDN_DOMAIN", "")  # 可选自定义加速域名

    # 企微群机器人 Webhook（每日异常日报）
    WECOM_WEBHOOK_URL: str = os.getenv("WECOM_WEBHOOK_URL", "")
    DAILY_REPORT_HOUR: int = int(os.getenv("DAILY_REPORT_HOUR", "17"))
    DAILY_REPORT_MINUTE: int = int(os.getenv("DAILY_REPORT_MINUTE", "30"))

    # 生产部署设为 false：仅初始化员工账号与客户模板，不注入演示假订单
    SEED_DEMO_ORDERS: bool = os.getenv("SEED_DEMO_ORDERS", "true").lower() in ("1", "true", "yes")

    UPLOAD_DIR: Path = BASE_DIR / "uploads"
    DATA_DIR: Path = BASE_DIR / "data"
    CORS_ORIGINS: list[str] = [
        o.strip()
        for o in os.getenv(
            "CORS_ORIGINS",
            "http://localhost:5173,http://127.0.0.1:5173",
        ).split(",")
        if o.strip()
    ]


settings = Settings()
settings.UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
settings.DATA_DIR.mkdir(parents=True, exist_ok=True)
