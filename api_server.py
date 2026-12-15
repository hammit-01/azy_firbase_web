"""FastAPI 서버 - 프론트엔드 ↔ MySQL CRUD."""
import uuid
from datetime import datetime
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, Field
from typing import Any
import sys, os
sys.path.insert(0, os.path.dirname(__file__))
from pipeline.mysql_db import (
    get_conn, sync_freeze, sync_estno_prefix, log_change, log_activity,
    upsert_inventory, delete_inventory,
    upsert_holding_record, delete_holding_record,
    upsert_azy_inventory, delete_azy_inventory,
    upsert_azy_holding_record, delete_azy_holding_record,
    create_reservation, cancel_reservation, complete_reservation, use_reservation,
    reactivate_reservation, update_reservation, toggle_reservation_register, toggle_reservation_stock_release,
    get_active_reservations_by_pk, get_all_active_reservations,
    migrate_due_reservations_to_outbound, get_all_outbound, get_order_sheet_rows, create_sale, update_sale, delete_sale, reorder_sales, get_all_clients, create_outbound,
    create_outbound_manual,
    update_outbound, cancel_outbound, reactivate_outbound, use_outbound, toggle_outbound_complete,
    toggle_outbound_register, toggle_outbound_stock_release,
    toggle_outbound_slip, toggle_outbound_delivery_cancel,
    register_outbound_from_reservation, _today_iso,
    get_all_prices, create_price, update_price, delete_price,
    get_yesterday_holding_qty,
    get_all_warehouse_moves, create_warehouse_move, update_warehouse_move,
    create_warehouse_move_from_reservation, create_warehouse_move_manual, delete_warehouse_move,
)

app = FastAPI()

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


# 정적 파일(html/js/css)에 Cache-Control 헤더가 없으면 브라우저가 자체적으로
# 유효기간을 추측해서 캐싱한다(특히 모바일 Safari 즐겨찾기/홈화면 추가가 공격적으로
# 캐싱함) — 코드를 배포해도 기기가 옛 HTML/JS 조합을 계속 쓰면서 "로그인도 안 되고
# 아무것도 안 뜨는" 증상으로 나타남(2026-08-24). 매번 새로 받게 강제.
@app.middleware("http")
async def no_cache_static(request, call_next):
    response = await call_next(request)
    if not request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
    return response

# ── 데이터 조회 ──────────────────────────────────────────────

@app.get("/api/inventory")
def get_inventory():
    """가용재고는 저장해두지 않고 조회 시점에 "실재고 − ACTIVE 예약 합계 −
    ACTIVE outbound 합계"로 계산한다(2026-08-05 재설계, 2026-08-14 outbound
    반영) — 예약을 아무리 잘못 만들어도 실재고(원본) 자체는 항상 정확하고,
    화면에 보여줄 값만 매번 다시 계산되므로 어긋난 채로 굳어질 수 없다.
    화면의 "예약" 열(예약수량)은 예약재고 + 당일출고재고(2026-08-14)."""
    today = _today_iso()
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT i.*, COALESCE(r.예약재고, 0) + COALESCE(ob_today.당일출고재고, 0) AS 예약수량, "
                "i.재고 - COALESCE(r.예약재고, 0) - COALESCE(ob.출고수량, 0) AS 가용재고 "
                "FROM inventory i "
                "LEFT JOIN (SELECT pk, CAST(SUM(CASE WHEN 수량내림=1 AND (출고일 > CURDATE() OR (출고일 = CURDATE() AND CURTIME() < '08:00:00')) THEN COALESCE(원수량,수량) ELSE 수량 END) AS SIGNED) AS 예약재고 FROM holding_records "
                "           WHERE status='ACTIVE' GROUP BY pk) r ON i.id = r.pk "
                "LEFT JOIN (SELECT pk, CAST(SUM(CASE WHEN 수량내림=1 AND (출고일 > CURDATE() OR (출고일 = CURDATE() AND CURTIME() < '08:00:00')) THEN COALESCE(원수량,수량) ELSE 수량 END) AS SIGNED) AS 출고수량 FROM outbound "
                "           WHERE status='ACTIVE' GROUP BY pk) ob ON i.id = ob.pk "
                "LEFT JOIN (SELECT pk, CAST(SUM(CASE WHEN 수량내림=1 AND (출고일 > CURDATE() OR (출고일 = CURDATE() AND CURTIME() < '08:00:00')) THEN COALESCE(원수량,수량) ELSE 수량 END) AS SIGNED) AS 당일출고재고 FROM outbound "
                "           WHERE status='ACTIVE' AND 출고일=%s GROUP BY pk) ob_today ON i.id = ob_today.pk "
                "ORDER BY i.상품명, i.브랜드, i.등급",
                (today,),
            )
            rows = cur.fetchall()
    return {"data": rows}


@app.get("/api/yesterday_inventory")
def get_yesterday_inventory():
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM yesterday_inventory")
            rows = cur.fetchall()
    return {"data": rows}


@app.get("/api/employees")
def get_employees():
    with get_conn() as conn:
        with conn.cursor() as cur:
            # 부서(2026-09-14 추가) — 예약현황 탭에서 팀장이 같은 부서 담당자를
            # 가려내려면 프론트가 이름→부서 매핑을 가지고 있어야 함.
            cur.execute("SELECT 이름, 권한, 직급, 부서 FROM employees ORDER BY 이름")
            rows = cur.fetchall()
    return {"data": rows}


@app.get("/api/pipeline_status")
def get_pipeline_status_endpoint():
    """관리자 화면 파이프라인 하트비트 배너용(2026-09-14) — 잡별 마지막 실행 시각/결과."""
    from pipeline.mysql_db import get_pipeline_status
    with get_conn() as conn:
        rows = get_pipeline_status(conn)
    return {"data": rows}


