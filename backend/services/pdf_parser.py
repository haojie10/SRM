"""外贸采购合同 PDF 解析器（支持动态多行 SKU、内嵌产品图及附件测试要求提取）

支持：
- 合同头（供应商全称、联系人/电话、外销合同号、采购单号、客户PO、下单日期、经办跟单）
- 动态多行 SKU 明细表（支持跨页、多行 SKU、内嵌产品图片抽取）
- 工艺单预计提供日、条款2工厂交期与起运港、条款3付款方式
- 附件页「结构及方案要求」中的第三方检测项提取
"""
from __future__ import annotations

import io
import json
import os
import re
from datetime import datetime, date
from typing import Any, Optional
import fitz  # PyMuPDF
import pdfplumber
from PIL import Image


# 按合同号前缀猜测分司（支持通过环境变量 CONTRACT_PREFIX_MAP JSON 覆盖，例如 '{"SC80":"80司"}'）
def _load_prefix_map() -> dict[str, str]:
    raw = os.getenv("CONTRACT_PREFIX_MAP", "").strip()
    if raw:
        try:
            parsed = json.loads(raw)
            if isinstance(parsed, dict):
                return {str(k).upper(): str(v) for k, v in parsed.items()}
        except Exception:
            pass
    return {
        "PO2027D": "80司",
        "PO2027E": "79司",
        "PO2027A": "76司",
        "PO2027B": "73司",
        "PO2027C": "71司",
    }


CONTRACT_PREFIX_DEPT_MAP = _load_prefix_map()


def guess_department(contract_no: str) -> str:
    c = (contract_no or "").strip().upper()
    for prefix in sorted(CONTRACT_PREFIX_DEPT_MAP.keys(), key=len, reverse=True):
        if c.startswith(prefix):
            return CONTRACT_PREFIX_DEPT_MAP[prefix]
    return "71司"


def _parse_cn_date(text: str) -> Optional[str]:
    m = re.search(r"(20\d{2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日", text)
    if m:
        return f"{int(m.group(1)):04d}-{int(m.group(2)):02d}-{int(m.group(3)):02d}"
    m2 = re.search(r"(20\d{2})-(\d{1,2})-(\d{1,2})", text)
    if m2:
        return f"{int(m2.group(1)):04d}-{int(m2.group(2)):02d}-{int(m2.group(3)):02d}"
    return None


def _parse_en_date(text: str) -> Optional[str]:
    m = re.search(r"DATE[:：]\s*([A-Za-z]{3,9}\.?\s*\d{1,2}\s*,\s*20\d{2})", text, re.IGNORECASE)
    if not m:
        return None
    raw = re.sub(r"\s+", " ", m.group(1).replace(".", " ").strip())
    for fmt in ("%b %d, %Y", "%B %d, %Y", "%b %d , %Y", "%B %d , %Y"):
        try:
            return datetime.strptime(raw, fmt).strftime("%Y-%m-%d")
        except ValueError:
            continue
    return None


def _to_float(val: Any) -> Optional[float]:
    if val is None:
        return None
    s = re.sub(r"[^\d.\-]", "", str(val))
    if not s:
        return None
    try:
        return float(s)
    except ValueError:
        return None


def _to_int(val: Any) -> Optional[int]:
    f = _to_float(val)
    return int(round(f)) if f is not None else None


def _clean_cell(val: Any) -> str:
    if val is None:
        return ""
    return re.sub(r"\s+", " ", str(val)).strip()


