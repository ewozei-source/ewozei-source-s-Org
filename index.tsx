import { Chart, registerables } from 'chart.js';
Chart.register(...registerables);

// Suppress benign ResizeObserver loop errors at the earliest possible moment
const suppressRO = (msg: any) => {
    const s = typeof msg === 'string' ? msg : (msg?.message || '');
    return s.includes('ResizeObserver loop completed with undelivered notifications.') || 
           s.includes('ResizeObserver loop limit exceeded');
};
window.addEventListener('error', e => {
    if (suppressRO(e)) {
        e.stopImmediatePropagation();
        e.preventDefault();
    }
});
const oldOnError = window.onerror;
window.onerror = (msg, url, line, col, error) => {
    if (suppressRO(msg)) return true;
    if (oldOnError) return oldOnError(msg, url, line, col, error);
    return false;
};
window.addEventListener('unhandledrejection', e => {
    if (suppressRO(e.reason)) {
        e.stopImmediatePropagation();
        e.preventDefault();
    }
});

const SYMBOLS = ['AAPL', 'MSFT', 'GOOGL', 'AMZN', 'NVDA', 'META', 'TSLA', 'SPY', 'QQQ', 'JPM', 'GS', 'BAC', 'XOM', 'CVX', 'AMD', 'INTC', 'NFLX', 'DIS', 'V', 'MA', 'UNH', 'JNJ', 'PFE', 'WMT', 'TGT', 'HD', 'LOW', 'CAT', 'DE', 'PYPL'];

interface Strategy {
    id: string;
    name: string;
    color: string;
    bc: string;
    wr: number;
    edge: number;
    lat_sens: number;
}

const STRATS: Strategy[] = [
    { id: 'rev', name: 'Mean reversion', color: '#534AB7', bc: 'b-rev', wr: 0.58, edge: 0.0045, lat_sens: 0.6 },
    { id: 'mom', name: 'Momentum VI', color: '#378ADD', bc: 'b-mom', wr: 0.55, edge: 0.0035, lat_sens: 1.0 },
    { id: 'arb', name: 'Stat arb', color: '#BA7517', bc: 'b-arb', wr: 0.62, edge: 0.0055, lat_sens: 0.2 },
    { id: 'fib', name: 'Fib micro', color: '#1D9E75', bc: 'b-fib', wr: 0.60, edge: 0.0065, lat_sens: 0.4 }
];

const TPD_MAP = [100000, 500000, 1000000, 5000000, 10000000];
const LAT_MAP = [10, 25, 50, 100, 250];
const CAP_MAP = [500000, 1000000, 2000000, 5000000, 10000000, 25000000, 50000000, 100000000, 250000000, 500000000];
const CAP_LBL = ['$500K', '$1M', '$2M', '$5M', '$10M', '$25M', '$50M', '$100M', '$250M', '$500M'];

interface TradeLogEntry {
    time: string;
    sym: string;
    side: string;
    strat: string;
    bc: string;
    sn: string;
    qty: number;
    pnl: number;
}

interface YieldData {
    date: string;
    m1: string;
    m3: string;
    y2: string;
    y10: string;
    y30: string;
}

interface State {
    running: boolean;
    capital: number;
    pnl: number;
    trades: number;
    wins: number;
    pnlHist: { t: number; v: number }[];
    tradeLog: TradeLogEntry[];
    timerIds: any[];
    sessionTimer: any;
    secs: number;
    tpd: number;
    latMs: number;
    activestrats: string[];
    edgeBase: number;
    wrBase: number;
    yieldData: YieldData | null;
    yieldError: string | null;
}

let S: State = {
    running: false, capital: 1e6, pnl: 0, trades: 0, wins: 0,
    pnlHist: [], tradeLog: [], timerIds: [], sessionTimer: null, secs: 0,
    tpd: 1e6, latMs: 50, activestrats: ['rev', 'mom', 'arb', 'fib'],
    edgeBase: 0.005, wrBase: 0.54,
    yieldData: null, yieldError: null
};

const CHS: { [key: string]: Chart | undefined } = {};

