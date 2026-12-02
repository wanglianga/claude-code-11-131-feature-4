import { useMemo } from 'react';
import { Studio } from '../state/studio';
import { useBrakingLab } from '../state/brakingLab';
import type { BrakingLab, BrakingSeed } from '../state/brakingLab';
import { ModalShell } from './Modals';
import { buildChainGraph } from '../engine/chains';
import type { Chain } from '../engine/chains';
import { COLORS } from '../engine/types';
import {
  BRAKING_PRESETS,
  PRESET_MID_CATCH,
  effectiveSpeed,
  formatConflict,
} from '../engine/braking';
import type { MicroFrame, TrainFrame } from '../engine/braking';

// ---------------- 几何常量 ----------------
const TRACK_P = 40; // 轨道视图每格像素
const TRACK_ML = 96;
const TRACK_TOP = 58;
const RAIL_Y = 104;
const TRACK_H = 196;

const BAND_P = 27; // 条带每格像素
const BAND_ML = 126;
const BAND_ROW_H = 32;
const BAND_TOP = 10;

function shortName(t: { label: string; id: string }): string {
  return t.label.replace(/（[^）]*）/g, '').replace(/\([^)]*\)/g, '').trim() || t.id;
}

function colorOf(color: string): { body: string; dark: string } {
  const c = COLORS[color as keyof typeof COLORS];
  return c ? { body: c.body, dark: c.dark } : { body: '#8b93a1', dark: '#565d6b' };
}

