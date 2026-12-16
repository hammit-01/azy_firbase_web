import { apiLogin } from "./api.js";
import { renderTable } from "./table.js";
import { renderSelectData } from "./panel.js";
import { state } from "./state.js";
import { dom } from "./dom.js";

const STORAGE_KEY = "azy_login_user";

export function getStoredUser() {
    try {
        return JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
    } catch {
        return null;
    }
}

// 관리자는 편집자와 동일하게 모든 기능에 접근 가능(2026-08-13)
export function hasEditorAccess(role) {
    return role === "편집자" || role === "관리자";
}

// 단가표(구 전략단가) 탭 추가/수정/삭제 권한(2026-08-20 관리자만 → 2026-08-26
// 확장) — 관리자 + 매장영업팀/특판팀/영업팀 팀장 + 총괄 + 대표 + 영업팀 주임
// 강석현(개별 예외 요청). role 문자열(권한: 관리자/편집자/사원)만으론 "팀장"
// 여부를 가릴 수 없어 getStoredUser()의 부서/직급을 직접 본다.
const PRICE_EDIT_TEAM_LEAD_DEPTS = new Set(["매장영업팀", "특판팀", "영업팀"]);
const PRICE_EDIT_INDIVIDUAL_NAMES = new Set(["강석현"]);
export function hasPriceEditAccess() {
    const u = getStoredUser();
    if (!u) return false;
    if (u.권한 === "관리자") return true;
    if (u.직급 === "팀장" && PRICE_EDIT_TEAM_LEAD_DEPTS.has(u.부서)) return true;
    if (PRICE_EDIT_INDIVIDUAL_NAMES.has(u.이름)) return true;
    return u.직급 === "총괄" || u.직급 === "대표이사";
}

export function hasAdminAccess(role) {
    return role === "관리자";
}

// 창고이동 탭 열람 권한(2026-09-17 전 직원으로 확대) — 로그인만 하면 누구나
// 탭을 보고 조회할 수 있다. 실제 등록/수정 권한은 hasWarehouseMovesAccess로
// 따로 gating한다.
export function hasWarehouseMovesViewAccess() {
    return !!getStoredUser();
}

// 창고이동 등록/수정 권한(2026-09-04 관리자+id 54 개별 허용 → 2026-09-14
// "배차자" 권한으로 일반화 → 2026-09-17 운영팀 전원 + 제갈준/박성찬 개별
// 허용 추가, 탭 열람 자체는 hasWarehouseMovesViewAccess로 전 직원에 개방됨에
// 따라 실제 등록/수정은 이 함수로 별도 제한) — 관리자 + 배차자 + 운영팀
// 부서원 + 제갈준/박성찬만 가능.
const WAREHOUSE_MOVES_EDIT_DEPTS = new Set(["운영팀"]);
const WAREHOUSE_MOVES_EDIT_NAMES = new Set(["제갈준", "박성찬"]);
export function hasWarehouseMovesAccess() {
    const u = getStoredUser();
    if (!u) return false;
    if (u.권한 === "관리자" || u.권한 === "배차자") return true;
    if (WAREHOUSE_MOVES_EDIT_DEPTS.has(u.부서)) return true;
    return WAREHOUSE_MOVES_EDIT_NAMES.has(u.이름);
}

// 예약현황 전체 조회 개별 예외(2026-09-18 제갈준, 2026-09-28 박성찬 확대) —
// 팀장이 아니어도 전 직원 예약을 볼 수 있게. table.js의 renderReservationsTab
// (실제 필터링)과 이 파일의 탭 라벨 표시가 항상 같이 움직이도록 여기 한 곳에서
// 공유한다.
// 2026-11-02: 직급 팀장/대표이사/총괄도 전 직원 예약 조회(팀장은 같은 부서 → 전체로 확대).
const RESERVATIONS_FULL_ACCESS_NAMES = new Set(["제갈준", "박성찬"]);
const RESERVATIONS_FULL_ACCESS_RANKS = new Set(["팀장", "대표이사", "총괄"]);
export function hasReservationsFullAccess() {
    const u = getStoredUser();
    return RESERVATIONS_FULL_ACCESS_NAMES.has(u?.이름) || RESERVATIONS_FULL_ACCESS_RANKS.has(u?.직급);
}