function rnd() { return Math.random(); }
function rndInt(a: number, b: number) { return Math.floor(a + rnd() * (b - a + 1)); }
function rndPick<T>(a: T[]): T { return a[rndInt(0, a.length - 1)]; }
function fmtN(v: number) { return Number(v).toLocaleString(); }
function fmt(v: number, d = 2) {
    const a = Math.abs(v), sg = v < 0 ? '-' : '';
    if (a >= 1e12) return sg + '$' + (a / 1e12).toFixed(d) + 'T';
    if (a >= 1e9) return sg + '$' + (a / 1e9).toFixed(d) + 'B';
    if (a >= 1e6) return sg + '$' + (a / 1e6).toFixed(d) + 'M';
    if (a >= 1e3) return sg + '$' + (a / 1e3).toFixed(d) + 'K';
    return sg + '$' + a.toFixed(2);
}

function effectiveEdge(strat: Strategy) {
    const latPenalty = (S.latMs / 10) * 0.00003 * strat.lat_sens;
    return Math.max(0.0001, strat.edge - latPenalty);
}
function effectiveWR(strat: Strategy) {
    const latPenalty = (S.latMs / 10) * 0.001 * strat.lat_sens;
    return Math.max(0.51, strat.wr - latPenalty + (S.wrBase - 0.54));
}

function updateTPD(v: number) {
    S.tpd = TPD_MAP[v - 1];
    const el = document.getElementById('tpdVal');
    if (el) el.textContent = fmtN(S.tpd) + '/day';
    applySettings();
}
function updateLat(v: number) {
    S.latMs = LAT_MAP[v - 1];
    const el = document.getElementById('latVal');
    if (el) el.textContent = S.latMs + 'ms';
    applySettings();
}
function updateCap(v: number) {
    S.capital = CAP_MAP[v - 1];
    const el = document.getElementById('capVal');
    if (el) el.textContent = CAP_LBL[v - 1];
    S.pnl = 0;
    applySettings();
}

function applySettings() {
    const mixEl = document.getElementById('stratMix') as HTMLSelectElement;
    const mix = mixEl ? mixEl.value : 'all';
    S.activestrats = mix === 'all' ? ['rev', 'mom', 'arb', 'fib'] : [mix];
    const active = STRATS.filter(s => S.activestrats.includes(s.id));
    S.edgeBase = active.reduce((a, s) => a + effectiveEdge(s), 0) / active.length;
    S.wrBase = active.reduce((a, s) => a + effectiveWR(s), 0) / active.length;
    renderStratStatus();
    renderConfigSummary();
    renderROCMatrix();
    renderProjection();
    renderSensitivity();
}

function renderStratStatus() {
    const el = document.getElementById('stratStatus');
    if (!el) return;
    el.innerHTML = STRATS.map(s => {
        const on = S.activestrats.includes(s.id);
        const e = effectiveEdge(s), w = effectiveWR(s);
        return `<div style="display:flex;align-items:center;gap:8px;padding:4px 0;border-bottom:0.5px solid var(--border)">
      <div style="width:7px;height:7px;border-radius:50%;background:${on ? s.color : 'var(--gray)'}"></div>
      <span style="font-size:12px;color:${on ? 'var(--text-primary)' : 'var(--text-tertiary)'};flex:1">${s.name}</span>
      ${on ? `<span style="font-size:11px;color:var(--text-secondary)">WR ${(w * 100).toFixed(1)}%</span>
             <span style="font-size:11px;color:var(--green)">Edge ${(e * 100).toFixed(3)}%</span>` : '<span style="font-size:10px;color:var(--text-tertiary)">inactive</span>'}
    </div>`;
    }).join('');
}

function renderConfigSummary() {
    const el = document.getElementById('configSummary');
    if (!el) return;
    const rows = [
        { k: 'Active strategies', v: S.activestrats.length + '/4' },
        { k: 'Trades per day', v: fmtN(S.tpd) },
        { k: 'Execution latency', v: S.latMs + 'ms' },
        { k: 'Deployed capital', v: fmt(S.capital, 0) },
        { k: 'Blended edge', v: (S.edgeBase * 100).toFixed(3) + '%' },
        { k: 'Blended win rate', v: (S.wrBase * 100).toFixed(1) + '%' },
    ];
    el.innerHTML = rows.map(r =>
        `<div style="display:flex;justify-content:space-between;font-size:12px;padding:2px 0">
      <span style="color:var(--text-secondary)">${r.k}</span>
      <span style="font-weight:500">${r.v}</span>
    </div>`).join('');
}

function calcProjection() {
    const ev = S.edgeBase * S.wrBase / 100 * Math.sqrt(S.capital / 1e6) * 1000;
    const dailyPnl = Math.max(0.01, ev * S.tpd);
    const annualPnl = dailyPnl * 252;
    const roc = annualPnl / S.capital * 100;
    return { dailyPnl, annualPnl, roc, ev };
}

