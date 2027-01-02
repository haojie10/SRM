"""腾讯云 COS 图片存储封装（未配置密钥时自动落盘到本地 uploads/ 目录）"""
import uuid
from pathlib import Path
from config import settings


def save_image_bytes(image_bytes: bytes, ext: str = "png", prefix: str = "products") -> str:
    ext = ext.lstrip(".").lower() or "png"
    filename = f"{uuid.uuid4().hex}.{ext}"
    object_key = f"srm/{prefix}/{filename}"

    if settings.COS_SECRET_ID and settings.COS_SECRET_KEY and settings.COS_BUCKET:
        try:
            from qcloud_cos import CosConfig, CosS3Client

            cos_cfg = CosConfig(
                Region=settings.COS_REGION,
                SecretId=settings.COS_SECRET_ID,
                SecretKey=settings.COS_SECRET_KEY,
                Scheme="https",
            )
            client = CosS3Client(cos_cfg)
            client.put_object(
                Bucket=settings.COS_BUCKET,
                Body=image_bytes,
                Key=object_key,
            )
            if settings.COS_CDN_DOMAIN:
                domain = settings.COS_CDN_DOMAIN.rstrip("/")
                return f"{domain}/{object_key}"
            return f"https://{settings.COS_BUCKET}.cos.{settings.COS_REGION}.myqcloud.com/{object_key}"
        except Exception as exc:
            # COS 异常时记录日志并降级本地存储，避免阻断跟单导单
            print(f"[COS] upload failed, fallback to local: {exc}")

    target_dir = settings.UPLOAD_DIR / prefix
    target_dir.mkdir(parents=True, exist_ok=True)
    target_path = target_dir / filename
    target_path.write_bytes(image_bytes)
    return f"/uploads/{prefix}/{filename}"
