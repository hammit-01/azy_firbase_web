"""MySQL 연결 및 공통 쿼리 유틸리티."""
import json
import os
import re
import pymysql
import pymysql.cursors
from contextlib import contextmanager
from dbutils.pooled_db import PooledDB
import logging

log = logging.getLogger("mysql_db")

_PASSWORD = os.environ.get("MYSQL_PASSWORD")
if not _PASSWORD:
    raise RuntimeError(
        "MYSQL_PASSWORD 환경변수가 설정되지 않았습니다. "
        "(로컬 실행: setx MYSQL_PASSWORD ... 후 새 터미널 / 서비스: NSSM AppEnvironmentExtra에 등록)"
    )

_CONFIG = {
    "host":    os.environ.get("MYSQL_HOST", "localhost"),
    "user":    os.environ.get("MYSQL_USER", "hyemi"),
    "password": _PASSWORD,
    "database": os.environ.get("MYSQL_DATABASE", "azy_warehouse"),
    "charset":  "utf8mb4",
    "cursorclass": pymysql.cursors.DictCursor,
    "autocommit": False,
}

# 파이프라인(1분 간격, 사이클당 5~6회 연결)과 API 서버(요청마다 연결)가
# 매번 새 TCP+인증 핸드셰이크를 여는 대신 커넥션을 재사용한다.
# ping=1(PING_CHECK)로 매 대여 전에 살아있는지 확인 후 죽었으면 재연결 —
# 평일 08~17시만 돌아서 주말 새벽엔 커넥션이 MySQL wait_timeout보다
# 오래 idle 상태로 남기 때문에 필요.
_pool = PooledDB(
    creator=pymysql,
    maxconnections=10,
    mincached=1,
    maxcached=5,
    blocking=True,
    ping=1,
    **_CONFIG,
)

@contextmanager
def get_conn():
    conn = _pool.connection()
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


_INT_COLS   = {"재고", "holdingTotal", "원본재고", "stock_version"}
_FLOAT_COLS = {"평중", "중량"}

def _val(col, row):
    v = row.get(col)
    if col in _INT_COLS:
        try: return int(v or 0)
        except: return 0
    if col in _FLOAT_COLS:
        try: return float(v) if v not in (None, "", "nan", "NaN") else None
        except: return None
    return v if v is not None else ""


def sync_freeze(row: dict) -> dict:
    """상품명과 상태(freeze/동결)를 서로 맞춘다.
    상품명에 "동결"이 있으면 상태를 freeze로, 상태가 freeze면 상품명 앞에 "동결"을 붙인다.
    단, 홀딩(holding) 중이면 건드리지 않음 — 사용자가 직접 건 홀딩이 자동 동결
    재적용보다 우선해야 하는데, 예전엔 이 구분이 없어서 동결 상품을 홀딩해도
    다음 파이프라인 사이클에 상태가 다시 freeze로 되돌아갔다(2026-08-03 발견)."""
    name = str(row.get("상품명") or "").strip()
    if row.get("상태") == "holding":
        return row
    if "동결" in name:
        if row.get("상태") != "freeze":
            row["상태"] = "freeze"
    elif row.get("상태") == "freeze" and name:
        row["상품명"] = f"동결 {name}"
    return row


_ESTNO_DIGIT_RE = re.compile(r'^\d+$')

# (상품명/브랜드 조건, 고정 ESTNO) — 원본 ESTNO가 비어있든 숫자든 무조건 이 값으로 덮어씀
_ESTNO_FORCE_RULES = [
    (lambda row: row.get("상품명") == "곱창" and row.get("브랜드") == "AMP", "ME103"),
]

# (상품명/브랜드 조건, 붙일 접두어) — ESTNO가 순수 숫자일 때만 적용
_ESTNO_PREFIX_RULES = [
    (lambda row: row.get("상품명") in ("닭장각", "닭장각정육"), "SIF"),
    (lambda row: row.get("상품명") == "안창살" and row.get("브랜드") == "GREENLEA", "ME"),
]

# 조건 만족 시 해당 행을 아예 저장하지 않음(신규 삽입 차단) — 기존에 이미 들어간 행은
# 별도로 직접 DELETE 필요(이 필터는 앞으로 다시 안 들어오게만 막음)
# (2026-07-29에 돈목뼈/SWIFT 특정 이상 배치 하나를 막으려고 상품명+브랜드로 걸었다가,
# 2026-08-03에 같은 조건의 정상 신규 입고분(BL=ONEYRICGS0272500, 133개)까지
# 통째로 막아버린 사고 발견 — 규칙 삭제. 앞으로 비슷한 요청이 오면 반드시 BL/ESTNO
# 등 그 배치만 특정할 수 있는 조건으로 좁혀서 걸 것, 상품명+브랜드처럼 넓은 조건 금지)
_EXCLUDE_RULES = []

def is_excluded(row: dict) -> bool:
    return any(cond(row) for cond in _EXCLUDE_RULES)


# (조건, 새 상품명) — 조건 만족 시 상품명을 강제로 바꿔치기
_NAME_RENAME_RULES = [
    # KILCOY만 사내 표기가 원본과 다름(2026-08-12 확인) — 브랜드 조건 없이 걸려있어서
    # AMH의 양지OFF까지 같이 양지ON으로 잘못 바뀌던 걸 KILCOY로 좁힘.
    (lambda row: row.get("상품명") == "양지OFF" and row.get("브랜드") == "KILCOY" and str(row.get("창고") or "").startswith("곤"), "양지ON"),
    # 한라동탄 "닭정육씨에라"는 사이트 원본이 상품명+브랜드를 붙여서 주는 표기
    # (2026-10-01 사용자 제보) — 실제 상품명은 닭장각정육, 브랜드는 SEARA.
    (lambda row: row.get("상품명") == "닭정육씨에라" and row.get("창고") == "한라동탄", "닭장각정육"),
]

def sync_name_rename(row: dict) -> dict:
    for condition, new_name in _NAME_RENAME_RULES:
        if condition(row):
            row["상품명"] = new_name
            break
    return row


# 조건 만족 시 등급을 비움 — 돈목뼈/SWIFT는 사이트 원본이 등급 자리에 중량 코드를 줌
_GRADE_CLEAR_RULES = [
    lambda row: row.get("상품명") == "돈목뼈" and row.get("브랜드") == "SWIFT" and row.get("등급") == "15.88KG",
]

def sync_grade_clear(row: dict) -> dict:
    for condition in _GRADE_CLEAR_RULES:
        if condition(row):
            row["등급"] = ""
            break
    return row


# (조건, 새 브랜드, 새 등급) — 조건 만족 시 브랜드를 쪼개서 등급도 같이 채움
_BRAND_SPLIT_RULES = [
    # 한라동탄은 브랜드 칸에 "IBP(UN)"처럼 등급을 괄호로 붙여서 줌(2026-10-01
    # 사용자 제보) — 실제로는 브랜드=IBP, 등급=UN.
    (lambda row: row.get("브랜드") == "IBP(UN)" and row.get("창고") == "한라동탄", "IBP", "UN"),
]

def sync_brand_split(row: dict) -> dict:
    for condition, new_brand, new_grade in _BRAND_SPLIT_RULES:
        if condition(row):
            row["브랜드"] = new_brand
            row["등급"] = new_grade
            break
    return row


# (조건, {필드: 값}) — 조건 만족 시 비어있는 필드만 채움(이미 값 있으면 안 건드림).
# BL로 좁혀서 건다 — 상품명만으로 걸면 다른 브랜드의 동명 상품까지 잘못 덮어씀
# (2026-07-29 돈목뼈/SWIFT 전체 제외 사고와 같은 실수 반복 방지).
_FIELD_FILL_RULES = [
    (lambda row: row.get("BL") == "HLCUSYD251245191", {"브랜드": "MERAMIST", "등급": "A", "ESTNO": "3416"}),
    # 한라동탄 닭장각정육(원래 "닭정육씨에라" → sync_name_rename에서 이미 개명됨,
    # 이 함수보다 먼저 실행됨)은 브랜드 컬럼 자체가 없는 사이트라 항상 비어있는데
    # 실제로는 SEARA산(2026-10-01 사용자 제보) — 창고로 좁혀서 다른 창고의 동명
    # 상품(제니스 등, PERDIGAO/SADIA)까지 잘못 덮어쓰지 않게 함.
    (lambda row: row.get("상품명") == "닭장각정육" and row.get("창고") == "한라동탄", {"브랜드": "SEARA"}),
]

def sync_field_fill(row: dict) -> dict:
    for condition, fields in _FIELD_FILL_RULES:
        if condition(row):
            for f, v in fields.items():
                if not str(row.get(f) or "").strip():
                    row[f] = v
            break
    return row


def sync_estno_prefix(row: dict) -> dict:
    """상품명/브랜드 조합에 따라 ESTNO를 고정값으로 맞추거나(FORCE),
    원본이 순수 숫자일 때만 정해진 접두어를 붙인다(PREFIX)."""
    for condition, value in _ESTNO_FORCE_RULES:
        if condition(row):
            row["ESTNO"] = value
            return row

    estno = str(row.get("ESTNO") or "").strip()
    if not estno or not _ESTNO_DIGIT_RE.match(estno):
        return row
    for condition, prefix in _ESTNO_PREFIX_RULES:
        if condition(row):
            row["ESTNO"] = prefix + estno
            break
    return row


def upsert_inventory(conn, rows: list[dict]):
    """inventory 테이블 upsert (INSERT ... ON DUPLICATE KEY UPDATE)."""
    rows = [r for r in rows if not is_excluded(r)]
    if not rows:
        return
    cols = ["id","pk","상품명","브랜드","등급","ESTNO","재고","BL","창고",
            "유통기한","중량","평중","출고일","홀딩","상태","메모","수집일",
            "holdingTotal","holdingRecordId","이상","원본재고","stock_version"]
    placeholders = ", ".join(["%s"] * len(cols))
    col_names    = ", ".join([f"`{c}`" for c in cols])
    update_part  = ", ".join([f"`{c}`=VALUES(`{c}`)" for c in cols if c != "id"])
    sql = (f"INSERT INTO inventory ({col_names}) VALUES ({placeholders}) "
           f"ON DUPLICATE KEY UPDATE {update_part}")
    with conn.cursor() as cur:
        data = [[_val(c, sync_field_fill(sync_brand_split(sync_grade_clear(sync_name_rename(sync_estno_prefix(sync_freeze(row))))))) for c in cols] for row in rows]
        cur.executemany(sql, data)


def delete_inventory(conn, ids: list[str]):
    if not ids:
        return
    placeholders = ", ".join(["%s"] * len(ids))
    with conn.cursor() as cur:
        cur.execute(f"DELETE FROM inventory WHERE id IN ({placeholders})", ids)


_HR_INT_COLS = {"수량"}

def _hr_val(col, rec):
    v = rec.get(col)
    if col in _HR_INT_COLS:
        try: return int(v or 0)
        except: return 0
    return v if v is not None else ""


def upsert_holding_record(conn, rec: dict):
    cols = ["id","pk","BL","ESTNO","등급","수량","홀딩","출고일","메모","uid","홀딩일자"]
    placeholders = ", ".join(["%s"] * len(cols))
    col_names    = ", ".join([f"`{c}`" for c in cols])
    update_part  = ", ".join([f"`{c}`=VALUES(`{c}`)" for c in cols if c != "id"])
    sql = (f"INSERT INTO holding_records ({col_names}) VALUES ({placeholders}) "
           f"ON DUPLICATE KEY UPDATE {update_part}")
    with conn.cursor() as cur:
        cur.execute(sql, [_hr_val(c, rec) for c in cols])


def delete_holding_record(conn, rec_id: str):
    with conn.cursor() as cur:
        cur.execute("DELETE FROM holding_records WHERE id=%s", (rec_id,))


def get_holding_sum(conn) -> dict:
    """pk → ACTIVE 예약 수량 합계 (holding_records 기준)."""
    with conn.cursor() as cur:
        cur.execute("SELECT pk, SUM(CASE WHEN 수량내림=1 AND (출고일 > CURDATE() OR (출고일 = CURDATE() AND CURTIME() < '08:00:00')) THEN COALESCE(원수량,수량) ELSE 수량 END) as total FROM holding_records WHERE pk != '' AND status='ACTIVE' GROUP BY pk")
        return {row["pk"]: int(row["total"] or 0) for row in cur.fetchall()}


def get_outbound_sum(conn) -> dict:
    """pk → ACTIVE 출고(outbound) 수량 합계. inventory/azy_inventory 공용 —
    stale 삭제 보호 로직(get_holding_sum과 같은 용도)이 예약뿐 아니라 출고일
    당일이 되어 outbound로 넘어간 뒤에도 사라지지 않게 하려면 이것도 같이 봐야
    한다(2026-08-24, 출고일이 오늘인 ACTIVE outbound가 있는데도 크롤에서 그
    상품이 실제로 빠져서 재고 행이 통째로 삭제 → 타창고매출현황에서 상품명/BL/
    창고 등이 빈 채로 뜨는 사고 원인이었음)."""
    with conn.cursor() as cur:
        cur.execute("SELECT pk, SUM(CASE WHEN 수량내림=1 AND (출고일 > CURDATE() OR (출고일 = CURDATE() AND CURTIME() < '08:00:00')) THEN COALESCE(원수량,수량) ELSE 수량 END) as total FROM outbound WHERE pk != '' AND status='ACTIVE' GROUP BY pk")
        return {row["pk"]: int(row["total"] or 0) for row in cur.fetchall()}


def get_outbound_active_pks(conn) -> set:
    """ACTIVE/COMPLETED 출고가 걸려있는 pk 집합 — stale 삭제 보호 판단 전용
    (2026-08-24). get_all_outbound()이 ACTIVE뿐 아니라 COMPLETED(출고완료
    토글된 것도 회색으로 계속 표시)까지 조회하므로, 여기서도 COMPLETED를
    빼면 완료 처리된 출고 건의 재고 행이 다음 크롤에서 삭제돼 타창고매출
    현황이 다시 빈 값으로 뜬다(2026-08-24 재발 — 처음엔 ACTIVE만 봐서
    COMPLETED로 넘어간 건은 보호가 풀렸었음). "내림"으로 수량이 0이 된
    행도 재고 행과의 연결은 여전히 필요해서 — get_outbound_sum(수량 합계,
    가용재고 계산용, ACTIVE만 맞음)과 달리 수량과 무관하게 존재 여부만 본다."""
    with conn.cursor() as cur:
        cur.execute("SELECT DISTINCT pk FROM outbound WHERE pk != '' AND status IN ('ACTIVE','COMPLETED','CANCEL')")
        return {row["pk"] for row in cur.fetchall()}


def get_holding_records_by_key(conn) -> dict:
    """(BL, ESTNO, 등급) → [record] 인덱스."""
    result = {}
    with conn.cursor() as cur:
        cur.execute("SELECT * FROM holding_records WHERE BL != ''")
        for row in cur.fetchall():
            key = (row["BL"], row["ESTNO"], row["등급"])
            result.setdefault(key, []).append({
                "id":    row["id"],
                "pk":    row["pk"],
                "qty":   int(row["수량"] or 0),
                "출고일": row["출고일"] or "",
                "홀딩":   row["홀딩"] or "",
            })
    return result


def get_holding_rows_by_bl(conn) -> dict:
    """BL → [holding row] 인덱스 (inventory 홀딩행 기준)."""
    result = {}
    with conn.cursor() as cur:
        cur.execute("SELECT * FROM inventory WHERE 수집일='' AND 상태='holding' AND BL!=''")
        for row in cur.fetchall():
            bl = row["BL"]
            result.setdefault(bl, []).append({
                "doc_id":          row["id"],
                "pk":              row["pk"] or "",
                "estno":           row["ESTNO"] or "",
                "grade":           row["등급"] or "",
                "qty":             int(row["재고"] or 0),
                "holdingRecordId": row["holdingRecordId"] or "",
                "출고일":          row["출고일"] or "",
                "홀딩":            row["홀딩"] or "",
            })
    return result


def get_snapshot(conn) -> dict:
    """현재 inventory 크롤행 → prev_snapshot 형식으로 반환."""
    with conn.cursor() as cur:
        cur.execute("SELECT * FROM inventory WHERE 수집일 != ''")
        return {row["id"]: dict(row) for row in cur.fetchall()}


# ── 타창고(azy) 전용 함수 ─────────────────────────────────────

def upsert_azy_inventory(conn, rows: list[dict]):
    rows = [r for r in rows if not is_excluded(r)]
    if not rows:
        return
    cols = ["id","pk","상품명","브랜드","등급","ESTNO","재고","BL","창고",
            "유통기한","중량","평중","출고일","홀딩","상태","메모","수집일",
            "holdingTotal","holdingRecordId","이상","원본재고","stock_version"]
    placeholders = ", ".join(["%s"] * len(cols))
    col_names    = ", ".join([f"`{c}`" for c in cols])
    update_part  = ", ".join([f"`{c}`=VALUES(`{c}`)" for c in cols if c != "id"])
    sql = (f"INSERT INTO azy_inventory ({col_names}) VALUES ({placeholders}) "
           f"ON DUPLICATE KEY UPDATE {update_part}")
    with conn.cursor() as cur:
        data = [[_val(c, sync_field_fill(sync_brand_split(sync_grade_clear(sync_name_rename(sync_estno_prefix(sync_freeze(row))))))) for c in cols] for row in rows]
        cur.executemany(sql, data)


def delete_azy_inventory(conn, ids: list[str]):
    if not ids:
        return
    placeholders = ", ".join(["%s"] * len(ids))
    with conn.cursor() as cur:
        cur.execute(f"DELETE FROM azy_inventory WHERE id IN ({placeholders})", ids)


def purge_zero_inventory(conn) -> dict:
    """재고·예약·가용이 모두 0인 재고 행 삭제(2026-11-27 사용자 요청, 평일 20:00).

    이런 행은 크롤에서 사라졌지만 출고 이력(outbound, 완료/취소 포함)이 pk로
    가리키고 있어서 파이프라인이 일부러 재고 0으로 남겨둔 것이다
    (mysql_updater / scheduler의 stale 보호). 타창고매출현황 과거 이력이 상품명을
    이 행에서 가져오므로, 지우기 전에 outbound 행 자체의 상품명/브랜드/창고를
    채워 둔다. ACTIVE 예약·ACTIVE 출고·미처리 창고이동이 걸린 행은 건드리지 않는다.
    파이프라인은 DB 기준으로 비교하므로 지운 행은 원본에 다시 나타날 때만 신규로 생긴다."""
    result = {}
    for inv, hr in (("inventory", "holding_records"), ("azy_inventory", "azy_holding_records")):
        with conn.cursor() as cur:
            cur.execute(
                f"SELECT id FROM {inv} i WHERE COALESCE(i.재고, 0) = 0 "
                f"AND NOT EXISTS (SELECT 1 FROM {hr} h WHERE h.pk = i.id AND h.status = 'ACTIVE') "
                "AND NOT EXISTS (SELECT 1 FROM outbound o WHERE o.pk = i.id AND o.status = 'ACTIVE') "
                # warehouse_moves만 콜레이션이 달라(unicode_ci vs 0900_ai_ci) 맞춰서 비교
                "AND NOT EXISTS (SELECT 1 FROM warehouse_moves m "
                "                WHERE m.pk COLLATE utf8mb4_unicode_ci = i.id COLLATE utf8mb4_unicode_ci "
                "                AND COALESCE(m.처리, 0) = 0 AND COALESCE(m.취소, 0) = 0)"
            )
            ids = [r["id"] for r in cur.fetchall()]
            if ids:
                ph = ", ".join(["%s"] * len(ids))
                cur.execute(
                    f"UPDATE outbound o JOIN {inv} i ON o.pk = i.id SET "
                    "o.상품명 = COALESCE(NULLIF(o.상품명, ''), i.상품명), "
                    "o.브랜드 = COALESCE(NULLIF(o.브랜드, ''), i.브랜드), "
                    "o.창고 = COALESCE(NULLIF(o.창고, ''), i.창고) "
                    f"WHERE i.id IN ({ph})",
                    ids,
                )
                cur.execute(f"DELETE FROM {inv} WHERE id IN ({ph})", ids)
        result[inv] = ids
    return result


def snapshot_daily(conn):
    """하루 마감 시점(평일 17:10)의 inventory/azy_inventory를 yesterday_* 테이블로
    통째로 복사(교체) — 업데이트 탭이 다음날 "어제 대비 뭐가 바뀌었나"를 비교하는 기준.
    inventory/azy_inventory 원본은 절대 건드리지 않는다(홀딩/동결/마스터필드 보존 상태가
    거기 계속 살아있어야 함).

    주의: SELECT *라서 inventory/azy_inventory에 컬럼을 추가하면 yesterday_*에도 반드시
    같이 추가해야 함 — 안 그러면 "Column count doesn't match"로 매일 조용히 실패하고
    (예외는 run_daily_snapshot()이 로그만 남기고 삼킴) yesterday_* 테이블이 텅 비어서
    업데이트 탭이 전 품목을 "신규"로 오판정한다(2026-08-06, stock_version 추가 때 이
    테이블들을 빠뜨려서 실제로 겪은 사고)."""
    with conn.cursor() as cur:
        cur.execute("TRUNCATE TABLE yesterday_inventory")
        cur.execute("INSERT INTO yesterday_inventory SELECT * FROM inventory")
        cur.execute("TRUNCATE TABLE yesterday_azy_inventory")
        cur.execute("INSERT INTO yesterday_azy_inventory SELECT * FROM azy_inventory")


def snapshot_holding_history(conn):
    """하루 마감 시점의 ACTIVE 예약(홀딩) 수량을 past_holding_records에 하루치 행으로
    누적 기록(2026-08-31, 사용자 요청) — yesterday_*와 달리 매일 TRUNCATE하지 않고
    계속 쌓아서, 예약현황의 "어제예약" 열이 마지막 마감 이후 수량이 얼마나 바뀌었는지
    보여주는 데 쓴다."""
    from datetime import datetime
    from zoneinfo import ZoneInfo
    today = datetime.now(ZoneInfo("Asia/Seoul")).strftime("%Y-%m-%d")
    cols = "(snapshot_date, source_table, holding_id, pk, 담당자, 상품명, 브랜드, 등급, BL, 창고, 거래처, 수량, 홀딩일자, status)"
    with conn.cursor() as cur:
        # 재실행돼도 같은 날짜가 중복 쌓이지 않게 오늘치를 먼저 지움
        cur.execute("DELETE FROM past_holding_records WHERE snapshot_date = %s", (today,))
        cur.execute(
            f"INSERT INTO past_holding_records {cols} "
            "SELECT %s, 'holding_records', h.id, h.pk, h.홀딩, i.상품명, i.브랜드, i.등급, h.BL, i.창고, "
            "h.메모, h.수량, h.홀딩일자, h.status "
            "FROM holding_records h JOIN inventory i ON i.id = h.pk WHERE h.status = 'ACTIVE'",
            (today,),
        )
        cur.execute(
            f"INSERT INTO past_holding_records {cols} "
            "SELECT %s, 'azy_holding_records', h.id, h.pk, h.홀딩, i.상품명, i.브랜드, i.등급, h.BL, i.창고, "
            "h.메모, h.수량, h.홀딩일자, h.status "
            "FROM azy_holding_records h JOIN azy_inventory i ON i.id = h.pk WHERE h.status = 'ACTIVE'",
            (today,),
        )


