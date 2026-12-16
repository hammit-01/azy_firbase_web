"""입고 알림(2026-11-27).

직원이 "어느 창고에 어떤 상품(브랜드/등급/상품명)이 들어오면 알려줘" 규칙을 만들면,
파이프라인이 매분 재고를 보고 새 로트가 생기거나 수량이 늘어난 행을 찾아 받을
직원들에게 알림을 쌓는다. 화면은 로그인 팝오버의 종 버튼 배지로 보여준다.

감지 방식: 규칙마다 "지난번에 본 수량"(notify_seen)을 행 단위로 기억해 두고,
  - 처음 보는 행이고 재고 > 0       → 입고(새 로트)
  - 본 적 있는 행이고 재고가 늘어남  → 입고(수량 증가)
  - 사라진 행은 기억에서 지움        → 나중에 다시 생기면 새 로트로 잡힘
규칙을 만든 순간의 재고는 기준선으로만 저장(알림 없음).

부족 알림(2026-12-16, 종류="부족"): 조건에 맞는 행들의 가용 합계(실재고 − 예약 − 출고, 음수 행은 0)가
기준수량 이하로 떨어지면 한 번 알리고(부족중=1), 다시 기준 위로 올라가면 부족중=0으로 되돌려
다음에 또 떨어질 때 다시 알린다. 만들 때 이미 기준 이하면 그 자리에서 한 번 알린다.
"""
import json
import uuid
from datetime import datetime
from zoneinfo import ZoneInfo

_TABLES_READY = False


def ensure_tables(conn) -> None:
    global _TABLES_READY
    if _TABLES_READY:
        return
    with conn.cursor() as cur:
        cur.execute(
            "CREATE TABLE IF NOT EXISTS notify_rules ("
            " id VARCHAR(32) PRIMARY KEY, 창고 TEXT, 상품명 VARCHAR(100) DEFAULT '',"
            " 브랜드 VARCHAR(100) DEFAULT '', 등급 VARCHAR(50) DEFAULT '', ESTNO VARCHAR(50) DEFAULT '', 대상 TEXT,"
            " 생성자 VARCHAR(50), created_at DATETIME, active TINYINT DEFAULT 1)"
        )
        cur.execute(
            "CREATE TABLE IF NOT EXISTS notify_seen ("
            " rule_id VARCHAR(32), item_key VARCHAR(255), qty INT,"
            " PRIMARY KEY (rule_id, item_key))"
        )
        cur.execute(
            "CREATE TABLE IF NOT EXISTS notifications ("
            " id BIGINT AUTO_INCREMENT PRIMARY KEY, rule_id VARCHAR(32), 받는사람 VARCHAR(50),"
            " message VARCHAR(500), 창고 VARCHAR(50), 상품명 VARCHAR(100), 증가 INT, 현재 INT,"
            " created_at DATETIME, read_at DATETIME NULL, INDEX idx_recv (받는사람, read_at))"
        )
        # 나중에 추가한 칸(2026-11-27) — 먼저 만들어진 테이블에 없으면 추가.
        # notifications의 브랜드/등급/ESTNO는 받은 알림을 칸별로 보여주기 위함.
        for table, col, ddl in (
            ("notify_rules", "ESTNO", "VARCHAR(50) DEFAULT '' AFTER 등급"),
            ("notifications", "브랜드", "VARCHAR(100) DEFAULT '' AFTER 창고"),
            ("notifications", "등급", "VARCHAR(50) DEFAULT '' AFTER 브랜드"),
            ("notifications", "ESTNO", "VARCHAR(50) DEFAULT '' AFTER 상품명"),
            ("notifications", "item_key", "VARCHAR(255) DEFAULT '' AFTER rule_id"),  # 알림 클릭 → 재고장 행 바로 선택
            # 부족 알림(2026-12-16)
            ("notify_rules", "종류", "VARCHAR(8) DEFAULT '입고'"),
            ("notify_rules", "BL", "VARCHAR(50) DEFAULT ''"),
            ("notify_rules", "유통기한_from", "VARCHAR(10) DEFAULT ''"),
            ("notify_rules", "유통기한_to", "VARCHAR(10) DEFAULT ''"),
            ("notify_rules", "기준수량", "INT DEFAULT 0"),
            ("notify_rules", "부족중", "TINYINT DEFAULT 0"),
            ("notifications", "종류", "VARCHAR(8) DEFAULT '입고'"),
        ):
            cur.execute(f"SHOW COLUMNS FROM {table} LIKE %s", (col,))
            if not cur.fetchone():
                cur.execute(f"ALTER TABLE {table} ADD COLUMN {col} {ddl}")
    _TABLES_READY = True


