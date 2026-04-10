const mapChart = echarts.init(document.getElementById('chinaMap'));
const rankChartEl = document.getElementById('rankChart');
const rankChart = rankChartEl ? echarts.init(rankChartEl) : null;
const rankListEl = document.getElementById('rankList');
const historyChart = echarts.init(document.getElementById('historyChart'));
const trainingChart = echarts.init(document.getElementById('trainingChart'));
const resourceChart = echarts.init(document.getElementById('resourceChart'));
const riskPieChart = echarts.init(document.getElementById('riskPieChart'));

// ============================================
// 1. 数据源初始化 (保持 4 个特定节点)
// ============================================
const specificNodes = [
    {name: "广州 广州大学", value: [113.26, 23.13]},         
    {name: "北京 中国科学院大学", value: [116.40, 39.90]},   
    {name: "武汉 华中科技大学", value: [114.30, 30.60]},     
    {name: "西安 西安电子科技大学", value: [108.93, 34.27]}  
];

let monitoredNodes = specificNodes.map(p => ({
    province: p.name, 
    coords: p.value,
    name: p.name,     
    value: parseFloat((Math.random() * 0.4 + 0.1).toFixed(2)),
    isCritical: false
}));

let currentCriticalCount = 0; 

// ============================================
// DSL: 普通用户提交数据共享 → 中心节点响应（前端演示）
// ============================================
let centerAlertUntilTs = 0; // 仅用于控制广州大学“弹窗说明”的持续时间，不再让中心节点爆红
let lastCenterAlertText = '';
const forcedCriticalNodes = new Map(); // nodeName -> untilTs
let lastDslEvent = null; // 最新一条 DSL 事件（用于地图攻防具象化 / 曲线标记）
let centerShieldUntilTs = 0;

function isMultiActor(actor) {
    return typeof actor === 'string' && actor.includes(',');
}

function safeJsonParse(s, fallback) {
    try { return JSON.parse(s); } catch (e) { return fallback; }
}

// ============================================
// DSL: “区块链追溯”本地链（演示）
// ============================================
const TRACE_CHAIN_KEY = 'dsl_trace_chain';
const TRACE_CHAIN_SEEN_KEY = 'dsl_trace_chain_seen';

function fnv1aHex(input) {
    // 简易可重复 hash（演示用，不作为加密用途）
    let str = String(input);
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
    }
    return ('00000000' + h.toString(16)).slice(-8);
}

function getTraceChain() {
    const chain = safeJsonParse(localStorage.getItem(TRACE_CHAIN_KEY) || '[]', []);
    return Array.isArray(chain) ? chain : [];
}

function setTraceChain(chain) {
    localStorage.setItem(TRACE_CHAIN_KEY, JSON.stringify(chain.slice(-200)));
}

function getTraceSeen() {
    const seen = safeJsonParse(localStorage.getItem(TRACE_CHAIN_SEEN_KEY) || '[]', []);
    return new Set(Array.isArray(seen) ? seen : []);
}

function setTraceSeen(setObj) {
    localStorage.setItem(TRACE_CHAIN_SEEN_KEY, JSON.stringify(Array.from(setObj).slice(-400)));
}

function appendTraceBlockFromPoisonEvent(evt) {
    const nodes = Array.isArray(evt.fromNodes) ? evt.fromNodes : (evt.fromNode ? [evt.fromNode] : []);
    const nodeLabel = nodes.length ? nodes.join('、') : '未知节点';
    const ratio = evt.poisonRatio || 0;
    const dataset = evt.dataset || 'data';
    const actor = evt.fromUser || 'unknown';
    const ts = evt.ts || Date.now();

    const payload = {
        actor,
        nodeLabel,
        nodes,
        ratio,
        dataset,
        ts
    };
    const payloadId = fnv1aHex(JSON.stringify(payload));
    const seen = getTraceSeen();
    if (seen.has(payloadId)) return;

    const chain = getTraceChain();
    const prevHash = chain.length ? chain[chain.length - 1].hash : 'GENESIS';
    const hash = fnv1aHex(prevHash + '|' + JSON.stringify(payload));
    const block = {
        height: chain.length,
        ts,
        actor,
        nodes,
        ratio,
        dataset,
        prevHash,
        hash
    };
    chain.push(block);
    setTraceChain(chain);
    seen.add(payloadId);
    setTraceSeen(seen);
}

window.renderTraceChain = function renderTraceChain() {
    const el = document.getElementById('traceChain');
    if (!el) return;
    const chain = getTraceChain();
    if (!chain.length) {
        el.innerHTML = `<div style="color:#666;">暂无投毒追溯记录（链为空）。</div>`;
        return;
    }
    const rows = chain.slice().reverse().slice(0, 8).map(b => {
        const t = fmtTime(b.ts).replace('[', '').replace(']', '');
        const nodesTxt = (b.nodes && b.nodes.length) ? b.nodes.join('、') : '未知节点';
        const shortHash = (b.hash || '').slice(0, 8);
        const shortPrev = (b.prevHash || '').slice(0, 8);
        const actorRaw = (b.actor || 'unknown');
        const isMulti = actorRaw.includes(',');
        const actorTagColor = isMulti ? '#d8b4fe' : '#52c41a';
        const actorTag = `
            <span style="
                display:inline-flex; align-items:center; gap:6px;
                padding:1px 8px;
                border-radius:999px;
                border:1px solid rgba(216,180,254,0.28);
                background: rgba(216,180,254,0.10);
                color:${actorTagColor};
                text-shadow: 0 0 8px rgba(216,180,254,0.40);
                font-family:Consolas, monospace;
                font-weight:800;
                letter-spacing:0.2px;
            ">${actorRaw}${isMulti ? '<em style="font-style:normal; color:#94a3b8; font-weight:700;">[Multi-Sig]</em>' : ''}</span>
        `;
        return `
            <div style="padding:8px 0; border-bottom:1px solid rgba(255,255,255,0.06);">
                <div style="display:flex; justify-content:space-between; gap:10px;">
                    <div style="color:#ff7875; font-weight:700;">#${b.height} 投毒溯源</div>
                    <div style="color:#64748b;">${t}</div>
                </div>
                <div style="margin-top:4px; color:#bbb;">
                    actor=${actorTag}
                    &nbsp;|&nbsp; nodes=<span style="color:#00e5ff;">${nodesTxt}</span>
                    &nbsp;|&nbsp; ratio=<span style="color:#ff7875;">${b.ratio}%</span>
                    &nbsp;|&nbsp; type=<span style="color:#ffd666;">${b.dataset}</span>
                </div>
                <div style="margin-top:4px; color:#64748b;">
                    prev=${shortPrev}… &nbsp;→&nbsp; hash=<span style="color:#94a3b8;">${shortHash}…</span>
                </div>
            </div>
        `;
    }).join('');
    el.innerHTML = rows;
};