def get_yesterday_holding_qty(conn) -> dict:
    """holding_id → 마지막 마감(오늘 이전 가장 최근 snapshot_date) 시점 수량.
    "어제예약" 열이 이 값과 현재 수량을 비교해서 마지막 수정 전 몇 개였는지 보여준다."""
    with conn.cursor() as cur:
        cur.execute("SELECT MAX(snapshot_date) AS d FROM past_holding_records WHERE snapshot_date < CURDATE()")
        last_date = (cur.fetchone() or {}).get("d")
        if not last_date:
            return {}
        cur.execute(
            "SELECT holding_id, 수량 FROM past_holding_records WHERE snapshot_date = %s",
            (last_date,),
        )
        return {row["holding_id"]: row["수량"] for row in cur.fetchall()}


def get_warehouse_login(conn, warehouse: str) -> dict | None:
    """crawling_handmade.py 셀레니움 창고(에이스/견우오아시스/유상/고려/미빙냉장)
    로그인 정보 조회 — 소스코드에 하드코딩하지 않고 DB(warehouse_login)에서 가져온다
    (2026-08-31, 사용자 요청 — 이 계정들이 git에 그대로 커밋돼 있던 문제 발견).
    없으면 None(호출부가 "로그인 정보 없음"으로 처리)."""
    with conn.cursor() as cur:
        cur.execute("SELECT 아이디, 비밀번호, base_url FROM warehouse_login WHERE 창고 = %s", (warehouse,))
        return cur.fetchone()


def sync_moving_inventory(conn, rows: list[dict]):
    """이고(창고이동) 취합 시트 → moving_inventory 통째로 교체.
    이 테이블은 '오늘'(+ 익일 미리보기) 상태만 보여주는 용도라 매 사이클 전체
    삭제 후 다시 채운다. 비고는 "이고"(오늘, 실제 차감 대상) 또는 "익일 이고"
    (내일 탭 미리보기, sync만 되고 apply_moving_deductions는 절대 안 거침)."""
    cols = ["id", "상품명", "브랜드", "등급", "ESTNO", "재고", "BL", "이력번호", "출고창고", "이동창고", "비고"]
    with conn.cursor() as cur:
        cur.execute("DELETE FROM moving_inventory")
        if rows:
            placeholders = ", ".join(["%s"] * len(cols))
            col_names    = ", ".join([f"`{c}`" for c in cols])
            sql = f"INSERT INTO moving_inventory ({col_names}) VALUES ({placeholders})"
            data = [[row.get(c, "") for c in cols] for row in rows]
            cur.executemany(sql, data)


def _table_for_warehouse(warehouse: str) -> str:
    # JNS(제니스) 하위창고는 전부 "곤" 접두 — inventory 테이블, 그 외 타창고는 azy_inventory
    return "inventory" if str(warehouse or "").startswith("곤") else "azy_inventory"


def apply_moving_deductions(conn, moving_rows: list[dict], deduct_targets=("inventory", "azy_inventory"),
                             deduct_warehouses=None) -> list[dict]:
    """moving_inventory 행을 상품명/브랜드/등급/ESTNO/BL 기준으로 처리한다.

    1) 이동창고(도착지) 쪽 재고가 "어제 마감 대비" 이고 수량만큼 늘어나 있으면
       "입고 완료"로 보고 이 행을 결과에서 제외한다 (호출부가 moving_inventory에서
       빼는 데 씀 — 이고분 취합 시트 체크박스가 안 풀려도 우리 쪽 표시에선 사라짐).
       절대 수량만 보면(예: 도착지에 같은 상품/BL이 이동 전부터 이미 이고 수량만큼
       있던 경우) 이동이 시작되기도 전에 "입고 완료"로 오판정한다 — 그래서 어제
       마감 스냅샷(yesterday_inventory/yesterday_azy_inventory)을 기준선으로 두고
       "지금 - 어제" 증가분만 비교한다(2026-07-31, 실사용 중 오판정 사례로 발견).
       입고 감지는 항상 양쪽 테이블 다 본다 (어느 쪽으로 입고되든 감지해야 함).
    2) 아직 미입고인 나머지 행은 출고창고(곤 접두 → inventory, 그 외 → azy_inventory)의
       매칭 재고에서 이고 수량만큼 뺀다 — 홀딩과 동일하게 매 사이클 다시 계산되는
       방식이라 별도 이력 테이블 없이 여기서 매번 다시 적용한다.

       inventory(JNS)와 azy_inventory는 서로 다른 독립 스케줄(run_jns_pipeline/
       run_pipeline)에서 각자 크롤 원본으로 재고를 통째로 덮어쓴다. 두 잡이 매번
       양쪽 다 차감해버리면, 자기 테이블이 아직 안 갱신된 사이클에 남의 차감을
       또 빼서 이중 차감되거나, 반대로 상대 잡이 방금 원본으로 덮어써서 차감이
       지워진 채로 남는다. deduct_targets로 "이번 호출에서 내가 방금 원본을
       갱신한 테이블"만 차감하도록 호출부(run_pipeline/run_jns_pipeline)가 범위를
       좁힌다.

       azy_inventory는 이 문제가 테이블 단위보다 더 세분화된다 — 에이스(에이스기흥/
       처인/용인)는 run_ace_pipeline이 1시간에 한 번만 원본을 갱신하는데, 일반
       run_pipeline은 azy_inventory 전체를 대상으로 1분마다 이 함수를 부른다. 그러면
       에이스 창고 행은 원본이 그대로인 1시간 동안 1분마다 계속 차감을 반복 적용해
       버려서 재고가 순식간에 0까지 떨어진다(2026-08-03, 실사용 중 발견). deduct_warehouses
       로 "이번 호출에서 내가 방금 원본을 갱신한 창고"만 차감하도록 추가로 좁힌다
       (None이면 deduct_targets 범위 내 전체 창고 — 기존 동작 그대로).

    반환값: 아직 미입고라 moving_inventory에 그대로 남겨야 하는 행 목록.
    """
    def _row_where(row, warehouse):
        """BL을 미리 알 수 없는 "출고분" 이고 항목은 row["이력번호"](수정사항 열, 뒤
        4자리)가 채워져 있다 — 이 경우 BL 대신 상품명/브랜드/등급/ESTNO+창고에 더해
        id에 그 이력번호가 포함되는지로 매칭한다(2026-08-04, 사용자 설명으로 도입).
        평소(BL 있음)엔 기존처럼 BL로 매칭."""
        base_cols = ("상품명", "브랜드", "등급", "ESTNO")
        where = " AND ".join(f"{c}=%s" for c in base_cols) + " AND 창고=%s"
        params = tuple(row[c] for c in base_cols) + (warehouse,)
        if row.get("이력번호"):
            where += " AND id LIKE %s"
            params += (f"%_{row['이력번호']}_%",)
        else:
            where += " AND BL=%s"
            params += (row["BL"],)
        return where, params

    def _matched_qty(cur, table, row, warehouse):
        where, params = _row_where(row, warehouse)
        cur.execute(f"SELECT COALESCE(SUM(재고), 0) AS qty FROM {table} WHERE {where}", params)
        return int(cur.fetchone()["qty"] or 0)

    def _new_lot_arrived(cur, table, yesterday_table, row, warehouse):
        """어제는 없었는데 오늘 새로 생긴 로트(유통기한까지 포함된 id)가 이고 수량
        이상이면 그 자체로 입고 완료로 본다. 합계 기준 비교(arrived_qty)만 쓰면,
        같은 BL을 쓰는 다른 무관한 로트가 이 이고와 별개로 같은 시기에 줄어들 때
        그 감소분이 실제 입고분을 상쇄해서 놓치는 경우가 있다(2026-08-04, 실사용
        중 발견 — 삼겹양지/EXCEL/UN/86E: 83개 새 로트가 정확히 도착했는데 기존
        다른 로트가 3개 줄어서 순증가가 80으로 계산돼 미입고로 오판정)."""
        where, params = _row_where(row, warehouse)
        cur.execute(f"SELECT id, 재고 FROM {table} WHERE {where}", params)
        now_rows = cur.fetchall()
        cur.execute(f"SELECT id FROM {yesterday_table} WHERE {where}", params)
        yesterday_ids = {r["id"] for r in cur.fetchall()}
        return any(r["id"] not in yesterday_ids and (r["재고"] or 0) >= row["재고"] for r in now_rows)

    _YESTERDAY_TABLE = {"inventory": "yesterday_inventory", "azy_inventory": "yesterday_azy_inventory"}

    remaining = []
    with conn.cursor() as cur:
        for row in moving_rows:
            dest_table = _table_for_warehouse(row["이동창고"])
            arrived_qty  = _matched_qty(cur, dest_table, row, row["이동창고"])
            baseline_qty = _matched_qty(cur, _YESTERDAY_TABLE[dest_table], row, row["이동창고"])
            if arrived_qty >= baseline_qty + row["재고"]:
                continue  # 어제보다 이고 수량만큼 늘었음 — 입고 완료, 더 이상 표시 안 함
            if _new_lot_arrived(cur, dest_table, _YESTERDAY_TABLE[dest_table], row, row["이동창고"]):
                continue  # 어제 없던 새 로트가 이고 수량 이상으로 생김 — 입고 완료
            remaining.append(row)

        # 2026-08-31(사용자 요청): 출고창고 재고 차감 기능을 껐다. 이고 시트에 올라온
        # 수량이 이미 예약(홀딩)으로 잡혀있는 경우 재고와 예약 양쪽에서 이중으로 빠져
        # 가용재고가 음수로 어긋나는 사고가 있었음 — 이제 미입고 표시(remaining)만
        # 계속하고 출고창고 재고는 건드리지 않는다.

    return remaining


# 이고 자동예약 담당자: 2026-12-07 김혜미 → 로봇2 → 2026-12-09 배차자별 계정(일반배차·새벽배차·오후배차)
# 자동예약 담당자 전체(옛 로봇2 예약도 계속 자동 건으로 취급) — SQL IN 절용
_AUTO_MANAGERS_SQL = "('일반배차','새벽배차','오후배차','로봇2')"


def auto_moving_manager(row: dict) -> str:
    """배차자별 자동예약 담당자(2026-12-09): 1616 → 오후배차, 새벽 → 새벽배차, 그 외 → 일반배차."""
    d = str(row.get("배차자") or "")
    return "오후배차" if d == "1616" else "새벽배차" if d == "새벽" else "일반배차"


def moving_row_key(row: dict) -> str:
    """이고 행 → 자동예약 중복 방지 키. 시트 행 번호는 행 삽입 시 밀려서 못 쓰고
    내용(탭 날짜+상품/BL/창고/수량/매출처)으로 만든다. uid 칸(varchar 50)에 저장."""
    import hashlib
    raw = "|".join(str(row.get(k, "")) for k in
                   ("_tab_date", "상품명", "BL", "ESTNO", "등급", "출고창고", "이동창고", "재고", "매출처"))
    return "moving:" + hashlib.md5(raw.encode("utf-8")).hexdigest()[:16]




def majang_kind(row: dict) -> str:
    """곤지암(곤*) → 마장 이고 중 배차자 새벽 = "새벽마장", 1616 = "오후마장"(2026-12-08 사용자 규칙). 아니면 ""."""
    if str(row.get("이동창고") or "").replace(" ", "") != "마장" or not str(row.get("출고창고") or "").startswith("곤"):
        return ""
    return {"새벽": "새벽마장", "1616": "오후마장"}.get(str(row.get("배차자") or "").replace(" ", ""), "")


def moving_client_label(row: dict) -> str:
    """자동예약 거래처·재고장 비고 — "이고일자 매출처"(예: 12/8 소리소, "전량" 뺌). 미트박스·싱싱배송은
    "이고일자 이동창고"(예: 12/8 미트박스)."""
    try:
        _, mo, da = str(row.get("_tab_date", "")).split("-")
        date = f"{int(mo)}/{int(da)}"
    except ValueError:
        date = ""
    # 직배만 매출처, 나머지는 이동창고 이름(곤지암은 "곤지암 이고") — 2026-12-08 사용자 규칙표
    dest = str(row.get("이동창고") or "").replace(" ", "")
    kind = majang_kind(row)
    if kind:
        return f"{date} {kind}".strip()
    if dest == "직배":
        name = re.sub(r"^전량\s*", "", str(row.get("매출처") or "").strip()) or dest
    else:
        name = "곤지암 이고" if dest == "곤지암" else dest
    return f"{date} {name}".strip()


def complete_shipped_moving_reservations(rows: list[dict], cancel: bool = False) -> int:
    """당일 탭 이고 행 중 출고증이 채워진(=출고 내려간, row["_shipped"]) 행의 자동예약
    (uid=moving_row_key)을 완료 처리(2026-12-07). 내일 탭 행은 _shipped가 항상 False라
    안 건드린다. 자동예약이 아닌 다른 담당자 예약은 손대지 않는다.
    cancel=True면 시트에서 취소된 행(row["_cancelled"])의 자동예약을 취소 처리(2026-12-08)."""
    done = 0
    flag, label = ("_cancelled", "이고 취소") if cancel else ("_shipped", "이고 출고완료")
    for row in rows:
        if not row.get(flag):
            continue
        key = moving_row_key(row)
        try:
            with get_conn() as conn:
                with conn.cursor() as cur:
                    ids = []
                    for t in ("holding_records", "azy_holding_records"):
                        cur.execute(f"SELECT id FROM {t} WHERE uid=%s AND status='ACTIVE'", (key,))
                        ids += [r["id"] for r in cur.fetchall()]
                    # 예약 후 시트 행이 고쳐지면(매출처·이동창고 등) 키가 달라져 못 찾는다(2026-12-08 실제 6건).
                    # 그땐 같은 재고 행(BL+창고+EST+등급+상품명)·같은 수량·같은 출고일의 로봇2 예약으로 찾는다.
                    # BL+창고만 보면 같은 BL 다른 상품 예약을 잘못 취소한다(2026-12-11 알목심 행이 늑간 예약 취소).
                    if not ids and row.get("BL"):
                        inv = _table_for_warehouse(row.get("출고창고", ""))
                        hr = "holding_records" if inv == "inventory" else "azy_holding_records"
                        m = _match_moving_inventory(cur, inv, row)
                        if len(m) == 1:
                            cur.execute(
                                f"SELECT id FROM {hr} WHERE 홀딩 IN {_AUTO_MANAGERS_SQL} AND status='ACTIVE' "
                                f"AND 출고일=%s AND 수량=%s AND pk IN (%s, %s) LIMIT 1",
                                (row.get("_tab_date", ""), int(row.get("재고") or 0), m[0]["pk"], m[0]["id"]),
                            )
                            ids += [r["id"] for r in cur.fetchall()]
                # 로봇2 예약이 없으면(기존 예약이 있어 안 걸었던 행) 출고증이 내려온 순간 그 기존 예약을
                # 취소하고 연결된 창고이동도 취소 표시(2026-12-08 사용자 규칙 — 수기로 하던 일).
                # 취소한 예약 uid에 행 키를 남겨 다음 사이클에 같은 수량 다른 예약까지 또 취소하지 않게 한다.
                if not ids and not cancel:
                    with conn.cursor() as cur:
                        cur.execute("SELECT 1 FROM holding_records WHERE uid IN (%s,%s) UNION ALL "
                                    "SELECT 1 FROM azy_holding_records WHERE uid IN (%s,%s) LIMIT 1",
                                    (key, "s" + key, key, "s" + key))
                        done_before = cur.fetchone()
                    if not done_before:
                        done += _cancel_existing_for_shipped(conn, row, key)
                for rec_id in ids:
                    # 출고증 내려오면 로봇2 예약은 취소(2026-12-08 사용자 규칙 — 출고는 출고증 쪽에서 잡힘)
                    if cancel_reservation(conn, rec_id):
                        # 출고증·시트취소로 취소한 예약은 uid 앞에 s/c를 붙여 둔다 — 출고증을 지우거나 시트 취소를
                        # 풀면 auto_reserve_moving_rows가 "이미 건 행"으로 안 보고 다시 예약한다(2026-12-08 사용자 지적).
                        # 사람이 예약현황에서 직접 취소한 건 uid가 그대로라 계속 안 되살아난다.
                        with conn.cursor() as cur:
                            for t in ("holding_records", "azy_holding_records"):
                                cur.execute(f"UPDATE {t} SET uid=%s WHERE id=%s", (("c" if cancel else "s") + key, rec_id))
                        done += 1
                        log.info(f"  [{label}] {row.get('BL')} {row.get('출고창고')} {row.get('재고')}박스 — 자동예약 취소 처리")
        except Exception as e:
            log.warning(f"  [{label}] 실패: {row.get('BL')} — {e}")
    return done


def _match_moving_inventory(cur, table: str, row: dict, cols: str = "pk, id") -> list[dict]:
    """이고 행 → 재고 행(BL+창고+EST+등급). 시트 출고창고가 줄임말이면(효성 → 효성냉장, 2026-12-08 테스트에서
    발견) 그 이름으로 시작하는 창고로 한 번 더 찾는다. ponytail: 접두어 매칭 — 줄임말이 접두어가 아니면 별칭표 필요."""
    args = (row.get("BL", "").strip(), row.get("출고창고", ""), row.get("ESTNO", ""), row.get("등급", ""))
    q = f"SELECT {cols} FROM {table} WHERE BL=%s AND 창고 {{}} AND ESTNO=%s AND 등급=%s AND 수집일 != ''"
    cur.execute(q.format("= %s"), args)
    found = cur.fetchall()
    cond = "= %s"
    if not found and args[1]:
        cond = "LIKE CONCAT(%s, '%%')"
        cur.execute(q.format(cond), args)
        found = cur.fetchall()
    # 같은 BL·EST·등급에 상품이 여럿이면(사태(앞)/사태(뒤), 2026-12-08) 상품명(띄어쓰기 무시)으로 한 번 더 좁힌다
    name = re.sub(r"\s+", "", str(row.get("상품명") or ""))
    if len(found) > 1 and name:
        cur.execute(q.format(cond) + " AND REPLACE(상품명, ' ', '')=%s", (*args, name))
        found = cur.fetchall() or found
    return found


def _client_key(text) -> str:
    """거래처 비교용 — "전량"·단가(원)·kg·공백을 뺀다. 예약 메모 "금쪽삼겹(고대) 11000원" ↔ 시트 "전량 금쪽삼겹(고대)"."""
    t = re.sub(r"^전량\s*", "", str(text or "").strip())
    t = re.sub(r"\d[\d,]*\s*원|\d+(?:\.\d+)?\s*kg", "", t)
    return re.sub(r"\s+", "", t)


def _resv_party_key(row: dict) -> str:
    """기존 예약을 찾을 거래처(2026-12-09 사용자 규칙) — 시트 "예약 거래처"가 있으면 그것(매출처가 비었거나
    A로 잡은 예약을 B 거래처가 일부 쓰는 경우), 없으면 매출처. 둘 다 비었고 이동창고가 배민·미트박스·싱싱배송이면
    그 이름(예약 메모 "배민" 등, 2026-12-09)."""
    dest = str(row.get("이동창고") or "").replace(" ", "")
    return _client_key(row.get("예약거래처") or row.get("매출처")
                       or (dest if dest in ("배민", "미트박스", "싱싱배송") else ""))


def _same_client(memo, party_key: str) -> bool:
    """같은 재고 안에서 거래처 비교 — 한쪽이 다른 쪽을 포함하면 같은 거래처("설반" ↔ "설반에프", 2026-12-09)."""
    k = _client_key(memo)
    return bool(k) and (k in party_key or party_key in k)


def _find_existing_reservation(cur, row: dict):
    """이고 행의 "기존 예약"(2026-12-08 사용자 결정 B) — 같은 재고(BL+출고창고+EST+등급 1건)에
    거래처(시트 매출처)가 같고 수량이 이고 수량 이상인 로봇2 외 ACTIVE 예약/출고. 여러 건이면
    출고일이 이고 날짜에 가장 가까운 것. 매출처가 비어 있으면 기존 예약 없음으로 본다.
    반환: dict(id, 홀딩, 메모, 수량, table) 또는 None."""
    bl = str(row.get("BL") or "").strip()
    qty = int(row.get("재고") or 0)
    party = _resv_party_key(row)
    if not bl or qty <= 0 or not party:
        return None
    inv = _table_for_warehouse(row.get("출고창고", ""))
    m = _match_moving_inventory(cur, inv, row)
    if len(m) != 1:
        return None
    pk = m[0]["pk"] or m[0]["id"]
    hr = "holding_records" if inv == "inventory" else "azy_holding_records"
    found = []
    for t in (hr, "outbound"):
        cur.execute(f"SELECT id, 홀딩, 메모, 수량, 출고일 FROM {t} WHERE pk=%s AND status='ACTIVE' "
                    f"AND GREATEST(수량, COALESCE(원수량,0)) >= %s AND 홀딩 NOT IN {_AUTO_MANAGERS_SQL}",
                    (pk, qty))
        found += [dict(r, table=t) for r in cur.fetchall() if _same_client(r["메모"], party)]
    if not found:
        return None
    from datetime import datetime
    tab = str(row.get("_tab_date", ""))
    def gap(r):
        try:
            return abs((datetime.strptime(str(r["출고일"]), "%Y-%m-%d") - datetime.strptime(tab, "%Y-%m-%d")).days)
        except ValueError:
            return 9999
    return min(found, key=gap)


