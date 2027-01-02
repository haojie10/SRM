"""SRM 端到端集成验收测试（10 节点全角色接力、视角红黄绿灯、退回留痕、ETD 二次修改必填原因、供方付款月结公式与归档、权限隔离与 MCP）"""
import json
import os
import sys
from datetime import date, datetime, timedelta
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
BASE_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(BASE_DIR))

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
        def login(u, p=TEST_PASS):
            r = client.post("/api/auth/login", json={"username": u, "password": p})
            assert r.status_code == 200, r.text
            return r.json()

        admin_res = login("admin")
        sales71_res = login("sales_71_a")
        sales80_res = login("sales_80_a")
        qa_res = login("qa_lead")
        merch_res = login("merchandiser_a")
        fin_res = login("finance_bp")

        h_admin = {"Authorization": f"Bearer {admin_res['access_token']}"}
        h_71 = {"Authorization": f"Bearer {sales71_res['access_token']}"}
        h_80 = {"Authorization": f"Bearer {sales80_res['access_token']}"}
        h_qa = {"Authorization": f"Bearer {qa_res['access_token']}"}
        h_merch = {"Authorization": f"Bearer {merch_res['access_token']}"}
        h_fin = {"Authorization": f"Bearer {fin_res['access_token']}"}

        # 1. 基础权限隔离 + 10 节点结构验证
        r_all = client.get("/api/orders", headers=h_admin).json()
        assert len(r_all["items"]) == 5
        assert len(r_all["items"][0]["milestones"]) == 10
        assert {m["stage_key"] for m in r_all["items"][0]["milestones"]} == {
            "contract_sign", "artwork", "pre_sample", "lab_test",
            "material_ready", "production_start", "bulk_sample",
            "goods_ready", "inspection", "shipping_docs",
        }

        r_71 = client.get("/api/orders", headers=h_71).json()
        assert len(r_71["items"]) == 1 and r_71["items"][0]["department"] == "71司"
        ord_71_id = r_71["items"][0]["id"]

        r_qa = client.get("/api/orders", headers=h_qa).json()
        assert len(r_qa["items"]) == 5
        assert all(it["unit_price"] is None and it["total_amount"] is None for it in r_qa["items"])
        assert client.patch(f"/api/orders/{ord_71_id}", json={"order_qty": 99999}, headers=h_71).status_code == 403
        print("[PASS] 1. 10 节点标准结构 + 分司隔离 + 价格脱敏 + 字段级权限拦截")

        # 2. 采购合同建单 + ETD 首次填无需原因 & 二次修改必填原因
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
                "artwork_plan_date": "2027-01-15",
                "factory_delivery_date": "2027-02-25",
                "port_of_loading": "NINGBO",
                "payment_term": "30%订金+月结30天",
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
                    "requires_lab_test": True,
                    "lab_test_items": "EN71 拉力测试",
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
        new_order_id = r_imp.json()["created_ids"][0]
        detail0 = client.get(f"/api/orders/{new_order_id}", headers=h_merch).json()
        assert detail0["factory_payment_type"] == "deposit_balance"
        assert detail0["factory_payment_credit_days"] == 30

        # 首次补填 ETD 无需原因，且自动闭环 etd_missing
        etd_alert = next(a for a in detail0["open_alerts"] if a["alert_type"] == "etd_missing")
        assert client.post(f"/api/alerts/{etd_alert['id']}/close", json={"close_note": "绕过"}, headers=h_merch).status_code == 400
        r_etd1 = client.patch(f"/api/orders/{new_order_id}", json={"etd": "2027-03-10"}, headers=h_80)
        assert r_etd1.status_code == 200 and r_etd1.json()["initial_etd"] == "2027-03-10"
        assert not any(a["alert_type"] == "etd_missing" for a in r_etd1.json()["open_alerts"])
        # 二次改 ETD 不填原因必须 400
        assert client.patch(f"/api/orders/{new_order_id}", json={"etd": "2027-03-20"}, headers=h_80).status_code == 400
        r_etd2 = client.patch(
            f"/api/orders/{new_order_id}",
            json={"etd": "2027-03-20", "etd_change_reason": "客户通知船期延后10天"},
            headers=h_80,
        )
        assert r_etd2.status_code == 200 and r_etd2.json()["etd_change_count"] == 1
        etd_rev_alert = next(a for a in r_etd2.json()["open_alerts"] if a["alert_type"] == "etd_changed_review")
        assert "客户通知船期延后10天" in etd_rev_alert["description"]
        print("[PASS] 2. 合同建单 + 自动识别付款类型 + ETD 首次补填/二次改期必填原因")

        # 3. 工艺单单节点双向接力（业务提交->业务绿/跟单黄 -> 跟单退回->跟单灰/业务红 -> 业务重提->超1天红 -> 跟单发厂闭环 -> 业务改新版重亮跟单灯）
        # 无路径提交必须 400
        assert client.patch(f"/api/orders/{new_order_id}/milestones/artwork", json={"action": "submit"}, headers=h_80).status_code == 400
        aw_v1 = r"\\fileserver\share\Artwork\2027\PO2027F006-1_v1.pdf"
        r_aw_sub = client.patch(
            f"/api/orders/{new_order_id}/milestones/artwork",
            json={"action": "submit", "artwork_path": aw_v1},
            headers=h_80,
        )
        assert r_aw_sub.status_code == 200, r_aw_sub.text
        aw_sales_view = next(m for m in r_aw_sub.json()["milestones"] if m["stage_key"] == "artwork")
        assert aw_sales_view["traffic_light"]["light"] == "green"  # 业务视角绿灯！

        aw_merch_view = next(
            m for m in client.get(f"/api/orders/{new_order_id}", headers=h_merch).json()["milestones"]
            if m["stage_key"] == "artwork"
        )
        assert aw_merch_view["traffic_light"]["light"] == "yellow" and aw_merch_view["is_my_turn"] is True

        # 跟单退回不填原因 -> 400；填原因 -> 业务亮红灯，跟单变灰灯且计时清空
        assert client.patch(f"/api/orders/{new_order_id}/milestones/artwork", json={"action": "reject"}, headers=h_merch).status_code == 400
        r_aw_rej = client.patch(
            f"/api/orders/{new_order_id}/milestones/artwork",
            json={"action": "reject", "reason": "外箱条码尺寸缺失"},
            headers=h_merch,
        )
        assert r_aw_rej.status_code == 200
        aw_merch_after_rej = next(m for m in r_aw_rej.json()["milestones"] if m["stage_key"] == "artwork")
        assert aw_merch_after_rej["traffic_light"]["light"] == "gray" and aw_merch_after_rej["reject_count"] == 1
        aw_sales_after_rej = next(
            m for m in client.get(f"/api/orders/{new_order_id}", headers=h_80).json()["milestones"]
            if m["stage_key"] == "artwork"
        )
        assert aw_sales_after_rej["traffic_light"]["light"] == "red" and aw_sales_after_rej["is_my_turn"] is True

        # 业务重提 + 模拟超 1 天未发厂 -> 跟单升红灯 -> 跟单确认发厂闭环（系统自动记录今日）
        aw_v2 = r"\\fileserver\share\Artwork\2027\PO2027F006-1_v2.pdf"
        assert client.patch(
            f"/api/orders/{new_order_id}/milestones/artwork",
            json={"action": "submit", "artwork_path": aw_v2},
            headers=h_80,
        ).status_code == 200

        from database import SessionLocal as _SessionLocal
        from models import OrderMilestone as _OrderMilestone
        _db = _SessionLocal()
        try:
            aw_row = _db.query(_OrderMilestone).filter(
                _OrderMilestone.order_item_id == new_order_id, _OrderMilestone.stage_key == "artwork"
            ).first()
            aw_row.submitted_at = datetime.utcnow() - timedelta(hours=27)
            _db.commit()
        finally:
            _db.close()

        aw_over = client.get(f"/api/orders/{new_order_id}", headers=h_merch).json()
        assert next(m for m in aw_over["milestones"] if m["stage_key"] == "artwork")["traffic_light"]["light"] == "red"
        assert any(a["alert_type"] == "artwork_send_pending" and a["severity"] == "red" for a in aw_over["open_alerts"])

        r_aw_done = client.patch(
            f"/api/orders/{new_order_id}/milestones/artwork",
            json={"action": "approve", "note": "已发给工厂"},
            headers=h_merch,
        )
        assert r_aw_done.status_code == 200
        aw_done_ms = next(m for m in r_aw_done.json()["milestones"] if m["stage_key"] == "artwork")
        assert aw_done_ms["status"] == "done" and aw_done_ms["actual_date"] == date.today().isoformat()

        # 已发厂后业务更新新版工艺单 -> 重新亮灯给跟单
        r_aw_rev = client.patch(
            f"/api/orders/{new_order_id}/milestones/artwork",
            json={"action": "revise_artwork", "artwork_path": aw_v2 + "_rev3", "reason": "客户临时换彩盒Logo"},
            headers=h_80,
        )
        assert r_aw_rev.status_code == 200
        assert next(m for m in r_aw_rev.json()["milestones"] if m["stage_key"] == "artwork")["status"] == "in_review"
        assert client.patch(f"/api/orders/{new_order_id}/milestones/artwork", json={"action": "approve"}, headers=h_merch).status_code == 200

        # 验证节点专属留痕（双处留痕）
        aw_logs = client.get(f"/api/orders/{new_order_id}/milestones/artwork/logs", headers=h_merch).json()["items"]
        assert len(aw_logs) >= 5
        print("[PASS] 3. 工艺单单节点双向接力、视角红绿灯、退回重提、超1天红灯、改版重发与节点内留痕通过")

        # 4. 财务双向接力（跟单移交财务 -> 财务退回补件 -> 跟单重交 -> 财务关闭）
        assert client.patch(f"/api/orders/{new_order_id}/milestones/contract_sign", json={"action": "approve"}, headers=h_merch).status_code == 403
        assert client.patch(f"/api/orders/{new_order_id}/milestones/contract_sign", json={"action": "submit"}, headers=h_merch).status_code == 200
        cs_fin = next(m for m in client.get(f"/api/orders/{new_order_id}", headers=h_fin).json()["milestones"] if m["stage_key"] == "contract_sign")
        assert cs_fin["traffic_light"]["light"] == "yellow" and cs_fin["is_my_turn"] is True
        assert client.patch(
            f"/api/orders/{new_order_id}/milestones/contract_sign",
            json={"action": "reject", "reason": "工厂漏盖骑缝章"},
            headers=h_fin,
        ).status_code == 200
        cs_merch_rej = next(m for m in client.get(f"/api/orders/{new_order_id}", headers=h_merch).json()["milestones"] if m["stage_key"] == "contract_sign")
        assert cs_merch_rej["traffic_light"]["light"] == "red" and cs_merch_rej["is_my_turn"] is True
        assert client.patch(f"/api/orders/{new_order_id}/milestones/contract_sign", json={"action": "submit"}, headers=h_merch).status_code == 200
        assert client.patch(f"/api/orders/{new_order_id}/milestones/contract_sign", json={"action": "approve"}, headers=h_fin).status_code == 200
        print("[PASS] 4. 财务合同回签双向接力（跟单移交 -> 财务退回补件 -> 跟单重交 -> 财务闭环）通过")

        # 5. 品质协作三节点（品质推送给业务/跟单 -> 配合方交样 -> 品质闭环）+ 验货（跟单排验货 -> 品质不合格退跟单整改 -> 跟单重排 -> 品质合格闭环）
        # 5.1 产前样：品质改计划日并推送给业务 -> 业务点已交样 -> 品质填路径闭环
        assert client.patch(
            f"/api/orders/{new_order_id}/milestones/pre_sample",
            json={"action": "push", "planned_date": "2027-02-01"},
            headers=h_qa,
        ).status_code == 200
        ps_sales = next(m for m in client.get(f"/api/orders/{new_order_id}", headers=h_80).json()["milestones"] if m["stage_key"] == "pre_sample")
        assert ps_sales["is_my_turn"] is True and ps_sales["status"] == "waiting_partner"
        assert client.patch(f"/api/orders/{new_order_id}/milestones/pre_sample", json={"action": "submit"}, headers=h_80).status_code == 200
        assert client.patch(f"/api/orders/{new_order_id}/milestones/pre_sample", json={"action": "approve"}, headers=h_qa).status_code == 400
        assert client.patch(
            f"/api/orders/{new_order_id}/milestones/pre_sample",
            json={"action": "approve", "pre_sample_path": r"\\fileserver\share\QA_Samples\PO2027F006-1.pdf"},
            headers=h_qa,
        ).status_code == 200

        # 5.2 第三方检测：品质推送业务明确 -> 业务点已明确 -> 品质传报告闭环
        assert client.patch(f"/api/orders/{new_order_id}/milestones/lab_test", json={"action": "push"}, headers=h_qa).status_code == 200
        assert client.patch(f"/api/orders/{new_order_id}/milestones/lab_test", json={"action": "submit"}, headers=h_80).status_code == 200
        assert client.patch(
            f"/api/orders/{new_order_id}/milestones/lab_test",
            json={"action": "approve", "lab_test_report_path": r"\\fileserver\share\QA_LabTests\PO2027F006-1.pdf"},
            headers=h_qa,
        ).status_code == 200

        # 5.3 大货样：品质推送跟单 -> 跟单点已交样 -> 品质闭环
        assert client.patch(f"/api/orders/{new_order_id}/milestones/bulk_sample", json={"action": "push"}, headers=h_qa).status_code == 200
        assert client.patch(f"/api/orders/{new_order_id}/milestones/bulk_sample", json={"action": "submit"}, headers=h_merch).status_code == 200
        assert client.patch(f"/api/orders/{new_order_id}/milestones/bulk_sample", json={"action": "approve"}, headers=h_qa).status_code == 200

        # 5.4 验货报告：跟单排验货 -> 品质不合格退跟单整改 -> 跟单重排验货 -> 品质填报告合格闭环
        assert client.patch(f"/api/orders/{new_order_id}/milestones/inspection", json={"action": "approve"}, headers=h_qa).status_code == 403
        assert client.patch(
            f"/api/orders/{new_order_id}/milestones/inspection",
            json={"action": "submit", "planned_date": "2027-03-14", "note": "已约工厂3/14验货"},
            headers=h_merch,
        ).status_code == 200
        ins_qa = next(m for m in client.get(f"/api/orders/{new_order_id}", headers=h_qa).json()["milestones"] if m["stage_key"] == "inspection")
        assert ins_qa["is_my_turn"] is True and ins_qa["traffic_light"]["light"] == "yellow"
        assert client.patch(
            f"/api/orders/{new_order_id}/milestones/inspection",
            json={"action": "reject", "reason": "彩盒压损超AQL，退回返工"},
            headers=h_qa,
        ).status_code == 200
        ins_merch_fail = client.get(f"/api/orders/{new_order_id}", headers=h_merch).json()
        assert ins_merch_fail["inspection_status"] == "failed"
        assert next(m for m in ins_merch_fail["milestones"] if m["stage_key"] == "inspection")["is_my_turn"] is True
        assert client.patch(f"/api/orders/{new_order_id}/milestones/inspection", json={"action": "submit", "note": "返工完成申请复验"}, headers=h_merch).status_code == 200
        assert client.patch(f"/api/orders/{new_order_id}/milestones/inspection", json={"action": "approve"}, headers=h_qa).status_code == 400
        r_ins_ok = client.patch(
            f"/api/orders/{new_order_id}/milestones/inspection",
            json={"action": "approve", "inspection_report_path": r"\\fileserver\share\QA_Reports\PO2027F006-1_PASS.pdf"},
            headers=h_qa,
        )
        assert r_ins_ok.status_code == 200 and r_ins_ok.json()["inspection_status"] == "passed"
        print("[PASS] 5. 品质协作三节点（产前样/检测/大货样）+ 验货（跟单排期->品质退回整改->重排->合格闭环）通过")

        # 6. 供应商付款规则（月结上半月到期当月月底付 / 下半月到期下月15日付 + 付完归档）
        # 6.1 上半月到期：进仓 2027-02-05 + 30天 = 2027-03-07（上半月） -> 预计付款日自动为 2027-03-31
        r_fp_upper = client.patch(
            f"/api/orders/{new_order_id}",
            json={"factory_payment_type": "monthly", "factory_payment_credit_days": 30, "warehouse_in_date": "2027-02-05"},
            headers=h_merch,
        )
        assert r_fp_upper.status_code == 200, r_fp_upper.text
        d_up = r_fp_upper.json()
        assert d_up["factory_payment_due_date"] == "2027-03-07"
        assert d_up["factory_payment_planned_date"] == "2027-03-31"
        assert d_up["factory_payment_status"] == "planned"

        # 6.2 下半月到期：进仓 2027-02-20 + 30天 = 2027-03-22（下半月） -> 预计付款日自动为 2027-04-15
        r_fp_lower = client.patch(
            f"/api/orders/{new_order_id}",
            json={"warehouse_in_date": "2027-02-20"},
            headers=h_merch,
        )
        assert r_fp_lower.status_code == 200
        d_lo = r_fp_lower.json()
        assert d_lo["factory_payment_due_date"] == "2027-03-22"
        assert d_lo["factory_payment_planned_date"] == "2027-04-15"

        # 6.3 未付不可归档付款(400) -> 标记已付款(自动记今日) -> 归档付款成功，切至已付归档区
        assert client.patch(f"/api/orders/{new_order_id}", json={"factory_payment_archived": True}, headers=h_merch).status_code == 400
        r_fp_paid = client.patch(
            f"/api/orders/{new_order_id}",
            json={"factory_payment_status": "paid", "factory_payment_note": "水单 #20270102"},
            headers=h_merch,
        )
        assert r_fp_paid.status_code == 200 and r_fp_paid.json()["factory_payment_date"] == date.today().isoformat()
        assert client.patch(f"/api/orders/{new_order_id}", json={"factory_payment_archived": True}, headers=h_merch).status_code == 200

        active_fp = client.get("/api/factory-payments?payment_archived=active", headers=h_merch).json()["items"]
        archived_fp = client.get("/api/factory-payments?payment_archived=archived", headers=h_merch).json()["items"]
        assert not any(x["id"] == new_order_id for x in active_fp)
        assert any(x["id"] == new_order_id for x in archived_fp)
        print("[PASS] 6. 供方付款规则（月结上半月月底付 / 下半月下月15日付 + 严格今日付款日 + 付完独立归档）通过")

        # 7. 大货提前上线自动触发「带病下行/特采」+ 财务出运交单闭环后可归档订单
        # 71司订单产前样未闭环，跟单直接点大货上线 -> 自动挂特采红灯
        r_early_prod = client.patch(
            f"/api/orders/{ord_71_id}/milestones/production_start",
            json={"action": "approve"},
            headers=h_merch,
        )
        assert r_early_prod.status_code == 200 and r_early_prod.json()["is_special_concession"] is True
        assert any(a["alert_type"] == "qa_special" for a in r_early_prod.json()["open_alerts"])

        # PO2027B002-1 已处于 shipping_docs in_review -> 财务确认收单关闭后允许归档订单
        ship_order = next(it for it in r_all["items"] if it["po_contract_no"] == "PO2027B002-1")
        assert ship_order["can_archive"] is False
        r_ship_done = client.patch(
            f"/api/orders/{ship_order['id']}/milestones/shipping_docs",
            json={"action": "approve", "note": "财务确认收单"},
            headers=h_fin,
        )
        assert r_ship_done.status_code == 200 and r_ship_done.json()["can_archive"] is True
        assert client.post(f"/api/orders/{ship_order['id']}/archive", headers=h_merch).status_code == 200
        print("[PASS] 7. 大货未过产前样/检测提前上线自动标特采 + 财务出运交单闭环后订单归档通过")

        # 8. 改单重导预录 + MCP + 周会/日报 + 全角色权限回归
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
        assert client.post(f"/api/stagings/{staging_id}/approve", json={"review_note": "加单核对无误"}, headers=h_merch).status_code == 200
        assert client.get(f"/api/orders/{new_order_id}", headers=h_merch).json()["order_qty"] == 12000

        mcp_71 = {"Authorization": f"Bearer {sales71_res['user']['api_token']}"}
        r_mcp = client.post(
            "/api/mcp",
            headers=mcp_71,
            json={"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "search_orders", "arguments": {}}},
        )
        assert r_mcp.status_code == 200 and json.loads(r_mcp.json()["result"]["content"][0]["text"])["count"] == 1
        assert client.get("/api/factory-payments", headers=h_qa).status_code == 403
        assert client.get("/api/shipments", headers=h_fin).status_code == 200
        assert client.get("/api/reports/weekly-risk", headers=h_admin).status_code == 200
        assert client.get("/api/reports/daily-anomaly", headers=h_admin).status_code == 200
        print("[PASS] 8. 改单预录确认 + MCP 权限隔离 + 周会/日报 + 全角色边界回归通过")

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