/** 轨道视图：把当前帧渲染到有向直轨 SVG */
function TrackView({ lab }: { lab: BrakingLab }) {
  const config = lab.liveConfig;
  const { viewFrame, prediction } = lab;
  const N = config.trackLength;
  const W = TRACK_ML + N * TRACK_P + 96;
  const cellLeft = (c: number) => TRACK_ML + (c - 1) * TRACK_P;
  const frame: MicroFrame | null = viewFrame;
  const problems = frame?.problems ?? [];
  const conflictCells = new Set<number>();
  for (const p of problems) for (const c of p.cells) conflictCells.add(c);
  const earliestRound = prediction.earliest?.round ?? null;

  return (
    <div className="blab-track-wrap">
      <svg className="blab-track-svg" viewBox={`0 0 ${W} ${TRACK_H}`} role="img" aria-label="有向直轨与列车微步位置">
        <defs>
          <marker id="blab-dir-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" fill="#38bdf8" />
          </marker>
        </defs>

        {/* 方向说明 */}
        <text x={TRACK_ML} y={24} className="blab-svg-title" fill="#9aa7c2" fontSize="12" fontWeight="700">
          有向直轨（不含道岔/挂脱）· 车头朝向 +x（右）· 格号即格坐标
        </text>
        <line x1={TRACK_ML} y1={40} x2={cellLeft(N) + TRACK_P - 4} y2={40} stroke="#38bdf8" strokeWidth="2.5" markerEnd="url(#blab-dir-arrow)" />

        {/* 轨床 / 枕木 / 双轨 */}
        <rect x={cellLeft(1)} y={RAIL_Y - 11} width={N * TRACK_P} height={22} rx={6} fill="#182238" stroke="#263049" />
        <line x1={cellLeft(1)} y1={RAIL_Y} x2={cellLeft(N) + TRACK_P} y2={RAIL_Y} stroke="#6e5136" strokeWidth="11" strokeDasharray="2.5 10" strokeLinecap="round" />
        <line x1={cellLeft(1)} y1={RAIL_Y - 6} x2={cellLeft(N) + TRACK_P} y2={RAIL_Y - 6} stroke="#8b93a1" strokeWidth="2.4" />
        <line x1={cellLeft(1)} y1={RAIL_Y + 6} x2={cellLeft(N) + TRACK_P} y2={RAIL_Y + 6} stroke="#8b93a1" strokeWidth="2.4" />

        {/* 格线与格号 */}
        {Array.from({ length: N }, (_, i) => i + 1).map((c) => (
          <g key={`cell-${c}`}>
            <line x1={cellLeft(c)} y1={RAIL_Y + 15} x2={cellLeft(c)} y2={RAIL_Y + 21} stroke="#3a4763" strokeWidth="1.5" />
            <text x={cellLeft(c) + TRACK_P / 2} y={RAIL_Y + 38} textAnchor="middle" fontSize="11" fill="#6b7896" style={{ fontVariantNumeric: 'tabular-nums' }}>
              {c}
            </text>
          </g>
        ))}
        <text x={cellLeft(1) - 8} y={RAIL_Y + 38} textAnchor="end" fontSize="10.5" fill="#6b7896">格号</text>

        {/* 左端起点标记 */}
        <line x1={cellLeft(1)} y1={RAIL_Y - 22} x2={cellLeft(1)} y2={RAIL_Y + 24} stroke="#475569" strokeWidth="2" strokeDasharray="4 3" />
        <text x={cellLeft(1)} y={RAIL_Y - 26} textAnchor="middle" fontSize="10.5" fill="#94a3b8">起点</text>

        {/* 右端车挡终端 */}
        <g>
          <line x1={cellLeft(N) + TRACK_P} y1={RAIL_Y - 24} x2={cellLeft(N) + TRACK_P} y2={RAIL_Y + 26} stroke="#f59e0b" strokeWidth="5" strokeLinecap="round" />
          <rect x={cellLeft(N) + TRACK_P - 7} y={RAIL_Y - 30} width="14" height="8" rx="2" fill="#f59e0b" />
          <text x={cellLeft(N) + TRACK_P - 4} y={RAIL_Y - 38} textAnchor="end" fontSize="11.5" fontWeight="800" fill="#fcd34d">
            车挡终端（格 {N} 之后即轨外）
          </text>
        </g>

        {/* 冲突格高亮（先画，压在车下/车上均可） */}
        {[...conflictCells].map((c) => (
          <rect
            key={`conflict-${c}-${frame?.round}`}
            x={cellLeft(c) + 1}
            y={RAIL_Y - 17}
            width={TRACK_P - 2}
            height={34}
            rx={7}
            fill="rgba(239,68,68,0.30)"
            stroke="#ef4444"
            strokeWidth="2.2"
            className="blab-conflict-cell"
          />
        ))}

        {/* 列车（按帧） */}
        {frame?.trains.map((tf: TrainFrame) => {
          const spec = config.trains.find((t) => t.id === tf.id);
          const col = colorOf(spec?.color ?? 'gray');
          const x = cellLeft(tf.tail) + 3;
          const w = tf.length * TRACK_P - 6;
          const y = RAIL_Y - 15;
          const cy = RAIL_Y;
          const isEarliestFrame = earliestRound !== null && frame.round === earliestRound;
          return (
            <g key={`train-${tf.id}-${frame.round}`}>
              <rect
                x={x}
                y={y}
                width={w}
                height={30}
                rx={8}
                fill={col.body}
                stroke={isEarliestFrame ? '#ef4444' : col.dark}
                strokeWidth={isEarliestFrame ? 3 : 2}
                opacity={0.95}
              />
              <rect x={x + 4} y={y + 4} width={Math.max(0, w - 8)} height={7} rx={3.5} fill="rgba(255,255,255,0.22)" />
              {/* 车头（+x 端）鼻锥 */}
              <polygon points={`${x + w - 2},${y + 7} ${x + w + 9},${cy} ${x + w - 2},${y + 23}`} fill={col.dark} />
              <circle cx={x + w - 8} cy={cy} r={3.2} fill="#0b1020" opacity={0.55} />
              {w >= 78 && (
                <text x={x + w / 2 - 4} y={cy + 4} textAnchor="middle" fontSize="11.5" fontWeight="800" fill="#fff">
                  {shortName(spec ?? { label: tf.id, id: tf.id })}
                </text>
              )}
              <text x={x + w / 2} y={y - 6} textAnchor="middle" fontSize="11" fontWeight="700" fill={isEarliestFrame ? '#fca5a5' : '#cdd9f2'}>
                {shortName(spec ?? { label: tf.id, id: tf.id })} · 头格 {tf.head} · 速 {tf.speed}
              </text>
              <title>{`${spec?.label ?? tf.id}：车头格 ${tf.head}，占格 ${tf.cells.join(',')}`}</title>
            </g>
          );
        })}

        {/* 帧状态角标 */}
        <g>
          <rect x={W - 236} y={8} width={228} height={26} rx={13} fill={problems.length ? 'rgba(239,68,68,0.18)' : 'rgba(34,197,94,0.14)'} stroke={problems.length ? '#ef4444' : '#22c55e'} />
          <text x={W - 122} y={25} textAnchor="middle" fontSize="12" fontWeight="800" fill={problems.length ? '#fca5a5' : '#86efac'}>
            {frame
              ? frame.tick === -1
                ? `当前实际占位（初始帧）${problems.length ? ` · ${problems.length} 项冲突` : ' · 无冲突'}`
                : `查看帧：${frame.tick === 0 ? '命令拍' : `制动第${frame.tick}拍`} 微步 ${frame.micro}（全局轮 ${frame.round}）${problems.length ? ` · ${problems.length} 项冲突` : ''}`
              : '无帧'}
          </text>
        </g>
      </svg>
      <div className="blab-track-foot">
        <span className="blab-legend-item"><i className="blab-swatch" style={{ background: '#38bdf8' }} />方向与格号</span>
        <span className="blab-legend-item"><i className="blab-swatch blab-swatch-red" />冲突格 / 最早冲突帧红框</span>
        <span className="muted small">上方轨道随下方条带点检或实际微步回放切换；车头鼻锥指向 +x。</span>
      </div>
    </div>
  );
}