def _cancel_existing_for_shipped(conn, row: dict, key: str) -> int:
    """출고증 내려온 이고 행의 기존 예약(_find_existing_reservation)에서 이고 수량만큼 취소(2026-12-08).
    수량이 같으면 예약 전체 취소 + 연결된 창고이동 취소 표시, 크면 이고 수량만 떼어 CANCEL 행으로
    남기고 원래 예약은 줄인다(10개 중 5개 이고 → 5개 남음). 취소된 행 uid에 행 키를 남겨 재처리 방지.
    예약 현황의 출고(outbound) 건은 손대지 않는다."""
    import uuid
    qty = int(row.get("재고") or 0)
    with conn.cursor() as cur:
        rec = _find_existing_reservation(cur, row)
    if not rec or rec["table"] == "outbound":
        return 0
    hr = rec["table"]
    if int(rec["수량"] or 0) <= qty:
        with conn.cursor() as cur:
            cur.execute("SELECT id FROM warehouse_moves WHERE 예약id COLLATE utf8mb4_unicode_ci = %s "
                        "AND COALESCE(취소,0)=0", (rec["id"],))
            moves = [r["id"] for r in cur.fetchall()]
        for mid in moves:
            update_warehouse_move(conn, mid, {"취소": 1})  # 연결 예약도 여기서 같이 취소됨
        cancel_reservation(conn, rec["id"])
        with conn.cursor() as cur:
            cur.execute(f"UPDATE {hr} SET uid=%s WHERE id=%s", (key, rec["id"]))
        note = "전체 취소" + (f", 창고이동 {len(moves)}건 취소" if moves else "")
    else:
        with conn.cursor() as cur:
            cur.execute(f"SELECT * FROM {hr} WHERE id=%s AND status='ACTIVE' FOR UPDATE", (rec["id"],))
            src = cur.fetchone()
            if not src:
                return 0
            part = dict(src, id=uuid.uuid4().hex, 수량=qty, uid=key, status="CANCEL")
            if part.get("원수량") is not None:
                part["원수량"] = qty
            cols = [c for c in src.keys()]
            cur.execute(f"INSERT INTO {hr} ({', '.join(f'`{c}`' for c in cols)}) VALUES ({', '.join(['%s'] * len(cols))})",
                        [part.get(c) for c in cols])
            cur.execute(f"UPDATE {hr} SET 수량=수량-%s, 원수량=IF(원수량 IS NULL, NULL, 원수량-%s) WHERE id=%s",
                        (qty, qty, rec["id"]))
        note = f"{qty}박스만 취소(남은 {int(rec['수량']) - qty})"
    log.info(f"  [이고 출고완료] {row.get('BL')} {row.get('출고창고')} {qty}박스 — 기존 예약({rec['홀딩']} {rec['메모']}) {note}")
    return 1


def auto_reserve_moving_rows(rows: list[dict]) -> int:
    """창고 취합 이고 행(오늘+내일 탭) 중 재고장과 매칭되는 건을 배차자별 담당자(auto_moving_manager) 앞으로 자동 예약
    (2026-12-07 사용자 요청). 거래처=시트 매출처, 출고일=탭 날짜.

    - 매칭: BL+출고창고+ESTNO+등급이 같은 재고 행이 정확히 1건일 때만. 애매하면 건너뜀.
    - 한 행당 한 번만: uid에 moving_row_key를 넣고, 같은 키가 예약/출고 어디든(취소
      포함) 있으면 다시 안 건다 — 사람이 취소한 건이 매 사이클 되살아나지 않게.
    - 이고 차감은 2026-08-31부터 꺼져 있어(apply_moving_deductions) 가용재고에서
      이중으로 빠지지 않는다.
    - 행마다 별도 트랜잭션 — 한 건 실패가 다른 건을 되돌리지 않게."""
    made = 0
    for row in rows:
        bl = str(row.get("BL") or "").strip()
        qty = int(row.get("재고") or 0)
        if not bl or qty <= 0 or row.get("이력번호"):
            continue  # BL 없는 "출고분" 행 등은 매칭 불가
        key = moving_row_key(row)
        try:
            with get_conn() as conn:
                with conn.cursor() as cur:
                    for t in ("holding_records", "azy_holding_records", "outbound"):
                        cur.execute(f"SELECT 1 FROM {t} WHERE uid=%s LIMIT 1", (key,))
                        if cur.fetchone():
                            break
                    else:
                        t = None
                    if t:
                        continue  # 이미 걸었던 행
                    table = _table_for_warehouse(row["출고창고"])
                    inv = _match_moving_inventory(
                        cur, table, row,
                        "id AS 재고id, 상품명, 브랜드, 등급, ESTNO, BL, 창고, COALESCE(상태,'') AS 상태, "
                        "COALESCE(유통기한,'') AS 유통기한, COALESCE(평중,0) AS 평중")
                    if len(inv) != 1:
                        log.info(f"  [이고 자동예약] 매칭 {len(inv)}건 — 건너뜀: {bl} {row['출고창고']} {qty}박스")
                        continue
                    # 같은 재고·같은 거래처에 이고 수량 이상 예약이 이미 있으면 이중으로 안 건다(2026-12-08 사용자 결정 B).
                    existing = _find_existing_reservation(cur, row)
                    if existing:
                        log.info(f"  [이고 자동예약] 기존 예약({existing['홀딩']}) 있음 — 건너뜀: {bl} {row['출고창고']} {qty}박스")
                        continue
                product = dict(inv[0], 수량=qty, 거래처=moving_client_label(row),
                               담당자=auto_moving_manager(row), 출고일=row.get("_tab_date", ""))
                rec = create_reservation(conn, product)
                with conn.cursor() as cur:
                    cur.execute(f"UPDATE {rec['table']} SET uid=%s WHERE id=%s", (key, rec["id"]))
                made += 1
                log.info(f"  [이고 자동예약] {bl} {row['출고창고']} {qty}박스 → {product['거래처']} ({product['출고일']})")
        except ValueError as e:
            log.info(f"  [이고 자동예약] 건너뜀: {bl} {row['출고창고']} {qty}박스 — {e}")
        except Exception as e:
            log.warning(f"  [이고 자동예약] 실패: {bl} {row['출고창고']} — {e}")
    return made


def restore_unshipped_existing(rows: list[dict]) -> int:
    """출고증을 지운 당일 이고 행 → _cancel_existing_for_shipped가 취소·차감한 기존 예약을 되돌린다(2026-12-08 사용자 요청).
    취소 기록은 uid=행키·로봇2 외·CANCEL로 찾는다.
    - 연결된 창고이동이 취소돼 있으면 그 이동의 취소를 풀어 예약을 살린다(분리 이동이면 형제에서 다시 떼어냄).
    - 같은 담당자·거래처의 ACTIVE 예약이 있으면(10개 중 5개만 뗀 경우) 수량을 거기에 더해 합친다.
    - 없으면 그 예약을 다시 ACTIVE로.
    되돌린 기록은 uid 앞에 r을 붙여 재처리 방지 — 다시 출고증이 오면 또 취소된다."""
    done = 0
    for row in rows:
        if row.get("_shipped") or row.get("_cancelled") or row.get("_processed"):
            continue
        key = moving_row_key(row)
        try:
            with get_conn() as conn:
                for hr in ("holding_records", "azy_holding_records"):
                    with conn.cursor() as cur:
                        cur.execute(f"SELECT * FROM {hr} WHERE uid=%s AND status='CANCEL' "
                                    f"AND 홀딩 NOT IN {_AUTO_MANAGERS_SQL}", (key,))
                        recs = cur.fetchall()
                    for rec in recs:
                        with conn.cursor() as cur:
                            cur.execute("SELECT id FROM warehouse_moves WHERE 예약id COLLATE utf8mb4_unicode_ci = %s "
                                        "AND COALESCE(취소,0)=1", (rec["id"],))
                            moves = [r["id"] for r in cur.fetchall()]
                        how = ""
                        if moves:
                            for mid in moves:
                                update_warehouse_move(conn, mid, {"취소": 0})
                            how = f"창고이동 {len(moves)}건 취소 해제"
                        else:
                            with conn.cursor() as cur:
                                cur.execute(f"SELECT id FROM {hr} WHERE pk=%s AND 홀딩=%s AND COALESCE(메모,'')=%s "
                                            f"AND status='ACTIVE' AND id != %s ORDER BY 홀딩일자 LIMIT 1",
                                            (rec["pk"], rec["홀딩"], rec["메모"] or "", rec["id"]))
                                sib = cur.fetchone()
                                if sib:
                                    cur.execute(f"UPDATE {hr} SET 수량=수량+%s WHERE id=%s", (int(rec["수량"] or 0), sib["id"]))
                                    how = f"{rec['수량']}박스 되돌림(합침)"
                                else:
                                    cur.execute(f"UPDATE {hr} SET status='ACTIVE', released_at='' WHERE id=%s", (rec["id"],))
                                    how = "예약 다시 살림"
                        with conn.cursor() as cur:
                            cur.execute(f"UPDATE {hr} SET uid=%s WHERE id=%s", ("r" + key, rec["id"]))
                        done += 1
                        log.info(f"  [이고 출고증 삭제] {row.get('BL')} {row.get('출고창고')} — 기존 예약({rec['홀딩']} {rec['메모']}) {how}")
        except Exception as e:
            log.warning(f"  [이고 출고증 삭제] 되돌리기 실패: {row.get('BL')} — {e}")
    return done


def cleanup_stale_moving_rows(rows: list[dict]) -> int:
    """시트에서 BL·창고·수량·매출처 등이 바뀌어 행 키가 달라졌을 때 옛 키로 남은 것 정리(2026-12-08 사용자 지적).
    - 로봇2 ACTIVE 예약(uid=moving:…) 중 출고일이 읽은 탭 날짜인데 지금 시트에 그 키가 없는 것 → 취소.
      uid 앞에 c를 붙여 두어, 시트를 원래대로 되돌리면 다시 예약된다.
    발주장 옛 줄은 add_moving_rows_to_order_sheet 끝에서 지운다(기존 줄 이어받기 다음이어야 해서).
    행이 0건인 탭 날짜는(시트 못 읽음 등) 아예 건드리지 않는다 — 시트 오류로 전부 취소되는 사고 방지."""
    keys: dict[str, set] = {}
    for r in rows:
        keys.setdefault(r.get("_tab_date", ""), set()).add(moving_row_key(r))
    done = 0
    with get_conn() as conn:
        for date, ks in keys.items():
            if not date or not ks:
                continue
            with conn.cursor() as cur:
                for t in ("holding_records", "azy_holding_records"):
                    cur.execute(f"SELECT id, uid, 수량, 메모 FROM {t} WHERE 홀딩 IN {_AUTO_MANAGERS_SQL} "
                                f"AND status='ACTIVE' AND 출고일=%s AND uid LIKE 'moving:%%'", (date,))
                    for r in cur.fetchall():
                        if r["uid"] in ks:
                            continue
                        if cancel_reservation(conn, r["id"]):
                            cur.execute(f"UPDATE {t} SET uid=%s WHERE id=%s", ("c" + r["uid"], r["id"]))
                            done += 1
                            log.info(f"  [이고 정리] 시트에서 바뀐 행의 옛 로봇2 예약 취소: {r['메모']} {r['수량']}박스")
    return done


def _qty_check_needed(cur, row: dict) -> bool:
    """발주장 "수량 확인 필요"(2026-12-08 사용자 규칙): 로봇2 예약도 기존 예약도 없는 이고 행 중
    같은 거래처 예약이 이고 수량보다 적거나, 가용재고가 이고 수량보다 적은 것. 재고 매칭이 안 되면 판단 안 함."""
    qty = int(row.get("재고") or 0)
    if not str(row.get("BL") or "").strip() or qty <= 0:
        return False
    inv = _table_for_warehouse(row.get("출고창고", ""))
    m = _match_moving_inventory(cur, inv, row, "pk, id, 재고")
    if len(m) != 1:
        return False
    key = moving_row_key(row)
    hr = "holding_records" if inv == "inventory" else "azy_holding_records"
    cur.execute(f"SELECT 1 FROM {hr} WHERE uid=%s AND status='ACTIVE' LIMIT 1", (key,))
    if cur.fetchone() or _find_existing_reservation(cur, row):
        return False
    pk = m[0]["pk"] or m[0]["id"]
    party = _resv_party_key(row)
    if party:
        cur.execute(f"SELECT 메모 FROM {hr} WHERE pk=%s AND status='ACTIVE' AND 홀딩 NOT IN {_AUTO_MANAGERS_SQL} AND 수량 < %s",
                    (pk, qty))
        if any(_same_client(r["메모"], party) for r in cur.fetchall()):
            return True
    held = ("SELECT COALESCE(SUM(CASE WHEN 수량내림=1 AND (출고일 > CURDATE() OR (출고일 = CURDATE() AND "
            "CURTIME() < '08:00:00')) THEN COALESCE(원수량,수량) ELSE 수량 END),0) AS t FROM {} WHERE pk=%s AND status='ACTIVE'")
    cur.execute(held.format(hr), (pk,))
    used = int(cur.fetchone()["t"] or 0)
    cur.execute(held.format("outbound"), (pk,))
    used += int(cur.fetchone()["t"] or 0)
    return int(m[0]["재고"] or 0) - used < qty


def _existing_reservation_note(cur, row: dict) -> str:
    """발주장 메모용 "기존예약 홀딩(거래처)" — 기존 예약 기준은 _find_existing_reservation과 같다."""
    e = _find_existing_reservation(cur, row)
    if not e:
        return ""
    client = re.sub(r"\s*\d[\d,]*\s*원|\s*\d+(?:\.\d+)?\s*kg", "", str(e["메모"] or "")).strip()
    return f"기존예약 {e['홀딩']}({client})"[:100] if client else f"기존예약 {e['홀딩']}"


# 발주장 자동 메모에서 시트 변경 표시(2026-12-10 사용자 요청) — (sales 칸, 메모 이름)
_ORDER_CHANGE_FIELDS = (("수량", "수량"), ("BL", "BL"), ("창고", "창고"), ("비고", "이동창고"),
                        ("브랜드", "브랜드"), ("등급", "등급"), ("ESTNO", "EST"))


def _is_auto_memo_token(t: str) -> bool:
    return t.startswith(("기존예약", "수량 확인 필요")) or t == "취소" or t.endswith(" 변경")


def add_moving_rows_to_order_sheet(rows: list[dict]) -> int:
    """창고 취합 이고 행(오늘+내일 탭) → 발주장(sales) 자동 추가(2026-12-08 사용자 요청).
    출고일=탭 날짜라 내일 탭 행은 내일 발주장에 뜬다. id=md5(moving_row_key)로 고정해
    한 번만 넣고 이후엔 거래처(시트 매출처)만 맞춤 — 직원이 고친 다른 칸은 덮지 않게.
    ponytail: 사용자가 지운 행은 같은 id로 다시 들어온다(삭제 기록 없음). 문제되면 삭제 시 id 기록."""
    import hashlib
    added = 0
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT COALESCE(MAX(정렬순서), -1) + 1 AS next FROM sales")
            order = cur.fetchone()["next"]
            # 출고창고가 마장·수탁출고인 이고는 발주장에 안 올린다(2026-12-08 사용자 요청). 이미 들어간 것도
            # 직원이 손대지 않았으면(전표·취소·단가·배송 비어 있음) 지운다.
            skip_wh = ("마장", "수탁출고")
            by_date: dict[str, list] = {}
            for row in rows:
                by_date.setdefault(row.get("_tab_date", ""), []).append(
                    hashlib.md5(moving_row_key(row).encode("utf-8")).hexdigest())
            changes: dict[str, list] = {}  # sid → ["수량 변경", ...]
            # 아래 정확 일치(found)로 이어받을 옛 줄 — 변경 이어받기 후보에서 뺀다(다른 행이 가로채지 않게)
            exact = {(r.get("_tab_date", ""), r.get("상품명", ""), r.get("BL", ""), int(r.get("재고") or 0),
                      r.get("출고창고", ""), str(r.get("이동창고") or "")[:50]) for r in rows}
            cur.execute(
                "DELETE FROM sales WHERE 자동=1 AND 창고 IN (%s,%s) "
                "AND 전표=0 AND 배송취소=0 AND COALESCE(단가,0)=0 AND COALESCE(배송,'')=''", skip_wh)
            for row in rows:
                if not str(row.get("이동창고") or "").strip():
                    continue  # 시트에 아직 입력 중인 행(이동창고 빈칸) — 다 채운 뒤 들어오게(2026-12-08 작업목심 중복)
                if str(row.get("출고창고") or "").replace(" ", "") in skip_wh:
                    continue
                # 거래처 = 예약 거래처와 같은 규칙에서 날짜만 뺀 것(직배=매출처, 나머지=이동창고)
                party = re.sub(r"^\d+/\d+\s*", "", moving_client_label(row))
                sid = hashlib.md5(moving_row_key(row).encode("utf-8")).hexdigest()
                client = (party or row.get("이동창고") or "")[:50]
                # 비고 = 이동창고 그대로(2026-12-08 "이고→" 접두어 뺌). 자동으로 넣은 행 구분은 자동=1 칸으로.
                note = str(row.get("이동창고") or "")[:50]
                slip = str(row.get("출고증") or "")[:20]  # 발주장 "순서" 칸 = 시트 출고증(2026-12-08, 화면 열 이름도 출고증)
                qty = int(row.get("재고") or 0)
                # 시트에서 매출처가 나중에 채워지거나 바뀌면 키가 달라져 같은 건이 두 줄 생기던 문제(2026-12-08) —
                # 날짜·품목·BL·수량·창고·이동창고가 같은 행이 이미 있으면 새로 안 넣고 거래처만 시트 값으로 맞춘다.
                # ponytail: 같은 품목·수량을 매출처만 달리해 두 건 보내면 한 줄로 합쳐짐. 생기면 매출처까지 비교.
                cur.execute(
                    "SELECT id, 거래처, 순서, 배차자 FROM sales WHERE 출고일=%s AND 상품명=%s AND BL=%s AND 수량=%s AND 창고=%s AND 비고=%s AND 자동=1 "
                    "ORDER BY id=%s DESC, 정렬순서 LIMIT 1",
                    (row.get("_tab_date", ""), row.get("상품명", ""), row.get("BL", ""), qty, row.get("출고창고", ""), note, sid),
                )
                found = cur.fetchone()
                old = None
                disp = auto_moving_manager(row)  # 발주장 배차자 필터(2026-12-09)
                if found:
                    if found["배차자"] != disp:
                        cur.execute("UPDATE sales SET 배차자=%s WHERE id=%s", (disp, found["id"]))
                    if found["id"] != sid:  # id를 지금 시트 키로 옮겨 둔다 — 다음 사이클에 다시 안 들어오게
                        cur.execute("UPDATE sales SET id=%s WHERE id=%s", (sid, found["id"]))
                    if party and found["거래처"] != client:
                        cur.execute("UPDATE sales SET 거래처=%s WHERE id=%s", (client, sid))
                    if slip and found["순서"] != slip:
                        cur.execute("UPDATE sales SET 순서=%s WHERE id=%s", (slip, sid))
                else:
                    # 시트에서 수량·BL·창고 등을 고쳐 키가 바뀐 행 — 같은 날짜·품목의 옛 자동 줄(지금 시트 키에 없는 것)을
                    # 이어받아 고치고 메모에 무엇이 바뀌었는지 남긴다(2026-12-10 사용자 요청). 예전엔 지우고 새로 넣었다.
                    # ponytail: 같은 날 같은 품목 옛 줄이 여럿이면 정렬순서 첫 줄을 이어받음 — 엉뚱하게 짝지어지면 BL까지 비교.
                    live = by_date.get(row.get("_tab_date", ""), [])
                    cur.execute(
                        f"SELECT id, 출고일, 상품명, 수량, BL, 창고, 비고, 브랜드, 등급, ESTNO FROM sales WHERE 자동=1 AND 출고일=%s "
                        f"AND 상품명=%s AND id NOT IN ({','.join(['%s'] * len(live))}) ORDER BY 정렬순서",
                        [row.get("_tab_date", ""), row.get("상품명", ""), *live])
                    old = next((o for o in cur.fetchall() if (o["출고일"], o["상품명"], o["BL"], int(o["수량"] or 0),
                                                               o["창고"], o["비고"]) not in exact), None)
                if not found and old:
                    new = {"수량": qty, "BL": row.get("BL", ""), "창고": row.get("출고창고", ""), "비고": note,
                           "브랜드": row.get("브랜드", ""), "등급": row.get("등급", ""), "ESTNO": row.get("ESTNO", "")}
                    changes[sid] = [f"{label} 변경" for col, label in _ORDER_CHANGE_FIELDS
                                    if str(old[col] if old[col] is not None else "") != str(new[col])]
                    cur.execute(
                        "UPDATE sales SET id=%s, 수량=%s, BL=%s, 창고=%s, 비고=%s, 브랜드=%s, 등급=%s, ESTNO=%s, 배차자=%s, "
                        "거래처=IF(%s='', 거래처, %s), 순서=IF(%s='', 순서, %s) WHERE id=%s",
                        (sid, qty, new["BL"], new["창고"], note, new["브랜드"], new["등급"], new["ESTNO"], disp,
                         party, client, slip, slip, old["id"]))
                    log.info(f"  [이고 변경] 발주장 {row.get('상품명')} {', '.join(changes[sid]) or '키만 변경'}")
                elif not found:
                    cur.execute(
                        "INSERT IGNORE INTO sales (id, 순서, 거래처, 상품명, 브랜드, 등급, ESTNO, 수량, BL, 창고, 비고, 출고일, 정렬순서, 자동, 배차자) "
                        "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,1,%s)",
                        (sid, slip, client, row.get("상품명", ""), row.get("브랜드", ""), row.get("등급", ""), row.get("ESTNO", ""),
                         qty, row.get("BL", ""), row.get("출고창고", ""), note, row.get("_tab_date", ""), order, disp),
                    )
                    if cur.rowcount:
                        added += 1
                        order += 1
                # 기존 예약(로봇2 외)·수량 확인 필요 표시(2026-12-08) — 메모가 비었거나 자동 메모일 때만 덮는다.
                # 변경 표시·취소(2026-12-10)는 계속 남기고, 기존예약·수량 확인은 매 사이클 다시 계산.
                # 메모가 자동 문구로만 돼 있을 때만 덮는다 — 직원이 적은 메모는 그대로.
                auto = []
                if not (row.get("_cancelled") or row.get("_processed") or row.get("_shipped")):
                    auto = [x for x in (_existing_reservation_note(cur, row),
                                        "수량 확인 필요" if _qty_check_needed(cur, row) else "") if x]
                cur.execute("SELECT 메모 FROM sales WHERE id=%s", (sid,))
                cur_memo = (cur.fetchone() or {}).get("메모") or ""
                toks = [t for t in cur_memo.split(" / ") if t]
                if all(_is_auto_memo_token(t) for t in toks):
                    keep = [t for t in toks if t.endswith(" 변경")]
                    keep += [c for c in changes.get(sid, []) if c not in keep]
                    memo = " / ".join(keep + (["취소"] if row.get("_cancelled") else []) + auto)[:100]
                    if memo != cur_memo:
                        cur.execute("UPDATE sales SET 메모=%s WHERE id=%s", (memo, sid))
                if row.get("_cancelled"):
                    # 시트에서 취소된 행 → 발주장 취소 체크(빨간 글씨). 해제는 안 함 — 직원 체크를 덮지 않게.
                    cur.execute("UPDATE sales SET 배송취소=1 WHERE id=%s AND 배송취소=0", (sid,))
            # 시트에서 바뀌어(BL·창고·수량 등) 지금 키와 안 맞는 자동 줄 삭제(2026-12-08). 위에서 이어받은 줄은
            # 이미 새 id라 안 지워진다. 행이 0건인 날짜(시트 못 읽음)는 건드리지 않는다.
            for date, sids in by_date.items():
                if not date or not sids:
                    continue
                cur.execute(f"DELETE FROM sales WHERE 자동=1 AND 출고일=%s AND id NOT IN ({','.join(['%s'] * len(sids))})",
                            [date, *sids])
                if cur.rowcount:
                    log.info(f"  [이고 정리] 발주장 옛 자동 줄 {cur.rowcount}건 삭제({date})")
    return added