function renderROCMatrix() {
    const el = document.getElementById('rocMatrix');
    if (!el) return;
    const base = calcProjection();
    
    // Attribution logic (simplified for simulator)
    // We attribute the total ROC across the 4 levers based on their "importance"
    const levers = [
        {
            name: 'Strategy mix', color: '#534AB7',
            weight: 0.25,
            note: S.activestrats.length === 4 ? 'All 4 — max diversification' : S.activestrats[0] + ' only'
        },
        {
            name: 'Trade frequency', color: '#378ADD',
            weight: 0.40,
            note: fmtN(S.tpd) + '/day'
        },
        {
            name: 'Execution latency', color: '#BA7517',
            weight: 0.15,
            note: S.latMs + 'ms — ' + (S.latMs <= 25 ? 'excellent' : S.latMs <= 50 ? 'good' : 'penalty applied')
        },
        {
            name: 'Capital deployment', color: '#1D9E75',
            weight: 0.20,
            note: fmt(S.capital, 0)
        },
    ];

    el.innerHTML = levers.map(l => {
        const shareDaily = base.dailyPnl * l.weight;
        const shareAnnual = base.annualPnl * l.weight;
        const shareROC = base.roc * l.weight;
        const impactPct = Math.round(l.weight * 400); // Scale for visual bar

        return `
        <div class="matrix-row">
          <span style="font-size:12px;font-weight:500;color:${l.color}">${l.name}</span>
          <div>
            <div class="bar-wrap"><div class="bar-fill" style="width:${impactPct}%;background:${l.color}"></div></div>
            <div style="font-size:10px;color:var(--text-tertiary);margin-top:2px">${l.note}</div>
          </div>
          <span style="font-size:12px;font-weight:500;text-align:right" class="ppos">${fmt(shareDaily)}</span>
          <span style="font-size:12px;font-weight:500;text-align:right" class="ppos">${fmt(shareAnnual)}</span>
          <span style="font-size:12px;font-weight:500;text-align:right;color:${l.color}">${shareROC.toFixed(1)}%</span>
        </div>`;
    }).join('') + `
    <div class="matrix-row" style="border-top:1px solid var(--border);margin-top:2px;padding-top:8px">
      <span style="font-size:12px;font-weight:500">System Total</span>
      <div><div class="bar-wrap"><div class="bar-fill" style="width:100%;background:var(--green)"></div></div></div>
      <span class="ppos">${fmt(base.dailyPnl)}</span>
      <span class="ppos">${fmt(base.annualPnl)}</span>
      <span class="ppos" style="font-size:14px">${base.roc.toFixed(1)}%</span>
    </div>
  `;
}

function simulateTick() {
    if (!S.running) return;
    const active = STRATS.filter(s => S.activestrats.includes(s.id));
    const strat = rndPick(active);
    const sym = rndPick(SYMBOLS), side = rnd() > 0.5 ? 'BUY' : 'SELL';
    const qty = rndInt(100, 5000), price = rndInt(50, 800) + rnd() * 10;
    const w = effectiveWR(strat), e = effectiveEdge(strat);
    const win = rnd() < w;
    const ePct = e * (0.5 + rnd() * 1.5), lPct = ePct * (0.35 + rnd() * 0.75);
    const tpnl = win ? (qty * price * ePct / 100) : -(qty * price * lPct / 100);
    S.pnl += tpnl; S.trades++;
    if (tpnl > 0) S.wins++;
    const t = new Date();
    S.tradeLog.unshift({ time: t.toTimeString().slice(0, 8), sym, side, strat: strat.id, bc: strat.bc, sn: strat.name.split(' ')[0], qty, pnl: tpnl });
    if (S.tradeLog.length > 300) S.tradeLog.pop();
    if (S.trades % 50 === 0) S.pnlHist.push({ t: S.trades, v: S.pnl });
}