@app.get("/api/crawl_totals")
def get_crawl_totals_endpoint():
    """관리자 전용 "크롤링" 탭(2026-09-16) — 창고별 원본 사이트 크롤 재고 합계 vs
    현재 azy_inventory 합계를 나란히 비교. 우부채/부채살처럼 EDA 단계에서
    수량이 새는 문제를 화면에서 바로 알아채기 위함."""
    from pipeline.mysql_db import get_crawl_source_totals
    with get_conn() as conn:
        rows = get_crawl_source_totals(conn)
    return {"data": rows}


@app.get("/api/ghost_inventory")
def get_ghost_inventory_endpoint():
    """관리자 전용 "크롤링" 탭 — 수집일이 비어있는(=사용자가 수기로 추가한)
    유령 재고 행 조회."""
    from pipeline.mysql_db import get_ghost_inventory_rows
    with get_conn() as conn:
        rows = get_ghost_inventory_rows(conn)
    return {"data": rows}


_PIPELINE_LOG_FILES = {
    "run_pipeline": "pipeline.log",
    "run_jns_pipeline": "pipeline_jns.log",
    "run_ace_pipeline": "pipeline_ace.log",
    "run_drive_backup": "pipeline.log",
}

@app.get("/api/pipeline_logs")
def get_pipeline_logs_endpoint(job: str, lines: int = 200):
    """관리자 전용 "크롤링" 탭 — 잡별 최근 로그 tail. job은 화이트리스트
    (_PIPELINE_LOG_FILES) 값만 허용해 임의 경로 접근을 막는다."""
    filename = _PIPELINE_LOG_FILES.get(job)
    if not filename:
        raise HTTPException(status_code=400, detail="알 수 없는 job")
    path = os.path.join(os.path.dirname(__file__), "pipeline", "logs", filename)
    if not os.path.exists(path):
        return {"data": []}
    lines = max(1, min(lines, 1000))
    with open(path, encoding="utf-8", errors="replace") as f:
        tail = f.readlines()[-lines:]
    return {"data": [line.rstrip("\n") for line in tail]}


@app.get("/api/moving_inventory")
def get_moving_inventory():
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM moving_inventory")
            rows = cur.fetchall()
    return {"data": rows}


class LoginBody(BaseModel):
    id: str
    pw: str

@app.post("/api/login")
def login(body: LoginBody):
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT id, 이름, 권한, 부서, 직급 FROM employees WHERE id=%s AND pw=%s", (body.id, body.pw))
            row = cur.fetchone()
    if not row:
        raise HTTPException(401, "아이디 또는 비밀번호가 올바르지 않습니다")
    # 직급 총괄은 DB 권한값과 무관하게 관리자(=모든 권한)로 취급(2026-10-12)
    if row.get("직급") == "총괄":
        row["권한"] = "관리자"
    return row


class ChangeLogBody(BaseModel):
    uid: str = ""
    target_table: str
    target_id: str
    action: str

@app.post("/api/changes_log")
def log_change_endpoint(body: ChangeLogBody):
    with get_conn() as conn:
        log_change(conn, body.uid, body.target_table, body.target_id, body.action)
    return {"ok": True}


# ── 활동 로그(activity_log, 2026-08-18) — changes_log와 별개, 사이트 전체 CRUD를
# user_id 필수로 남기는 감사 로그. 재고장(inventory/azy_inventory/holding_records)
# 부터 우선 연결 — 예약/출고 탭은 추후.
class ActivityLogBody(BaseModel):
    user_id: str  # 필수 — 비어 있으면 Pydantic이 422로 거부
    user_name: str = ""
    action: str
    table_name: str
    record_id: str
    before: dict[str, Any] | None = None
    after: dict[str, Any] | None = None
    summary: str = ""

@app.post("/api/activity_log")
def log_activity_endpoint(body: ActivityLogBody):
    if not body.user_id.strip():
        raise HTTPException(400, "user_id는 필수입니다")
    with get_conn() as conn:
        log_activity(
            conn, body.user_id, body.action, body.table_name, body.record_id,
            before=body.before, after=body.after, summary=body.summary, user_name=body.user_name,
        )
    return {"ok": True}


# ── inventory CRUD ───────────────────────────────────────────

class ItemBody(BaseModel):
    data: dict[str, Any]

@app.post("/api/inventory")
def insert_item(body: ItemBody):
    row = body.data
    if not row.get("id"):
        row["id"] = str(uuid.uuid4())
    with get_conn() as conn:
        upsert_inventory(conn, [row])
    return {"id": row["id"]}


@app.put("/api/inventory/{item_id:path}")
def update_item(item_id: str, body: ItemBody):
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT id FROM inventory WHERE id=%s", (item_id,))
            if not cur.fetchone():
                raise HTTPException(404, "not found")
        fields = body.data
        if not fields:
            raise HTTPException(400, "empty update")
        if "상품명" in fields:
            sync_freeze(fields)
        if "ESTNO" in fields:
            sync_estno_prefix(fields)
        set_clause = ", ".join([f"`{k}`=%s" for k in fields])
        cur_vals   = list(fields.values()) + [item_id]
        with conn.cursor() as cur:
            cur.execute(f"UPDATE inventory SET {set_clause} WHERE id=%s", cur_vals)
    return {"ok": True}