def create_reservation(conn, product: dict) -> dict:
    """예약(홀딩) 생성 — 실재고와 예약을 분리하는 새 모델(2026-08-05 재설계).

    기존 apply_holding_sheet()와 달리 소스 재고(실재고)는 절대 건드리지 않는다 —
    크롤러만 실재고를 갱신하고, 예약은 holding_records/azy_holding_records에만
    쌓인다. 가용재고는 API 조회 시점에 "실재고 − ACTIVE 예약 합계 − ACTIVE
    outbound 합계"로 계산한다(2026-08-14, outbound 분리 후 수식 확정).

    재고 행과 기존 ACTIVE 예약 합계를 FOR UPDATE로 잠그고 가용재고를 확인한 뒤
    INSERT까지 한 트랜잭션 안에서 처리해, 두 사람이 동시에 같은 재고를 예약해도
    한쪽만 성공하도록 한다(직렬화 지점은 재고 행 락 — 같은 pk를 노리는 두 트랜잭션은
    이 락에서 순서가 정해지고, 뒤에 도는 쪽은 앞쪽이 커밋한 예약까지 반영된 합계로
    다시 계산되므로 중복 예약이 불가능하다).

    재고 매칭 기준은 상품명/브랜드/등급/ESTNO/BL/창고/상태/유통기한/평중 9개
    전부 일치(2026-08-21 상태 추가, 2026-08-28 유통기한 추가, 2026-09-07
    평중 추가 — 같은 BL/ESTNO/창고/상태/유통기한인데 평중만 다른 별도 로트가
    공존해 매칭이 2건 이상 걸리던 EGLV602500023056 사례로 발견) — 정확히
    1건이어야 예약 가능.

    product: {상품명, 브랜드, 등급, ESTNO, BL, 창고, 상태, 유통기한, 평중, 수량, 거래처, 담당자}
    실패 시 ValueError(사유) — 호출부(API)가 400으로 변환해서 응답.
    """
    import uuid
    from datetime import datetime
    from zoneinfo import ZoneInfo

    reserve_qty = int(product.get("수량") or 0)
    if reserve_qty <= 0:
        raise ValueError("수량은 1 이상이어야 합니다")

    table = _table_for_warehouse(product["창고"])
    hr_table = "holding_records" if table == "inventory" else "azy_holding_records"

    with conn.cursor() as cur:
        # 상태는 DB에 NULL로 들어있는 행이 많아서(대부분의 "정상" 재고) 그냥
        # 상태=%s로 비교하면 NULL=''가 항상 거짓이라 매칭이 통째로 깨진다
        # (2026-08-21 실측, "재고 매칭 0건" 오류) — COALESCE로 NULL을 빈 문자열
        # 취급해서 프론트의 dataState 기본값("")과 맞춘다. 평중도 NULL 대비
        # COALESCE(2026-09-07).
        cur.execute(
            f"SELECT id, pk, 재고, stock_version FROM {table} WHERE 상품명=%s AND 브랜드=%s "
            f"AND 등급=%s AND ESTNO=%s AND BL=%s AND 창고=%s AND COALESCE(상태, '')=%s "
            f"AND COALESCE(유통기한, '')=%s AND COALESCE(평중, 0)=%s AND 수집일 != '' FOR UPDATE",
            (product["상품명"], product.get("브랜드", ""), product.get("등급", ""),
             product.get("ESTNO", ""), product["BL"], product["창고"], product.get("상태", ""),
             product.get("유통기한", ""), product.get("평중") or 0),
        )
        matches = cur.fetchall()
        # 조건이 전부 같은 행이 여럿이면(같은 로트의 "박스파손" 1박스 등, 2026-12-14) 화면에서 고른 행 id로 고른다
        if len(matches) > 1 and product.get("재고id"):
            matches = [m for m in matches if product["재고id"] in (m["id"], m["pk"])] or matches
        if len(matches) != 1:
            raise ValueError(f"재고 매칭 {len(matches)}건 — 정확히 1건이어야 예약 가능")
        src = matches[0]
        pk  = src["pk"] or src["id"]

        cur.execute(
            f"SELECT COALESCE(SUM(CASE WHEN 수량내림=1 AND (출고일 > CURDATE() OR (출고일 = CURDATE() AND CURTIME() < '08:00:00')) THEN COALESCE(원수량,수량) ELSE 수량 END),0) AS total FROM {hr_table} WHERE pk=%s AND status='ACTIVE' FOR UPDATE",
            (pk,),
        )
        active_sum = int(cur.fetchone()["total"] or 0)
        cur.execute(
            "SELECT COALESCE(SUM(CASE WHEN 수량내림=1 AND (출고일 > CURDATE() OR (출고일 = CURDATE() AND CURTIME() < '08:00:00')) THEN COALESCE(원수량,수량) ELSE 수량 END),0) AS total FROM outbound WHERE pk=%s AND status='ACTIVE' FOR UPDATE",
            (pk,),
        )
        outbound_sum = int(cur.fetchone()["total"] or 0)
        available  = (src["재고"] or 0) - active_sum - outbound_sum
        if reserve_qty > available:
            raise ValueError(f"가용재고 부족(가용 {available}, 요청 {reserve_qty})")

        rec_id    = uuid.uuid4().hex
        # 담당자/날짜만으론 같은 날 여러 건 구분이 안 돼 초 단위까지 기록(2026-08-31, 사용자 요청)
        today_str = datetime.now(ZoneInfo("Asia/Seoul")).strftime("%Y.%m.%d %H:%M:%S")
        cur.execute(
            f"INSERT INTO {hr_table} "
            "(id, pk, BL, ESTNO, 등급, 수량, 홀딩, 출고일, 메모, uid, 홀딩일자, status, "
            "stock_when_reserved, available_when_reserved, stock_version_when_reserved, released_at) "
            "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,'ACTIVE',%s,%s,%s,'')",
            (rec_id, pk, product["BL"], product.get("ESTNO", ""), product.get("등급", ""), reserve_qty,
             product.get("담당자", ""), product.get("출고일", ""), product.get("거래처", ""), "reservation", today_str,
             src["재고"], available, src.get("stock_version") or 0),
        )

    return {
        "id": rec_id, "pk": pk, "table": hr_table, "수량": reserve_qty,
        "실재고_당시": src["재고"], "가용재고_당시": available,
        "stock_version_당시": src.get("stock_version") or 0,
    }


def cancel_reservation(conn, rec_id: str) -> bool:
    """예약 취소 — 물리 삭제 대신 status=CANCEL로 남겨서 이력을 보존한다
    (삭제하면 짝지어진 데이터가 안 지워져 유령으로 남는 사고를 원천 차단 — 2026-08-05).
    클라이언트가 어느 테이블 소속인지 몰라도 되도록 양쪽 다 시도한다."""
    return _set_reservation_status(conn, rec_id, "CANCEL")


def complete_reservation(conn, rec_id: str) -> bool:
    """예약 완료 처리(실제로 출고됨) — 매뉴얼/자동 완료가 이 함수 하나만 호출한다."""
    return _set_reservation_status(conn, rec_id, "COMPLETED")


def reactivate_reservation(conn, rec_id: str) -> bool:
    """COMPLETED 예약을 다시 ACTIVE로(2026-08-18, "사용완료" 되돌리기 전용).
    use_reservation이 전량 사용 분기에서 수량은 안 건드리고 status만 바꾸므로
    (아래 use_reservation 참고) 여기서도 수량 복원 없이 status만 되돌리면 된다.
    _set_reservation_status는 ACTIVE에서 출발하는 전이만 다뤄서 이 방향(반대)엔
    못 쓰고, 별도로 둔다."""
    with conn.cursor() as cur:
        for hr_table in ("holding_records", "azy_holding_records"):
            cur.execute(
                f"UPDATE {hr_table} SET status='ACTIVE', released_at='' WHERE id=%s AND status='COMPLETED'",
                (rec_id,),
            )
            if cur.rowcount:
                return True
    return False


def use_reservation(conn, rec_id: str, use_qty: int) -> bool:
    """예약 사용 완료(부분/전체) — 입력한 수량만큼 예약 수량에서 차감한다.
    남은 수량이 0이 되면 COMPLETED로 종료, 남으면 ACTIVE인 채로 수량만 줄어든다.
    실재고는 안 건드림 — 가용재고는 조회 시점에 재계산되므로 자동 반영."""
    if use_qty <= 0:
        raise ValueError("사용 수량은 1 이상이어야 합니다")
    from datetime import datetime
    from zoneinfo import ZoneInfo
    now = datetime.now(ZoneInfo("Asia/Seoul")).strftime("%Y-%m-%d %H:%M:%S")
    with conn.cursor() as cur:
        for hr_table in ("holding_records", "azy_holding_records"):
            cur.execute(
                f"SELECT 수량 FROM {hr_table} WHERE id=%s AND status='ACTIVE' FOR UPDATE",
                (rec_id,),
            )
            row = cur.fetchone()
            if not row:
                continue
            remaining = int(row["수량"] or 0)
            if use_qty > remaining:
                raise ValueError(f"예약 수량({remaining})보다 많이 사용 완료할 수 없습니다")
            if use_qty == remaining:
                cur.execute(
                    f"UPDATE {hr_table} SET status='COMPLETED', released_at=%s WHERE id=%s",
                    (now, rec_id),
                )
            else:
                cur.execute(f"UPDATE {hr_table} SET 수량=수량-%s WHERE id=%s", (use_qty, rec_id))
            return True
    return False


def _set_qty_dropped(cur, table: str, rec_id: str, want_dropped: bool) -> None:
    """수량내림 상태를 명시적으로 맞춘다(2026-09-04, _apply_bigo_stock_release에서
    분리 — 창고이동 탭의 비고도 같은 내림 동작을 쓰는데, 그쪽은 "무엇을 내릴지"를
    자기 행이 아니라 다른 행(연결된 예약)의 비고 여부로 판단해야 해서 want_dropped를
    파라미터로 받는 버전이 필요했다). 이미 원하는 상태면 아무것도 안 함."""
    cur.execute(f"SELECT 수량, 원수량, 수량내림 FROM {table} WHERE id=%s", (rec_id,))
    row = cur.fetchone()
    if not row:
        return
    if want_dropped == bool(row.get("수량내림")):
        return
    if want_dropped:
        cur.execute(f"UPDATE {table} SET 원수량=수량, 수량=0, 수량내림=1 WHERE id=%s", (rec_id,))
    else:
        cur.execute(f"UPDATE {table} SET 수량=%s, 원수량=NULL, 수량내림=0 WHERE id=%s", (row["원수량"], rec_id))


def _apply_bigo_stock_release(cur, table: str, rec_id: str) -> None:
    """비고 값 유무에 따라 수량내림을 맞춘다(2026-08-27, "비고란이 빈칸이
    아니면 발동되게 해" 요청) — 비고를 바꾸는 경로가 여러 곳(추가/수정/
    미리보기)이라 프론트 개별 호출에 의존하지 않고 여기 한 곳에서 공통
    적용한다."""
    cur.execute(f"SELECT 비고 FROM {table} WHERE id=%s", (rec_id,))
    row = cur.fetchone()
    if not row:
        return
    want_dropped = bool(str(row.get("비고") or "").strip())
    _set_qty_dropped(cur, table, rec_id, want_dropped)


def update_reservation(conn, rec_id: str, updates: dict) -> bool:
    """예약 변경 — 수량/출고일/거래처를 한 번에 또는 일부만 바꿀 수 있다
    (2026-08-14, "수량변경"을 "예약변경"으로 확장). updates에 없는 필드는
    안 건드림. 거래처는 holding_records.메모 컬럼에 저장된다(get_all_active_
    reservations의 별칭과 동일).

    수량이 바뀌는 경우에만 가용재고 검사: 늘릴 땐 이 예약을 뺀 다른 ACTIVE
    예약 합계 + ACTIVE outbound 합계 기준 가용재고를 넘을 수 없다 —
    create_reservation과 같은 락 순서(재고 행 → 예약 합계)로 동시 변경/동시
    신규예약과 경합해도 안전하다.
    줄이는 건 가용재고를 늘리는 방향이라 제한이 필요 없다. 0 이하로는 못
    바꿈 — 그 경우 예약 취소(cancel)를 쓰게 한다."""
    new_qty = updates.get("수량")
    if new_qty is not None and new_qty <= 0:
        raise ValueError("수량은 1 이상이어야 합니다 (0으로 만들려면 예약 취소를 사용하세요)")

    set_cols = []
    params = []
    if new_qty is not None:
        set_cols.append("수량=%s")
        params.append(new_qty)
    if "출고일" in updates:
        set_cols.append("출고일=%s")
        params.append(updates["출고일"])
    if "거래처" in updates:
        set_cols.append("메모=%s")
        params.append(updates["거래처"])
    if "전달사항" in updates:
        set_cols.append("전달사항=%s")
        params.append(updates["전달사항"])
    if "비고" in updates:
        set_cols.append("비고=%s")
        params.append(updates["비고"])
    if not set_cols:
        return False

    for table, hr_table in (("inventory", "holding_records"), ("azy_inventory", "azy_holding_records")):
        with conn.cursor() as cur:
            cur.execute(
                f"SELECT pk FROM {hr_table} WHERE id=%s AND status='ACTIVE' FOR UPDATE",
                (rec_id,),
            )
            rec = cur.fetchone()
            if not rec:
                continue
            pk = rec["pk"]
            if new_qty is not None:
                cur.execute(f"SELECT 재고 FROM {table} WHERE id=%s OR pk=%s FOR UPDATE", (pk, pk))
                src = cur.fetchone()
                if not src:
                    raise ValueError("원본 재고를 찾을 수 없습니다")
                cur.execute(
                    f"SELECT COALESCE(SUM(CASE WHEN 수량내림=1 AND (출고일 > CURDATE() OR (출고일 = CURDATE() AND CURTIME() < '08:00:00')) THEN COALESCE(원수량,수량) ELSE 수량 END),0) AS total FROM {hr_table} "
                    "WHERE pk=%s AND status='ACTIVE' AND id!=%s FOR UPDATE",
                    (pk, rec_id),
                )
                other_sum = int(cur.fetchone()["total"] or 0)
                cur.execute(
                    "SELECT COALESCE(SUM(CASE WHEN 수량내림=1 AND (출고일 > CURDATE() OR (출고일 = CURDATE() AND CURTIME() < '08:00:00')) THEN COALESCE(원수량,수량) ELSE 수량 END),0) AS total FROM outbound WHERE pk=%s AND status='ACTIVE' FOR UPDATE",
                    (pk,),
                )
                outbound_sum = int(cur.fetchone()["total"] or 0)
                available = (src["재고"] or 0) - other_sum - outbound_sum
                if new_qty > available:
                    raise ValueError(f"가용재고 부족(가용 {available}, 요청 {new_qty})")
            cur.execute(f"UPDATE {hr_table} SET {', '.join(set_cols)} WHERE id=%s", (*params, rec_id))
            if "비고" in updates:
                _apply_bigo_stock_release(cur, hr_table, rec_id)
            return True
    return False


def toggle_reservation_register(conn, rec_id: str, user_name: str = "") -> bool:
    """익일 이후 출고 예정(미리보기) 건의 "수정중" 체크박스(2026-08-26) —
    outbound.등록과 동일한 개념이지만 아직 outbound로 안 넘어간 예약 행이라
    holding_records/azy_holding_records.등록을 직접 뒤집는다. toggle_outbound_
    register와 동일하게 켤 때 수정자를 같이 기록, 끌 때는 비운다. 반환값은
    바뀐 뒤의 값."""
    with conn.cursor() as cur:
        for hr_table in ("holding_records", "azy_holding_records"):
            cur.execute(f"SELECT 등록 FROM {hr_table} WHERE id=%s AND status='ACTIVE' FOR UPDATE", (rec_id,))
            row = cur.fetchone()
            if not row:
                continue
            new_value = 0 if row["등록"] else 1
            수정자 = user_name if new_value else ""
            cur.execute(f"UPDATE {hr_table} SET 등록=%s, 수정자=%s WHERE id=%s", (new_value, 수정자, rec_id))
            return bool(new_value)
    raise ValueError("항목을 찾을 수 없거나 이미 종료됨")


def toggle_reservation_stock_release(conn, rec_id: str) -> bool:
    """익일 이후 출고 예정(미리보기) 건의 "내림" 동기화(2026-08-27) —
    toggle_outbound_stock_release와 동일한 개념이지만 아직 outbound로 안
    넘어간 예약 행이라 holding_records/azy_holding_records를 직접 뒤집는다.
    비고를 채우면 수량을 0으로 내리고 원수량에 보관, 비우면 되돌린다 — 이
    상태 그대로 출고일이 와서 outbound로 이관되면(migrate_due_reservations_
    to_outbound, _RESERVATION_COLS에 수량내림/원수량 포함) 이관 즉시 빨간
    표시가 유지된다. 반환값은 바뀐 뒤의 수량내림 값."""
    with conn.cursor() as cur:
        for hr_table in ("holding_records", "azy_holding_records"):
            cur.execute(
                f"SELECT 수량, 원수량, 수량내림 FROM {hr_table} WHERE id=%s AND status='ACTIVE' FOR UPDATE",
                (rec_id,),
            )
            row = cur.fetchone()
            if not row:
                continue
            if row["수량내림"]:
                cur.execute(
                    f"UPDATE {hr_table} SET 수량=%s, 원수량=NULL, 수량내림=0 WHERE id=%s",
                    (row["원수량"], rec_id),
                )
                return False
            cur.execute(
                f"UPDATE {hr_table} SET 원수량=수량, 수량=0, 수량내림=1 WHERE id=%s",
                (rec_id,),
            )
            return True
    raise ValueError("항목을 찾을 수 없거나 이미 종료됨")


def _set_reservation_status(conn, rec_id: str, status: str) -> bool:
    from datetime import datetime
    from zoneinfo import ZoneInfo
    now = datetime.now(ZoneInfo("Asia/Seoul")).strftime("%Y-%m-%d %H:%M:%S")
    with conn.cursor() as cur:
        for hr_table in ("holding_records", "azy_holding_records"):
            cur.execute(
                f"UPDATE {hr_table} SET status=%s, released_at=%s WHERE id=%s AND status='ACTIVE'",
                (status, now, rec_id),
            )
            if cur.rowcount:
                return True
    return False


def try_auto_complete_by_shipment(conn, bl: str, estno: str, grade: str, shipped_qty: int) -> bool:
    """출고 기록 시트에 찍힌 실제 출고와 ACTIVE 예약을 대조해, 애매하지 않을 때만
    자동으로 완료 처리한다: 해당 BL/ESTNO/등급의 ACTIVE 예약이 정확히 1건이고,
    그 예약 수량이 출고 수량과 정확히 일치할 때만. 하나라도 안 맞으면 손대지 않고
    False 반환 — 호출부가 사람 확인 목록으로 남긴다.

    JNS/곤 창고(holding_records)만 대상 — 출고 기록 시트가 그쪽 기준으로 운영됨.
    """
    with conn.cursor() as cur:
        cur.execute(
            "SELECT id, 수량 FROM holding_records WHERE BL=%s AND ESTNO=%s AND 등급=%s AND status='ACTIVE'",
            (bl, estno, grade),
        )
        matches = cur.fetchall()
    if len(matches) != 1 or int(matches[0]["수량"] or 0) != int(shipped_qty):
        return False
    return complete_reservation(conn, matches[0]["id"])


def get_active_reservations_by_pk(conn, pk: str) -> list[dict]:
    """화면에서 "이 상품 예약 N건"을 눌렀을 때 상세 목록을 보여주기 위한 조회
    (2026-08-20, 재고장 표의 "예약" 열 배지 클릭). 그 열 숫자 자체가 예약재고+
    당일출고재고(api_server.py list_inventory 참고)라 여기서도 holding_records/
    azy_holding_records(예약)뿐 아니라 outbound(출고)까지 같이 내려줘야 숫자와
    상세 목록이 맞는다. 담당자/거래처로 통일해서 프론트에서 종류 구분 없이
    바로 쓸 수 있게 alias."""
    result = []
    with conn.cursor() as cur:
        for hr_table in ("holding_records", "azy_holding_records"):
            # 창고이동으로 만들어진 예약은(warehouse_moves.예약id가 이 행을 가리킴)
            # 일반 예약과 구분해서 "이동"으로 보여준다(2026-09-16 사용자 요청) —
            # 단순 예약 상세에 이동 건까지 "예약"으로만 뜨면 헷갈린다는 피드백.
            cur.execute(
                f"SELECT hr.id, hr.수량, hr.수량내림, hr.원수량, hr.홀딩 AS 담당자, hr.메모 AS 거래처, hr.출고일, hr.홀딩일자, "
                f"CASE WHEN wm.id IS NULL THEN '예약' ELSE '이동' END AS 구분 "
                f"FROM {hr_table} hr "
                f"LEFT JOIN warehouse_moves wm ON wm.예약id COLLATE utf8mb4_unicode_ci = hr.id COLLATE utf8mb4_unicode_ci "
                f"WHERE hr.pk=%s AND hr.status='ACTIVE'",
                (pk,),
            )
            result.extend(cur.fetchall())
        # 예약 열 배지 숫자(예약재고+당일출고재고, api_server.py) 자체가 출고완료는
        # 안 세므로(당일출고재고 계산이 status='ACTIVE'만 더함) 상세 목록도 맞춰서
        # 출고완료는 빼고 출고중만(2026-08-20, "출고완료된 건 안 띄워도 된다" 피드백).
        cur.execute(
            "SELECT id, 수량, 수량내림, 원수량, 홀딩 AS 담당자, 메모 AS 거래처, 출고일, 홀딩일자, "
            "'출고중' AS 구분 "
            "FROM outbound WHERE pk=%s AND status='ACTIVE'",
            (pk,),
        )
        result.extend(cur.fetchall())
    return result


