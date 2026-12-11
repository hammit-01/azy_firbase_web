"""이고(창고이동) 취합 시트 → moving_inventory 동기화용 리더."""
import logging
import re
from datetime import datetime
from zoneinfo import ZoneInfo

from pipeline.mysql_db import moving_client_label

log = logging.getLogger("moving_reader")

SHEET_ID  = "1z7nYU9lfQT7d5boRwiU-zttwx90uVlUw2Y77Ydok6LY"  # 2026-08-03, "창고 이고"+"창고 홀딩" 통합된 "창고 취합"으로 교체
CRED_PATH = "azycompany-2c80615785a2.json"

_COL = {
    "item":         "품목",
    "brand":        "브랜드",
    "grade":        "등급",
    "estno":        "EST",
    "qty":          "수량",
    "bl":           "BL",
    "warehouse":    "출고창고",
    "to_warehouse": "이고창고",
    "note":         "수정사항",
    "processed":    "처리",
    "party":        "매출처",  # 2026-12-07 Apps Script가 이고_ 탭 끝에 추가
    "slip":         "출고증",  # 2026-12-07 — 당일 탭에서 채워져 있으면 출고 내려간 것
    "cancel":       "취소",    # 2026-12-08 — Apps Script가 취소 행도 넘김(발주장 취소 표시용)
    "dispatcher":   "배차자",  # 2026-12-08 — 새벽/1616도 넘김(새벽마장/오후마장 구분)
    "resv_party":   "예약거래처",  # 2026-12-09 — 예약 잡은 거래처(매출처와 다르거나 비었을 때)
    "weight":       "실중량",      # 2026-12-11 — "계근X"면 출고증 대신 처리 체크로 출고 판정
}

_TRUTHY = (True, "TRUE", "true", "True", 1, "1")

# 창고가 아니라 바로 거래처로 나가는 "이동창고" — 이 경우 재고장 비고에 매출처를 보여준다(2026-12-07)
_DIRECT_DESTS = ("직배", "싱싱배송", "미트박스")


def _tab_name(dt=None) -> str:
    if dt is None:
        dt = datetime.now(ZoneInfo("Asia/Seoul"))
    return "이고_" + dt.strftime("%Y-%m-%d")