def _now():
    return datetime.now(ZoneInfo("Asia/Seoul")).strftime("%Y-%m-%d %H:%M:%S")


def _norm(v) -> str:
    return str(v or "").replace("​", "").strip().upper()


def matches(rule: dict, item: dict) -> bool:
    """프론트(js/notify.js)와 같은 규칙: 창고는 목록 중 하나, 상품명은 포함,
    브랜드·등급·ESTNO는 정확히 일치(대소문자 무시). 빈 조건은 전체."""
    if rule["창고"] and item.get("창고") not in rule["창고"]:
        return False
    if rule.get("상품명") and _norm(rule["상품명"]) not in _norm(item.get("상품명")):
        return False
    if rule.get("브랜드") and _norm(item.get("브랜드")) != _norm(rule["브랜드"]):
        return False
    if rule.get("등급") and _norm(item.get("등급")) != _norm(rule["등급"]):
        return False
    if rule.get("ESTNO") and _norm(item.get("ESTNO")) != _norm(rule["ESTNO"]):
        return False
    if rule.get("BL") and _norm(item.get("BL")) != _norm(rule["BL"]):
        return False
    exp = str(item.get("유통기한") or "").replace("-", ".")
    if rule.get("유통기한_from") and not (exp and exp >= rule["유통기한_from"].replace("-", ".")):
        return False
    if rule.get("유통기한_to") and not (exp and exp <= rule["유통기한_to"].replace("-", ".")):
        return False
    return True


def available_total(rule: dict, items: dict) -> tuple:
    """조건에 맞는 행들의 가용 합계(음수 행은 0)와, 알림 클릭 시 보여줄 대표 행 key(가용 가장 큰 행)."""
    hit = {k: max(0, int(r.get("가용재고") or 0)) for k, r in items.items() if matches(rule, r)}
    return sum(hit.values()), max(hit, key=hit.get, default="")


def shortage_step(total: int, threshold: int, was_short: bool) -> tuple:
    """→ (지금 알릴지, 새 부족중). 기준 이하로 처음 떨어질 때만 알리고, 기준 위로 올라오면 다시 켠다."""
    short = total <= threshold
    return (short and not was_short), short


def diff_arrivals(seen: dict, current: dict) -> list:
    """seen: {item_key: 지난번 수량}, current: {item_key: 지금 수량}
    → [(item_key, 증가량)] — 새 로트(재고>0) 또는 수량 증가."""
    out = []
    for key, qty in current.items():
        prev = seen.get(key)
        inc = qty if prev is None else qty - prev
        if inc > 0:
            out.append((key, inc))
    return out


def _load_rules(conn, active_only=True) -> list:
    with conn.cursor() as cur:
        cur.execute("SELECT * FROM notify_rules" + (" WHERE active=1" if active_only else ""))
        rows = cur.fetchall()
    for r in rows:
        r["창고"] = json.loads(r["창고"] or "[]")
        r["대상"] = json.loads(r["대상"] or "[]")
    return rows


def _load_items(conn) -> dict:
    """재고장 행 전체 + 가용재고(이고 표시행은 moving_inventory라 여기 안 들어옴)."""
    from pipeline.mysql_db import fetch_inventory_with_available
    today = datetime.now(ZoneInfo("Asia/Seoul")).strftime("%Y-%m-%d")
    items = {}
    with conn.cursor() as cur:
        for t in ("inventory", "azy_inventory"):
            for r in fetch_inventory_with_available(cur, t, today):
                items[f"{t}:{r['id']}"] = r
    return items


def _current_for(rule, items) -> dict:
    return {k: int(r["재고"] or 0) for k, r in items.items() if matches(rule, r)}


def _replace_seen(cur, rule_id, current: dict):
    cur.execute("DELETE FROM notify_seen WHERE rule_id=%s", (rule_id,))
    if current:
        cur.executemany(
            "INSERT INTO notify_seen (rule_id, item_key, qty) VALUES (%s,%s,%s)",
            [(rule_id, k, q) for k, q in current.items()],
        )