/** 时空占用条带：行=微步时间，列=格，色块=各车占用，红块=冲突 */
function SpacetimeBand({ lab }: { lab: BrakingLab }) {
  const { prediction, inspectRound, selectInspectRound } = lab;
  const frames = prediction.frames;
  const N = lab.liveConfig.trackLength;
  const W = BAND_ML + N * BAND_P + 30;
  const H = BAND_TOP + frames.length * BAND_ROW_H + 30;
  const cellLeft = (c: number) => BAND_ML + (c - 1) * BAND_P;
  const endRounds = new Set<number>();
  for (const tk of prediction.ticks) {
    const last = tk.frames[tk.frames.length - 1];
    if (last) endRounds.add(last.round);
  }
  const earliestRound = prediction.earliest?.round ?? null;

  return (
    <div className="blab-band-wrap">
      <div className="blab-band-head">
        <h4>时空占用条带（预测整段停车曲线 · 全部中间微步）</h4>
        <div className="blab-legend">
          {lab.liveConfig.trains.map((t) => (
            <span key={t.id} className="blab-legend-item">
              <i className="blab-swatch" style={{ background: COLORS[t.color]?.body ?? '#8b93a1' }} />
              {shortName(t)}
            </span>
          ))}
          <span className="blab-legend-item"><i className="blab-swatch blab-swatch-red" />冲突格</span>
          <span className="blab-legend-item"><b className="blab-end-diamond">◆</b> 拍末帧（朴素检查点）</span>
        </div>
      </div>
      <svg className="blab-band-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="时空占用条带">
        {/* 列格线与格号 */}
        {Array.from({ length: N }, (_, i) => i + 1).map((c) => (
          <g key={`bc-${c}`}>
            <line x1={cellLeft(c)} y1={BAND_TOP} x2={cellLeft(c)} y2={BAND_TOP + frames.length * BAND_ROW_H} stroke="#1d2740" strokeWidth="1" />
            <text x={cellLeft(c) + BAND_P / 2} y={H - 9} textAnchor="middle" fontSize="10" fill="#6b7896" style={{ fontVariantNumeric: 'tabular-nums' }}>{c}</text>
          </g>
        ))}
        <line x1={cellLeft(N) + BAND_P} y1={BAND_TOP} x2={cellLeft(N) + BAND_P} y2={BAND_TOP + frames.length * BAND_ROW_H} stroke="#1d2740" />

        {/* 最早冲突格的纵向红带 */}
        {prediction.earliest &&
          prediction.earliest.cells.map((c) => (
            <rect
              key={`earliest-col-${c}`}
              x={cellLeft(c)}
              y={BAND_TOP}
              width={BAND_P}
              height={frames.length * BAND_ROW_H}
              fill="rgba(239,68,68,0.08)"
            />
          ))}

        {frames.map((f, i) => {
          const y0 = BAND_TOP + i * BAND_ROW_H;
          const isEarliest = earliestRound === f.round;
          const isInspect = inspectRound === f.round;
          const isEnd = endRounds.has(f.round);
          const label =
            f.tick === -1 ? '初始占位' : f.tick === 0 ? `命令拍 μ${f.micro}` : `制动T${f.tick} μ${f.micro}`;
          return (
            <g
              key={`row-${f.round}`}
              data-testid="band-row"
              data-round={f.round}
              className="blab-band-row"
              onClick={() => selectInspectRound(f.round)}
            >
              <rect x={0} y={y0} width={W} height={BAND_ROW_H} fill={i % 2 ? 'rgba(255,255,255,0.022)' : 'rgba(255,255,255,0.005)'} />
              {f.tick === 0 && i > 0 && frames[i - 1].tick !== 0 && (
                <line x1={0} y1={y0} x2={W} y2={y0} stroke="#3b82f6" strokeWidth="1.4" strokeDasharray="6 4" />
              )}
              {f.tick > 0 && f.micro === 1 && (
                <line x1={0} y1={y0} x2={W} y2={y0} stroke="#f59e0b" strokeWidth="1.2" strokeDasharray="3 5" />
              )}
              <text x={BAND_ML - 10} y={y0 + 20} textAnchor="end" fontSize="11" fontWeight={isEarliest ? 900 : 700}
                fill={isEarliest ? '#fca5a5' : f.stage === 'initial' ? '#9aa7c2' : f.stage === 'command' ? '#93c5fd' : '#fcd34d'}>
                {label}
                {isEnd ? ' ◆' : ''}
              </text>

              {f.trains.map((tf) => {
                const spec = lab.liveConfig.trains.find((t) => t.id === tf.id);
                const col = colorOf(spec?.color ?? 'gray');
                const x = cellLeft(tf.tail) + 1.5;
                const w = tf.length * BAND_P - 3;
                return (
                  <rect
                    key={`b-${tf.id}`}
                    x={x}
                    y={y0 + 6}
                    width={w}
                    height={BAND_ROW_H - 12}
                    rx={5}
                    fill={col.body}
                    fillOpacity={0.88}
                    stroke={col.dark}
                    strokeWidth={1.4}
                  >
                    <title>{`${shortName(spec ?? { label: tf.id, id: tf.id })} ${label}：头格 ${tf.head}，占 ${tf.cells.join(',')}`}</title>
                  </rect>
                );
              })}

              {f.problems.flatMap((p) => p.cells).map((c, k) => (
                <rect
                  key={`prob-${f.round}-${c}-${k}`}
                  x={cellLeft(c) + 1}
                  y={y0 + 4}
                  width={BAND_P - 2}
                  height={BAND_ROW_H - 8}
                  rx={4}
                  fill="rgba(239,68,68,0.42)"
                  stroke="#ef4444"
                  strokeWidth={1.8}
                />
              ))}

              {isEarliest && (
                <>
                  <rect x={2} y={y0 + 1.5} width={W - 4} height={BAND_ROW_H - 3} rx={7} fill="none" stroke="#ef4444" strokeWidth={2.4} className="blab-earliest-ring" />
                  <text x={W - 12} y={y0 + 21} textAnchor="end" fontSize="13" fontWeight="900" fill="#f87171">⛔ 最早冲突</text>
                </>
              )}
              {isInspect && !isEarliest && (
                <rect x={2} y={y0 + 1.5} width={W - 4} height={BAND_ROW_H - 3} rx={7} fill="none" stroke="#38bdf8" strokeWidth={2} />
              )}
              {/* 透明点击层 */}
              <rect x={0} y={y0} width={W} height={BAND_ROW_H} fill="transparent" />
            </g>
          );
        })}
      </svg>
      <div className="muted small">点击任意微步行，上方轨道视图跳到该帧；红框行为预测的最早冲突，◆ 为各拍拍末帧（只看拍末会漏掉 μ2 这类中间冲突）。</div>
    </div>
  );
}