def load_moving_rows(dt=None) -> list[dict]:
    """dt 탭(기본 오늘)의 이고 취합 행 → [{id, 상품명, 브랜드, 등급, ESTNO, 재고,
    BL, 이동창고, 비고}, ...] 실패 시 [] 반환(파이프라인 중단 없음).

    익일 미리보기(2026-08-24): dt에 내일 날짜를 넘기면 내일 탭을 읽되, 각 행의
    id를 그 탭 날짜 기준으로 만들고(오늘 탭 id와 안 겹치게) 비고에 "익일 이고"를
    붙인다 — 호출부(scheduler.py)가 이 결과를 apply_moving_deductions()에는
    절대 넘기지 않고 sync_moving_inventory()에만 얹어서, 재고 차감 없이 재고장에
    미리보기 행으로만 보이게 한다."""
    try:
        import gspread
    except ImportError:
        log.warning("gspread 미설치 (pip install gspread) → 스킵")
        return []

    if dt is None:
        dt = datetime.now(ZoneInfo("Asia/Seoul"))
    is_today = dt.date() == datetime.now(ZoneInfo("Asia/Seoul")).date()

    tab = _tab_name(dt)
    today = dt.strftime("%Y%m%d")
    try:
        gc = gspread.service_account(filename=CRED_PATH)
        sh = gc.open_by_key(SHEET_ID)
        ws = sh.worksheet(tab)
    except Exception as e:
        log.warning(f"탭 '{tab}' 열기 실패: {e} → 스킵")
        return []

    try:
        rows = ws.get_all_records(numericise_ignore=["all"])
    except Exception as e:
        log.warning(f"데이터 읽기 실패: {e}")
        return []

    result = []
    for i, row in enumerate(rows, start=1):
        item = str(row.get(_COL["item"], "") or "").strip()
        if not item:
            continue
        # '처리'(입고 완료) 체크된 행 — 재고장·예약에서는 빼고(scheduler.py), 발주장 출고증 갱신에만 쓴다(2026-12-08).
        processed = row.get(_COL["processed"]) in _TRUTHY
        try:
            qty = int(float(str(row.get(_COL["qty"], "") or "0").replace(",", "")))
        except (ValueError, TypeError):
            qty = 0
        bl = str(row.get(_COL["bl"], "") or "").strip()
        if re.search(r"[가-힣]", bl):
            continue  # BL에 한글(“OO 출고분” 등)이 있으면 제외(2026-12-08 사용자 규칙)
        # BL을 미리 알 수 없는 이고 항목("출고분")은 BL 자리에 "OO 출고분" 같은
        # 안내 문구만 있고, 대신 수정사항 열에 이력번호를 미리 적어둔다 — 도착/출발
        # 매칭을 BL 대신 이력번호(뒤 4자리, id 안에 포함돼 있음)로 대체한다
        # (2026-08-04, 사용자 설명으로 도입).
        row_note = str(row.get(_COL["note"], "") or "").strip()
        history_last4 = row_note[-4:] if ("출고분" in bl and row_note) else ""
        to_wh = str(row.get(_COL["to_warehouse"], "") or "").strip()
        party = str(row.get(_COL["party"], "") or "").strip()

        from_wh = str(row.get(_COL["warehouse"], "") or "").strip()
        dispatcher = re.sub(r"\s+", "", str(row.get(_COL["dispatcher"], "") or ""))
        slip = str(row.get(_COL["slip"], "") or "").strip()
        # 출고증 = 출고 내려감 판정(2026-12-08 사용자 규칙, 당일 탭만 — 내일 탭은 출고증이 있어도 아님):
        # - 모든 배차자: 출고일 당일 08:00부터(2026-12-10 — 일반 예약 수량내림과 같은 시각. 전날 미리 적힌
        #   출고증으로 첫 사이클에 풀려 크롤링 재고가 줄기 전에 가용이 부풀던 문제)
        now_t = datetime.now(ZoneInfo("Asia/Seoul")).strftime("%H:%M")
        shipped = is_today and bool(slip) and now_t >= "08:00"
        # 새벽은 전날 작성하면서 처리·출고증을 미리 채워 둔다 — 출고일 08:00 전까지는 처리 체크를 무시하고
        # 예약·이동 표시를 유지한다(2026-12-08 사용자 규칙).
        if dispatcher == "새벽" and not (is_today and now_t >= "08:00"):
            processed = False
        # 실중량 "계근X"(계근 안 함) 행은 출고증이 먼저 적혀 있어도 창고 처리가 안 끝난 것 — 처리 체크 때 출고로 본다
        # (2026-12-11 사용자 규칙)
        if "계근" in str(row.get(_COL["weight"], "") or ""):
            shipped = is_today and processed and now_t >= "08:00"
        result.append({
            "id":     f"{today}_{i}",
            "상품명":  item,
            "브랜드":  str(row.get(_COL["brand"], "") or "").strip(),
            "등급":    str(row.get(_COL["grade"], "") or "").strip(),
            "ESTNO":  str(row.get(_COL["estno"], "") or "").strip(),
            "재고":    qty,
            "BL":     bl,
            "이력번호": history_last4,
            "출고창고": from_wh,
            "이동창고": to_wh,
            "배차자":  dispatcher,
            "매출처":  party,
            "예약거래처": str(row.get(_COL["resv_party"], "") or "").strip(),
            "_tab_date": dt.strftime("%Y-%m-%d"),  # 자동예약 출고일·중복키용(DB엔 안 들어감)
            # 당일 탭 + 출고증 채워짐 = 출고 내려감. 내일 탭은 출고증이 있어도 아님(2026-12-07 사용자 규칙).
            "_shipped": shipped,
            "출고증": slip,  # 발주장 출고증 칸(2026-12-08)
            # 시트에서 취소된 행 — 발주장 취소 표시에만 쓰고 재고장·예약에는 안 넘긴다(scheduler.py).
            "_cancelled": row.get(_COL["cancel"]) in _TRUTHY,
            "_processed": processed,
            # 오늘 탭은 시트의 "수정사항" 메모를 그대로 노출(기존 동작 유지),
            # 내일 탭은 이 메모를 덮고 "익일 이고" 태그로 확정 — scheduler.py의
            # 재차감 제외 필터와 firebase.js의 미리보기 구분이 이 문자열과
            # 정확히 일치해야 동작한다(2026-08-26, row_note와 변수명이 같아서
            # 이 태그가 한 번도 실제로 안 붙던 버그 수정).
            # 직배는 비고에 "이고일자 매출처"(예: 12/8 소리소, "전량" 뺌), 미트박스·싱싱배송은
            # "이고일자 이동창고"(예: 12/8 미트박스) — 자동예약 거래처와 같은 규칙(moving_client_label).
            # 그래서 내일 탭 구분은 비고 대신 id 앞의 탭 날짜(YYYYMMDD)로 한다(scheduler.py, firebase.js).
            # 2026-12-08부터 이동창고 전부 "일자 + 곤지암 이고/마장/배민/수탁/미트박스/거래처(직배)".
            "비고":    moving_client_label({"_tab_date": dt.strftime("%Y-%m-%d"), "이동창고": to_wh, "매출처": party,
                                            "출고창고": from_wh, "배차자": dispatcher}),
        })

    # 같은 이고 요청이 시트에 행만 다르게 중복 입력된 경우 방지 — apply_moving_deductions는
    # id(행 인덱스) 기준 이력이 없어 매 사이클 moving_rows를 그대로 다시 차감하므로,
    # 여기서 걸러두지 않으면 홀딩 시트에서 났던 것과 같은 중복 차감이 그대로 재현된다
    # (2026-08-05, 홀딩 시트 중복 처리 버그 수정 후 같은 패턴 점검하며 추가).
    seen: dict = {}
    deduped = []
    for row in result:
        key = (row["상품명"], row["브랜드"], row["등급"], row["ESTNO"],
               row["BL"], row["이력번호"], row["출고창고"], row["이동창고"], row["재고"], row["_cancelled"], row["_processed"])
        if key in seen:
            log.warning(f"  [이고] 중복 행 스킵: {row['상품명'][:20]} / {row['BL']} (첫 등장: {seen[key]})")
            continue
        seen[key] = row["id"]
        deduped.append(row)

    log.info(f"  [이고] '{tab}' 탭 {len(deduped)}건 로드" + (f" ({len(result)-len(deduped)}건 중복 제외)" if len(deduped) != len(result) else ""))
    return deduped