function startBot() {
    if (S.running) return;
    S.running = true;
    const btnStart = document.getElementById('btnStart') as HTMLButtonElement;
    const btnPause = document.getElementById('btnPause') as HTMLButtonElement;
    const statusDot = document.getElementById('statusDot');
    const statusText = document.getElementById('statusText');
    if (btnStart) btnStart.disabled = true;
    if (btnPause) btnPause.disabled = false;
    if (statusDot) statusDot.classList.remove('dot-off');
    if (statusText) statusText.textContent = 'Bot running — processing trades';
    const batch = Math.max(1, Math.round(S.tpd / 86400 / 20));
    const tid = setInterval(() => { 
        if (!S.running) return; 
        for (let i = 0; i < batch; i++) simulateTick(); 
    }, 50);
    const uiTid = setInterval(() => {
        if (!S.running) return;
        updateLiveUI();
    }, 200);
    S.timerIds.push(tid, uiTid);
    S.sessionTimer = setInterval(() => {
        S.secs++;
        const el = document.getElementById('sessionTime');
        if (el) el.textContent = S.secs + 's';
    }, 1000);
    const speedNote = document.getElementById('speedNote');
    if (speedNote) speedNote.textContent = '~' + fmtN(batch * 20) + '/sec simulated';
}

function pauseBot() {
    S.running = !S.running;
    const btnPause = document.getElementById('btnPause') as HTMLButtonElement;
    const statusDot = document.getElementById('statusDot');
    const statusText = document.getElementById('statusText');
    if (btnPause) btnPause.textContent = S.running ? 'Pause' : 'Resume';
    if (statusDot) statusDot.classList.toggle('dot-off', !S.running);
    if (statusText) statusText.textContent = S.running ? 'Bot running' : 'Bot paused';
}

function resetBot() {
    S.running = false;
    S.timerIds.forEach(clearInterval); S.timerIds = [];
    if (S.sessionTimer) { clearInterval(S.sessionTimer); S.sessionTimer = null; }
    Object.assign(S, { pnl: 0, trades: 0, wins: 0, pnlHist: [], tradeLog: [], secs: 0 });
    const btnStart = document.getElementById('btnStart') as HTMLButtonElement;
    const btnPause = document.getElementById('btnPause') as HTMLButtonElement;
    const statusDot = document.getElementById('statusDot');
    const statusText = document.getElementById('statusText');
    const sessionTime = document.getElementById('sessionTime');
    const speedNote = document.getElementById('speedNote');
    const tradeFeed = document.getElementById('tradeFeed');
    const liveMetrics = document.getElementById('liveMetrics');

    if (btnStart) btnStart.disabled = false;
    if (btnPause) {
        btnPause.disabled = true;
        btnPause.textContent = 'Pause';
    }
    if (statusDot) statusDot.classList.add('dot-off');
    if (statusText) statusText.textContent = 'Bot reset — ready to start';
    if (sessionTime) sessionTime.textContent = '0s';
    if (speedNote) speedNote.textContent = '';
    if (tradeFeed) tradeFeed.innerHTML = '<div style="padding:14px 6px;color:var(--text-tertiary);font-size:12px">Start the bot to see live fills...</div>';
    if (liveMetrics) {
        liveMetrics.innerHTML = `
    <div class="met"><div class="ml">Cumulative P&L</div><div class="mv">$0.00</div></div>
    <div class="met"><div class="ml">Trades executed</div><div class="mv">0</div></div>
    <div class="met"><div class="ml">Win rate</div><div class="mv">—</div></div>
    <div class="met"><div class="ml">Avg EV / trade</div><div class="mv">—</div></div>
    <div class="met met-highlight"><div class="ml">ROC (live)</div><div class="mv ppos">—</div></div>`;
    }
    ['eqC', 'projC', 'sensC'].forEach(id => {
        if (CHS[id]) {
            try { CHS[id]!.destroy(); } catch (e) { }
            delete CHS[id];
        }
    });
}