def get_all_active_reservations(conn) -> list[dict]:
    """전체 ACTIVE 예약 + 상품 정보(상품명/브랜드/창고 등) 조인 — "예약 현황" 탭에서
    담당자별로 묶어 보여주거나(편집자), 내 예약만 필터링(사원)할 때 씀.

    출고일/실재고/가용재고도 같이 내려줘서, 예약 이후 실재고가 줄어 예약이
    초과된 상황(2026-08-13, MAEU270161050 오버부킹 발견)을 예약 현황 화면
    에서 바로 볼 수 있게 한다. 가용재고 = 실재고 − ACTIVE 예약 합계 − ACTIVE
    outbound 합계(둘 다 자기 자신 포함, pk 기준) — /api/inventory 및
    create/update_reservation의 계산과 동일 원칙(2026-08-14).

    상태/유통기한도 같이 내려준다(2026-09-04) — 예약취소 되돌리기(프론트
    "reservation-cancelled" undo)가 취소 직전 이 목록의 스냅샷으로 create_
    reservation을 다시 부르는데, create_reservation의 재고 매칭은 이 둘까지
    정확히 일치해야 해서 없으면 매칭 실패로 되돌리기가 조용히 실패했었다.

    평중도 같이 내려준다(2026-09-07) — create_reservation의 재고 매칭에
    평중이 추가되면서(같은 BL/ESTNO/창고/상태/유통기한인데 평중만 다른
    별도 로트가 공존하는 EGLV602500023056 사례로 발견) 이것도 없으면 위와
    같은 이유로 되돌리기가 실패한다."""
    result = []
    pairs = [("holding_records", "inventory"), ("azy_holding_records", "azy_inventory")]
    with conn.cursor() as cur:
        for hr_table, inv_table in pairs:
            cur.execute(
                f"SELECT r.id, r.pk, r.수량, r.홀딩 AS 담당자, r.메모 AS 거래처, r.홀딩일자, r.출고일, "
                f"r.전달사항, r.비고, r.수량내림, r.원수량, "
                f"i.상품명, i.브랜드, i.등급, i.ESTNO, i.BL, i.창고, i.재고, i.상태, i.유통기한, i.평중, "
                f"i.재고 - COALESCE(agg.총예약, 0) - COALESCE(ob.총출고, 0) AS 가용재고, "
                # 이 예약이 이미 창고이동에 연결돼 있는지(취소되지 않은 이동만) — 프론트가
                # "이동" 액션 버튼을 숨기는 데 씀(2026-09-16, 이미 이동 등록된 예약에도
                # 이동 버튼이 계속 떠서 중복 이동이 가능했던 버그).
                f"(m.id IS NOT NULL AND COALESCE(m.취소, 0) = 0) AS 이동됨 "
                f"FROM {hr_table} r LEFT JOIN {inv_table} i ON r.pk = i.id "
                f"LEFT JOIN (SELECT pk, CAST(SUM(CASE WHEN 수량내림=1 AND (출고일 > CURDATE() OR (출고일 = CURDATE() AND CURTIME() < '08:00:00')) THEN COALESCE(원수량,수량) ELSE 수량 END) AS SIGNED) AS 총예약 FROM {hr_table} "
                f"           WHERE status='ACTIVE' GROUP BY pk) agg ON r.pk = agg.pk "
                f"LEFT JOIN (SELECT pk, CAST(SUM(CASE WHEN 수량내림=1 AND (출고일 > CURDATE() OR (출고일 = CURDATE() AND CURTIME() < '08:00:00')) THEN COALESCE(원수량,수량) ELSE 수량 END) AS SIGNED) AS 총출고 FROM outbound "
                f"           WHERE status='ACTIVE' GROUP BY pk) ob ON r.pk = ob.pk "
                # warehouse_moves가 holding_records/azy_holding_records와 콜레이션이
                # 달라(테이블 생성 시점 차이) 그냥 비교하면 "Illegal mix of collations"
                # 에러가 나서 명시적으로 맞춰준다.
                f"LEFT JOIN warehouse_moves m ON m.예약id = r.id COLLATE utf8mb4_unicode_ci "
                # 수량=0인 ACTIVE 예약(비고 입력으로 수량내림된 건)은 출고일이 오늘 이후일 때만
                # 보여줌(12/7 사용자 요청, 프론트가 "N박스 (내림)" 빨갛게 표시). 출고일 없거나
                # 지난 내림 건은 9/18 규칙대로 숨김 — 9월 홍창 건처럼 옛날 내림 예약이 다시
                # 뜨는 것 방지(12/4 사고).
                f"WHERE r.status='ACTIVE' AND (r.수량 > 0 OR (r.수량내림 = 1 AND r.출고일 >= CURDATE())) "
                f"ORDER BY r.홀딩일자 DESC"
            )
            result.extend(cur.fetchall())
    return result


# ── outbound(타창고매출현황) — 예약과 완전히 분리된 별도 저장소(2026-08-14) ──
# 예약 중 출고일이 오늘인 것은 outbound로 "진짜 이동"(원본 삭제)되고, sales.html은
# 이 테이블만 보고 CRUD도 여기에만 적용한다. outbound 행의 출고일을 오늘이
# 아닌 날짜로 바꾸면 원래 창고에 맞는 예약 테이블로 다시 돌아간다. 스키마가
# holding_records/azy_holding_records와 동일해서 그대로 복사해 옮길 수 있다.
_RESERVATION_COLS = (
    "id", "pk", "BL", "ESTNO", "등급", "수량", "홀딩", "출고일", "메모", "uid",
    "홀딩일자", "status", "stock_when_reserved", "available_when_reserved",
    "stock_version_when_reserved", "released_at", "전달사항", "비고", "등록", "수정자",
    "수량내림", "원수량",
)


def _today_iso() -> str:
    from datetime import datetime
    from zoneinfo import ZoneInfo
    return datetime.now(ZoneInfo("Asia/Seoul")).strftime("%Y-%m-%d")


# 타창고매출현황에 안 나오는 담당자(출고일이 와도 outbound로 안 넘기고, 목록에서도 제외).
# 2026-11-24 "로봇", 2026-12-07 "로봇2"(이고 자동예약) 추가.
_SALES_HIDDEN_MANAGERS = "('제갈준','박성찬','로봇','로봇2','일반배차','새벽배차','오후배차')"  # 2026-12-09 배차 계정


def return_auto_reservations_from_outbound() -> int:
    """출고(outbound)로 넘어간 이고 자동예약(uid=moving:…)을 예약으로 되돌린다(2026-12-09).
    API가 옛 담당자 목록으로 돌던 사이 오후배차 자동예약 38건이 넘어가 출고증 처리·수량 확인에서 안 보이던 사고."""
    cols = ", ".join(f"`{c}`" for c in _RESERVATION_COLS)
    ph = ", ".join(["%s"] * len(_RESERVATION_COLS))
    n = 0
    with get_conn() as conn, conn.cursor() as cur:
        cur.execute("SELECT * FROM outbound WHERE status='ACTIVE' AND uid LIKE 'moving:%%' FOR UPDATE")
        for row in cur.fetchall():
            cur.execute("SELECT 1 FROM inventory WHERE pk=%s OR id=%s LIMIT 1", (row["pk"], row["pk"]))  # outbound 창고 칸은 비어 있음
            hr = "holding_records" if cur.fetchone() else "azy_holding_records"
            cur.execute(f"INSERT INTO {hr} ({cols}) VALUES ({ph})", [row.get(c) for c in _RESERVATION_COLS])
            cur.execute("DELETE FROM outbound WHERE id=%s", (row["id"],))
            n += 1
    if n:
        log.info(f"  [이고] 출고로 넘어간 자동예약 {n}건 예약으로 되돌림")
    return n


def migrate_due_reservations_to_outbound(conn) -> int:
    """ACTIVE 예약 중 출고일이 오늘인 것을 outbound로 옮긴다(원본 삭제).
    sales.html이 목록을 불러올 때마다 먼저 호출해서 그 시점 기준 최신 상태로
    맞춘다. 옮겨진 뒤로는 실재고 가용성 계산(홀딩 합계)에서 빠진다 — 출고일이
    오늘인 예약은 이미 출고 확정 단계로 보고 예약 단계 계산에서 제외.

    담당자(홀딩 컬럼)가 "제갈준"/"박성찬"인 예약은 예외 — outbound로 넘기지
    않고 예약현황에 계속 ACTIVE로 남긴다(2026-08-26 제갈준 대상 사용자 요청:
    출고일이 와도 자동으로 타창고매출현황으로 넘어가면 안 됨. 2026-09-28
    박성찬도 동일하게 확대 — 둘 다 창고이동 등록 시 담당자 미입력분의
    placeholder로 쓰임)."""
    today = _today_iso()
    moved = 0
    cols = ", ".join(f"`{c}`" for c in _RESERVATION_COLS)
    placeholders = ", ".join(["%s"] * len(_RESERVATION_COLS))
    for hr_table in ("holding_records", "azy_holding_records"):
        with conn.cursor() as cur:
            cur.execute(
                f"SELECT * FROM {hr_table} WHERE status='ACTIVE' AND 출고일=%s "
                f"AND (홀딩 IS NULL OR 홀딩 NOT IN {_SALES_HIDDEN_MANAGERS}) FOR UPDATE",
                (today,),
            )
            rows = cur.fetchall()
            for row in rows:
                cur.execute(
                    f"INSERT INTO outbound ({cols}) VALUES ({placeholders})",
                    [row.get(c) for c in _RESERVATION_COLS],
                )
                cur.execute(f"DELETE FROM {hr_table} WHERE id=%s", (row["id"],))
                moved += 1
    return moved


def create_outbound(conn, product: dict) -> dict:
    """outbound(타창고매출현황) 새 항목 추가(2026-08-14). 출고일을 안 정해주면
    오늘로 기본값 지정. create_reservation()으로 예약 테이블에 우선 생성(가용
    재고 잠금 등 검증된 로직 그대로 재사용)한 뒤, migrate_due_reservations_
    to_outbound()로 출고일에 맞게 정리한다 — 출고일이 오늘이면 방금 만든 게
    바로 outbound로 넘어가고, 미래 날짜면 예약 테이블에 그대로 남는다.

    비고는 create_reservation()의 INSERT 컬럼 목록엔 없어서(2026-08-14 원래
    설계 그대로) 여기서 migrate 뒤에 따로 UPDATE한다 — 출고일이 미래라 아직
    outbound로 안 넘어갔으면(_RESERVATION_COLS엔 비고가 2026-08-26에 추가돼
    holding_records에도 있음) 대신 그 예약 테이블 쪽에 UPDATE한다. 비고가
    채워지면 수량내림도 같이 켜진다(_apply_bigo_stock_release, 2026-08-27)."""
    product = dict(product)
    if not product.get("출고일"):
        product["출고일"] = _today_iso()
    비고 = product.get("비고")
    rec = create_reservation(conn, product)
    migrate_due_reservations_to_outbound(conn)
    if 비고:
        with conn.cursor() as cur:
            cur.execute("UPDATE outbound SET 비고=%s WHERE id=%s", (비고, rec["id"]))
            target_table = "outbound"
            if cur.rowcount == 0:
                cur.execute(f"UPDATE {rec['table']} SET 비고=%s WHERE id=%s", (비고, rec["id"]))
                target_table = rec["table"]
            _apply_bigo_stock_release(cur, target_table, rec["id"])
    return rec


def create_outbound_manual(conn, product: dict) -> dict:
    """타창고매출현황 "추가" 입력행 — 재고 매칭 없이 바로 outbound에 꽂는다
    (2026-09-04 사용자 요청: "그냥 값을 추가할 때는 매칭을 시키지 말자"). 실재고와
    연결되지 않는 타사 이체/출고분 전용이라 pk가 없고, 상품명/브랜드/창고를
    outbound 자체 컬럼에 직접 저장해 pk-join 없이도 화면에 뜨게 한다(2026-09-04
    outbound 테이블에 상품명/브랜드/창고 컬럼 추가). BL이 영문+숫자 조합(실제
    크롤링 BL 형식)인지는 프론트에서 미리 막아서 여기서는 재검사하지 않는다."""
    import uuid
    from datetime import datetime
    from zoneinfo import ZoneInfo
    new_id = uuid.uuid4().hex
    now = datetime.now(ZoneInfo("Asia/Seoul")).strftime("%Y.%m.%d %H:%M:%S")
    출고일 = product.get("출고일") or _today_iso()
    cur_cols = ("상품명", "브랜드", "등급", "ESTNO", "BL", "창고", "수량", "홀딩", "출고일", "메모", "비고", "홀딩일자", "status")
    values = (
        product.get("상품명"), product.get("브랜드", ""), product.get("등급", ""),
        product.get("ESTNO", ""), product.get("BL", ""), product.get("창고", ""),
        int(product.get("수량") or 0), product.get("담당자", ""), 출고일,
        product.get("거래처", ""), product.get("비고") or None, now, "ACTIVE",
    )
    cols = ", ".join(f"`{c}`" for c in cur_cols)
    placeholders = ", ".join(["%s"] * len(cur_cols))
    with conn.cursor() as cur:
        cur.execute(f"INSERT INTO outbound (id, {cols}) VALUES (%s, {placeholders})", (new_id, *values))
    return {"id": new_id, "table": "outbound"}


def register_outbound_from_reservation(conn, rec_id: str, qty: int, 출고일: str = "", 거래처: str = "") -> dict:
    """재고장(메인) 예약현황의 "출고등록" 버튼(2026-08-24 재설계) — outbound로
    실제로 옮기지 않는다. 예약 수량 중 일부/전체의 출고일자만 지정하는 동작이다
    (사용자 피드백: 예전엔 outbound로 즉시 이동시켰는데, 그러면 "출고일이
    오늘인 것만 outbound로 옮긴다"는 자동 이동 규칙과 별개로 미래 날짜 건도
    outbound에 들어가버려서 "이미 나간 것"과 "아직 예정인 것"이 섞였음).

    수량이 예약 전체와 같으면 그 행의 출고일(+거래처)만 바꾸고, 일부만
    지정하면 예약을 갈라서 그 수량만큼만 새 출고일을 가진 별도 예약 행을
    새로 만든다(나머지는 원래 출고일 그대로 남음) — use_reservation의
    부분/전체 패턴과 동일. 실제 outbound 이동은 migrate_due_reservations_
    to_outbound()가 출고일이 오늘이 됐을 때 자동으로 처리한다."""
    if qty <= 0:
        raise ValueError("수량은 1 이상이어야 합니다")
    if not 출고일:
        출고일 = _today_iso()

    import uuid
    for hr_table in ("holding_records", "azy_holding_records"):
        with conn.cursor() as cur:
            cur.execute(f"SELECT * FROM {hr_table} WHERE id=%s AND status='ACTIVE' FOR UPDATE", (rec_id,))
            row = cur.fetchone()
            if not row:
                continue
            remaining = int(row["수량"] or 0)
            if qty > remaining:
                raise ValueError(f"예약 수량({remaining})보다 많이 출고등록할 수 없습니다")

            if qty == remaining:
                set_cols = ["출고일=%s"]
                params = [출고일]
                if 거래처:
                    set_cols.append("메모=%s")
                    params.append(거래처)
                params.append(rec_id)
                cur.execute(f"UPDATE {hr_table} SET {', '.join(set_cols)} WHERE id=%s", params)
                return {"id": rec_id}

            new_id = uuid.uuid4().hex
            new_row = dict(row)
            new_row["id"] = new_id
            new_row["수량"] = qty
            new_row["출고일"] = 출고일
            if 거래처:
                new_row["메모"] = 거래처

            cols = ", ".join(f"`{c}`" for c in _RESERVATION_COLS)
            placeholders = ", ".join(["%s"] * len(_RESERVATION_COLS))
            cur.execute(
                f"INSERT INTO {hr_table} ({cols}) VALUES ({placeholders})",
                [new_row.get(c) for c in _RESERVATION_COLS],
            )
            cur.execute(f"UPDATE {hr_table} SET 수량=수량-%s WHERE id=%s", (qty, rec_id))
            return {"id": new_id}
    raise ValueError("예약을 찾을 수 없거나 이미 종료됨")


def _bulk_product_join(conn, pks: set) -> dict:
    """pk 집합 → {pk: 상품정보+가용재고} 한 번에 조회(2026-09-02 — 타창고매출현황이
    outbound/예약 행 수(800건+)만큼 pk 하나씩 순서대로 조회(N+1)해서 여는 데
    4초 넘게 걸리던 문제 수정. 원래 로직(_outbound_product_join)을 pk 단위 대신
    집합 단위 일괄 조회로 재작성 — inventory/azy_inventory 조회 2번, 예약/출고
    합계 조회 3번으로 건수 상관없이 고정."""
    if not pks:
        return {}
    pks = list(pks)
    placeholders = ", ".join(["%s"] * len(pks))
    found, table_of = {}, {}
    with conn.cursor() as cur:
        for t in ("inventory", "azy_inventory"):
            cur.execute(
                f"SELECT id, 상품명, 브랜드, 등급, ESTNO, BL, 창고, 재고, 상태, 유통기한, 평중 FROM {t} WHERE id IN ({placeholders})",
                pks,
            )
            for row in cur.fetchall():
                if row["id"] not in found:
                    found[row["id"]] = row
                    table_of[row["id"]] = t

        # 원본 재고 행이 이미 사라진 pk(완전 소진 등으로 크롤 결과에서 빠짐, 2026-08-26)는
        # activity_log에서 마지막 스냅샷으로 복구 — 드문 경우라 pk별로 조회해도 무방.
        for pk in pks:
            if pk in found:
                continue
            cur.execute(
                "SELECT after_json FROM activity_log WHERE record_id=%s AND after_json IS NOT NULL "
                "ORDER BY created_at DESC LIMIT 1",
                (pk,),
            )
            log_row = cur.fetchone()
            if not log_row:
                continue
            try:
                snap = json.loads(log_row["after_json"])
            except (ValueError, TypeError):
                continue
            if not snap.get("상품명"):
                continue
            found[pk] = {
                "상품명": snap.get("상품명"), "브랜드": snap.get("브랜드", ""),
                "등급": snap.get("등급", ""), "ESTNO": snap.get("ESTNO", ""),
                "BL": snap.get("BL", ""), "창고": snap.get("창고", ""),
                "재고": 0, "상태": snap.get("상태", ""), "유통기한": snap.get("유통기한", ""),
                "평중": snap.get("평중", 0),
            }
            table_of[pk] = None  # 가용재고 계산 불가 — 아래서 0 처리

        hold_sum = {}
        for hr_table in ("holding_records", "azy_holding_records"):
            cur.execute(f"SELECT pk, COALESCE(SUM(CASE WHEN 수량내림=1 AND (출고일 > CURDATE() OR (출고일 = CURDATE() AND CURTIME() < '08:00:00')) THEN COALESCE(원수량,수량) ELSE 수량 END),0) AS total FROM {hr_table} WHERE status='ACTIVE' GROUP BY pk")
            for row in cur.fetchall():
                hold_sum[row["pk"]] = hold_sum.get(row["pk"], 0) + int(row["total"] or 0)

        outbound_sum = {}
        cur.execute("SELECT pk, COALESCE(SUM(CASE WHEN 수량내림=1 AND (출고일 > CURDATE() OR (출고일 = CURDATE() AND CURTIME() < '08:00:00')) THEN COALESCE(원수량,수량) ELSE 수량 END),0) AS total FROM outbound WHERE status='ACTIVE' GROUP BY pk")
        for row in cur.fetchall():
            outbound_sum[row["pk"]] = int(row["total"] or 0)

    result = {}
    for pk, info in found.items():
        # info의 "id"는 inventory/azy_inventory 원본 행 id라 outbound/holding_records
        # 자기 자신의 id와 다르다 — 병합 시 그대로 두면 호출부(get_all_outbound)에서
        # outbound 행의 진짜 id를 덮어써서 "완료" 등 액션이 엉뚱한 id로 나가 "항목을
        # 찾을 수 없음" 오류가 났다(2026-09-02, N+1 최적화 중 도입된 회귀 버그 발견).
        info = {k: v for k, v in info.items() if k != "id"}
        if table_of.get(pk) is None:
            result[pk] = {**info, "가용재고": 0}
        else:
            avail = (info["재고"] or 0) - hold_sum.get(pk, 0) - outbound_sum.get(pk, 0)
            result[pk] = {**info, "가용재고": avail}
    return result


