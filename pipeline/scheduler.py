import faulthandler
import logging
import logging.handlers
import signal
import sys
import time
from contextlib import contextmanager
from datetime import datetime
from zoneinfo import ZoneInfo
from pathlib import Path

from apscheduler.schedulers.blocking import BlockingScheduler
from apscheduler.triggers.cron import CronTrigger
from apscheduler.triggers.combining import OrTrigger

from pipeline.crawler import CrawlerPool
from pipeline.mysql_updater import MySQLUpdater
from pipeline.snapshot import Snapshot

# stdout UTF-8 강제 (Windows 콘솔 CP949 대응)
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

# ── 로깅 설정 ───────────────────────────────────────────
LOG_DIR = Path("pipeline/logs")
LOG_DIR.mkdir(parents=True, exist_ok=True)

# 사이클이 멈추면 원인 추적할 방법이 없던 문제(2026-07-28) — py-spy는 Windows에서
# 관리자 권한으로도 세션 문제로 안 붙음(os error 87). 대신 프로세스가 스스로
# 전체 스레드 스택을 덤프하는 stdlib faulthandler를 사이클마다 타이머로 걸어둔다.
# 참고: dump_traceback_later는 프로세스 전역에 하나만 걸리므로, 메인/JNS 잡이
# 동시에 걸리면 나중에 건 쪽 타이머만 유효함 — 진단용이라 감수.
HANG_DUMP_PATH = LOG_DIR / "hang_dump.log"

@contextmanager
def _hang_watchdog(label: str, timeout: int = 90):
    f = open(HANG_DUMP_PATH, "a", encoding="utf-8")
    f.write(f"\n===== {datetime.now()} [{label}] {timeout}초 넘게 안 끝나면 아래 덤프 =====\n")
    f.flush()
    faulthandler.dump_traceback_later(timeout, repeat=False, file=f, exit=False)
    try:
        yield
    finally:
        faulthandler.cancel_dump_traceback_later()
        f.close()

# 로테이션 없이 계속 쌓이던 문제 — 10MB x 5개(파일당)로 제한
def _rotating_handler(path):
    return logging.handlers.RotatingFileHandler(
        path, maxBytes=10 * 1024 * 1024, backupCount=5, encoding="utf-8"
    )

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s - %(message)s",
    handlers=[
        _rotating_handler(LOG_DIR / "pipeline.log"),
        logging.StreamHandler(sys.stdout),
    ],
)
log = logging.getLogger("scheduler")

# ── 에이스냉장 전용 로거 (동시접속 1명 제한 — 별도 정각 스케줄) ──
# propagate=False로 메인 pipeline.log에는 섞이지 않고 pipeline_ace.log에만 기록
ace_log = logging.getLogger("ace_scheduler")
ace_log.setLevel(logging.INFO)
ace_log.propagate = False
_ace_handler = _rotating_handler(LOG_DIR / "pipeline_ace.log")
_ace_handler.setFormatter(logging.Formatter("%(asctime)s [%(levelname)s] %(name)s - %(message)s"))
ace_log.addHandler(_ace_handler)

# ── JNS(제니스) 전용 로거 — 나머지 창고 사이클과 완전히 독립 실행 ──
jns_log = logging.getLogger("jns_scheduler")
jns_log.setLevel(logging.INFO)
jns_log.propagate = False
_jns_handler = _rotating_handler(LOG_DIR / "pipeline_jns.log")
_jns_handler.setFormatter(logging.Formatter("%(asctime)s [%(levelname)s] %(name)s - %(message)s"))
jns_log.addHandler(_jns_handler)

JNS_WAREHOUSE = "제니스(곤지암)"
ACE_WAREHOUSES = {"에이스기흥", "에이스처인", "에이스용인"}

# crawler.py가 반환하는 창고명은 로그인 계정 기준 사이트키인데, 일부는 EDA
# 단계(eda_ch_plz_cs.py)에서 azy_inventory에 실제 저장되는 이름으로 재지정된다
# ("프라자로지스"→"프라자", "시에이치물류"→"CH"). run_pipeline()의 stale 삭제
# scope가 사이트키 그대로 쓰면 DB의 창고명과 안 겹쳐서, 그 두 창고는 재고가
# 사라진 상품 행이 영원히 안 지워지고 남는다(2026-08-10, 프라자 BL
# EGLV602500024834가 5일째 재고 235로 안 지워진 채 남아있던 사고로 발견 —
# 원래 취지는 정반대로 2026-08-03 에이스용인 사고 때 stale 범위 누락을 막으려던
# 코드였는데, 이름 불일치 케이스에서 같은 증상을 새로 만들어냄).
SITE_TO_WAREHOUSE_NAME = {"프라자로지스": "프라자", "시에이치물류": "CH"}

# 출고증이 오자마자 이고 예약을 풀면 창고 재고 감소가 크롤링에 늦게 보여 그 사이 가용재고가 부풀어
# 다른 사람이 또 잡는다(2026-12-09 에이스 150 중 50, 2026-12-10 곤대재 COSU…7270 180박스 → 선우프레시 36 초과).
# 출고증을 처음 본 순간의 재고를 기억하고, 크롤링 재고가 거기서 이고 수량만큼 줄어든 뒤에 출고 처리한다.
# 새벽배차는 제외(01:00 규칙, moving_reader). 18:50이 지나면 안 줄었어도 처리(하루 넘겨 남지 않게).
# ponytail: 같은 재고에서 다른 출고가 동시에 빠지면 조금 일찍 풀릴 수 있다 — 재고 감소분을 행별로 나눠야 하면 그때.
_SLIP_SEEN_PATH = Path("pipeline/logs/slip_seen.json")


def _defer_unshipped_stock(rows: list[dict]) -> None:
    import json
    from pipeline.mysql_db import moving_row_key, get_conn, _table_for_warehouse, _match_moving_inventory
    now = datetime.now(ZoneInfo("Asia/Seoul"))
    today = now.strftime("%Y-%m-%d")
    if now.strftime("%H:%M") >= "18:50":
        return
    cands = [r for r in rows if r.get("_shipped") and r.get("배차자") != "새벽"]
    if not cands:
        return
    try:
        seen = {k: v for k, v in json.loads(_SLIP_SEEN_PATH.read_text(encoding="utf-8")).items() if v.get("date") == today}
    except (OSError, ValueError):
        seen = {}
    with get_conn() as conn, conn.cursor() as cur:
        for r in cands:
            key = moving_row_key(r)
            # 이미 출고 처리된 행(취소 기록 uid=s+키 또는 키)은 그대로 둔다
            cur.execute("SELECT 1 FROM holding_records WHERE uid IN (%s,%s) AND status='CANCEL' UNION ALL "
                        "SELECT 1 FROM azy_holding_records WHERE uid IN (%s,%s) AND status='CANCEL' LIMIT 1",
                        ("s" + key, key, "s" + key, key))
            if cur.fetchone():
                seen.pop(key, None)
                continue
            m = _match_moving_inventory(cur, _table_for_warehouse(r.get("출고창고", "")), r, "pk, id, 재고")
            if len(m) != 1:
                continue  # 재고를 특정 못 하면 기존처럼 바로 처리
            stock = int(m[0]["재고"] or 0)
            base = seen.setdefault(key, {"date": today, "stock": stock})["stock"]
            if stock > base - int(r.get("재고") or 0):
                r["_shipped"] = False
    try:
        _SLIP_SEEN_PATH.write_text(json.dumps(seen, ensure_ascii=False), encoding="utf-8")
    except OSError as e:
        log.warning(f"출고증 기준재고 저장 실패: {e}")

