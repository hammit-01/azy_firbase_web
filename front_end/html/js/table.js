import { state } from "./state.js";
import { dom } from "./dom.js";
import { employeeSelect, stateSelect, dispatcherSelect, moveWarehouseSelect, employeeAutocomplete } from "./panel.js";
import { getStoredUser, hasEditorAccess, hasPriceEditAccess, hasWarehouseMovesAccess, hasReservationsFullAccess } from "./login.js";
import { getAllReservations, getAllOutbound, getAllPrices, getOrderSheet, getYesterdayReservationQty, getAllWarehouseMoves } from "./firestoreService.js";
import { fetchPipelineStatus, fetchCrawlTotals, fetchPipelineLogs, fetchGhostInventory } from "./api.js";

// 영문 브랜드를 한글 표기로 쳐도 검색되게 하는 별칭 테이블(2026-08-14).
// key: 한글 표기, value: 실제 데이터의 영문 브랜드값 — 데이터에 실제로 존재하는
// 브랜드 기준으로 만들었음. 새 브랜드 생기면 여기 추가.
export const BRAND_ALIASES = {
    "파이브스타": "5 STAR", "오스타": "5 STAR", "파이브": "5 STAR",
    "에이씨씨": "ACC", "에씨씨": "ACC",
    "아프코": "AFFCO",
    "에이에프지": "AFG", "에이에프쥐": "AFG",
    "아그로수퍼": "AGROSUPER", "아그로": "AGROSUPER",
    "알레한드로": "ALEJANDRO", "알레한": "ALEJANDRO",
    "에이엠지": "AMG",
    "에이엠에이치": "AMH",
    "에이엠피": "AMP",
    "오로라": "AURORA", "오로": "AURORA",
    "빈다리": "BINDAREE",
    "카지노": "CASINO",
    "셀라": "CELRA",
    "크릭스톤": "CREEKSTONE", "크릭": "CREEKSTONE",
    "엑셀": "EXCEL", "액셀": "EXCEL",
    "그린리": "GREENLEA",
    "하비": "HARVEY",
    "하이마운틴": "HIGH MOUNTAIN", "마운틴": "HIGH MOUNTAIN",
    "하이라이프": "HYLIFE", "라이프": "HYLIFE",
    "아이비피": "IBP",
    "아이씨피": "ICP",
    "아이에프티": "IFT",
    "인카를롭사": "INCARLOPSA", "잉카롭사": "INCARLOPSA", "잉카": "INCARLOPSA",
    "케켄": "KEKEN",
    "킬코이": "KILCOY",
    "리테라": "LITERA",
    "락스": "LOCKS", "록스": "LOCKS", "럭스": "LOCKS",
    "엔비피": "NBP", "앤비피": "NBP",
    "오키": "OAKEY",
    "올리멜": "OLYMEL", "올리맬": "OLYMEL",
    "오마하": "OMAHA",
    "파텔": "PATEL", "바텔": "PATEL",
    "페르디가오": "PERDIGAO", "페르디": "PERDIGAO",
    "피피씨에스": "PPCS","피피씨": "PPCS",
    "프로안": "PROAN",
    "리바삼": "RIVASAM", "리바쌈": "RIVASAM",
    "로스데라": "ROSDERRA", "로즈데라": "ROSDERRA",
    "루돌프": "RUDOLF",
    "사디아": "SADIA",
    "세아라": "SEARA", "씨에라": "SEARA", "시에라": "SEARA",
    "스미스필드": "SMITHFIELD", "스미스": "SMITHFIELD",
    "에스티엑스": "STX",
    "수카르네": "SUKARNE",
    "스위프트": "SWIFT",
    "테이즈": "TEYS", "티스": "TEYS",
    "토마스": "THOMAS",
    "티칸": "TICAN",
    "토니스": "TONNIES", "퇴니스": "TONNIES", "퇴니시": "TONNIES",
    "비브라": "VIBRA",
    "홀스톤": "WHOLESTONE",
    "윙햄": "WINGHAM",
    // 2026-11-27 사용자 제공 브랜드 한글 표기 추가분
    "애이에프지": "AFG", "에이애프지": "AFG", "애이애프지": "AFG",
    "아그로슈퍼": "AGROSUPER",
    "알래한드로": "ALEJANDRO",
    "애이앰애이치": "AMH", "애이엠에이치": "AMH",
    "애이앰피": "AMP",
    "에니멕스": "ANIMEX", "애니멕스": "ANIMEX", "애니맥스": "ANIMEX",
    "쎌라": "CELRA",
    "뎀코타": "DEMKOTA", "댐코타": "DEMKOTA",
    "액샐": "EXCEL",
    "프리빈": "FRIBIN",
    "이베리코": "IBERICO", "이배리코": "IBERICO",
    "아이시피": "ICP",
    "잉카롭싸": "INCARLOPSA", "인카롭사": "INCARLOPSA", "인카롭싸": "INCARLOPSA",
    "인테르간": "INTERGAN", "잉테르간": "INTERGAN", "인태르간": "INTERGAN", "잉태르간": "INTERGAN",
    "캐캔": "KEKEN", "캐켄": "KEKEN",
    "키니톤": "KINITON",
    "케이브이에스": "KVS", "캐이브이에스": "KVS", "캐이브애스": "KVS",
    "리태라": "LITERA",
    "마프리제스": "MAFRIGES", "마프리재스": "MAFRIGES",
    "멕스아그로": "MAXAGRO", "맥스아그로": "MAXAGRO",
    "메라미스트": "MERAMIST", "매라미스트": "MERAMIST",
    "놀란": "NOLAN",
    "패르디가오": "PERDIGAO", "패르디": "PERDIGAO",
    "피피시에스": "PPCS", "피피씨애스": "PPCS", "피피시애스": "PPCS",
    "로스대라": "ROSDERRA",
    "싸디아": "SADIA",
    "씨보드": "SEABOARD", "시보드": "SEABOARD",
    "씨애라": "SEARA", "시애라": "SEARA",
    "쇼케이스": "SHOWCASE", "쇼캐이스": "SHOWCASE",
    "스탠부르크": "STANBROKE", "스텐부르크": "STANBROKE", "스텐부루크": "STANBROKE", "스탠부루크": "STANBROKE",
    "애스티액스": "STX", "애스티엑스": "STX",
    "스카르네": "SUKARNE",
    "테니시": "TONNIES", "테니스": "TONNIES",
    "윙헴": "WINGHAM",
};

const WH_CLASS = {
    "곤지암": "wh-곤지암",
    "곤CS":   "wh-곤CS",
    "곤SWC":  "wh-곤SWC",
    "곤대재":  "wh-곤대재",
    "곤대청":  "wh-곤대청",
    "곤삼진2": "wh-곤삼진2",
    "곤에이스처인": "wh-곤에이스처인",
};

// 창고명 화면 표시 축약(2026-08-31) — 데이터/필터링은 원래 창고명 그대로 쓰고
// 화면에 찍히는 글자만 짧게 보여준다.
export const WH_DISPLAY_NAME = {
    "신우냉장": "신우",
    "효성냉장": "효성",
    "희창냉장": "희창",
    "CH": "시에이치",
};

function dueDateTag(dateStr, limitDate) {
    const v = safeValue(dateStr);
    if (!v) return "";

    const due = new Date(v);
    if (isNaN(due.getTime())) return v;

    // 화면 표시만 2027.11.01 → 27.11.01 (정렬·엑셀은 원본 값 사용)
    const shown = v.replace(/^20(\d\d)/, "$1");
    if (due <= limitDate) {
        return `<span class="due-tag-urgent">${shown}</span>`;
    }
    return `<span class="due-tag-normal">${shown}</span>`;
}

const STATUS_BADGE = {
    holding: ["예약", "badge-holding"],
    freeze:  ["동결", "badge-freeze"],
    stopped: ["사용불가", "badge-stopped"],
    moving:  ["이고", "badge-moving"],
};

function statusBadge(state) {
    const entry = STATUS_BADGE[state];
    if (!entry) return "";
    return `<span class="mc-status-badge ${entry[1]}">${entry[0]}</span>`;
}

// 가용재고 — 예약이 실재고보다 많아져 0 이하가 되면(수동 재고 조정 등으로 드물게 발생)
// 빨간 배지로 눈에 띄게 표시. 이고 취합 행 등 이 값 자체가 없는 행은 빈칸.
function availableCell(value) {
    if (value === undefined || value === null || value === "") return "";
    const n = Number(value);
    if (isNaN(n)) return "";
    if (n <= 0) return `<span class="due-tag-urgent">${n}</span>`;
    return String(n);
}

// 예약현황/타창고매출현황의 예약일자·출고일자는 월.일만(2026-08-31, 사용자 요청) —
// 원본 값은 그대로 두고(정렬/검색은 원본 문자열 기준) 화면 표시만 잘라 보여준다.
// "YYYY.MM.DD"와 "YYYY-MM-DD"(뒤에 시분초가 붙어도) 둘 다 처리.
function monthDayOnly(dateStr) {
    const v = safeValue(dateStr);
    const m = v.match(/^\d{4}[.-](\d{2})[.-](\d{2})/);
    return m ? `${m[1]}.${m[2]}` : v;
}

function whTag(warehouse) {
    const v = String(warehouse ?? "").trim();
    if (!v || v === "nan") return "";
    const cls = WH_CLASS[v] ?? "wh-default";
    return `<span class="wh-tag ${cls}">${WH_DISPLAY_NAME[v] ?? v}</span>`;
}

// =========================
// 안전 값
// =========================
function safeValue(value) {

    const v = cleanText(value);

    if (
        v === "" ||
        v.toLowerCase() === "nan" ||
        v === "null" ||
        v === "undefined" ||
        v === "None" ||
        v === "NaT"
    ) {
        return "";
    }

    return v;
}

// =========================
// 문자열 정리
// =========================
function cleanText(value) {

    return String(value ?? "")
        .replace(/\u200B/g, "") // zero-width
        .replace(/\*/g, "")
        .trim();
}

// 검색어를 공백/쉼표로 나눠 여러 키워드로 만든다 - 모든 탭 검색창 공통(2026-09-14).
function splitSearchKeywords(raw) {
    return cleanText(raw || "").toLowerCase().split(/[\s,]+/).filter(Boolean);
}

// =========================
// 모바일 카드 뷰
// =========================
function renderMobileView(data) {
    const el = document.getElementById("mobile-list");
    if (!el || window.innerWidth > 768) return; // 데스크톱은 스킵

    const limitDate = new Date();
    limitDate.setMonth(limitDate.getMonth() + 6);

    if (data.length === 0) {
        el.innerHTML = `<p class="mobile-empty">검색된 데이터가 없습니다</p>`;
        return;
    }

    let html = "";
    for (const item of data) {
        const id = item.id;
        const checked = state.selectedItems.has(id);
        const cls = WH_CLASS[String(item.창고 ?? "").trim()] ?? "wh-default";

        let cardCls = "mobile-card";
        if (checked)              cardCls += " mobile-selected";
        if (state.flashIds.has(id)) cardCls += " flash-row";
        if (item.상태 === "holding") cardCls += " mobile-holding";
        if (item.상태 === "freeze")  cardCls += " mobile-freeze";
        if (item.상태 === "stopped") cardCls += " mobile-stopped";
        if (item.상태 === "moving")  cardCls += " mobile-moving";
        if (item._isMoving)           cardCls += /새벽마장|오후마장/.test(String(item.메모 || "")) ? " mobile-moving-inventory-tomorrow" : " mobile-moving-inventory";

        const wh   = safeValue(item.창고);
        const name = safeValue(item.상품명);
        const qty  = safeValue(item.재고);

        html += `
        <div class="${cardCls}" data-id="${id}">
            <div class="mc-header">
                <input type="checkbox" class="row-check" data-id="${id}" ${checked ? "checked" : ""}>
                <span class="mc-name">${name}</span>
                ${statusBadge(item.상태)}
                ${wh ? `<span class="wh-tag ${cls}">${wh}</span>` : ""}
            </div>
            <div class="mc-tags">
                ${safeValue(item.브랜드) ? `<span class="s-tag">${safeValue(item.브랜드)}</span>` : ""}
                ${safeValue(item.등급)   ? `<span class="s-tag">${safeValue(item.등급)}</span>`   : ""}
                ${safeValue(item.ESTNO)  ? `<span class="s-tag">${safeValue(item.ESTNO)}</span>`  : ""}
            </div>
            <div class="mc-hero">
                <div class="mc-qty">${qty || 0}<span class="mc-qty-unit">박스</span></div>
                ${dueDateTag(item.유통기한, limitDate)}
            </div>
            <div class="mc-info">
                ${Number(item.예약수량) > 0 ? `<div class="mc-row"><span class="mc-label">예약</span><button class="view-reservations-btn" data-pk="${item._rawId ?? id}">${safeValue(item.예약수량)}</button></div>` : ""}
                ${Number(item.예약수량) > 0 ? `<div class="mc-row"><span class="mc-label">가용</span>${availableCell(item.가용재고)}</div>` : ""}
                ${safeValue(item.평중)   ? `<div class="mc-row"><span class="mc-label">평중</span>${safeValue(item.평중)}</div>` : ""}
                ${safeValue(item.BL)     ? `<div class="mc-row mc-full"><span class="mc-label">BL</span>${safeValue(item.BL)}</div>` : ""}
                ${safeValue(item.출고일) ? `<div class="mc-row"><span class="mc-label">출고일</span>${safeValue(item.출고일)}</div>` : ""}
                ${safeValue(item.홀딩)   ? `<div class="mc-row mc-full"><span class="mc-label">예약자</span>${safeValue(item.홀딩)}</div>` : ""}
                ${safeValue(item.메모)   ? `<div class="mc-row mc-full"><span class="mc-label">비고</span>${safeValue(item.메모)}</div>` : ""}
            </div>
        </div>`;
    }
    el.innerHTML = html;
}

// =========================
// 행 내 인라인 수정 / 홀딩 입력행
// =========================

// 저장된 유통기한은 "2028.01.04" 형식(점 구분) — <input type="date">는 "YYYY-MM-DD"만 인식하므로 변환
function toDateInputValue(v) {
    const s = safeValue(v);
    return s ? s.replace(/\./g, "-") : "";
}

export function createUpdateRow(item) {
    const id = item.id;
    return `
        <tr class="update-row-edit" data-id="${id}">
            <td data-label="상품명"><input type="text" class="update-name cell-input" data-id="${id}" value="${safeValue(item.상품명)}"></td>
            <td data-label="브랜드"><input type="text" class="update-brand cell-input" data-id="${id}" value="${safeValue(item.브랜드)}"></td>
            <td data-label="등급"><input type="text" class="update-grade cell-input" data-id="${id}" value="${safeValue(item.등급)}"></td>
            <td data-label="ESTNO"><input type="text" class="update-estNo cell-input" data-id="${id}" value="${safeValue(item.ESTNO)}"></td>
            <td data-label="BL"><input type="text" class="update-bl cell-input" data-id="${id}" value="${safeValue(item.BL)}"></td>
            <td data-label="창고"><input type="text" class="update-warehouse cell-input" data-id="${id}" value="${safeValue(item.창고)}"></td>
            <td data-label="재고"><input type="number" class="update-qty cell-input" data-id="${id}" value="${safeValue(item.재고)}"></td>
            <td class="holding-inherited" data-label="예약">${Number(item.예약수량) > 0 ? safeValue(item.예약수량) : ""}</td>
            <td class="holding-inherited" data-label="가용">${availableCell(item.가용재고)}</td>
            <td data-label="유통기한"><input type="date" class="update-dueDate cell-input" data-id="${id}" value="${toDateInputValue(item.유통기한)}"></td>
            <td data-label="평중"><input type="number" step="0.01" class="update-weight cell-input" data-id="${id}" value="${safeValue(item.평중)}"></td>
            <td data-label="비고">
                <div class="insert-row-memo-cell">
                    <input type="text" class="update-memo cell-input" data-id="${id}" value="${safeValue(item.메모)}" placeholder="비고">
                    ${stateSelect("update-state", safeValue(item.상태) || "없음", id)}
                    <button class="select-update-btn" data-id="${id}" title="저장">✓</button>
                    <button class="select-delete-btn" data-id="${id}" title="삭제">🗑</button>
                    <button class="cancel-btn" data-id="${id}" title="취소">✕</button>
                </div>
                <input type="hidden" class="update-releaseDate" data-id="${id}" value="${safeValue(item.출고일)}">
                <input type="hidden" class="update-holding" data-id="${id}" value="${safeValue(item.홀딩)}">
            </td>
            <td></td>
        </tr>
    `;
}