# ── API용 ─────────────────────────────────────────────────────

def create_rule(conn, body: dict) -> dict:
    ensure_tables(conn)
    rule = {
        "id": uuid.uuid4().hex,
        "창고": [w for w in body.get("창고") or [] if w],
        "상품명": (body.get("상품명") or "").strip(),
        "브랜드": (body.get("브랜드") or "").strip(),
        "등급": (body.get("등급") or "").strip().upper(),
        "ESTNO": (body.get("ESTNO") or "").strip(),
        "BL": (body.get("BL") or "").strip(),
        "유통기한_from": (body.get("유통기한_from") or "").strip().replace("-", "."),
        "유통기한_to": (body.get("유통기한_to") or "").strip().replace("-", "."),
        "종류": "부족" if body.get("종류") == "부족" else "입고",
        "기준수량": body.get("기준수량"),
        "대상": [n for n in body.get("대상") or [] if n],
        "생성자": body.get("생성자") or "",
    }
    if not rule["창고"] and not (rule["상품명"] or rule["브랜드"] or rule["등급"] or rule["ESTNO"] or rule["BL"]):
        raise ValueError("창고나 상품 조건을 하나 이상 정하세요")
    if rule["종류"] == "부족":
        try:
            rule["기준수량"] = int(rule["기준수량"])
        except (TypeError, ValueError):
            raise ValueError("기준 수량을 숫자로 입력하세요")
        if rule["기준수량"] < 0:
            raise ValueError("기준 수량은 0 이상이어야 합니다")
        if not (rule["상품명"] or rule["브랜드"] or rule["ESTNO"] or rule["BL"]):
            raise ValueError("부족 알림은 상품명·브랜드·EST·BL 중 하나 이상 정하세요")
    else:
        rule["기준수량"] = 0
    if not rule["대상"]:
        raise ValueError("받을 직원을 한 명 이상 고르세요")
    with conn.cursor() as cur:
        # 받는 사람은 만든 사람과 같은 부서(팀)만(2026-11-27). 부서가 없으면 본인만.
        cur.execute("SELECT 부서 FROM employees WHERE 이름=%s LIMIT 1", (rule["생성자"],))
        row = cur.fetchone()
        dept = (row or {}).get("부서")
        allowed = {rule["생성자"]}
        if dept:
            cur.execute("SELECT 이름 FROM employees WHERE 부서=%s", (dept,))
            allowed |= {r["이름"] for r in cur.fetchall()}
        outside = [n for n in rule["대상"] if n not in allowed]
        if outside:
            raise ValueError(f"같은 팀원만 받는 사람으로 지정할 수 있습니다: {', '.join(outside)}")
        items = _load_items(conn)
        rule["부족중"] = 0
        if rule["종류"] == "부족":
            total, key = available_total(rule, items)
            rule["현재가용"] = total
            if total <= rule["기준수량"]:  # 이미 기준 이하 — 바로 한 번 알림
                _send_shortage(cur, rule, items, total, key, _now())
                rule["부족중"] = 1
        cur.execute(
            "INSERT INTO notify_rules (id, 창고, 상품명, 브랜드, 등급, ESTNO, BL, 유통기한_from, 유통기한_to, 종류, 기준수량, 부족중, "
            "대상, 생성자, created_at, active) VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,1)",
            (rule["id"], json.dumps(rule["창고"], ensure_ascii=False), rule["상품명"], rule["브랜드"],
             rule["등급"], rule["ESTNO"], rule["BL"], rule["유통기한_from"], rule["유통기한_to"], rule["종류"],
             rule["기준수량"], rule["부족중"], json.dumps(rule["대상"], ensure_ascii=False), rule["생성자"], _now()),
        )
        if rule["종류"] == "입고":
            # 지금 있는 재고는 기준선 — 만든 직후 알림이 쏟아지지 않게
            _replace_seen(cur, rule["id"], _current_for(rule, items))
    return rule


def _rule_label(rule: dict) -> str:
    parts = [rule.get("브랜드"), rule.get("등급"), rule.get("상품명")]
    label = " ".join(x for x in parts if x) or "조건 상품"
    if rule.get("ESTNO"):
        label += f" (EST {rule['ESTNO']})"
    if rule.get("BL"):
        label += f" BL {rule['BL']}"
    return label