# ── 컴포넌트 싱글턴 ─────────────────────────────────────
snapshot = Snapshot(Path("pipeline/snapshot.pkl"))
updater  = MySQLUpdater()
crawler  = CrawlerPool(max_workers=20)


def _azy_uid(bl, estno, grade, name, wh, auto_memo=""):
    """azy_inventory 행 식별자. auto_메모가 있으면(특이품 사유든, 고려냉장
    스탠브르크 "실유기"월 표시든) 접미사로 붙여 같은 BL의 다른 로트와 별도
    행으로 갈라지게 한다 — 2026-09-28, 실유기 11월/12월 로트가 메모만 다르고
    나머지 필드가 같아서 한 행으로 합산되던 문제 발견(사용자 지적: "비고가
    11월인거랑 12월인거를 왜 합쳐") — 원래는 auto_state=="특이품"일 때만
    갈랐는데, 메모가 있으면 그 자체로 "같은 재고 취급하면 안 되는 별도 로트"
    라는 뜻이라 auto_state와 무관하게 적용하도록 일반화. auto_메모가 없으면
    (절대다수) 기존 id 형식 그대로 유지해야 기존 행이 안 깨진다."""
    if not bl:
        return None
    uid_base = f"{bl}_{estno}_{grade}_{name}_{wh}"
    return _zw(f"{uid_base}_{auto_memo}" if auto_memo else uid_base)


def _zw(s) -> str:
    """제로폭 공백(\\u200b) 제거 — azy_inventory.id 콜레이션(utf8mb4_unicode_ci)은
    이 문자를 무시해서 "X\\u200b_…"와 "X_…"를 같은 행으로 보는데 Python은 다르게
    봐서, 같은 업로드 안에서 새 행이 기존 행에 수량을 쓴 직후 기존 행을 stale로
    판단해 0으로 덮거나 삭제했다(2026-10-28, .91→.90:8080 서버 이전 후 BL에
    \\u200b가 붙어 오기 시작한 CS/프라자/한라/CH에서 발견). Python 쪽 키 비교를
    DB와 똑같이 맞춘다."""
    return str(s).replace("​", "")


def _spawn_ace_zero_watchdog(committed_totals: dict) -> None:
    """에이스 재고가 정상 커밋된 지 얼마 안 돼(직접 관측된 사례로는 20초) 원인
    불명으로 0에 가깝게 급감하는 사고(2026-09-17 에이스처인, 2026-09-28
    에이스기흥 — 매번 다른 창고에서 간헐적으로 재현) 추적용(2026-09-28 추가).
    이 DB 계정에 SUPER/SYSTEM_VARIABLES_ADMIN 권한이 없어 general_log를 못
    켜서(직접 시도해 확인) 범인 쿼리를 못 잡았고, 수동으로 띄운 0.2~2초 간격
    폴링 스크립트로 여러 사이클을 지켜봐도 매번 재현되진 않아 못 잡았다 —
    그래서 이 기능 자체를 파이프라인에 상시 내장해, 사람이 지켜보고 있지
    않은 사이클에 터져도 놓치지 않게 한다.

    커밋 직후 별도 데몬 스레드를 띄워 5분간 5초 간격으로 같은 창고들을
    다시 조회하다가, 방금 커밋한 값의 절반 밑으로 떨어진 순간을 잡으면 그때의
    MySQL 프로세스리스트 전체와 문제 행들의 현재 상태(id/재고/updated_at)를
    CRITICAL 로그로 남기고 감시를 끝낸다(중복 스팸 방지, 최초 1회만). 5분 안에
    안 떨어지면 조용히 종료. 스케줄러 본 흐름은 절대 막지 않도록 데몬 스레드에서
    돌고, 실패해도 조용히 삼킨다."""
    import threading

    warehouses = list(committed_totals.keys())
    if not warehouses:
        return

    def _check():
        from pipeline.mysql_db import get_conn as _gc
        placeholders = ", ".join(["%s"] * len(warehouses))
        deadline = time.time() + 300
        elapsed_at_start = 0
        while time.time() < deadline:
            time.sleep(5)
            elapsed_at_start += 5
            try:
                with _gc() as conn:
                    with conn.cursor() as cur:
                        cur.execute(
                            f"SELECT 창고, SUM(재고) AS qty FROM azy_inventory WHERE 창고 IN ({placeholders}) GROUP BY 창고",
                            tuple(warehouses),
                        )
                        now_totals = {r["창고"]: int(r["qty"] or 0) for r in cur.fetchall()}
                        dropped = {
                            wh: {"커밋직후": committed_totals[wh], "지금": now_totals.get(wh, 0)}
                            for wh in warehouses
                            if committed_totals[wh] > 0 and now_totals.get(wh, 0) < committed_totals[wh] * 0.5
                        }
                        if not dropped:
                            continue
                        cur.execute(
                            f"SELECT id, 재고, updated_at FROM azy_inventory WHERE 창고 IN ({placeholders})",
                            tuple(warehouses),
                        )
                        rows_now = cur.fetchall()
                        cur.execute("SHOW FULL PROCESSLIST")
                        processlist = cur.fetchall()
                log.error(
                    f"  [에이스 사후감시] 커밋 {elapsed_at_start}초 후 재고 급감 감지! {dropped} | "
                    f"현재 행 상태: {rows_now} | 그 순간 MySQL 프로세스리스트: {processlist}"
                )
                return
            except Exception as e:
                log.warning(f"  [에이스 사후감시] 확인 실패(계속 재시도): {e}")

    threading.Thread(target=_check, daemon=True, name="ace-zero-watchdog").start()