@app.delete("/api/inventory/{item_id:path}")
def delete_item(item_id: str):
    with get_conn() as conn:
        # 홀딩 표시 행을 그냥 지우면 짝지어진 holding_records가 안 지워져서, 그 수량이
        # 매 사이클 정상 재고 계산(크롤원본-홀딩합계)에서 계속 빠진 채로 유령처럼 남는다
        # (2026-08-05, 실사용 중 20박스가 홀딩 표시도 정상 재고도 아닌 채로 사라진 사고
        # 발견). 삭제할 행이 홀딩 행이면 holding_records도 같이 지운다.
        with conn.cursor() as cur:
            cur.execute("SELECT holdingRecordId FROM inventory WHERE id=%s", (item_id,))
            row = cur.fetchone()
        delete_inventory(conn, [item_id])
        if row and row.get("holdingRecordId"):
            delete_holding_record(conn, row["holdingRecordId"])
    return {"ok": True}


# ── holding_records CRUD ─────────────────────────────────────

class HoldingBody(BaseModel):
    id:   str
    data: dict[str, Any]

@app.post("/api/holding_records")
def insert_holding(body: HoldingBody):
    rec = {"id": body.id, **body.data, "홀딩일자": datetime.now().strftime("%Y.%m.%d")}
    with get_conn() as conn:
        upsert_holding_record(conn, rec)
    return {"id": body.id}


@app.put("/api/holding_records/{rec_id}")
def update_holding(rec_id: str, body: ItemBody):
    with get_conn() as conn:
        fields = body.data
        set_clause = ", ".join([f"`{k}`=%s" for k in fields])
        vals = list(fields.values()) + [rec_id]
        with conn.cursor() as cur:
            cur.execute(f"UPDATE holding_records SET {set_clause} WHERE id=%s", vals)
    return {"ok": True}


@app.delete("/api/holding_records/{rec_id}")
def delete_holding(rec_id: str):
    with get_conn() as conn:
        delete_holding_record(conn, rec_id)
    return {"ok": True}


@app.get("/api/holding_records_detail/{rec_id}")
def get_holding_detail(rec_id: str):
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM holding_records WHERE id=%s", (rec_id,))
            row = cur.fetchone()
    if not row:
        raise HTTPException(404, "not found")
    return {"data": row}


@app.get("/api/holding_records/count/{pk:path}")
def count_holding_by_pk(pk: str):
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT COUNT(*) as cnt FROM holding_records WHERE pk=%s", (pk,))
            row = cur.fetchone()
    return {"count": row["cnt"]}


# ── 타창고(azy) inventory ────────────────────────────────────

@app.get("/api/azy_inventory")
def get_azy_inventory():
    """가용재고는 조회 시점 계산(get_inventory와 동일 원칙 — 2026-08-05 재설계,
    2026-08-14 outbound 반영). "예약" 열은 예약재고 + 당일출고재고."""
    today = _today_iso()
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT i.*, COALESCE(r.예약재고, 0) + COALESCE(ob_today.당일출고재고, 0) AS 예약수량, "
                "i.재고 - COALESCE(r.예약재고, 0) - COALESCE(ob.출고수량, 0) AS 가용재고 "
                "FROM azy_inventory i "
                "LEFT JOIN (SELECT pk, CAST(SUM(CASE WHEN 수량내림=1 AND (출고일 > CURDATE() OR (출고일 = CURDATE() AND CURTIME() < '08:00:00')) THEN COALESCE(원수량,수량) ELSE 수량 END) AS SIGNED) AS 예약재고 FROM azy_holding_records "
                "           WHERE status='ACTIVE' GROUP BY pk) r ON i.id = r.pk "
                "LEFT JOIN (SELECT pk, CAST(SUM(CASE WHEN 수량내림=1 AND (출고일 > CURDATE() OR (출고일 = CURDATE() AND CURTIME() < '08:00:00')) THEN COALESCE(원수량,수량) ELSE 수량 END) AS SIGNED) AS 출고수량 FROM outbound "
                "           WHERE status='ACTIVE' GROUP BY pk) ob ON i.id = ob.pk "
                "LEFT JOIN (SELECT pk, CAST(SUM(CASE WHEN 수량내림=1 AND (출고일 > CURDATE() OR (출고일 = CURDATE() AND CURTIME() < '08:00:00')) THEN COALESCE(원수량,수량) ELSE 수량 END) AS SIGNED) AS 당일출고재고 FROM outbound "
                "           WHERE status='ACTIVE' AND 출고일=%s GROUP BY pk) ob_today ON i.id = ob_today.pk "
                "ORDER BY i.상품명, i.브랜드, i.등급",
                (today,),
            )
            rows = cur.fetchall()
    return {"data": rows}


@app.get("/api/yesterday_azy_inventory")
def get_yesterday_azy_inventory():
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM yesterday_azy_inventory")
            rows = cur.fetchall()
    return {"data": rows}


@app.post("/api/azy_inventory")
def insert_azy_item(body: ItemBody):
    row = body.data
    if not row.get("id"):
        row["id"] = str(uuid.uuid4())
    with get_conn() as conn:
        upsert_azy_inventory(conn, [row])
    return {"id": row["id"]}


@app.put("/api/azy_inventory/{item_id:path}")
def update_azy_item(item_id: str, body: ItemBody):
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT id FROM azy_inventory WHERE id=%s", (item_id,))
            if not cur.fetchone():
                raise HTTPException(404, "not found")
        fields = body.data
        if not fields:
            raise HTTPException(400, "empty update")
        if "상품명" in fields:
            sync_freeze(fields)
        if "ESTNO" in fields:
            sync_estno_prefix(fields)
        set_clause = ", ".join([f"`{k}`=%s" for k in fields])
        cur_vals   = list(fields.values()) + [item_id]
        with conn.cursor() as cur:
            cur.execute(f"UPDATE azy_inventory SET {set_clause} WHERE id=%s", cur_vals)
    return {"ok": True}


@app.delete("/api/azy_inventory/{item_id:path}")
def delete_azy_item(item_id: str):
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT holdingRecordId FROM azy_inventory WHERE id=%s", (item_id,))
            row = cur.fetchone()
        delete_azy_inventory(conn, [item_id])
        if row and row.get("holdingRecordId"):
            delete_azy_holding_record(conn, row["holdingRecordId"])
    return {"ok": True}


