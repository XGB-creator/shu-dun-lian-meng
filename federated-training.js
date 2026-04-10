// ============================================
// federated-training.js: 联邦训练实况页（WebSocket + 大屏 UI）
// ============================================

let mapChart, rankChart, historyChart, trainingChart, resourceChart, riskPieChart;

let monitoredNodes = [
    {name: "广州 广州大学", coords: [113.26, 23.13], value: 0, isCritical: false},
    {name: "北京 中国科学院大学", coords: [116.40, 39.90], value: 0, isCritical: false},
    {name: "武汉 华中科技大学", coords: [114.30, 30.60], value: 0, isCritical: false},
    {name: "西安 西安电子科技大学", coords: [108.93, 34.27], value: 0, isCritical: false}
];

let globalRound = 0, globalIntercept = 0, globalAcc = 0, globalLoss = 0;
let trainingData = [], currentLoad = 0;
/** 仪表盘副标题：与 train.py 的 load_label 一致（CPU 利用率 / GPU 利用率 等） */
let federatedLoadGaugeName = '系统负载';
/** 历史攻击趋势：横轴为轮次标签，纵轴为累计已拦截数（与后端 intercepted 一致） */
let historyAllX = [], historyAllY = [], historyDisplayRange = 100;
let ws = null, wsConnectAttempts = 0;
/** 先打开页面后启动网关时，需足够多次重试；约 40×3s≈2 分钟窗口 */
const MAX_RECONNECT_ATTEMPTS = 40, RECONNECT_DELAY = 3000;

/** 默认网关端口（与 backend/server.js 一致） */
const GATEWAY_PORT = 8081;

/** sessionStorage：从虚拟中心跳转或 ?fedGateway= 写入，便于本地文件 / 跨端口页固定连 8081 */
const FED_GATEWAY_SESSION_KEY = 'shu_dun_fed_gateway_endpoint';

/** 节点风险评分（0～1）展示精度，与 train.py 推送的小数位一致，避免长期显示为 0.50 */
const RISK_SCORE_DECIMALS = 6;

function clampRiskScore01(x) {
    const v = Number(x);
    if (Number.isNaN(v)) return 0;
    return parseFloat(Math.max(0, Math.min(1, v)).toFixed(RISK_SCORE_DECIMALS));
}

/**
 * 解析 host:port；无端口时默认 GATEWAY_PORT。
 */
function parseFedGatewayString(str) {
    const s = String(str || '').trim();
    if (!s) return null;
    const idx = s.lastIndexOf(':');
    if (idx <= 0) {
        return { host: s, port: GATEWAY_PORT };
    }
    const hostPart = s.slice(0, idx).trim();
    const portPart = s.slice(idx + 1).trim();
    const port = parseInt(portPart, 10);
    if (!hostPart || !Number.isFinite(port) || port <= 0) return null;
    return { host: hostPart, port };
}

let _fedGatewayCache = null;

/**
 * 联邦网关 HTTP/WS 地址（与页面所在端口无关时可指向本机 8081）。
 * 优先级：URL ?fedGateway= / ?gateway= → sessionStorage → 当前页由网关托管（端口=8081）→ 默认 127.0.0.1:8081（含 file://）。
 */
function getFedGateway() {
    if (_fedGatewayCache) return _fedGatewayCache;

    try {
        const usp = new URLSearchParams(window.location.search);
        const q = usp.get('fedGateway') || usp.get('gateway');
        if (q) {
            const p = parseFedGatewayString(q);
            if (p) {
                try {
                    sessionStorage.setItem(FED_GATEWAY_SESSION_KEY, JSON.stringify(p));
                } catch (e) {}
                _fedGatewayCache = p;
                return p;
            }
        }
    } catch (e) {}

    try {
        const raw = sessionStorage.getItem(FED_GATEWAY_SESSION_KEY);
        if (raw) {
            const o = JSON.parse(raw);
            if (o && o.host && Number.isFinite(Number(o.port))) {
                _fedGatewayCache = { host: String(o.host), port: Number(o.port) };
                return _fedGatewayCache;
            }
        }
    } catch (e) {}

    try {
        const p = window.location.protocol;
        if (p === 'http:' || p === 'https:') {
            const port = window.location.port || (p === 'https:' ? '443' : '80');
            if (String(port) === String(GATEWAY_PORT)) {
                const host = window.location.hostname || '127.0.0.1';
                _fedGatewayCache = { host, port: GATEWAY_PORT };
                return _fedGatewayCache;
            }
        }
    } catch (e) {}

    _fedGatewayCache = { host: '127.0.0.1', port: GATEWAY_PORT };
    return _fedGatewayCache;
}

function getGatewayApiHost() {
    return getFedGateway().host;
}

/** WebSocket 始终指向解析后的联邦网关 */
function getTrainingWebSocketUrl() {
    const g = getFedGateway();
    return `ws://${g.host}:${g.port}/api/training-stream`;
}

/**
 * 网关 HTTP 根地址。若当前页即由网关在 8081 提供，则同源；否则（file://、Live Server、其它端口）指向解析后的网关。
 */
function getGatewayHttpBase() {
    const g = getFedGateway();
    try {
        const p = window.location.protocol;
        if (p === 'http:' || p === 'https:') {
            const port = window.location.port || (p === 'https:' ? '443' : '80');
            if (
                String(port) === String(GATEWAY_PORT) &&
                (window.location.hostname || '') === g.host
            ) {
                return window.location.origin;
            }
        }
    } catch (e) {}
    return `http://${g.host}:${g.port}`;
}

/** 顶栏 risk 临界值：仅点击「确定」后写入网关；train.py 下一轮 aggregate() 读取生效 */
function initFedRiskThresholdUI() {
    const range = document.getElementById('fedRiskThresholdRange');
    const num = document.getElementById('fedRiskThresholdInput');
    const btn = document.getElementById('fedRiskThresholdConfirm');
    if (!range || !num) return;

    function syncRangeToNum() {
        const v = parseFloat(range.value);
        if (!Number.isNaN(v)) num.value = String(v);
    }

    function clampNum01() {
        let v = parseFloat(num.value);
        if (Number.isNaN(v)) return;
        v = Math.max(0, Math.min(1, v));
        num.value = String(v);
        range.value = String(v);
    }

    async function loadThreshold() {
        try {
            const r = await fetch(`${getGatewayHttpBase()}/api/fed-risk-threshold`);
            const j = await r.json();
            if (!r.ok || !j.ok || typeof j.value !== 'number') return;
            const v = Math.max(0, Math.min(1, j.value));
            num.value = String(v);
            range.value = String(v);
        } catch (e) {}
    }

    async function saveThreshold() {
        clampNum01();
        let v = parseFloat(num.value);
        if (Number.isNaN(v)) return;
        v = Math.max(0, Math.min(1, v));
        try {
            const r = await fetch(`${getGatewayHttpBase()}/api/fed-risk-threshold`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ value: v })
            });
            const j = await r.json().catch(() => ({}));
            if (r.ok && j.ok) {
                pushExternalLog({ level: 'success', text: `[系统] risk 阈值已设为 ${j.value}，将在下一轮聚合时生效` });
                if (typeof window.closeSystemParamsModal === 'function') window.closeSystemParamsModal();
            } else {
                pushExternalLog({ level: 'warn', text: `risk 阈值写入失败: ${(j && j.error) ? j.error : (r.status + ' ' + r.statusText)}` });
            }
        } catch (e) {
            pushExternalLog({ level: 'warn', text: 'risk 阈值写入失败（请确认后端网关已在 ' + GATEWAY_PORT + ' 端口运行）' });
        }
    }

    range.addEventListener('input', () => { syncRangeToNum(); });
    num.addEventListener('change', () => { clampNum01(); });
    if (btn) btn.addEventListener('click', () => { saveThreshold(); });
    loadThreshold();
    window.refreshFedRiskThresholdInputs = loadThreshold;
}