function closePopover() {
    document.querySelector(".login-btn")?.classList.remove("active");
    document.querySelector(".login-popover")?.classList.remove("open");
}

// 편집자만 업데이트(어제 대비 변경) 가능 — 사원 및 비로그인은 숨김
// (화면 표시만, 서버단 권한 검사는 없음). 추가/수정/예약/전체취소/전체삭제는
// 탭에 따라서도 달라져서(2026-08-19, events.js의 applyTabButtonVisibility와
// 동일 규칙) 아래에서 따로 처리 — 로그인/로그아웃 시에도 그 규칙이 깨지지 않게.
const EDITOR_ONLY_SELECTORS = [".changes-tab-btn"];
// 로그인만 하면 사원도 사용 가능 — 비로그인일 때만 숨김. 되돌리기는 탭 제한도
// 같이 받아서(업데이트 탭에서 숨김, 2026-08-20) 아래에서 따로 처리.
const LOGIN_ONLY_SELECTORS = [".reservations-tab-btn", ".order-sheet-tab-btn"];

// 현재 열려 있는 탭 이름 — events.js를 import하지 않고 DOM만으로 판단
// (순환 참조 방지). .table-container가 안 보이면 그 컨테이너가 곧 현재 탭.
function _currentTabName() {
    if (document.querySelector(".reservations-container")?.style.display === "") return "reservations";
    if (document.querySelector(".sales-container")?.style.display === "") return "sales";
    if (document.querySelector(".moves-container")?.style.display === "") return "moves";
    if (document.querySelector(".price-container")?.style.display === "") return "price";
    if (document.querySelector(".order-sheet-container")?.style.display === "") return "order-sheet";
    if (document.querySelector(".changes-container")?.style.display === "") return "changes";
    if (document.querySelector(".manual-container")?.style.display === "") return "manual";
    if (document.querySelector(".notify-container")?.style.display === "") return "manual"; // 버튼 숨김 규칙은 매뉴얼과 동일
    return "main";
}