// 홀딩 대상 행 밑에 붙는 입력행 — 홀딩수량/평균중량/출고일자/담당자/비고만 입력, 나머지는 원본 행에서 그대로 가져감
export function createHoldingInsertRow(item) {
    const id = item.id;
    const user = getStoredUser();
    // 일반(구 사원)은 자기 이름으로 자동 고정, 담당자 선택 UI 자체를 안 보여줌 (편집자는 기존처럼 선택 가능)
    const assigneeField = user?.권한 === "일반"
        ? `<input type="hidden" class="hold-note" data-id="${id}" value="${user.이름}">`
        : employeeSelect("hold-note", id, "");
    return `
        <tr class="holding-insert-row" data-id="${id}">
            <td class="holding-inherited" data-label="상품명">${safeValue(item.상품명)}</td>
            <td class="holding-inherited" data-label="브랜드">${safeValue(item.브랜드)}</td>
            <td class="holding-inherited" data-label="등급">${safeValue(item.등급)}</td>
            <td class="holding-inherited" data-label="ESTNO">${safeValue(item.ESTNO)}</td>
            <td class="holding-inherited" data-label="BL">${safeValue(item.BL)}</td>
            <td data-label="담당자 · 출고일자">
                <div class="hold-stack">
                    ${assigneeField}
                    <input type="date" class="hold-releaseDate cell-input" data-id="${id}" title="출고일자">
                </div>
            </td>
            <td data-label="수량"><input type="number" class="hold-qty cell-input" data-id="${id}" placeholder="수량"></td>
            <td class="holding-inherited" data-label="예약">${Number(item.예약수량) > 0 ? safeValue(item.예약수량) : ""}</td>
            <td class="holding-inherited" data-label="가용">${availableCell(item.가용재고)}</td>
            <td class="holding-inherited" data-label="유통기한">${safeValue(item.유통기한)}</td>
            <td></td>
            <td data-label="비고">
                <div class="insert-row-memo-cell">
                    <input type="text" class="hold-memo cell-input" data-id="${id}" placeholder="비고">
                    <button class="select-holding-btn" data-id="${id}" title="저장">✓</button>
                    <button class="cancel-btn" data-id="${id}" title="취소">✕</button>
                </div>
            </td>
            <td></td>
        </tr>
    `;
}

// =========================
// 팝업 모달 전용 카드형 입력(2026-08-24 전체 공개) — 위
// createUpdateRow/createHoldingInsertRow는 원래 표 안 줄에 끼워 넣는
// 용도라 칸이 좁고 라벨이 없어서, 모달 안에서는 라벨 붙은 카드로 대신
// 보여준다. input class는 createUpdateRow/createHoldingInsertRow와
// 동일하게 맞춰서 저장 로직(events.js)을 그대로 재사용한다.
export function createUpdateCard(item) {
    const id = item.id;
    return `
        <div class="bulk-edit-card" data-id="${id}">
            <div class="bulk-edit-card-head">
                <span class="bulk-edit-card-tag">${whTag(item.창고)}</span>
                <span class="bulk-edit-card-title">${safeValue(item.상품명) || "(상품명 없음)"}</span>
                <span class="bulk-edit-card-sub">${safeValue(item.BL)}</span>
                <button type="button" class="bulk-edit-card-remove" data-id="${id}" title="이 상품 취소">✕</button>
            </div>
            <div class="bulk-edit-grid popup-grid">
                <label>상품명<input type="text" class="update-name cell-input" data-id="${id}" value="${safeValue(item.상품명)}"></label>
                <label>브랜드<input type="text" class="update-brand cell-input" data-id="${id}" value="${safeValue(item.브랜드)}"></label>
                <label>등급<input type="text" class="update-grade cell-input" data-id="${id}" value="${safeValue(item.등급)}"></label>
                <label>ESTNO<input type="text" class="update-estNo cell-input" data-id="${id}" value="${safeValue(item.ESTNO)}"></label>
                <label class="span-2">BL<input type="text" class="update-bl cell-input" data-id="${id}" value="${safeValue(item.BL)}"></label>
                <label>창고<input type="text" class="update-warehouse cell-input" data-id="${id}" value="${safeValue(item.창고)}"></label>
                <label>재고<input type="number" class="update-qty cell-input" data-id="${id}" value="${safeValue(item.재고)}"></label>
                <label>유통기한<input type="date" class="update-dueDate cell-input" data-id="${id}" value="${toDateInputValue(item.유통기한)}"></label>
                <label>평중<input type="number" step="0.01" class="update-weight cell-input" data-id="${id}" value="${safeValue(item.평중)}"></label>
                <label>상태${stateSelect("update-state", safeValue(item.상태) || "없음", id)}</label>
                <label class="span-2">비고<input type="text" class="update-memo cell-input" data-id="${id}" value="${safeValue(item.메모)}" placeholder="비고"></label>
            </div>
            <input type="hidden" class="update-releaseDate" data-id="${id}" value="${safeValue(item.출고일)}">
            <input type="hidden" class="update-holding" data-id="${id}" value="${safeValue(item.홀딩)}">
        </div>
    `;
}

export function createHoldingCard(item) {
    const id = item.id;
    const user = getStoredUser();
    // 일반 권한은 담당자가 본인으로 고정 — 빈칸 대신 이름을 보여줌(값은 hidden으로 전달)
    const assigneeField = user?.권한 === "일반"
        ? `<span class="hold-note-fixed">${safeValue(user.이름)}</span><input type="hidden" class="hold-note" data-id="${id}" value="${user.이름}">`
        : employeeSelect("hold-note", id, "");
    return `
        <div class="bulk-edit-card" data-id="${id}">
            <div class="bulk-edit-card-head">
                <span class="bulk-edit-card-tag">${whTag(item.창고)}</span>
                <span class="bulk-edit-card-title">${safeValue(item.상품명) || "(상품명 없음)"}</span>
                <span class="bulk-edit-card-sub">${[item.브랜드, item.등급, item.ESTNO].filter(safeValue).join(" · ")}</span>
                <button type="button" class="bulk-edit-card-remove" data-id="${id}" title="이 상품 취소">✕</button>
            </div>
            <div class="bulk-edit-card-meta">
                <span>재고 <b>${safeValue(item.재고)}</b></span>
                <span>가용 <b>${availableCell(item.가용재고)}</b></span>
                <span>유통기한 ${safeValue(item.유통기한)}</span>
                <span class="bulk-edit-card-bl">${safeValue(item.BL)}</span>
            </div>
            <!-- 예약 팝업 입력칸(2026-11-27): 담당자·수량·거래처·단가·출고일자 순 한 줄, 방향키로 칸 이동(events.js) -->
            <div class="bulk-edit-grid holding-grid popup-grid">
                <label>담당자${assigneeField}</label>
                <label>수량<input type="number" class="hold-qty cell-input" data-id="${id}" placeholder="수량"></label>
                <label>거래처<input type="text" class="hold-client cell-input" data-id="${id}" placeholder="거래처명"></label>
                <label>단가<input type="number" class="hold-price cell-input" data-id="${id}" placeholder="단가"></label>
                <label>출고일자<input type="date" class="hold-releaseDate cell-input" data-id="${id}"></label>
            </div>
        </div>
    `;
}

// 창고이동 탭(2026-09-04, 관리자+8001 테스트 기능) — createHoldingCard와 동일한
// bulk-edit-card 틀 재사용. "이동" 버튼에서는 수량/배차자/이동일자/이동창고/담당자/
// 매출처를 받는다(2026-09-04 사용자 지정) — 재고 체크/출고증/실중량/수정사항/비고는
// 창고이동 탭 표에서 직접 입력·수정. 평중은 예외로 재고장 item.평중을 저장 시점에
// 그대로 자동 반영(입력칸 없음) — 총중량은 저장 안 하고 표에서 매번 수량×평중 계산.
// 배차자="새벽"은 무조건 다음날 이동이라 이동일자 선택란을 숨기고(사용자 지정),
// events.js가 배차자 select change를 감지해 .move-date-field를 보이거나 숨긴다.
export function createMoveCard(item) {
    const id = item.id;
    return `
        <div class="bulk-edit-card" data-id="${id}">
            <div class="bulk-edit-card-head">
                <span class="bulk-edit-card-tag">${whTag(item.창고)}</span>
                <span class="bulk-edit-card-title">${safeValue(item.상품명) || "(상품명 없음)"}</span>
                <span class="bulk-edit-card-sub">${[item.브랜드, item.등급, item.ESTNO].filter(safeValue).join(" · ")}</span>
                <button type="button" class="bulk-edit-card-remove" data-id="${id}" title="이 상품 취소">✕</button>
            </div>
            <div class="bulk-edit-card-meta">
                <span>재고 <b>${safeValue(item.재고)}</b></span>
                <span>가용 <b>${availableCell(item.가용재고)}</b></span>
                <span class="bulk-edit-card-bl">${safeValue(item.BL)}</span>
            </div>
            <div class="bulk-edit-grid popup-grid">
                <label>수량<input type="number" class="move-qty cell-input" data-id="${id}" placeholder="수량" value="${safeValue(item.재고)}"></label>
                <label>배차자${dispatcherSelect("move-dispatcher", id)}</label>
                <label class="move-date-field" data-id="${id}">이동일자<input type="date" class="move-date cell-input" data-id="${id}" value="${tomorrowISOStr()}"></label>
                <label>이동창고${moveWarehouseSelect("move-warehouse", id)}</label>
                <label>담당자${employeeAutocomplete("move-manager", id)}</label>
                <label>매출처<input type="text" class="move-client cell-input" data-id="${id}" placeholder="매출처"></label>
            </div>
        </div>
    `;
}

// =========================
// 우하단 전체 처리 바 — 수정/홀딩 입력행이 있을 때만 표시(추가는 2026-09-04
// 팝업으로 바뀌면서 표 안 입력행 자체가 없어져 대상에서 빠짐)
// =========================
export function renderBulkActionBar() {
    const bar = document.getElementById("bulk-action-bar");
    if (!bar) return;

    const updateCount = document.querySelectorAll("tr.update-row-edit").length;
    const holdingCount = document.querySelectorAll("tr.holding-insert-row").length;

    let cls = "", label = "", btnLabel = "", btnCls = "";
    if (updateCount > 0) {
        cls = "bulk-update"; label = `${updateCount}개 항목 수정 중`; btnLabel = "전체 수정"; btnCls = "all-update-btn";
    } else if (holdingCount > 0) {
        cls = "bulk-holding"; label = `${holdingCount}개 항목 예약 입력 중`; btnLabel = "전체 예약"; btnCls = "all-holding-btn";
    }

    if (!cls) {
        // innerHTML을 비워야 카드가 DOM에서 사라져 차지하던 자리도 없어짐 —
        // visible 클래스만 떼면 opacity/transform으로 안 보이기만 하고 레이아웃
        // 공간은 그대로 남아있었음(2026-08-06 발견).
        bar.classList.remove("visible");
        bar.innerHTML = "";
        return;
    }

    bar.innerHTML = `
        <div class="bulk-action-card ${cls}">
            <span class="bulk-action-label">${label}</span>
            <button class="${btnCls}">${btnLabel}</button>
        </div>
    `;
    bar.classList.add("visible");
}

// =========================
// 창고 필터 옵션 — 현재 크롤링된(=실제 데이터에 존재하는) 창고만 가나다순으로
// =========================
export function renderWarehouseOptions() {
    const select = document.querySelector(".show-warehouse");
    if (!select) return;

    const current = select.value;

    const warehouses = [...new Set(
        state.allData.map(item => String(item.창고 ?? "").trim()).filter(Boolean)
    )].sort((a, b) => a.localeCompare(b, "ko"));

    select.innerHTML =
        `<option value="">창고</option>` +
        warehouses.map(w => `<option value="${w}">${WH_DISPLAY_NAME[w] ?? w}</option>`).join("");

    if (warehouses.includes(current)) select.value = current;
}

// =========================
// 브랜드 필터 옵션 — 창고와 동일한 방식: 고정 목록 대신 현재 데이터에 실제로
// 존재하는 브랜드만 가나다순으로(2026-08-06 — 하드코딩 목록이라 새 브랜드가
// 추가돼도 필터에 안 나타나던 문제 수정)
// =========================
export function renderBrandOptions() {
    const select = document.querySelector(".show-brand");
    if (!select) return;

    const current = select.value;

    const brands = [...new Set(
        state.allData.map(item => String(item.브랜드 ?? "").trim()).filter(Boolean)
    )].sort((a, b) => a.localeCompare(b, "ko"));

    select.innerHTML =
        `<option value="">브랜드</option>` +
        brands.map(b => `<option value="${b}">${b}</option>`).join("");

    if (brands.includes(current)) select.value = current;
}

// =========================
// 상품명 필터 옵션 — 창고/브랜드와 동일한 방식(2026-08-06)
// =========================
export function renderProductNameOptions() {
    const select = document.querySelector(".show-product-name");
    if (!select) return;

    const current = select.value;

    const names = [...new Set(
        state.allData.map(item => String(item.상품명 ?? "").trim()).filter(Boolean)
    )].sort((a, b) => a.localeCompare(b, "ko"));

    select.innerHTML =
        `<option value="">상품명</option>` +
        names.map(n => `<option value="${n}">${n}</option>`).join("");

    if (names.includes(current)) select.value = current;
}

// =========================
// 정렬 헤더 인디케이터
// =========================
const SORT_LABELS = {
    "상품명": "상품명", "브랜드": "브랜드", "등급": "등급",
    "ESTNO": "ESTNO", "재고": "재고", "예약수량": "예약", "가용재고": "가용", "BL": "BL",
    "창고": "창고", "유통기한": "유통기한", "평중": "평균", "메모": "비고"
};

export function updateSortHeaders() {
    Object.keys(SORT_LABELS).forEach(key => {
        const th = document.querySelector(`th[data-key="${key}"]`);
        if (!th) return;
        const entry = state.sortColumns.find(s => s.key === key);
        const arrow = entry ? (entry.dir === 1 ? " ▲" : " ▼") : "";
        th.textContent = SORT_LABELS[key] + arrow;
        th.classList.toggle("sort-active", !!entry);
    });
}

// =========================
// 테이블 사이즈
// =========================
export function renderTableSize(count, size, mean) {

    const container =
        document.querySelector(".table_size");

    if (!container) return;

    // 요소를 처음 한 번만 만들고 이후엔 텍스트만 갱신 — .selection-summary가 매 렌더마다
    // 지워졌다 새로 생기면 선택 배지 상태가 유지되지 않기 때문
    let mainEl = container.querySelector(".table_size_main");
    if (!mainEl) {
        container.innerHTML = `
            <div class="table_size_top">
                <div class="table_size_main"></div>
                <div class="selection-summary"></div>
            </div>
            <div class="table_size_weight"></div>
        `;
        mainEl = container.querySelector(".table_size_main");
    }
    const weightEl = container.querySelector(".table_size_weight");
    // 로그인 박스 밑에 고정 배치된 엘리먼트 — .table_size 컨테이너 밖에 있어 전역 조회
    const updatedEl = document.querySelector(".table_size_updated");

    const timestamps = state.allData
        .map(item => item.updated_at)
        .filter(Boolean)
        .map(t => new Date(t))
        .filter(d => !isNaN(d.getTime()));

    let lastUpdatedText = "";
    if (timestamps.length) {
        const latest = new Date(Math.max(...timestamps));
        const pad = n => String(n).padStart(2, "0");
        lastUpdatedText = `${latest.getFullYear()}-${pad(latest.getMonth() + 1)}-${pad(latest.getDate())}\n${pad(latest.getHours())}:${pad(latest.getMinutes())} 기준`;
    }

    mainEl.textContent = `총 ${count} 행\n총 ${size} 박스`;
    weightEl.textContent = `총 중량 ${mean.toFixed(2)} KG`;
    updatedEl.textContent = lastUpdatedText;
    updatedEl.style.display = lastUpdatedText ? "" : "none";
}

// =========================
// 예약/출고 목록 (예약 열 배지 클릭 시 팝업으로 보여줌 — 조회 전용, 취소는 안
// 됨, 2026-08-20 아코디언에서 모달로 변경). 그 배지 숫자 자체가 예약재고+
// 당일출고재고라(api_server.py) 여기 목록도 예약(holding)뿐 아니라 출고
// (outbound)까지 같이 받아서 담당자/수량/단가/출고일/거래처를 한 줄씩 보여준다
// — 단가는 거래처 문자열에 "이름 가격원 중량kg"로 인코딩돼있는 출고 건에만
// 있고 순수 예약엔 없을 수 있음. ui.js의 showReservationDetailModal이 사용.
// =========================
export function reservationListItemsHtml(reservations) {
    if (!reservations || reservations.length === 0) return "예약/출고 내역이 없습니다";
    const badgeCls = { "예약": "rl-badge-reservation", "이동": "rl-badge-move", "출고중": "rl-badge-outbound", "출고완료": "rl-badge-done" };
    return reservations.map(r => {
        const unitPrice = parseUnitPrice(r.거래처);
        const weight = parseWeight(r.거래처);
        const clientName = clientPrefix(r.거래처);
        return `
            <div class="reservation-list-item">
                <span class="rl-badge ${badgeCls[r.구분] || ""}">${safeValue(r.구분) || "예약"}</span>
                <span class="rl-field rl-field-strong">${safeValue(r.담당자) || "(미지정)"}</span>
                <span class="rl-field">${r.수량내림 && r.원수량 ? `<span class="qty-dropped">${safeValue(r.원수량)}박스 (내림)</span>` : `${safeValue(r.수량)}박스`}</span>
                ${unitPrice !== null ? `<span class="rl-field">${formatUnitPrice(unitPrice)}원</span>` : ""}
                ${weight !== null ? `<span class="rl-field">${formatWeight(weight)}kg</span>` : ""}
                <span class="rl-field">${safeValue(r.출고일) || safeValue(r.홀딩일자) || "-"}</span>
                ${clientName ? `<span class="rl-field">→ ${clientName}</span>` : ""}
            </div>
        `;
    }).join("");
}