def get_all_outbound(conn, date: str | None = None, exclude_managers: bool = False) -> list[dict]:
    """outbound(타창고매출현황) 조회 + 상품 정보(상품명/브랜드/창고/재고) 조인.
    pk가 inventory/azy_inventory 어느 쪽 소속인지 outbound 자체엔 표시가
    없어서 _bulk_product_join()으로 관련 pk를 한 번에 조회한다(2026-09-02,
    N+1 제거). 가용재고 = 실재고 − ACTIVE 예약 합계 − ACTIVE outbound 합계
    (get_all_active_reservations와 동일 원칙, 2026-08-14). status=COMPLETED
    (출고완료 토글)/CANCEL(2026-09-04, 취소 — 되돌리기든 삭제든)도 같이
    내려준다 — 둘 다 화면에서 안 사라지고 각각 회색/취소선으로 표시된다.

    date: 지정하면 그 출고일만 SQL에서 걸러서 반환(2026-09-30, 타창고매출현황
    탭이 매번 전체 이력을 다 받아 JS에서 오늘 날짜로 재필터링하던 걸 SQL로
    이전 — 전체 이력이 쌓일수록 페이로드가 커지는데 화면은 대부분 하루치만
    보여줬음). None이면 기존처럼 전체 이력 반환(백업 등 날짜 무관 용도).
    exclude_managers: 참이면 제갈준/박성찬 담당 건을 SQL에서 제외(타창고매출현황
    전용 규칙 — 백업 등 다른 용도는 그대로 전체 포함해야 하므로 기본값 False).

    미리보기(2026-08-24, _preview=True): 출고일이 잡혀있지만 아직 오늘이 안
    돼서 migrate_due_reservations_to_outbound()로 outbound에 안 넘어간 ACTIVE
    예약도 같이 내려준다 — 예약현황엔 그대로 남기고 타창고매출현황에서 날짜별로
    미리 조회만 가능하게 하려는 용도. 프론트가 실제 노출 여부(관리자+8001)를
    판단하므로 여기서는 항상 같이 내려준다."""
    with conn.cursor() as cur:
        where = ["status IN ('ACTIVE','COMPLETED','CANCEL')"]
        params: list = []
        if date:
            where.append("출고일=%s")
            params.append(date)
        if exclude_managers:
            where.append(f"홀딩 NOT IN {_SALES_HIDDEN_MANAGERS}")
        cur.execute(
            "SELECT id, pk, 수량, 원수량, 홀딩 AS 담당자, 메모 AS 거래처, 홀딩일자, 출고일, status, 전달사항, 등록, 비고, 수량내림, 수정자, 전표, 배송취소, "
            "상품명, 브랜드, 창고, BL, ESTNO, 등급 "
            f"FROM outbound WHERE {' AND '.join(where)} ORDER BY 홀딩일자 DESC",
            params,
        )
        outbound_rows = cur.fetchall()

        preview_rows = []
        for hr_table in ("holding_records", "azy_holding_records"):
            where2 = ["status='ACTIVE'", "출고일 != ''"]
            params2: list = []
            if date:
                where2.append("출고일=%s")
                params2.append(date)
            if exclude_managers:
                where2.append(f"홀딩 NOT IN {_SALES_HIDDEN_MANAGERS}")
            cur.execute(
                f"SELECT id, pk, 수량, 홀딩 AS 담당자, 메모 AS 거래처, 홀딩일자, 출고일, 전달사항, 비고, 등록, 수정자, 수량내림, 원수량 "
                f"FROM {hr_table} WHERE {' AND '.join(where2)}",
                params2,
            )
            preview_rows.extend(cur.fetchall())

    pks = {r["pk"] for r in outbound_rows} | {r["pk"] for r in preview_rows}
    info_by_pk = _bulk_product_join(conn, pks)

    result = []
    for row in outbound_rows:
        info = info_by_pk.get(row["pk"])
        result.append({**row, **(info or {}), "_preview": False})
    for row in preview_rows:
        info = info_by_pk.get(row["pk"])
        if not info:
            continue
        result.append({
            **row, **info, "status": "ACTIVE",
            "전표": None, "배송취소": None,
            "_preview": True,
        })
    return result


_SALES_COLS = ("순서", "거래처", "상품명", "브랜드", "등급", "ESTNO", "수량", "단가", "BL", "창고", "비고", "배송", "메모")
_SALES_CHECKBOXES = ("출고", "계근", "상치", "전표", "배송취소")
_SALES_NUMERIC = ("수량", "단가")


def get_order_sheet_rows(conn) -> list[dict]:
    """발주장(2026-08-24) — 2026-09-08부터 outbound가 아니라 독립된 sales
    테이블에서 직접 읽는다(사용자 요청: 발주장을 출고/재고 매칭과 완전히
    분리된 별도 수기 기록장으로 만듦). 담당자/부서 개념은 2026-09-08에 완전히
    빠짐. "순서" 컬럼은 사용자가 자유롭게 입력하는 텍스트일 뿐 실제 정렬과는
    무관(2026-09-08 사용자 지정) — 실제 행 순서는 마우스 드래그로 바꾸는
    "정렬순서"(정수, 화면엔 안 보임)로 관리하고 프론트에서 그 값으로 정렬."""
    with conn.cursor() as cur:
        cur.execute("SELECT * FROM sales")
        return cur.fetchall()


def create_sale(conn, fields: dict) -> str:
    """발주장 CRUD(2026-09-08) — sales 테이블에 새 행 추가. 재고/예약 매칭이
    전혀 없는 순수 수기 기록이라 outbound의 create_outbound_manual과 달리
    pk/status 같은 필드가 아예 없다. 출고/계근/상치/전표/배송취소 체크박스는
    생성 시점엔 항상 기본값(0)이라 여기 포함하지 않는다. 새 행은 정렬순서
    맨 뒤(현재 최댓값+1)에 붙는다."""
    import uuid
    new_id = uuid.uuid4().hex
    values = tuple(
        int(fields.get(c) or 0) if c in _SALES_NUMERIC else (fields.get(c) or "")
        for c in _SALES_COLS
    )
    # 출고일은 화면엔 안 보이지만(2026-09-08, 오늘 것만 걸러 보여주는 필터
    # 용도로 내부적으로만 유지) 안 주면 오늘로 기본값.
    출고일 = fields.get("출고일") or _today_iso()
    cols = ", ".join(f"`{c}`" for c in _SALES_COLS)
    placeholders = ", ".join(["%s"] * len(_SALES_COLS))
    with conn.cursor() as cur:
        cur.execute("SELECT COALESCE(MAX(정렬순서), -1) + 1 AS next FROM sales")
        정렬순서 = cur.fetchone()["next"]
        cur.execute(
            f"INSERT INTO sales (id, {cols}, 출고일, 정렬순서) VALUES (%s, {placeholders}, %s, %s)",
            (new_id, *values, 출고일, 정렬순서),
        )
    return new_id


def update_sale(conn, sale_id: str, updates: dict) -> bool:
    """발주장 CRUD(2026-09-08) — 부분 수정. _SALES_COLS + 출고/계근/상치/전표/
    배송취소 체크박스 + 출고일만 허용(그 외 키는 조용히 무시). 정렬순서는
    reorder_sales로만 바뀐다(여러 행을 한 번에 다시 매겨야 해서)."""
    allowed = set(_SALES_COLS) | set(_SALES_CHECKBOXES) | {"출고일"}
    set_cols, params = [], []
    for k, v in updates.items():
        if k not in allowed:
            continue
        set_cols.append(f"`{k}`=%s")
        params.append(int(v or 0) if k in _SALES_NUMERIC or k in _SALES_CHECKBOXES else v)
    if not set_cols:
        return False
    params.append(sale_id)
    with conn.cursor() as cur:
        cur.execute(f"UPDATE sales SET {', '.join(set_cols)} WHERE id=%s", params)
        return cur.rowcount > 0


def reorder_sales(conn, ordered_ids: list[str]) -> None:
    """발주장 행 마우스 드래그 순서 변경(2026-09-08 사용자 요청) — 화면에 보이던
    행들의 새 순서를 그대로 받아 0부터 정렬순서를 다시 매긴다. 필터링돼서
    화면에 안 보이던 다른 행들의 정렬순서는 건드리지 않는다."""
    with conn.cursor() as cur:
        for i, sale_id in enumerate(ordered_ids):
            cur.execute("UPDATE sales SET 정렬순서=%s WHERE id=%s", (i, sale_id))


def get_all_clients(conn) -> list[dict]:
    """발주장 "거래처" 자동완성(2026-09-08) — client 테이블(담당자=employees.id,
    거래처명)에 employees.부서를 조인해서 반환. 프론트가 로그인한 사용자의
    부서로 필터링해서 자기 부서 거래처만 자동완성 후보로 보여준다."""
    with conn.cursor() as cur:
        cur.execute("SELECT c.거래처명, e.부서 FROM client c JOIN employees e ON e.id = c.담당자")
        return cur.fetchall()


def delete_sale(conn, sale_id: str) -> dict | None:
    """발주장 CRUD(2026-09-08) — 행 삭제. undo 복원용으로 삭제 전 행을 반환."""
    with conn.cursor() as cur:
        cur.execute("SELECT * FROM sales WHERE id=%s", (sale_id,))
        row = cur.fetchone()
        if not row:
            return None
        cur.execute("DELETE FROM sales WHERE id=%s", (sale_id,))
        return row


def _inv_table_for_pk(cur, pk: str):
    """pk가 소속된 재고 테이블 이름("inventory" 또는 "azy_inventory") 반환,
    둘 다 없으면 None."""
    for t in ("inventory", "azy_inventory"):
        cur.execute(f"SELECT id FROM {t} WHERE id=%s OR pk=%s", (pk, pk))
        if cur.fetchone():
            return t
    return None


def update_outbound(conn, rec_id: str, updates: dict) -> bool:
    """outbound 행 수정 — 수량/출고일/거래처를 부분 수정 가능. 출고일을 오늘이
    아닌 날짜로 바꾸면 원래 창고에 맞는 예약 테이블로 다시 이동(원본 삭제 후
    INSERT). 수량을 늘릴 땐 이 항목을 뺀 "같은 pk의 다른 outbound 합계 +
    ACTIVE 예약 합계" 기준 가용재고를 넘을 수 없다(둘 다 같은 재고를 두고
    경합하는 커밋이라 같이 봐야 정확함).

    수량이 바뀌면 원래 갈라져 나온 예약(register_outbound_from_reservation이
    떼어낸 그 예약 — cancel_outbound와 동일한 자연키로 매칭)과 그 차이만큼
    주고받는다(2026-08-18) — 늘리면 매칭 예약에서 그만큼 더 끌어오고, 줄이면
    그만큼 매칭 예약에 돌려준다(매칭이 없으면 cancel_outbound의 부분취소처럼
    새 예약으로 되살림). 안 그러면 매번 수정할 때마다 예약 풀과 무관하게 그냥
    더해지고 빠지는 것처럼 보여 혼란을 준다(신우냉장/CS 등 파트너 창고 출고량
    조정 시 보고된 문제). 늘리는 쪽은 매칭 예약의 남은 수량을 넘을 수 없다 —
    예약보다 많이 출고할 순 없다는 규칙이라 register_outbound_from_reservation
    과 동일하게 여기서도 막는다(2026-08-18, 예약 초과 출고 방지 요청)."""
    import uuid
    new_qty = updates.get("수량")
    if new_qty is not None and new_qty <= 0:
        raise ValueError("수량은 1 이상이어야 합니다")

    with conn.cursor() as cur:
        cur.execute("SELECT * FROM outbound WHERE id=%s AND status='ACTIVE' FOR UPDATE", (rec_id,))
        row = cur.fetchone()
        if not row:
            return False
        pk = row["pk"]

        moving_back = "출고일" in updates and updates["출고일"] != _today_iso()
        qty_delta = new_qty - int(row["수량"] or 0) if new_qty is not None else 0
        match = None

        if new_qty is not None and not moving_back:
            inv_table = _inv_table_for_pk(cur, pk)
            if not inv_table:
                raise ValueError("원본 재고를 찾을 수 없습니다")
            cur.execute(f"SELECT 재고 FROM {inv_table} WHERE id=%s OR pk=%s FOR UPDATE", (pk, pk))
            stock = int((cur.fetchone() or {}).get("재고") or 0)
            hr_table = "holding_records" if inv_table == "inventory" else "azy_holding_records"
            cur.execute(
                f"SELECT COALESCE(SUM(CASE WHEN 수량내림=1 AND (출고일 > CURDATE() OR (출고일 = CURDATE() AND CURTIME() < '08:00:00')) THEN COALESCE(원수량,수량) ELSE 수량 END),0) AS total FROM {hr_table} WHERE pk=%s AND status='ACTIVE' FOR UPDATE",
                (pk,),
            )
            hold_sum = int(cur.fetchone()["total"] or 0)
            cur.execute(
                "SELECT COALESCE(SUM(CASE WHEN 수량내림=1 AND (출고일 > CURDATE() OR (출고일 = CURDATE() AND CURTIME() < '08:00:00')) THEN COALESCE(원수량,수량) ELSE 수량 END),0) AS total FROM outbound WHERE pk=%s AND status='ACTIVE' AND id!=%s FOR UPDATE",
                (pk, rec_id),
            )
            outbound_sum = int(cur.fetchone()["total"] or 0)
            available = stock - hold_sum - outbound_sum
            if new_qty > available:
                raise ValueError(f"가용재고 부족(가용 {available}, 요청 {new_qty})")

            if qty_delta > 0:
                cur.execute(
                    f"SELECT id, 수량 FROM {hr_table} WHERE pk=%s AND status='ACTIVE' AND 홀딩=%s "
                    "AND 메모=%s AND 홀딩일자=%s FOR UPDATE",
                    (pk, row["홀딩"], row["메모"], row["홀딩일자"]),
                )
                match = cur.fetchone()
                match_qty = int(match["수량"] or 0) if match else 0
                if qty_delta > match_qty:
                    raise ValueError(f"예약 수량({match_qty})보다 많은 수량으로 늘릴 수 없습니다")

        merged = dict(row)
        if new_qty is not None:
            merged["수량"] = new_qty
        if "출고일" in updates:
            merged["출고일"] = updates["출고일"]
        if "거래처" in updates:
            merged["메모"] = updates["거래처"]
        if "전달사항" in updates:
            merged["전달사항"] = updates["전달사항"]

        if moving_back:
            inv_table = _inv_table_for_pk(cur, pk)
            if not inv_table:
                raise ValueError("원본 재고를 찾을 수 없습니다")
            hr_table = "holding_records" if inv_table == "inventory" else "azy_holding_records"
            cols = ", ".join(f"`{c}`" for c in _RESERVATION_COLS)
            placeholders = ", ".join(["%s"] * len(_RESERVATION_COLS))
            cur.execute(
                f"INSERT INTO {hr_table} ({cols}) VALUES ({placeholders})",
                [merged.get(c) for c in _RESERVATION_COLS],
            )
            cur.execute("DELETE FROM outbound WHERE id=%s", (rec_id,))
            return True

        set_cols, params = [], []
        if new_qty is not None:
            set_cols.append("수량=%s"); params.append(new_qty)
        if "출고일" in updates:
            set_cols.append("출고일=%s"); params.append(updates["출고일"])
        if "거래처" in updates:
            set_cols.append("메모=%s"); params.append(updates["거래처"])
        if "전달사항" in updates:
            set_cols.append("전달사항=%s"); params.append(updates["전달사항"])
        if "비고" in updates:
            set_cols.append("비고=%s"); params.append(updates["비고"])
        if not set_cols:
            return False
        cur.execute(f"UPDATE outbound SET {', '.join(set_cols)} WHERE id=%s", (*params, rec_id))

        if qty_delta != 0:
            if qty_delta > 0:
                # match/한도는 위에서 이미 검증됨 — 여기선 실제로 옮기기만 함
                if match:
                    if qty_delta == int(match["수량"] or 0):
                        cur.execute(f"DELETE FROM {hr_table} WHERE id=%s", (match["id"],))
                    else:
                        cur.execute(f"UPDATE {hr_table} SET 수량=수량-%s WHERE id=%s", (qty_delta, match["id"]))
            else:
                give_back = -qty_delta
                cur.execute(
                    f"SELECT id, 수량 FROM {hr_table} WHERE pk=%s AND status='ACTIVE' AND 홀딩=%s "
                    "AND 메모=%s AND 홀딩일자=%s FOR UPDATE",
                    (pk, row["홀딩"], row["메모"], row["홀딩일자"]),
                )
                match = cur.fetchone()
                if match:
                    cur.execute(f"UPDATE {hr_table} SET 수량=수량+%s WHERE id=%s", (give_back, match["id"]))
                else:
                    # id는 반드시 새로 발급한다(2026-09-07 장애와 동일한 패턴) — 이
                    # outbound 행(rec_id)은 수량만 줄어들 뿐 그대로 살아있는데, 여기서
                    # row["id"](=rec_id)를 그대로 쓰면 outbound와 holding_records에
                    # 같은 id가 동시에 ACTIVE로 존재하게 돼 나중에 이 예약 출고일이
                    # 다시 오늘이 될 때 migrate_due_reservations_to_outbound가 PRIMARY
                    # KEY 충돌로 타창고매출현황 전체를 죽인다.
                    revived = dict(row)
                    revived["id"] = uuid.uuid4().hex
                    revived["수량"] = give_back
                    revived["출고일"] = ""
                    cols = ", ".join(f"`{c}`" for c in _RESERVATION_COLS)
                    placeholders = ", ".join(["%s"] * len(_RESERVATION_COLS))
                    cur.execute(
                        f"INSERT INTO {hr_table} ({cols}) VALUES ({placeholders})",
                        [revived.get(c) for c in _RESERVATION_COLS],
                    )
        if "비고" in updates:
            _apply_bigo_stock_release(cur, "outbound", rec_id)
        return True


def cancel_outbound(conn, rec_id: str, delete: bool = False) -> bool:
    """outbound 취소(2026-08-14 재설계, 2026-08-18 삭제 옵션 추가, 2026-09-04
    타창고매출현황에 취소선으로 남기도록 변경) — 기본은 예약으로 되돌린다(부분/
    전량 둘 다). 원래 예약이 일부만 떼어져 나온 거면(register_outbound_from_
    reservation) 남아있는 그 예약에 수량을 합치고, 원래 예약이 통째로 옮겨진
    거였거나("추가" 버튼으로 직접 만든 경우 포함) 합칠 대상이 없으면 새 ACTIVE
    예약으로 부활시킨다. delete=True면 예약으로 되돌리지 않고 그냥 소진 처리.
    둘 다 outbound 행 자체는 물리 삭제하지 않고 status='CANCEL'로 남긴다 —
    get_all_outbound가 CANCEL도 같이 내려주고, 프론트가 취소선으로 표시한다
    (되돌리기든 삭제든 타창고매출현황에서 사라지지 않고 흔적이 남아야 한다는
    사용자 요청).

    합칠 대상 찾기는 FK가 없어서 자연키로 한다: 같은 pk + 담당자(홀딩) +
    거래처(메모) + 홀딩일자를 가진 ACTIVE 예약 — register_outbound_from_
    reservation이 원본 행을 그대로 복사해서 만들기 때문에(거래처를 새로
    지정하지 않았다면) 이 조합이 같으면 같은 원본에서 나온 걸로 본다."""
    import uuid
    with conn.cursor() as cur:
        cur.execute("SELECT * FROM outbound WHERE id=%s AND status='ACTIVE' FOR UPDATE", (rec_id,))
        row = cur.fetchone()
        if not row:
            return False
        if delete:
            cur.execute("UPDATE outbound SET status='CANCEL' WHERE id=%s", (rec_id,))
            return True
        pk = row["pk"]
        inv_table = _inv_table_for_pk(cur, pk)
        if not inv_table:
            raise ValueError("원본 재고를 찾을 수 없습니다")
        hr_table = "holding_records" if inv_table == "inventory" else "azy_holding_records"

        cur.execute(
            f"SELECT id FROM {hr_table} WHERE pk=%s AND status='ACTIVE' AND 홀딩=%s "
            "AND 메모=%s AND 홀딩일자=%s FOR UPDATE",
            (pk, row["홀딩"], row["메모"], row["홀딩일자"]),
        )
        match = cur.fetchone()
        if match:
            cur.execute(f"UPDATE {hr_table} SET 수량=수량+%s WHERE id=%s", (row["수량"], match["id"]))
            cur.execute("UPDATE outbound SET status='CANCEL' WHERE id=%s", (rec_id,))
            return True

        # 출고일을 그대로 두면(outbound 행은 항상 출고일=오늘) 되살린 예약이
        # 다음 /api/outbound 조회 때 migrate_due_reservations_to_outbound에
        # 바로 다시 걸려서 outbound로 튕겨 돌아간다 — 취소가 취소가 안 되는
        # 꼴이라 출고일을 비워서 예약 단계로 확실히 내려놓는다.
        #
        # id는 반드시 새로 발급한다(2026-09-07 장애 수정) — outbound 행은
        # status='CANCEL'로 영구 보존되는데(2026-09-04 취소선 표시 변경) 예전
        # 코드가 그 id를 그대로 재사용해서 되살렸다. 되살린 예약이 나중에
        # 다시 출고일=오늘이 되면 migrate_due_reservations_to_outbound가 같은
        # id로 outbound에 INSERT하려다 PRIMARY KEY 충돌로 타창고매출현황
        # 전체가 500 에러로 죽었다(실제 장애, id 076023be...). outbound.id는
        # 그 행의 평생 고유키라 절대 재사용하면 안 된다.
        revived = dict(row)
        revived["id"] = uuid.uuid4().hex
        revived["출고일"] = ""
        cols = ", ".join(f"`{c}`" for c in _RESERVATION_COLS)
        placeholders = ", ".join(["%s"] * len(_RESERVATION_COLS))
        cur.execute(
            f"INSERT INTO {hr_table} ({cols}) VALUES ({placeholders})",
            [revived.get(c) for c in _RESERVATION_COLS],
        )
        cur.execute("UPDATE outbound SET status='CANCEL' WHERE id=%s", (rec_id,))
        return True


def reactivate_outbound(conn, rec_id: str) -> bool:
    """타창고매출현황 "취소 해제"(2026-09-07 사용자 요청 — 창고이동 탭의 취소
    체크 해제와 동일한 개념). status=CANCEL인 행을 다시 ACTIVE로 되살린다.
    취소돼 있던 사이 그 재고가 다른 예약/출고에 쓰였을 수 있어
    _reactivate_cancelled_reservation과 동일하게 가용재고를 다시 검사한다 —
    부족하면 ValueError. pk가 없는(재고 매칭 없이 수동 추가된) 행은 애초에
    실재고를 깎는 게 아니라서 검사 없이 바로 되살린다."""
    with conn.cursor() as cur:
        cur.execute("SELECT * FROM outbound WHERE id=%s AND status='CANCEL' FOR UPDATE", (rec_id,))
        row = cur.fetchone()
        if not row:
            return False
        pk = row.get("pk")
        qty = int(row["수량"] or 0)
        if pk:
            inv_table = _inv_table_for_pk(cur, pk)
            if inv_table:
                hr_table = "holding_records" if inv_table == "inventory" else "azy_holding_records"
                cur.execute(f"SELECT 재고 FROM {inv_table} WHERE id=%s OR pk=%s FOR UPDATE", (pk, pk))
                src = cur.fetchone()
                stock = int((src or {}).get("재고") or 0)
                cur.execute(
                    f"SELECT COALESCE(SUM(CASE WHEN 수량내림=1 AND (출고일 > CURDATE() OR (출고일 = CURDATE() AND CURTIME() < '08:00:00')) THEN COALESCE(원수량,수량) ELSE 수량 END),0) AS total FROM {hr_table} WHERE pk=%s AND status='ACTIVE' FOR UPDATE",
                    (pk,),
                )
                active_sum = int(cur.fetchone()["total"] or 0)
                cur.execute(
                    "SELECT COALESCE(SUM(CASE WHEN 수량내림=1 AND (출고일 > CURDATE() OR (출고일 = CURDATE() AND CURTIME() < '08:00:00')) THEN COALESCE(원수량,수량) ELSE 수량 END),0) AS total FROM outbound WHERE pk=%s AND status='ACTIVE' AND id!=%s FOR UPDATE",
                    (pk, rec_id),
                )
                outbound_sum = int(cur.fetchone()["total"] or 0)
                available = stock - active_sum - outbound_sum
                if qty > available:
                    raise ValueError(f"가용재고 부족(가용 {available}, 필요 {qty}) — 취소를 되돌릴 수 없습니다")
        cur.execute("UPDATE outbound SET status='ACTIVE' WHERE id=%s", (rec_id,))
        return True