def _send_shortage(cur, rule: dict, items: dict, total: int, key: str, now: str) -> int:
    it = items.get(key) or {}
    where = "·".join(rule["창고"]) or "전체 창고"
    msg = f"[{where}] {_rule_label(rule)} 가용 {total}박스 — 기준 {rule['기준수량']}박스 이하"
    for person in rule["대상"]:
        # 부족 알림은 증가 칸에 기준수량, 현재 칸에 가용 합계를 넣는다(화면이 종류로 구분해 표시)
        cur.execute(
            "INSERT INTO notifications (rule_id, item_key, 받는사람, message, 창고, 브랜드, 등급, 상품명, ESTNO, 증가, 현재, created_at, 종류) "
            "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,'부족')",
            (rule["id"], key, person, msg, where if not it else it.get("창고"), rule.get("브랜드") or it.get("브랜드") or "",
             rule.get("등급") or "", rule.get("상품명") or it.get("상품명") or "", rule.get("ESTNO") or "",
             rule["기준수량"], total, now),
        )
    return len(rule["대상"])


def list_rules(conn, user: str) -> list:
    """내가 만들었거나 내가 받는 규칙. 관리자(권한 관리자·직급 총괄)는 전 직원 규칙(2026-12-16)."""
    ensure_tables(conn)
    with conn.cursor() as cur:
        cur.execute("SELECT 1 FROM employees WHERE 이름=%s AND (권한='관리자' OR 직급='총괄') LIMIT 1", (user,))
        is_admin = cur.fetchone() is not None
    return [r for r in _load_rules(conn) if is_admin or r["생성자"] == user or user in r["대상"]]


def delete_rule(conn, rule_id: str) -> None:
    ensure_tables(conn)
    with conn.cursor() as cur:
        cur.execute("DELETE FROM notify_rules WHERE id=%s", (rule_id,))
        cur.execute("DELETE FROM notify_seen WHERE rule_id=%s", (rule_id,))


def list_inbox(conn, user: str, limit: int = 100) -> dict:
    ensure_tables(conn)
    with conn.cursor() as cur:
        cur.execute(
            "SELECT id, item_key, message, 창고, 브랜드, 등급, 상품명, ESTNO, 증가, 현재, created_at, read_at, 종류 FROM notifications "
            "WHERE 받는사람=%s ORDER BY id DESC LIMIT %s",
            (user, limit),
        )
        rows = cur.fetchall()
        cur.execute("SELECT COUNT(*) AS n FROM notifications WHERE 받는사람=%s AND read_at IS NULL", (user,))
        unread = int(cur.fetchone()["n"])
    return {"unread": unread, "data": rows}


def mark_read(conn, user: str) -> None:
    """받은 알림 모두 읽음."""
    ensure_tables(conn)
    with conn.cursor() as cur:
        cur.execute("UPDATE notifications SET read_at=%s WHERE 받는사람=%s AND read_at IS NULL", (_now(), user))


def set_read(conn, user: str, notif_id: int, read: bool) -> None:
    """알림 하나 읽음/안읽음 전환 — 본인 알림만."""
    ensure_tables(conn)
    with conn.cursor() as cur:
        cur.execute(
            "UPDATE notifications SET read_at=%s WHERE id=%s AND 받는사람=%s",
            (_now() if read else None, notif_id, user),
        )


def delete_notification(conn, user: str, notif_id: int) -> None:
    """받은 알림 하나 삭제 — 본인 알림만."""
    ensure_tables(conn)
    with conn.cursor() as cur:
        cur.execute("DELETE FROM notifications WHERE id=%s AND 받는사람=%s", (notif_id, user))


def delete_all_notifications(conn, user: str) -> int:
    """받은 알림 전체 삭제(2026-12-16) — 본인 알림만, 알림 설정(규칙)은 그대로."""
    ensure_tables(conn)
    with conn.cursor() as cur:
        return cur.execute("DELETE FROM notifications WHERE 받는사람=%s", (user,))


# ── 파이프라인용 ──────────────────────────────────────────────