function initSystemParamsModal() {
    const modal = document.getElementById('systemParamsModal');
    const openBtn = document.getElementById('btnOpenSystemParams');
    const closeBtn = document.getElementById('btnCloseSystemParams');
    if (!modal || !openBtn) return;

    function openModal() {
        modal.style.display = 'flex';
        modal.setAttribute('aria-hidden', 'false');
        if (typeof window.refreshFedRiskThresholdInputs === 'function') {
            window.refreshFedRiskThresholdInputs();
        }
    }

    function closeModal() {
        modal.style.display = 'none';
        modal.setAttribute('aria-hidden', 'true');
    }

    window.closeSystemParamsModal = closeModal;

    openBtn.addEventListener('click', openModal);
    if (closeBtn) closeBtn.addEventListener('click', closeModal);
    modal.addEventListener('click', (e) => {
        if (e.target === modal) closeModal();
    });
}

// ============================================
// 投毒追溯：网关只追加 SHA-256 哈希链（data/fed_audit_trace.jsonl），可审计不可伪造整条链
// ============================================
const REAL_TRACE_CHAIN_KEY = 'real_fed_trace_chain';
const REAL_TRACE_SEEN_KEY = 'real_fed_trace_seen';

function safeJsonParse(s, fallback) {
    try { return JSON.parse(s); } catch (e) { return fallback; }
}