// =========================
// 테이블 렌더
// =========================
export function renderTable() {

    if (!dom.searchInput) return;

    const limitDate = new Date();
    limitDate.setMonth(limitDate.getMonth() + 6);

    let data = [...state.allData];

    // 공백/쉼표로 여러 단어를 구분해 입력하면 전부 AND로 매칭(2026-09-14,
    // 검색1·검색2 두 칸을 하나로 통합하며 다중 키워드 지원으로 대체) —
    // "퇴니스 삼겹" 또는 "퇴니스, 3p, 삼겹"처럼 입력한 단어가 각각 어느 필드에든
    // 들어있으면 되고, 입력한 단어 전부가 (어느 필드에서든) 매치돼야 통과.
    const keywords = splitSearchKeywords(dom.searchInput.value);

    // =========================
    // 검색 필터
    // =========================
    // id/pk 등 내부 식별자는 생성 당시 상품명이 그대로 박혀있어서(수정해도 안 바뀜)
    // 검색 대상에 포함하면 이미 이름 바꾼 상품이 옛날 이름으로도 검색되는 문제가 생김 —
    // 화면에 실제로 보이는 컬럼만 검색 대상으로 한정
    const SEARCHABLE_KEYS = [
        "상품명", "브랜드", "등급", "ESTNO", "재고", "BL", "창고",
        "유통기한", "중량", "평중", "출고일", "홀딩", "상태", "메모"
    ];

    const matchesKeyword = (item, kw) =>
        SEARCHABLE_KEYS.some(key => {
            // "냉장" 검색은 상품명 기준 — 창고명(신우냉장 등)에 걸리면 안 됨(2026-11-27)
            if (kw === "냉장" && key === "창고") return false;
            const value = item[key];

            if (value == null)
                return false;

            const text = cleanText(value).toLowerCase();
            if (text.includes(kw)) return true;

            // 한글 표기 검색(예: "엑셀" 입력 -> 브랜드 "EXCEL" 매칭, 2026-08-14) —
            // 입력한 키워드가 별칭 테이블의 한글 표기 일부고, 그 별칭이 가리키는
            // 영문값이 이 필드값과 같으면 매치로 본다.
            return Object.entries(BRAND_ALIASES).some(([ko, en]) =>
                ko.includes(kw) && text === en.toLowerCase()
            );
        });

    if (keywords.length) {
        data = data.filter(item => keywords.every(kw => matchesKeyword(item, kw)));
    }

    const warehouse =
        document.querySelector(".show-warehouse").value;
    const productName =
        document.querySelector(".show-product-name")?.value || "";
    const brand =
        document.querySelector(".show-brand").value;
    const dataState =
        document.querySelector(".show-state").value;

    if (warehouse && warehouse !== "non") {
        data = data.filter(item => item.창고 === warehouse);
    }

    if (productName && productName !== "non") {
        data = data.filter(item => item.상품명 === productName);
    }

    if (brand && brand !== "non") {
        data = data.filter(item => item.브랜드 === brand);
    }

    if (dataState && dataState !== "non") {
        // "예약"(value=holding)은 더 이상 상태 컬럼에 안 찍힘(예약이 실재고 행과 분리돼서
        // 별도 표시 행을 안 만듦) — 예약수량 > 0인 행을 보여주는 걸로 대체
        // "냉장"/"작업"은 상태 값이 아니라 상품명에 그 단어가 들어간 행(2026-11-27)
        data = dataState === "holding"
            ? data.filter(item => Number(item.예약수량) > 0)
            : dataState === "냉장" || dataState === "작업"
            ? data.filter(item => String(item.상품명 ?? "").includes(dataState))
            : data.filter(item => item.상태 === dataState);
    }

    // 박스 합계는 빈 상품 제거 전 기준으로 계산
    const dataForTotal = data;

    // =========================
    // 빈 상품 제거 (화면 표시 전용)
    // =========================
    data = data.filter(item => {

        return cleanText(item.상품명) !== "";
    });

    // =========================
    // 정렬
    // =========================
    if (state.sortColumns.length > 0) {
        data.sort((a, b) => {
            for (const { key, dir } of state.sortColumns) {
                const factor = dir === 1 ? 1 : -1;
                const av = String(a[key] ?? "").trim();
                const bv = String(b[key] ?? "").trim();
                if (!av && !bv) continue;
                if (!av) return 1;
                if (!bv) return -1;
                if (key === "재고" || key === "평중" || key === "예약수량" || key === "가용재고") {
                    const an = Number(av), bn = Number(bv);
                    if (!isNaN(an) && !isNaN(bn)) {
                        const r = (an - bn) * factor;
                        if (r !== 0) return r;
                        continue;
                    }
                }
                if (av < bv) return -factor;
                if (av > bv) return factor;
            }
            return 0;
        });
    } else {
        const sortOrder = [
            "상품명",
            "브랜드",
            "등급",
            "ESTNO",
            "창고",
            "BL",
            "재고",
        ];

        data.sort((a, b) => {

            for (const key of sortOrder) {

                let av = String(a[key] ?? "").trim();
                let bv = String(b[key] ?? "").trim();

                // =========================
                // 영어로 시작하면 맨 뒤
                // =========================
                const aEng = /^[A-Za-z]/.test(av);
                const bEng = /^[A-Za-z]/.test(bv);

                if (aEng && !bEng) return 1;
                if (!aEng && bEng) return -1;

                // 숫자 비교
                const an = Number(av);
                const bn = Number(bv);

                if (!isNaN(an) && !isNaN(bn)) {
                    av = an;
                    bv = bn;
                }

                // 오름차순
                if (av < bv) return -1;
                if (av > bv) return 1;
            }

            return 0;
        });
    }

    // 헤더 인디케이터 동기화
    updateSortHeaders();

    // 현재 표시 중인 행 저장 (전체 선택에 사용)
    state.filteredData = data;

    renderMobileView(data);

    // =========================
    // html 생성
    // =========================
    let html = "";

    // 재렌더링 중에도 입력 중이던 인라인 수정/홀딩 행은 값 보존을 위해 재사용
    const existingUpdateRows = {};
    const existingHoldingRows = {};
    document.querySelectorAll("tr.update-row-edit[data-id]").forEach(tr => {
        existingUpdateRows[tr.dataset.id] = tr.outerHTML;
    });
    document.querySelectorAll("tr.holding-insert-row[data-id]").forEach(tr => {
        existingHoldingRows[tr.dataset.id] = tr.outerHTML;
    });

    for (const item of data) {

        const id = item.id;

        const checked =
            state.selectedItems.has(id);

        if (state.crudData === "update" && checked) {
            html += existingUpdateRows[id] || createUpdateRow(item);
            continue;
        }

        const hold =
            cleanText(item.홀딩);

        const isHolding =
            hold !== "";

        let rowClass = "";

        if (checked)
            rowClass += " selected-row";

        if (isHolding)
            rowClass += " holding-row";

        if (state.flashIds.has(id))
            rowClass += " flash-row";

        if (item.상태 === "holding") rowClass += " holding-row";
        if (item.상태 === "freeze")  rowClass += " freezed-row";
        if (item.상태 === "stopped") rowClass += " stopped-row";
        if (item.상태 === "moving")  rowClass += " moving-row";
        if (item._isMoving)          rowClass += /새벽마장|오후마장/.test(String(item.메모 || "")) ? " moving-inventory-tomorrow-row" : " moving-inventory-row";
        if (String(item.상품명 || "").includes("작업")) rowClass += " product-name-work-row";

        html += `
            <tr class="${rowClass}" data-id="${id}" data-출고일="${safeValue(item.출고일)}" data-홀딩="${safeValue(item.홀딩)}" data-pk="${item._rawId ?? id}" data-예약수량="${Number(item.예약수량) || 0}">

                <td>${safeValue(item.상품명)}</td>
                <td>${safeValue(item.브랜드)}</td>
                <td>${safeValue(item.등급)}</td>
                <td>${safeValue(item.ESTNO)}</td>
                <td>${safeValue(item.재고)}</td>
                <td>${safeValue(item.BL)}</td>
                <td>${whTag(item.창고)}</td>
                <td>${Number(item.예약수량) > 0
                    ? `<button class="view-reservations-btn" data-pk="${item._rawId ?? id}">${safeValue(item.예약수량)}</button>`
                    : ""}</td>
                <td>${availableCell(item.가용재고)}</td>
                <td>${dueDateTag(item.유통기한, limitDate)}</td>
                <td>${safeValue(item.평중)}</td>
                <td class="inventory-memo-cell" data-id="${id}" data-memo="${attrEscape(item.메모)}" title="더블클릭해서 수정">${safeValue(item.메모)}</td>

                <td>
                    <div class="select-copy-cell">
                        <button type="button" class="row-copy-btn" data-id="${id}" title="상품명~창고 복사">⎘</button>
                    </div>
                </td>
            </tr>
        `;

        if (state.crudData === "holding" && checked) {
            html += existingHoldingRows[id] || createHoldingInsertRow(item);
        }

    }

    // =========================
    // render
    // =========================
    if (data.length === 0) {
        html = `
            <tr>
                <td colspan="13" style="text-align:center; padding:40px; color:#9ca3af; font-size:15px;">
                    검색된 데이터가 없습니다
                </td>
            </tr>
        `;
    }

    dom.listDiv.innerHTML = html;

    // =========================
    // 총합 (빈 상품명 포함 전체 기준)
    // =========================
    const totalWeight =
        dataForTotal.reduce((sum, item) => {

            return sum +
                (Number(item.재고) || 0);

        }, 0);

    const mean =
        dataForTotal.reduce((sum, item) => {

            return sum +
                (Number(item.평중) || 0);

        }, 0);

    renderTableSize(
        dataForTotal.length,
        totalWeight,
        mean
    );

    renderChangesTab();
}

// =========================
// 업데이트(신규/갱신) 탭 — 어제 마감 스냅샷(state.yesterdayById)과 지금 데이터를
// 직접 비교해서 신규/변경된 행만 모아 보여줌. moving_inventory 행은 매 사이클
// 통째로 갈아끼우는 데이터라 "신규/갱신" 개념이 안 맞으므로 제외.
// =========================
const _COMPARE_FIELDS = ["상품명", "브랜드", "등급", "ESTNO", "BL", "창고", "유통기한", "평중", "출고일", "재고", "메모"];

let _lastChangesRows = [];
export function getChangesTabRows() {
    return _lastChangesRows;
}