window.clearTraceChain = function clearTraceChain() {
    localStorage.removeItem(TRACE_CHAIN_KEY);
    localStorage.removeItem(TRACE_CHAIN_SEEN_KEY);
    window.renderTraceChain && window.renderTraceChain();
};

function getDslEvents() {
    return safeJsonParse(localStorage.getItem('dsl_events') || '[]', []);
}

function setDslLastProcessed(ts) {
    localStorage.setItem('dsl_last_processed', String(ts));
}

function getDslLastProcessed() {
    return parseInt(localStorage.getItem('dsl_last_processed') || '0', 10) || 0;
}

function fmtTime(ts) {
    const d = new Date(ts);
    const h = String(d.getHours()).padStart(2, '0');
    const m = String(d.getMinutes()).padStart(2, '0');
    const s = String(d.getSeconds()).padStart(2, '0');
    return `[${h}:${m}:${s}]`;
}

function pushExternalLog({ level, text, ts }) {
    const logBox = document.getElementById("log");
    if (!logBox) return;

    // 初始化标题和容器（复用 addLog 的结构）
    if (!document.getElementById("log-title")) {
        const titleDiv = document.createElement("div");
        titleDiv.id = "log-title";
        titleDiv.style.display = "flex";
        titleDiv.style.alignItems = "center";
        titleDiv.style.marginBottom = "15px";
        titleDiv.style.paddingLeft = "5px";
        titleDiv.innerHTML = `
            <div style="width:4px; height:18px; background:#00e5ff; margin-right:10px; box-shadow:0 0 8px #00e5ff;"></div>
            <span style="color:#00e5ff; font-size:16px; font-weight:bold; letter-spacing:1px;">实时梯度检测流水</span>
        `;
        logBox.appendChild(titleDiv);
        
        const container = document.createElement("div");
        container.id = "log-container";
        container.style.height = "100%";
        container.style.overflowY = "auto";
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
    div.style.display = "flex";
    div.style.alignItems = "center";
    div.style.marginBottom = "10px";
    div.style.fontSize = "13px";
    div.style.fontFamily = "'Consolas', monospace";
    div.style.opacity = "0";
    div.style.transition = "opacity 0.5s ease";
    div.innerHTML = `
        <div style="width:6px; height:6px; border-radius:50%; background:${dotColor}; box-shadow:0 0 6px ${dotColor}; margin-right:12px; flex-shrink:0;"></div>
        <span style="color:#00e5ff; margin-right:12px; font-weight:bold;">${timeStr}</span>
        <span style="color:${textColor}; font-weight:bold;">${text}</span>
    `;
    logContainer.prepend(div);
    setTimeout(() => { div.style.opacity = "1"; }, 10);
    if (logContainer.children.length > 22) logContainer.removeChild(logContainer.lastChild);
}

function showCenterToast(text) {
    let toast = document.getElementById('center-alert-toast');
    if (!toast) {
        toast = document.createElement('div');
        toast.id = 'center-alert-toast';
        toast.style.position = 'fixed';
        toast.style.right = '18px';
        toast.style.top = '78px';
        toast.style.zIndex = '9999';
        toast.style.maxWidth = '420px';
        toast.style.padding = '12px 14px';
        toast.style.border = '1px solid rgba(255, 77, 79, 0.55)';
        toast.style.background = 'rgba(15, 10, 18, 0.88)';
        toast.style.boxShadow = '0 0 18px rgba(255, 77, 79, 0.18)';
        toast.style.backdropFilter = 'blur(10px)';
        toast.style.color = '#fff';
        toast.style.fontSize = '12px';
        toast.style.lineHeight = '1.6';
        toast.style.borderRadius = '4px';
        toast.style.display = 'none';
        toast.style.pointerEvents = 'none';
        document.body.appendChild(toast);
    }
    toast.innerHTML = `<div style="color:#ff4d4f; font-weight:900; letter-spacing:0.5px; margin-bottom:4px;">中心节点告警（广州大学）</div><div style="color:#fff;">${text}</div>`;
    toast.style.display = 'block';
    clearTimeout(showCenterToast._t);
    showCenterToast._t = setTimeout(() => { toast.style.display = 'none'; }, 6500);
}

function pulseValue(el) {
    try {
        if (!el) return;
        el.classList.remove('value-update');
        // reflow to restart animation
        void el.offsetWidth;
        el.classList.add('value-update');
    } catch (e) {}
}

function showCenterMapPopup() {
    // 让地图在中心节点（广州大学）自动弹出 tooltip（需中心节点处于 riskPoints）
    try {
        // 优先弹出中心 Hub（若存在），否则回退旧逻辑
        mapChart.dispatchAction({ type: 'showTip', seriesIndex: 2, name: '广州大学' });
        clearTimeout(showCenterMapPopup._t);
        showCenterMapPopup._t = setTimeout(() => {
            try { mapChart.dispatchAction({ type: 'hideTip' }); } catch (e) {}
        }, 6500);
    } catch (e) {
        try { mapChart.dispatchAction({ type: 'showTip', seriesIndex: 1, name: '广州 广州大学' }); } catch (e2) {}
    }
}

function forceNodeCritical(nodeName, ms) {
    if (!nodeName) return;
    const until = Date.now() + (ms || 20000);
    const prev = forcedCriticalNodes.get(nodeName) || 0;
    forcedCriticalNodes.set(nodeName, Math.max(prev, until));
}

function applyCenterResponseForPoisonEvent(evt) {
    // 触发中心节点（广州大学）告警：仅用于说明和整体态势，不直接让中心节点爆红
    // 用投毒比例映射到整体告警强度：>=25% 进入高危态（由其他节点决定）
    const ratio = evt.poisonRatio || 0;
    currentCriticalCount = ratio >= 25 ? 2 : 1;

    // 联动负载环形：基于真实投毒比例设置基线（随后随机微调）
    function clamp(n, a, b) { return Math.max(a, Math.min(b, n)); }
    let targetLoad;
    if (ratio <= 0) targetLoad = 55; // clean 基线
    else if (ratio < 25) targetLoad = 70 + (ratio / 25) * 15; // 70~85
    else targetLoad = 88 + ((ratio - 25) / 75) * 11; // 88~99
    currentLoad = clamp(+targetLoad.toFixed(1), 0, 99);

    // 中心节点响应说明的时间窗口（仅控制弹窗/tooltip 显示）
    centerAlertUntilTs = Math.max(centerAlertUntilTs, Date.now() + 20000);

    const nodes = Array.isArray(evt.fromNodes) ? evt.fromNodes : (evt.fromNode ? [evt.fromNode] : []);
    const nodeLabel = nodes.length ? nodes.join('、') : '未知节点';
    const actor = evt.fromUser || 'unknown';
    lastDslEvent = { ...evt, fromNodes: nodes, fromUser: actor };
    centerShieldUntilTs = Date.now() + 12000;

    // 写入“区块链追溯”演示链
    appendTraceBlockFromPoisonEvent(evt);
    window.renderTraceChain && window.renderTraceChain();

    // 让“发生投毒的学校节点”爆红（支持多选）
    for (const n of nodes) {
        forceNodeCritical(n, 20000);
        const src = monitoredNodes.find(x => x.name === n);
        if (src) src.value = Math.max(src.value, 0.9);
    }

    lastCenterAlertText = `⚠️ 中心监控系统报告：来自[${actor}]的协同数据夹带 ${ratio}% 恶意样本（投毒仿真），已激活博弈防御策略。`;
    showCenterToast(lastCenterAlertText);
    // 自动在地图上对中心节点弹出响应说明
    setTimeout(showCenterMapPopup, 120);
    updateTrainingMarkLineFromDsl(lastDslEvent);

    pushExternalLog({
        level: 'danger',
        ts: evt.ts,
        text: `中心节点（广州大学）：接收到来自[${actor}]的异常共享（恶意样本 ${ratio}% · 节点：${nodeLabel} · 类型：${evt.dataset || 'data'}），已触发鲁棒聚合验证。`
    });
}

function applyCenterResponseForNormalEvent(evt) {
    // 正常共享：给一条成功流水，不改变 critical（保持现有随机波动）
    const nodes = Array.isArray(evt.fromNodes) ? evt.fromNodes : (evt.fromNode ? [evt.fromNode] : []);
    const nodeLabel = nodes.length ? nodes.join('、') : (evt.fromUser || 'user');
    const actor = evt.fromUser || 'unknown';
    lastDslEvent = { ...evt, fromNodes: nodes, fromUser: actor };
    updateTrainingMarkLineFromDsl(lastDslEvent);
    pushExternalLog({
        level: 'success',
        ts: evt.ts,
        text: `中心节点（广州大学）：已接收来自[${actor}]的正常数据共享（节点：${nodeLabel} · 类型：${evt.dataset || 'data'}），完整性校验通过。`
    });
}

function applyDslEventFromUrlOnce() {
    // 通过 URL 参数触发一次中心节点响应（更适配 file:// 场景）
    try {
        const url = new URL(window.location.href);
        const p = url.searchParams;
        if (!p.get('dsl_ts')) return;

        const key = 'dsl_url_consumed_' + p.get('dsl_ts');
        if (sessionStorage.getItem(key)) return;
        sessionStorage.setItem(key, '1');

        const fromNodesRaw = (p.get('dsl_fromNodes') || '').trim();
        const fromNodes = fromNodesRaw ? fromNodesRaw.split(',').map(s => s.trim()).filter(Boolean) : [];
        const evt = {
            type: 'share_submit',
            fromUser: p.get('dsl_fromUser') || 'admin',
            fromNodes,
            dataset: p.get('dsl_dataset') || 'data',
            poisoned: p.get('dsl_poisoned') === '1',
            poisonRatio: parseInt(p.get('dsl_ratio') || '0', 10) || 0,
            ts: parseInt(p.get('dsl_ts') || String(Date.now()), 10) || Date.now()
        };

        if (evt.poisoned) applyCenterResponseForPoisonEvent(evt);
        else applyCenterResponseForNormalEvent(evt);

        // 防止轮询 localStorage 事件时重复处理同一条（常见于 file:// 场景）
        setDslLastProcessed(evt.ts);

        // 立刻刷新地图/排行（确保爆红可见）
        updateRankAndMap();

        // 清理 URL，避免刷新重复触发（保留无参数的地址）
        try {
            window.history.replaceState({}, document.title, url.pathname);
        } catch (e) {}
    } catch (e) {}
}

function pollDslEvents() {
    const events = getDslEvents();
    const lastTs = getDslLastProcessed();
    const newEvents = events.filter(e => (e && e.ts && e.ts > lastTs) && e.type === 'share_submit');
    if (!newEvents.length) return;

    newEvents.sort((a, b) => a.ts - b.ts);
    for (const evt of newEvents) {
        if (evt.poisoned) applyCenterResponseForPoisonEvent(evt);
        else applyCenterResponseForNormalEvent(evt);
    }
    setDslLastProcessed(newEvents[newEvents.length - 1].ts);
    updateRankAndMap();
}

function escapeHtml(s) {
    return String(s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function nodeIpFromName(name) {
    // 演示用稳定“IP”映射（仅用于列表占位，不代表真实网络）
    const h = fnv1aHex(name);
    const n = (parseInt(h, 16) % 200) + 20; // 20 ~ 219
    return `10.0.0.${n}`;
}

function renderNodeRiskList(displayRank) {
    if (!rankListEl) return;
    rankListEl.innerHTML = '';

    // 尽量显示“风险从高到低”，与外部的 displayRank 排序一致
    for (const node of displayRank) {
        const isCritical = !!node.isCritical;
        const statusTxt = isCritical ? '异常' : '正常';
        const statusClass = isCritical ? 'critical' : 'normal';
        const color = isCritical ? '#ff4d4f' : '#00e5ff';
        const riskPct = Math.max(0, Math.min(100, Math.round((node.value || 0) * 100)));
        const ip = nodeIpFromName(node.name || 'node');

        const row = document.createElement('div');
        row.className = 'node-risk-item';

        row.innerHTML = `
            <div class="node-left">
                <div class="node-school">
                    <span class="node-school-icon" style="background:${color}; box-shadow:0 0 10px ${color};"></span>
                    <span class="node-school-name">${escapeHtml(node.name || '-')}</span>
                </div>
                <div class="node-ip" title="${escapeHtml(ip)}">${escapeHtml(ip)}</div>
            </div>
            <div class="node-status">
                <span class="status-tag ${statusClass}">${statusTxt}</span>
            </div>
            <div class="risk-cell">
                <div class="risk-value" style="color:${color};">${riskPct}%</div>
                <div class="risk-progress" aria-hidden="true">
                    <div class="risk-progress-fill" style="width:${riskPct}%; background:${color};"></div>
                </div>
            </div>
        `;
        rankListEl.appendChild(row);
    }
}

function updateRankAndMap() {
    monitoredNodes.sort((a, b) => a.value - b.value);
    monitoredNodes.forEach(n => n.isCritical = false);
    for(let i=0; i<currentCriticalCount; i++) {
        let index = monitoredNodes.length - 1 - i;
        if(index >= 0) {
            monitoredNodes[index].isCritical = true;
            if(monitoredNodes[index].value < 0.8) monitoredNodes[index].value = parseFloat((0.85 + Math.random()*0.1).toFixed(2));
        }
    }

    // 强制中心节点（广州大学）爆红：只要仍在告警窗口内
    const nowTs = Date.now();
    const centerNodeForcesCritical = false; // 中心节点本身不爆红，仅作为说明节点存在

    // 强制指定学校节点爆红（投毒提交方）
    let forcedCount = 0;
    for (const [name, until] of forcedCriticalNodes.entries()) {
        if (nowTs > until) { forcedCriticalNodes.delete(name); continue; }
        const n = monitoredNodes.find(x => x.name === name);
        if (n) {
            n.isCritical = true;
            n.value = Math.max(n.value, 0.9);
            forcedCount++;
        }
    }
    if (forcedCount > 0) currentCriticalCount = Math.max(currentCriticalCount, 2);

    monitoredNodes.sort((a, b) => b.value - a.value);
    let displayRank = monitoredNodes;
    
    const riskBox = document.getElementById('riskBox');
    const radar = document.getElementById('radar');
    const riskLevelTxt = document.getElementById('riskLevel');
    const body = document.body;
    const maliciousEl = document.getElementById('maliciousCount');
    if (maliciousEl) {
        maliciousEl.innerText = currentCriticalCount;
        pulseValue(maliciousEl);
    }

    if (currentCriticalCount >= 2) { 
        riskBox.classList.remove('safe-mode');
        radar.classList.remove('green');
        riskLevelTxt.classList.remove('green');
        riskLevelTxt.innerText = "CRITICAL HIGH";
        body.classList.add('alarm-mode'); 
    } else {
        riskBox.classList.add('safe-mode');
        radar.classList.add('green');
        riskLevelTxt.classList.add('green');
        riskLevelTxt.innerText = "LOW RISK";
        body.classList.remove('alarm-mode');
    }

    if (rankListEl) {
        renderNodeRiskList(displayRank);
    } else if (rankChart) {
        rankChart.setOption({
            // “再靠左 + 上移一点”：微调 grid，避免贴边同时把绘图区上提
            grid: { left: '10%', right: '10%', top: '7%', bottom: '5%', containLabel: true },
            xAxis: { show: false, max: 1.0 },
            yAxis: { 
                type: 'category', 
                data: displayRank.map(n => n.name), 
                inverse: true, 
                axisLine: { show: false }, 
                axisLabel: { color: '#fff', fontSize: 11, fontFamily: 'Microsoft YaHei', interval: 0 },
                animationDuration: 2000,
                animationDurationUpdate: 2000
            },
            series: [{
                type: 'bar', 
                barWidth: '40%', 
                data: displayRank.map(n => n.value), 
                realtimeSort: true,
                itemStyle: {
                    color: function(params) {
                        let val = params.value;
                        let endColor = val > 0.6 ? '#ffd666' : '#00d2ff';
                        if (val < 0.2) endColor = '#52c41a';
                        if (displayRank[params.dataIndex].isCritical) endColor = '#ff4d4f';
                        return new echarts.graphic.LinearGradient(0, 0, 1, 0, [{offset: 0, color: '#00d2ff'}, {offset: 1, color: endColor}]);
                    },
                    borderRadius: [0, 4, 4, 0]
                },
                label: { show: true, position: 'right', color: '#fff', formatter: '{c}', fontSize: 10, fontFamily: 'Consolas' },
                animationDuration: 2000,
                animationDurationUpdate: 2000
            }]
        });
    }

    // 防止中心节点（广州大学）标签重复：普通点位中剔除，由 CenterHub 单独渲染
    const CENTER_NODE_NAME = '广州 广州大学';
    let riskPoints = monitoredNodes
        .filter(n => n.isCritical && n.name !== CENTER_NODE_NAME)
        .map(n => ({ name: n.name, value: n.coords }));
    let safePoints = monitoredNodes
        .filter(n => !n.isCritical && n.name !== CENTER_NODE_NAME)
        .map(n => ({ name: n.name, value: n.coords }));
    let centerNode = monitoredNodes.find(n => n.name === CENTER_NODE_NAME);
    const evt = lastDslEvent;
    const fromNodes = Array.isArray(evt?.fromNodes) ? evt.fromNodes : [];
    const hasMulti = isMultiActor(evt?.fromUser);
    const isPoisoned = !!evt?.poisoned;

    const attackLines = (isPoisoned && hasMulti && fromNodes.length)
        ? fromNodes.map(nm => {
            const n = monitoredNodes.find(x => x.name === nm);
            return n ? { coords: [n.coords, centerNode.coords] } : null;
        }).filter(Boolean)
        : [];

    const normalLines = (!isPoisoned && fromNodes.length)
        ? fromNodes.map(nm => {
            const n = monitoredNodes.find(x => x.name === nm);
            return n ? { coords: [n.coords, centerNode.coords] } : null;
        }).filter(Boolean)
        : monitoredNodes.filter(p => p.name !== '广州 广州大学').map(p => ({ coords: [p.coords, centerNode.coords] }));

    // 中心 Hub：广州大学 + 蓝色盾牌
    const shieldPath = 'path://M512 32 L832 160 V448 C832 736 640 896 512 960 C384 896 192 736 192 448 V160 Z';
    const centerHub = centerNode ? [{
        name: '广州大学',
        value: centerNode.coords.concat([1])
    }] : [];
    const shieldRipple = (centerNode && Date.now() < centerShieldUntilTs) ? [{
        name: 'Shield',
        value: centerNode.coords.concat([1])
    }] : [];

    // 标签增强：加暗色底 + 轻发光，提高在地图纹理上的可读性
    const labelGlass = {
        backgroundColor: 'rgba(0,0,0,0.55)',
        borderColor: 'rgba(0,229,255,0.22)',
        borderWidth: 1,
        borderRadius: 6,
        padding: [3, 7],
        shadowBlur: 16,
        shadowColor: 'rgba(0,0,0,0.45)'
    };
    const labelNeonCyan = {
        ...labelGlass,
        color: '#00e5ff',
        textShadowColor: 'rgba(0,229,255,0.35)',
        textShadowBlur: 10,
        fontFamily: 'Consolas',
        fontSize: 11,
        fontWeight: 'bold'
    };
    const labelNeonRed = {
        ...labelGlass,
        borderColor: 'rgba(255,77,79,0.25)',
        color: '#ff4d4f',
        textShadowColor: 'rgba(255,77,79,0.30)',
        textShadowBlur: 10,
        fontFamily: 'Consolas',
        fontSize: 11,
        fontWeight: 'bold'
    };

    mapChart.setOption({
        tooltip: {
            trigger: 'item', backgroundColor: 'rgba(0,0,0,0.85)', borderColor: '#00e5ff', textStyle: { color: '#fff', fontSize: 12 },
            formatter: (params) => {
                let node = monitoredNodes.find(n => n.name === params.name);
                if(node) {
                    let status = node.isCritical ? '严重告警' : '安全监控';
                    let color = node.isCritical ? '#ff4d4f' : '#00e5ff';
                    let extra = '';
                    if (node.name === '广州 广州大学' && Date.now() < centerAlertUntilTs && lastCenterAlertText) {
                        extra = `<br/>响应：<span style="color:#ffd666">${lastCenterAlertText}</span>`;
                    }
                    return `<div style="padding:5px;"><b>${node.name}</b><br/>状态：<span style="color:${color}">${status}</span><br/>评分：${node.value}${extra}</div>`;
                }
            }
        },
        geo: { 
            map: 'china', zoom: 1.25, 
            itemStyle: { areaColor: '#051222', borderColor: '#00e5ff', borderWidth: 1.5, shadowColor: 'rgba(0, 229, 255, 0.5)', shadowBlur: 10, shadowOffsetY: 5 }, 
            emphasis: { areaColor: '#0b3a5a', label: { color: '#fff' } },
            select: { itemStyle: { areaColor: '#ff4d4f' } }
        },
        series: [
            { name: 'Safe', type: 'scatter', coordinateSystem: 'geo', data: safePoints, symbolSize: 8, label: { show: true, position: 'right', formatter: '{b}', ...labelNeonCyan }, itemStyle: { color: '#00e5ff' } },
            { name: 'Risk', type: 'effectScatter', coordinateSystem: 'geo', data: riskPoints, symbolSize: 18, rippleEffect: { brushType: 'stroke', scale: 6, period: 4 }, label: { show: true, position: 'right', formatter: '{b}', ...labelNeonRed }, itemStyle: { color: '#ff4d4f', shadowBlur: 15, shadowColor: '#ff4d4f' }, zlevel: 2 },
            {
                name: 'CenterHub',
                type: 'scatter',
                coordinateSystem: 'geo',
                symbol: shieldPath,
                symbolSize: 26,
                data: centerHub,
                label: {
                    show: true,
                    formatter: '广州大学',
                    ...labelNeonCyan,
                    fontSize: 12,
                    position: 'bottom',
                    offset: [0, 8]
                },
                itemStyle: { color: 'rgba(0,229,255,0.95)', shadowBlur: 18, shadowColor: 'rgba(0,229,255,0.45)' },
                zlevel: 3
            },
            {
                name: 'ShieldRipple',
                type: 'effectScatter',
                coordinateSystem: 'geo',
                symbol: 'circle',
                symbolSize: 22,
                rippleEffect: { brushType: 'stroke', scale: 4.6, period: 3.2 },
                data: shieldRipple,
                itemStyle: { color: 'rgba(0,229,255,0.15)', shadowBlur: 24, shadowColor: 'rgba(0,229,255,0.35)' },
                zlevel: 3
            },
            {
                name: 'NormalFlow',
                type: 'lines',
                effect: { show: true, period: 4, trailLength: 0.32, color: '#fff', symbol: 'arrow', symbolSize: 5 },
                lineStyle: { color: '#00e5ff', width: 1.5, opacity: 0.38, curveness: 0.2 },
                data: normalLines,
                zlevel: 1
            },
            {
                name: 'AttackLines',
                type: 'lines',
                effect: { show: attackLines.length > 0, period: 2.2, trailLength: 0.55, color: '#ff4d4f', symbol: 'arrow', symbolSize: 6 },
                lineStyle: { color: '#ff4d4f', width: 2.1, opacity: 0.75, curveness: 0.16, shadowBlur: 18, shadowColor: 'rgba(255,77,79,0.45)' },
                data: attackLines,
                zlevel: 2
            }
        ]
    });

    // 地图渲染完成后，再自动弹出广州大学响应说明（更稳定）
    if (Date.now() < centerAlertUntilTs && lastCenterAlertText) {
        setTimeout(showCenterMapPopup, 50);
    }
}
updateRankAndMap();

// URL 触发一次（用户提交后跳转到平台页）
setTimeout(applyDslEventFromUrlOnce, 0);

// 初始化追溯链展示
setTimeout(() => { window.renderTraceChain && window.renderTraceChain(); }, 0);

setInterval(() => {
    monitoredNodes.forEach(node => {
        let change = (Math.random() - 0.5) * 0.05; 
        node.value = parseFloat(Math.min(Math.max(node.value + change, 0.01), 0.99).toFixed(2));
    });
    if(Math.random() < 0.2) { currentCriticalCount = Math.floor(Math.random() * 3); }
    updateRankAndMap();
}, 4000);

// DSL 事件轮询：普通用户共享/投毒 → 广州大学中心节点响应（演示）
setInterval(pollDslEvents, 1000);

// ============================================
// 3. 历史趋势
// ============================================
let historyDataCount = 100;
let historyX = [];
let historyY = [];

function generateDates(count) {
    let dates = [];
    for (let i = count - 1; i >= 0; i--) {
        const d = new Date();
        d.setDate(d.getDate() - i);
        dates.push((d.getMonth() + 1) + '-' + d.getDate());
    }
    return dates;
}

function generateData(count) {
    return Array.from({length: count}, () => Math.floor(Math.random() * 60 + 20));
}

function renderHistoryChart() {
    historyChart.setOption({
        grid: { left: '12%', right: '8%', bottom: '15%', top: '20%', containLabel: true },
        tooltip: {
            trigger: 'axis', backgroundColor: 'rgba(0,0,0,0.85)', borderColor: '#ff4d4f', borderWidth: 1, textStyle: { color: '#fff', fontSize: 12 },
            formatter: (params) => {
                return `${params[0].name}<br/><span style="display:inline-block;margin-right:5px;border-radius:50%;width:10px;height:10px;background-color:#ff4d4f;"></span>攻击拦截: <b style="color:#ff4d4f; font-size:14px">${params[0].value}</b>`;
            }
        },
        xAxis: { 
            type: 'category', data: historyX, boundaryGap: false,
            axisLine: { show: true, lineStyle: { color: 'rgba(0, 229, 255, 0.3)' } },
            axisTick: { show: false },
            axisLabel: { color: 'rgba(255,255,255,0.6)', fontSize: 10, fontFamily: 'Consolas', interval: historyDataCount > 14 ? 'auto' : 0 }
        },
        yAxis: { 
            show: true, type: 'value', min: 0, max: value => Math.ceil(value.max * 1.2),
            splitLine: { show: true, lineStyle: { type: 'dashed', color: 'rgba(255, 255, 255, 0.08)' } },
            axisLine: { show: false }, axisLabel: { color: 'rgba(255,255,255,0.4)', fontSize: 10 }
        },
        series: [{ 
            name: 'Attack Trend', data: historyY, type: 'line', smooth: true, symbol: 'circle', symbolSize: 6, showSymbol: false,
            lineStyle: { color: '#ff4d4f', width: 2.5, shadowColor: 'rgba(255, 77, 79, 0.5)', shadowBlur: 10 }, 
            itemStyle: { color: '#000', borderColor: '#ff4d4f', borderWidth: 2 },
            areaStyle: { color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [{offset: 0, color: 'rgba(255, 77, 79, 0.5)'}, {offset: 1, color: 'rgba(255, 77, 79, 0.0)'}]) },
            animationDuration: 1000, animationEasing: 'cubicOut' 
        }]
    });
}

function syncHistoryRangeUI(value) {
    const selectEl = document.getElementById('history-range');
    const sliderEl = document.getElementById('history-range-slider');
    const labelEl = document.getElementById('history-range-label');
    if (selectEl) selectEl.value = String(value);
    if (sliderEl) sliderEl.value = String(value);
    if (labelEl) labelEl.textContent = String(value);
}

function clampHistoryCount(n) {
    const v = parseInt(n, 10);
    if (Number.isNaN(v)) return 100;
    return Math.max(10, Math.min(10000, v));
}

let historyTickTimer = null;
function historyTickDelayMs() {
    // 展示点越多，数组 shift/push 成本越高，延迟适当放大
    if (historyDataCount >= 8000) return 7000;
    if (historyDataCount >= 3000) return 5000;
    if (historyDataCount >= 1500) return 4000;
    return 3000;
}

function startHistoryTick() {
    if (historyTickTimer) window.clearInterval(historyTickTimer);
    historyTickTimer = window.setInterval(() => {
        if (!historyX.length || !historyY.length) return;
        let lastDateStr = historyX[historyX.length - 1];
        let [m, d] = lastDateStr.split('-').map(Number);
        let nextDate = new Date();
        nextDate.setMonth(m - 1);
        nextDate.setDate(d + 1);
        let nextDateStr = (nextDate.getMonth() + 1) + '-' + nextDate.getDate();
        historyX.shift(); historyX.push(nextDateStr);
        let lastVal = historyY[historyY.length - 1];
        let change = (Math.random() - 0.5) * 30;
        let nextVal = Math.max(10, Math.floor(lastVal + change));
        historyY.shift(); historyY.push(nextVal);
        renderHistoryChart();
    }, historyTickDelayMs());
}

window.updateHistoryRange = function(value) {
    historyDataCount = clampHistoryCount(value);
    historyX = generateDates(historyDataCount);
    historyY = generateData(historyDataCount);
    syncHistoryRangeUI(historyDataCount);
    renderHistoryChart();
    startHistoryTick();
};

updateHistoryRange(100);

// ============================================
// 4. 算力监控
// ============================================
let currentLoad = 85.0;
function renderResourceChart() {
    resourceChart.setOption({
        series: [
            {
                type: 'gauge', radius: '100%', startAngle: 180, endAngle: 0, min: 0, max: 100, splitNumber: 25,
                center: ['50%', '60%'],
                axisLine: { show: false }, axisTick: { show: true, length: 3, lineStyle: { color: 'rgba(0, 229, 255, 0.4)', width: 1 } },
                splitLine: { show: false }, axisLabel: { show: false }, detail: { show: false }, pointer: { show: false }, data: [] 
            },
            {
                type: 'gauge', startAngle: 180, endAngle: 0, radius: '85%', min: 0, max: 100,
                center: ['50%', '60%'],
                itemStyle: { color: new echarts.graphic.LinearGradient(0, 0, 1, 0, [{offset: 0, color: '#00e5ff'}, {offset: 1, color: '#2979ff'}]), shadowColor: 'rgba(0, 229, 255, 0.8)', shadowBlur: 10 },
                progress: { show: true, width: 12, roundCap: true }, pointer: { show: false },
                axisLine: { lineStyle: { width: 12, color: [[1, 'rgba(0, 30, 60, 0.5)']] } },
                axisTick: { show: false }, splitLine: { show: false }, axisLabel: { show: false },
                title: { show: true, offsetCenter: [0, '35%'], color: '#00e5ff', fontSize: 12 },
                detail: { valueAnimation: true, fontSize: 32, offsetCenter: [0, '-15%'], formatter: '{value}%', color: '#fff', fontFamily: 'Consolas', textShadowColor: '#00e5ff', textShadowBlur: 8, fontWeight: 'bold' },
                data: [{ value: currentLoad, name: 'GPU Load' }]
            }
        ]
    });
}
renderResourceChart();
setInterval(() => { 
    let change = (Math.random() - 0.5) * 4; 
    currentLoad = +(Math.max(60, Math.min(99, currentLoad + change)).toFixed(1));
    renderResourceChart(); 
}, 2000);

// 额外：为“全局模型精度”补一个微型 Gauge（不改 HTML 结构，运行时插入）
let accGauge = null;
let accGaugeEl = null;
function ensureAccGauge() {
    if (accGauge) return;
    const accTextEl = document.getElementById('val-acc');
    const box = accTextEl?.closest('.indicator-box');
    if (!accTextEl || !box || typeof echarts === 'undefined') return;
    box.style.position = 'relative';
    accGaugeEl = document.createElement('div');
    accGaugeEl.id = 'accGauge';
    accGaugeEl.style.position = 'absolute';
    accGaugeEl.style.left = '10px';
    accGaugeEl.style.right = '10px';
    accGaugeEl.style.bottom = '8px';
    accGaugeEl.style.height = '48px';
    accGaugeEl.style.pointerEvents = 'none';
    box.appendChild(accGaugeEl);
    accGauge = echarts.init(accGaugeEl);
    accGauge.setOption({
        series: [{
            type: 'gauge',
            startAngle: 180,
            endAngle: 0,
            radius: '95%',
            center: ['50%', '65%'],
            min: 90,
            max: 100,
            splitNumber: 5,
            axisLine: { lineStyle: { width: 8, color: [[1, 'rgba(255,255,255,0.10)']] } },
            progress: { show: true, width: 8, roundCap: true, itemStyle: { color: '#00e5ff' } },
            pointer: { show: false },
            axisTick: { show: false },
            splitLine: { show: false },
            axisLabel: { show: false },
            title: { show: false },
            detail: { show: false },
            data: [{ value: 98.4 }]
        }]
    });
}

// ============================================
// 5. 训练状态与饼图
// ============================================
const roundsArr = Array.from({length: 20}, (_, i) => `R${i*50}`);
const accData = Array.from({length: 20}, (_, i) => 80 + Math.log(i+1)*5 + Math.random());
const lossDataArr = Array.from({length: 20}, (_, i) => 2.0 - Math.log(i+1)*0.4 + Math.random()*0.1);
trainingChart.setOption({
    grid: { left: '5%', right: '5%', bottom: '10%', top: '25%', containLabel: true },
    tooltip: { trigger: 'axis' },
    legend: { data: ['Accuracy', 'Loss'], textStyle: { color: '#fff' }, top: 0 },
    xAxis: { type: 'category', data: roundsArr, axisLine: { lineStyle: { color: '#555' } } },
    yAxis: [
        { type: 'value', min: 70, max: 100, splitLine: { show: false }, axisLabel: { color: '#00e5ff' } },
        { type: 'value', min: 0, max: 3, splitLine: { show: false }, axisLabel: { color: '#ff4d4f' } }
    ],
    series: [
        {
            name: 'Accuracy',
            type: 'line',
            smooth: true,
            data: accData,
            itemStyle: { color: '#00e5ff' },
            markLine: {
                symbol: ['none', 'none'],
                label: {
                    show: true,
                    formatter: '⚠️ 投毒攻击介入',
                    color: '#ffd666',
                    fontSize: 11,
                    backgroundColor: 'rgba(0,0,0,0.55)',
                    borderColor: 'rgba(255,214,102,0.55)',
                    borderWidth: 1,
                    padding: [3, 8],
                    borderRadius: 4
                },
                lineStyle: { type: 'dashed', color: 'rgba(255,214,102,0.75)', width: 1.5 },
                data: []
            }
        },
        { name: 'Loss', type: 'line', yAxisIndex: 1, smooth: true, data: lossDataArr, itemStyle: { color: '#ff4d4f' } }
    ]
});

function updateTrainingMarkLineFromDsl(evt) {
    try {
        if (!evt || !evt.poisoned) {
            trainingChart.setOption({ series: [{ name: 'Accuracy', markLine: { data: [] } }] });
            return;
        }
        // 用一个固定轮次做“攻击介入”标记（与大屏展示一致，避免每次刷新漂移）
        const xAxis = roundsArr.includes('R150') ? 'R150' : roundsArr[Math.min(3, roundsArr.length - 1)];
        trainingChart.setOption({
            series: [{
                name: 'Accuracy',
                markLine: { data: [{ xAxis }] }
            }]
        });
    } catch (e) {}
}

function getGradient(color1, color2) { return new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: color1 }, { offset: 1, color: color2 }]); }
let pieData = [
    { value: 35, name: '标签翻转', itemStyle: { color: getGradient('#ff4d4f', '#ff7875') } }, 
    { value: 25, name: '后门攻击', itemStyle: { color: getGradient('#ffd666', '#fff566') } }, 
    { value: 35, name: '梯度投毒', itemStyle: { color: getGradient('#a855f7', '#d8b4fe') } }
];
riskPieChart.setOption({
    title: [{ text: '捕获攻击类型', left: 'center', top: '5%', textStyle: { color: '#00e5ff', fontSize: 12, fontWeight: 'normal' } }, { text: 'Total\n100%', left: 'center', top: 'center', textStyle: { color: '#fff', fontSize: 14, fontWeight: 'bold', fontFamily: 'Consolas' } }],
    series: [{ name: '攻击分布', type: 'pie', radius: ['50%', '75%'], center: ['50%', '55%'], itemStyle: { borderRadius: 5, borderColor: '#051222', borderWidth: 3 }, label: { show: true, color: '#fff', fontSize: 10 }, data: pieData }]
});