# ── 타창고(azy) holding_records ──────────────────────────────

@app.post("/api/azy_holding_records")
def insert_azy_holding(body: HoldingBody):
    rec = {"id": body.id, **body.data, "홀딩일자": datetime.now().strftime("%Y.%m.%d")}
    with get_conn() as conn:
        upsert_azy_holding_record(conn, rec)
    return {"id": body.id}


@app.put("/api/azy_holding_records/{rec_id}")
def update_azy_holding(rec_id: str, body: ItemBody):
    with get_conn() as conn:
        fields = body.data
        set_clause = ", ".join([f"`{k}`=%s" for k in fields])
        vals = list(fields.values()) + [rec_id]
        with conn.cursor() as cur:
            cur.execute(f"UPDATE azy_holding_records SET {set_clause} WHERE id=%s", vals)
    return {"ok": True}


@app.delete("/api/azy_holding_records/{rec_id}")
def delete_azy_holding(rec_id: str):
    with get_conn() as conn:
        delete_azy_holding_record(conn, rec_id)
    return {"ok": True}


@app.get("/api/azy_holding_records_detail/{rec_id}")
def get_azy_holding_detail(rec_id: str):
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT * FROM azy_holding_records WHERE id=%s", (rec_id,))
            row = cur.fetchone()
    if not row:
        raise HTTPException(404, "not found")
    return {"data": row}


@app.get("/api/azy_holding_records/count/{pk:path}")
def count_azy_holding_by_pk(pk: str):
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT COUNT(*) as cnt FROM azy_holding_records WHERE pk=%s", (pk,))
            row = cur.fetchone()
    return {"count": row["cnt"]}


# ── 예약(홀딩) — 실재고/예약 분리 재설계(2026-08-05) ──────────
# 소스 재고는 절대 건드리지 않고 holding_records/azy_holding_records에만 쌓는다.
# 취소/완료도 물리 삭제 대신 status 변경 — 삭제 시 짝지어진 데이터가 안 지워져
# 재고가 유령처럼 사라지던 사고(2026-08-05)를 구조적으로 막기 위함.

class ReservationBody(BaseModel):
    상품명: str
    브랜드: str = ""
    등급:   str = ""
    ESTNO:  str = ""
    BL:     str
    창고:   str
    상태:   str = ""  # 재고 매칭 조건에 포함(2026-08-21) — 선언 안 해두면 pydantic이
                       # 프론트에서 보낸 상태 필드를 조용히 버려서 매칭이 늘 실패했음
    유통기한: str = ""  # 재고 매칭 조건에 포함(2026-08-28) — 같은 BL/ESTNO/창고에
                         # 유통기한만 다른 별도 로트가 공존하면 이거 없이는 매칭이
                         # 2건 이상 걸려서 예약 자체가 거부됐음(ONEYSAOG17914301 사례)
    평중:   float | None = None  # 재고 매칭 조건에 포함(2026-09-07) — 위와 같은
                                  # 이유로 유통기한까지 같은데 평중만 다른 별도
                                  # 로트가 공존해 매칭이 실패했던 EGLV602500023056 사례
    수량:   int
    거래처: str = ""
    담당자: str = ""
    출고일: str = ""
    비고:   str = ""  # outbound 전용 컬럼(2026-08-19) — /api/reservations 쪽은 create_reservation이 무시
    재고id: str = ""  # 화면에서 고른 재고 행 id — 조건이 같은 행이 여럿일 때 구분(2026-12-14)

@app.get("/api/reservations")
def list_all_reservations():
    with get_conn() as conn:
        rows = get_all_active_reservations(conn)
    return {"data": rows}


@app.get("/api/reservations/yesterday_qty")
def get_reservations_yesterday_qty():
    """holding_id → 마지막 마감 시점 수량. 예약현황 "어제예약" 열이 씀(2026-08-31)."""
    with get_conn() as conn:
        data = get_yesterday_holding_qty(conn)
    return {"data": data}


@app.get("/api/reservations/by_pk/{pk:path}")
def list_reservations_by_pk(pk: str):
    with get_conn() as conn:
        rows = get_active_reservations_by_pk(conn, pk)
    return {"data": rows}


@app.post("/api/reservations")
def create_reservation_endpoint(body: ReservationBody):
    with get_conn() as conn:
        try:
            rec = create_reservation(conn, body.dict())
        except ValueError as e:
            raise HTTPException(400, str(e))
    return rec


@app.post("/api/reservations/{rec_id}/cancel")
def cancel_reservation_endpoint(rec_id: str):
    with get_conn() as conn:
        ok = cancel_reservation(conn, rec_id)
    if not ok:
        raise HTTPException(404, "예약을 찾을 수 없거나 이미 종료됨")
    return {"ok": True}


@app.post("/api/reservations/{rec_id}/complete")
def complete_reservation_endpoint(rec_id: str):
    with get_conn() as conn:
        ok = complete_reservation(conn, rec_id)
    if not ok:
        raise HTTPException(404, "예약을 찾을 수 없거나 이미 종료됨")
    return {"ok": True}


@app.post("/api/reservations/{rec_id}/reactivate")
def reactivate_reservation_endpoint(rec_id: str):
    with get_conn() as conn:
        ok = reactivate_reservation(conn, rec_id)
    if not ok:
        raise HTTPException(404, "완료 처리된 예약을 찾을 수 없습니다")
    return {"ok": True}


class UseReservationBody(BaseModel):
    수량: int