/** 裁决横幅：实时预测结论 */
function VerdictBanner({ lab }: { lab: BrakingLab }) {
  const p = lab.prediction;
  if (p.configError) {
    return <div className="blab-verdict reject"><b>实验配置无效：</b>{p.configError}</div>;
  }
  if (p.earliest) {
    const c = p.earliest;
    // 微步扫描拒绝、但朴素拍末核验放行 → 正是「中间追及」陷阱
    const naiveMissed = lab.naiveEnds.ok;
    return (
      <div className="blab-verdict reject" data-testid="blab-verdict">
        <div className="blab-verdict-title">⛔ 命令拒绝 · 最早冲突微步已定位（时钟不推进）</div>
        <div className="blab-verdict-msg">{formatConflict(c)}</div>
        {naiveMissed && (
          <div className="blab-verdict-hint warn">
            ⚠ 对照：只核验各拍拍末帧的朴素检查会判定「安全」（拍末两车已错开）；本冲突发生在拍内中间微步，必须逐微步同步检查。
          </div>
        )}
        {p.clamped.length > 0 && (
          <div className="blab-verdict-hint">
            速度钳制：{p.clamped.map((x) => {
              const t = lab.setup.trains.find((tr) => tr.id === x.id);
              return `${shortName(t ?? { label: x.id, id: x.id })} 请求 ${x.requested} → 本拍实际采用 ${x.adopted}（上拍 ${x.prev}，每拍最多±1）`;
            }).join('；')}
          </div>
        )}
        <div className="muted small">预测签名 <code>{p.signature.slice(0, 24)}…</code> · 修改任一速度/命令/车长后本结论立即重算，旧预测不放行新命令。</div>
      </div>
    );
  }
  return (
    <div className="blab-verdict accept" data-testid="blab-verdict">
      <div className="blab-verdict-title">✅ 命令放行 · 整段制动全部中间微步无轨外、无重叠</div>
      <div className="blab-verdict-msg">
        命令拍采用速度 {Object.entries(p.adoptedSpeeds).map(([id, v]) => {
          const t = lab.setup.trains.find((tr) => tr.id === id);
          return `${shortName(t ?? { label: id, id })}=${v}`;
        }).join('、')}；
        共 {p.ticks.length} 拍、{p.totalRounds} 个联合微步轮；
        制动终车头 {Object.entries(p.finalHeads).map(([id, h]) => {
          const t = lab.setup.trains.find((tr) => tr.id === id);
          return `${shortName(t ?? { label: id, id })} ${h}（再走 ${p.totalDisplacement[id]} 格）`;
        }).join('、')}。
      </div>
      {p.clamped.length > 0 && (
        <div className="blab-verdict-hint">
          速度钳制：{p.clamped.map((x) => `${shortName(lab.setup.trains.find((t) => t.id === x.id) ?? { label: x.id, id: x.id })} 请求${x.requested}→采用${x.adopted}`).join('；')}
        </div>
      )}
      <div className="muted small">点击「校验并释放本拍命令」后时钟推进一拍，轨道视图逐微步播放实际运行，并与预测帧逐微步比对。</div>
    </div>
  );
}