// ============================================
// 实时梯度检测流水 [逻辑优化：自然逐条弹出]
// ============================================
function addLog() {
    const logBox = document.getElementById("log");
    
    // 初始化标题和容器
    if (!document.getElementById("log-title")) {
        const titleDiv = document.createElement("div");
        titleDiv.id = "log-title";
        titleDiv.style.display = "flex";
        titleDiv.style.alignItems = "center";
        titleDiv.style.marginBottom = "15px";
        titleDiv.style.paddingLeft = "5px";
        titleDiv.innerHTML = `
            <div style="width:4px; height:18px; background:#00e5ff; margin-right:10px; box-shadow:0 0 8px #00e5ff;"></div>
            <span style="color:#00e5ff; font-size:16px; font-weight:bold; letter-spacing:1px;">实时梯度检测流水</span>
        `;
        logBox.appendChild(titleDiv);
        
        const container = document.createElement("div");
        container.id = "log-container";
        container.style.height = "520px"; 
        container.style.overflow = "hidden";
        logBox.appendChild(container);
    }

    const logContainer = document.getElementById("log-container");
    const msgs = [ 
        { text: "数据投毒成功过滤", type: "success" },
        { text: "检测到中毒梯度", type: "warn" },
        { text: "后门触发器激活", type: "danger" }, 
        { text: "标签翻转攻击", type: "danger" }, 
        { text: "节点通信延迟", type: "normal" }, 
        { text: "梯度聚合完成", type: "normal" }
    ];

    const now = new Date();
    const timeStr = `[${now.getHours().toString().padStart(2,'0')}:${now.getMinutes().toString().padStart(2,'0')}:${now.getSeconds().toString().padStart(2,'0')}]`;
    const msgObj = msgs[Math.floor(Math.random()*msgs.length)];
    
    const div = document.createElement("div");
    div.style.display = "flex";
    div.style.alignItems = "center";
    div.style.marginBottom = "10px";
    div.style.fontSize = "13px";
    div.style.fontFamily = "'Consolas', monospace";
    // 添加简单的淡入动画效果
    div.style.opacity = "0";
    div.style.transition = "opacity 0.5s ease";

    let dotColor, textColor;
    if (msgObj.type === 'danger') { dotColor = '#ff4d4f'; textColor = '#ff4d4f'; } 
    else if (msgObj.type === 'warn') { dotColor = '#ffd666'; textColor = '#ffd666'; } 
    else if (msgObj.type === 'success') { dotColor = '#52c41a'; textColor = '#52c41a'; } 
    else { dotColor = '#00e5ff'; textColor = '#888'; }

    div.innerHTML = `
        <div style="width:6px; height:6px; border-radius:50%; background:${dotColor}; box-shadow:0 0 6px ${dotColor}; margin-right:12px; flex-shrink:0;"></div>
        <span style="color:#00e5ff; margin-right:12px; font-weight:bold;">${timeStr}</span>
        <span style="color:${textColor}; font-weight:bold;">${msgObj.text}</span>
    `;

    logContainer.prepend(div);
    // 强制重绘以触发 transition
    setTimeout(() => { div.style.opacity = "1"; }, 10);

    if (logContainer.children.length > 22) logContainer.removeChild(logContainer.lastChild);
}