def check_rules(conn) -> int:
    """활성 규칙 전부 검사 → 입고분을 받을 직원별로 notifications에 쌓는다. 쌓은 건수 반환."""
    ensure_tables(conn)
    rules = _load_rules(conn)
    if not rules:
        return 0
    items = _load_items(conn)
    now = _now()
    created = 0
    with conn.cursor() as cur:
        for rule in rules:
            if rule.get("종류") == "부족":
                total, key = available_total(rule, items)
                alert, short = shortage_step(total, int(rule.get("기준수량") or 0), bool(rule.get("부족중")))
                if alert:
                    created += _send_shortage(cur, rule, items, total, key, now)
                if short != bool(rule.get("부족중")):
                    cur.execute("UPDATE notify_rules SET 부족중=%s WHERE id=%s", (int(short), rule["id"]))
                continue
            cur.execute("SELECT item_key, qty FROM notify_seen WHERE rule_id=%s", (rule["id"],))
            seen = {r["item_key"]: int(r["qty"] or 0) for r in cur.fetchall()}
            current = _current_for(rule, items)
            for key, inc in diff_arrivals(seen, current):
                it = items[key]
                label = " ".join(x for x in (it.get("브랜드"), it.get("등급"), it.get("상품명")) if x)
                if it.get("ESTNO"):
                    label += f" (EST {it['ESTNO']})"
                msg = f"[{it.get('창고')}] {label} +{inc}박스 입고 (현재 {current[key]}박스)"
                for person in rule["대상"]:
                    cur.execute(
                        "INSERT INTO notifications (rule_id, item_key, 받는사람, message, 창고, 브랜드, 등급, 상품명, ESTNO, 증가, 현재, created_at) "
                        "VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)",
                        (rule["id"], key, person, msg, it.get("창고"), it.get("브랜드") or "", it.get("등급") or "",
                         it.get("상품명"), it.get("ESTNO") or "", inc, current[key], now),
                    )
                    created += 1
            if current != seen:
                _replace_seen(cur, rule["id"], current)
    return created


if __name__ == "__main__":
    rule = {"창고": ["곤지암", "CS", "SWC"], "상품명": "냉장알목심", "브랜드": "excel", "등급": "pr"}
    assert matches(rule, {"창고": "곤지암", "상품명": "냉장알목심", "브랜드": "EXCEL", "등급": "PR"})
    assert not matches(rule, {"창고": "곤지암", "상품명": "냉장알목심", "브랜드": "EXCEL", "등급": "CAB"})
    assert not matches(rule, {"창고": "대재", "상품명": "냉장알목심", "브랜드": "EXCEL", "등급": "PR"})
    # ESTNO 지정 시 일치해야, 비우면 구별 없음
    assert matches({**rule, "ESTNO": "86r"}, {"창고": "CS", "상품명": "냉장알목심", "브랜드": "EXCEL", "등급": "PR", "ESTNO": "86R"})
    assert not matches({**rule, "ESTNO": "86R"}, {"창고": "CS", "상품명": "냉장알목심", "브랜드": "EXCEL", "등급": "PR", "ESTNO": "245L"})
    assert matches(rule, {"창고": "CS", "상품명": "냉장알목심", "브랜드": "EXCEL", "등급": "PR", "ESTNO": "245L"})
    # 새 로트(재고>0), 수량 증가, 감소·동일·새 로트 0박스는 알림 없음
    assert diff_arrivals({"a": 10, "b": 5, "c": 3}, {"a": 15, "b": 5, "c": 1, "d": 7, "e": 0}) == [("a", 5), ("d", 7)]
    # BL 일치, 유통기한 범위(날짜칸 2028-01-01 형식도 받음)
    item = {"창고": "CS", "상품명": "냉장알목심", "브랜드": "EXCEL", "등급": "PR", "BL": "abc1", "유통기한": "2028.03.01"}
    assert matches({**rule, "BL": "ABC1"}, item) and not matches({**rule, "BL": "X"}, item)
    assert matches({**rule, "유통기한_from": "2028-01-01", "유통기한_to": "2028.03.01"}, item)
    assert not matches({**rule, "유통기한_from": "2028.03.02"}, item)
    # 부족: 가용 합계(음수 행 0), 기준 이하로 처음 떨어질 때만, 올라오면 다시 켜짐
    its = {"a": {**item, "가용재고": 30}, "b": {**item, "가용재고": -5}, "c": {**item, "창고": "대재", "가용재고": 99}}
    assert available_total(rule, its) == (30, "a")
    assert shortage_step(30, 50, False) == (True, True)
    assert shortage_step(20, 50, True) == (False, True)
    assert shortage_step(60, 50, True) == (False, False)
    assert shortage_step(50, 50, False) == (True, True)
    print("notify self-check OK")
