// 크리스마스 이스터에그(2026-12-02, 12-04 추가) — 검색창에 아래 단어를 "그 단어만" 입력하면 효과.
// 테마 끝나면 warehouse_main.html의 <script> 한 줄만 지우면 됨.
let busy = false;

// 효과 하나 실행 — 만든 요소들은 ms 뒤 한꺼번에 정리
function run(ms, build) {
    if (busy) return;
    busy = true;
    const els = [];
    const add = (cls, text, style = {}) => {
        const el = document.createElement("div");
        el.className = cls;
        el.textContent = text;
        Object.assign(el.style, style);
        document.body.appendChild(el);
        els.push(el);
        return el;
    };
    const timers = build(add) || [];
    setTimeout(() => {
        timers.forEach(clearInterval);
        els.forEach((el) => el.remove());
        busy = false;
    }, ms);
}

const rand = (a, b) => a + Math.random() * (b - a);

// 산타 — 썰매가 가로지르며 선물 떨어뜨림
function santa() {
    run(5000, (add) => {
        const sled = add("xmas-sled", "🦌🦌🛷🎅");
        add("xmas-msg", "🎄 Merry Christmas! 🎁");
        const drops = ["🎁", "⭐", "🍬", "❄️", "🧦", "🍪"];
        return [setInterval(() => {
            const r = sled.getBoundingClientRect();
            add("xmas-drop", drops[Math.floor(Math.random() * drops.length)],
                { left: (r.left + r.width * 0.6) + "px", top: (r.bottom - 10) + "px" });
        }, 180)];
    });
}

// 크리스마스 — 가운데 큰 트리 + 주변에 반짝이는 별
function tree() {
    run(4500, (add) => {
        add("xmas-tree", "🎄");
        add("xmas-msg", "🎅 Merry Christmas & Happy New Year 🎉");
        return [setInterval(() => {
            add("xmas-twinkle", Math.random() < 0.5 ? "✨" : "⭐",
                { left: rand(30, 70) + "vw", top: rand(15, 65) + "vh" });
        }, 120)];
    });
}

// 루돌프 — 빨간 코 루돌프가 뛰어감
function rudolph() {
    run(4500, (add) => {
        const r = add("xmas-rudolph", "🦌");
        const nose = document.createElement("span");
        nose.className = "xmas-nose";
        r.appendChild(nose);
        add("xmas-msg", "🔴 루돌프 사슴코는 매우 반짝이는 코~");
    });
}

// 눈 — 눈보라
function snow() {
    run(5000, (add) => {
        add("xmas-msg", "❄️ 펑펑 ❄️");
        return [setInterval(() => {
            for (let i = 0; i < 4; i++) {
                add("xmas-flake", Math.random() < 0.7 ? "❄️" : "•", {
                    left: rand(0, 100) + "vw",
                    fontSize: rand(14, 34) + "px",
                    animationDuration: rand(2.5, 4.5) + "s",
                });
            }
        }, 90)];
    });
}

const TRIGGERS = {
    "산타": santa, "santa": santa,
    "크리스마스": tree, "메리크리스마스": tree, "christmas": tree,
    "루돌프": rudolph, "rudolph": rudolph,
    "눈": snow, "snow": snow,
};

document.getElementById("searchInput")?.addEventListener("input", (e) => {
    const v = e.target.value.replace(/\s/g, "").toLowerCase();
    TRIGGERS[v]?.();
});