/** 右侧参数与命令控制 */
function ControlPanel({ lab, chain, s }: { lab: BrakingLab; chain: Chain | null; s: Studio }) {
  const curSpeed = (id: string) => lab.boundary[id]?.speed ?? lab.setup.trains.find((t) => t.id === id)?.speed ?? 0;
  return (
    <div className="blab-side">
      <section className="card blab-card">
        <h3>实验预设（强制例）</h3>
        <div className="blab-preset-grid">
          {BRAKING_PRESETS.map((p) => (
            <button
              key={p.id}
              className={`btn btn-small blab-preset-btn ${lab.presetId === p.id ? 'active' : ''}`}
              data-preset={p.id}
              title={p.lesson}
              onClick={() => lab.loadPreset(p.id)}
            >
              {p.short}
            </button>
          ))}
          <button className="btn btn-small blab-preset-btn projection" onClick={() => lab.applyProjection(chain)} title="把父任务当前选中车串的节数投影为本实验车长">
            ⤓ 投影选中车串{chain ? `（${chain.ids.length}节）` : ''}
          </button>
        </div>
        <div className="blab-clock-row">
          <span className="tag tag-blue" data-testid="blab-clock">时钟：第 {lab.tick} 拍</span>
          {lab.playing && <span className="tag tag-green">微步回放中…</span>}
          {lab.autoRunning && <span className="tag tag-warn">连续运行中…</span>}
        </div>
        <label className="blab-tracklen">
          轨长（格数，合法格 1..N）
          <span className="blab-stepper">
            <button type="button" className="btn btn-small" onClick={() => lab.editTrackLength(lab.setup.trackLength - 1)}>−</button>
            <input
              type="number"
              min={1}
              max={60}
              value={lab.setup.trackLength}
              onChange={(e) => lab.editTrackLength(Number(e.target.value))}
              data-testid="track-length"
            />
            <button type="button" className="btn btn-small" onClick={() => lab.editTrackLength(lab.setup.trackLength + 1)}>＋</button>
          </span>
        </label>
      </section>

      {lab.setup.trains.map((t) => {
        const cs = curSpeed(t.id);
        const adopted = effectiveSpeed(cs, t.command);
        return (
          <section key={t.id} className="card blab-card blab-train-card" style={{ borderLeftColor: COLORS[t.color]?.body ?? '#8b93a1' }}>
            <h3>
              <span className="inline-swatch" style={{ background: COLORS[t.color]?.body ?? '#8b93a1' }} />
              {shortName(t)}
              <span className="muted small">{t.label}</span>
            </h3>
            <div className="blab-train-fields">
              <label>车长（正整数/节）
                <span className="blab-stepper">
                  <button type="button" className="btn btn-small" onClick={() => lab.editTrain(t.id, { length: Math.max(1, t.length - 1) })}>−</button>
                  <input type="number" min={1} max={12} value={t.length}
                    onChange={(e) => lab.editTrain(t.id, { length: Math.max(1, Math.min(12, Math.floor(Number(e.target.value)) || 1)) })} />
                  <button type="button" className="btn btn-small" onClick={() => lab.editTrain(t.id, { length: Math.min(12, t.length + 1) })}>＋</button>
                </span>
              </label>
              <label>初始车头格
                <span className="blab-stepper">
                  <button type="button" className="btn btn-small" onClick={() => lab.editTrain(t.id, { head: t.head - 1 })}>−</button>
                  <input type="number" min={-4} max={64} value={t.head}
                    onChange={(e) => lab.editTrain(t.id, { head: Math.floor(Number(e.target.value)) || 0 })} />
                  <button type="button" className="btn btn-small" onClick={() => lab.editTrain(t.id, { head: t.head + 1 })}>＋</button>
                </span>
              </label>
              <label>实验初始速度
                <select value={t.speed} onChange={(e) => lab.editTrain(t.id, { speed: Number(e.target.value) })}>
                  {[0, 1, 2, 3].map((v) => <option key={v} value={v}>{v} 格/拍</option>)}
                </select>
              </label>
            </div>
            <div className="blab-cmd-row">
              <div className="blab-cmd-label">
                本拍命令下一速度
                <span className="muted small">（上拍速 {cs} · ±1 钳制 → 采用 <b className={adopted !== t.command ? 'blab-clamped' : ''}>{adopted}</b>）</span>
              </div>
              <div className="blab-cmd-btns" role="radiogroup" aria-label={`${shortName(t)} 命令速度`}>
                {[0, 1, 2, 3].map((v) => (
                  <button
                    key={v}
                    type="button"
                    className={`btn btn-small blab-cmd-btn ${t.command === v ? 'active' : ''} ${effectiveSpeed(cs, v) !== v ? 'clamped' : ''}`}
                    data-testid="cmd-btn"
                    data-train={t.id}
                    data-speed={v}
                    title={effectiveSpeed(cs, v) !== v ? `请求 ${v} 受 ±1 限制，本拍实际采用 ${effectiveSpeed(cs, v)}` : `命令下一速度 ${v}`}
                    onClick={() => lab.setCommand(t.id, v)}
                  >
                    {v}
                  </button>
                ))}
              </div>
            </div>
          </section>
        );
      })}

      <section className="card blab-card blab-run-card">
        <button
          className="btn btn-primary blab-release"
          data-testid="release-btn"
          onClick={() => {
            const out = lab.release();
            if (!out.ok) {
              s.pushToast('error', `命令被制动预测拒绝：${out.conflict ? formatConflict(out.conflict) : '配置无效'}`);
            } else {
              s.pushToast('ok', `第 ${lab.tick + 1} 拍命令已放行并执行，实际微步轨迹与预测逐微步一致。`);
            }
          }}
        >
          ✅ 校验并释放本拍命令
        </button>
        <div className="btn-row">
          <button className="btn" onClick={lab.resetRun}>↺ 重置实验</button>
          {lab.autoRunning ? (
            <button className="btn btn-warn" onClick={lab.stopAuto}>■ 停止连续执行</button>
          ) : (
            <button className="btn" onClick={() => void lab.startAuto()}>▶ 连续执行当前命令</button>
          )}
        </div>
        <div className="btn-row blab-step-row">
          <button className="btn btn-small" onClick={() => lab.stepPlay(-1)} disabled={!lab.cursor && lab.history.length === 0}>◀ 上一微步</button>
          <button className="btn btn-small" onClick={() => lab.stepPlay(1)} disabled={!lab.cursor && lab.history.length === 0}>下一微步 ▶</button>
          {lab.history.length > 0 && (
            <button className="btn btn-small" onClick={() => lab.replayTick(lab.history.length - 1)}>↻ 回放末拍</button>
          )}
          {lab.inspectRound !== null && <button className="btn btn-small" onClick={lab.backToActual}>↩ 回到实际位置</button>}
        </div>
        <div className="muted small">规则：每拍先采用命令速度（相对上拍最多±1，0..3），再逐微步同步移动；放行前假设本拍后所有车每拍减1至停，核验全部中间微步与轨界。预测失败不推进时钟。</div>
      </section>
    </div>
  );
}