def _upload_azy(azy_df, warehouse_scope=None):
    """azy_inventory 테이블 diff 갱신 — 기존 행의 홀딩/상태/메모는 보존.

    warehouse_scope: 지정하면 그 창고들에 속한 기존 행만 대상으로 stale 삭제 판단.
    (예: 에이스 전용 잡이 azy_data 전체가 아니라 에이스 3개 창고만 넘길 때,
    다른 창고 행까지 stale로 오인해 삭제하는 걸 방지)
    """
    import uuid, math
    from datetime import datetime
    from zoneinfo import ZoneInfo
    from pipeline.mysql_db import (
        get_conn, upsert_azy_inventory, delete_azy_inventory, get_azy_holding_sum, get_outbound_active_pks,
    )

    if azy_df is None or azy_df.empty:
        return

    # 크롤링 탭(관리자 전용, 2026-09-16) — 원본 사이트 총 재고수량 기록.
    # 실패해도 본 업로드에는 영향 없게 별도로 감싼다.
    try:
        import pandas as _pd
        from pipeline.mysql_db import record_crawl_source_totals as _record_crawl_totals
        raw_qty = _pd.to_numeric(
            azy_df["재고수량"].astype(str).str.replace(",", "", regex=False), errors="coerce"
        ).fillna(0)
        totals = raw_qty.groupby(azy_df["창고"]).sum().astype(int).to_dict()
        # 크롤은 성공했는데 0행인 창고 — 화면 원본재고만 0으로(재시도용 qty는 유지)
        empty = [w for w in (warehouse_scope or []) if w not in totals]
        with get_conn() as _conn:
            _record_crawl_totals(_conn, totals, empty)
    except Exception as _e:
        log.warning(f"크롤링 탭 원본재고 기록 실패: {_e}")

    today = datetime.now(ZoneInfo("Asia/Seoul")).strftime("%Y-%m-%d")

    def _s(v):
        if v is None or (isinstance(v, float) and math.isnan(v)):
            return ""
        return str(v)

    with get_conn() as conn:
        holding_sum = {}
        for _pk, _q in get_azy_holding_sum(conn).items():
            holding_sum[_zw(_pk)] = holding_sum.get(_zw(_pk), 0) + _q
        outbound_pks = {_zw(p) for p in get_outbound_active_pks(conn)}  # stale 삭제 보호 판단에만 사용(아래)
        with conn.cursor() as cur:
            # 대청은 통관분(JNS/곤대청) 계정과 일반(azy/대청) 계정이 같은 재고를 그대로
            # 보여줘서 BL이 겹치면 두 테이블에 통째로 중복 적재된다(2026-08-03, DB에
            # 실제 중복 7건 발견 후 삭제) — 곤대청에 이미 있는 BL은 azy 쪽에 아예 안 쌓음.
            cur.execute("SELECT BL FROM inventory WHERE 창고='곤대청' AND BL != ''")
            gon_daecheong_bls = {row["BL"] for row in cur.fetchall()}

    rows = {}
    for _, r in azy_df.iterrows():
        bl    = _s(r.get("BL번호"))
        estno = _s(r.get("ESTNO") or r.get("식별번호", ""))
        grade = _s(r.get("등급"))
        wh    = _s(r.get("창고"))
        name  = _s(r.get("수탁품"))
        if wh == "대청" and bl in gon_daecheong_bls:
            continue
        # 등급·상품명도 식별자에 포함 — 같은 BL+ESTNO라도 등급(CH/UN 등)이 다르면 별도 재고이고,
        # 같은 BL+ESTNO+등급이라도 상품명이 다르면(한 BL에 서로 다른 상품이 같이 실려온 경우) 별도 상품이므로
        # 로트/저장위치 중복 합산 대상이 아님
        # 특이품(파손/상이품/반품/검품) 사유도 식별자에 포함 — 원본 WMS가 같은 BL을
        # "정상 N박스" + "파손 1박스"처럼 별도 줄로 쪼개 주는 경우가 있는데(2026-08-12,
        # ONEYRICFPX299900: 정상 2178 + 파손 1 = 2179), 이걸 빼면 두 줄이 같은 uid로
        # 합쳐지면서 정상 재고까지 통째로 "특이품"으로 잘못 태깅된다.
        uid = _azy_uid(bl, estno, grade, name, wh, _s(r.get("_auto_메모"))) or uuid.uuid4().hex
        try:
            raw_qty = int(str(r.get("재고수량", 0)).replace(",", ""))
        except Exception:
            raw_qty = 0
        if raw_qty <= 0:
            continue
        # 예약(홀딩) 시스템 재설계(2026-08-05) 이후 재고는 실재고 그대로 저장 —
        # 가용재고(=실재고−ACTIVE 예약)는 API가 조회 시점에 계산한다. holdingTotal은
        # 화면 참고용 스냅샷일 뿐 이 값으로 재고를 깎지 않는다.
        qty   = raw_qty
        h_qty = holding_sum.get(uid, 0)
        try:
            avg_w = float(r.get("평균중량") or r.get("평중", None))
            if math.isnan(avg_w):
                avg_w = None
        except Exception:
            avg_w = None
        if uid in rows:
            # 같은 BL+ESTNO+창고로 로트/저장위치만 다른 중복 — 재고는 합산.
            # holdingTotal은 uid 기준 예약 합계(h_qty)라 이미 처음 만들 때 한 번
            # 들어갔음 — 여기서 또 더하면 로트 수만큼(2개면 2배, 3개면 3배) 부풀어서
            # 화면 "예약" 표시가 실제보다 배로 찍힌다(2026-08-31, 한라/강동2 등에서
            # 3배까지 찍힌 사례로 발견). 그대로 둔다.
            rows[uid]["재고"] += qty
            rows[uid]["원본재고"] += raw_qty
            continue

        rows[uid] = {
            "id": uid, "pk": "",
            "상품명": _s(r.get("수탁품")),
            "브랜드": _s(r.get("브랜드")),
            "등급":   _s(r.get("등급")),
            "ESTNO":  estno,
            "재고":   qty,
            "BL":     bl,
            "창고":   wh,
            "유통기한": _s(r.get("유통기한")),
            "중량": None, "평중": avg_w,
            "출고일": "",
            "수집일": today,
            "holdingTotal": h_qty, "holdingRecordId": "", "이상": "",
            "원본재고": raw_qty,
            "_auto_상태": _s(r.get("_auto_상태")),
            "_auto_메모": _s(r.get("_auto_메모")),
        }

    # stale 삭제 범위 — 명시 안 하면 이번에 실제로 크롤링된 창고들로 자동 한정
    # (예: 이 잡이 에이스만 넘기면 에이스 창고만, 메인 잡이 에이스 뺀 전체를 넘기면
    # 에이스는 자동으로 범위 밖 → 다른 잡이 관리하는 창고 행을 잘못 삭제하지 않음)
    if warehouse_scope is None:
        warehouse_scope = sorted(azy_df["창고"].dropna().astype(str).unique().tolist())

    with get_conn() as conn:
        with conn.cursor() as cur:
            if warehouse_scope:
                placeholders = ", ".join(["%s"] * len(warehouse_scope))
                cur.execute(
                    "SELECT id, 홀딩, 상태, 메모, 상품명, 브랜드, 등급, ESTNO, BL, 창고, 재고, 평중, 유통기한, 출고일, stock_version "
                    f"FROM azy_inventory WHERE 수집일 != '' AND 창고 IN ({placeholders})",
                    tuple(warehouse_scope),
                )
            else:
                cur.execute(
                    "SELECT id, 홀딩, 상태, 메모, 상품명, 브랜드, 등급, ESTNO, BL, 창고, 재고, 평중, 유통기한, 출고일, stock_version "
                    "FROM azy_inventory WHERE 수집일 != ''"
                )
            existing = {_zw(row["id"]): row for row in cur.fetchall()}

        prev_total = sum(row["재고"] or 0 for row in existing.values())

        # 사용자가 UI에서 직접 고칠 수 있는 마스터 필드 — 기존 행이면 크롤값으로 덮어쓰지 않고 보존
        for uid, data in rows.items():
            prev = existing.get(uid)
            auto_state = data.pop("_auto_상태", "")
            auto_memo  = data.pop("_auto_메모", "")
            data["홀딩"] = prev.get("홀딩", "") if prev else ""

            if prev:
                # 재고는 절대 여기 넣지 않음 — 매 사이클 크롤 원본 기준으로 다시 계산돼야 함
                # (2026-07-31: BL/창고를 여기 추가했는데 existing SELECT에 그 컬럼들이
                # 빠져있어서 prev.get()이 항상 None이라 실제로는 한 번도 안 먹히던 사고 —
                # SELECT 쪽(위 existing 조회)에 BL/창고/재고 컬럼 추가로 같이 수정함)
                for f in ("상품명", "브랜드", "등급", "ESTNO", "BL", "창고", "평중", "유통기한", "출고일"):
                    if prev.get(f) not in (None, ""):
                        data[f] = prev[f]
                # 실재고가 실제로 바뀐 경우에만 버전 증가(예약 화면의 "재고 변경 여부" 판단 기준)
                if (prev.get("재고") or 0) != (data.get("재고") or 0):
                    data["stock_version"] = (prev.get("stock_version") or 0) + 1
                else:
                    data["stock_version"] = prev.get("stock_version") or 0

            prev_state = prev.get("상태", "없음") if prev else "없음"
            if prev_state == "holding":
                # 실제 홀딩 처리 중인 행은 자동 로직이 건드리지 않음
                data["상태"] = prev_state
                data["메모"] = prev.get("메모", "") if prev else ""
            else:
                # holding이 아니면 매 사이클 최신 데이터(위 보존 반영 후 최종값) 기준으로 재계산
                # — 결측이 나중에 채워지거나 새로 결측이 생겨도 상태가 계속 따라감
                is_missing = any(
                    not str(data.get(f, "")).strip()
                    for f in ("상품명", "브랜드", "등급", "ESTNO")
                )
                prev_memo = prev.get("메모", "") if prev else ""
                if auto_state == "특이품":
                    data["상태"] = "특이품"
                    data["메모"] = auto_memo
                elif auto_memo:
                    # 특이품(파손 등) 태그는 아니지만 크롤 원본 텍스트에서 매 사이클
                    # 재계산되는 메모가 있는 경우(예: 고려냉장 스탠브르크 "실유기"
                    # 표시, 2026-09-28) — 상태는 강제하지 않고 메모만 자동 반영한다.
                    data["메모"] = auto_memo
                    if "검품" in str(prev_memo):
                        data["상태"] = "특이품"
                    elif is_missing:
                        data["상태"] = "null"
                    else:
                        data["상태"] = "없음"
                elif "검품" in str(prev_memo):
                    # 메모에 "검품"이 남아있으면(사람이 직접 남긴 태그) 상태를 특이품으로 강제
                    data["상태"] = "특이품"
                    data["메모"] = prev_memo
                elif is_missing:
                    data["상태"] = "null"
                    data["메모"] = prev_memo
                else:
                    data["상태"] = "없음"
                    data["메모"] = prev_memo

        stale_ids = []
        for uid, prev in existing.items():
            if uid in rows:
                continue
            if holding_sum.get(uid, 0) > 0 or uid in outbound_pks:
                # 크롤에서 사라진(재고 0/일시 누락) 항목이라도 ACTIVE 예약이 걸려 있으면
                # 지우지 않는다 — 지우면 azy_holding_records.pk가 가리킬 곳이 없어져
                # 예약이 "예약 현황"에서 조용히 고아가 돼버린다(2026-08-07, 운영 DB에서
                # 실제 발견: 170박스 예약이 재고 소진과 함께 화면에서 사라짐).
                # ACTIVE outbound(출고일 당일이라 이미 outbound로 넘어간 것)도 동일하게
                # 보호해야 한다 — 안 그러면 타창고매출현황에서 상품명/BL 등이 빈 채로
                # 뜬다(2026-08-24 실사고).
                rows[uid] = {
                    **prev, "id": uid, "pk": "", "재고": 0, "중량": None,
                    "수집일": today, "holdingTotal": holding_sum.get(uid, 0),
                    "holdingRecordId": "", "이상": "", "원본재고": 0,
                    "stock_version": (prev.get("stock_version") or 0) + 1,
                }
            else:
                stale_ids.append(uid)

        # 임시 진단(2026-09-17) — 에이스 재고가 크롤은 정상(원본 크롤 총량은
        # crawl_source_totals에 맞게 찍히는데) DB엔 0으로 반영되는 문제 추적용.
        # upsert 직전 시점 rows(메모리 계산 결과) 자체가 이미 틀렸는지, 아니면
        # upsert 이후 뭔가가 덮어쓰는지 구분하기 위해 창고 범위가 에이스일 때만
        # upsert 직전 총량을 남긴다. 원인 확인되면 제거할 것.
        if warehouse_scope and any(str(w).startswith("에이스") for w in warehouse_scope):
            _ace_check = {}
            for d in rows.values():
                _ace_check[d.get("창고")] = _ace_check.get(d.get("창고"), 0) + (d.get("재고") or 0)
            log.info(f"  [진단-에이스] upsert 직전 rows 창고별 합계: {_ace_check}")

        upsert_azy_inventory(conn, list(rows.values()))
        if stale_ids:
            delete_azy_inventory(conn, stale_ids)

        if warehouse_scope and any(str(w).startswith("에이스") for w in warehouse_scope):
            with conn.cursor() as _cur:
                _cur.execute(
                    "SELECT 창고, SUM(재고) AS qty FROM azy_inventory WHERE 창고 IN (%s,%s,%s) GROUP BY 창고",
                    ("에이스기흥", "에이스처인", "에이스용인"),
                )
                _ace_post = _cur.fetchall()
                log.info(f"  [진단-에이스] upsert 직후 DB 재조회: {_ace_post}")
            _spawn_ace_zero_watchdog({r["창고"]: int(r["qty"] or 0) for r in _ace_post})

    new_total = sum(r["재고"] for r in rows.values())
    diff_note = ""
    if prev_total and abs(new_total - prev_total) / prev_total >= 0.2:
        # 크롤이 부분적으로만 성공해도(에러 없이 일부 창고만 빈 결과) EDA 단계는 통과할 수
        # 있어서, 정규화 전후 비교(crawler.py)만으로는 못 잡는다 — 직전 사이클 대비 총량이
        # 20% 이상 튀면 실제 재고 변동인지 크롤 이상인지 사람이 확인하도록 경고만 남긴다.
        diff_note = f" ★ 직전 대비 {prev_total}→{new_total}박스 ({new_total - prev_total:+d})"
        log.warning(f"  [azy 수량경고] 총 재고 {prev_total} → {new_total}박스로 급변 (범위: {warehouse_scope})")
    log.info(f"  [azy] {len(rows)}건 갱신 / {len(stale_ids)}건 삭제 → azy_inventory 완료{diff_note}")