@app.post("/api/reservations/{rec_id}/use")
def use_reservation_endpoint(rec_id: str, body: UseReservationBody):
    with get_conn() as conn:
        try:
            ok = use_reservation(conn, rec_id, body.수량)
        except ValueError as e:
            raise HTTPException(400, str(e))
    if not ok:
        raise HTTPException(404, "예약을 찾을 수 없거나 이미 종료됨")
    return {"ok": True}


class UpdateReservationBody(BaseModel):
    수량: int | None = None
    출고일: str | None = None
    거래처: str | None = None
    전달사항: str | None = None
    비고: str | None = None

@app.post("/api/reservations/{rec_id}/update")
def update_reservation_endpoint(rec_id: str, body: UpdateReservationBody):
    updates = body.dict(exclude_unset=True)
    with get_conn() as conn:
        try:
            ok = update_reservation(conn, rec_id, updates)
        except ValueError as e:
            raise HTTPException(400, str(e))
    if not ok:
        raise HTTPException(404, "예약을 찾을 수 없거나 이미 종료됨")
    return {"ok": True}


@app.post("/api/reservations/{rec_id}/toggle_register")
def toggle_reservation_register_endpoint(rec_id: str, body: dict[str, Any] = {}):
    user_name = body.get("담당자") or ""
    with get_conn() as conn:
        try:
            registered = toggle_reservation_register(conn, rec_id, user_name)
        except ValueError as e:
            raise HTTPException(404, str(e))
    return {"등록": registered}


@app.post("/api/reservations/{rec_id}/toggle_stock_release")
def toggle_reservation_stock_release_endpoint(rec_id: str):
    with get_conn() as conn:
        try:
            released = toggle_reservation_stock_release(conn, rec_id)
        except ValueError as e:
            raise HTTPException(404, str(e))
    return {"수량내림": released}


class RegisterOutboundBody(BaseModel):
    수량: int
    출고일: str | None = None
    거래처: str | None = None

@app.post("/api/reservations/{rec_id}/register_outbound")
def register_outbound_endpoint(rec_id: str, body: RegisterOutboundBody):
    with get_conn() as conn:
        try:
            result = register_outbound_from_reservation(
                conn, rec_id, body.수량, body.출고일 or "", body.거래처 or ""
            )
        except ValueError as e:
            raise HTTPException(400, str(e))
    return result


# ── outbound(타창고매출현황) — 예약과 완전히 분리된 별도 저장소(2026-08-14) ──
# 예약 중 출고일=오늘인 것은 outbound로 이동되고, sales.html은 이 API만 쓴다.

@app.get("/api/outbound")
def list_outbound(date: str | None = None):
    # 타창고매출현황 탭은 항상 특정 출고일 하나만 보여주므로(2026-09-30), 날짜를
    # 넘겨주면 SQL에서 그 날짜 + 제갈준/박성찬 제외까지 걸러서 페이로드를 줄인다.
    # 날짜 없이 호출되면(백업 등 다른 용도) 기존처럼 전체 이력 반환.
    with get_conn() as conn:
        migrate_due_reservations_to_outbound(conn)
        rows = get_all_outbound(conn, date=date, exclude_managers=bool(date))
    return {"data": rows}


@app.get("/api/clients")
def list_clients():
    with get_conn() as conn:
        rows = get_all_clients(conn)
    return {"data": rows}


@app.get("/api/order_sheet")
def list_order_sheet():
    with get_conn() as conn:
        rows = get_order_sheet_rows(conn)
    return {"data": rows}


class OrderSheetBody(BaseModel):
    """발주장(2026-09-08부터 outbound와 분리된 독립 sales 테이블) — 재고/예약
    매칭이 전혀 없는 순수 수기 입력이라 pk/상태/유통기한이 없다. 담당자/
    전달사항은 2026-09-08 컬럼 재설계로 빠지고 순서/단가/배송/메모가 추가됨.
    출고/계근/상치/전표/배송취소 체크박스는 생성 시 항상 기본값(0)이라 여기
    없음 — 생성 후 update로만 바뀐다."""
    순서: str = ""
    거래처: str = ""
    상품명: str = ""
    브랜드: str = ""
    등급: str = ""
    ESTNO: str = ""
    수량: int = 0
    단가: int = 0
    BL: str = ""
    창고: str = ""
    비고: str = ""
    배송: str = ""
    메모: str = ""
    출고일: str = ""

@app.post("/api/order_sheet")
def create_order_sheet_row(body: OrderSheetBody):
    with get_conn() as conn:
        new_id = create_sale(conn, body.dict())
    return {"id": new_id}


class UpdateOrderSheetBody(BaseModel):
    순서: str | None = None
    거래처: str | None = None
    상품명: str | None = None
    브랜드: str | None = None
    등급: str | None = None
    ESTNO: str | None = None
    수량: int | None = None
    단가: int | None = None
    BL: str | None = None
    창고: str | None = None
    비고: str | None = None
    배송: str | None = None
    메모: str | None = None
    출고일: str | None = None
    출고: bool | None = None
    계근: bool | None = None
    상치: bool | None = None
    전표: bool | None = None
    배송취소: bool | None = None

@app.post("/api/order_sheet/{sale_id}/update")
def update_order_sheet_row(sale_id: str, body: UpdateOrderSheetBody):
    updates = body.dict(exclude_unset=True)
    with get_conn() as conn:
        ok = update_sale(conn, sale_id, updates)
    if not ok:
        raise HTTPException(404, "항목을 찾을 수 없습니다")
    return {"ok": True}


@app.post("/api/order_sheet/{sale_id}/delete")
def delete_order_sheet_row(sale_id: str):
    with get_conn() as conn:
        row = delete_sale(conn, sale_id)
    if not row:
        raise HTTPException(404, "항목을 찾을 수 없습니다")
    return {"ok": True, "deleted": row}


class ReorderOrderSheetBody(BaseModel):
    ids: list[str]