export function applyRoleVisibility(role) {
    // 창고이동(2026-09-04, 2026-09-17 탭 열람은 전 직원으로 확대) — 탭
    // 노출은 로그인만 하면 되고, 실제 등록/수정 가능 여부는 별도 함수로 gating.
    const movesEnabled = hasWarehouseMovesViewAccess();
    const movesEditEnabled = hasWarehouseMovesAccess();
    const movesTabBtn = document.querySelector(".moves-tab-btn");
    if (movesTabBtn) movesTabBtn.style.display = movesEnabled ? "" : "none";

    // 크롤링 탭 — 관리자 + 운영팀 전원(2026-09-16 관리자 전용 → 2026-09-17 운영팀 확대)
    const crawlingTabBtn = document.querySelector(".crawling-tab-btn");
    if (crawlingTabBtn) crawlingTabBtn.style.display = (hasAdminAccess(role) || getStoredUser()?.부서 === "운영팀") ? "" : "none";

    const hideEditorOnly = !hasEditorAccess(role);
    EDITOR_ONLY_SELECTORS.forEach(sel => {
        const el = document.querySelector(sel);
        if (el) el.style.display = hideEditorOnly ? "none" : "";
    });

    const hideLoginOnly = !role || role === "로봇";  // 출고로봇(권한 "로봇")은 타창고매출현황 비고만(2026-12-15)
    LOGIN_ONLY_SELECTORS.forEach(sel => {
        const el = document.querySelector(sel);
        if (el) el.style.display = hideLoginOnly ? "none" : "";
    });

    // 추가/수정/예약 — 탭 제한 + 권한 제한을 같이 적용(2026-08-19)
    const tab = _currentTabName();
    const isEditor = hasEditorAccess(role);
    const mainOnly = tab === "main";
    const insertBtn = document.querySelector(".insert-btn");
    const updateBtn = document.querySelector(".update-btn");
    const holdingBtn = document.querySelector(".holding-btn");
    const moveBtn = document.querySelector(".move-btn");
    const clearBtn = document.querySelector(".clear-btn");
    const allDeleteBtn = document.querySelector(".all-delete-btn");
    const rollbackBtn = document.querySelector(".rollback-btn");
    // 전략단가 탭의 "추가"는 관리자만(2026-08-20) — 다른 탭은 기존처럼 편집자도 가능.
    const canAddOnTab = tab === "price" ? hasPriceEditAccess() : isEditor;
    if (insertBtn) insertBtn.style.display = (tab !== "reservations" && tab !== "changes" && tab !== "manual" && canAddOnTab) ? "" : "none";
    if (updateBtn) updateBtn.style.display = (mainOnly && isEditor) ? "" : "none";
    if (holdingBtn) holdingBtn.style.display = (mainOnly && !!role && role !== "로봇") ? "" : "none";
    const shortageBtn = document.querySelector(".shortage-alert-btn");  // 부족 알림(2026-12-16) — 로봇 계정 제외
    if (shortageBtn) shortageBtn.style.display = (mainOnly && !!role && getStoredUser()?.부서 !== "로봇") ? "" : "none";
    if (moveBtn) moveBtn.style.display = (mainOnly && movesEditEnabled) ? "" : "none";
    // 전체취소/전체삭제 — 타창고매출현황/전략단가/예약현황(나의예약)/업데이트에서는
    // 숨김, 재고장 탭에서만 노출(2026-08-20). 전체삭제는 기존처럼 편집자만.
    if (clearBtn) clearBtn.style.display = mainOnly ? "" : "none";
    if (allDeleteBtn) allDeleteBtn.style.display = (mainOnly && isEditor) ? "" : "none";
    const copyWeightLabel = document.querySelector(".copy-weight-label");
    if (copyWeightLabel) copyWeightLabel.style.display = mainOnly ? "" : "none";
    // 되돌리기 — 업데이트 탭에서는 숨김(2026-08-20, 되돌릴 CRUD 자체가 없는 탭).
    if (rollbackBtn) rollbackBtn.style.display = (!!role && tab !== "changes" && tab !== "manual") ? "" : "none";

    // 재고장 검색/필터(상품명·브랜드·창고·상태 + 검색1·검색2) — 전략단가/예약현황/
    // 타창고매출현황 탭은 각자 자체 검색/필터를 따로 쓰므로 이 재고장용 툴바는
    // 숨긴다(2026-08-19 전략단가, 2026-08-20 예약현황·타창고매출현황으로 확장).
    const toolbarRight = document.querySelector(".toolbar-right");
    if (toolbarRight) toolbarRight.style.display = mainOnly ? "" : "none";

    // 예약 현황 탭 라벨 — 편집자는 전체를 담당자별로 보고, 팀장은 같은 부서 예약을
    // 보고(2026-09-14), 그 외는 본인 예약만 보므로 버튼 이름도 그에 맞게(2026-08-06)
    const reservationsBtn = document.querySelector(".reservations-tab-btn");
    if (reservationsBtn) {
        const isTeamLead = getStoredUser()?.직급 === "팀장";
        reservationsBtn.textContent = (hasEditorAccess(role) || isTeamLead || hasReservationsFullAccess()) ? "예약 현황" : "나의 예약";
    }

    // 로봇 계정(부서 "로봇", 2026-12-15) — 맡은 일 탭만. 출고로봇(권한 "로봇")은 타창고매출현황 비고,
    // 일반·새벽·오후배차(권한 "일반")는 재고장 예약 + 나의 예약만.
    // 권한값 대신 계정 이름으로 구분 — 권한 바뀌기 전 로그인이 브라우저에 남아 있어도 맞게(2026-12-16)
    const robot = getStoredUser();
    if (robot?.부서 === "로봇") {
        const keep = robot.이름 === "출고로봇" ? ["main", "sales"] : ["main", "reservations"];
        ["main", "reservations", "sales", "moves", "price", "order-sheet", "changes", "crawling", "manual"]
            .filter(t => !keep.includes(t))
            .forEach(t => { const el = document.querySelector(`.${t}-tab-btn`); if (el) el.style.display = "none"; });
    }
}