def _extract_embedded_images(pdf_bytes: bytes) -> list[dict[str, Any]]:
    """按页码与视觉 Y 坐标提取 PDF 内嵌产品图（支持同图复用多行与旋转页面）"""
    doc = fitz.open(stream=pdf_bytes, filetype="pdf")
    images: list[dict[str, Any]] = []
    for page_idx, page in enumerate(doc):
        rot_mat = page.rotation_matrix
        for img_info in page.get_images(full=True):
            xref = img_info[0]
            rects = page.get_image_rects(xref)
            if not rects:
                continue
            valid_rects = [r for r in rects if r.width >= 15 and r.height >= 15]
            if not valid_rects:
                continue

            base_img = doc.extract_image(xref)
            img_bytes = base_img["image"]
            ext = base_img.get("ext", "png")
            # 统一转 JPEG 并压缩到合理展示尺寸（同一 xref 复用多行时只转码一次）
            try:
                im = Image.open(io.BytesIO(img_bytes))
                if im.mode in ("RGBA", "P"):
                    im = im.convert("RGB")
                im.thumbnail((600, 600))
                out = io.BytesIO()
                im.save(out, format="JPEG", quality=85)
                img_bytes = out.getvalue()
                ext = "jpg"
            except Exception:
                pass

            for r in valid_rects:
                disp = r * rot_mat
                images.append({
                    "page": page_idx,
                    "y0": disp.y0,
                    "y1": disp.y1,
                    "x0": disp.x0,
                    "bytes": img_bytes,
                    "ext": ext,
                })
    doc.close()
    images.sort(key=lambda x: (x["page"], round(x["y0"], 1), round(x["x0"], 1)))
    return images