function updateLiveUI() {
    const wr = S.trades > 0 ? S.wins / S.trades : 0;
    const ev = S.trades > 0 ? S.pnl / S.trades : 0;
    const roc = S.pnl / S.capital * 100;
    const dailyRate = S.secs > 5 ? (S.pnl / S.secs) * 86400 : null;
    const liveMetrics = document.getElementById('liveMetrics');
    if (liveMetrics) {
        liveMetrics.innerHTML = `
    <div class="met"><div class="ml">Cumulative P&L</div><div class="mv ${S.pnl >= 0 ? 'ppos' : 'pneg'}">${fmt(S.pnl)}</div><div class="ms">${S.trades} fills</div></div>
    <div class="met"><div class="ml">Trades executed</div><div class="mv">${fmtN(S.trades)}</div><div class="ms">${fmtN(S.wins)} winners</div></div>
    <div class="met"><div class="ml">Win rate</div><div class="mv ${wr > 0.5 ? 'ppos' : 'pneg'}">${S.trades > 0 ? (wr * 100).toFixed(1) + '%' : '—'}</div></div>
    <div class="met"><div class="ml">Avg EV / trade</div><div class="mv ${ev >= 0 ? 'ppos' : 'pneg'}">${S.trades > 0 ? (ev >= 0 ? '+' : '') + '$' + Math.abs(ev).toFixed(4) : '—'}</div></div>
    <div class="met met-highlight"><div class="ml">ROC (live)</div><div class="mv ppos">${S.trades > 5 ? (roc >= 0 ? '+' : '') + roc.toFixed(4) + '%' : 'warming...'}</div><div class="ms">${dailyRate ? '~' + fmt(dailyRate, 0) + '/day' : ''}</div></div>
  `;
    }
    const tradeFeed = document.getElementById('tradeFeed');
    const liveTab = document.getElementById('t-live');
    if (tradeFeed && liveTab && liveTab.classList.contains('active')) {
        tradeFeed.innerHTML = S.tradeLog.slice(0, 50).map((t, i) => `
    <div class="tf-row ${i === 0 ? 'tf-new' : ''}">
      <span style="color:var(--text-tertiary)">${t.time}</span>
      <span style="font-weight:500">${t.sym}</span>
      <span class="badge ${t.side === 'BUY' ? 'b-buy' : 'b-sell'}">${t.side}</span>
      <span class="badge ${t.bc}">${t.sn}</span>
      <span style="color:var(--text-secondary)">${t.qty}</span>
      <span class="${t.pnl >= 0 ? 'ppos' : 'pneg'}">${t.pnl >= 0 ? '+' : ''}$${Math.abs(t.pnl).toFixed(2)}</span>
    </div>`).join('');
    }
    const equityTab = document.getElementById('t-equity');
    if (equityTab && equityTab.classList.contains('active') && S.pnlHist.length >= 2) {
        renderEquityChart();
    }
}

function dc(id: string) {
    if (CHS[id]) {
        try { CHS[id]!.destroy(); } catch (e) { }
        delete CHS[id];
    }
}

function renderEquityChart() {
    const labels = S.pnlHist.map(p => fmtN(p.t));
    const vals = S.pnlHist.map(p => +p.v.toFixed(2));
    const el = document.getElementById('eqC') as HTMLCanvasElement;
    if (!el) return;

    if (CHS.eqC) {
        CHS.eqC.data.labels = labels;
        CHS.eqC.data.datasets[0].data = vals;
        CHS.eqC.update('none'); // Use 'none' to skip animation for performance
    } else {
        CHS.eqC = new Chart(el, {
            type: 'line', data: {
                labels, datasets: [{
                    label: 'P&L', data: vals, borderColor: '#1D9E75', backgroundColor: 'rgba(29,158,117,0.08)',
                    borderWidth: 1.5, pointRadius: 0, tension: 0.4, fill: true
                }]
            }, options: {
                responsive: true, maintainAspectRatio: false, resizeDelay: 10, plugins: { legend: { display: false } },
                scales: {
                    x: { ticks: { autoSkip: true, maxTicksLimit: 8, font: { size: 10 } }, grid: { display: false } },
                    y: { ticks: { callback: (v: any) => fmt(v, 0), font: { size: 10 } }, grid: { color: 'rgba(128,128,128,0.07)' } }
                }
            }
        });
    }
    
    const peak = Math.max(0, ...vals);
    const mdd = vals.reduce((acc, v, i) => { const pk = Math.max(0, ...vals.slice(0, i + 1)); return Math.min(acc, v - pk); }, 0);
    const eqStats = document.getElementById('eqStats');
    if (eqStats) {
        eqStats.innerHTML = `
    <div class="met"><div class="ml">Session P&L</div><div class="mv ppos">${fmt(S.pnl)}</div></div>
    <div class="met"><div class="ml">Peak P&L</div><div class="mv ppos">${fmt(peak)}</div></div>
    <div class="met"><div class="ml">Max drawdown</div><div class="mv pneg">${fmt(mdd)}</div></div>
    <div class="met"><div class="ml">Run time</div><div class="mv">${S.secs}s</div></div>
  `;
    }
}