def run_pipeline():
    """JNS·에이스를 제외한 나머지 창고 전용 — azy_inventory만 갱신.
    JNS가 크롤링 시간을 지배해 전체 사이클을 늦추던 문제를 없애기 위해
    JNS는 run_jns_pipeline()으로, 에이스는 run_ace_pipeline()으로 완전히 분리했다."""
    start = time.time()
    log.info("─" * 50)
    log.info("파이프라인 시작")

    try:
        with _hang_watchdog("run_pipeline"):
            # 1. 병렬 크롤링 (JNS 제외 — 별도 잡에서 독립 실행)
            results = crawler.crawl_all(exclude=[JNS_WAREHOUSE])

            # df가 None이면 진짜 실패(로그인/조회 자체가 안 됨), 빈 DataFrame이면
            # 로그인·조회는 성공했는데 실제로 재고가 0건 — 둘을 한 목록으로 뭉뚱그리면
            # "매 사이클 거의 다 실패"처럼 보여서 진짜 실패를 못 알아채게 된다
            # (2026-08-28, crawler.py의 _crawl_single_row가 이제 이 둘을 구분해서
            # 반환하므로 로그도 따로 남긴다).
            failed = [w for w, df in results.items() if df is None]
            empty = [w for w, df in results.items() if df is not None and hasattr(df, "empty") and df.empty]
            if failed:
                log.warning(f"실패 창고: {', '.join(failed)}")
            if empty:
                log.info(f"재고 0건 창고: {', '.join(empty)}")

            # 2. 정규화 (타창고 → azy_inventory. JNS는 어차피 crawl_all에서 빠졌으니 빈 값)
            _normalized, azy_normalized, handmade_ok = crawler.normalize(results)
            if azy_normalized.empty:
                log.warning("정규화 후 데이터 없음 - 이번 라운드 스킵")
                return

            # 3. azy_inventory 업데이트
            # stale 삭제 범위를 azy_normalized["창고"]로 자동 추론하면, 어떤 창고의
            # 재고가 전부 빠져 이번 크롤 결과에 그 창고 행이 하나도 없을 때 그 창고가
            # 범위에서 통째로 빠져서 마지막 재고가 영원히 안 지워지고 남는다(2026-08-03,
            # 에이스용인 사고와 같은 패턴). 크롤 자체가 성공한(df가 None이 아닌) 창고는
            # 결과가 0건이어도 범위에 포함 — 크롤이 실패(None)한 창고만 제외해서
            # 일시적 장애로 기존 정상 데이터가 잘못 지워지는 건 막는다.
            # handmade_ok(고려/유상/견우오아시스/미빙냉장 — crawling_handmade.py 경유라
            # results 딕셔너리에 아예 안 잡히는 창고들)는 이번 사이클에 성공한 것만
            # 별도로 더한다(2026-08-11 — 이 4개 창고가 stale 삭제 scope에 영영 못 들어가
            # 유령 재고가 안 지워지고, 사용자가 고친 값도 매 사이클 크롤값으로
            # 덮어써지던 문제를 고침).
            crawled_scope = [SITE_TO_WAREHOUSE_NAME.get(w, w) for w, df in results.items() if df is not None]
            crawled_scope += handmade_ok
            _upload_azy(azy_normalized, warehouse_scope=crawled_scope)

            # 3-1. 이고(창고이동) 취합 시트 → moving_inventory 동기화 + 재고 반영.
            # azy_inventory에 이번 사이클 최신 재고가 막 반영된 직후에 돌려야
            # 이고 차감이 이번 크롤로 곧바로 덮어써지지 않는다(다음 사이클까지 안 밀림).
            # 1) 이동창고에 이미 이고 수량만큼 입고돼 있으면 그 행은 제외(입고 완료).
            # 2) 남은(미입고) 행만 출고창고 쪽 재고에서 차감 — 홀딩처럼 매 사이클 재계산.
            try:
                from datetime import timedelta as _timedelta
                from pipeline.moving_reader import load_moving_rows
                from pipeline.mysql_db import get_conn as _get_conn, sync_moving_inventory, apply_moving_deductions
                # 시트 취소 행은 발주장 취소 표시용으로만 따로 둔다(2026-12-08).
                moving_all = load_moving_rows()
                _defer_unshipped_stock(moving_all)
                moving_rows = [r for r in moving_all if not r.get("_cancelled") and not r.get("_processed")]
                # 익일 미리보기(2026-08-24) — 내일 탭 이고 행도 같이 보여주되, 절대
                # apply_moving_deductions에는 안 넘긴다(재고 차감 없이 화면 표시만).
                try:
                    from zoneinfo import ZoneInfo as _ZoneInfo
                    tomorrow = datetime.now(_ZoneInfo("Asia/Seoul")) + _timedelta(days=1)
                    moving_next_all = load_moving_rows(dt=tomorrow)
                except Exception as e:
                    log.warning(f"익일 이고 미리보기 로드 실패: {e}")
                    moving_next_all = []
                # 출고 내려간 내일 탭 행도 빼 둔다(지금 규칙상 내일 탭은 출고 처리 안 함 — 방어용, 2026-12-08)
                moving_rows_next = [r for r in moving_next_all
                                    if not r.get("_cancelled") and not r.get("_processed") and not r.get("_shipped")]
                with _get_conn() as conn:
                    # inventory(JNS)는 run_jns_pipeline이 독립 스케줄로 원본을 덮어쓰므로
                    # 여기서는 방금 갱신한 azy_inventory만 차감한다 (이중/유실 차감 방지).
                    # 에이스(에이스기흥/처인/용인)는 azy_inventory 안에 있지만 원본 갱신은
                    # run_ace_pipeline이 1시간에 한 번만 하므로, 여기서 매분 같이 차감해버리면
                    # 원본이 안 바뀌는 사이 반복 차감돼 순식간에 0까지 떨어진다(2026-08-03
                    # 발견) — 에이스 창고는 제외하고 run_ace_pipeline이 자기 사이클 직후
                    # 별도로 재적용한다.
                    deduct_warehouses = set(crawled_scope) - ACE_WAREHOUSES
                    remaining_rows = apply_moving_deductions(
                        conn, moving_rows, deduct_targets=("azy_inventory",), deduct_warehouses=deduct_warehouses
                    )
                    # 당일 탭에서 출고증이 채워진 행 = 출고 내려감 → 재고장 이고 표시에서 내림
                    # (2026-12-07). 내일 탭 행은 _shipped가 항상 False라 그대로 보인다.
                    # 처리(입고 완료)까지 된 행도 포함 — 처리가 먼저 찍혀 예약 취소를 놓치지 않게(2026-12-08)
                    shipped_rows = [r for r in moving_all + moving_next_all if r.get("_shipped") and not r.get("_cancelled")]
                    remaining_rows = [r for r in remaining_rows if not r.get("_shipped")]
                    sync_moving_inventory(conn, remaining_rows + moving_rows_next)
            except Exception as e:
                log.warning(f"이고 동기화 실패: {e}")
            else:
                # 3-2. 출고 내려간 당일 이고 행의 로봇2 자동예약 완료 처리(2026-12-07).
                try:
                    from pipeline.mysql_db import return_auto_reservations_from_outbound
                    return_auto_reservations_from_outbound()  # 출고로 잘못 넘어간 자동예약 먼저 되돌림(2026-12-09)
                except Exception as e:
                    log.warning(f"자동예약 되돌림 실패: {e}")
                try:
                    from pipeline.mysql_db import complete_shipped_moving_reservations
                    done = complete_shipped_moving_reservations(shipped_rows)
                    if done:
                        log.info(f"이고 출고완료 {done}건 예약 완료 처리")
                except Exception as e:
                    log.warning(f"이고 출고완료 처리 실패: {e}")
                # 3-2b. 시트에서 취소된 이고 행(오늘+내일)의 로봇2 자동예약 취소(2026-12-08).
                try:
                    undone = complete_shipped_moving_reservations(moving_all + moving_next_all, cancel=True)
                    if undone:
                        log.info(f"이고 취소 {undone}건 자동예약 취소 처리")
                except Exception as e:
                    log.warning(f"이고 취소 처리 실패: {e}")
                # 3-2d. 출고증을 지운 당일 이고 행 — 출고증 때문에 취소·차감했던 기존 예약 되돌리기(2026-12-08).
                try:
                    from pipeline.mysql_db import restore_unshipped_existing
                    restore_unshipped_existing(moving_all + moving_next_all)
                except Exception as e:
                    log.warning(f"이고 기존예약 되돌리기 실패: {e}")
                # 3-2c. 시트에서 BL·창고·수량 등이 바뀐 행의 옛 로봇2 예약·발주장 줄 정리(2026-12-08).
                # 새 예약보다 먼저 — 옛 예약이 가용재고를 잡고 있어 새 예약이 부족으로 막히지 않게.
                try:
                    from pipeline.mysql_db import cleanup_stale_moving_rows
                    cleanup_stale_moving_rows(moving_all + moving_next_all)
                except Exception as e:
                    log.warning(f"이고 정리 실패: {e}")
                # 3-3. 이고 행 중 재고장과 매칭되는 건 로봇2 앞으로 자동 예약(2026-12-07).
                # 입고 완료·출고 내려간 행은 제외(remaining만), 내일 탭은 출고일=내일로 미리 예약.
                try:
                    from pipeline.mysql_db import auto_reserve_moving_rows
                    made = auto_reserve_moving_rows(remaining_rows + moving_rows_next)
                    if made:
                        log.info(f"이고 자동예약 {made}건 생성")
                except Exception as e:
                    log.warning(f"이고 자동예약 실패: {e}")
                # 3-4. 이고 행 전부(출고 내려간 것 포함) 발주장에 한 번씩 추가(2026-12-08).
                try:
                    from pipeline.mysql_db import add_moving_rows_to_order_sheet
                    added = add_moving_rows_to_order_sheet(moving_all + moving_next_all)
                    if added:
                        log.info(f"이고 → 발주장 {added}건 추가")
                except Exception as e:
                    log.warning(f"이고 발주장 추가 실패: {e}")

            # 홀딩 취합 시트 자동 처리는 비활성화함(2026-08-05, 사용자 요청 —
            # 유령 홀딩/신규 요청 무한 스킵 사고 이후 자동 반영 자체를 중단).
            # 예약(홀딩) 시스템 자체를 mysql_db.py::create_reservation()으로 재설계했고,
            # 시트 기반 자동 생성은 다시 넣지 않기로 함 — 홀딩_reader.load_holding_rows()도
            # 더 이상 아무도 안 부름(코드는 남겨둠).

        elapsed = time.time() - start
        log.info(f"완료 | azy {len(azy_normalized)}건 | {elapsed:.1f}초 소요")
        _record_status("run_pipeline", "OK")

    except Exception as e:
        log.error(f"파이프라인 오류: {e}", exc_info=True)
        _record_status("run_pipeline", "ERROR")