def parse_changxiang_contract_pdf(pdf_bytes: bytes) -> dict[str, Any]:
    """解析畅想采购合同 PDF，返回合同头 + SKU 行列表（含图片字节）"""
    full_pages_text: list[str] = []
    sku_rows: list[dict[str, Any]] = []
    attachment_tests: dict[str, list[str]] = {}

    embedded_images = _extract_embedded_images(pdf_bytes)

    with pdfplumber.open(io.BytesIO(pdf_bytes)) as pdf:
        for p_idx, page in enumerate(pdf.pages):
            text = page.extract_text() or ""
            full_pages_text.append(text)

            # 检测是否为附件「结构及方案要求」页
            if "结构及方案要求" in text:
                sku_m = re.search(r"产品编号[:：]\s*([^\s(（]+)", text)
                target_sku = sku_m.group(1).strip() if sku_m else ""
                tables = page.extract_tables() or []
                for tbl in tables:
                    for row in tbl:
                        cells = [_clean_cell(c) for c in row]
                        if not cells or "参数名称" in cells[0] or "结构及方案要求" in cells[0]:
                            continue
                        # 列：参数名称 | 参数内容 | 是否测试 | 测试方法和接受标准
                        need_test = cells[2] if len(cells) > 2 else ""
                        method = " ".join(c for c in cells[3:] if c).strip()
                        if need_test and any(k in need_test for k in ("是", "Y", "y", "需", "测试")):
                            attachment_tests.setdefault(target_sku, []).append(
                                f"{cells[0]}: {method or cells[1]}"
                            )
                continue

            # 提取主表 SKU 明细
            tables = page.extract_tables() or []
            for tbl in tables:
                header_idx = -1
                for idx, row in enumerate(tbl):
                    joined = "".join(_clean_cell(c) for c in row)
                    if "产品编号" in joined and "客户货号" in joined:
                        header_idx = idx
                        break
                if header_idx < 0:
                    continue

                # 建立列索引映射（合并 header_idx 与上一行跨行表头，如「产品审核结果」「备注信息」）
                hdr_row = [_clean_cell(c) for c in tbl[header_idx]]
                prev_row = [_clean_cell(c) for c in tbl[header_idx - 1]] if header_idx > 0 else []
                merged_hdr = [
                    f"{prev_row[i] if i < len(prev_row) else ''} {hdr_row[i]}".strip()
                    for i in range(len(hdr_row))
                ]
                col_map: dict[str, int] = {}
                for c_idx, raw_cell in enumerate(merged_hdr):
                    cell = raw_cell.replace(" ", "")
                    if "产品编号" in cell:
                        col_map["product_code"] = c_idx
                    elif "客户货号" in cell:
                        col_map["customer_sku"] = c_idx
                    elif "规格" in cell:
                        col_map["spec_text"] = c_idx
                    elif "包装" in cell and "样" not in cell:
                        col_map["packaging"] = c_idx
                    elif "内盒" in cell:
                        col_map["inner_box"] = c_idx
                    elif "外箱" in cell:
                        col_map["pcs_per_ctn"] = c_idx
                    elif "订量" in cell:
                        col_map["order_qty"] = c_idx
                    elif "箱数" in cell:
                        col_map["cartons"] = c_idx
                    elif "单价" in cell:
                        col_map["unit_price"] = c_idx
                    elif "金额" in cell:
                        col_map["total_amount"] = c_idx
                    elif "出货" in cell:
                        col_map["shipping_sample_qty"] = c_idx
                    elif "审核" in cell:
                        col_map["pre_contract_audit_result"] = c_idx
                    elif "备注" in cell:
                        col_map["remarks"] = c_idx

                # 毛重与体积在表中各出现两次（单箱 vs 总计）
                gw_cols = [i for i, c in enumerate(hdr_row) if "毛重" in c]
                cbm_cols = [i for i, c in enumerate(hdr_row) if "体积" in c]
                if len(gw_cols) >= 1:
                    col_map["unit_gw"] = gw_cols[0]
                if len(gw_cols) >= 2:
                    col_map["total_gw"] = gw_cols[1]
                if len(cbm_cols) >= 1:
                    col_map["unit_cbm"] = cbm_cols[0]
                if len(cbm_cols) >= 2:
                    col_map["total_cbm"] = cbm_cols[1]

                # 跳过副表头行（如 "个/盒 个/箱 Kg/箱 M3/箱 RMB"）与 TOTAL 汇总行
                for r_idx in range(header_idx + 1, len(tbl)):
                    row = tbl[r_idx]
                    cells = [_clean_cell(c) for c in row]
                    row_joined = "".join(cells)
                    if not row_joined:
                        continue
                    if "个/盒" in row_joined or "RMB" in row_joined or "TOTAL" in row_joined.upper():
                        continue
                    if "工艺单预计" in row_joined:
                        continue

                    def get_col(name: str) -> str:
                        ci = col_map.get(name)
                        if ci is None or ci >= len(cells):
                            return ""
                        return cells[ci]

                    p_code = get_col("product_code").replace(" ", "")
                    qty = _to_int(get_col("order_qty"))
                    if not p_code and not qty:
                        continue

                    spec_raw = row[col_map["spec_text"]] if "spec_text" in col_map and col_map["spec_text"] < len(row) else ""
                    spec_clean = (spec_raw or "").strip()
                    # 从规格首句提炼简洁产品名
                    first_line = spec_clean.splitlines()[0] if spec_clean else ""
                    product_name = re.split(r"[，,。;；]", first_line)[0][:40] if first_line else p_code

                    sku_rows.append({
                        "page": p_idx,
                        "product_code": p_code,
                        "customer_sku": get_col("customer_sku").replace(" ", ""),
                        "product_name": product_name,
                        "spec_text": spec_clean,
                        "packaging": get_col("packaging").replace(" ", ""),
                        "inner_box": get_col("inner_box"),
                        "pcs_per_ctn": _to_int(get_col("pcs_per_ctn")),
                        "unit_gw": _to_float(get_col("unit_gw")),
                        "unit_cbm": _to_float(get_col("unit_cbm")),
                        "order_qty": qty or 0,
                        "cartons": _to_float(get_col("cartons")),
                        "total_gw": _to_float(get_col("total_gw")),
                        "total_cbm": _to_float(get_col("total_cbm")),
                        "unit_price": _to_float(get_col("unit_price")),
                        "total_amount": _to_float(get_col("total_amount")),
                        "shipping_sample_qty": _to_int(get_col("shipping_sample_qty")),
                        "pre_contract_audit_result": get_col("pre_contract_audit_result") or "待补审核",
                        "remarks": get_col("remarks"),
                        "image_bytes": None,
                        "image_ext": None,
                    })

    all_text = "\n".join(full_pages_text)

    # 解析合同头字段
    supplier_m = re.search(r"TO[:：]\s*([^\n]+?)(?:\s+合同号|\n|$)", all_text)
    supplier_name = supplier_m.group(1).strip() if supplier_m else ""

    attn_m = re.search(r"ATTN[:：]\s*([^\n]+?)(?:\s+客户订单号|\n|$)", all_text)
    contact_name = attn_m.group(1).strip() if attn_m else ""

    phone_m = re.search(r"电话[:：]\s*(\d[\d\-]{6,})", all_text)
    contact_phone = phone_m.group(1).strip() if phone_m else ""

    contract_m = re.search(r"合同号[:：]\s*([A-Za-z0-9\-_]+)", all_text)
    contract_no = contract_m.group(1).strip() if contract_m else ""

    po_contract_m = re.search(r"采购单号[:：]\s*([A-Za-z0-9\-_]+)", all_text)
    po_contract_no = po_contract_m.group(1).strip() if po_contract_m else contract_no

    cust_po_m = re.search(r"客户订单号[:：]\s*([A-Za-z0-9\-_/]+)", all_text)
    customer_po = cust_po_m.group(1).strip() if cust_po_m else ""

    merch_m = re.search(r"经办人[:：]\s*([^\s\n供]+)", all_text)
    merchandiser_name = merch_m.group(1).strip() if merch_m else ""

    # 日期提取
    order_date = _parse_en_date(all_text)
    if not order_date:
        dt_m = re.search(r"日\s*期[:：]\s*(20\d{2}-\d{2}-\d{2})", all_text)
        order_date = dt_m.group(1) if dt_m else date.today().isoformat()

    artwork_m = re.search(r"工艺单预计于\s*([^提\n]+)", all_text)
    artwork_plan_date = _parse_cn_date(artwork_m.group(1)) if artwork_m else None

    delivery_m = re.search(r"2、交货时间[^：:]*[:：]\s*([^\n]+)", all_text)
    delivery_clause = delivery_m.group(1) if delivery_m else ""
    factory_delivery_date = _parse_cn_date(delivery_clause)

    port = "NINGBO"
    for cn_port, en_port in [("宁波", "NINGBO"), ("深圳", "SHENZHEN"), ("上海", "SHANGHAI"), ("义乌", "YIWU"), ("汕头", "SHANTOU"), ("青岛", "QINGDAO"), ("厦门", "XIAMEN")]:
        if cn_port in delivery_clause:
            port = en_port
            break

    # 付款方式提取
    pay_m = re.search(r"(\d+%\s*[^\n。；;]*?(?:提货|结货|月结[^\n。；;]*|订金[^\n。；;]*))", all_text)
    payment_term = pay_m.group(1).strip() if pay_m else ""
    if not payment_term:
        pay_m2 = re.search(r"(带款提货|带款结货|月结\d+天)", all_text)
        payment_term = pay_m2.group(1) if pay_m2 else ""

    # 匹配图片、合同内同 SKU 行次（line_no）及按行拆分的客户PO建议
    po_parts = [p.strip() for p in re.split(r"[/,，、;；]+", customer_po) if p.strip()] if customer_po else []
    sku_seq: dict[str, int] = {}
    for idx, sku in enumerate(sku_rows):
        code = sku["product_code"]
        sku_seq[code] = sku_seq.get(code, 0) + 1
        sku["line_no"] = sku_seq[code]
        sku["customer_po"] = po_parts[idx] if len(po_parts) == len(sku_rows) and len(sku_rows) > 1 else customer_po
        if idx < len(embedded_images):
            sku["image_bytes"] = embedded_images[idx]["bytes"]
            sku["image_ext"] = embedded_images[idx]["ext"]
        # 挂接第 2 页测试要求
        tests = attachment_tests.get(sku["product_code"], [])
        sku["requires_lab_test"] = len(tests) > 0
        sku["lab_test_items"] = "；".join(tests)

    return {
        "header": {
            "supplier_name": supplier_name,
            "contact_name": contact_name,
            "contact_phone": contact_phone,
            "contract_no": contract_no,
            "po_contract_no": po_contract_no,
            "customer_po": customer_po,
            "order_date": order_date,
            "merchandiser_name": merchandiser_name,
            "artwork_plan_date": artwork_plan_date,
            "factory_delivery_date": factory_delivery_date,
            "port_of_loading": port,
            "payment_term": payment_term,
            "suggested_department": guess_department(contract_no),
        },
        "items": sku_rows,
    }
