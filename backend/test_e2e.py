"""SRM 端到端集成验收测试（权限隔离、合同导入、改单预录对比、MCP安全写入、局域网路径、财务收口内控与节点手调锁定）"""
import json
import os
import sys
from datetime import date, datetime, timedelta
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
BASE_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(BASE_DIR))

# 使用独立脱敏测试数据库 + 示例花名册 + 临时测试密码，不读取也不污染任何私有生产数据
test_db = BASE_DIR / "data" / "test_e2e.db"
if test_db.exists():
    test_db.unlink()
TEST_PASS = "DemoPass2027!"
os.environ["DATABASE_URL"] = f"sqlite:///{test_db.as_posix()}"
os.environ["ROSTER_FILE"] = str(BASE_DIR / "roster.example.json")
os.environ["INITIAL_USER_PASSWORD"] = TEST_PASS
os.environ["SEED_DEMO_ORDERS"] = "true"

from fastapi.testclient import TestClient
from main import app


def run():
    with TestClient(app) as client:
        # 1. 登录不同角色验证权限隔离
        def login(u, p=TEST_PASS):
            r = client.post("/api/auth/login", json={"username": u, "password": p})
            assert r.status_code == 200, r.text
            return r.json()

        admin_res = login("admin")           # 管理层
        sales71_res = login("sales_71_a")    # 71 司业务
        qa_res = login("qa_lead")            # 品质 QA
        merch_res = login("merchandiser_a")  # 跟单主管
        fin_res = login("finance_bp")        # 财务 BP

        h_admin = {"Authorization": f"Bearer {admin_res['access_token']}"}
        h_71 = {"Authorization": f"Bearer {sales71_res['access_token']}"}
        h_qa = {"Authorization": f"Bearer {qa_res['access_token']}"}
        h_merch = {"Authorization": f"Bearer {merch_res['access_token']}"}
        h_fin = {"Authorization": f"Bearer {fin_res['access_token']}"}

        # 管理层看全公司 5 笔演示单，且可见价格
        r_all = client.get("/api/orders", headers=h_admin).json()
        assert len(r_all["items"]) == 5
        assert r_all["items"][0]["price_visible"] is True

        # 71 司业务只能看 71 司的 1 笔单，且可见价格
        r_71 = client.get("/api/orders", headers=h_71).json()
        assert len(r_71["items"]) == 1
        assert r_71["items"][0]["department"] == "71司"
        assert r_71["items"][0]["price_visible"] is True

        # 品质看全公司 5 笔单，但采购单价/总价严格脱敏隐藏
        r_qa = client.get("/api/orders", headers=h_qa).json()
        assert len(r_qa["items"]) == 5
        assert all(it["unit_price"] is None and it["total_amount"] is None for it in r_qa["items"])

        # 业务尝试修改非 ETD 字段（如 order_qty）必须被字段级权限拦截
        ord_71_id = r_71["items"][0]["id"]
        r_forbid = client.patch(f"/api/orders/{ord_71_id}", json={"order_qty": 99999}, headers=h_71)
        assert r_forbid.status_code == 403

        print("[PASS] 1. 分司行级隔离 + 采购价脱敏 + 字段级权限拦截")

        # 2. 采购合同建单验证（脱敏测试载荷）
        parsed = {
            "header": {
                "supplier_name": "示例五金制造有限公司",
                "contact_name": "联系人A",
                "contact_phone": "13800000001",
                "contract_no": "SC2027F006",
                "po_contract_no": "PO2027F006-1",
                "customer_po": "CPO-821534",
                "order_date": "2026-12-30",
                "merchandiser_name": "跟单主管",
                "artwork_plan_date": "2026-12-25",
                "factory_delivery_date": "2027-02-25",
                "port_of_loading": "NINGBO",
                "payment_term": "100%带款提货",
                "suggested_department": "80司",
            },
            "items": [
                {
                    "line_no": 1,
                    "product_code": "SKU-LOCK-007",
                    "customer_sku": "CUST-7832",
                    "product_name": "示例密码锁产品",
                    "spec_text": "黑色，背卡包装",
                    "packaging": "SB",
                    "inner_box": "12",
                    "pcs_per_ctn": 48,
                    "unit_gw": 12.0,
                    "unit_cbm": 0.029,
                    "order_qty": 10032,
                    "cartons": 209.0,
                    "total_gw": 2508.0,
                    "total_cbm": 6.12,
                    "unit_price": 5.87,
                    "total_amount": 58887.84,
                    "shipping_sample_qty": 6,
                    "pre_contract_audit_result": "合格",
                    "remarks": "",
                    "requires_lab_test": False,
                    "lab_test_items": "",
                }
            ],
        }

        r_imp = client.post(
            "/api/contracts/confirm-import",
            json={
                "filename": "PO2027F006-1.pdf",
                "department": "80司",
                "customer_name": "US-C03",
                "sales_owner": "80司业务A",
                "header": parsed["header"],
                "items": parsed["items"],
            },
            headers=h_merch,
        )
        assert r_imp.status_code == 200, r_imp.text
        imp_data = r_imp.json()
        assert imp_data["created_count"] == 1
        new_order_id = imp_data["created_ids"][0]
        print(f"[PASS] 2. 采购合同建单验证（ID={new_order_id}, 产品审核=合格）")

        # 2.1 未填 ETD 警示不可手动关闭，必须由业务补填 ETD 后系统自动闭环
        detail_no_etd = client.get(f"/api/orders/{new_order_id}", headers=h_merch).json()
        etd_alert = next(a for a in detail_no_etd["open_alerts"] if a["alert_type"] == "etd_missing")
        assert etd_alert["can_close"] is False
        assert client.post(f"/api/alerts/{etd_alert['id']}/close", json={"close_note": "尝试关闭"}, headers=h_merch).status_code == 400
        assert client.post(f"/api/alerts/{etd_alert['id']}/close", json={"close_note": "尝试关闭"}, headers=h_admin).status_code == 400

        sales80_res = login("sales_80_a")
        h_80 = {"Authorization": f"Bearer {sales80_res['access_token']}"}
        r_fill_etd = client.patch(f"/api/orders/{new_order_id}", json={"etd": "2027-03-05"}, headers=h_80)
        assert r_fill_etd.status_code == 200, r_fill_etd.text
        assert not any(a["alert_type"] == "etd_missing" for a in r_fill_etd.json()["open_alerts"])
        print("[PASS] 2.1 未填 ETD 警示禁止手动关闭，业务补填 ETD 后自动闭环")

        # 2.2 工艺单两步流程：业务提供(附内部路径) -> 催跟单发工厂(黄灯) -> 超1天升红灯 -> 跟单发工厂闭环
        assert client.patch(
            f"/api/orders/{new_order_id}/milestones/artwork_provide",
            json={"status": "done", "artwork_path": r"\\fileserver\share\Artwork\bad.pdf"},
            headers=h_merch,
        ).status_code == 403
        assert client.patch(
            f"/api/orders/{new_order_id}/milestones/artwork_send_factory",
            json={"status": "done"},
            headers=h_80,
        ).status_code == 403
        assert client.patch(
            f"/api/orders/{new_order_id}/milestones/artwork_send_factory",
            json={"status": "done"},
            headers=h_merch,
        ).status_code == 400
        assert client.patch(
            f"/api/orders/{new_order_id}/milestones/artwork_provide",
            json={"status": "done"},
            headers=h_80,
        ).status_code == 400

        artwork_path = r"\\fileserver\share\Artwork\2027\PO2027F006-1_工艺单.pdf"
        r_aw_step1_ok = client.patch(
            f"/api/orders/{new_order_id}/milestones/artwork_provide",
            json={"status": "done", "artwork_path": artwork_path},
            headers=h_80,
        )
        assert r_aw_step1_ok.status_code == 200, r_aw_step1_ok.text
        aw_after_step1 = r_aw_step1_ok.json()
        assert aw_after_step1["artwork_path"] == artwork_path
        send_alert = next(a for a in aw_after_step1["open_alerts"] if a["alert_type"] == "artwork_send_pending")
        assert send_alert["severity"] == "yellow"
        assert send_alert["owner_role"] == "merchandiser"
        assert send_alert["can_close"] is False
        assert client.post(f"/api/alerts/{send_alert['id']}/close", json={"close_note": "绕过"}, headers=h_merch).status_code == 400

        from database import SessionLocal as _SessionLocal
        from models import OrderMilestone as _OrderMilestone

        _db = _SessionLocal()
        try:
            p_ms = (
                _db.query(_OrderMilestone)
                .filter(_OrderMilestone.order_item_id == new_order_id, _OrderMilestone.stage_key == "artwork_provide")
                .first()
            )
            p_ms.actual_date = date.today() - timedelta(days=1)
            p_ms.updated_at = datetime.utcnow() - timedelta(hours=26)
            _db.commit()
        finally:
            _db.close()

        aw_over_1d = client.get(f"/api/orders/{new_order_id}", headers=h_merch).json()
        send_alert_red = next(a for a in aw_over_1d["open_alerts"] if a["alert_type"] == "artwork_send_pending")
        assert send_alert_red["severity"] == "red"

        r_aw_step2_ok = client.patch(
            f"/api/orders/{new_order_id}/milestones/artwork_send_factory",
            json={"status": "done", "note": "已通过企微发给示例工厂"},
            headers=h_merch,
        )
        assert r_aw_step2_ok.status_code == 200, r_aw_step2_ok.text
        assert not any(a["alert_type"] == "artwork_send_pending" for a in r_aw_step2_ok.json()["open_alerts"])
        print("[PASS] 2.2 工艺单两步闭环（业务提供+路径 -> 催跟单发厂黄灯 -> 超1天升红灯 -> 跟单发厂闭环）")

        # 3. 财务独立收口内控 + 改单重导预录确认
        assert client.patch(
            f"/api/orders/{new_order_id}/milestones/contract_sign",
            json={"status": "done", "actual_date": "2026-12-31"},
            headers=h_merch,
        ).status_code == 403
        assert client.patch(
            f"/api/orders/{new_order_id}/milestones/contract_sign",
            json={"status": "done", "actual_date": "2026-12-31", "note": "财务确认工厂已盖章回传"},
            headers=h_fin,
        ).status_code == 200
        assert client.post(f"/api/orders/{new_order_id}/archive", headers=h_merch).status_code == 400

        qa_alerts = client.get("/api/alerts?status=open", headers=h_qa).json()["items"]
        assert all(
            a["owner_role"] == "qa" or a["alert_type"] in ("qa_special", "qa_lab_test", "qc_failed")
            for a in qa_alerts
        )
        fin_alerts = client.get("/api/alerts?status=open", headers=h_fin).json()["items"]
        assert all(
            a["owner_role"] == "finance" or a["alert_type"] == "contract_unsigned" or a["stage_key"] in ("contract_sign", "shipping_docs", "payment")
            for a in fin_alerts
        )

        modified_items = [dict(parsed["items"][0], order_qty=12000, cartons=250)]
        r_reimp = client.post(
            "/api/contracts/confirm-import",
            json={
                "filename": "PO2027F006-1_rev2.pdf",
                "department": "80司",
                "customer_name": "US-C03",
                "header": parsed["header"],
                "items": modified_items,
            },
            headers=h_merch,
        )
        assert r_reimp.status_code == 200
        staging_id = r_reimp.json()["staged_ids"][0]
        assert client.get(f"/api/orders/{new_order_id}", headers=h_merch).json()["order_qty"] == 10032
        assert client.post(f"/api/stagings/{staging_id}/approve", json={"review_note": "加单核对无误"}, headers=h_merch).status_code == 200
        detail_after = client.get(f"/api/orders/{new_order_id}", headers=h_merch).json()
        assert detail_after["order_qty"] == 12000
        assert next(m for m in detail_after["milestones"] if m["stage_key"] == "contract_sign")["status"] == "done"
        print("[PASS] 3. 改单重导生成预录差异行 -> 跟单确认覆盖且原节点进度完整保留")

        # 4. 品质三项路径闭环硬校验 + 特采防复活
        assert client.patch(f"/api/orders/{new_order_id}/milestones/pre_sample", json={"status": "done"}, headers=h_qa).status_code == 400
        ps_path = r"\\fileserver\share\QA_Samples\2027\PO2027F006-1_PreSample.pdf"
        assert client.patch(f"/api/orders/{new_order_id}/milestones/pre_sample", json={"status": "done", "pre_sample_path": ps_path}, headers=h_qa).status_code == 200

        assert client.patch(f"/api/orders/{new_order_id}/milestones/lab_test", json={"status": "done"}, headers=h_qa).status_code == 400
        lab_path = r"\\fileserver\share\QA_LabTests\2027\PO2027F006-1_LabTest.pdf"
        assert client.patch(f"/api/orders/{new_order_id}/milestones/lab_test", json={"status": "done", "lab_test_report_path": lab_path}, headers=h_qa).status_code == 200

        assert client.patch(f"/api/orders/{new_order_id}/milestones/inspection", json={"status": "done"}, headers=h_qa).status_code == 400
        assert client.patch(f"/api/orders/{new_order_id}", json={"inspection_status": "passed"}, headers=h_qa).status_code == 400
        lan_path = r"\\fileserver\share\QA_Reports\2027\PO2027F006-1_PASS.pdf"
        r_qc = client.patch(
            f"/api/orders/{new_order_id}/milestones/inspection",
            json={"status": "done", "inspection_report_path": lan_path, "note": "AQL 2.5 抽检合格"},
            headers=h_qa,
        )
        assert r_qc.status_code == 200 and r_qc.json()["inspection_status"] == "passed"

        special_order = next(it for it in r_qa["items"] if it["po_contract_no"] == "PO2027D004-1")
        special_id = special_order["id"]
        assert client.patch(f"/api/orders/{special_id}", json={"is_special_concession": False}, headers=h_qa).status_code == 400
        special_alerts = [a for a in special_order["open_alerts"] if a["alert_type"] == "qa_special"]
        assert set(special_alerts[0]["required_paths"]) == {"pre_sample_path", "lab_test_report_path"}
        assert client.post(f"/api/alerts/{special_alerts[0]['id']}/close", json={"close_note": "无路径"}, headers=h_qa).status_code == 400
        for idx, sa in enumerate(special_alerts):
            payload = {"close_note": f"补齐路径放行 #{idx + 1}"}
            if idx == 0:
                payload["pre_sample_path"] = r"\\fileserver\share\QA_Samples\SKU302.pdf"
                payload["lab_test_report_path"] = r"\\fileserver\share\QA_LabTests\SKU302_CE.pdf"
            assert client.post(f"/api/alerts/{sa['id']}/close", json=payload, headers=h_qa).status_code == 200
        after_data = client.patch(f"/api/orders/{special_id}", json={"qc_notes": "特采已闭环"}, headers=h_qa).json()
        assert after_data["is_special_concession"] is False
        print("[PASS] 4. 品质三项路径闭环硬校验 + 涉检特采闭环补齐路径 & 防复活校验通过")

        # 5. 内置 MCP Server 鉴权与安全写入
        mcp_71 = {"Authorization": f"Bearer {sales71_res['user']['api_token']}"}
        r_mcp_search = client.post(
            "/api/mcp",
            headers=mcp_71,
            json={"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "search_orders", "arguments": {}}},
        )
        assert r_mcp_search.status_code == 200
        mcp_payload = json.loads(r_mcp_search.json()["result"]["content"][0]["text"])
        assert mcp_payload["count"] == 1 and mcp_payload["orders"][0]["department"] == "71司"

        mcp_merch = {"Authorization": f"Bearer {merch_res['user']['api_token']}"}
        r_mcp_prop = client.post(
            "/api/mcp",
            headers=mcp_merch,
            json={
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": {
                    "name": "propose_order_update",
                    "arguments": {
                        "po_contract_no": "PO2027F006-1",
                        "source_label": "AI智能体 · 企微同步",
                        "summary": "企微确认工厂物料齐套",
                        "milestones": {"material_ready": {"status": "done", "actual_date": "2026-12-31"}},
                    },
                },
            },
        )
        assert json.loads(r_mcp_prop.json()["result"]["content"][0]["text"])["status"] == "staged_for_review"
        print("[PASS] 5. MCP Server 个人 Token 权限隔离检索 + 安全预录写入")

        # 6. 每日异常日报 & 周会风险直出
        r_daily = client.get("/api/reports/daily-anomaly", headers=h_admin).json()
        assert "每日异常汇报" in r_daily["markdown"]
        r_weekly = client.get("/api/reports/weekly-risk", headers=h_admin).json()
        assert r_weekly["summary"]["active_orders"] == 6
        print("[PASS] 6. 每日企微异常日报 & 周会风险直出页接口验证通过")

        # 7.1 闭环与归档验证（PO2027B002-1）
        ship_order = next(it for it in r_all["items"] if it["po_contract_no"] == "PO2027B002-1")
        assert ship_order["can_archive"] is False
        assert client.post(f"/api/orders/{ship_order['id']}/archive", headers=h_merch).status_code == 400
        r_ship_done = client.patch(
            f"/api/orders/{ship_order['id']}/milestones/shipping_docs",
            json={"status": "done", "note": "财务确认已出运交单"},
            headers=h_fin,
        )
        assert r_ship_done.status_code == 200 and r_ship_done.json()["can_archive"] is True
        assert client.post(f"/api/orders/{ship_order['id']}/archive", headers=h_merch).status_code == 200
        print("[PASS] 7.1 财务未交单前禁归档 -> 财务交单通过后立即闭环 -> 跟单归档成功")

        # 7.2 跟单修改箱毛体
        r_pack_ok = client.patch(
            f"/api/orders/{new_order_id}",
            json={"cartons": 212, "pcs_per_ctn": 48, "unit_gw": 12.4, "total_gw": 2628.8, "unit_cbm": 0.031, "total_cbm": 6.572},
            headers=h_merch,
        )
        assert r_pack_ok.status_code == 200 and r_pack_ok.json()["total_cbm"] == 6.572
        assert client.patch(f"/api/orders/{new_order_id}", json={"total_cbm": 9.9}, headers=h_qa).status_code == 403
        print("[PASS] 7.2 跟单修改箱毛体并写入留痕，非授权角色被 403 拦截")

        # 7.3 跟单工厂付款台账
        alerts_before_fp = client.get("/api/alerts?status=open", headers=h_merch).json()["items"]
        assert client.patch(f"/api/orders/{new_order_id}", json={"factory_payment_status": "planned"}, headers=h_merch).status_code == 400
        r_fp_overdue = client.patch(
            f"/api/orders/{new_order_id}",
            json={"factory_payment_status": "planned", "factory_payment_planned_date": "2026-01-10", "factory_payment_note": "尾款待发票齐后打款"},
            headers=h_merch,
        )
        assert r_fp_overdue.status_code == 200 and r_fp_overdue.json()["factory_payment_light"]["light"] == "red"
        assert len(client.get("/api/alerts?status=open", headers=h_merch).json()["items"]) == len(alerts_before_fp)

        ledger_merch = client.get("/api/factory-payments", headers=h_merch).json()
        assert ledger_merch["can_edit"] is True and ledger_merch["summary"]["overdue_count"] >= 1
        assert any(it["id"] == ship_order["id"] and it["is_archived"] is True for it in ledger_merch["items"])
        assert client.patch(
            f"/api/orders/{ship_order['id']}",
            json={"factory_payment_status": "paid", "factory_payment_note": "公户转账水单 #20270102"},
            headers=h_merch,
        ).status_code == 200

        ledger_sales = client.get("/api/factory-payments", headers=h_71).json()
        assert ledger_sales["can_edit"] is False and all(it["department"] == "71司" for it in ledger_sales["items"])
        assert client.get("/api/factory-payments", headers=h_qa).status_code == 403
        ledger_fin = client.get("/api/factory-payments", headers=h_fin).json()
        assert ledger_fin["can_edit"] is False and ledger_fin["summary"]["price_visible"] is True
        for role_h in (h_71, h_qa, h_fin):
            assert client.patch(f"/api/orders/{ord_71_id}", json={"factory_payment_status": "paid"}, headers=role_h).status_code == 403
        print("[PASS] 7.3 工厂付款台账（计划/已付/超期独立高亮/归档后可继续登记/财务看总额/品质403）通过")

        # 7.4 节点手调锁定 + ETD 二次变更警示闭环 + 一键重算
        assert client.patch(f"/api/orders/{ord_71_id}", json={"etd": "2027-06-20"}, headers=h_71).status_code == 200
        r_lock_ms = client.patch(
            f"/api/orders/{ord_71_id}/milestones/goods_ready",
            json={"planned_date": "2027-06-15", "note": "工厂书面承诺 6/15 完货"},
            headers=h_merch,
        )
        assert r_lock_ms.status_code == 200
        ms_after_lock = {m["stage_key"]: m for m in r_lock_ms.json()["milestones"]}
        assert ms_after_lock["goods_ready"]["is_manual_date"] is True
        old_prod_start = ms_after_lock["production_start"]["planned_date"]

        ord_delay = client.patch(f"/api/orders/{ord_71_id}", json={"etd": "2027-06-30"}, headers=h_71).json()
        ms_delay = {m["stage_key"]: m for m in ord_delay["milestones"]}
        assert ms_delay["goods_ready"]["planned_date"] == "2027-06-15"
        assert ms_delay["production_start"]["planned_date"] != old_prod_start
        assert any(a["alert_type"] == "etd_changed_review" and a["severity"] == "yellow" for a in ord_delay["open_alerts"])

        ord_early = client.patch(f"/api/orders/{ord_71_id}", json={"etd": "2027-06-10"}, headers=h_71).json()
        assert {m["stage_key"]: m for m in ord_early["milestones"]}["goods_ready"]["planned_date"] == "2027-06-15"
        assert any(a["alert_type"] == "etd_changed_review" and a["severity"] == "red" for a in ord_early["open_alerts"])
        assert client.post(f"/api/orders/{ord_71_id}/milestones/recalculate", json={"include_manual": True}, headers=h_71).status_code == 403

        ord_recalc = client.post(f"/api/orders/{ord_71_id}/milestones/recalculate", json={"include_manual": True}, headers=h_merch).json()
        assert {m["stage_key"]: m for m in ord_recalc["milestones"]}["goods_ready"]["planned_date"] == "2027-06-03"
        assert not any(a["alert_type"] == "etd_changed_review" for a in ord_recalc["open_alerts"])
        print("[PASS] 7.4 节点手调锁定 + ETD 二次变更警示闭环（黄/红灯倒挂）+ 一键重算通过")

        # 7.5 全角色权限边界与内控验收
        wj_alerts = client.get("/api/alerts?status=open", headers=h_71).json()["items"]
        assert all(a["order"]["department"] == "71司" for a in wj_alerts)
        wj_daily = client.get("/api/reports/daily-anomaly", headers=h_71).json()
        assert wj_daily["department"] == "71司"
        assert all(it["department"] == "71司" for it in wj_daily["red_items"])
        assert all(it["department"] == "71司" for it in wj_daily["yellow_items"])
        wj_weekly = client.get("/api/reports/weekly-risk", headers=h_71).json()
        assert wj_weekly["role_scope"] == "sales" and wj_weekly["department_scope"] == "71司"
        assert all(s["total_orders"] > 0 for s in client.get("/api/suppliers", headers=h_71).json()["items"])
        assert client.post("/api/alerts", json={"order_item_id": new_order_id, "title": "跨分司测试"}, headers=h_71).status_code == 403

        qa_orders = client.get("/api/orders", headers=h_qa).json()["items"]
        for it in qa_orders:
            assert it["price_visible"] is False and it["unit_price"] is None and it["total_amount"] is None
            assert {m["stage_key"] for m in it["milestones"]}.issubset({"pre_sample", "lab_test", "bulk_sample", "inspection"})
            assert it["pending_stagings"] == []
        qa_weekly = client.get("/api/reports/weekly-risk", headers=h_qa).json()
        assert qa_weekly["role_scope"] == "qa" and qa_weekly["unsigned_contracts"] == []
        assert client.get("/api/shipments", headers=h_qa).status_code == 403
        assert client.get("/api/suppliers", headers=h_qa).status_code == 403
        assert client.get("/api/reports/daily-anomaly", headers=h_qa).status_code == 403
        assert client.get("/api/stagings", headers=h_qa).json()["items"] == []

        fin_orders = client.get("/api/orders", headers=h_fin).json()["items"]
        for it in fin_orders:
            assert it["price_visible"] is True and it["unit_price"] is not None and it["total_amount"] is not None
            assert {m["stage_key"] for m in it["milestones"]}.issubset({"contract_sign", "shipping_docs", "payment"})
            assert it["is_special_concession"] is False and it["pending_stagings"] == []
        fin_weekly = client.get("/api/reports/weekly-risk", headers=h_fin).json()
        assert fin_weekly["role_scope"] == "finance" and fin_weekly["special_concessions"] == []
        assert client.get("/api/shipments", headers=h_fin).status_code == 200
        assert client.get("/api/suppliers", headers=h_fin).status_code == 403
        assert client.get("/api/reports/daily-anomaly", headers=h_fin).status_code == 403
        assert client.get("/api/stagings", headers=h_fin).json()["items"] == []

        assert client.patch(f"/api/orders/{ord_71_id}/milestones/contract_sign", json={"status": "done"}, headers=h_merch).status_code == 403
        assert client.patch(f"/api/orders/{ord_71_id}/milestones/shipping_docs", json={"status": "done"}, headers=h_merch).status_code == 403
        assert client.patch(f"/api/orders/{ord_71_id}/milestones/contract_sign", json={"status": "done", "note": "财务收齐合同"}, headers=h_fin).status_code == 200
        print("[PASS] 7.5 全角色权限切分（业务分司隔离/品质仅品质/财务看价+拼柜+独立收口内控）通过")

    from database import engine
    engine.dispose()
    if test_db.exists():
        try:
            test_db.unlink()
        except OSError:
            pass
    print("\nALL E2E TESTS PASSED!")


if __name__ == "__main__":
    run()