def run_jns_pipeline():
    """JNS(제니스) 전용 — 나머지 창고와 완전히 독립적으로 실행.
    JNS는 데이터량이 압도적으로 커서 같은 크롤 배치에 있으면 전체 사이클의
    하한선을 정해버리므로, 자기 페이스대로 도는 별도 잡으로 분리."""
    start = time.time()
    jns_log.info("─" * 50)
    jns_log.info("JNS 파이프라인 시작")

    try:
        with _hang_watchdog("run_jns_pipeline"):
            # 1. 단독 크롤링
            jns_raw = crawler.crawl_one(JNS_WAREHOUSE)
            if jns_raw is None or jns_raw.empty:
                jns_log.warning("JNS 크롤링 실패/데이터 없음 - 이번 라운드 스킵")
                return

            # 2. 정규화 (list_eda()의 JNS 처리 블록만 재사용)
            from back_end.back_eda_main import jns_only_eda
            normalized = jns_only_eda(jns_raw)
            if normalized.empty:
                jns_log.warning("정규화 후 데이터 없음 - 이번 라운드 스킵")
                return

            # 3. inventory diff 업데이트
            prev = snapshot.load()
            changed, new_snap = updater.update_diff(normalized, prev)
            snapshot.save(new_snap)

            # 3-1. 이고 차감 재적용 — 방금 크롤 원본으로 inventory 재고가 덮였으므로
            # moving_inventory에 남아있는(미입고) 행 기준으로 inventory 쪽만 다시 뺀다.
            # moving_inventory 자체는 run_pipeline이 시트에서 다시 읽어 갱신하므로
            # 여기선 현재 저장된 내용만 읽어 재적용한다.
            try:
                from pipeline.mysql_db import get_conn as _get_conn, apply_moving_deductions
                with _get_conn() as conn:
                    with conn.cursor() as cur:
                        # 익일 미리보기 행("익일 이고")은 아직 오늘 차감 대상이 아니므로 제외.
                        cur.execute(
                            "SELECT 상품명, 브랜드, 등급, ESTNO, BL, 이력번호, 재고, 출고창고, 이동창고 "
                            "FROM moving_inventory WHERE (비고 IS NULL OR 비고 != '익일 이고') AND id LIKE %s",
                            (datetime.now(ZoneInfo("Asia/Seoul")).strftime("%Y%m%d") + "_%",)
                        )
                        current_moving = cur.fetchall()
                    apply_moving_deductions(conn, current_moving, deduct_targets=("inventory",))
            except Exception as e:
                jns_log.warning(f"이고 차감 재적용 실패: {e}")

        import pandas as _pd
        eda_qty = int(_pd.to_numeric(normalized["재고수량"], errors="coerce").fillna(0).sum()) \
            if "재고수량" in normalized.columns else 0
        fs_qty  = sum(v.get("재고", 0) or 0 for v in new_snap.values())
        qty_diff = eda_qty - fs_qty
        qty_note = f" ★ {qty_diff}박스 차이" if qty_diff != 0 else ""

        # 크롤링 탭(관리자 전용, 2026-09-16) — 제니스는 우리 시스템에서 "곤"으로
        # 시작하는 모든 창고(곤지암/곤CS/곤대청 등)를 통합한 개념이라 "제니스" 한
        # 줄로 기록. 실패해도 본 업로드에는 영향 없게 격리.
        try:
            from pipeline.mysql_db import get_conn as _get_conn2, record_crawl_source_totals as _record_crawl_totals
            with _get_conn2() as _conn:
                _record_crawl_totals(_conn, {"제니스": eda_qty})
        except Exception as _e:
            jns_log.warning(f"크롤링 탭 원본재고 기록 실패: {_e}")

        elapsed = time.time() - start
        jns_log.info(
            f"완료 | EDA {len(normalized)}건/{eda_qty}박스 → MySQL {len(new_snap)}건/{fs_qty}박스{qty_note} | 변경 {changed}건 | {elapsed:.1f}초 소요"
        )
        _record_status("run_jns_pipeline", "OK")

    except Exception as e:
        jns_log.error(f"JNS 파이프라인 오류: {e}", exc_info=True)
        _record_status("run_jns_pipeline", "ERROR")