export function renderChangesTab() {
    const container = document.querySelector(".changes-container");
    const listEl = document.getElementById("changes-list");
    if (!container || !listEl || container.style.display === "none") return;

    const results = [];
    for (const item of state.allData) {
        if (item._isMoving) continue;
        if (item.상태 === "holding") continue; // 홀딩 중인 행은 신규/변경 집계에서 제외
        const prev = state.yesterdayById.get(`${item._source}:${item._rawId}`);
        if (!prev) {
            results.push({ item, prev: null, isNew: true, changedSet: new Set() });
            continue;
        }
        const changedSet = new Set(
            _COMPARE_FIELDS.filter(f => String(prev[f] ?? "") !== String(item[f] ?? ""))
        );
        if (changedSet.size > 0) {
            results.push({ item, prev, isNew: false, changedSet });
        }
    }

    // 신규 먼저, 그다음 상품명 가나다순
    results.sort((a, b) => (b.isNew - a.isNew) || String(a.item.상품명 ?? "").localeCompare(String(b.item.상품명 ?? ""), "ko"));

    // 검색/창고/브랜드 필터 — 전략단가 탭과 동일 방식(2026-08-20).
    const filterControlsHtml = reservationFilterControlsHtml({
        idPrefix: "changes", rows: results.map(r => r.item),
        search: state.changesSearch, warehouse: state.changesWarehouseFilter, brand: state.changesBrandFilter,
    });
    const changesKws = splitSearchKeywords(state.changesSearch);
    const CHANGES_SEARCHABLE_KEYS = ["상품명", "브랜드", "등급", "ESTNO", "BL", "창고"];
    let filtered = results;
    if (changesKws.length) filtered = filtered.filter(({ item }) => changesKws.every(kw => CHANGES_SEARCHABLE_KEYS.some(k => cleanText(item[k]).toLowerCase().includes(kw))));
    if (state.changesWarehouseFilter) filtered = filtered.filter(({ item }) => item.창고 === state.changesWarehouseFilter);
    if (state.changesBrandFilter) filtered = filtered.filter(({ item }) => item.브랜드 === state.changesBrandFilter);
    const searchHadFocus = document.activeElement?.id === "changes-search";

    // 다운로드 버튼에서 그대로 쓸 수 있게 지금 화면에 뜬(필터 적용된) 행을 저장해둠
    _lastChangesRows = filtered.map(({ item, prev, isNew }) => ({
        ...item,
        changed_fields: isNew ? "__NEW__" : "변경",
        _prevQty: prev ? prev.재고 : "",
    }));

    const cell = (changedSet, key, innerHtml) =>
        `<td class="${changedSet.has(key) ? "changes-cell-changed" : ""}">${innerHtml}</td>`;
    // 재고는 바뀐 경우 "이전값 → 현재값"으로 차이가 바로 보이게
    const qtyCell = ({ item, prev, changedSet }) => {
        if (changedSet.has("재고") && prev) {
            return `<td class="changes-cell-changed">${safeValue(prev.재고)} → ${safeValue(item.재고)}</td>`;
        }
        return cell(changedSet, "재고", safeValue(item.재고));
    };

    let html = `
        <div class="reservations-filter-bar">${filterControlsHtml}</div>
        <div class="changes-count">어제 대비 신규/변경 ${filtered.length}건</div>
    `;
    html += `
        <table class="changes-table">
            <thead>
                <tr>
                    <th>구분</th><th>상품명</th><th>브랜드</th><th>등급</th><th>ESTNO</th>
                    <th>재고</th><th>BL</th><th>창고</th><th>업데이트 시각</th>
                </tr>
            </thead>
            <tbody>
                ${filtered.map(r => {
                    const { item, isNew, changedSet } = r;
                    const rowCls = isNew ? "changes-row-new" : "changes-row-updated";
                    return `
                        <tr class="${rowCls}">
                            <td>${isNew ? "신규" : "변경"}</td>
                            ${cell(changedSet, "상품명", safeValue(item.상품명))}
                            ${cell(changedSet, "브랜드", safeValue(item.브랜드))}
                            ${cell(changedSet, "등급", safeValue(item.등급))}
                            ${cell(changedSet, "ESTNO", safeValue(item.ESTNO))}
                            ${qtyCell(r)}
                            ${cell(changedSet, "BL", safeValue(item.BL))}
                            ${cell(changedSet, "창고", whTag(item.창고))}
                            <td>${_fmtDateTime(item.updated_at)}</td>
                        </tr>
                    `;
                }).join("") || `
                    <tr><td colspan="9" style="text-align:center; padding:40px; color:#9ca3af;">조건에 맞는 변경 내역이 없습니다.</td></tr>
                `}
            </tbody>
        </table>
    `;

    listEl.innerHTML = html;
    if (searchHadFocus) {
        const input = document.getElementById("changes-search");
        if (input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
    }
}

// =========================
// 예약 현황 탭 — 편집자는 담당자별로 묶어서 전체를 보고, 사원은 자기 예약만 본다.
// =========================
// data-* 속성값 안에 큰따옴표가 있으면 마크업이 깨지므로 이스케이프
function attrEscape(v) {
    return String(v ?? "").replace(/"/g, "&quot;");
}

// 예약/출고 행의 "전달사항" 느낌표 버튼(2026-08-14) — 메시지 있으면 강조,
// 없으면 흐리게. 클릭하면 팝업(showNoteModal)에서 보기/수정.
// 전달사항은 누구나 볼 수 있고(2026-08-20, 예전엔 canOthers=false면 버튼 자체를
// 숨겨서 사원이 아예 못 봤음), 수정은 담당자 본인이거나 편집자만 — canEditNote로
// showNoteModal에 전달해 그 안의 "수정" 버튼 노출 여부를 가른다.
function noteBtn(r, isSalesPage, canEditNote = true) {
    const note = safeValue(r.전달사항);
    // 마우스 올리면 내용이 바로 보이게(2026-08-19) — 없으면 기존처럼 안내 문구
    const tooltip = note ? attrEscape(note) : (canEditNote ? "전달사항 추가" : "전달사항 없음");
    return `<button class="reservation-note-btn${note ? " has-note" : ""}" data-id="${r.id}" data-sales="${isSalesPage ? "1" : ""}" data-note="${attrEscape(r.전달사항)}" data-can-edit-note="${canEditNote ? "1" : ""}" title="${tooltip}">!</button>`;
}

// 타창고매출현황 액션 권한(2026-08-18) — 편집자/관리자는 전부 가능, 그 외 사원은
// 자신이 담당자인 행의 "출고변경"만 가능(canEdit)하고 나머지 액션(출고완료/출고취소/
// 등록완료/전달사항)은 못 함(canOthers). 예약현황 탭은 애초에 본인 예약만 보여줘서
// (renderReservationsTab) 이 제한이 필요 없다 — isSalesPage일 때만 적용.
function salesAccess(r) {
    const user = getStoredUser();
    const isEditor = hasEditorAccess(user?.권한);
    const isOwner = !!user?.이름 && r.담당자 === user.이름;
    return {
        canEdit: isEditor || isOwner,       // 출고변경
        canCancel: isEditor || isOwner,     // 출고취소(2026-08-20: 담당자 본인도 가능)
        canEditNote: isEditor || isOwner,   // 전달사항 수정(2026-08-20: 담당자 본인도 가능, 조회는 누구나)
        canEditRemark: isEditor || user?.권한 === "로봇" || user?.이름 === "출고로봇",  // 비고 칸(2026-08-20: 담당자 본인이어도 사원은 불가, 2026-12-15 출고로봇 접수번호용)
        canOthers: isEditor,                // 출고완료/등록완료 등 나머지는 편집자 전용 그대로
    };
}

// sales.html "등록완료" 체크박스 — 신우냉장/CS 창고 한정 노출 + 미체크 시 출고완료
// 차단 로직 폐지(2026-08-25), 형태만 남기고 모든 행에 노출. 출고완료를 막지 않는
// 단순 토글(outbound.등록)로 동작.
function registerCheckboxHtml(r, canOthers = true) {
    return canOthers
        ? `<input type="checkbox" class="outbound-register-check" data-id="${r.id}" data-preview="${r._preview ? "1" : ""}" ${r.등록 ? "checked" : ""}>`
        : "";
}

// "수정중" 체크박스를 체크한 사람 기준으로 행 색(2026-08-25) — 행의 담당자가
// 아니라 실제로 체크박스를 누른 사람(r.수정자, 서버가 체크 시점에 기록)으로
// 색을 정한다. 누가 조회하든 항상 같은 색으로 보임. 고정 매핑, 목록에 없는
// 사람이 체크하면 색 없음(체크박스 자체는 항상 동작).
const MANAGER_ROW_COLORS = {
    "전미림": "mgr-color-pink",
    "김나미": "mgr-color-yellow",
    "박채연": "mgr-color-purple",
    "임보연": "mgr-color-skyblue",
};
function managerRowColorClass(name) {
    return MANAGER_ROW_COLORS[name] || "";
}

// sales.html 단가/중량 = 거래처 문자열에 "이름 가격원 중량kg" 형태로 같이 인코딩
// (2026-08-14). 예: "에이젯유통 111999원 22.5kg" -> prefix="에이젯유통",
// price=111999, weight=22.5. 거래처/단가/중량 모두 예약 테이블에 자체 컬럼이
// 없어서 이 문자열 하나에 다 담아 파싱/재조합한다.
export function clientPrefix(거래처) {
    // 첫 칸 앞까지만 자르면 "12/9 정육점닷컴" 같은 띄어쓴 이름이 잘려서(2026-12-08) 단가·중량 토큰만 뺀다.
    return String(거래처 ?? "").replace(/\s*\d[\d,]*\s*원/, "").replace(/\s*\d+(?:\.\d+)?\s*kg/i, "").trim();
}
export function parseUnitPrice(거래처) {
    const m = String(거래처 ?? "").match(/(\d[\d,]*)\s*원/);
    return m ? Number(m[1].replace(/,/g, "")) : null;
}
export function parseWeight(거래처) {
    const m = String(거래처 ?? "").match(/(\d+(?:\.\d+)?)\s*kg/i);
    return m ? Number(m[1]) : null;
}
export function formatUnitPrice(n) {
    return (n === null || n === undefined || n === "" || isNaN(n)) ? "" : Number(n).toLocaleString("ko-KR");
}
export function formatWeight(n) {
    return (n === null || n === undefined || n === "" || isNaN(n)) ? "" : String(Number(n));
}
// 수정 모달 저장 시 prefix + 새 단가/중량을 다시 거래처 문자열로 합침
export function buildClientWithDetails(prefix, price, weight) {
    let out = String(prefix ?? "").trim();
    if (price !== null && price !== undefined && price !== "") out += ` ${price}원`;
    if (weight !== null && weight !== undefined && weight !== "") out += ` ${weight}kg`;
    return out;
}

// 모바일 카드 뷰 — 데스크톱 .reservations-table과 같은 데이터를 카드로 보여줌
// (max-width:768px에서 CSS가 테이블 대신 이걸 노출 — 좁은 화면에서 표가 잘려
// 사용완료/홀딩취소 버튼에 손이 안 닿던 문제 수정)
// isSalesPage: sales.html에서는 "예약일"(홀딩일자) 대신 "단가"+"중량" 칸을 보여준다
// (2026-08-14). 단가/중량은 예약 데이터에 아직 없는 값이라 빈칸일 수 있다.
function reservationCardHtml(r, isSalesPage = false) {
    const unitPrice = parseUnitPrice(r.거래처);
    const weight = parseWeight(r.거래처);
    const dateRow = isSalesPage
        ? `<div class="mc-row"><span class="mc-label">단가</span>${formatUnitPrice(unitPrice)}</div>`
        : `<div class="mc-row"><span class="mc-label">예약일</span>${monthDayOnly(r.홀딩일자)}</div>`;
    // 어제예약(2026-08-31) — 마지막 마감 시점 수량
    const yesterdayQtyRow = isSalesPage ? "" : `<div class="mc-row"><span class="mc-label">어제예약</span>${r.어제예약 == null ? "-" : safeValue(r.어제예약)}</div>`;
    const priceRow = !isSalesPage && unitPrice !== null
        ? `<div class="mc-row"><span class="mc-label">단가</span>${formatUnitPrice(unitPrice)}</div>`
        : "";
    const weightRow = isSalesPage
        ? `<div class="mc-row"><span class="mc-label">중량</span>${formatWeight(weight)}</div>`
        : "";
    const totalRow = isSalesPage && unitPrice !== null && weight !== null
        ? `<div class="mc-row"><span class="mc-label">총금액</span>${formatUnitPrice(Math.round(unitPrice * weight))}</div>`
        : "";
    const clientDisplay = clientPrefix(r.거래처);
    const completed = isSalesPage && r.status === "COMPLETED";
    // 취소(되돌리기/삭제 둘 다, 2026-09-04) — outbound 행을 물리 삭제하지 않고
    // status=CANCEL로 남겨서 타창고매출현황에서 취소선으로 계속 보이게 한다.
    const cancelled = isSalesPage && r.status === "CANCEL";
    const isPreview = isSalesPage && !!r._preview;
    // 출고일이 오늘 또는 내일인 행은 완료/내림/등록완료까지 전부 허용(2026-08-24) —
    // 그보다 먼 미래는 변경/취소만. 내림/완료는 실제 outbound 행에만 뜻이 있어서
    // isPreview(아직 outbound로 안 넘어간 ACTIVE 예약, id가 outbound id가 아님)면
    // 날짜와 무관하게 계속 막는다(각 버튼에서 !isPreview로 따로 체크) — 단
    // "수정중"(등록)은 holding_records/azy_holding_records에도 같은 컬럼이 있어
    // preview 행도 지원(2026-08-26, registerCheckboxHtml의 data-preview로 저장
    // 대상 테이블을 구분해 이벤트 핸들러가 갈라 처리).
    const limitedActions = isSalesPage && !completed && !cancelled
        && safeValue(r.출고일) !== todayISOStr() && safeValue(r.출고일) !== tomorrowISOStr();
    // 다음날짜(내일) 출고예정 건은 취소 버튼 자체를 없앰(2026-08-24) — 변경으로
    // 출고일/수량 조정은 계속 가능하지만 아예 취소는 못 하게.
    const isTomorrow = isSalesPage && safeValue(r.출고일) === tomorrowISOStr();
    const access = isSalesPage ? salesAccess(r) : { canEdit: true, canOthers: true, canCancel: true, canEditNote: true };
    // "체크박스를 체크한 사람" 기준(2026-08-25 재수정) — 로그인한 사람 기준으로
    // 했던 게 잘못이었음. r.수정자는 체크 당시 서버가 기록해둔 이름이라 누가
    // 보든 항상 같은 색으로 보인다.
    const managerColorClass = (isSalesPage && !completed && !cancelled && r.등록) ? managerRowColorClass(r.수정자) : "";
    return `
        <div class="mobile-card reservation-card${cancelled ? " sales-cancelled-row" : completed ? " sales-completed-row" : managerColorClass ? ` ${managerColorClass}` : ""}" data-reservation-id="${r.id}"${!isSalesPage && r.pk ? ` data-pk="${attrEscape(r.pk)}"` : ""}>
            <div class="mc-header">
                ${noteBtn(r, isSalesPage && !isPreview, access.canEditNote)}
                ${!limitedActions && !cancelled && isSalesPage && access.canOthers ? `<label class="mc-register-label">${registerCheckboxHtml(r, access.canOthers)} 수정중</label>` : ""}
                <span class="mc-name">${safeValue(r.상품명)}</span>
                ${whTag(r.창고)}
            </div>
            <div class="mc-tags">
                ${safeValue(r.브랜드) ? `<span class="s-tag">${safeValue(r.브랜드)}</span>` : ""}
                ${safeValue(r.등급)   ? `<span class="s-tag">${safeValue(r.등급)}</span>`   : ""}
                ${safeValue(r.ESTNO)  ? `<span class="s-tag">${safeValue(r.ESTNO)}</span>`  : ""}
            </div>
            <div class="mc-hero">
                <div class="mc-qty">${r.수량내림 && r.원수량 ? `<span class="qty-dropped">${safeValue(r.원수량)}</span>` : (safeValue(r.수량) || 0)}<span class="mc-qty-unit">박스${r.수량내림 && r.원수량 ? " (내림)" : ""}</span></div>
            </div>
            <div class="mc-info">
                <div class="mc-row"><span class="mc-label">담당자</span>${safeValue(r.담당자) || "(미지정)"}</div>
                ${isSalesPage ? "" : `<div class="mc-row"><span class="mc-label">실재고</span>${safeValue(r.재고)}</div><div class="mc-row"><span class="mc-label">가용재고</span>${availableCell(r.가용재고)}</div>`}
                ${dateRow}
                ${yesterdayQtyRow}
                ${priceRow}
                ${weightRow}
                ${totalRow}
                ${safeValue(r.출고일) ? `<div class="mc-row"><span class="mc-label">출고일</span>${monthDayOnly(r.출고일)}</div>` : ""}
                ${clientDisplay ? `<div class="mc-row"><span class="mc-label">거래처</span>${clientDisplay}</div>` : ""}
                ${isSalesPage && safeValue(r.비고) ? `<div class="mc-row mc-full"><span class="mc-label">비고</span>${safeValue(r.비고)}</div>` : ""}
                ${safeValue(r.BL) ? `<div class="mc-row mc-full"><span class="mc-label">BL</span>${safeValue(r.BL)}</div>` : ""}
            </div>
            <div class="reservation-card-actions">
                ${completed || cancelled || !access.canEdit ? "" : `<button class="edit-reservation-btn" data-id="${r.id}" data-qty="${safeValue(r.수량) || 0}" data-release="${attrEscape(r.출고일)}" data-client="${attrEscape(r.거래처)}" data-remark="${attrEscape(r.비고)}" data-can-remark="${access.canEditRemark ? "1" : ""}" data-sales="${isSalesPage && !isPreview ? "1" : ""}">변경</button>`}
                ${!limitedActions && !cancelled && !isPreview && access.canOthers ? `<button class="use-reservation-btn" data-id="${r.id}" data-qty="${safeValue(r.수량) || 0}" data-sales="${isSalesPage ? "1" : ""}">${isSalesPage ? "완료" : "사용"}</button>` : ""}
                ${completed || cancelled || !access.canCancel || isTomorrow ? "" : `<button class="cancel-reservation-btn" data-id="${r.id}" data-sales="${isSalesPage && !isPreview ? "1" : ""}">취소</button>`}
                ${cancelled && access.canCancel ? `<button class="reactivate-outbound-btn" data-id="${r.id}">취소 해제</button>` : ""}
                ${isSalesPage || cancelled || !access.canOthers ? "" : `<button class="register-outbound-btn" data-id="${r.id}" data-qty="${safeValue(r.수량) || 0}">출고</button>`}
            </div>
        </div>
    `;
}

function reservationRowHtml(r, isSalesPage = false) {
    const unitPrice = parseUnitPrice(r.거래처);
    const weight = parseWeight(r.거래처);
    const completed = isSalesPage && r.status === "COMPLETED";
    // 취소(되돌리기/삭제 둘 다, 2026-09-04) — outbound 행을 물리 삭제하지 않고
    // status=CANCEL로 남겨서 타창고매출현황에서 취소선으로 계속 보이게 한다.
    const cancelled = isSalesPage && r.status === "CANCEL";
    // 미리보기(2026-08-24 전체 공개) — 출고일은 잡혔지만 아직 오늘이 안
    // 돼서 outbound로 안 넘어간 ACTIVE 예약. get_all_outbound()가 이 행들도
    // 같이 내려주는데(_preview:true), 실제 outbound 행이 아니라서 완료/내림/
    // 등록/메모 등 outbound 전용 액션을 걸면 없는 id를 건드리게 된다 — 변경/취소는
    // updateReservation/cancelReservation로 라우팅해서 계속 가능하게 둔다.
    const isPreview = isSalesPage && !!r._preview;
    // 출고일이 오늘이거나 내일인 행은 완료/내림/등록완료까지 전부 허용(2026-08-24),
    // 그보다 먼 미래는 변경/취소만 남긴다. isPreview 행은 아직 outbound로 안 넘어간
    // ACTIVE 예약이라 완료/내림/등록완료를 걸면 없는 id를 건드리게 되므로 날짜와
    // 무관하게 각 버튼에서 !isPreview로 별도 차단.
    const limitedActions = isSalesPage && !completed && !cancelled
        && safeValue(r.출고일) !== todayISOStr() && safeValue(r.출고일) !== tomorrowISOStr();
    // 다음날짜(내일) 출고예정 건은 취소 버튼 자체를 없앰(2026-08-24) — 변경으로
    // 출고일/수량 조정은 계속 가능하지만 아예 취소는 못 하게.
    const isTomorrow = isSalesPage && safeValue(r.출고일) === tomorrowISOStr();
    const access = isSalesPage ? salesAccess(r) : { canEdit: true, canOthers: true, canCancel: true, canEditNote: true };
    const canInlineEdit = isSalesPage && !completed && !cancelled && !isPreview && access.canEdit;
    const rawClient = attrEscape(r.거래처);
    // "내림"(2026-08-24)으로 수량이 0이 된 행은 원수량을 그대로(빨간색으로만
    // 구분) 보여준다 — 실제 DB 수량은 0이라 가용재고 계산엔 안 잡히지만,
    // 화면엔 원래 수량이 빨갛게 표시되는 것으로 "내림된 건"임을 나타낸다.
    const qtyDisplay = r.수량내림 && r.원수량
        ? `<span class="qty-dropped">${safeValue(r.원수량)} (내림)</span>`
        : safeValue(r.수량);
    const qtyCell = canInlineEdit
        ? `<td class="sales-qty-cell" data-id="${r.id}" data-value="${safeValue(r.수량) || 0}" title="더블클릭해서 수정">${qtyDisplay}</td>`
        : `<td>${qtyDisplay}</td>`;
    const dateCell = !isSalesPage
        ? `<td>${monthDayOnly(r.홀딩일자)}</td>`
        : canInlineEdit
            ? `<td class="sales-price-cell" data-id="${r.id}" data-raw="${rawClient}" title="더블클릭해서 수정">${formatUnitPrice(unitPrice)}</td>`
            : `<td>${formatUnitPrice(unitPrice)}</td>`;
    // 어제예약(2026-08-31) — 마지막 마감 시점 수량. 스냅샷이 아직 없는 신규 예약은 "-"
    const yesterdayQtyCell = isSalesPage ? "" : `<td>${r.어제예약 == null ? "-" : safeValue(r.어제예약)}</td>`;
    const weightCell = !isSalesPage ? "" : canInlineEdit
        ? `<td class="sales-weight-cell" data-id="${r.id}" data-raw="${rawClient}" title="더블클릭해서 수정">${formatWeight(weight)}</td>`
        : `<td>${formatWeight(weight)}</td>`;
    const totalCell = isSalesPage
        ? `<td>${(unitPrice !== null && weight !== null) ? formatUnitPrice(Math.round(unitPrice * weight)) : ""}</td>`
        : "";
    // 거래처/단가는 이제 입력 시점부터 나눠 받으므로(2026-08-24) 예약현황에서도
    // 타창고매출현황과 동일하게 접두어만 보여주고 단가는 별도 칸으로 뺀다.
    const clientDisplay = clientPrefix(r.거래처);
    const clientCell = canInlineEdit
        ? `<td class="sales-client-cell" data-id="${r.id}" data-raw="${rawClient}" title="더블클릭해서 수정">${clientDisplay}</td>`
        : `<td>${clientDisplay}</td>`;
    const reservationPriceCell = isSalesPage ? "" : `<td>${formatUnitPrice(unitPrice)}</td>`;
    // 완료 행은 회색 배경이 우선(2026-08-14 기존 규칙) — 수정중 색은 미완료 행에만.
    // "체크박스를 체크한 사람" 기준(2026-08-25 재수정) — 로그인한 사람 기준으로
    // 했던 게 잘못이었음. r.수정자는 체크 당시 서버가 기록해둔 이름이라 누가
    // 보든 항상 같은 색으로 보인다.
    const managerColorClass = (isSalesPage && !completed && !cancelled && r.등록) ? managerRowColorClass(r.수정자) : "";
    const rowClass = cancelled ? "sales-cancelled-row" : completed ? "sales-completed-row" : managerColorClass;
    return `
        <tr data-reservation-id="${r.id}"${!isSalesPage && r.pk ? ` data-pk="${attrEscape(r.pk)}"` : ""}${rowClass ? ` class="${rowClass}"` : ""}>
            <td class="reservation-note-cell">${noteBtn(r, isSalesPage && !isPreview, access.canEditNote)}</td>
            ${isSalesPage ? `<td class="${access.canEditRemark ? "sales-remark-cell" : ""}" data-id="${r.id}" data-remark="${attrEscape(r.비고)}" data-preview="${isPreview ? "1" : ""}" title="${access.canEditRemark ? "더블클릭해서 수정" : ""}">${r.수량내림 && r.비고 ? `<span class="qty-dropped">${safeValue(r.비고)}</span>` : safeValue(r.비고)}</td>` : ""}
            ${isSalesPage ? `<td class="reservation-register-cell">${limitedActions || cancelled ? "" : registerCheckboxHtml(r, access.canOthers)}</td>` : ""}
            ${isSalesPage ? clientCell : `<td>${safeValue(r.담당자) || "(미지정)"}</td>`}
            <td>${safeValue(r.상품명)}</td>
            <td>${safeValue(r.브랜드)}</td>
            <td>${safeValue(r.등급)}</td>
            <td>${safeValue(r.ESTNO)}</td>
            ${qtyCell}
            <td>${safeValue(r.BL)}</td>
            <td>${whTag(r.창고)}</td>
            ${isSalesPage ? "" : `<td>${safeValue(r.재고)}</td><td>${availableCell(r.가용재고)}</td>`}
            ${isSalesPage ? `<td>${safeValue(r.담당자) || "(미지정)"}</td>` : clientCell}
            ${reservationPriceCell}
            ${dateCell}
            ${yesterdayQtyCell}
            ${weightCell}
            ${totalCell}
            <td>${monthDayOnly(r.출고일)}</td>
            <td class="reservation-row-actions-cell">
                <div class="reservation-row-actions">
                    ${completed || cancelled || !access.canEdit ? "" : `<button class="edit-reservation-btn" data-id="${r.id}" data-qty="${safeValue(r.수량) || 0}" data-release="${attrEscape(r.출고일)}" data-client="${attrEscape(r.거래처)}" data-remark="${attrEscape(r.비고)}" data-can-remark="${access.canEditRemark ? "1" : ""}" data-sales="${isSalesPage && !isPreview ? "1" : ""}">변경</button>`}
                        ${!limitedActions && !cancelled && !isPreview && access.canOthers ? `<button class="use-reservation-btn" data-id="${r.id}" data-qty="${safeValue(r.수량) || 0}" data-sales="${isSalesPage ? "1" : ""}">${isSalesPage ? "완료" : "사용"}</button>` : ""}
                    ${completed || cancelled || !access.canCancel || isTomorrow ? "" : `<button class="cancel-reservation-btn" data-id="${r.id}" data-sales="${isSalesPage && !isPreview ? "1" : ""}">취소</button>`}
                    ${cancelled && access.canCancel ? `<button class="reactivate-outbound-btn" data-id="${r.id}">취소 해제</button>` : ""}
                    ${isSalesPage || cancelled || !access.canOthers ? "" : `<button class="register-outbound-btn" data-id="${r.id}" data-qty="${safeValue(r.수량) || 0}">출고</button>`}
                    ${isSalesPage || !access.canOthers || !hasWarehouseMovesAccess() || r.이동됨 ? "" : `<button class="move-from-reservation-btn" data-id="${r.id}" data-qty="${safeValue(r.수량) || 0}">이동</button>`}
                </div>
            </td>
        </tr>
    `;
}


// 열 너비는 실제 값 길이 기준(2026-08-14) — BL이 13~20자로 가장 길고, 등급/수량/
// 실재고/가용재고는 짧은 숫자·코드라 좁게 잡음. 공통 열(담당자~거래처)은 두 모드에서
// 폭이 동일하고, 마지막 구간(단가/총금액/예약일/출고일/액션)만 열 개수에 맞춰
// 100%를 재분배한다. table-layout은 auto로 둬서(강제 fixed 아님) 값이 넘치면
// 브라우저가 알아서 더 넓혀줌 — 그래도 넘치면 .reservations-container의 가로
// 스크롤로 커버. 액션 칸은 버튼 3개(예약변경/사용완료/홀딩취소)가 안 잘리게
// 넉넉히 잡음.
// isSalesPage: sales.html에서는 "예약일" 대신 "단가"+"중량"+"총금액"(단가×중량,
// 자동계산) 세 칸을 보여준다(단가/중량은 예약 데이터에 아직 없는 값이라 빈칸일
// 수 있고 그러면 총금액도 빈칸).
function reservationsHead(isSalesPage = false, sortColumns = []) {
    const sh = (key, label) => {
        const active = sortColumns.some(s => s.key === key);
        return `<th data-key="${key}" class="sortable${active ? " sort-active" : ""}">${label}${sortArrow(sortColumns, key)}</th>`;
    };
    // 타창고매출현황(2026-08-19) — 비고를 "!" 바로 옆으로 옮기고, 상품명/BL은
    // 줄어든 만큼(안 잘리는 선에서 최소한만) 재고 관련 열(수량/실재고/가용재고)과
    // 출고일/액션에 더 배분. table-layout이 auto라 % 미만이어도 내용이 넘치면
    // 브라우저가 알아서 넓혀서 실제로 잘리진 않는다(가로 스크롤로 커버).
    if (isSalesPage) {
        return `
    <colgroup>
        <col style="width:4%">  <!--전달사항-->
        <col style="width:3%">  <!--비고-->
        <col style="width:4%">  <!--등록완료-->
        <col style="width:6%">  <!--거래처-->
        <col style="width:10%"> <!--상품명-->
        <col style="width:6%">  <!--브랜드-->
        <col style="width:3%">  <!--등급-->
        <col style="width:4%">  <!--ESTNO-->
        <col style="width:4%">  <!--수량-->
        <col style="width:12%"> <!--BL-->
        <col style="width:6%">  <!--창고-->
        <col style="width:6%">  <!--담당자-->
        <col style="width:4%">  <!--단가-->
        <col style="width:4%">  <!--중량-->
        <col style="width:5%">  <!--총금액-->
        <col style="width:7%">  <!--출고일-->
        <col style="width:9%">  <!--액션-->
    </colgroup>
    <thead>
        <tr>
            <th></th>${sh("비고", "비고")}<th>수정중</th>
            ${sh("거래처", "거래처")}${sh("상품명", "상품명")}${sh("브랜드", "브랜드")}${sh("등급", "등급")}${sh("ESTNO", "ESTNO")}
            ${sh("수량", "수량")}${sh("BL", "BL")}${sh("창고", "창고")}
            ${sh("담당자", "담당자")}<th>단가</th><th>중량</th><th>총금액</th>${sh("출고일", "출고일")}<th>액션</th>
        </tr>
    </thead>
`;
    }
    return `
    <colgroup>
        <col style="width:4%">  <!--전달사항-->
        <col style="width:7%">  <!--담당자-->
        <col style="width:9%">  <!--상품명-->
        <col style="width:6%">  <!--브랜드-->
        <col style="width:3%">  <!--등급-->
        <col style="width:4%">  <!--ESTNO-->
        <col style="width:4%">  <!--수량-->
        <col style="width:12%"> <!--BL-->
        <col style="width:6%">  <!--창고-->
        <col style="width:4%">  <!--실재고-->
        <col style="width:5%">  <!--가용재고-->
        <col style="width:7%">  <!--거래처-->
        <col style="width:4%">  <!--단가-->
        <col style="width:6%">  <!--예약일-->
        <col style="width:5%">  <!--어제예약-->
        <col style="width:6%">  <!--출고일-->
        <col style="width:13%"> <!--액션-->
    </colgroup>
    <thead>
        <tr>
            <th></th>
            ${sh("담당자", "담당자")}${sh("상품명", "상품명")}${sh("브랜드", "브랜드")}${sh("등급", "등급")}${sh("ESTNO", "ESTNO")}
            ${sh("수량", "수량")}${sh("BL", "BL")}${sh("창고", "창고")}${sh("재고", "실재고")}${sh("가용재고", "가용재고")}
            ${sh("거래처", "거래처")}<th>단가</th>${sh("홀딩일자", "예약일")}<th title="마지막 마감 시점 수량">어제예약</th>${sh("출고일", "출고일")}<th>액션</th>
        </tr>
    </thead>
`;
}

// 타창고매출현황 탭(2026-08-18, sales.html에서 warehouse_main.html 안 탭으로 이관)은
// 예약현황 탭 컴포넌트를 재사용하되 담당자 제한 없이 전체 + 출고일이 오늘인 것만
// 고정으로 보여준다 — 사용자가 조정할 필터가 아니라 이 탭의 고정 조건이라 담당자
// 드롭다운/출고일 선택기 UI 자체를 안 띄운다. 출고일은 <input type="date"> 값과
// 같은 "YYYY-MM-DD" 형식으로 저장되므로 그 형식으로 오늘 날짜를 만든다.
export function todayISOStr() {
    const d = new Date();
    const pad = n => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
// 타창고매출현황에서 오늘뿐 아니라 다음날짜(내일)까지는 변경/내림/완료/취소를
// 전부 허용(2026-08-24) — limitedActions 판단에 같이 씀.
function tomorrowISOStr() {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    const pad = n => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// 예약/출고 현황 탭 — 재고장 표와 같은 툴바(검색1·검색2 + 상품명/브랜드/창고
// 드롭다운)를 그대로 재사용해서 필터링한다(2026-08-18). "상태" 드롭다운(예약/
// 동결/이고 등)은 재고장 행의 상태값이지 예약/출고 행에는 없는 값이라 여기선
// 적용하지 않는다 — 적용하면 뭘 골라도 결과가 항상 0건이 되는 함정이라 뺌.
const RESERVATION_SEARCHABLE_KEYS = ["담당자", "상품명", "브랜드", "등급", "ESTNO", "BL", "창고", "거래처", "비고", "홀딩일자", "출고일"];

function matchesReservationKeyword(r, kw) {
    return RESERVATION_SEARCHABLE_KEYS.some(key => {
        const value = r[key];
        if (value == null) return false;
        const text = cleanText(value).toLowerCase();
        if (text.includes(kw)) return true;
        return Object.entries(BRAND_ALIASES).some(([ko, en]) =>
            ko.includes(kw) && text === en.toLowerCase()
        );
    });
}

// 예약현황/타창고매출현황 검색·필터(2026-08-20) — 재고장 전용 툴바를 공유하던 걸
// 전략단가 탭과 같은 방식(자체 통합검색 + 창고/브랜드 드롭다운, state 기반)으로 교체.
// manager는 타창고매출현황 전용(2026-08-25) — 예약현황은 이미 자체 담당자
// 그룹핑 드롭다운(state.reservationsFilter)이 따로 있어서 안 씀.
function filterReservationRowsByState(rows, search, warehouse, brand, manager) {
    const kws = splitSearchKeywords(search);
    let data = rows;
    if (kws.length) data = data.filter(r => kws.every(kw => matchesReservationKeyword(r, kw)));
    if (warehouse) data = data.filter(r => r.창고 === warehouse);
    if (brand) data = data.filter(r => r.브랜드 === brand);
    if (manager) data = data.filter(r => r.담당자 === manager);
    return data;
}

// 예약현황/타창고매출현황 열 클릭 정렬(2026-08-25) — 재고장의 state.sortColumns와
// 같은 원리(클릭할 때마다 오름차→내림차→해제 순환)지만 별도 테이블이라 자체
// state(reservationsSortColumns/salesSortColumns)를 쓴다. 원본 배열은 안 건드리고
// 정렬된 새 배열을 반환.
const RESERVATION_NUMERIC_SORT_KEYS = new Set(["수량", "재고", "가용재고"]);
function applyReservationSort(rows, sortColumns) {
    if (!sortColumns.length) return rows;
    return [...rows].sort((a, b) => {
        for (const { key, dir } of sortColumns) {
            const factor = dir === 1 ? 1 : -1;
            const av = String(a[key] ?? "").trim();
            const bv = String(b[key] ?? "").trim();
            if (!av && !bv) continue;
            if (!av) return 1;
            if (!bv) return -1;
            if (RESERVATION_NUMERIC_SORT_KEYS.has(key)) {
                const an = Number(av), bn = Number(bv);
                if (!isNaN(an) && !isNaN(bn)) {
                    const r = (an - bn) * factor;
                    if (r !== 0) return r;
                    continue;
                }
            }
            if (av < bv) return -factor;
            if (av > bv) return factor;
        }
        return 0;
    });
}
function sortArrow(sortColumns, key) {
    const entry = sortColumns.find(s => s.key === key);
    return entry ? (entry.dir === 1 ? " ▲" : " ▼") : "";
}

// 담당자/출고일 등 탭별 컨트롤과 한 줄에 같이 넣어야 해서 바깥 <div> 없이
// 창고/브랜드/검색 컨트롤만 반환 — 호출부에서 직접 감싼다. showManagerFilter는
// 타창고매출현황 전용(2026-08-25) — 예약현황은 이미 자체 담당자 그룹핑
// 드롭다운이 있어서 안 켬.
// brandField: 두 번째 필터가 볼 칸(발주장은 "거래처", 2026-12-08). id는 그대로 *-brand-filter.
function reservationFilterControlsHtml({ idPrefix, rows, search, warehouse, brand, manager, showManagerFilter = false, brandField = "브랜드", brandLabel = brandField, whField = "창고" }) {
    const warehouses = [...new Set(rows.map(r => r[whField]).filter(Boolean))].sort((a, b) => a.localeCompare(b, "ko"));
    const brands = [...new Set(rows.map(r => r[brandField]).filter(Boolean))].sort((a, b) => a.localeCompare(b, "ko"));
    const managers = showManagerFilter
        ? [...new Set(rows.map(r => r.담당자).filter(Boolean))].sort((a, b) => a.localeCompare(b, "ko"))
        : [];
    return `
        ${showManagerFilter ? `
        <select id="${idPrefix}-manager-filter" class="reservations-filter-select">
            <option value="">담당자 전체</option>
            ${managers.map(m => `<option value="${m}" ${m === manager ? "selected" : ""}>${m}</option>`).join("")}
        </select>` : ""}
        <select id="${idPrefix}-warehouse-filter" class="reservations-filter-select">
            <option value="">${whField} 전체</option>
            ${warehouses.map(w => `<option value="${w}" ${w === warehouse ? "selected" : ""}>${WH_DISPLAY_NAME[w] ?? w}</option>`).join("")}
        </select>
        <select id="${idPrefix}-brand-filter" class="reservations-filter-select">
            <option value="">${brandLabel} 전체</option>
            ${brands.map(b => `<option value="${b}" ${b === brand ? "selected" : ""}>${b}</option>`).join("")}
        </select>
        <input type="text" id="${idPrefix}-search" class="search-input" placeholder="검색(담당자/상품명/브랜드/등급/ESTNO/BL/창고/거래처/비고)" value="${attrEscape(search || "")}">
    `;
}

// 검색어를 공백/쉼표로 나눠 여러 키워드로 만든다 - 모든 탭 검색창 공통(2026-09-14).
// 계속 입력을 이어가는데, 응답이 온 뒤 innerHTML을 통째로 새로 그리면서 그 사이
// 입력분이 옛 state.reservationsSearch 기준 값으로 덮여 사라진다("입력이 밀려요"
// 버그, 2026-09-03). 데이터 자체는 검색으로 안 바뀌므로 마지막 조회 결과를 캐시해두고
// 검색/필터/정렬 재렌더는 재조회 없이 이 캐시만 다시 필터링하게 한다.
let _reservationsRowsCache = null;

export async function renderReservationsTab(useCache = false) {
    const container = document.querySelector(".reservations-container");
    const listEl = document.getElementById("reservations-list");
    if (!container || !listEl || container.style.display === "none") return;

    const user = getStoredUser();
    const isEditor = hasEditorAccess(user?.권한);
    // 팀장(2026-09-14) — 본인 예약만이 아니라 같은 부서 담당자들 예약도 볼 수 있게.
    // state.employees(이름/부서)로 같은 부서 이름 집합을 구해서 필터.
    const isTeamLead = user?.직급 === "팀장";
    // 제갈준/박성찬(login.js::hasReservationsFullAccess) — 팀장이 아니어도
    // 전 직원 예약현황을 볼 수 있게 개별 허용. 기본 필터가 본인 이름으로
    // 시작하는 팀장 로직(아래 isTeamLead 분기)은 그대로 재사용된다.
    const seesAllReservations = isEditor || hasReservationsFullAccess();

    let rows;
    if (useCache && _reservationsRowsCache) {
        rows = _reservationsRowsCache;
    } else {
        try {
            rows = await getAllReservations();
        } catch (e) {
            listEl.innerHTML = `<p class="reservations-empty">예약 현황을 불러오지 못했습니다.</p>`;
            return;
        }

        // 어제예약(2026-08-31) — 실패해도 예약현황 자체는 계속 보여야 하니 조용히 무시
        try {
            const yesterdayQty = await getYesterdayReservationQty();
            rows.forEach(r => { r.어제예약 = yesterdayQty[r.id]; });
        } catch (e) {
            console.warn("[API] 어제예약 조회 실패:", e.message);
        }
        _reservationsRowsCache = rows;
    }

    if (!seesAllReservations) {
        if (isTeamLead && user?.부서) {
            const teamNames = new Set(state.employees.filter(e => e["부서"] === user.부서).map(e => e["이름"]));
            rows = rows.filter(r => teamNames.has(r.담당자));
        } else {
            rows = rows.filter(r => r.담당자 === user?.이름);
        }
    }

    // 출고일 필터 — 편집자/사원 공통(2026-08-13).
    // rows 자체를 걸러서 아래 담당자 그룹핑/건수 표시에도 필터 결과가 그대로 반영되게 한다.
    if (state.reservationsDateFilter) {
        rows = rows.filter(r => safeValue(r.출고일) === state.reservationsDateFilter);
    }
    const dateFilterHtml = `
        <label for="reservations-date-filter">출고일</label>
        <input type="date" id="reservations-date-filter" class="reservations-filter-select" value="${state.reservationsDateFilter}">
        ${state.reservationsDateFilter ? `<button type="button" class="reservations-date-filter-clear" title="출고일 필터 해제">✕</button>` : ""}
    `;

    // 검색/창고/브랜드 필터 — 전략단가 탭과 동일 방식(2026-08-20, 재고장 전용
    // 툴바 재사용을 그만두고 이 탭 자체 상태로 관리).
    const filterControlsHtml = reservationFilterControlsHtml({
        idPrefix: "reservations", rows,
        search: state.reservationsSearch, warehouse: state.reservationsWarehouseFilter, brand: state.reservationsBrandFilter,
    });
    rows = filterReservationRowsByState(rows, state.reservationsSearch, state.reservationsWarehouseFilter, state.reservationsBrandFilter);
    rows = applyReservationSort(rows, state.reservationsSortColumns);
    const searchHadFocus = document.activeElement?.id === "reservations-search";

    if (isEditor || isTeamLead || seesAllReservations) {
        const groups = {};
        rows.forEach(r => {
            const key = r.담당자 || "(미지정)";
            (groups[key] = groups[key] || []).push(r);
        });
        const allNames = Object.keys(groups).sort((a, b) => a.localeCompare(b, "ko"));

        // 팀장은 처음 들어왔을 때만 본인 이름으로 기본 선택(2026-09-14) — 이후
        // 직접 "전체"나 다른 담당자를 고르면 그 선택을 유지(재초기화 안 함).
        if (isTeamLead && !state.reservationsFilterInitialized) {
            state.reservationsFilter = user?.이름 || "";
            state.reservationsFilterInitialized = true;
        }

        // 이전에 골랐던 담당자가 이번엔 예약이 하나도 없으면(전부 취소 등) 필터 초기화
        if (state.reservationsFilter && !allNames.includes(state.reservationsFilter)) {
            state.reservationsFilter = "";
        }
        const filterHtml = `
            <div class="reservations-filter-bar">
                <label for="reservations-filter">담당자</label>
                <select id="reservations-filter" class="reservations-filter-select">
                    <option value="">전체 (${rows.length}건)</option>
                    ${allNames.map(name => `<option value="${name}" ${name === state.reservationsFilter ? "selected" : ""}>${name} (${groups[name].length}건)</option>`).join("")}
                </select>
                ${filterControlsHtml}
                ${dateFilterHtml}
            </div>
        `;

        const names = state.reservationsFilter ? [state.reservationsFilter] : allNames;
        state.filteredReservations = names.flatMap(name => groups[name] || []);
        const body = names.length ? names.map(name => `
            <div class="reservations-group">
                <h3>${name} <span class="reservations-group-count">${groups[name].length}건</span></h3>
                <table class="reservations-table">
                    ${reservationsHead(false, state.reservationsSortColumns)}
                    <tbody>${groups[name].map(r => reservationRowHtml(r)).join("")}</tbody>
                </table>
                <div class="reservations-mobile-list">${groups[name].map(r => reservationCardHtml(r)).join("")}</div>
            </div>
        `).join("") : `<p class="reservations-empty">조건에 맞는 예약이 없습니다.</p>`;

        listEl.innerHTML = filterHtml + body;
    } else {
        state.filteredReservations = rows;
        const filterHtml = `<div class="reservations-filter-bar">${filterControlsHtml}${dateFilterHtml}</div>`;
        const empty = `<p class="reservations-empty">조건에 맞는 예약이 없습니다.</p>`;
        listEl.innerHTML = filterHtml + (rows.length ? `
            <table class="reservations-table">
                ${reservationsHead(false, state.reservationsSortColumns)}
                <tbody>${rows.map(r => reservationRowHtml(r)).join("")}</tbody>
            </table>
            <div class="reservations-mobile-list">${rows.map(r => reservationCardHtml(r)).join("")}</div>
        ` : empty);
    }
    if (searchHadFocus) {
        const input = document.getElementById("reservations-search");
        if (input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
    }
}

// 타창고매출현황 탭(2026-08-18, sales.html에서 이관) — 담당자 제한 없이 전체 +
// 출고일이 오늘인 outbound만 고정으로 보여준다. renderReservationsTab()과 컴포넌트를
// 공유하지만 데이터 소스(outbound API)와 레이아웃(그룹핑 없는 플랫 표 + "추가"
// 입력행)이 달라서 별도 함수로 둔다.
// renderReservationsTab()의 _reservationsRowsCache와 동일한 이유(2026-09-03,
// "입력이 밀려요" 버그) — 검색 재렌더는 재조회 없이 캐시를 재사용한다.
let _salesRowsCache = null;

export async function renderSalesTab(useCache = false) {
    const container = document.querySelector(".sales-container");
    const listEl = document.getElementById("sales-list");
    if (!container || !listEl || container.style.display === "none") return;

    // 출고일 필터(2026-08-19) — 안 고르면 오늘(기존 고정 동작 그대로), 고르면 그 날짜.
    // outbound 잔여물(하루 지나도록 완료/취소 안 된 것)도 이걸로 확인 가능해짐.
    const salesDate = state.salesDateFilter || todayISOStr();

    let rows;
    if (useCache && _salesRowsCache) {
        rows = _salesRowsCache;
    } else {
        try {
            // outbound(타창고매출현황)는 예약과 완전히 분리된 별도 저장소(2026-08-14) —
            // 이 탭은 예약 API가 아니라 outbound API만 쓴다. 출고일+제갈준/박성찬
            // 제외는 서버(SQL)에서 걸러서 받는다(2026-09-30, 전체 이력을 다 받아
            // 클라이언트에서 재필터링하던 걸 제거 — 이력이 쌓일수록 페이로드가
            // 커지는데 화면엔 대부분 하루치만 필요했음).
            rows = await getAllOutbound(salesDate);
        } catch (e) {
            listEl.innerHTML = `<p class="reservations-empty">출고 현황을 불러오지 못했습니다.</p>`;
            return;
        }
        _salesRowsCache = rows;
    }

    // 미리보기 행(_preview:true — 출고일 예약된 ACTIVE 예약, 아직 outbound로 안
    // 넘어간 것) 노출은 로그인만 하면 됨(2026-08-24 전체 공개). login.js를 여기서
    // import하면 순환참조(login.js → table.js)라 localStorage를 직접 읽는다.
    let previewEnabled = false;
    try {
        const u = JSON.parse(localStorage.getItem("azy_login_user") || "null");
        previewEnabled = !!u?.권한;
    } catch {}
    if (!previewEnabled) rows = rows.filter(r => !r._preview);

    // 검색/창고/브랜드 필터 — 전략단가 탭과 동일 방식(2026-08-20, 재고장 전용
    // 툴바 재사용을 그만두고 이 탭 자체 상태로 관리).
    const filterControlsHtml = reservationFilterControlsHtml({
        idPrefix: "sales", rows,
        search: state.salesSearch, warehouse: state.salesWarehouseFilter, brand: state.salesBrandFilter,
        manager: state.salesManagerFilter, showManagerFilter: true,
    });
    rows = filterReservationRowsByState(rows, state.salesSearch, state.salesWarehouseFilter, state.salesBrandFilter, state.salesManagerFilter);
    rows = applyReservationSort(rows, state.salesSortColumns);
    const searchHadFocus = document.activeElement?.id === "sales-search";

    // 출고완료(status=COMPLETED)는 맨 뒤로, 취소(status=CANCEL, 2026-09-04)는
    // 그보다 더 뒤로 — 그 안에서는 열 정렬(또는 원래 순서) 그대로 유지(2026-08-14,
    // DB status 토글로 새로고침해도 유지됨. Array.sort는 안정 정렬이라 위에서
    // 적용한 열 정렬 순서가 각 그룹 내부에서 보존됨, 2026-08-25).
    const statusRank = (s) => s === "CANCEL" ? 2 : s === "COMPLETED" ? 1 : 0;
    rows = [...rows].sort((a, b) =>
        statusRank(a.status) - statusRank(b.status)
    );
    state.filteredReservations = rows;
    const dateFilterHtml = `
        <div class="reservations-filter-bar">
            ${filterControlsHtml}
            <label for="sales-date-filter">출고일</label>
            <input type="date" id="sales-date-filter" class="reservations-filter-select" value="${salesDate}">
            ${state.salesDateFilter ? `<button type="button" class="sales-date-filter-clear" title="오늘로 초기화">✕</button>` : ""}
        </div>
    `;
    // "추가" 버튼으로 표 맨 위에 입력행을 띄우므로(2026-08-14), 데이터가 0건이어도
    // 표 자체(헤더 + 빈 입력행 tbody)는 항상 그려둔다.
    const emptyMsg = rows.length ? "" : `<p class="reservations-empty">${salesDate} 출고 항목이 없습니다.</p>`;
    listEl.innerHTML = `
        ${dateFilterHtml}
        <table class="reservations-table">
            ${reservationsHead(true, state.salesSortColumns)}
            <tbody>${rows.map(r => reservationRowHtml(r, true)).join("")}</tbody>
        </table>
        ${emptyMsg}
        <div class="reservations-mobile-list">${rows.map(r => reservationCardHtml(r, true)).join("")}</div>
    `;
    if (searchHadFocus) {
        const input = document.getElementById("sales-search");
        if (input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
    }
}

// =========================
// 창고이동 탭(2026-09-04, 관리자+8001 테스트 기능) — 재고장에서 "이동" 버튼으로
// 등록한 이동 기록(warehouse_moves) 조회 전용. 실재고/예약과 무관한 별도 저장소라
// 예약현황/타창고매출현황의 담당자 그룹핑·정렬 컴포넌트를 억지로 재사용하지 않고
// 검색만 있는 단순한 표로 둔다. 검색 재렌더가 매번 서버를 재조회하면
// renderReservationsTab에서 겪었던 "입력이 밀려요" 버그가 재현되므로 동일하게
// 마지막 조회 결과를 캐시해 재사용한다.
let _movesRowsCache = null;
const MOVE_SEARCHABLE_KEYS = ["상품명", "브랜드", "등급", "ESTNO", "BL", "매입처", "창고", "이동창고", "배차자", "담당자", "매출처", "수정사항", "비고"];

// 열 순서는 사용자 지정(2026-09-04): 재고(선택)/비고(구 출고증)/배차자/품목/브랜드/
// 등급/EST/수량/BL·매입처/출고창고/이동창고/실중량/담당자/매출처/수정사항/평중/
// 총중량/처리/취소. 상품명→품목, ESTNO→EST, 창고→출고창고는 화면 표시 라벨만
// 바꾼 것(DB 컬럼명은 그대로).
function moveRowHtml(r) {
    // 탭 열람은 전 직원에 열려있지만(2026-09-17) 실제 수정은 hasWarehouseMovesAccess
    // (관리자/배차자/운영팀/제갈준·박성찬)만 — 그 외는 체크박스 비활성화 + 셀
    // 더블클릭 수정 자체를 막는다(move-editable-cell 클래스를 안 붙임).
    const canEdit = hasWarehouseMovesAccess();
    const 평중 = Number(r.평중) || 0;
    const 총중량 = 평중 ? Math.round((Number(r.수량) || 0) * 평중 * 100) / 100 : "";
    // 취소가 처리보다 우선(둘 다 체크됐으면 빨간 취소 표시로) — sales-completed-row가
    // 담당자 색보다 우선하는 기존 규칙과 동일한 원칙.
    const rowClass = r.취소 ? "move-cancelled-row" : r.처리 ? "move-processed-row" : "";
    // 비고/배차자/수량/이동창고/실중량/담당자/매출처/수정사항은 이동 등록 팝업
    // 없이 이 표에서 바로 입력·수정(2026-09-04 사용자 지정) — 텍스트/숫자는
    // sales-remark-cell과 동일한 더블클릭→input 패턴, 배차자/이동창고/담당자는
    // 고정 목록/직원 목록이라 더블클릭→select로. data-field/data-type으로 구분해서
    // events.js가 공용 핸들러 하나로 처리.
    const editableCell = (field, value, type = "text") => canEdit
        ? `<td class="move-editable-cell" data-id="${r.id}" data-field="${field}" data-type="${type}" data-value="${attrEscape(value)}" title="더블클릭해서 수정">${safeValue(value)}</td>`
        : `<td>${safeValue(value)}</td>`;
    // 비고에 값이 들어가면 수량내림(타창고매출현황과 동일 규칙, 2026-09-04) —
    // 수량 칸은 원수량을 빨갛게, 비고 칸도 값 자체를 빨갛고 굵게 보여준다.
    const dropped = !!r.수량내림;
    const qtyDisplay = dropped && r.원수량 ? `<span class="qty-dropped">${safeValue(r.원수량)}</span>` : safeValue(r.수량);
    const remarkDisplay = dropped && r.비고 ? `<span class="qty-dropped">${safeValue(r.비고)}</span>` : safeValue(r.비고);
    return `
        <tr data-id="${r.id}"${rowClass ? ` class="${rowClass}"` : ""}>
            <td><input type="checkbox" class="move-select-check" data-id="${r.id}" ${r.재고 ? "checked" : ""} ${canEdit ? "" : "disabled"}></td>
            ${canEdit
                ? `<td class="move-editable-cell" data-id="${r.id}" data-field="비고" data-type="text" data-value="${attrEscape(r.비고)}" title="더블클릭해서 수정 — 값을 입력하면 수량이 자동으로 내려갑니다">${remarkDisplay}</td>`
                : `<td>${remarkDisplay}</td>`}
            ${editableCell("배차자", r.배차자, "select-dispatcher")}
            <td>${safeValue(r.상품명)}</td>
            <td>${safeValue(r.브랜드)}</td>
            <td>${safeValue(r.등급)}</td>
            <td>${safeValue(r.ESTNO)}</td>
            ${canEdit
                ? `<td class="move-editable-cell" data-id="${r.id}" data-field="수량" data-type="number" data-value="${attrEscape(r.수량)}" title="더블클릭해서 수정">${qtyDisplay}</td>`
                : `<td>${qtyDisplay}</td>`}
            <td>${safeValue(r.BL) || safeValue(r.매입처)}</td>
            <td>${whTag(r.창고)}</td>
            ${editableCell("이동창고", r.이동창고, "select-warehouse")}
            ${editableCell("실중량", r.실중량, "number")}
            ${editableCell("담당자", r.담당자, "autocomplete-employee")}
            ${editableCell("매출처", r.매출처)}
            ${editableCell("수정사항", r.수정사항)}
            <td>${safeValue(r.평중)}</td>
            <td>${safeValue(총중량)}</td>
            <td>${r.취소 ? "" : `<input type="checkbox" class="move-processed-check" data-id="${r.id}" ${r.처리 ? "checked" : ""} ${canEdit ? "" : "disabled"}>`}</td>
            <td>${r.처리 ? "" : `<input type="checkbox" class="move-cancel-check" data-id="${r.id}" ${r.취소 ? "checked" : ""} ${canEdit ? "" : "disabled"}>`}</td>
        </tr>
    `;
}

export async function renderMovesTab(useCache = false) {
    const container = document.querySelector(".moves-container");
    const listEl = document.getElementById("moves-list");
    if (!container || !listEl || container.style.display === "none") return;

    let rows;
    if (useCache && _movesRowsCache) {
        rows = _movesRowsCache;
    } else {
        try {
            rows = await getAllWarehouseMoves();
        } catch (e) {
            listEl.innerHTML = `<p class="reservations-empty">창고이동 내역을 불러오지 못했습니다.</p>`;
            return;
        }
        _movesRowsCache = rows;
    }

    // "이동 날짜별로 보기" 필터(2026-09-04) — 실제 이동 예정일(이동일자) 기준.
    // 안 고르면 타창고매출현황과 동일하게 오늘로 기본 고정(2026-09-04 사용자 지정).
    const movesDate = state.movesDateFilter || todayISOStr();
    let filtered = rows.filter(r => r.이동일자 === movesDate);
    const movesKws = splitSearchKeywords(state.movesSearch);
    filtered = movesKws.length
        ? filtered.filter(r => movesKws.every(kw => MOVE_SEARCHABLE_KEYS.some(k => cleanText(r[k] ?? "").toLowerCase().includes(kw))))
        : filtered;
    state.filteredMoves = filtered; // 엑셀 다운로드가 지금 화면에 보이는 행 그대로 내려받게(2026-09-04)
    const searchHadFocus = document.activeElement?.id === "moves-search";

    const dateFilterHtml = `
        <label for="moves-date-filter">이동일자</label>
        <input type="date" id="moves-date-filter" class="reservations-filter-select" value="${movesDate}">
        ${state.movesDateFilter ? `<button type="button" class="moves-date-filter-clear" title="오늘로 초기화">✕</button>` : ""}
    `;

    const emptyMsg = filtered.length ? "" : `<p class="reservations-empty">${movesDate} 이동 예정 내역이 없습니다.</p>`;
    listEl.innerHTML = `
        <div class="reservations-filter-bar">
            <input type="text" id="moves-search" class="search-input" placeholder="검색(품목/브랜드/BL/매입처/창고/이동창고/배차자/담당자/매출처/수정사항/비고)" value="${attrEscape(state.movesSearch || "")}">
            ${dateFilterHtml}
        </div>
        <table class="reservations-table move-table">
            <colgroup>
                <col style="width:3%">  <!--재고-->
                <col style="width:6%">  <!--비고(구 출고증)-->
                <col style="width:6%">  <!--배차자-->
                <col style="width:6%">  <!--품목-->
                <col style="width:5%">  <!--브랜드-->
                <col style="width:3%">  <!--등급-->
                <col style="width:4%">  <!--EST-->
                <col style="width:3%">  <!--수량-->
                <col style="width:15%"> <!--BL/매입처-->
                <col style="width:5%">  <!--출고창고-->
                <col style="width:5%">  <!--이동창고-->
                <col style="width:4%">  <!--실중량-->
                <col style="width:5%">  <!--담당자-->
                <col style="width:6%">  <!--매출처-->
                <col style="width:6%">  <!--수정사항-->
                <col style="width:4%">  <!--평중-->
                <col style="width:4%">  <!--총중량-->
                <col style="width:3%">  <!--처리-->
                <col style="width:3%">  <!--취소-->
            </colgroup>
            <thead><tr>
                <th>재고</th><th>비고</th><th>배차자</th><th>품목</th><th>브랜드</th><th>등급</th><th>EST</th>
                <th>수량</th><th>BL/매입처</th><th>출고창고</th><th>이동창고</th><th>실중량</th><th>담당자</th>
                <th>매출처</th><th>수정사항</th><th>평중</th><th>총중량</th><th>처리</th><th>취소</th>
            </tr></thead>
            <tbody>${filtered.map(moveRowHtml).join("")}</tbody>
        </table>
        ${emptyMsg}
    `;
    if (searchHadFocus) {
        const input = document.getElementById("moves-search");
        if (input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
    }
}

// =========================
// 전략단가 탭(2026-08-19) — mysql price 테이블 조회 전용 표 + 추가/더블클릭 수정.
// 예약/출고 현황과 달리 담당자 개념이 없어 그 탭들의 툴바를 재사용하지 않고
// 이 탭 자체 검색·필터(분류/브랜드 드롭다운 + 통합검색)를 따로 둔다.
// =========================
export const PRICE_FIELDS = [
    { key: "분류", type: "text" },
    { key: "브랜드", type: "text" },
    { key: "품목", type: "text" },
    { key: "등급/포장", type: "text" },
    { key: "EST", type: "text" },
    { key: "창고/비고", type: "text" },
    { key: "평중", type: "number" },
    { key: "도매가", type: "number" },
    // 전략가는 "협의"/"5톤 -100" 같은 글자 메모도 들어갈 수 있어야 해서(2026-08-26
    // 요청) number가 아니라 text — 숫자만 입력해도 그대로 저장/표시된다.
    { key: "전략가", type: "text" },
];

export function priceFieldClass(key) {
    return `price-in-${key.replace(/\//g, "-")}`;
}

function priceHead() {
    return `
    <colgroup>
        <col style="width:8%">  <!--분류-->
        <col style="width:10%"> <!--브랜드-->
        <col style="width:22%"> <!--품목-->
        <col style="width:10%"> <!--등급/포장-->
        <col style="width:8%">  <!--EST-->
        <col style="width:10%"> <!--창고/비고-->
        <col style="width:6%">  <!--평중-->
        <col style="width:9%">  <!--도매가-->
        <col style="width:9%">  <!--전략가-->
        <col style="width:8%">  <!--액션-->
    </colgroup>
    <thead>
        <tr>
            <th>분류</th><th>브랜드</th><th>품목</th><th>등급/포장</th><th>EST</th>
            <th>창고/비고</th><th>평중</th><th>도매가</th><th>전략가</th><th>액션</th>
        </tr>
    </thead>
`;
}

// 전략가는 "협의"/"5톤 -100" 같은 숫자 아닌 문구도 그대로 들어갈 수 있어서
// (2026-08-26) 숫자로 안 바뀌면 원문 그대로 보여준다.
function formatWon(n) {
    if (n === null || n === undefined || n === "") return "";
    const num = Number(n);
    return isNaN(num) ? String(n) : num.toLocaleString("ko-KR");
}

function priceRowHtml(row) {
    const canEdit = hasPriceEditAccess();
    const cells = PRICE_FIELDS.map(f => {
        if (f.key === "평중" || f.key === "도매가") return `<td class="price-highlight">${f.key === "도매가" ? formatWon(row[f.key]) : safeValue(row[f.key])}</td>`;
        if (f.key === "전략가") return `<td>${formatWon(row[f.key])}</td>`;
        return `<td>${safeValue(row[f.key])}</td>`;
    }).join("");
    return `
        <tr data-id="${row.id}" class="price-row"${canEdit ? ' title="더블클릭해서 수정"' : ""}>
            ${cells}
            <td class="price-row-actions-cell reservation-row-actions-cell"></td>
        </tr>
    `;
}

// 전략단가 모바일 카드(2026-08-19) — 재고장/예약현황/타창고매출현황과 동일하게
// 768px 이하에서 표 대신 카드로. 데스크톱은 더블클릭 인라인 수정이지만 카드는
// 손가락 탭이 더블클릭 인식이 안 좋아서 수정/삭제 버튼을 따로 둔다(showEditPriceModal).
function priceCardHtml(row) {
    // 전략가가 있으면 그게 실제 판매가라 히어로로(재고장 카드의 "재고 수량"과 같은
    // 자리), 없으면 도매가를 대신 히어로로 — 이럴 땐 아래 정보 칸에 도매가를
    // 중복으로 또 안 보여준다(2026-08-19).
    const hasStrategy = row.전략가 !== null && row.전략가 !== undefined && row.전략가 !== "";
    const heroLabel = hasStrategy ? "전략가" : "도매가";
    const heroVal = hasStrategy ? row.전략가 : row.도매가;
    return `
        <div class="mobile-card price-card" data-price-id="${row.id}">
            <div class="mc-header">
                <span class="mc-name">${safeValue(row.품목)}</span>
                ${row.분류 ? `<span class="mc-status-badge badge-price">${safeValue(row.분류)}</span>` : ""}
            </div>
            <div class="mc-tags">
                ${safeValue(row.브랜드) ? `<span class="s-tag">${safeValue(row.브랜드)}</span>` : ""}
                ${safeValue(row["등급/포장"]) ? `<span class="s-tag">${safeValue(row["등급/포장"])}</span>` : ""}
                ${safeValue(row.EST) ? `<span class="s-tag">${safeValue(row.EST)}</span>` : ""}
            </div>
            <div class="mc-hero price-hero">
                <div class="mc-qty price-qty">${formatWon(heroVal)}<span class="mc-qty-unit">원</span></div>
                <span class="price-hero-label">${heroLabel}</span>
            </div>
            <div class="mc-info">
                <div class="mc-row"><span class="mc-label">창고/비고</span>${safeValue(row["창고/비고"])}</div>
                <div class="mc-row"><span class="mc-label">평중</span>${safeValue(row.평중)}</div>
                ${hasStrategy ? `<div class="mc-row"><span class="mc-label">도매가</span>${formatWon(row.도매가)}</div>` : ""}
            </div>
            ${hasPriceEditAccess() ? `
            <div class="reservation-card-actions">
                <button class="price-card-edit-btn" data-id="${row.id}">수정</button>
                <button class="price-card-delete-btn" data-id="${row.id}">삭제</button>
            </div>` : ""}
        </div>
    `;
}

// 전략단가 "추가" 입력행 — 열 순서는 priceHead()와 동일해야 함(PRICE_FIELDS 순 + 액션).
export function priceInsertRowHtml() {
    const inputs = PRICE_FIELDS.map(f => {
        const cls = priceFieldClass(f.key);
        if (f.type === "number") return `<td><input type="number" step="any" class="${cls} cell-input" placeholder="${f.key}"></td>`;
        if (f.type === "date") return `<td><input type="date" class="${cls} cell-input"></td>`;
        return `<td><input type="text" class="${cls} cell-input" placeholder="${f.key}"></td>`;
    }).join("");
    return `
        <tr class="price-insert-row">
            ${inputs}
            <td class="price-row-actions-cell reservation-row-actions-cell">
                <div class="reservation-row-actions">
                    <button class="save-price-insert-btn">저장</button>
                    <button class="cancel-price-insert-btn">취소</button>
                </div>
            </td>
        </tr>
    `;
}

const PRICE_SEARCHABLE_KEYS = ["분류", "브랜드", "품목", "등급/포장", "EST", "창고/비고"];

function filterPriceRows(rows) {
    const priceKws = splitSearchKeywords(state.priceSearch);
    let data = rows;
    if (priceKws.length) {
        data = data.filter(r => priceKws.every(kw => PRICE_SEARCHABLE_KEYS.some(k => cleanText(r[k]).toLowerCase().includes(kw))));
    }
    if (state.priceCategoryFilter) data = data.filter(r => r.분류 === state.priceCategoryFilter);
    if (state.priceBrandFilter) data = data.filter(r => r.브랜드 === state.priceBrandFilter);
    return data;
}

export async function renderPriceTab() {
    const container = document.querySelector(".price-container");
    const listEl = document.getElementById("price-list");
    if (!container || !listEl || container.style.display === "none") return;

    let rows = [];
    try {
        rows = await getAllPrices();
    } catch (e) {
        listEl.innerHTML = `<p class="reservations-empty">단가표를 불러오지 못했습니다.</p>`;
        return;
    }

    const filtered = filterPriceRows(rows);
    state.filteredPrices = filtered;

    const categories = [...new Set(rows.map(r => r.분류).filter(Boolean))].sort((a, b) => a.localeCompare(b, "ko"));
    const brands = [...new Set(rows.map(r => r.브랜드).filter(Boolean))].sort((a, b) => a.localeCompare(b, "ko"));

    const filterHtml = `
        <div class="reservations-filter-bar">
            <select id="price-category-filter" class="reservations-filter-select">
                <option value="">분류 전체</option>
                ${categories.map(c => `<option value="${c}" ${c === state.priceCategoryFilter ? "selected" : ""}>${c}</option>`).join("")}
            </select>
            <select id="price-brand-filter" class="reservations-filter-select">
                <option value="">브랜드 전체</option>
                ${brands.map(b => `<option value="${b}" ${b === state.priceBrandFilter ? "selected" : ""}>${b}</option>`).join("")}
            </select>
            <input type="text" id="price-search" class="search-input" placeholder="검색(분류/브랜드/품목/등급포장/EST/창고비고)" value="${attrEscape(state.priceSearch || "")}">
        </div>
    `;

    const empty = filtered.length ? "" : `<p class="reservations-empty">조건에 맞는 단가표 항목이 없습니다.</p>`;
    // 검색창이 매 렌더마다 통째로 교체돼서 포커스가 날아가는 문제(2026-08-19) —
    // 렌더 전에 포커스 상태였으면 렌더 후 다시 포커스 + 커서를 끝으로.
    const searchHadFocus = document.activeElement?.id === "price-search";
    listEl.innerHTML = filterHtml + `
        <table class="reservations-table">
            ${priceHead()}
            <tbody id="price-insert-rows"></tbody>
            <tbody>${filtered.map(r => priceRowHtml(r)).join("")}</tbody>
        </table>
        ${empty}
        <div class="reservations-mobile-list">${filtered.map(r => priceCardHtml(r)).join("")}</div>
    `;
    if (searchHadFocus) {
        const input = document.getElementById("price-search");
        if (input) {
            input.focus();
            input.setSelectionRange(input.value.length, input.value.length);
        }
    }
}

// =========================
// 크롤링 탭(관리자 전용, 2026-09-16) — 창고별 원본 크롤 재고 vs 시스템 재고 비교
// + 파이프라인 잡 상태/로그 조회. 우부채/부채살처럼 EDA 단계에서 수량이 새는
// 문제를 다음에도 화면에서 바로 알아채기 위해 만듦(pipeline_status 배너와 별개로,
// 그 배너보다 더 상세한 관리 화면).
const CRAWLING_JOB_LABELS = {
    run_pipeline: "재고(나머지 창고)", run_jns_pipeline: "JNS(제니스)", run_ace_pipeline: "에이스", run_drive_backup: "백업",
};

function _fmtDateTime(v) {
    if (!v) return "-";
    const d = new Date(v);
    if (isNaN(d)) return String(v);
    const pad = n => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

async function renderCrawlingLogs(job) {
    const logEl = document.getElementById("crawling-log-view");
    if (!logEl) return;
    logEl.textContent = "불러오는 중...";
    try {
        const lines = await fetchPipelineLogs(job, 200);
        logEl.textContent = lines.length ? lines.join("\n") : "로그가 없습니다.";
        logEl.scrollTop = logEl.scrollHeight;
    } catch (e) {
        logEl.textContent = "로그를 불러오지 못했습니다.";
    }
}

// 크롤링 탭 버튼 알림(2026-11-27) — 원본 vs 시스템 재고 차이가 있는 창고 수를 버튼에 배지로.
let _crawlAlertCheckedAt = 0;
function setCrawlingAlert(rows) {
    const btn = document.querySelector(".crawling-tab-btn");
    if (!btn) return;
    const bad = rows.filter(r => r.원본재고 - r.시스템재고 !== 0).length;
    btn.classList.toggle("has-alert", bad > 0);
    btn.dataset.alert = bad || "";
    btn.title = bad ? `원본과 시스템 재고 차이: ${bad}개 창고` : "";
}

// 데이터 폴링마다 불리지만 실제 조회는 1분에 한 번, 버튼이 보이는 사람(관리자·운영팀)만.
export async function refreshCrawlingAlert() {
    const btn = document.querySelector(".crawling-tab-btn");
    if (!btn || btn.style.display === "none" || Date.now() - _crawlAlertCheckedAt < 60000) return;
    _crawlAlertCheckedAt = Date.now();
    try { setCrawlingAlert(await fetchCrawlTotals()); } catch {}
}

export async function renderCrawlingTab() {
    const container = document.querySelector(".crawling-container");
    const listEl = document.getElementById("crawling-list");
    if (!container || !listEl || container.style.display === "none") return;

    let statusRows = [], totalsRows = [], ghostRows = [];
    try {
        [statusRows, totalsRows, ghostRows] = await Promise.all([fetchPipelineStatus(), fetchCrawlTotals(), fetchGhostInventory()]);
    } catch (e) {
        listEl.innerHTML = `<p class="reservations-empty">크롤링 정보를 불러오지 못했습니다.</p>`;
        return;
    }
    setCrawlingAlert(totalsRows);

    const byJob = Object.fromEntries(statusRows.map(r => [r.job, r]));
    const statusHtml = `
        <div class="crawling-totals-wrap">
        <table class="reservations-table crawling-status-table">
            <thead><tr><th>잡</th><th>마지막 실행</th><th>결과</th></tr></thead>
            <tbody>
                ${Object.keys(CRAWLING_JOB_LABELS).map(job => {
                    const row = byJob[job];
                    return `<tr>
                        <td>${CRAWLING_JOB_LABELS[job]}</td>
                        <td>${row ? _fmtDateTime(row.last_run) : "기록없음"}</td>
                        <td class="${row?.result === "OK" ? "crawling-ok" : "crawling-bad"}">${row?.result || "-"}</td>
                    </tr>`;
                }).join("")}
            </tbody>
        </table>
        </div>
    `;

    const totalsHtml = `
        <div class="crawling-totals-wrap">
        <table class="reservations-table crawling-totals-table">
            <thead><tr><th>창고</th><th>원본 사이트 총 재고</th><th>시스템 총 재고</th><th>차이</th><th>마지막 크롤</th></tr></thead>
            <tbody>
                ${totalsRows.length ? totalsRows.map(r => {
                    const diff = r.원본재고 - r.시스템재고;
                    return `<tr>
                        <td>${whTag(r.창고)}</td>
                        <td>${r.원본재고}</td>
                        <td>${r.시스템재고}</td>
                        <td class="${diff !== 0 ? "qty-dropped" : ""}">${diff}</td>
                        <td>${_fmtDateTime(r.updated_at)}</td>
                    </tr>`;
                }).join("") : `<tr><td colspan="5">아직 기록된 크롤 데이터가 없습니다.</td></tr>`}
            </tbody>
        </table>
        </div>
    `;

    // 유령 데이터(2026-09-16) — 수기로 추가돼 수집일이 비어있는(크롤이 손댄 적
    // 없는) 재고 행. 크롤 사이클을 안 타서 위 "원본 vs 시스템" 표에도 안 잡히니
    // 별도로 모아서 보여준다.
    const ghostHtml = `
        <div class="crawling-totals-wrap">
        <table class="reservations-table crawling-ghost-table">
            <thead><tr><th>테이블</th><th>창고</th><th>상품명</th><th>브랜드</th><th>등급</th><th>ESTNO</th><th>BL</th><th>재고</th><th>유통기한</th><th>최종수정</th><th>삭제</th></tr></thead>
            <tbody>
                ${ghostRows.length ? ghostRows.map(r => `<tr>
                    <td>${r.출처}</td>
                    <td>${whTag(r.창고)}</td>
                    <td>${r.상품명}</td>
                    <td>${r.브랜드}</td>
                    <td>${r.등급}</td>
                    <td>${r.ESTNO}</td>
                    <td>${r.BL}</td>
                    <td>${r.재고}</td>
                    <td>${r.유통기한}</td>
                    <td>${_fmtDateTime(r.updated_at)}</td>
                    <td><button class="ghost-delete-btn" data-id="${r.id}" data-table="${r.출처}">삭제</button></td>
                </tr>`).join("") : `<tr><td colspan="11">유령 데이터가 없습니다.</td></tr>`}
            </tbody>
        </table>
        </div>
    `;

    listEl.innerHTML = `
        <div class="crawling-status">
        <div class="crawling-status-table-first">
        <h3 class="crawling-section-title">파이프라인 상태</h3>
        ${statusHtml}
        </div>
        <div class="crawling-status-table-second">
        <h3 class="crawling-section-title">창고별 원본 vs 시스템 재고</h3>
        ${totalsHtml}
        </div>
        <div class="crawling-status-table-second">
        <h3 class="crawling-section-title">유령 데이터(수기 입력, 수집일 없음) — ${ghostRows.length}건</h3>
        ${ghostHtml}
        </div>
        </div>
        <h3 class="crawling-section-title">로그</h3>
        <div class="crawling-log-controls">
            <select id="crawling-log-job" class="reservations-filter-select">
                ${Object.keys(CRAWLING_JOB_LABELS).map(job => `<option value="${job}">${CRAWLING_JOB_LABELS[job]}</option>`).join("")}
            </select>
            <button type="button" id="crawling-log-refresh">새로고침</button>
        </div>
        <pre id="crawling-log-view" class="crawling-log-view"></pre>
    `;

    const jobSelect = document.getElementById("crawling-log-job");
    renderCrawlingLogs(jobSelect.value);
    jobSelect.addEventListener("change", () => renderCrawlingLogs(jobSelect.value));
    document.getElementById("crawling-log-refresh")?.addEventListener("click", () => renderCrawlingLogs(jobSelect.value));
}

// =========================
// 발주장 탭(2026-08-24) — 부서별_발주장.md 아티팩트를 실제 탭으로 옮긴 것.
// 2026-09-08부터 outbound와 완전히 분리된 독립 sales 테이블에서 읽고 이
// 탭에서 직접 CRUD한다(재고/예약 매칭과 무관한 순수 수기 기록장). 같은 날
// 담당자 개념 자체를 없애고(사용자 요청) 셀은 move-editable-cell과 동일한
// 더블클릭→input 패턴, 행 끝의 삭제 버튼으로 행 자체를 지운다. 출고/계근/
// 상치/전표/취소는 항상 노출되는 체크박스(과거엔 특판팀 전용이었지만
// 담당자/부서 개념이 없어지며 그 게이팅도 같이 제거).
// "순서" 칸은 사용자가 자유롭게 입력하는 텍스트일 뿐 실제 행 순서와는 무관
// (2026-09-08 사용자 지정) — 실제 순서는 맨 앞 손잡이(⠿)를 마우스로 끌어서
// 바꾸고, 화면엔 안 보이는 정렬순서(정수, sales 테이블 컬럼)로 서버에 저장.
// =========================
// 배송 기사 이름마다 거래처 칸 배경색을 다르게(2026-09-08 사용자 요청) —
// 이름 문자열을 해시해서 고정된 파스텔 색을 골라 매번 같은 이름은 같은
// 색으로 보이게(랜덤이 아니라 재렌더돼도 안 흔들림).
function _driverBgColor(name) {
    if (!name) return "";
    let hash = 0;
    for (let i = 0; i < name.length; i++) hash = name.charCodeAt(i) + ((hash << 5) - hash);
    return `hsl(${Math.abs(hash) % 360}, 65%, 90%)`;
}

function orderSheetRowHtml(r) {
    const editableCell = (field, value, type = "text", style = "") =>
        `<td class="order-sheet-editable-cell" tabindex="-1" data-id="${r.id}" data-field="${field}" data-type="${type}" data-value="${attrEscape(value)}" title="더블클릭해서 수정"${style ? ` style="${style}"` : ""}>${safeValue(value)}</td>`;
    const checkbox = (field) =>
        `<td><input type="checkbox" class="order-sheet-checkbox" data-id="${r.id}" data-field="${field}" ${r[field] ? "checked" : ""}></td>`;
    // 전표 체크 시 행 배경색으로 눈에 띄게, 취소 체크 시 행 전체 텍스트를
    // 빨간색으로(2026-09-08 사용자 요청) — 취소가 전표보다 우선(다른 탭의
    // "취소가 처리보다 우선" 규칙과 동일한 원칙). 손잡이 클릭으로 다중 선택한
    // 행은 파란 배경(2026-09-09, 일괄 삭제용).
    const rowClasses = [
        r.배송취소 ? "order-sheet-cancelled-row" : r.전표 ? "order-sheet-slip-row" : "",
        // 이고 수량 부족·예약수량 < 이동수량 — 파이프라인이 메모에 "수량 확인 필요"를 넣음(2026-12-08)
        String(r.메모 || "").includes("수량 확인 필요") ? "order-sheet-qty-check-row" : "",
        state.orderSheetSelectedRows.has(r.id) ? "order-sheet-row-selected" : "",
    ].filter(Boolean).join(" ");
    return `
        <tr data-reservation-id="${r.id}"${rowClasses ? ` class="${rowClasses}"` : ""}>
            <td class="order-sheet-drag-handle" draggable="true" title="드래그해서 순서 변경(클릭하면 선택)">⠿</td>
            ${editableCell("순서", r.순서)}
            ${editableCell("비고", r.비고)}
            ${editableCell("상품명", r.상품명)}
            ${editableCell("브랜드", r.브랜드)}
            ${editableCell("등급", r.등급)}
            ${editableCell("ESTNO", r.ESTNO)}
            ${editableCell("수량", r.수량, "number")}
            ${editableCell("BL", r.BL)}
            ${editableCell("창고", r.창고)}
            ${editableCell("거래처", r.거래처, "autocomplete-client", `background:${_driverBgColor(r.배송)}`)}
            ${editableCell("메모", r.메모)}
            <td><button type="button" class="order-sheet-delete-btn" data-id="${r.id}" title="행 삭제">✕</button></td>
        </tr>
    `;
}

// 정렬순서(마우스 드래그로 바뀌는 정수, 2026-09-08) 기준 정렬 — "순서"
// 텍스트 칸은 자유 입력이라 정렬과 무관(사용자 지정).
function sortOrderSheetRows(rows) {
    // 수량 확인 필요 행이 맨 위(2026-12-10), 그다음 거래처명 오름차순, 같은 거래처 안에서만 드래그 순서(2026-12-08)
    const chk = r => String(r.메모 || "").includes("수량 확인 필요") ? 0 : 1;
    return [...rows].sort((a, b) => chk(a) - chk(b) ||
        String(a.거래처 ?? "").localeCompare(String(b.거래처 ?? ""), "ko") || (a.정렬순서 ?? 0) - (b.정렬순서 ?? 0));
}

export async function renderOrderSheetTab() {
    const container = document.querySelector(".order-sheet-container");
    const listEl = document.getElementById("order-sheet-list");
    if (!container || !listEl || container.style.display === "none") return;

    let rows = [];
    try {
        rows = await getOrderSheet();
    } catch (e) {
        listEl.innerHTML = `<p class="reservations-empty">발주장을 불러오지 못했습니다.</p>`;
        return;
    }

    // 출고일이 오늘인 것만(2026-08-26 사용자 요청) — 지난 날짜/미래 예정 건은
    // 발주장에서 안 보이고 예약현황·타창고매출현황에서 계속 확인 가능. 출고일
    // 자체는 2026-09-08부터 화면에 컬럼으로 노출하지 않고 내부 필터링에만 씀.
    // 2026-12-08부터 날짜 선택 가능(비우면 오늘).
    const orderDate = state.orderSheetDateFilter || todayISOStr();
    rows = rows.filter(r => safeValue(r.출고일) === orderDate);

    // 검색/창고/브랜드 필터 — 예약현황·타창고매출현황과 동일 방식(2026-08-26).
    // 담당자 개념이 없어져(2026-09-08) 담당자 필터는 빼고 대신 배송(기사)
    // 필터를 추가(사용자 요청) — 옵션 목록은 다른 필터와 마찬가지로 필터
    // 적용 전 rows 기준.
    const filterControlsHtml = reservationFilterControlsHtml({
        idPrefix: "order-sheet", rows,
        search: state.orderSheetSearch, warehouse: state.orderSheetWarehouseFilter, brand: state.orderSheetNoteFilter, brandField: "비고", brandLabel: "구분",
        whField: "배차자",  // 발주장은 창고 자리가 배차자 필터(2026-12-09) — 일반배차·새벽배차·오후배차
    });
    // 배송 필터는 배송 열과 함께 제거(2026-12-08)
    const clients = [...new Set(rows.map(r => r.거래처).filter(Boolean))].sort((a, b) => a.localeCompare(b, "ko"));
    const driverFilterHtml = `
        <select id="order-sheet-client-filter" class="reservations-filter-select">
            <option value="">거래처 전체</option>
            ${clients.map(n => `<option value="${attrEscape(n)}" ${n === state.orderSheetClientFilter ? "selected" : ""}>${n}</option>`).join("")}
        </select>
    `;
    rows = filterReservationRowsByState(rows, state.orderSheetSearch, "", "", "");
    if (state.orderSheetWarehouseFilter) rows = rows.filter(r => r.배차자 === state.orderSheetWarehouseFilter);
    if (state.orderSheetClientFilter) rows = rows.filter(r => r.거래처 === state.orderSheetClientFilter);
    if (state.orderSheetNoteFilter) rows = rows.filter(r => r.비고 === state.orderSheetNoteFilter);
    rows = sortOrderSheetRows(rows);
    const searchHadFocus = document.activeElement?.id === "order-sheet-search";

    // 화면에서 사라진(삭제되거나 필터링된) 행은 선택에서도 같이 빼서 일괄
    // 삭제 버튼 숫자가 실제와 안 맞는 일이 없게(2026-09-09).
    const visibleIds = new Set(rows.map(r => r.id));
    for (const id of [...state.orderSheetSelectedRows]) {
        if (!visibleIds.has(id)) state.orderSheetSelectedRows.delete(id);
    }
    const bulkDeleteHtml = state.orderSheetSelectedRows.size > 0
        ? `<button type="button" class="order-sheet-bulk-delete-btn">선택 삭제 (${state.orderSheetSelectedRows.size})</button>`
        : "";

    const empty = rows.length ? "" : `<p class="reservations-empty">${state.orderSheetDateFilter ? orderDate : "오늘"} 발주 항목이 없습니다.</p>`;
    const rowsHtml = rows.map(r => orderSheetRowHtml(r)).join("");
    listEl.innerHTML = `
        <div class="reservations-filter-bar">${filterControlsHtml}${driverFilterHtml}
            <label for="order-sheet-date-filter">출고일</label>
            <input type="date" id="order-sheet-date-filter" class="reservations-filter-select" value="${orderDate}">
            ${state.orderSheetDateFilter ? `<button type="button" class="reservations-date-filter-clear order-sheet-date-filter-clear" title="오늘로 초기화">✕</button>` : ""}
            ${bulkDeleteHtml}</div>
        <table class="reservations-table order-sheet-table">
            <colgroup>
                <col style="width:2%">  <!--드래그 손잡이-->
                <col style="width:4%">  <!--순서-->
                <col style="width:6%">  <!--구분(비고)-->
                <col style="width:16%"> <!--품목-->
                <col style="width:7%">  <!--브랜드-->
                <col style="width:5%">  <!--등급-->
                <col style="width:5%">  <!--EST-->
                <col style="width:5%">  <!--박스-->
                <col style="width:12%"> <!--BL-->
                <col style="width:6%">  <!--창고-->
                <col style="width:13%"> <!--거래처-->
                <col style="width:6%">  <!--메모-->
                <col style="width:4%">  <!--삭제-->
            </colgroup>
            <thead>
                <tr>
                    <th></th><th>출고증</th><th>구분</th><th>품목</th><th>브랜드</th><th>등급</th><th>EST</th>
                    <th>박스</th><th>BL/매입처</th><th>창고</th><th>거래처</th><th>메모</th><th></th>
                </tr>
            </thead>
            <tbody class="order-sheet-tbody">${rowsHtml}</tbody>
        </table>
        ${empty}
    `;
    if (searchHadFocus) {
        const input = document.getElementById("order-sheet-search");
        if (input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
    }
}