@app.post("/api/order_sheet/reorder")
def reorder_order_sheet(body: ReorderOrderSheetBody):
    with get_conn() as conn:
        reorder_sales(conn, body.ids)
    return {"ok": True}


@app.post("/api/outbound")
def create_outbound_endpoint(body: ReservationBody):
    with get_conn() as conn:
        try:
            rec = create_outbound(conn, body.dict())
        except ValueError as e:
            raise HTTPException(400, str(e))
    return rec


class ManualOutboundBody(BaseModel):
    """타창고매출현황 "추가" 입력행(2026-09-04, 매칭 없이 바로 추가) — 실재고와
    매칭하지 않으므로 상태/유통기한이 없다."""
    상품명: str
    브랜드: str = ""
    등급: str = ""
    ESTNO: str = ""
    BL: str = ""
    창고: str = ""
    수량: int
    거래처: str = ""
    담당자: str = ""
    출고일: str = ""
    비고: str = ""

@app.post("/api/outbound/manual")
def create_outbound_manual_endpoint(body: ManualOutboundBody):
    with get_conn() as conn:
        try:
            rec = create_outbound_manual(conn, body.dict())
        except ValueError as e:
            raise HTTPException(400, str(e))
    return rec


class UpdateOutboundBody(BaseModel):
    수량: int | None = None
    출고일: str | None = None
    거래처: str | None = None
    전달사항: str | None = None
    비고: str | None = None

@app.post("/api/outbound/{rec_id}/update")
def update_outbound_endpoint(rec_id: str, body: UpdateOutboundBody):
    updates = body.dict(exclude_unset=True)
    with get_conn() as conn:
        try:
            ok = update_outbound(conn, rec_id, updates)
        except ValueError as e:
            raise HTTPException(400, str(e))
    if not ok:
        raise HTTPException(404, "항목을 찾을 수 없거나 이미 종료됨")
    return {"ok": True}


@app.post("/api/outbound/{rec_id}/cancel")
def cancel_outbound_endpoint(rec_id: str, delete: bool = False):
    with get_conn() as conn:
        try:
            ok = cancel_outbound(conn, rec_id, delete)
        except ValueError as e:
            raise HTTPException(400, str(e))
    if not ok:
        raise HTTPException(404, "항목을 찾을 수 없거나 이미 종료됨")
    return {"ok": True}


@app.post("/api/outbound/{rec_id}/reactivate")
def reactivate_outbound_endpoint(rec_id: str):
    with get_conn() as conn:
        try:
            ok = reactivate_outbound(conn, rec_id)
        except ValueError as e:
            raise HTTPException(400, str(e))
    if not ok:
        raise HTTPException(404, "항목을 찾을 수 없거나 취소 상태가 아닙니다")
    return {"ok": True}


@app.post("/api/outbound/{rec_id}/toggle_complete")
def toggle_outbound_complete_endpoint(rec_id: str):
    with get_conn() as conn:
        try:
            new_status = toggle_outbound_complete(conn, rec_id)
        except ValueError as e:
            raise HTTPException(400, str(e))
    return {"status": new_status}


@app.post("/api/outbound/{rec_id}/toggle_register")
def toggle_outbound_register_endpoint(rec_id: str, body: dict[str, Any] = {}):
    user_name = body.get("담당자") or ""
    with get_conn() as conn:
        try:
            registered = toggle_outbound_register(conn, rec_id, user_name)
        except ValueError as e:
            raise HTTPException(404, str(e))
    return {"등록": registered}


@app.post("/api/outbound/{rec_id}/toggle_stock_release")
def toggle_outbound_stock_release_endpoint(rec_id: str):
    with get_conn() as conn:
        try:
            released = toggle_outbound_stock_release(conn, rec_id)
        except ValueError as e:
            raise HTTPException(400, str(e))
    return {"수량내림": released}


@app.post("/api/outbound/{rec_id}/toggle_slip")
def toggle_outbound_slip_endpoint(rec_id: str):
    with get_conn() as conn:
        try:
            slip = toggle_outbound_slip(conn, rec_id)
        except ValueError as e:
            raise HTTPException(404, str(e))
    return {"전표": slip}


@app.post("/api/outbound/{rec_id}/toggle_delivery_cancel")
def toggle_outbound_delivery_cancel_endpoint(rec_id: str):
    with get_conn() as conn:
        try:
            cancelled = toggle_outbound_delivery_cancel(conn, rec_id)
        except ValueError as e:
            raise HTTPException(404, str(e))
    return {"배송취소": cancelled}


class UseOutboundBody(BaseModel):
    수량: int

@app.post("/api/outbound/{rec_id}/use")
def use_outbound_endpoint(rec_id: str, body: UseOutboundBody):
    with get_conn() as conn:
        try:
            ok = use_outbound(conn, rec_id, body.수량)
        except ValueError as e:
            raise HTTPException(400, str(e))
    if not ok:
        raise HTTPException(404, "항목을 찾을 수 없거나 이미 종료됨")
    return {"ok": True}


# ── 전략단가(price, 2026-08-19) ───────────────────────────────
class PriceBody(BaseModel):
    # 모든 칸이 비어 있어도 추가 가능해야 해서(2026-08-26) str 필드도 None을
    # 허용 — 프론트가 빈 입력칸을 null로 보내는데 기존 str-only 타입이 이를
    # 거부(422)해 추가 자체가 조용히 실패하던 버그였음.
    분류: str | None = None
    브랜드: str | None = None
    품목: str | None = None
    등급_포장: str | None = Field(None, alias="등급/포장")
    EST: str | None = None
    창고_비고: str | None = Field(None, alias="창고/비고")
    평중: float | None = None
    도매가: int | None = None
    # "협의"/"5톤 -100" 같은 글자 메모도 들어갈 수 있어야 해서(2026-08-26) 숫자
    # 전용이 아니라 문자열 — 숫자만 입력해도 문자열로 그대로 저장된다.
    전략가: str | None = None
    업데이트일자: str | None = None

    class Config:
        populate_by_name = True