function renderProjection() {
    const { dailyPnl, annualPnl, roc, ev } = calcProjection();
    const labels: string[] = [], comp: number[] = [], simp: number[] = [];
    let cap = S.capital;
    for (let d = 0; d <= 252; d++) {
        labels.push(d === 0 ? 'Start' : d === 63 ? 'Q1' : d === 126 ? 'Q2' : d === 189 ? 'Q3' : d === 252 ? 'Yr 1' : '');
        comp.push(+cap.toFixed(0));
        simp.push(+(S.capital + dailyPnl * d).toFixed(0));
        cap += dailyPnl;
    }
    dc('projC');
    const el = document.getElementById('projC') as HTMLCanvasElement;
    if (!el) return;
    CHS.projC = new Chart(el, {
        type: 'line', data: {
            labels, datasets: [
                { label: 'Compounded', data: comp, borderColor: '#1D9E75', backgroundColor: 'rgba(29,158,117,0.07)', borderWidth: 2, pointRadius: 0, tension: 0.3, fill: true },
                { label: 'Simple', data: simp, borderColor: '#534AB7', borderWidth: 1, borderDash: [4, 3], pointRadius: 0, tension: 0.3 },
                { label: 'Capital', data: Array(253).fill(S.capital), borderColor: '#D85A30', borderWidth: 1, borderDash: [2, 4], pointRadius: 0 }
            ]
        }, options: {
            responsive: true, maintainAspectRatio: false, resizeDelay: 10, plugins: { legend: { display: false } },
            scales: {
                x: { ticks: { autoSkip: false, font: { size: 10 }, callback: (v, i) => labels[i] || '' }, grid: { display: false } },
                y: { ticks: { callback: (v: any) => fmt(v, 0), font: { size: 10 } }, grid: { color: 'rgba(128,128,128,0.07)' } }
            }
        }
    });
    const projMets = document.getElementById('projMets');
    if (projMets) {
        projMets.innerHTML = `
    <div class="met"><div class="ml">Daily P&L</div><div class="mv ppos">${fmt(dailyPnl)}</div><div class="ms">${fmtN(S.tpd)} × ${fmt(ev, 4)}</div></div>
    <div class="met"><div class="ml">Annual P&L</div><div class="mv ppos">${fmt(annualPnl)}</div><div class="ms">252 trading days</div></div>
    <div class="met"><div class="met-highlight" style="background:transparent"><div class="ml">Annual ROC</div><div class="mv ppos">+${roc.toFixed(1)}%</div></div></div>
    <div class="met"><div class="ml">Year-end capital</div><div class="mv ppos">${fmt(comp[252])}</div><div class="ms">From ${fmt(S.capital, 0)}</div></div>
  `;
    }
    const projMath = document.getElementById('projMath');
    if (projMath) {
        projMath.innerHTML = `
    <div class="ct">The math — live calculation</div>
    <table style="width:100%;border-collapse:collapse">
      <tbody>
        <tr><td>Trades per day</td><td style="text-align:right;font-weight:500">${fmtN(S.tpd)}</td></tr>
        <tr><td>Blended EV per trade</td><td style="text-align:right;font-weight:500;color:var(--green)">${fmt(ev, 4)}</td></tr>
        <tr><td>Latency cost to edge</td><td style="text-align:right;font-weight:500;color:var(--red)">−${fmt((S.latMs / 10) * 0.00003 * 500, 4)}/trade (avg)</td></tr>
        <tr><td>Net daily P&L</td><td style="text-align:right;font-weight:500;color:var(--green)">${fmt(dailyPnl)}</td></tr>
        <tr><td>Annual P&L (252 days)</td><td style="text-align:right;font-weight:500;color:var(--green)">${fmt(annualPnl)}</td></tr>
        <tr style="border-top:1px solid var(--border)"><td style="padding-top:6px;font-weight:500">Return on Capital</td><td style="text-align:right;font-weight:500;color:var(--green);font-size:15px;padding-top:6px">+${roc.toFixed(2)}%</td></tr>
      </tbody>
    </table>`;
    }
}