def run_ace_pipeline():
    """에이스냉장(기흥/처인/용인) 전용 — 동시접속 1명 제한(2번째부터 404)이라
    메인 1분 주기와 완전히 분리해 정각마다 단독 실행한다."""
    start = time.time()
    ace_log.info("─" * 50)
    ace_log.info("에이스 파이프라인 시작")

    crawl_start = time.time()
    try:
        with _hang_watchdog("run_ace_pipeline"):
            from back_end.crawling_handmade import crawling_ace
            from back_end.replace_name import replace_name
            from back_end.eda_standard import eda_standard

            ace_df = crawling_ace()
            if ace_df is None or ace_df.empty:
                ace_log.warning("에이스 데이터 없음 - 이번 라운드 스킵")
                return

            ace_df = replace_name(ace_df)
            ace_df = eda_standard(ace_df)
            ace_df = replace_name(ace_df)
            # drop_duplicates()는 쓰지 않음: 서로 다른 로트가 상품/BL/재고수량/유통기한까지
            # 우연히 완전히 같으면 한쪽이 통째로 삭제되어 박스 수가 조용히 손실된다
            # (이 코드베이스 전역에서 금지하는 패턴 — back_eda_main.py의 azy_data와
            # 동일하게 재고수량만 별도로 합산). 2026-08-03, 다른 창고들엔 이미 적용된
            # 이 보호가 에이스 경로에만 빠져있던 걸 발견해 같이 맞춤.
            if "재고수량" in ace_df.columns:
                import pandas as _pd
                ace_df["재고수량"] = _pd.to_numeric(
                    ace_df["재고수량"].astype(str).str.replace(",", "", regex=False),
                    errors="coerce"
                ).fillna(0).astype(int)
                group_cols = [c for c in ace_df.columns if c != "재고수량"]
                ace_df = ace_df.groupby(group_cols, dropna=False, sort=False)["재고수량"].sum().reset_index()
            else:
                ace_df = ace_df.drop_duplicates().reset_index(drop=True)

            # 창고 하나(예: 용인)의 재고가 전부 빠져서 이번 크롤 결과에 그 창고 행이
            # 하나도 없으면, _upload_azy의 자동 scope(azy_df["창고"] 기준)가 그 창고를
            # stale 삭제 범위에서 빠뜨려 마지막 재고가 영원히 안 지워지고 남는다
            # (2026-08-03, 에이스용인 5일 전 재고가 안 지워지고 남아있던 사고 발견) —
            # 에이스 3개 창고는 항상 고정 scope로 명시.
            _upload_azy(ace_df, warehouse_scope=list(ACE_WAREHOUSES))

            # 이고 차감 재적용 — 방금 크롤 원본으로 에이스 창고 재고가 덮였으므로
            # moving_inventory에 남아있는(미입고) 행 기준으로 에이스 창고만 다시 뺀다.
            # run_pipeline은 azy_inventory를 1분마다 차감하지만 에이스 창고는 제외했으므로
            # (원본을 run_ace_pipeline만 갱신 — 안 그러면 매분 반복 차감돼 순식간에 0까지
            # 떨어짐, 2026-08-03 발견) 여기서 자기 사이클 직후 별도로 재적용해야 한다.
            # moving_inventory 자체는 run_pipeline이 시트에서 다시 읽어 갱신하므로
            # 여기선 현재 저장된 내용만 읽어 재적용한다.
            try:
                from pipeline.mysql_db import get_conn as _get_conn, apply_moving_deductions
                with _get_conn() as conn:
                    with conn.cursor() as cur:
                        # 익일 미리보기 행("익일 이고")은 아직 오늘 차감 대상이 아니므로 제외.
                        cur.execute(
                            "SELECT 상품명, 브랜드, 등급, ESTNO, BL, 이력번호, 재고, 출고창고, 이동창고 "
                            "FROM moving_inventory WHERE (비고 IS NULL OR 비고 != '익일 이고') AND id LIKE %s",
                            (datetime.now(ZoneInfo("Asia/Seoul")).strftime("%Y%m%d") + "_%",)
                        )
                        current_moving = cur.fetchall()
                    apply_moving_deductions(
                        conn, current_moving, deduct_targets=("azy_inventory",), deduct_warehouses=ACE_WAREHOUSES
                    )
            except Exception as e:
                ace_log.warning(f"이고 차감 재적용 실패: {e}")

        elapsed = time.time() - start
        ace_log.info(f"완료 | {len(ace_df)}건 | {elapsed:.1f}초 소요")
        _record_status("run_ace_pipeline", "OK")

    except Exception as e:
        ace_log.error(f"에이스 파이프라인 오류: {e}", exc_info=True)
        _record_status("run_ace_pipeline", "ERROR")