@app.get("/api/price")
def list_prices():
    with get_conn() as conn:
        rows = get_all_prices(conn)
    return {"data": rows}


@app.post("/api/price")
def create_price_endpoint(body: PriceBody):
    row = body.dict(by_alias=True)
    with get_conn() as conn:
        new_id = create_price(conn, row)
    return {"id": new_id}


@app.put("/api/price/{price_id}")
def update_price_endpoint(price_id: str, body: dict[str, Any]):
    with get_conn() as conn:
        ok = update_price(conn, price_id, body)
    if not ok:
        raise HTTPException(404, "항목을 찾을 수 없음")
    return {"ok": True}


@app.delete("/api/price/{price_id}")
def delete_price_endpoint(price_id: str):
    with get_conn() as conn:
        ok = delete_price(conn, price_id)
    if not ok:
        raise HTTPException(404, "항목을 찾을 수 없음")
    return {"ok": True}


# ── 창고이동 탭(2026-09-04, 관리자+8001 테스트 기능) — 재고장에서 "이동" 버튼으로
# 등록하는 수동 기록. 실재고/예약과 분리된 단순 CRUD(price와 동일 패턴).
class WarehouseMoveBody(BaseModel):
    pk: str | None = None
    출고증: str | None = None
    상품명: str | None = None
    브랜드: str | None = None
    등급: str | None = None
    ESTNO: str | None = None
    BL: str | None = None
    매입처: str | None = None
    창고: str | None = None
    # 재고 매칭(create_reservation)에 상품명/브랜드/등급/ESTNO/BL/창고와 함께
    # 정확히 일치해야 하는 나머지 2개(2026-09-04, 이동 시 예약 동시 생성용).
    상태: str | None = None
    유통기한: str | None = None
    수량: int
    배차자: str | None = None
    이동일자: str | None = None
    이동창고: str | None = None
    실중량: float | None = None
    담당자: str | None = None
    매출처: str | None = None
    수정사항: str | None = None
    평중: float | None = None
    비고: str | None = None
    등록자: str | None = None

@app.get("/api/warehouse_moves")
def list_warehouse_moves():
    with get_conn() as conn:
        rows = get_all_warehouse_moves(conn)
    return {"data": rows}


@app.post("/api/warehouse_moves")
def create_warehouse_move_endpoint(body: WarehouseMoveBody):
    with get_conn() as conn:
        try:
            rec = create_warehouse_move(conn, body.dict())
        except ValueError as e:
            raise HTTPException(400, str(e))
    return rec


@app.post("/api/warehouse_moves/manual")
def create_warehouse_move_manual_endpoint(body: WarehouseMoveBody):
    with get_conn() as conn:
        try:
            rec = create_warehouse_move_manual(conn, body.dict())
        except ValueError as e:
            raise HTTPException(400, str(e))
    return rec


@app.delete("/api/warehouse_moves/{move_id}")
def delete_warehouse_move_endpoint(move_id: str):
    with get_conn() as conn:
        ok = delete_warehouse_move(conn, move_id)
    if not ok:
        raise HTTPException(404, "항목을 찾을 수 없음")
    return {"ok": True}


@app.post("/api/warehouse_moves/{move_id}/update")
def update_warehouse_move_endpoint(move_id: str, body: dict[str, Any]):
    with get_conn() as conn:
        try:
            ok = update_warehouse_move(conn, move_id, body)
        except ValueError as e:
            raise HTTPException(400, str(e))
    if not ok:
        raise HTTPException(404, "항목을 찾을 수 없음")
    return {"ok": True}


# 예약현황 "이동" 버튼(2026-09-04, 관리자+8001 테스트 기능) — 기존 예약의 수량
# 중 일부/전체를 창고이동으로 등록. 담당자/거래처/상품 정보는 예약에서 그대로
# 가져오므로 body엔 배차자/이동일자/이동창고/수량만 받는다.
class MoveFromReservationBody(BaseModel):
    수량: int
    배차자: str | None = None
    이동일자: str | None = None
    이동창고: str | None = None
    등록자: str | None = None

@app.post("/api/reservations/{rec_id}/move_to_warehouse")
def create_warehouse_move_from_reservation_endpoint(rec_id: str, body: MoveFromReservationBody):
    fields = body.dict(exclude={"수량"})
    with get_conn() as conn:
        try:
            rec = create_warehouse_move_from_reservation(conn, rec_id, body.수량, fields)
        except ValueError as e:
            raise HTTPException(400, str(e))
    return rec


# ── 입고 알림(2026-11-27) — 규칙 CRUD + 받은 알림. 감지는 파이프라인
#    (pipeline/notify.py check_rules). 사용자 식별은 다른 API처럼 프론트가 넘긴 이름.
class NotifyRuleBody(BaseModel):
    창고: list[str] = []
    상품명: str = ""
    브랜드: str = ""
    등급: str = ""
    ESTNO: str = ""
    대상: list[str] = []
    생성자: str


class NotifyReadBody(BaseModel):
    user: str


@app.get("/api/notify/rules")
def notify_list_rules(user: str):
    from pipeline.notify import list_rules
    with get_conn() as conn:
        return {"data": list_rules(conn, user)}


@app.post("/api/notify/rules")
def notify_create_rule(body: NotifyRuleBody):
    from pipeline.notify import create_rule
    with get_conn() as conn:
        try:
            return create_rule(conn, body.dict())
        except ValueError as e:
            raise HTTPException(400, str(e))