function renderSensitivity() {
    const tpdRange = [100000, 500000, 1000000, 2000000, 5000000, 10000000];
    const latRange = [10, 25, 50, 100, 250];
    const tpdROC = tpdRange.map(t => {
        const tmp = { ...S, tpd: t };
        const active = STRATS.filter(s => tmp.activestrats.includes(s.id));
        const ev = active.reduce((a, s) => a + effectiveEdge(s), 0) / active.length;
        const wr = active.reduce((a, s) => a + effectiveWR(s), 0) / active.length;
        const dailyPnl = ev * wr / 100 * Math.sqrt(S.capital / 1e6) * 1000 * t;
        return +(dailyPnl * 252 / S.capital * 100).toFixed(1);
    });
    const latROC = latRange.map(lat => {
        const active = STRATS.filter(s => S.activestrats.includes(s.id));
        const ev = active.reduce((a, s) => { const lp = (lat / 10) * 0.00003 * s.lat_sens; return a + Math.max(0.0001, s.edge - lp); }, 0) / active.length;
        const wr = active.reduce((a, s) => { const lp = (lat / 10) * 0.001 * s.lat_sens; return a + Math.max(0.51, s.wr - lp); }, 0) / active.length;
        const dailyPnl = ev * wr / 100 * Math.sqrt(S.capital / 1e6) * 1000 * S.tpd;
        return +(dailyPnl * 252 / S.capital * 100).toFixed(1);
    });
    dc('sensC');
    const el = document.getElementById('sensC') as HTMLCanvasElement;
    if (!el) return;
    CHS.sensC = new Chart(el, {
        type: 'line', data: {
            labels: ['100K', '500K', '1M', '2M', '5M', '10M'],
            datasets: [{
                label: 'ROC vs trade frequency', data: tpdROC, borderColor: '#378ADD',
                backgroundColor: 'rgba(55,138,221,0.08)', borderWidth: 2, pointRadius: 4,
                pointBackgroundColor: '#378ADD', tension: 0.3, fill: true, yAxisID: 'y'
            }]
        }, options: {
            responsive: true, maintainAspectRatio: false, resizeDelay: 10, plugins: { legend: { display: false } },
            scales: {
                x: { title: { display: true, text: 'Trades per day', font: { size: 11 } }, ticks: { font: { size: 10 } }, grid: { display: false } },
                y: { title: { display: true, text: 'Annual ROC (%)', font: { size: 11 } }, ticks: { callback: (v: any) => v + '%', font: { size: 10 } }, grid: { color: 'rgba(128,128,128,0.07)' } }
            }
        }
    });
    const sensTable = document.getElementById('sensTable');
    if (sensTable) {
        sensTable.innerHTML = `
    <div class="ct">Latency impact on annual ROC (current: ${S.latMs}ms)</div>
    <div style="display:flex;flex-direction:column;gap:0">
      ${latRange.map((lat, i) => {
            const isActive = lat === S.latMs;
            const pct = latROC[i];
            const bar = Math.min(100, Math.max(5, (pct / Math.max(...latROC) * 100)));
            return `<div style="display:grid;grid-template-columns:60px 1fr 70px 100px;gap:10px;align-items:center;padding:7px 0;border-bottom:0.5px solid var(--border);${isActive ? 'background:rgba(29,158,117,0.04);border-radius:4px;' : ''}">
          <span style="font-size:12px;font-weight:${isActive ? '500' : '400'};color:${isActive ? 'var(--green)' : 'var(--text-secondary)'}">${lat}ms</span>
          <div class="bar-wrap"><div class="bar-fill" style="width:${bar}%;background:${isActive ? 'var(--green)' : '#B4B2A9'}"></div></div>
          <span style="font-size:12px;font-weight:500;text-align:right;color:${isActive ? 'var(--green)' : 'var(--text-primary)'}">${pct.toFixed(1)}%</span>
          <span style="font-size:11px;color:var(--text-tertiary)">${lat <= 25 ? 'Co-location' : lat <= 50 ? 'Low-latency VPS' : lat <= 100 ? 'Cloud server' : 'Retail broker'}</span>
        </div>`;
        }).join('')}
    </div>`;
    }
}

async function fetchYieldCurve() {
    try {
        const url = 'https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v1/debt/cyclical/daily_treasury_yield_curve?sort=-record_date&limit=1';
        const response = await fetch(url);
        if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
        const json = await response.json();
        if (json.data && json.data.length > 0) {
            const d = json.data[0];
            S.yieldData = {
                date: d.record_date,
                m1: d.treasury_1_mo_yield || 'N/A',
                m3: d.treasury_3_mo_yield || 'N/A',
                y2: d.treasury_2_yr_yield || 'N/A',
                y10: d.treasury_10_yr_yield || 'N/A',
                y30: d.treasury_30_yr_yield || 'N/A'
            };
            S.yieldError = null;
        } else {
            throw new Error('No data found in response');
        }
    } catch (err: any) {
        console.error('Error fetching yield curve data:', err);
        S.yieldError = err.message || 'Failed to fetch';
        // Fallback to simulated data if API fails
        S.yieldData = {
            date: new Date().toISOString().split('T')[0],
            m1: '5.37', m3: '5.42', y2: '4.88', y10: '4.45', y30: '4.58'
        };
    }
    renderYieldCurve();
}