async function appendTraceBlockFromPoisonEvent(evt) {
    const nodes = Array.isArray(evt.fromNodes) ? evt.fromNodes : (evt.fromNode ? [evt.fromNode] : []);
    const nodeLabel = nodes.length ? nodes.join('、') : '未知节点';
    const ratio = evt.poisonRatio || 0;
    const dataset = evt.dataset || 'data';
    const actor = evt.fromUser || 'unknown';
    const ts = evt.ts || Date.now();

    const payload = { actor, nodeLabel, nodes, ratio, dataset, ts };
    try {
        const r = await fetch(`${getGatewayHttpBase()}/api/audit-trace/append`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        if (r.ok) window.renderTraceChain && window.renderTraceChain();
    } catch (e) {}
}

window.renderTraceChain = async function renderTraceChain() {
    const el = document.getElementById('traceChain');
    if (!el) return;
    let chain = [];
    try {
        const r = await fetch(`${getGatewayHttpBase()}/api/audit-trace`);
        if (r.ok) {
            const j = await r.json();
            if (j.ok && Array.isArray(j.blocks)) chain = j.blocks;
        }
    } catch (e) {}
    // 网络抖动时使用本地缓存，保证“记忆性”
    if (chain.length) {
        try { localStorage.setItem(REAL_TRACE_CHAIN_KEY, JSON.stringify(chain)); } catch (e) {}
    } else {
        chain = safeJsonParse(localStorage.getItem(REAL_TRACE_CHAIN_KEY), []);
    }
    if (!chain.length) {
        el.innerHTML = '<div style="color:#666; font-size:12px;">暂无投毒追溯记录。审计链由网关写入 <code style="color:#94a3b8;">data/fed_audit_trace.jsonl</code>（SHA-256 只追加），可请求 <code style="color:#94a3b8;">/api/audit-trace/verify</code> 校验。</div>';
        return;
    }
    const shownCount = chain.length;
    const interceptedText = Number.isFinite(globalIntercept) ? String(globalIntercept) : '-';
    const rows = chain.slice().reverse().map(b => {
        const t = fmtTime(b.ts).replace('[', '').replace(']', '');
        const nodesTxt = (b.nodes && b.nodes.length) ? b.nodes.join('、') : '未知节点';
        const h = (b.hash || '');
        const shortHash = h.length >= 12 ? h.slice(0, 12) : h;
        const p = (b.prevHash || '');
        const shortPrev = p === 'GENESIS' ? 'GENESIS' : (p.length >= 12 ? p.slice(0, 12) : p);
        const actorRaw = (b.actor || 'unknown');
        const displayNo = Number.isFinite(b.height) ? (b.height + 1) : '?';
        return `
            <div style="padding:8px 0; border-bottom:1px solid rgba(255,255,255,0.06);">
                <div style="display:flex; justify-content:space-between; gap:10px;">
                    <div style="color:#ff7875; font-weight:700;">#${displayNo} 投毒溯源</div>
                    <div style="color:#64748b;">${t}</div>
                </div>
                <div style="margin-top:4px; color:#bbb;">
                    actor=<span style="color:#52c41a;">${actorRaw}</span>
                    &nbsp;|&nbsp; nodes=<span style="color:#00e5ff;">${nodesTxt}</span>
                    &nbsp;|&nbsp; ratio=<span style="color:#ff7875;">${b.ratio}%</span>
                    &nbsp;|&nbsp; type=<span style="color:#ffd666;">${b.dataset}</span>
                </div>
                <div style="margin-top:4px; color:#64748b; font-size:11px; font-family:Consolas,monospace;">
                    prev=${shortPrev}… &nbsp;→&nbsp; sha256=${shortHash}…
                </div>
            </div>
        `;
    }).join('');
    const summary = `
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px; color:#94a3b8; font-size:12px;">
            <span>追溯记录：<b style="color:#00e5ff;">${shownCount}</b></span>
            <span>已拦截中毒梯度：<b style="color:#ffd666;">${interceptedText}</b></span>
        </div>
    `;
    el.innerHTML = summary + rows;
};

window.clearTraceChain = async function clearTraceChain() {
    try {
        await fetch(`${getGatewayHttpBase()}/api/audit-trace/clear`, { method: 'POST' });
    } catch (e) {}
    try { localStorage.removeItem(REAL_TRACE_CHAIN_KEY); } catch (e) {}
    try { localStorage.removeItem(REAL_TRACE_SEEN_KEY); } catch (e) {}
    window.renderTraceChain && window.renderTraceChain();
};

/** 展示“最近 N 轮”的数量（用于历史攻击趋势） */
function syncHistoryRangeUI(value) {
    const selectEl = document.getElementById('history-range');
    const sliderEl = document.getElementById('history-range-slider');
    const labelEl = document.getElementById('history-range-label');
    if (selectEl) selectEl.value = String(value);
    if (sliderEl) sliderEl.value = String(value);
    if (labelEl) labelEl.textContent = String(value);
}

function clampHistoryDisplayRange(n) {
    const v = parseInt(n, 10);
    if (Number.isNaN(v)) return 100;
    return Math.max(10, Math.min(10000, v));
}

window.updateHistoryRange = function updateHistoryRange(value) {
    historyDisplayRange = clampHistoryDisplayRange(value);
    syncHistoryRangeUI(historyDisplayRange);
    if (historyChart) updateHistoryChartIncremental();
};

function getHistorySlice() {
    return {
        x: historyAllX.slice(-historyDisplayRange),
        y: historyAllY.slice(-historyDisplayRange)
    };
}

const X_AXIS_TICK_COUNT = 12;
function makeFixedTickLabelFormatter(labels, tickCount = X_AXIS_TICK_COUNT) {
    const n = Array.isArray(labels) ? labels.length : 0;
    if (n <= 0) return () => '';
    if (n <= tickCount) return (value) => value;
    const shown = new Set();
    const step = (n - 1) / (tickCount - 1);
    for (let i = 0; i < tickCount; i++) {
        shown.add(Math.round(i * step));
    }
    shown.add(0);
    shown.add(n - 1);
    return (value, index) => (shown.has(index) ? value : '');
}

function updateNodeStatusStats(nodesData) {
    const onlineEl = document.getElementById('onlineNodeCount');
    const malEl = document.getElementById('maliciousCount');
    const online = nodesData.length;
    const malicious = nodesData.filter(n => n.critical).length;
    if (onlineEl) onlineEl.textContent = String(online);
    if (malEl) malEl.textContent = String(malicious);
    const ob = document.getElementById('onlineBarFill');
    const mb = document.getElementById('maliciousBarFill');
    if (ob) ob.style.width = online > 0 ? '100%' : '8%';
    if (mb) mb.style.width = online > 0 ? `${Math.min(100, (malicious / online) * 100)}%` : '0%';
}

// ============================================
// 数据持久化管理
// ============================================
/** 与 Python 进程 run_id 对应，存在 localStorage；刷新页面仍保留，用于判断引擎是否重启 */
const FED_RUN_ID_STORAGE_KEY = 'fed_engine_run_id';
/** 与 run_id 绑定的曲线/历史快照（关闭浏览器后再打开同一训练会话时可恢复图表） */
const FED_PERSISTENT_SNAPSHOT_KEY = 'fed_persistent_training_snapshot';

function loadPersistedTrainingSnapshot() {
    try {
        const rid = localStorage.getItem(FED_RUN_ID_STORAGE_KEY);
        if (!rid) return;
        const raw = localStorage.getItem(FED_PERSISTENT_SNAPSHOT_KEY);
        if (!raw) return;
        const snap = JSON.parse(raw);
        if (snap.runId !== rid) return;
        if (Array.isArray(snap.trainingData)) trainingData = snap.trainingData;
        if (Array.isArray(snap.historyAllX)) historyAllX = snap.historyAllX;
        if (Array.isArray(snap.historyAllY)) historyAllY = snap.historyAllY;
        if (typeof snap.globalRound === 'number') globalRound = snap.globalRound;
        if (typeof snap.globalIntercept === 'number') globalIntercept = snap.globalIntercept;
        if (typeof snap.globalAcc === 'number') globalAcc = snap.globalAcc;
        if (typeof snap.globalLoss === 'number') globalLoss = snap.globalLoss;
        const roundEl = document.getElementById('val-round');
        if (roundEl && globalRound) roundEl.innerText = '#' + globalRound.toLocaleString();
        const accEl = document.getElementById('val-acc');
        if (accEl && snap.globalAcc !== undefined) accEl.innerHTML = globalAcc + '<small>%</small>';
        const interceptEl = document.getElementById('val-intercept');
        if (interceptEl) interceptEl.innerText = String(globalIntercept);
    } catch (e) {
        console.warn('[恢复] 训练快照加载失败', e);
    }
}

function persistTrainingSnapshot() {
    try {
        const rid = localStorage.getItem(FED_RUN_ID_STORAGE_KEY);
        if (!rid) return;
        const snap = {
            runId: rid,
            trainingData,
            historyAllX,
            historyAllY,
            globalRound,
            globalIntercept,
            globalAcc,
            globalLoss
        };
        localStorage.setItem(FED_PERSISTENT_SNAPSHOT_KEY, JSON.stringify(snap));
    } catch (e) {}
}

/** URL 加 ?demo=1 才在断线 5s 后启用模拟数据（默认关闭，避免引擎失败时仍自动「有数据」） */
const ENABLE_DEMO_TEST_MODE = /(?:^|[?&])demo=1(?:&|$)/.test(typeof location !== 'undefined' ? location.search : '');

const StorageManager = {
    TRAINING_DATA_KEY: 'federated_training_data',
    MAX_RECORDS: 200,
    
    saveTrainingData(data) {
        try {
            let stored = JSON.parse(sessionStorage.getItem(this.TRAINING_DATA_KEY) || '[]');
            stored.push({
                round: data.round,
                accuracy: data.accuracy,
                loss: data.loss,
                intercepted: data.intercepted,
                load: data.load,
                timestamp: Date.now()
            });
            if (stored.length > this.MAX_RECORDS) {
                stored = stored.slice(-this.MAX_RECORDS);
            }
            sessionStorage.setItem(this.TRAINING_DATA_KEY, JSON.stringify(stored));
        } catch (e) {
            console.warn('[存储] 保存失败:', e);
        }
    },
    
    loadTrainingData() {
        try {
            let raw = sessionStorage.getItem(this.TRAINING_DATA_KEY);
            if (!raw) raw = localStorage.getItem(this.TRAINING_DATA_KEY);
            return JSON.parse(raw || '[]');
        } catch (e) {
            console.warn('[存储] 加载失败:', e);
            return [];
        }
    },
    
    clearTrainingData() {
        sessionStorage.removeItem(this.TRAINING_DATA_KEY);
        localStorage.removeItem(this.TRAINING_DATA_KEY);
    }
};

function updateWSStatus(connected, message) {
    const indicator = document.getElementById('wsStatusIndicator');
    if (!indicator) return;
    const dot = indicator.querySelector('.ws-status-dot');
    const text = indicator.querySelector('.ws-status-text');
    if (connected) {
        indicator.classList.remove('disconnected');
        indicator.classList.add('connected');
        dot.classList.remove('disconnected');
        dot.classList.add('connected');
        text.textContent = message || '真实模型训练中...';
    } else {
        indicator.classList.remove('connected');
        indicator.classList.add('disconnected');
        dot.classList.remove('connected');
        dot.classList.add('disconnected');
        text.textContent = message || '引擎未连接';
    }
}

function connectWebSocket() {
    if (wsConnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
        console.warn('WebSocket 连接失败次数过多，停止重连');
        updateWSStatus(false, '连接失败');
        resetDashboardDisconnected();
        return;
    }
    try {
        ws = new WebSocket(getTrainingWebSocketUrl());
        ws.onopen = function() {
            console.log('WebSocket 连接成功');
            wsConnectAttempts = 0;
            updateWSStatus(true, '真实模型训练中...');
            pushExternalLog({level: 'success', text: 'WebSocket 连接已建立，开始接收真实训练数据'});
        };
        ws.onmessage = function(event) {
            try {
                const data = JSON.parse(event.data);
                handleTrainingData(data);
            } catch (e) {
                console.error('解析 WebSocket 数据失败:', e);
            }
        };
        ws.onerror = function(error) {
            console.error('WebSocket 错误:', error);
            updateWSStatus(false, '连接错误');
            pushExternalLog({level: 'warn', text: 'WebSocket 连接出错，尝试重新连接...'});
        };
        ws.onclose = function() {
            console.log('WebSocket 连接已关闭');
            updateWSStatus(false, '连接已断开');
            resetDashboardDisconnected();
            ws = null;
            wsConnectAttempts++;
            if (wsConnectAttempts < MAX_RECONNECT_ATTEMPTS) {
                setTimeout(connectWebSocket, RECONNECT_DELAY);
                pushExternalLog({level: 'warn', text: `尝试重新连接 (${wsConnectAttempts}/${MAX_RECONNECT_ATTEMPTS})...`});
            } else {
                pushExternalLog({level: 'danger', text: '已达到最大重连次数。请先运行 启动脚本/start.bat 或 node 启动脚本/run-all.js，再刷新本页，或切换回此标签页将自动再试'});
            }
        };
    } catch (e) {
        console.error('创建 WebSocket 连接失败:', e);
        updateWSStatus(false, '连接失败');
        resetDashboardDisconnected();
        wsConnectAttempts++;
        if (wsConnectAttempts < MAX_RECONNECT_ATTEMPTS) {
            setTimeout(connectWebSocket, RECONNECT_DELAY);
        }
    }
}

function handleTrainingData(data) {
    if (data.reset === true) {
        applyDashboardResetUI();
    }
    if (data.run_id !== undefined) {
        const prev = localStorage.getItem(FED_RUN_ID_STORAGE_KEY);
        if (prev !== data.run_id) {
            clearTrainingSessionState();
        }
        localStorage.setItem(FED_RUN_ID_STORAGE_KEY, data.run_id);
    }
    if (data.round !== undefined) {
        globalRound = data.round;
        const roundEl = document.getElementById('val-round');
        if (roundEl) { roundEl.innerText = '#' + globalRound.toLocaleString(); pulseValue(roundEl); }
    }
    if (data.accuracy !== undefined) {
        globalAcc = parseFloat(data.accuracy.toFixed(2));
        const accEl = document.getElementById('val-acc');
        if (accEl) { accEl.innerHTML = globalAcc + '<small>%</small>'; pulseValue(accEl); }
    }
    if (data.loss !== undefined) { globalLoss = parseFloat(data.loss.toFixed(4)); }
    if (data.intercepted !== undefined) {
        globalIntercept = data.intercepted;
        const interceptEl = document.getElementById('val-intercept');
        if (interceptEl) { interceptEl.innerText = globalIntercept.toLocaleString(); pulseValue(interceptEl); }
    }
    if (data.round !== undefined) {
        trainingData.push({round: data.round, accuracy: globalAcc, loss: globalLoss, intercepted: globalIntercept});
        if (trainingData.length > 100) trainingData.shift();
        updateTrainingChartIncremental();
        StorageManager.saveTrainingData(data);
        persistTrainingSnapshot();
    }
    if (data.round !== undefined && data.intercepted !== undefined) {
        historyAllX.push('R' + data.round);
        historyAllY.push(data.intercepted);
        // 绑定上限，避免长时间运行导致内存不断增长
        const MAX_HISTORY_KEEP = 20000;
        if (historyAllX.length > MAX_HISTORY_KEEP) {
            historyAllX = historyAllX.slice(-MAX_HISTORY_KEEP);
            historyAllY = historyAllY.slice(-MAX_HISTORY_KEEP);
        }
        if (historyChart) updateHistoryChartIncremental();
    }
    if (data.nodes && Array.isArray(data.nodes)) {
        updateNodeStatusStats(data.nodes);
        updateNodeStatus(data.nodes);
        for (const nodeData of data.nodes) {
            if (nodeData.critical) {
                appendTraceBlockFromPoisonEvent({
                    fromUser: 'system',
                    fromNodes: [nodeData.name],
                    poisonRatio: Math.round(nodeData.risk * 100),
                    dataset: nodeData.attack_type || 'unknown',
                    ts: Date.now(),
                    poisoned: true
                });
            }
        }
        window.renderTraceChain && window.renderTraceChain();
    }
    if (data.attack_type_counts) {
        updateRiskPieChart(data.attack_type_counts);
    }
    if (data.load_label !== undefined && data.load_label !== '') {
        federatedLoadGaugeName = data.load_label;
    }
    if (data.load !== undefined) { currentLoad = parseFloat(data.load.toFixed(1)); updateResourceChartIncremental(); }
    if (data.message) pushExternalLog({level: data.level || 'info', text: data.message});
}

/** 饼图中心：数字为三种攻击「注入次数」之和，与联邦轮次不是同一概念（每轮可有 0～2 次注入） */
function riskPieCenterTitle(total) {
    return {
        text: String(total),
        subtext: '累计注入次数',
        left: 'center',
        top: 'center',
        textStyle: { color: '#fff', fontSize: 14, fontWeight: 'bold', fontFamily: 'Consolas' },
        subtextStyle: { color: '#94a3b8', fontSize: 9 }
    };
}

function updateRiskPieChart(attackCounts) {
    if (!riskPieChart) return;
    const labelFlipping = attackCounts.label_flipping || 0;
    const gradientPoisoning = attackCounts.gradient_poisoning || 0;
    const backdoor = attackCounts.backdoor || 0;
    const total = labelFlipping + gradientPoisoning + backdoor;
    
    let pieData = [
        { value: labelFlipping, name: '标签翻转', itemStyle: { color: '#ff4d4f' } },
        { value: gradientPoisoning, name: '梯度投毒', itemStyle: { color: '#a855f7' } },
        { value: backdoor, name: '后门攻击', itemStyle: { color: '#ffd666' } }
    ];
    
    riskPieChart.setOption({
        title: [
            {
                text: '捕获攻击类型',
                left: 'center',
                top: '5%',
                textStyle: { color: '#00e5ff', fontSize: 12, fontWeight: 'normal' }
            },
            riskPieCenterTitle(total)
        ],
        legend: {
            orient: 'horizontal',
            bottom: 2,
            left: 'center',
            icon: 'circle',
            itemWidth: 8,
            itemHeight: 8,
            itemGap: 8,
            data: ['标签翻转', '梯度投毒', '后门攻击'],
            textStyle: { color: '#e8e8e8', fontSize: 10 }
        },
        series: [{
            name: '攻击分布',
            type: 'pie',
            radius: ['40%', '58%'],
            center: ['50%', '50%'],
            itemStyle: { borderRadius: 5, borderColor: '#051222', borderWidth: 3 },
            label: { show: false },
            labelLine: { show: false },
            emphasis: {
                label: { show: true, formatter: '{b}\n{c}', fontSize: 11, color: '#fff' }
            },
            data: pieData
        }]
    });
}

function updateNodeStatus(nodesData) {
    for (const nodeData of nodesData) {
        const node = monitoredNodes.find(n => n.name === nodeData.name);
        if (node) {
            node.value = clampRiskScore01(nodeData.risk);
            node.isCritical = nodeData.critical || false;
        }
    }
    updateMapChartIncremental();
    updateRankChartIncremental();
}

function fmtTime(ts) {
    const d = new Date(ts);
    const h = String(d.getHours()).padStart(2, '0');
    const m = String(d.getMinutes()).padStart(2, '0');
    const s = String(d.getSeconds()).padStart(2, '0');
    return `[${h}:${m}:${s}]`;
}

function pulseValue(el) {
    try {
        if (!el) return;
        el.classList.remove('value-update');
        void el.offsetWidth;
        el.classList.add('value-update');
    } catch (e) {}
}

function pushExternalLog({ level, text, ts }) {
    const logBox = document.getElementById("log");
    if (!logBox) return;
    if (!document.getElementById("log-title")) {
        const titleDiv = document.createElement("div");
        titleDiv.id = "log-title";
        titleDiv.style.cssText = "display:flex;align-items:center;margin-bottom:15px;padding-left:5px;";
        titleDiv.innerHTML = `<div style="width:4px;height:18px;background:#00e5ff;margin-right:10px;box-shadow:0 0 8px #00e5ff;"></div><span style="color:#00e5ff;font-size:16px;font-weight:bold;letter-spacing:1px;">实时梯度检测流水</span>`;
        logBox.appendChild(titleDiv);
        const container = document.createElement("div");
        container.id = "log-container";
        container.style.cssText = "height:100%;overflow-y:auto;";
        logBox.appendChild(container);
    }
    const logContainer = document.getElementById("log-container");
    const timeStr = fmtTime(ts || Date.now());
    let dotColor, textColor;
    if (level === 'danger') { dotColor = '#ff4d4f'; textColor = '#ff4d4f'; }
    else if (level === 'warn') { dotColor = '#ffd666'; textColor = '#ffd666'; }
    else if (level === 'success') { dotColor = '#52c41a'; textColor = '#52c41a'; }
    else { dotColor = '#00e5ff'; textColor = '#888'; }
    const div = document.createElement("div");
    div.style.cssText = "display:flex;align-items:center;margin-bottom:10px;font-size:13px;font-family:'Consolas',monospace;opacity:0;transition:opacity 0.5s ease;";
    div.innerHTML = `<div style="width:6px;height:6px;border-radius:50%;background:${dotColor};box-shadow:0 0 6px ${dotColor};margin-right:12px;flex-shrink:0;"></div><span style="color:#00e5ff;margin-right:12px;font-weight:bold;">${timeStr}</span><span style="color:${textColor};font-weight:bold;">${text}</span>`;
    logContainer.prepend(div);
    setTimeout(() => { div.style.opacity = "1"; }, 10);
    if (logContainer.children.length > 22) logContainer.removeChild(logContainer.lastChild);
}

function getGradient(color1, color2) { 
    return new echarts.graphic.LinearGradient(0, 0, 0, 1, [{offset: 0, color: color1}, {offset: 1, color: color2}]); 
}

function initMapChart() {
    const safePoints = monitoredNodes.filter(n => !n.isCritical).map(n => ({name: n.name, value: [...n.coords, n.value * 100]}));
    const riskPoints = monitoredNodes.filter(n => n.isCritical).map(n => ({name: n.name, value: [...n.coords, n.value * 100]}));
    const labelGlass = {backgroundColor: 'rgba(0,0,0,0.55)', borderColor: 'rgba(0,229,255,0.22)', borderWidth: 1, borderRadius: 6, padding: [3, 7], shadowBlur: 16, shadowColor: 'rgba(0,0,0,0.45)'};
    const labelNeonCyan = {...labelGlass, color: '#00e5ff', textShadowColor: 'rgba(0,229,255,0.35)', textShadowBlur: 10, fontFamily: 'Consolas', fontSize: 11, fontWeight: 'bold'};
    const labelNeonRed = {...labelGlass, borderColor: 'rgba(255,77,79,0.25)', color: '#ff4d4f', textShadowColor: 'rgba(255,77,79,0.30)', textShadowBlur: 10, fontFamily: 'Consolas', fontSize: 11, fontWeight: 'bold'};
    mapChart.setOption({
        tooltip: {trigger: 'item', backgroundColor: 'rgba(0,0,0,0.85)', borderColor: '#00e5ff', textStyle: {color: '#fff', fontSize: 12}, formatter: (params) => {let node = monitoredNodes.find(n => n.name === params.name); if(node) {let status = node.isCritical ? '严重告警' : '安全监控'; let color = node.isCritical ? '#ff4d4f' : '#00e5ff'; const pct = (node.value * 100).toFixed(Math.min(8, RISK_SCORE_DECIMALS + 2)); return `<div style="padding:5px;"><b>${node.name}</b><br/>状态：<span style="color:${color}">${status}</span><br/>评分：${pct}%<br/><span style="color:#94a3b8;font-size:11px;">风险值 ${node.value.toFixed(RISK_SCORE_DECIMALS)}</span></div>`;};}},
        geo: {map: 'china', zoom: 1.25, itemStyle: {areaColor: '#051222', borderColor: '#00e5ff', borderWidth: 1.5, shadowColor: 'rgba(0, 229, 255, 0.5)', shadowBlur: 10, shadowOffsetY: 5}, emphasis: {areaColor: '#0b3a5a', label: {color: '#fff'}}, select: {itemStyle: {areaColor: '#ff4d4f'}}},
        series: [
            {name: 'Safe', type: 'scatter', coordinateSystem: 'geo', data: safePoints, symbolSize: 8, label: {show: true, position: 'right', formatter: '{b}', ...labelNeonCyan}, itemStyle: {color: '#00e5ff'}},
            {name: 'Risk', type: 'effectScatter', coordinateSystem: 'geo', data: riskPoints, symbolSize: 18, rippleEffect: {brushType: 'stroke', scale: 6, period: 4}, label: {show: true, position: 'right', formatter: '{b}', ...labelNeonRed}, itemStyle: {color: '#ff4d4f', shadowBlur: 15, shadowColor: '#ff4d4f'}, zlevel: 2},
            {name: 'NormalFlow', type: 'lines', effect: {show: false, period: 4, trailLength: 0.32, color: '#fff', symbol: 'arrow', symbolSize: 5}, lineStyle: {color: '#00e5ff', width: 1.5, opacity: 0.38, curveness: 0.2}, data: [], zlevel: 1},
            {name: 'AttackLines', type: 'lines', effect: {show: false, period: 2.2, trailLength: 0.55, color: '#ff4d4f', symbol: 'arrow', symbolSize: 6}, lineStyle: {color: '#ff4d4f', width: 2.1, opacity: 0.75, curveness: 0.16, shadowBlur: 18, shadowColor: 'rgba(255,77,79,0.45)'}, data: [], zlevel: 2}
        ]
    });
}

function updateMapChartIncremental() {
    const safePoints = monitoredNodes.filter(n => !n.isCritical).map(n => ({name: n.name, value: [...n.coords, n.value * 100]}));
    const riskPoints = monitoredNodes.filter(n => n.isCritical).map(n => ({name: n.name, value: [...n.coords, n.value * 100]}));
    mapChart.setOption({series: [{name: 'Safe', data: safePoints}, {name: 'Risk', data: riskPoints}]}, false);
}

function initHistoryChart() {
    const { x: hx, y: hy } = getHistorySlice();
    const historyLabelFormatter = makeFixedTickLabelFormatter(hx);
    historyChart.setOption({
        grid: {left: '12%', right: '8%', bottom: '15%', top: '20%', containLabel: true},
        tooltip: {trigger: 'axis', backgroundColor: 'rgba(0,0,0,0.85)', borderColor: '#ff4d4f', borderWidth: 1, textStyle: {color: '#fff', fontSize: 12}, formatter: (params) => {return `${params[0].name}<br/><span style="display:inline-block;margin-right:5px;border-radius:50%;width:10px;height:10px;background-color:#ff4d4f;"></span>累计拦截: <b style="color:#ff4d4f; font-size:14px">${params[0].value}</b>`;}},
        xAxis: {type: 'category', data: hx, boundaryGap: false, axisLine: {show: true, lineStyle: {color: 'rgba(0, 229, 255, 0.3)'}}, axisTick: {show: false}, axisLabel: {color: 'rgba(255,255,255,0.6)', fontSize: 10, fontFamily: 'Consolas', interval: 0, formatter: historyLabelFormatter}},
        yAxis: {show: true, type: 'value', min: 0, max: value => Math.max(1, Math.ceil((value.max || 0) * 1.15)), splitLine: {show: true, lineStyle: {type: 'dashed', color: 'rgba(255, 255, 255, 0.08)'}}, axisLine: {show: false}, axisLabel: {color: 'rgba(255,255,255,0.4)', fontSize: 10}},
        series: [{name: 'Intercept Trend', data: hy, type: 'line', smooth: true, symbol: 'circle', symbolSize: 6, showSymbol: false, lineStyle: {color: '#ff4d4f', width: 2.5, shadowColor: 'rgba(255, 77, 79, 0.5)', shadowBlur: 10}, itemStyle: {color: '#000', borderColor: '#ff4d4f', borderWidth: 2}, areaStyle: {color: getGradient('rgba(255, 77, 79, 0.5)', 'rgba(255, 77, 79, 0.0)')}, animationDuration: 1000, animationEasing: 'cubicOut'}]
    });
}

function updateHistoryChartIncremental() {
    const { x: hx, y: hy } = getHistorySlice();
    historyChart.setOption({xAxis: {data: hx, axisLabel: {formatter: makeFixedTickLabelFormatter(hx)}}, series: [{data: hy}]}, false);
}

function initTrainingChart() {
    const roundsArr = trainingData.map(d => 'R' + d.round);
    const accData = trainingData.map(d => d.accuracy);
    const lossData = trainingData.map(d => d.loss);
    const trainingLabelFormatter = makeFixedTickLabelFormatter(roundsArr);
    trainingChart.setOption({
        grid: {left: '5%', right: '5%', bottom: '10%', top: '25%', containLabel: true},
        tooltip: {trigger: 'axis'},
        legend: {data: ['Accuracy', 'Loss'], textStyle: {color: '#fff'}, top: 0},
        xAxis: {type: 'category', data: roundsArr, axisLine: {lineStyle: {color: '#555'}}, axisLabel: {interval: 0, formatter: trainingLabelFormatter}},
        yAxis: [{type: 'value', min: 0, max: 100, splitLine: {show: false}, axisLabel: {color: '#00e5ff'}}, {type: 'value', min: 0, max: 5, splitLine: {show: false}, axisLabel: {color: '#ff4d4f'}}],
        series: [{name: 'Accuracy', type: 'line', smooth: true, data: accData, yAxisIndex: 0, itemStyle: {color: '#00e5ff'}, lineStyle: {color: '#00e5ff', width: 2}, markLine: {symbol: ['none', 'none'], label: {show: false}, lineStyle: {type: 'dashed', color: 'rgba(255,214,102,0.75)', width: 1.5}, data: []}}, {name: 'Loss', type: 'line', yAxisIndex: 1, smooth: true, data: lossData, itemStyle: {color: '#ff4d4f'}, lineStyle: {color: '#ff4d4f', width: 2}}]
    });
}

function updateTrainingChartIncremental() {
    const roundsArr = trainingData.map(d => 'R' + d.round);
    const accData = trainingData.map(d => d.accuracy);
    const lossData = trainingData.map(d => d.loss);
    trainingChart.setOption({xAxis: {data: roundsArr, axisLabel: {formatter: makeFixedTickLabelFormatter(roundsArr)}}, series: [{name: 'Accuracy', data: accData}, {name: 'Loss', data: lossData}]}, false);
}

function initResourceChart() {
    resourceChart.setOption({
        series: [
            {type: 'gauge', radius: '100%', startAngle: 180, endAngle: 0, min: 0, max: 100, splitNumber: 25, center: ['50%', '60%'], axisLine: {show: false}, axisTick: {show: true, length: 3, lineStyle: {color: 'rgba(0, 229, 255, 0.4)', width: 1}}, splitLine: {show: false}, axisLabel: {show: false}, detail: {show: false}, pointer: {show: false}, data: []},
            {type: 'gauge', startAngle: 180, endAngle: 0, radius: '85%', min: 0, max: 100, center: ['50%', '60%'], itemStyle: {color: getGradient('#00e5ff', '#2979ff'), shadowColor: 'rgba(0, 229, 255, 0.8)', shadowBlur: 10}, progress: {show: true, width: 12, roundCap: true}, pointer: {show: false}, axisLine: {lineStyle: {width: 12, color: [[1, 'rgba(0, 30, 60, 0.5)']]}}, axisTick: {show: false}, splitLine: {show: false}, axisLabel: {show: false}, title: {show: true, offsetCenter: [0, '35%'], color: '#00e5ff', fontSize: 12}, detail: {valueAnimation: true, fontSize: 32, offsetCenter: [0, '-15%'], formatter: '{value}%', color: '#fff', fontFamily: 'Consolas', textShadowColor: '#00e5ff', textShadowBlur: 8, fontWeight: 'bold'}, data: [{value: currentLoad, name: federatedLoadGaugeName}]}
        ]
    });
}

function updateResourceChartIncremental() {
    resourceChart.setOption({series: [{}, {data: [{value: currentLoad, name: federatedLoadGaugeName}]}]}, false);
}

function initRiskPieChart() {
    let pieData = [
        { value: 0, name: '标签翻转', itemStyle: { color: getGradient('#ff4d4f', '#ff7875') } },
        { value: 0, name: '梯度投毒', itemStyle: { color: getGradient('#a855f7', '#d8b4fe') } },
        { value: 0, name: '后门攻击', itemStyle: { color: getGradient('#ffd666', '#fff566') } }
    ];
    riskPieChart.setOption({
        title: [
            {
                text: '捕获攻击类型',
                left: 'center',
                top: '5%',
                textStyle: { color: '#00e5ff', fontSize: 12, fontWeight: 'normal' }
            },
            riskPieCenterTitle(0)
        ],
        legend: {
            orient: 'horizontal',
            bottom: 2,
            left: 'center',
            icon: 'circle',
            itemWidth: 8,
            itemHeight: 8,
            itemGap: 8,
            data: ['标签翻转', '梯度投毒', '后门攻击'],
            textStyle: { color: '#e8e8e8', fontSize: 10 }
        },
        series: [{
            name: '攻击分布',
            type: 'pie',
            radius: ['40%', '58%'],
            center: ['50%', '50%'],
            itemStyle: { borderRadius: 5, borderColor: '#051222', borderWidth: 3 },
            label: { show: false },
            labelLine: { show: false },
            emphasis: { label: { show: true, formatter: '{b}\n{c}', fontSize: 11, color: '#fff' } },
            data: pieData
        }]
    });
}

function initRankChart() {
    if (!rankChart) return;
    const sortedNodes = [...monitoredNodes].sort((a, b) => b.value - a.value);
    rankChart.setOption({
        grid: {left: '10%', right: '10%', top: '7%', bottom: '5%', containLabel: true},
        xAxis: {show: false, max: 1.0},
        yAxis: {
            type: 'category',
            data: sortedNodes.map(n => n.name),
            inverse: true,
            axisLine: {show: false},
            axisLabel: {color: '#fff', fontSize: 11, fontFamily: 'Microsoft YaHei', interval: 0},
            animationDuration: 2000,
            animationDurationUpdate: 2000
        },
        series: [{
            type: 'bar',
            barWidth: '40%',
            data: sortedNodes.map(n => n.value),
            realtimeSort: true,
            itemStyle: {
                color: function(params) {
                    let val = params.value;
                    let endColor = val > 0.6 ? '#ffd666' : '#00d2ff';
                    if (val < 0.2) endColor = '#52c41a';
                    if (sortedNodes[params.dataIndex] && sortedNodes[params.dataIndex].isCritical) endColor = '#ff4d4f';
                    return new echarts.graphic.LinearGradient(0, 0, 1, 0, [{offset: 0, color: '#00d2ff'}, {offset: 1, color: endColor}]);
                },
                borderRadius: [0, 4, 4, 0]
            },
            label: {show: true, position: 'right', color: '#fff', formatter: (params) => parseFloat(params.value).toFixed(RISK_SCORE_DECIMALS), fontSize: 10, fontFamily: 'Consolas'},
            animationDuration: 2000,
            animationDurationUpdate: 2000
        }]
    });
}

function updateRankChartIncremental() {
    if (!rankChart) return;
    const sortedNodes = [...monitoredNodes].sort((a, b) => b.value - a.value);
    rankChart.setOption({
        yAxis: {data: sortedNodes.map(n => n.name)},
        series: [{data: sortedNodes.map(n => n.value)}]
    }, false);
}

/** 顶部大数字与全局变量一致归零（重置 / 断线时共用） */
function resetMetricElementsToZero() {
    const roundEl = document.getElementById('val-round');
    if (roundEl) roundEl.innerText = '#0';
    const accEl = document.getElementById('val-acc');
    if (accEl) accEl.innerHTML = '0<small>%</small>';
    const interceptEl = document.getElementById('val-intercept');
    if (interceptEl) interceptEl.innerText = '0';
}

/** 引擎会话切换（重启 train.py）时清空曲线与内存，避免 R49 后又接 R1 */
function clearTrainingSessionState() {
    StorageManager.clearTrainingData();
    try { localStorage.removeItem(FED_PERSISTENT_SNAPSHOT_KEY); } catch (e) {}
    trainingData = [];
    historyAllX = [];
    historyAllY = [];
    globalRound = 0;
    globalIntercept = 0;
    globalAcc = 0;
    globalLoss = 0;
    currentLoad = 0;
    monitoredNodes.forEach(n => { n.value = 0; n.isCritical = false; });
    federatedLoadGaugeName = '系统负载';
    if (trainingChart) updateTrainingChartIncremental();
    if (historyChart) updateHistoryChartIncremental();
    if (mapChart) updateMapChartIncremental();
    if (rankChart) updateRankChartIncremental();
    if (resourceChart) updateResourceChartIncremental();
    updateNodeStatusStats([]);
}

/**
 * 「重置模型」：清空本页全部训练记录（session/local 曲线表、run_id 快照、区块链追溯、日志），
 * 并把界面归零；后端会删检查点并从第 1 轮重新训练（相当于全新模型）。
 */
function applyDashboardResetUI() {
    clearTrainingSessionState();
    resetMetricElementsToZero();
    try { localStorage.removeItem(FED_RUN_ID_STORAGE_KEY); } catch (e) {}
    try { localStorage.removeItem(FED_PERSISTENT_SNAPSHOT_KEY); } catch (e) {}
    window.clearTraceChain && window.clearTraceChain();
    const lc = document.getElementById('log-container');
    if (lc) lc.innerHTML = '';
    if (riskPieChart) updateRiskPieChart({ label_flipping: 0, gradient_poisoning: 0, backdoor: 0 });
    const riskEl = document.getElementById('riskLevel');
    if (riskEl) { riskEl.textContent = 'WAITING'; riskEl.className = 'risk-level green'; }
}

/** 引擎断开时保留最近一次训练曲线（记忆性），仅在从未有数据时显示归零面板。 */
function resetDashboardDisconnected() {
    // 有历史数据时保留图表与数字，等待重连后续写。
    if (trainingData.length > 0 || historyAllX.length > 0) {
        return;
    }

    StorageManager.clearTrainingData();
    trainingData = [];
    historyAllX = [];
    historyAllY = [];
    globalRound = 0;
    globalIntercept = 0;
    globalAcc = 0;
    globalLoss = 0;
    currentLoad = 0;
    federatedLoadGaugeName = '系统负载';
    monitoredNodes.forEach(n => { n.value = 0; n.isCritical = false; });

    resetMetricElementsToZero();

    if (trainingChart) updateTrainingChartIncremental();
    if (historyChart) updateHistoryChartIncremental();
    if (mapChart) updateMapChartIncremental();
    if (rankChart) updateRankChartIncremental();
    if (resourceChart) updateResourceChartIncremental();
    updateNodeStatusStats([]);
    if (riskPieChart) {
        updateRiskPieChart({ label_flipping: 0, gradient_poisoning: 0, backdoor: 0 });
    }
}

function initPage() {
    // 确保所有容器都存在
    const containers = ['chinaMap', 'rankChart', 'historyChart', 'trainingChart', 'resourceChart', 'riskPieChart'];
    for (const id of containers) {
        const el = document.getElementById(id);
        if (!el) {
            console.warn(`容器 ${id} 不存在`);
            return;
        }
    }
    
    // 初始化 ECharts 实例
    try {
        mapChart = echarts.init(document.getElementById('chinaMap'));
        const rankChartEl = document.getElementById('rankChart');
        rankChart = rankChartEl ? echarts.init(rankChartEl) : null;
        historyChart = echarts.init(document.getElementById('historyChart'));
        trainingChart = echarts.init(document.getElementById('trainingChart'));
        resourceChart = echarts.init(document.getElementById('resourceChart'));
        riskPieChart = echarts.init(document.getElementById('riskPieChart'));
        console.log('ECharts 实例初始化成功');
    } catch (e) {
        console.error('ECharts 初始化失败:', e);
        return;
    }
    
    // 延迟初始化图表配置，确保 DOM 完全加载
    setTimeout(() => {
        try {
            loadPersistedTrainingSnapshot();
            initMapChart();
            initHistoryChart();
            initTrainingChart();
            initResourceChart();
            initRiskPieChart();
            initRankChart();
            
            // 强制重新计算图表尺寸
            setTimeout(() => {
                [mapChart, rankChart, historyChart, trainingChart, resourceChart, riskPieChart].forEach(c => {
                    try { c && c.resize && c.resize(); } catch (e) {}
                });
            }, 100);
            
            pushExternalLog({level: 'success', text: '所有图表已初始化'});
            window.renderTraceChain && window.renderTraceChain();
            initFedRiskThresholdUI();
            initSystemParamsModal();

            const btnReset = document.getElementById('btnResetFedModel');
            if (btnReset) {
                btnReset.addEventListener('click', async () => {
                    if (!confirm('确定重置模型？\n\n· 磁盘上的联邦检查点将被删除，模型从全新权重开始训练（第 1 轮起）\n· 本页所有训练曲线、日志、区块链追溯与导出用记录将一并清空')) return;
                    try {
                        const r = await fetch(`${getGatewayHttpBase()}/api/federated-reset`, { method: 'POST', headers: { 'Content-Type': 'application/json' } });
                        const j = await r.json().catch(() => ({}));
                        if (!r.ok || !j.ok) throw new Error(j.error || r.statusText || '请求失败');
                        applyDashboardResetUI();
                        pushExternalLog({ level: 'success', text: '[系统] 已清空本页训练记录；后端已删除检查点，引擎将从第 1 轮重新训练' });
                    } catch (e) {
                        const msg = e && e.message ? e.message : String(e);
                        let extra = '';
                        if (/failed to fetch/i.test(msg)) {
                            extra = '\n\n常见原因：网关未启动（请先运行 启动脚本/start.bat 或 node 启动脚本/run-all.js）；或网关不在 ' + getGatewayHttpBase() + '。';
                        }
                        alert('重置失败：' + msg + extra);
                    }
                });
            }

            connectWebSocket();
            try {
                if (window.location.protocol === 'file:') {
                    const g = getFedGateway();
                    pushExternalLog({
                        level: 'info',
                        text: '当前为本地文件打开，后端 API/WebSocket 指向 http://' + g.host + ':' + g.port + '（请先在该机启动 node server.js）',
                    });
                }
            } catch (e) {}
            pushExternalLog({level: 'info', text: '真实训练监控中心已启动，正在连接后端服务...'});

            if (ENABLE_DEMO_TEST_MODE) {
                setTimeout(() => {
                    if (!ws || ws.readyState !== WebSocket.OPEN) {
                        console.log('[demo=1] WebSocket 未连接，启用测试数据模式');
                        startTestDataMode();
                    }
                }, 5000);
            }
        } catch (e) {
            console.error('图表初始化失败:', e);
            pushExternalLog({level: 'danger', text: '图表初始化失败: ' + e.message});
        }
    }, 100);
    
    setInterval(() => {
        const now = new Date();
        const timeStr = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0') + ':' + String(now.getSeconds()).padStart(2, '0');
        const timeEl = document.getElementById('time');
        if (timeEl) timeEl.textContent = timeStr;
    }, 1000);
}

function startTestDataMode() {
    pushExternalLog({level: 'warn', text: '后端未连接，已启用测试数据模式'});
    
    let round = 0;
    setInterval(() => {
        round++;
        const testData = {
            round: round,
            accuracy: 85 + Math.random() * 10,
            loss: 0.5 - Math.log(round + 1) * 0.1 + Math.random() * 0.1,
            intercepted: round * 50 + Math.floor(Math.random() * 100),
            load: 40 + Math.random() * 40,
            nodes: [
                {name: "广州 广州大学", risk: 0.2 + Math.random() * 0.3, critical: false},
                {name: "北京 中国科学院大学", risk: 0.1 + Math.random() * 0.2, critical: false},
                {name: "武汉 华中科技大学", risk: 0.15 + Math.random() * 0.25, critical: false},
                {name: "西安 西安电子科技大学", risk: 0.05 + Math.random() * 0.15, critical: false}
            ],
            message: `第 ${round} 轮训练完成`
        };
        handleTrainingData(testData);
    }, 3000);
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initPage);
} else {
    initPage();
}