@app.delete("/api/notify/rules/{rule_id}")
def notify_delete_rule(rule_id: str):
    from pipeline.notify import delete_rule
    with get_conn() as conn:
        delete_rule(conn, rule_id)
    return {"ok": True}


@app.get("/api/notify/inbox")
def notify_inbox(user: str):
    from pipeline.notify import list_inbox
    with get_conn() as conn:
        return list_inbox(conn, user)


@app.post("/api/notify/inbox/read")
def notify_mark_read(body: NotifyReadBody):
    """받은 알림 모두 읽음."""
    from pipeline.notify import mark_read
    with get_conn() as conn:
        mark_read(conn, body.user)
    return {"ok": True}


class NotifySetReadBody(BaseModel):
    user: str
    read: bool


@app.post("/api/notify/inbox/{notif_id}/read")
def notify_set_read(notif_id: int, body: NotifySetReadBody):
    from pipeline.notify import set_read
    with get_conn() as conn:
        set_read(conn, body.user, notif_id, body.read)
    return {"ok": True}


@app.delete("/api/notify/inbox/{notif_id}")
def notify_delete(notif_id: int, user: str):
    from pipeline.notify import delete_notification
    with get_conn() as conn:
        delete_notification(conn, user, notif_id)
    return {"ok": True}


# ── 정적 파일 (프론트엔드) ───────────────────────────────────
@app.get("/")
def root():
    return RedirectResponse(url="/warehouse_main.html")


# ── 에러 접수(2026-12-15) — 누구나 접수, 목록은 관리자(권한 관리자·직급 총괄)만 ──
# 재현 순서·실제 결과·기대 결과는 필수(에러 문구만 보내는 접수 방지). 화면 캡처·최근 오류는 화면이 자동 첨부.
# ponytail: 관리자 확인은 user_id로 DB 권한만 봄(사이트 전체가 토큰 인증 없음) — 인증 생기면 그걸로 교체.
_ERROR_REPORTS_DDL = """CREATE TABLE IF NOT EXISTS error_reports (
    id INT AUTO_INCREMENT PRIMARY KEY, created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    user_id VARCHAR(32), user_name VARCHAR(64), 화면 VARCHAR(64), 빈도 VARCHAR(16), 대상 VARCHAR(255),
    재현순서 TEXT, 실제결과 TEXT, 기대결과 TEXT, 최근오류 TEXT, 환경 TEXT, 캡처 MEDIUMTEXT,
    status VARCHAR(16) DEFAULT '접수') DEFAULT CHARSET=utf8mb4"""


class ErrorReportBody(BaseModel):
    user_id: str = ""
    user_name: str = ""
    화면: str = ""
    빈도: str = ""
    대상: str = ""
    재현순서: str
    실제결과: str
    기대결과: str
    최근오류: str = ""
    환경: str = ""
    캡처: str = ""


def _require_admin(cur, user_id: str):
    cur.execute("SELECT 권한, 직급 FROM employees WHERE id=%s", (user_id,))
    r = cur.fetchone()
    if not r or (r["권한"] != "관리자" and r["직급"] != "총괄"):
        raise HTTPException(403, "관리자만 볼 수 있습니다")


@app.post("/api/error_reports")
def create_error_report(body: ErrorReportBody):
    steps = [s for s in body.재현순서.splitlines() if s.strip()]
    if len(steps) < 2 or not body.실제결과.strip() or not body.기대결과.strip():
        raise HTTPException(400, "재현 순서(2단계 이상)·실제 결과·기대 결과를 모두 적어 주세요")
    d = body.dict()
    with get_conn() as conn, conn.cursor() as cur:
        cur.execute(_ERROR_REPORTS_DDL)
        cols = list(d)
        cur.execute(f"INSERT INTO error_reports ({', '.join(f'`{c}`' for c in cols)}) VALUES ({', '.join(['%s'] * len(cols))})",
                    [d[c] for c in cols])
        conn.commit()
        return {"id": cur.lastrowid}


@app.get("/api/error_reports")
def list_error_reports(user_id: str):
    with get_conn() as conn, conn.cursor() as cur:
        _require_admin(cur, user_id)
        cur.execute(_ERROR_REPORTS_DDL)
        cur.execute("SELECT * FROM error_reports ORDER BY id DESC LIMIT 200")
        return {"data": [{**r, "created_at": str(r["created_at"])} for r in cur.fetchall()]}


class ErrorReportStatusBody(BaseModel):
    user_id: str
    status: str


@app.put("/api/error_reports/{rid}")
def update_error_report(rid: int, body: ErrorReportStatusBody):
    with get_conn() as conn, conn.cursor() as cur:
        _require_admin(cur, body.user_id)
        cur.execute("UPDATE error_reports SET status=%s WHERE id=%s", (body.status, rid))
        conn.commit()
    return {"ok": True}


# 탭별 주소(2026-11-27) — /reservations 등으로 바로 열거나 새로고침해도
# 재고장 페이지 하나를 돌려주고, 어느 탭을 열지는 프론트(events.js TAB_PATHS)가 주소를 보고 정한다.
# 탭 주소는 한 단계라 화면 파일의 상대 경로(./css, ./js)가 그대로 맞는다.
from fastapi.responses import FileResponse

_TAB_PATHS = ("warehouse", "reservations", "sales", "moves", "price", "orders",
              "crawling", "changes", "manual", "notify")
for _p in _TAB_PATHS:
    app.add_api_route(f"/{_p}", lambda: FileResponse("front_end/html/warehouse_main.html"),
                      methods=["GET"], include_in_schema=False)

app.mount("/", StaticFiles(directory="front_end/html", html=True), name="static")

if __name__ == "__main__":
    import uvicorn
    uvicorn.run("api_server:app", host="0.0.0.0", port=8000, reload=False)