def run_zero_inventory_purge():
    """평일 20:00 — 재고·예약·가용 모두 0인 행 정리(2026-11-27)."""
    try:
        from pipeline.mysql_db import get_conn, purge_zero_inventory
        with get_conn() as conn:
            res = purge_zero_inventory(conn)
        for table, ids in res.items():
            log.info(f"0재고 행 삭제 [{table}] {len(ids)}건: {ids}")
    except Exception as e:
        log.error(f"0재고 행 삭제 실패: {e}", exc_info=True)


def run_notify_check():
    """입고 알림 감지(2026-11-27) — 매분, 수집 시간대에만."""
    try:
        from pipeline.mysql_db import get_conn
        from pipeline.notify import check_rules
        with get_conn() as conn:
            n = check_rules(conn)
        if n:
            log.info(f"입고 알림 {n}건 생성")
    except Exception as e:
        log.error(f"입고 알림 확인 실패: {e}", exc_info=True)


def run_daily_snapshot():
    """평일 장 마감(17:10) 직후 1회 — 오늘 최종 재고를 yesterday_* 테이블로 복사.
    업데이트 탭이 다음날 이 스냅샷과 비교해서 "어제 대비 뭐가 바뀌었나"를 보여준다.
    같은 타이밍에 ACTIVE 예약(홀딩) 수량도 past_holding_records에 하루치로 쌓아
    예약현황의 "어제예약" 열이 쓸 기준선을 남긴다(2026-08-31)."""
    log.info("일일 스냅샷(yesterday_inventory) 갱신 시작")
    try:
        from pipeline.mysql_db import get_conn, snapshot_daily, snapshot_holding_history
        with get_conn() as conn:
            snapshot_daily(conn)
            snapshot_holding_history(conn)
        log.info("일일 스냅샷 갱신 완료")
    except Exception as e:
        log.error(f"일일 스냅샷 갱신 실패: {e}", exc_info=True)


def reset_changes_log():
    """changes_log 월간 초기화 — 매달 1일 자정에 통째로 비움."""
    log.info("changes_log 월간 초기화")
    try:
        from pipeline.mysql_db import get_conn
        with get_conn() as conn:
            with conn.cursor() as cur:
                cur.execute("TRUNCATE TABLE changes_log")
        log.info("changes_log 초기화 완료")
    except Exception as e:
        log.error(f"changes_log 초기화 실패: {e}")