window.addEventListener('beforeunload', () => {
    if (ws) ws.close();
});

/** 先打开页面、后启动脚本时，重连可能已用尽；用户切回标签页时再给一次机会 */
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (ws && ws.readyState === WebSocket.OPEN) return;
    if (ws && ws.readyState === WebSocket.CONNECTING) return;
    if (wsConnectAttempts < MAX_RECONNECT_ATTEMPTS) return;
    wsConnectAttempts = 0;
    pushExternalLog({ level: 'info', text: '页面重新可见：正在再次尝试连接网关（请确认已启动训练引擎与 8081 网关）…' });
    connectWebSocket();
});

window.addEventListener('resize', () => {
    [mapChart, rankChart, historyChart, trainingChart, resourceChart, riskPieChart].forEach(c => {
        try { c && c.resize && c.resize(); } catch (e) {}
    });
});

// ============================================
// 数据导出功能
// ============================================
window.exportTrainingReport = function() {
    const data = StorageManager.loadTrainingData();
    if (data.length === 0) {
        alert('暂无训练数据可导出');
        return;
    }
    
    let csv = 'Round,Accuracy,Loss,Intercepted,Load,Timestamp\n';
    data.forEach(d => {
        csv += `${d.round},${d.accuracy},${d.loss},${d.intercepted},${d.load},${new Date(d.timestamp).toLocaleString()}\n`;
    });
    
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    const url = URL.createObjectURL(blob);
    link.setAttribute('href', url);
    link.setAttribute('download', `training_report_${Date.now()}.csv`);
    link.style.visibility = 'hidden';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    
    console.log(`[导出] 已导出 ${data.length} 条训练记录`);
};

window.clearTrainingCache = function() {
    if (confirm('确定要清空所有缓存数据吗？')) {
        StorageManager.clearTrainingData();
        console.log('[清空] 已清空所有缓存数据');
        alert('缓存已清空');
    }
};

console.log('[系统] 训练数据已启用持久化存储');
console.log('[提示] 使用 exportTrainingReport() 导出数据');
console.log('[提示] 使用 clearTrainingCache() 清空缓存');
try {
    window.getFedGateway = getFedGateway;
} catch (e) {}