/** 实际运行记录 + 预测/实际微步一致性 */
function HistoryCard({ lab }: { lab: BrakingLab }) {
  if (lab.history.length === 0) {
    return (
      <section className="card blab-card">
        <h3>实际运行与预测一致性</h3>
        <div className="muted small">尚未释放命令。放行成功的拍会在此记录逐微步实际轨迹，并与放行时的预测命令拍帧逐微步比对；可点「回放」在轨道视图重放。</div>
      </section>
    );
  }
  return (
    <section className="card blab-card">
      <h3>实际运行记录 · 预测↔实际微步一致性</h3>
      <div className="blab-history-list">
        {lab.history.map((rec) => {
          const active = lab.cursor?.hi === rec.index;
          return (
            <details key={rec.index} className={`blab-tick-card ${active ? 'active' : ''}`} open={active}>
              <summary>
                <span className={`tag ${rec.consistent ? 'tag-green' : 'tag-red'}`} data-testid="consistency-badge">
                  {rec.consistent ? '✓ 预测=实际 逐微步一致' : '✕ 不一致'}
                </span>
                <b>第 {rec.index + 1} 拍</b>
                <span className="muted small">
                  采用速度 {Object.entries(rec.adopted).map(([id, v]) => `${id}=${v}`).join(' · ')} · {rec.frames.length} 个微步
                </span>
                <button className="btn btn-small" onClick={(e) => { e.preventDefault(); lab.replayTick(rec.index); }}>▶ 回放</button>
              </summary>
              <table className="blab-micro-table">
                <thead>
                  <tr><th>微步</th>{lab.setup.trains.map((t) => <th key={t.id}>{shortName(t)} 车头格</th>)}<th>占用重叠/越界</th></tr>
                </thead>
                <tbody>
                  {rec.frames.map((f, fi) => (
                    <tr key={f.round} className={active && lab.cursor?.fi === fi ? 'current' : ''}>
                      <td>μ{f.micro}{fi === 1 ? '（中间微步）' : ''}</td>
                      {f.trains.map((tf) => <td key={tf.id} style={{ fontVariantNumeric: 'tabular-nums' }}>{tf.head}</td>)}
                      <td>{f.problems.length === 0 ? <span className="blab-ok-text">无</span> : <span className="blab-bad-text">{f.problems.map((p) => p.message).join('；')}</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          );
        })}
      </div>
    </section>
  );
}

export function BrakingModal({ s }: { s: Studio }) {
  const graph = useMemo(
    () => (s.play ? buildChainGraph(s.play.vehicles, s.play.links) : null),
    [s.play],
  );
  const chain = s.selection.kind === 'vehicle' && s.selection.id && graph
    ? graph.chainOf.get(s.selection.id) ?? null
    : null;
  const seed: BrakingSeed = s.brakingSeed === 'selection'
    ? { kind: 'selection', chain }
    : { kind: 'preset', presetId: PRESET_MID_CATCH.id };
  const lab = useBrakingLab(seed);

  return (
    <ModalShell title="🛑 直线制动实验 · 有向直轨微步制动核验" onClose={() => s.setModal(null)} xl>
      <div className="blab">
        <p className="blab-intro">
          把父任务选定车串的<b>长度（节数）</b>投影到同一根有向直轨：轨长、各列车头格、正整数车长与当前速度由实验给出
          （速度 0..3 格/拍）。释放命令前，引擎按「本拍命令速度（±1 钳制）→ 之后每拍减 1 至停」枚举<b>全部中间微步</b>，
          任一轨外或占格碰撞都拒绝并给出<b>最早冲突微步</b>；预测失败不推进时钟。
        </p>
        <VerdictBanner lab={lab} />
        <div className="blab-grid">
          <div className="blab-main">
            <TrackView lab={lab} />
            <SpacetimeBand lab={lab} />
          </div>
          <ControlPanel lab={lab} chain={chain} s={s} />
        </div>
        <HistoryCard lab={lab} />
      </div>
    </ModalShell>
  );
}