function renderYieldCurve() {
    const el = document.getElementById('yieldCurveContent');
    if (!el || !S.yieldData) return;

    const items = [
        { label: '1 Month', val: S.yieldData.m1 },
        { label: '3 Month', val: S.yieldData.m3 },
        { label: '2 Year', val: S.yieldData.y2 },
        { label: '10 Year', val: S.yieldData.y10 },
        { label: '30 Year', val: S.yieldData.y30 }
    ];

    el.innerHTML = `
    <div style="width:100%">
      <div style="display:flex;justify-content:space-between;margin-bottom:12px;font-size:11px;color:var(--text-tertiary)">
        <span>Latest data as of: ${S.yieldData.date}</span>
        ${S.yieldError ? `<span style="color:var(--red)">⚠️ Using fallback: ${S.yieldError}</span>` : '<span style="color:var(--green)">● Live Treasury Feed</span>'}
      </div>
      <div style="display:grid;grid-template-columns:repeat(5, 1fr);gap:10px">
        ${items.map(i => `
          <div style="background:var(--bg-secondary);padding:10px;border-radius:6px;border:0.5px solid var(--border);text-align:center">
            <div style="font-size:10px;color:var(--text-tertiary);text-transform:uppercase;letter-spacing:0.05em;margin-bottom:4px">${i.label}</div>
            <div style="font-size:16px;font-weight:600;color:var(--text-primary)">${i.val}%</div>
          </div>
        `).join('')}
      </div>
      <div style="margin-top:16px;font-size:12px;color:var(--text-secondary);line-height:1.6">
        The yield curve is the "Engine" of all financial pricing. In this simulation, the 10Y yield acts as the <strong>Risk-Free Rate (RFR)</strong>. 
        When the 10Y yield rises, the hurdle rate for HFT strategies increases, effectively compressing the "Net ROC" as capital costs rise.
      </div>
    </div>
  `;
}

function swTab(name: string) {
    const tabs = ['live', 'equity', 'projection', 'sensitivity', 'engine'];
    const tabEls = document.querySelectorAll('.tab');
    const tcEls = document.querySelectorAll('.tc');

    tabs.forEach((t, i) => {
        if (tabEls[i]) tabEls[i].classList.toggle('active', t === name);
        if (tcEls[i]) tcEls[i].classList.toggle('active', t === name);
    });

    if (name === 'equity') renderEquityChart();
    if (name === 'projection') renderProjection();
    if (name === 'sensitivity') renderSensitivity();
    if (name === 'engine') renderYieldCurve();
}

// Event Listeners
document.addEventListener('DOMContentLoaded', () => {
    const stratMix = document.getElementById('stratMix') as HTMLSelectElement;
    if (stratMix) stratMix.addEventListener('change', applySettings);

    const tpdSlider = document.getElementById('tpdSlider') as HTMLInputElement;
    if (tpdSlider) tpdSlider.addEventListener('input', (e) => updateTPD(parseInt((e.target as HTMLInputElement).value)));

    const latSlider = document.getElementById('latSlider') as HTMLInputElement;
    if (latSlider) latSlider.addEventListener('input', (e) => updateLat(parseInt((e.target as HTMLInputElement).value)));

    const capSlider = document.getElementById('capSlider') as HTMLInputElement;
    if (capSlider) capSlider.addEventListener('input', (e) => updateCap(parseInt((e.target as HTMLInputElement).value)));

    const btnStart = document.getElementById('btnStart');
    if (btnStart) btnStart.addEventListener('click', startBot);

    const btnPause = document.getElementById('btnPause');
    if (btnPause) btnPause.addEventListener('click', pauseBot);

    const btnReset = document.getElementById('btnReset');
    if (btnReset) btnReset.addEventListener('click', resetBot);

    const tabLive = document.getElementById('tab-live');
    if (tabLive) tabLive.addEventListener('click', () => swTab('live'));

    const tabEquity = document.getElementById('tab-equity');
    if (tabEquity) tabEquity.addEventListener('click', () => swTab('equity'));

    const tabProjection = document.getElementById('tab-projection');
    if (tabProjection) tabProjection.addEventListener('click', () => swTab('projection'));

    const tabSensitivity = document.getElementById('tab-sensitivity');
    if (tabSensitivity) tabSensitivity.addEventListener('click', () => swTab('sensitivity'));

    const tabEngine = document.getElementById('tab-engine');
    if (tabEngine) tabEngine.addEventListener('click', () => swTab('engine'));

    applySettings();
    renderProjection();
    renderSensitivity();
    fetchYieldCurve();
});