def toggle_outbound_complete(conn, rec_id: str) -> str:
    """타창고매출현황 "출고완료" 버튼 토글(2026-08-14) — status를 ACTIVE↔COMPLETED로
    뒤집는다. CANCEL(출고취소)과 달리 COMPLETED여도 get_all_outbound에는 계속
    나온다(화면에서 회색 배경 + 출고변경/출고취소 버튼 숨김으로만 구분).
    등록완료 체크가 전제조건이던 신우냉장/CS 창고 한정 로직은 폐지(2026-08-25) —
    등록 체크박스는 형태만 남고 출고완료를 막지 않는다. 반환값은 바뀐 뒤의 status."""
    with conn.cursor() as cur:
        cur.execute("SELECT status FROM outbound WHERE id=%s FOR UPDATE", (rec_id,))
        row = cur.fetchone()
        if not row or row["status"] not in ("ACTIVE", "COMPLETED"):
            raise ValueError("항목을 찾을 수 없거나 이미 취소됨")
        new_status = "COMPLETED" if row["status"] == "ACTIVE" else "ACTIVE"
        cur.execute("UPDATE outbound SET status=%s WHERE id=%s", (new_status, rec_id))
        return new_status


def toggle_outbound_stock_release(conn, rec_id: str) -> bool:
    """타창고매출현황 "내림" 버튼 토글(2026-08-24, 재설계) — 실재고(inventory/
    azy_inventory.재고)는 안 건드린다. 대신 이 출고 행 자체의 수량을 0으로
    내렸다가(처음 누름) 되돌린다(다시 누름) — 가용재고 = 재고 − 예약합계 −
    ACTIVE 출고합계 계산에서 이 건이 빠지게/다시 잡히게 하는 효과.
    "출고완료"(toggle_outbound_complete)와 별개 개념 — 완료는 담당자가 서류상
    절차를 끝냈다는 표시일 뿐이고 수량도 안 건드린다. 반환값은 바뀐 뒤의
    수량내림 값."""
    with conn.cursor() as cur:
        cur.execute(
            "SELECT status, 수량, 원수량, 수량내림 FROM outbound WHERE id=%s FOR UPDATE",
            (rec_id,),
        )
        row = cur.fetchone()
        if not row or row["status"] not in ("ACTIVE", "COMPLETED"):
            raise ValueError("항목을 찾을 수 없거나 이미 취소됨")
        if row["수량내림"]:
            cur.execute(
                "UPDATE outbound SET 수량=%s, 원수량=NULL, 수량내림=0 WHERE id=%s",
                (row["원수량"], rec_id),
            )
            return False
        cur.execute(
            "UPDATE outbound SET 원수량=수량, 수량=0, 수량내림=1 WHERE id=%s",
            (rec_id,),
        )
        return True


def toggle_outbound_register(conn, rec_id: str, user_name: str = "") -> bool:
    """타창고매출현황 "수정중" 체크박스 토글(2026-08-18, 2026-08-25 이름 변경 +
    체크한 사람 기록 추가) — outbound.등록을 뒤집는다. 켜질 때 누가 체크했는지
    (user_name)를 수정자 컬럼에 같이 저장 — 행 색을 "지금 보고 있는 사람"이
    아니라 "실제로 체크한 사람" 기준으로 모든 사용자에게 동일하게 보여주기
    위함(2026-08-25, 로그인한 사람 기준으로 잘못 구현했던 버그 수정). 끌 때는
    수정자를 비운다. 반환값은 바뀐 뒤의 값."""
    with conn.cursor() as cur:
        cur.execute("SELECT 등록 FROM outbound WHERE id=%s AND status IN ('ACTIVE','COMPLETED') FOR UPDATE", (rec_id,))
        row = cur.fetchone()
        if not row:
            raise ValueError("항목을 찾을 수 없거나 이미 취소됨")
        new_value = 0 if row["등록"] else 1
        수정자 = user_name if new_value else ""
        cur.execute("UPDATE outbound SET 등록=%s, 수정자=%s WHERE id=%s", (new_value, 수정자, rec_id))
        return bool(new_value)


def toggle_outbound_slip(conn, rec_id: str) -> bool:
    """발주장(특판팀 전용, 2026-08-26) "전표" 체크박스 토글 — 배송 전표를
    발행했는지만 표시하는 서류상 체크로, 실제 출고/재고 로직과는 무관.
    반환값은 바뀐 뒤의 값."""
    with conn.cursor() as cur:
        cur.execute("SELECT 전표 FROM outbound WHERE id=%s AND status IN ('ACTIVE','COMPLETED') FOR UPDATE", (rec_id,))
        row = cur.fetchone()
        if not row:
            raise ValueError("항목을 찾을 수 없거나 이미 취소됨")
        new_value = 0 if row["전표"] else 1
        cur.execute("UPDATE outbound SET 전표=%s WHERE id=%s", (new_value, rec_id))
        return bool(new_value)


def toggle_outbound_delivery_cancel(conn, rec_id: str) -> bool:
    """발주장(특판팀 전용, 2026-08-26) "취소" 체크박스 토글 — 배송 취소 여부를
    표시하는 서류상 체크. status 기반 실제 취소(cancel_outbound)와는 별개의
    독립적인 플래그. 반환값은 바뀐 뒤의 값."""
    with conn.cursor() as cur:
        cur.execute("SELECT 배송취소 FROM outbound WHERE id=%s AND status IN ('ACTIVE','COMPLETED') FOR UPDATE", (rec_id,))
        row = cur.fetchone()
        if not row:
            raise ValueError("항목을 찾을 수 없거나 이미 취소됨")
        new_value = 0 if row["배송취소"] else 1
        cur.execute("UPDATE outbound SET 배송취소=%s WHERE id=%s", (new_value, rec_id))
        return bool(new_value)


def use_outbound(conn, rec_id: str, use_qty: int) -> bool:
    """outbound 사용완료(부분/전체) — 예약의 use_reservation과 동일 패턴."""
    if use_qty <= 0:
        raise ValueError("사용 수량은 1 이상이어야 합니다")
    from datetime import datetime
    from zoneinfo import ZoneInfo
    now = datetime.now(ZoneInfo("Asia/Seoul")).strftime("%Y-%m-%d %H:%M:%S")
    with conn.cursor() as cur:
        cur.execute("SELECT 수량 FROM outbound WHERE id=%s AND status='ACTIVE' FOR UPDATE", (rec_id,))
        row = cur.fetchone()
        if not row:
            return False
        remaining = int(row["수량"] or 0)
        if use_qty > remaining:
            raise ValueError(f"수량({remaining})보다 많이 사용 완료할 수 없습니다")
        if use_qty == remaining:
            cur.execute("UPDATE outbound SET status='COMPLETED', released_at=%s WHERE id=%s", (now, rec_id))
        else:
            cur.execute("UPDATE outbound SET 수량=수량-%s WHERE id=%s", (use_qty, rec_id))
        return True


def upsert_azy_holding_record(conn, rec: dict):
    cols = ["id","pk","BL","ESTNO","등급","수량","홀딩","출고일","메모","uid","홀딩일자"]
    placeholders = ", ".join(["%s"] * len(cols))
    col_names    = ", ".join([f"`{c}`" for c in cols])
    update_part  = ", ".join([f"`{c}`=VALUES(`{c}`)" for c in cols if c != "id"])
    sql = (f"INSERT INTO azy_holding_records ({col_names}) VALUES ({placeholders}) "
           f"ON DUPLICATE KEY UPDATE {update_part}")
    with conn.cursor() as cur:
        cur.execute(sql, [_hr_val(c, rec) for c in cols])


def delete_azy_holding_record(conn, rec_id: str):
    with conn.cursor() as cur:
        cur.execute("DELETE FROM azy_holding_records WHERE id=%s", (rec_id,))


def get_azy_holding_sum(conn) -> dict:
    """pk → ACTIVE 예약 수량 합계 (azy_holding_records 기준)."""
    with conn.cursor() as cur:
        cur.execute("SELECT pk, SUM(CASE WHEN 수량내림=1 AND (출고일 > CURDATE() OR (출고일 = CURDATE() AND CURTIME() < '08:00:00')) THEN COALESCE(원수량,수량) ELSE 수량 END) as total FROM azy_holding_records WHERE pk != '' AND status='ACTIVE' GROUP BY pk")
        return {row["pk"]: int(row["total"] or 0) for row in cur.fetchall()}


# ── 변경 이력(changes_log) ───────────────────────────────────
# 사용자가 inventory/azy_inventory 행을 삽입/수정/삭제/홀딩할 때마다 한 줄씩 기록.
# 2달 지난 기록은 쌓아두지 않고 쓸 때마다 같이 정리(별도 배치 없이 자연히 롤링 삭제).
def log_change(conn, uid: str, target_table: str, target_id: str, action: str):
    # 매달 1일 자정에 pipeline/scheduler.py의 reset_changes_log 잡이 통째로 비움 —
    # 여기서는 롤링 삭제 없이 그냥 쌓기만 한다
    with conn.cursor() as cur:
        cur.execute(
            "INSERT INTO changes_log (uid, target_table, target_id, action) VALUES (%s,%s,%s,%s)",
            (uid or "", target_table, target_id, action)
        )


# ── 활동 로그(activity_log, 2026-08-18) ───────────────────────
# changes_log와 별개 테이블 — changes_log는 재고장 표의 "업데이트 탭"용으로 매달
# 초기화되는 짧은 최근 활동 목록이고, activity_log는 사이트 전체 CRUD(예약/출고
# 포함)를 사용자 id 필수로 남기는 감사 로그. before/after는 JSON 스냅샷 — 어떤
# 필드가 바뀌었는지 나중에 굳이 스키마 안 건드리고 그대로 대조할 수 있게.
import json as _json

def log_activity(conn, user_id: str, action: str, table_name: str, record_id: str,
                  before: dict | None = None, after: dict | None = None,
                  summary: str = "", user_name: str = "") -> None:
    if not user_id:
        raise ValueError("activity_log는 user_id가 필수입니다")
    with conn.cursor() as cur:
        cur.execute(
            "INSERT INTO activity_log (user_id, user_name, action, table_name, record_id, "
            "before_json, after_json, summary) VALUES (%s,%s,%s,%s,%s,%s,%s,%s)",
            (
                user_id, user_name or "", action, table_name, str(record_id),
                _json.dumps(before, ensure_ascii=False, default=str) if before is not None else None,
                _json.dumps(after, ensure_ascii=False, default=str) if after is not None else None,
                summary,
            ),
        )


# ── 전략단가(price, 2026-08-19) ────────────────────────────────
# id는 이 테이블에 원래 없었는데(기존 행 0건이라 안전하게) 수정/추가 기능을
# 지원하려고 VARCHAR PRIMARY KEY로 추가함 — 나머지 테이블(inventory/outbound
# 등)과 동일한 UUID hex 컨벤션.
_PRICE_COLS = ("분류", "브랜드", "품목", "등급/포장", "EST", "창고/비고", "평중", "도매가", "전략가", "업데이트일자")

def get_all_prices(conn) -> list[dict]:
    cols = ", ".join(f"`{c}`" for c in _PRICE_COLS)
    with conn.cursor() as cur:
        cur.execute(f"SELECT id, {cols} FROM price ORDER BY 분류, 브랜드, 품목")
        return cur.fetchall()


def create_price(conn, row: dict) -> str:
    import uuid
    new_id = uuid.uuid4().hex
    cols = ", ".join(f"`{c}`" for c in _PRICE_COLS)
    placeholders = ", ".join(["%s"] * len(_PRICE_COLS))
    with conn.cursor() as cur:
        cur.execute(
            f"INSERT INTO price (id, {cols}) VALUES (%s, {placeholders})",
            [new_id, *[row.get(c) for c in _PRICE_COLS]],
        )
    return new_id


def update_price(conn, price_id: str, updates: dict) -> bool:
    fields = {k: v for k, v in updates.items() if k in _PRICE_COLS}
    if not fields:
        return False
    set_clause = ", ".join(f"`{k}`=%s" for k in fields)
    with conn.cursor() as cur:
        cur.execute(f"UPDATE price SET {set_clause} WHERE id=%s", (*fields.values(), price_id))
        return cur.rowcount > 0


def delete_price(conn, price_id: str) -> bool:
    with conn.cursor() as cur:
        cur.execute("DELETE FROM price WHERE id=%s", (price_id,))
        return cur.rowcount > 0


# =========================
# 창고이동 탭(2026-09-04, 관리자+8001 테스트 기능) — 재고장에서 상품을 선택해
# "이동" 버튼으로 등록하는 수동 기록. 등록과 동시에 이동 수량만큼 예약도 같이
# 잡는다(2026-09-04 사용자 요청, warehouse_moves.예약id로 연결) — 가용재고가
# 부족하면 create_reservation이 실패하고 그대로 이동 등록도 막는다. 총중량
# (수량×평중)은 저장하지 않고 조회 시 프론트가 매번 계산.
_MOVE_COLS = (
    "재고", "배차자", "이동일자", "상품명", "브랜드", "등급", "ESTNO", "수량", "BL", "매입처",
    "창고", "이동창고", "실중량", "담당자", "매출처", "수정사항", "평중", "비고",
    "수량내림", "원수량", "처리", "취소", "예약id", "예약소유", "원본예약id", "등록자", "등록일",
)

def get_all_warehouse_moves(conn) -> list[dict]:
    cols = ", ".join(f"`{c}`" for c in _MOVE_COLS)
    with conn.cursor() as cur:
        cur.execute(f"SELECT id, pk, {cols} FROM warehouse_moves ORDER BY 등록일 DESC")
        return cur.fetchall()


def _move_client_label(이동창고: str | None, 배차자: str | None, 매출처: str | None) -> str:
    """예약/출고 상세 거래처 칸 표시(2026-09-04 사용자 지정) — 이동창고=곤지암이면
    "곤지암 이고", 아니면(곤지암이 아닌 다른 이동창고) 배차자=새벽일 때만 "새벽 OO",
    그 외엔 이동창고 이름 그대로. create_warehouse_move/create_warehouse_move_
    from_reservation 둘 다 씀."""
    이동창고 = 이동창고 or ""
    배차자 = 배차자 or ""
    if 이동창고 == "곤지암":
        label = "곤지암 이고"
    elif 배차자 == "새벽":
        label = f"새벽 {이동창고}".strip()
    else:
        label = 이동창고
    return f"{label} {매출처 or ''}".strip()


def create_warehouse_move(conn, row: dict) -> dict:
    """이동 등록 + 예약 동시 생성(2026-09-04). 재고 매칭(create_reservation)엔
    상품명/브랜드/등급/ESTNO/BL/창고/상태/유통기한/평중이 정확히 일치해야 하므로
    row에 전부 같이 넘어와야 한다(재고장 원본 행의 값 그대로) — 평중이 빠져있던
    버그로 평중이 0이 아닌 모든 상품의 창고이동 등록이 "재고 매칭 0건"으로
    실패하고 있었음(2026-09-16 발견, create_reservation에 평중 매칭 조건이
    2026-09-07에 추가된 뒤 이 함수는 안 맞춰져 있었음).
    예약이 실패(가용재고 부족 등)하면 ValueError가 그대로 올라가 이동 등록도
    안 된다 — 호출부(API)가 400으로 변환."""
    import uuid
    from datetime import datetime
    from zoneinfo import ZoneInfo
    row = dict(row)
    row.setdefault("등록일", datetime.now(ZoneInfo("Asia/Seoul")).strftime("%Y.%m.%d %H:%M:%S"))
    row.setdefault("재고", 0)
    row.setdefault("처리", 0)
    row.setdefault("취소", 0)
    row.setdefault("수량내림", 0)

    client = _move_client_label(row.get("이동창고"), row.get("배차자"), row.get("매출처"))
    # 예약의 담당자(홀딩) — 담당자칸을 입력했으면 그 이름 그대로, 비워뒀으면
    # "제갈준"으로 디폴트(2026-09-17 사용자 요청). migrate_due_reservations_to_
    # outbound가 담당자 "제갈준"인 예약만 출고일이 와도 outbound로 안 넘기는
    # 예외를 이미 갖고 있어서(2026-08-26), 미지정 건은 이걸 타서 타창고매출현황에
    # 새지 않게 한다 — 담당자를 직접 지정한 건은 원래대로 출고일에 넘어간다.
    manager = (row.get("담당자") or "").strip() or "제갈준"
    reservation = create_reservation(conn, {
        "상품명": row.get("상품명"), "브랜드": row.get("브랜드", ""), "등급": row.get("등급", ""),
        "ESTNO": row.get("ESTNO", ""), "BL": row.get("BL"), "창고": row.get("창고"),
        "상태": row.get("상태", ""), "유통기한": row.get("유통기한", ""), "평중": row.get("평중"),
        "수량": row.get("수량"), "거래처": client, "담당자": manager,
        "출고일": row.get("이동일자", ""),
        "재고id": str(row.get("pk") or "").removeprefix("azy:"),  # 같은 조건 행이 여럿일 때 구분(2026-12-15)
    })
    row["예약id"] = reservation["id"]
    # 이 이동이 방금 새로 만든 예약이라 취소/수량변경이 그대로 예약에도 반영돼야
    # 함(예약소유=1, 기본값). 예약현황에서 기존 예약을 연결만 하는 경우는
    # create_warehouse_move_from_reservation이 0으로 따로 저장한다.
    row["예약소유"] = 1

    new_id = uuid.uuid4().hex
    cols = ", ".join(f"`{c}`" for c in _MOVE_COLS)
    placeholders = ", ".join(["%s"] * len(_MOVE_COLS))
    with conn.cursor() as cur:
        cur.execute(
            f"INSERT INTO warehouse_moves (id, pk, {cols}) VALUES (%s, %s, {placeholders})",
            [new_id, row.get("pk"), *[row.get(c) for c in _MOVE_COLS]],
        )
    return {"id": new_id, **{c: row.get(c) for c in _MOVE_COLS}}


def create_warehouse_move_manual(conn, row: dict) -> dict:
    """창고이동 "추가" 입력행(2026-09-04) — 재고 매칭도, 예약 생성도 하지 않고
    바로 warehouse_moves에 꽂는다. 실재고에 없는 타사 출고/기타 특이품 전용이라
    예약id/예약소유/원본예약id가 전부 비어있어 update_warehouse_move의 예약
    연동 로직(취소/수량 cascade)이 자연히 스킵된다. BL이 영문+숫자 조합인지는
    프론트에서 미리 막는다."""
    import uuid
    from datetime import datetime
    from zoneinfo import ZoneInfo
    row = dict(row)
    row.setdefault("등록일", datetime.now(ZoneInfo("Asia/Seoul")).strftime("%Y.%m.%d %H:%M:%S"))
    row.setdefault("재고", 0)
    row.setdefault("처리", 0)
    row.setdefault("취소", 0)
    row.setdefault("수량내림", 0)
    row.setdefault("예약소유", 0)
    row.setdefault("이동일자", _today_iso())

    new_id = uuid.uuid4().hex
    cols = ", ".join(f"`{c}`" for c in _MOVE_COLS)
    placeholders = ", ".join(["%s"] * len(_MOVE_COLS))
    with conn.cursor() as cur:
        cur.execute(
            f"INSERT INTO warehouse_moves (id, pk, {cols}) VALUES (%s, %s, {placeholders})",
            [new_id, None, *[row.get(c) for c in _MOVE_COLS]],
        )
    return {"id": new_id, **{c: row.get(c) for c in _MOVE_COLS}}


def delete_warehouse_move(conn, move_id: str) -> bool:
    """창고이동 "추가"(재고 매칭 없이 바로 등록, create_warehouse_move_manual)
    되돌리기 전용(2026-09-04) — 방금 만든 걸 취소가 아니라 아예 없었던 것으로
    되돌려야 하므로 그냥 행을 지운다. 연결된 예약(예약id)이 있으면(다른 흐름이
    이 함수를 재사용하게 될 경우를 대비) 그 예약도 같이 취소해 부작용 없이
    완전히 되돌린다."""
    with conn.cursor() as cur:
        cur.execute("SELECT 예약id FROM warehouse_moves WHERE id=%s", (move_id,))
        row = cur.fetchone()
        if not row:
            return False
        rec_id = row.get("예약id")
    if rec_id:
        cancel_reservation(conn, rec_id)
    with conn.cursor() as cur:
        cur.execute("DELETE FROM warehouse_moves WHERE id=%s", (move_id,))
        return cur.rowcount > 0