// 修改点：不再使用循环瞬间生成多条
// 只在页面加载 500ms 后启动定时器，让流水从第 1 条开始自然生长
setTimeout(() => {
    addLog(); // 第一条
    setInterval(addLog, 2000); // 随后每 2 秒自然生长一条
}, 500);

// ============================================
// 统计数值更新
// ============================================
let globalRound = 1024;
let globalIntercept = 2756;
let globalAcc = 98.4;
setInterval(() => {
    globalRound++;
    const roundEl = document.getElementById('val-round');
    if (roundEl) { roundEl.innerText = '#' + globalRound.toLocaleString(); pulseValue(roundEl); }
    let increment = Math.floor(Math.random() * 3);
    if (currentCriticalCount >= 2) increment += 10;
    globalIntercept += increment;
    const interceptEl = document.getElementById('val-intercept');
    if (interceptEl) { interceptEl.innerText = globalIntercept.toLocaleString(); pulseValue(interceptEl); }
    let accChange = (Math.random() - 0.5) * 0.1; 
    globalAcc = Math.max(97.0, Math.min(99.9, globalAcc + (currentCriticalCount >= 2 ? -0.1 : 0.02)));
    const accEl = document.getElementById('val-acc');
    if (accEl) { accEl.innerHTML = globalAcc.toFixed(1) + '<small>%</small>'; pulseValue(accEl); }
}, 4000);

setInterval(() => { document.getElementById("time").innerText = new Date().toLocaleString(); }, 1000);
let __dslResizeTimer = null;
window.addEventListener('resize', () => {
    if (__dslResizeTimer) clearTimeout(__dslResizeTimer);
    __dslResizeTimer = setTimeout(() => {
        [mapChart, rankChart, historyChart, trainingChart, resourceChart, riskPieChart].forEach(c => {
            try { c && c.resize && c.resize(); } catch (e) {}
        });
    }, 100);
});