function renderLoggedIn(user) {
    document.querySelector(".login-btn-text").textContent = user.이름;
    document.querySelector(".login-form").style.display = "none";
    document.querySelector(".login-profile").style.display = "flex";
    document.querySelector(".login-profile-name").textContent = `${user.이름}님`;
    document.querySelector(".login-profile-role").textContent = user.권한 || "";
    // 알림 종 버튼(2026-11-27) — 로그인하면 표시
    const bell = document.querySelector(".notify-bell-btn");
    if (bell) bell.style.display = "";
}

// 추가/수정/홀딩 중이던 행은 담당자 자동입력 등 로그인 상태에 따라 내용이 달라지므로,
// 로그인/로그아웃 시엔 렌더 캐시로 값 보존하지 말고 "전체 취소"와 동일하게 아예 닫아버린다
function cancelActiveForm() {
    state.selectedItems.clear();
    state.crudData = null;
    dom.container?.classList.remove("active");
    if (dom.sideBox) dom.sideBox.innerHTML = "";
    renderTable();
    renderSelectData();
}

function renderLoggedOut() {
    document.querySelector(".login-btn-text").textContent = "로그인";
    document.querySelector(".login-form").style.display = "";
    document.querySelector(".login-profile").style.display = "none";
}

export function initLogin() {
    const stored = getStoredUser();
    if (stored) renderLoggedIn(stored);
    // 로그인 전엔 시작화면(로그인 카드)만(2026-12-04, CSS body.logged-out)
    document.body.classList.toggle("logged-out", !stored);
    applyRoleVisibility(stored?.권한);

    document.querySelector(".login-btn")?.addEventListener("click", (e) => {
        e.stopPropagation();
        document.querySelector(".login-btn")?.classList.toggle("active");
        document.querySelector(".login-popover")?.classList.toggle("open");
    });

    document.addEventListener("click", (e) => {
        if (e.target.closest(".login-btn, .login-popover")) return;
        closePopover();
    });

    const idInput  = document.getElementById("loginIdInput");
    const pwInput  = document.getElementById("loginPwInput");
    const errorEl  = document.querySelector(".login-error");

    async function submitLogin() {
        const id = idInput.value.trim();
        const pw = pwInput.value.trim();
        errorEl.textContent = "";

        if (!id || !pw) {
            errorEl.textContent = "아이디와 비밀번호를 입력해주세요.";
            return;
        }

        const user = await apiLogin(id, pw);
        if (!user) {
            errorEl.textContent = "아이디 또는 비밀번호가 올바르지 않습니다.";
            return;
        }

        localStorage.setItem(STORAGE_KEY, JSON.stringify(user));
        document.body.classList.remove("logged-out");
        idInput.value = "";
        pwInput.value = "";
        renderLoggedIn(user);
        applyRoleVisibility(user.권한);
        cancelActiveForm();
        closePopover();
    }

    document.querySelector(".login-submit-btn")?.addEventListener("click", submitLogin);
    pwInput?.addEventListener("keydown", (e) => {
        if (e.key === "Enter") submitLogin();
    });

    document.querySelector(".logout-btn")?.addEventListener("click", () => {
        localStorage.removeItem(STORAGE_KEY);
        location.reload();
    });
}