def create_warehouse_move_from_reservation(conn, rec_id: str, qty: int, move_fields: dict) -> dict:
    """예약현황의 "이동" 버튼(2026-09-04, 관리자+8001 테스트 기능) — 이미 있는
    ACTIVE 예약의 수량 중 일부/전체를 창고이동으로 등록한다. create_warehouse_
    move()와 달리 새 예약을 만들지 않는다: 전체 수량이면 그 예약을, 일부만이면
    register_outbound_from_reservation과 동일한 방식으로 분리한 새 예약을 그대로
    ACTIVE로 두고 warehouse_moves.예약id로 연결만 한다 — 예약소유=0으로 저장해서
    update_warehouse_move의 취소/수량 동기화가 이 예약엔 손대지 않는다(예약은
    이동 상태와 무관하게 그대로 ACTIVE 유지, 2026-09-04 사용자 확인).

    move_fields: {배차자, 이동일자, 이동창고, 등록자} — 담당자/매출처/상품 정보는
    예약(+조인된 재고 행)에서 그대로 가져온다(사용자 확인 — 새로 입력 안 받음)."""
    import uuid
    from datetime import datetime
    from zoneinfo import ZoneInfo

    src_rec = src_table = src_inv = None
    for hr_table, inv_table in (("holding_records", "inventory"), ("azy_holding_records", "azy_inventory")):
        with conn.cursor() as cur:
            cur.execute(f"SELECT * FROM {hr_table} WHERE id=%s AND status='ACTIVE' FOR UPDATE", (rec_id,))
            row = cur.fetchone()
            if not row:
                continue
            cur.execute(f"SELECT 상품명, 브랜드, 등급, ESTNO, BL, 창고, 평중 FROM {inv_table} WHERE id=%s", (row["pk"],))
            inv = cur.fetchone()
        src_rec, src_table, src_inv = row, hr_table, (inv or {})
        break
    if not src_rec:
        raise ValueError("예약을 찾을 수 없거나 이미 종료됨")

    remaining = int(src_rec["수량"] or 0)
    if qty <= 0 or qty > remaining:
        raise ValueError(f"이동 수량은 1~{remaining} 사이여야 합니다")

    # 원본예약id — 분리(일부만 이동)했을 때만 채운다. 나중에 이동 수량을 늘리거나
    # 줄이면 이 형제 예약(안 넘어간 나머지)에서 정확히 그만큼 떼오거나 돌려준다
    # (2026-09-04 사용자 요청 — "7개로 늘리면 나머지가 3개로 줄어야").
    sibling_id = None
    if qty == remaining:
        move_rec_id = rec_id
    else:
        new_rec_id = uuid.uuid4().hex
        with conn.cursor() as cur:
            new_row = dict(src_rec)
            new_row["id"] = new_rec_id
            new_row["수량"] = qty
            cols = ", ".join(f"`{c}`" for c in _RESERVATION_COLS)
            placeholders = ", ".join(["%s"] * len(_RESERVATION_COLS))
            cur.execute(
                f"INSERT INTO {src_table} ({cols}) VALUES ({placeholders})",
                [new_row.get(c) for c in _RESERVATION_COLS],
            )
            cur.execute(f"UPDATE {src_table} SET 수량=수량-%s WHERE id=%s", (qty, rec_id))
        move_rec_id = new_rec_id
        sibling_id = rec_id

    # 원본 예약의 담당자가 비어있을 때만 "제갈준"으로 채워 outbound 자동
    # 이관에서 제외한다 — 담당자가 이미 지정된 예약은 그대로 둔다(2026-09-17
    # 사용자 요청, create_warehouse_move와 동일 이유).
    if not (src_rec.get("홀딩") or "").strip():
        with conn.cursor() as cur:
            cur.execute(f"UPDATE {src_table} SET 홀딩='제갈준' WHERE id=%s", (move_rec_id,))

    row = dict(move_fields)
    row.update({
        "pk": src_rec["pk"],
        "상품명": src_inv.get("상품명"), "브랜드": src_inv.get("브랜드"), "등급": src_inv.get("등급"),
        "ESTNO": src_inv.get("ESTNO"), "BL": src_inv.get("BL"), "창고": src_inv.get("창고"),
        "평중": src_inv.get("평중"),
        "수량": qty,
        "담당자": src_rec.get("홀딩"), "매출처": src_rec.get("메모"),
        "예약id": move_rec_id, "예약소유": 0, "원본예약id": sibling_id,
    })
    row.setdefault("등록일", datetime.now(ZoneInfo("Asia/Seoul")).strftime("%Y.%m.%d %H:%M:%S"))
    row.setdefault("재고", 0)
    row.setdefault("처리", 0)
    row.setdefault("취소", 0)
    row.setdefault("수량내림", 0)

    new_id = uuid.uuid4().hex
    cols = ", ".join(f"`{c}`" for c in _MOVE_COLS)
    placeholders = ", ".join(["%s"] * len(_MOVE_COLS))
    with conn.cursor() as cur:
        cur.execute(
            f"INSERT INTO warehouse_moves (id, pk, {cols}) VALUES (%s, %s, {placeholders})",
            [new_id, row.get("pk"), *[row.get(c) for c in _MOVE_COLS]],
        )
    return {"id": new_id, **{c: row.get(c) for c in _MOVE_COLS}}


def _rebalance_split_reservation(conn, sibling_id: str, delta: int) -> None:
    """예약 분리 형제간 재분배(2026-09-04 사용자 요청) — "10개 중 5개 이동했다가
    7개로 늘리면 안 넘어간 나머지 5개가 3개로 줄어야" 한다는 요청. 분리 전 총량은
    이미 예약 생성 시점에 실재고로 검증됐으므로 늘어나는 쪽만큼 형제(원본 잔여)
    예약에서 그대로 떼오면 되고 실재고 가용성을 다시 확인할 필요가 없다 —
    delta>0(이동 쪽 증가)이면 형제에서 delta만큼 빼고, delta<0(이동 쪽 감소)이면
    형제에 -delta만큼 돌려준다. 형제가 정확히 0이 되면 예약 취소, 음수가 되면
    (형제보다 많이 가져가려 하면) ValueError로 막는다."""
    if delta == 0:
        return
    from datetime import datetime
    from zoneinfo import ZoneInfo
    for hr_table in ("holding_records", "azy_holding_records"):
        with conn.cursor() as cur:
            cur.execute(f"SELECT 수량 FROM {hr_table} WHERE id=%s AND status='ACTIVE' FOR UPDATE", (sibling_id,))
            row = cur.fetchone()
            if not row:
                continue
            new_qty = int(row["수량"] or 0) - delta
            if new_qty < 0:
                raise ValueError(f"남은 예약({row['수량']}개)보다 많이 이동으로 옮길 수 없습니다")
            if new_qty == 0:
                now = datetime.now(ZoneInfo("Asia/Seoul")).strftime("%Y-%m-%d %H:%M:%S")
                cur.execute(f"UPDATE {hr_table} SET status='CANCEL', released_at=%s WHERE id=%s", (now, sibling_id))
            else:
                cur.execute(f"UPDATE {hr_table} SET 수량=%s WHERE id=%s", (new_qty, sibling_id))
        return
    raise ValueError("원본 예약을 찾을 수 없습니다")


def _merge_split_reservation_into_sibling(conn, rec_id: str, sibling_id: str) -> None:
    """이동 취소 시 분리된 예약을 형제(원본 잔여)로 다시 합친다 — "가족 상봉"
    (2026-09-04 사용자 요청, "10개 중 5개 분리 이동 후 취소하면 5+5 두 건이 아니라
    다시 하나로 합쳐져야"). 분리된 예약의 현재 수량만큼 형제에 더해주고, 분리된
    예약 자체는 cancel_reservation으로 취소 처리(물리 삭제 대신 이력 보존)."""
    qty = None
    for hr_table in ("holding_records", "azy_holding_records"):
        with conn.cursor() as cur:
            cur.execute(f"SELECT 수량 FROM {hr_table} WHERE id=%s AND status='ACTIVE' FOR UPDATE", (rec_id,))
            row = cur.fetchone()
        if row:
            qty = int(row["수량"] or 0)
            break
    if qty is None:
        return  # 이미 취소돼 있으면 조용히 무시(중복 호출 방어)
    for hr_table in ("holding_records", "azy_holding_records"):
        with conn.cursor() as cur:
            cur.execute(f"SELECT id FROM {hr_table} WHERE id=%s AND status='ACTIVE' FOR UPDATE", (sibling_id,))
            found = cur.fetchone()
            if found:
                cur.execute(f"UPDATE {hr_table} SET 수량=수량+%s WHERE id=%s", (qty, sibling_id))
        if found:
            break
    cancel_reservation(conn, rec_id)


def _reactivate_split_reservation(conn, rec_id: str, sibling_id: str, qty: int) -> None:
    """이동 취소 해제 시 형제에서 다시 qty만큼 떼어내 분리 예약을 되살린다
    (2026-09-04, 위 합치기의 반대 방향 — 대칭 유지를 위해 같이 구현. 상봉했다가
    다시 갈라서는 셈). 형제 수량이 부족하면 ValueError로 막는다."""
    from datetime import datetime
    from zoneinfo import ZoneInfo
    took = False
    for hr_table in ("holding_records", "azy_holding_records"):
        with conn.cursor() as cur:
            cur.execute(f"SELECT 수량 FROM {hr_table} WHERE id=%s AND status='ACTIVE' FOR UPDATE", (sibling_id,))
            row = cur.fetchone()
            if not row:
                continue
            new_sibling_qty = int(row["수량"] or 0) - qty
            if new_sibling_qty < 0:
                raise ValueError(f"형제 예약 수량({row['수량']}개)보다 많이 되살릴 수 없습니다")
            if new_sibling_qty == 0:
                now = datetime.now(ZoneInfo("Asia/Seoul")).strftime("%Y-%m-%d %H:%M:%S")
                cur.execute(f"UPDATE {hr_table} SET status='CANCEL', released_at=%s WHERE id=%s", (now, sibling_id))
            else:
                cur.execute(f"UPDATE {hr_table} SET 수량=%s WHERE id=%s", (new_sibling_qty, sibling_id))
        took = True
        break
    if not took:
        raise ValueError("형제 예약을 찾을 수 없어 되살릴 수 없습니다")

    for hr_table in ("holding_records", "azy_holding_records"):
        with conn.cursor() as cur:
            cur.execute(f"SELECT id FROM {hr_table} WHERE id=%s AND status='CANCEL' FOR UPDATE", (rec_id,))
            found = cur.fetchone()
            if found:
                cur.execute(f"UPDATE {hr_table} SET status='ACTIVE', released_at='', 수량=%s WHERE id=%s", (qty, rec_id))
        if found:
            return
    raise ValueError("분리된 예약을 찾을 수 없습니다")


def _reactivate_cancelled_reservation(conn, rec_id: str, qty: int) -> bool:
    """창고이동 "취소" 체크를 해제하면 연결된 예약을 다시 살린다(2026-09-04 사용자
    요청). 취소돼 있던 사이 그 재고가 다른 예약에 쓰였을 수 있어 create_reservation과
    동일한 가용재고 검사를 다시 거친다 — 부족하면 ValueError로 막는다(되살리기
    실패, 이동 쪽 취소 해제도 같이 무산됨)."""
    for table, hr_table in (("inventory", "holding_records"), ("azy_inventory", "azy_holding_records")):
        with conn.cursor() as cur:
            cur.execute(f"SELECT pk FROM {hr_table} WHERE id=%s AND status='CANCEL' FOR UPDATE", (rec_id,))
            rec = cur.fetchone()
            if not rec:
                continue
            pk = rec["pk"]
            cur.execute(f"SELECT 재고 FROM {table} WHERE id=%s OR pk=%s FOR UPDATE", (pk, pk))
            src = cur.fetchone()
            if not src:
                raise ValueError("원본 재고를 찾을 수 없어 예약을 되살릴 수 없습니다")
            cur.execute(
                f"SELECT COALESCE(SUM(CASE WHEN 수량내림=1 AND (출고일 > CURDATE() OR (출고일 = CURDATE() AND CURTIME() < '08:00:00')) THEN COALESCE(원수량,수량) ELSE 수량 END),0) AS total FROM {hr_table} WHERE pk=%s AND status='ACTIVE' FOR UPDATE",
                (pk,),
            )
            active_sum = int(cur.fetchone()["total"] or 0)
            cur.execute(
                "SELECT COALESCE(SUM(CASE WHEN 수량내림=1 AND (출고일 > CURDATE() OR (출고일 = CURDATE() AND CURTIME() < '08:00:00')) THEN COALESCE(원수량,수량) ELSE 수량 END),0) AS total FROM outbound WHERE pk=%s AND status='ACTIVE' FOR UPDATE",
                (pk,),
            )
            outbound_sum = int(cur.fetchone()["total"] or 0)
            available = (src["재고"] or 0) - active_sum - outbound_sum
            if qty > available:
                raise ValueError(f"가용재고 부족(가용 {available}, 필요 {qty}) — 예약을 되살릴 수 없습니다")
            cur.execute(
                f"UPDATE {hr_table} SET status='ACTIVE', released_at='', 수량=%s WHERE id=%s",
                (qty, rec_id),
            )
            return True
    return False


def update_warehouse_move(conn, move_id: str, updates: dict) -> bool:
    """처리/취소 체크박스 토글, 각 칸 인라인 수정(2026-09-04). 취소를 체크/해제하면
    예약소유와 무관하게 연결된 예약(예약id)도 같이 취소/재생성한다. 수량을 바꾸면:
    분리(일부만 이동, 원본예약id 있음)된 건은 형제(안 넘어간 나머지) 예약과
    총량을 보존하며 재분배(2026-09-04 — "7개로 늘리면 나머지가 3개로 줄어야"
    요청, _rebalance_split_reservation), 분리 없이 전량 이동된 건은 기존처럼
    update_reservation의 가용재고 검사를 그대로 탄다. 비고에 값을 입력/삭제하면
    타창고매출현황의 비고와 동일하게 이 이동 행 자체의 수량도 내리고(원수량
    보존), 연결된 예약이 있으면 그 예약도 같이 내린다."""
    fields = {k: v for k, v in updates.items() if k in _MOVE_COLS}
    if not fields:
        return False

    need_move_row = "수량" in fields or "취소" in fields or "비고" in fields
    move_row = None
    if need_move_row:
        with conn.cursor() as cur:
            cur.execute("SELECT 예약id, 예약소유, 수량, 원본예약id FROM warehouse_moves WHERE id=%s", (move_id,))
            move_row = cur.fetchone()
    rec_id = move_row["예약id"] if move_row else None

    if rec_id:
        sibling_id = (move_row or {}).get("원본예약id")
        if "취소" in fields and fields["취소"]:
            if sibling_id:
                # 분리 이동 취소 = "가족 상봉"(2026-09-04): 형제로 다시 합친다.
                _merge_split_reservation_into_sibling(conn, rec_id, sibling_id)
            else:
                cancel_reservation(conn, rec_id)
        elif "취소" in fields and not fields["취소"]:
            # 수량도 같이 바뀌는 경우는 없지만(체크박스 단독 토글) 방어적으로
            # fields의 수량을 우선하고, 없으면 이동에 저장된 현재 수량을 쓴다.
            qty = fields.get("수량", (move_row or {}).get("수량"))
            if sibling_id:
                _reactivate_split_reservation(conn, rec_id, sibling_id, int(qty or 0))
            else:
                _reactivate_cancelled_reservation(conn, rec_id, int(qty or 0))
        elif "수량" in fields:
            new_qty = int(fields["수량"])
            if sibling_id:
                old_qty = int(move_row.get("수량") or 0)
                _rebalance_split_reservation(conn, sibling_id, new_qty - old_qty)
                # 형제 재분배는 이미 총량 보존으로 검증됐으니 이 예약 자체는 재고
                # 재검사 없이 수량만 그대로 맞춘다.
                for hr_table in ("holding_records", "azy_holding_records"):
                    with conn.cursor() as cur:
                        cur.execute(f"UPDATE {hr_table} SET 수량=%s WHERE id=%s AND status='ACTIVE'", (new_qty, rec_id))
                        if cur.rowcount:
                            break
            else:
                update_reservation(conn, rec_id, {"수량": new_qty})

    if "비고" in fields:
        want_dropped = bool(str(fields["비고"] or "").strip())
        with conn.cursor() as cur:
            _set_qty_dropped(cur, "warehouse_moves", move_id, want_dropped)
        if rec_id:
            with conn.cursor() as cur:
                _set_qty_dropped(cur, "holding_records", rec_id, want_dropped)
                _set_qty_dropped(cur, "azy_holding_records", rec_id, want_dropped)

    set_clause = ", ".join(f"`{k}`=%s" for k in fields)
    with conn.cursor() as cur:
        cur.execute(f"UPDATE warehouse_moves SET {set_clause} WHERE id=%s", (*fields.values(), move_id))
        return cur.rowcount > 0


# ── 파이프라인 하트비트(2026-09-14) ──────────────────────────────
# 스케줄러 잡이 켜져만 있고 실제로 안 돌아도 아무도 못 알아채던 사고(2026-08-10
# 작업이 비활성화된 채 5주 방치) 재발 방지용 — 잡마다 성공/실패 시각을 남겨서
# 관리자 화면에 "마지막 크롤: n분 전" 배너로 보여준다.
def record_pipeline_status(job: str, result: str) -> None:
    """자체적으로 커넥션을 열어 기록 — 실패해도 파이프라인 본 동작에 영향
    주면 안 되므로 호출부에서 항상 try/except로 감싼다."""
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                "INSERT INTO pipeline_status (job, last_run, result) VALUES (%s, NOW(), %s) "
                "ON DUPLICATE KEY UPDATE last_run=NOW(), result=%s",
                (job, result, result),
            )


def get_pipeline_status(conn) -> list[dict]:
    with conn.cursor() as cur:
        cur.execute("SELECT job, last_run, result FROM pipeline_status ORDER BY job")
        return cur.fetchall()


# ── 크롤링 원본 대비 시스템 재고 비교(2026-09-16, 관리자 전용 "크롤링" 탭) ──
# _upload_azy가 매 사이클 넘겨받는 azy_df(창고별 원본 크롤 결과)의 창고별
# 재고수량 합을 여기 남겨두고, azy_inventory의 현재 합계와 나란히 보여주면
# EDA/중복합산 단계에서 수량이 새는 문제(예: 우부채/부채살 분리 건)를 화면에서
# 바로 알아챌 수 있다.
# qty는 crawler.py의 "빈 결과면 재시도" 판단용이라 0행 성공 시에도 마지막 값을
# 유지하고, 화면 표시는 display_qty로 분리(2026-10-28) — empty에 넘긴 창고(크롤은
# 성공했는데 0행)는 화면에만 0으로 찍힌다.
def record_crawl_source_totals(conn, totals: dict, empty=()) -> None:
    with conn.cursor() as cur:
        for wh, qty in totals.items():
            cur.execute(
                "INSERT INTO crawl_source_totals (창고, qty, display_qty, updated_at) VALUES (%s, %s, %s, NOW()) "
                "ON DUPLICATE KEY UPDATE qty=%s, display_qty=%s, updated_at=NOW()",
                (wh, qty, qty, qty, qty),
            )
        for wh in empty:
            cur.execute(
                "INSERT INTO crawl_source_totals (창고, qty, display_qty, updated_at) VALUES (%s, 0, 0, NOW()) "
                "ON DUPLICATE KEY UPDATE display_qty=0, updated_at=NOW()",
                (wh,),
            )


def get_crawl_source_totals(conn) -> list[dict]:
    # 제니스는 azy_inventory가 아니라 별도 inventory 테이블에, 그것도 "곤"으로
    # 시작하는 여러 하위 창고(곤지암/곤CS/곤대청 등)로 나뉘어 저장돼 있어서
    # 나머지 창고와 다르게 특별 취급 — record_crawl_source_totals가 이 창고들
    # 원본 합을 "제니스" 한 줄로 기록해두면, 여기서 시스템 쪽만 곤%% 합으로 맞춰준다.
    # 대청은 "곤대청"과 별개로 그냥 대청만 비교(사용자 확인, 2026-09-16) —
    # 곤으로 시작하는 창고는 전부 제니스 쪽으로 이미 구분되므로 여기 합치지 않는다.
    with conn.cursor() as cur:
        cur.execute(
            "SELECT s.창고 AS 창고, COALESCE(s.display_qty, s.qty) AS 원본재고, s.updated_at AS updated_at, "
            "CASE WHEN s.창고 = '제니스' "
            "     THEN (SELECT COALESCE(SUM(재고), 0) FROM inventory WHERE 창고 LIKE '곤%') "
            "     ELSE COALESCE(i.qty, 0) END AS 시스템재고 "
            "FROM crawl_source_totals s "
            "LEFT JOIN (SELECT 창고, SUM(재고) AS qty FROM azy_inventory GROUP BY 창고) i "
            "ON i.창고 = s.창고 "
            "ORDER BY s.창고"
        )
        return cur.fetchall()


# 유령 데이터(2026-09-16, 크롤링 탭) — 사용자가 "재고 추가" 팝업으로 수기 입력한
# 행은 크롤이 아니라 사람이 만든 거라 수집일이 비어있음. 크롤이 매 사이클
# 지나가면서 채워주는 게 아니라 계속 빈 채로 남고, 실제 창고 사이트에는 없는
# 재고라 원본 대비 표에서도 안 잡힌다(관리자가 이런 행이 쌓이는 걸 알아채기 위함).
def get_ghost_inventory_rows(conn) -> list[dict]:
    rows = []
    with conn.cursor() as cur:
        for table in ("azy_inventory", "inventory"):
            cur.execute(
                f"SELECT id, '{table}' AS 출처, 상품명, 브랜드, 등급, ESTNO, BL, 창고, 재고, "
                f"유통기한, updated_at FROM {table} WHERE 수집일 IS NULL OR 수집일='' "
                f"ORDER BY updated_at DESC"
            )
            rows += cur.fetchall()
    return rows


_QTY_SUM = ("CAST(SUM(CASE WHEN 수량내림=1 AND (출고일 > CURDATE() OR (출고일 = CURDATE() AND CURTIME() < '08:00:00')) "
            "THEN COALESCE(원수량,수량) ELSE 수량 END) AS SIGNED)")


def fetch_inventory_with_available(cur, table: str, today: str) -> list:
    """재고장 행 + 예약수량·가용재고(조회 시점 계산, 2026-08-05 재설계·2026-08-14 outbound 반영).
    가용 = 실재고 − ACTIVE 예약 − ACTIVE outbound, 예약수량 = 예약 + 당일출고.
    /api/inventory·/api/azy_inventory와 부족 알림(pipeline/notify.py)이 같은 식을 쓰도록 한 곳에 둔다(2026-12-16)."""
    hr = "holding_records" if table == "inventory" else "azy_holding_records"
    cur.execute(
        "SELECT i.*, COALESCE(r.예약재고, 0) + COALESCE(ob_today.당일출고재고, 0) AS 예약수량, "
        "i.재고 - COALESCE(r.예약재고, 0) - COALESCE(ob.출고수량, 0) AS 가용재고 "
        f"FROM {table} i "
        f"LEFT JOIN (SELECT pk, {_QTY_SUM} AS 예약재고 FROM {hr} WHERE status='ACTIVE' GROUP BY pk) r ON i.id = r.pk "
        f"LEFT JOIN (SELECT pk, {_QTY_SUM} AS 출고수량 FROM outbound WHERE status='ACTIVE' GROUP BY pk) ob ON i.id = ob.pk "
        f"LEFT JOIN (SELECT pk, {_QTY_SUM} AS 당일출고재고 FROM outbound WHERE status='ACTIVE' AND 출고일=%s GROUP BY pk) ob_today ON i.id = ob_today.pk "
        "ORDER BY i.상품명, i.브랜드, i.등급",
        (today,),
    )
    return cur.fetchall()