def run_drive_backup():
    """매시간 정각 — 재고장/예약현황/타창고매출현황/단가표를 엑셀로 이동식 디스크(D:)에 백업
    (같은 파일명 덮어쓰기, 2026-09-09 사용자 요청 — Google Drive API가 계속 막혀서 로컬 백업으로 전환)."""
    log.info("백업 시작")
    try:
        from pipeline.backup_drive import run_backup
        run_backup()
        log.info("백업 완료")
        _record_status("run_drive_backup", "OK")
    except Exception as e:
        log.error(f"백업 실패: {e}", exc_info=True)
        _record_status("run_drive_backup", "ERROR")


def _record_status(job: str, result: str) -> None:
    """하트비트 기록 자체가 실패해도 파이프라인엔 영향 없게 여기서만 삼킨다."""
    try:
        from pipeline.mysql_db import record_pipeline_status
        record_pipeline_status(job, result)
    except Exception as e:
        log.warning(f"파이프라인 상태 기록 실패({job}): {e}")


def _in_operating_hours(dt: datetime) -> bool:
    if dt.weekday() >= 5:  # 토(5), 일(6) 제외
        return False
    return (dt.hour == 7 and dt.minute == 0) or \
           (7 < dt.hour < 19) or \
           (dt.hour == 19 and dt.minute == 0)


def main():
    from back_end.crawling_handmade import cleanup_orphaned_chrome
    log.info("이전 실행에서 남은 좀비 헤드리스 크롬 정리 중...")
    cleanup_orphaned_chrome()

    log.info("=" * 50)
    log.info("창고 재고 파이프라인 서비스 시작")
    log.info("스케줄: 나머지창고/JNS 평일 07:00~19:00 1분 간격(서로 독립) + 에이스 정각 1시간 간격 별도")
    log.info("=" * 50)

    scheduler = BlockingScheduler(timezone="Asia/Seoul")

    # 평일(월~금) 07:00~18:59 매분 실행 + 19:00 마지막 실행
    trigger = OrTrigger([
        CronTrigger(hour="7-18", minute="*", day_of_week="mon-fri", timezone="Asia/Seoul"),
        CronTrigger(hour="19",   minute="0", day_of_week="mon-fri", timezone="Asia/Seoul"),
    ])

    scheduler.add_job(
        run_pipeline,
        trigger,
        max_instances=1,
        coalesce=True,
        misfire_grace_time=30,
        id="warehouse_pipeline",
    )

    # JNS(제니스) 전용 — 나머지 창고와 같은 1분 간격이지만 완전히 독립된 잡.
    # JNS가 오래 걸려도 나머지 창고 사이클을 기다리게 하지 않는다.
    scheduler.add_job(
        run_jns_pipeline,
        trigger,
        max_instances=1,
        coalesce=True,
        misfire_grace_time=30,
        id="jns_pipeline",
    )

    # 에이스냉장 전용 — 평일 07~18시 정각 + 18:59(마지막 실행)에, 메인 잡과 완전히 독립적으로 실행.
    # 동시접속 1명 제한 사이트라 메인 파이프라인 소요시간(최대 ~150초)과 무관하게
    # 매 정각에 정확히 트리거되도록 별도 잡으로 분리. 마지막 실행만 19:00 대신 18:59로 앞당김.
    ace_trigger = OrTrigger([
        CronTrigger(hour="7-18", minute="0", day_of_week="mon-fri", timezone="Asia/Seoul"),
        CronTrigger(hour="18",   minute="59", day_of_week="mon-fri", timezone="Asia/Seoul"),
    ])

    scheduler.add_job(
        run_ace_pipeline,
        ace_trigger,
        max_instances=1,
        coalesce=True,
        misfire_grace_time=60,
        id="ace_pipeline",
    )

    # 매달 1일 00:00에 changes_log 통째로 초기화
    scheduler.add_job(
        reset_changes_log,
        CronTrigger(day=1, hour=0, minute=0, timezone="Asia/Seoul"),
        id="changes_log_reset",
    )

    # 평일 장 마감(19:10, 메인/JNS 19:00·에이스 18:59 마지막 실행 이후) 스냅샷
    scheduler.add_job(
        run_daily_snapshot,
        CronTrigger(hour="19", minute="10", day_of_week="mon-fri", timezone="Asia/Seoul"),
        id="daily_snapshot",
    )

    # 평일 07:00~19:05 매분 — 입고 알림 감지(2026-11-27). 수집이 끝난 뒤의 재고를 보도록 30초에.
    scheduler.add_job(
        run_notify_check,
        OrTrigger([
            CronTrigger(hour="7-18", minute="*", second="30", day_of_week="mon-fri", timezone="Asia/Seoul"),
            CronTrigger(hour="19", minute="0-5", second="30", day_of_week="mon-fri", timezone="Asia/Seoul"),
        ]),
        max_instances=1,
        coalesce=True,
        id="notify_check",
    )

    # 평일 20:00 — 재고·예약·가용 모두 0인 행 삭제(2026-11-27, 주말 제외)
    scheduler.add_job(
        run_zero_inventory_purge,
        CronTrigger(hour="20", minute="0", day_of_week="mon-fri", timezone="Asia/Seoul"),
        misfire_grace_time=600,
        id="zero_inventory_purge",
    )

    # 월~토 01:00 — 전날 작성된 새벽배차 이고 처리(출고증·처리 체크 반영, moving_reader 01:00 기준)
    # 후 0재고 정리(2026-12-10 사용자 요청).
    def run_dawn_moving():
        run_pipeline()
        run_zero_inventory_purge()

    scheduler.add_job(
        run_dawn_moving,
        CronTrigger(hour="1", minute="0", day_of_week="mon-sat", timezone="Asia/Seoul"),
        max_instances=1,
        misfire_grace_time=600,
        id="dawn_moving",
    )

    # 매시간 정각 — 재고장/예약현황/타창고매출현황/단가표 Drive 백업(2026-09-09)
    scheduler.add_job(
        run_drive_backup,
        CronTrigger(minute=0, timezone="Asia/Seoul"),
        max_instances=1,
        coalesce=True,
        misfire_grace_time=300,
        id="drive_backup",
    )

    def _shutdown(signum, frame):
        log.info("종료 신호 수신 - 스케줄러 중지")
        scheduler.shutdown(wait=False)

    signal.signal(signal.SIGINT, _shutdown)
    # SIGTERM: Linux/NSSM 지원, Windows 환경에 따라 다를 수 있음
    try:
        signal.signal(signal.SIGTERM, _shutdown)
    except (OSError, ValueError):
        pass

    # 운영 시간 내에 시작하면 즉시 1회 실행
    now = datetime.now()
    if _in_operating_hours(now):
        log.info(f"운영 시간 내 시작({now.strftime('%H:%M')}) - 즉시 1회 실행")
        run_pipeline()
        run_jns_pipeline()
    else:
        log.info(f"현재 시각 {now.strftime('%H:%M')} - 운영 시간(평일 07:00~19:00) 외, 다음 평일 07:00까지 대기")

    try:
        scheduler.start()
    except (KeyboardInterrupt, SystemExit):
        log.info("서비스 종료")


if __name__ == "__main__":
    main()
