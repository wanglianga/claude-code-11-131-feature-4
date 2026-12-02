// ====================================================================
// 直线制动实验引擎（纯函数，无 React 依赖）
//
// 模型约定（与题目规则一一对应）：
//  - 同一根【有向直轨】，格号 1..trackLength，方向固定 +x（向右/东）；
//    轨长 = 格数，格号 N 之后即是终端（车挡），车头进入 N+1 即越界。
//  - 每列车由「车头格 head + 正整数车长 length」描述：车身占据闭区间
//    [head-length+1, head] 的全部整数格（车长 = 占格数，对应父任务车串节数）。
//  - 速度 speed 为「上一拍实际采用」的速度，范围 0..3 格/拍；本拍命令给
//    出请求下一速度 command，实际采用速度受「相对上一拍最多 ±1」钳制。
//  - 每拍先定采用速度，再把该速度拆成 speed 个微步，每个微步所有车
//    【同微步同时】前进一格；本拍速度较小的车走完后在剩余微步保持位置。
//    每个微步帧都检查轨界与两两占格重叠——只看拍末会漏掉「某一中间
//    微步同格、下一微步又错开」的瞬时追及（见 PRESET_MID_CATCH）。
//  - 放行命令前的预测：命令拍（tick=0）用命令采用速度；此后假设所有车
//    每拍速度 -1 直到 0（3→2→1→0），枚举整段停车占用的全部中间微步，
//    返回按时间顺序的最早冲突。预测失败只返回拒绝，调用方不得推进时钟。
//
// 另提供第二条核验路径 buildBrakingCurves / checkCurvesByInterval：
// 为每列预建「停车占用曲线」（按联合微步轮次对齐，含保持轮），再按轮次
// 做区间冲突核验；两条路径必须对全部中间微步给出一致的最早冲突。
// ====================================================================

import type { ColorId } from './types';

export const BRAKING_MIN_SPEED = 0;
export const BRAKING_MAX_SPEED = 3;
/** 预测时间轴安全上限（速度 ≤3 时实际最多 3 个有位移拍） */
const MAX_TICKS = 16;

/** 实验中的一列车（参数由当前实验给出） */
export interface BrakingTrainSpec {
  id: string;
  label: string;
  /** 仅用于界面配色，取全局色板 ColorId */
  color: ColorId;
  /** 正整数车长（占格数） */
  length: number;
  /** 当前车头格（1-based） */
  head: number;
  /** 当前速度（上一拍采用），0..3 */
  speed: number;
  /** 本拍命令请求的下一速度，0..3 */
  command: number;
}

export interface BrakingConfig {
  trackLength: number;
  trains: BrakingTrainSpec[];
}

/** 某列车在某个微步帧上的完整占格 */
export interface TrainFrame {
  id: string;
  head: number;
  tail: number;
  length: number;
  /** 占用格号升序列表（可能含轨外格） */
  cells: number[];
  /** 相对本拍拍初车头的位移（格） */
  moved: number;
  /** 该拍采用速度 */
  speed: number;
}

export type ConflictKind = 'out-of-track' | 'overlap';
export type FrameStage = 'initial' | 'command' | 'braking';

export interface FrameProblem {
  kind: ConflictKind;
  /** 涉及列车（越界 1 列；重叠 2 列） */
  trainIds: string[];
  /** 冲突格：越界为轨外格；重叠为共同占用格 */
  cells: number[];
  message: string;
}

/** 一个微步帧（所有车同一微步同时更新后的快照） */
export interface MicroFrame {
  /** -1=实验初始帧；0=命令拍；>=1=制动递减拍 */
  tick: number;
  /** 拍内微步序号（初始帧为 0） */
  micro: number;
  /** 跨整段预测的全局微步轮次（初始帧=0，每轮 +1） */
  round: number;
  stage: FrameStage;
  trains: TrainFrame[];
  problems: FrameProblem[];
}

export interface PredictedTick {
  index: number;
  stage: 'command' | 'braking';
  /** 该拍各车实际采用速度 */
  speeds: Record<string, number>;
  /** 该拍联合微步轮数 = 该拍最大速度 */
  maxMicro: number;
  /** 该拍 micro=1..maxMicro 的帧（拍初帧在上一拍末/初始帧） */
  frames: MicroFrame[];
  /** 拍末各车车头格 */
  endHeads: Record<string, number>;
}

export interface BrakingConflict {
  kind: ConflictKind;
  tick: number;
  micro: number;
  round: number;
  stage: FrameStage;
  trainIds: string[];
  cells: number[];
  message: string;
  frame: MicroFrame;
}

export interface ClampedSpeed {
  id: string;
  requested: number;
  adopted: number;
  prev: number;
}

export interface BrakingPrediction {
  /** 配置合法且整段预测无任何轨外/微步碰撞 */
  ok: boolean;
  /** 最早冲突（按 初始帧 → 命令拍微步 → 制动拍微步 顺序） */
  earliest: BrakingConflict | null;
  /** 全部帧（初始帧 + 各拍全部微步帧），按时间顺序，供条带/回放 */
  frames: MicroFrame[];
  ticks: PredictedTick[];
  /** 命令拍各车实际采用速度（含 ±1 钳制结果） */
  adoptedSpeeds: Record<string, number>;
  requestedSpeeds: Record<string, number>;
  /** 被 ±1 限速钳制的命令 */
  clamped: ClampedSpeed[];
  /** 整段制动结束后各车车头格 */
  finalHeads: Record<string, number>;
  /** 各车相对当前状态的总位移（格） */
  totalDisplacement: Record<string, number>;
  /** 联合微步轮总数 */
  totalRounds: number;
  /** 输入签名：任一车长/车头/速度/命令或轨长变化都会改变 */
  signature: string;
  /** 结构性配置错误（非几何冲突），如车长非正整数 */
  configError: string | null;
}

// ---------------------------------------------------------------- 基础工具

/** 命令速度经「相对上一拍最多 ±1」并钳到 0..3 后的实际采用速度 */
export function effectiveSpeed(prev: number, requested: number): number {
  const lo = Math.max(BRAKING_MIN_SPEED, prev - 1);
  const hi = Math.min(BRAKING_MAX_SPEED, prev + 1);
  const r = Math.max(BRAKING_MIN_SPEED, Math.min(BRAKING_MAX_SPEED, requested));
  return Math.max(lo, Math.min(hi, r));
}

/** 车头 head、车长 length → 尾格与完整占格序列（1-based，可能越界） */
export function trainCellRange(head: number, length: number): { tail: number; cells: number[] } {
  const tail = head - length + 1;
  const cells: number[] = [];
  for (let c = tail; c <= head; c += 1) cells.push(c);
  return { tail, cells };
}

/** 配置签名：React useMemo / 曲线缓存据此作废旧预测与旧曲线 */
export function configSignature(cfg: BrakingConfig): string {
  return JSON.stringify([
    cfg.trackLength,
    cfg.trains.map((t) => [t.id, t.length, t.head, t.speed, t.command]),
  ]);
}

/** 结构性校验（几何越界/重叠属于预测冲突，不在此报错） */
export function validateBrakingConfig(cfg: BrakingConfig): string | null {
  if (!Number.isInteger(cfg.trackLength) || cfg.trackLength <= 0) {
    return `轨长必须是正整数格数，当前为 ${String(cfg.trackLength)}`;
  }
  if (cfg.trains.length === 0) return '实验中至少需要一列车';
  const ids = new Set<string>();
  for (const t of cfg.trains) {
    if (!t.id || ids.has(t.id)) return `列车 id 缺失或重复：${String(t.id)}`;
    ids.add(t.id);
    if (!Number.isInteger(t.length) || t.length <= 0) {
      return `列车「${t.label}」车长必须是正整数，当前为 ${String(t.length)}`;
    }
    if (!Number.isInteger(t.head)) return `列车「${t.label}」车头格必须是整数`;
    if (!Number.isInteger(t.speed) || t.speed < 0 || t.speed > BRAKING_MAX_SPEED) {
      return `列车「${t.label}」当前速度必须在 0..3 格/拍之间`;
    }
    if (!Number.isInteger(t.command) || t.command < 0 || t.command > BRAKING_MAX_SPEED) {
      return `列车「${t.label}」命令速度必须在 0..3 格/拍之间`;
    }
  }
  return null;
}

function intersection(a: number[], b: number[]): number[] {
  const setB = new Set(b);
  return a.filter((c) => setB.has(c));
}

/** 检查一个微步帧上的轨界与两两占格重叠，返回全部问题（顺序确定） */
export function detectFrameProblems(cfg: BrakingConfig, frameTrains: TrainFrame[]): FrameProblem[] {
  const problems: FrameProblem[] = [];
  const specOf = new Map(cfg.trains.map((t) => [t.id, t]));

  // 1) 轨外（按列车顺序）
  for (const tf of frameTrains) {
    const bad = tf.cells.filter((c) => c < 1 || c > cfg.trackLength);
    if (bad.length > 0) {
      const spec = specOf.get(tf.id);
      const label = spec?.label ?? tf.id;
      const minC = tf.cells[0];
      const maxC = tf.cells[tf.cells.length - 1];
      problems.push({
        kind: 'out-of-track',
        trainIds: [tf.id],
        cells: bad,
        message:
          `列车「${label}」在该微步占格 ${minC}..${maxC}，超出有向直轨范围 ` +
          `1..${cfg.trackLength}（轨外格：${bad.join('、')}；车头格 ${tf.head}）`,
      });
    }
  }

  // 2) 两两占格重叠（按 id 顺序，保证最早冲突归因稳定）
  for (let i = 0; i < frameTrains.length; i += 1) {
    for (let j = i + 1; j < frameTrains.length; j += 1) {
      const a = frameTrains[i];
      const b = frameTrains[j];
      const common = intersection(a.cells, b.cells);
      if (common.length > 0) {
        const la = specOf.get(a.id)?.label ?? a.id;
        const lb = specOf.get(b.id)?.label ?? b.id;
        problems.push({
          kind: 'overlap',
          trainIds: [a.id, b.id],
          cells: common,
          message:
            `「${la}」与「${lb}」在格 ${common.join('、')} 占格重叠` +
            `（前者车头 ${a.head} 占 ${a.cells[0]}..${a.head}；` +
            `后者车头 ${b.head} 占 ${b.cells[0]}..${b.head}）`,
        });
      }
    }
  }
  return problems;
}

function buildTrainFrames(
  cfg: BrakingConfig,
  heads: Record<string, number>,
  speeds: Record<string, number>,
  startHeads: Record<string, number>,
): TrainFrame[] {
  return cfg.trains.map((t) => {
    const head = heads[t.id];
    const { tail, cells } = trainCellRange(head, t.length);
    return {
      id: t.id,
      head,
      tail,
      length: t.length,
      cells,
      moved: head - startHeads[t.id],
      speed: speeds[t.id] ?? 0,
    };
  });
}

function makeConflict(frame: MicroFrame, problem: FrameProblem): BrakingConflict {
  return {
    kind: problem.kind,
    tick: frame.tick,
    micro: frame.micro,
    round: frame.round,
    stage: frame.stage,
    trainIds: problem.trainIds,
    cells: problem.cells,
    message: problem.message,
    frame,
  };
}

/** 冲突的完整中文定位（含拍/微步/阶段与 naive 拍末对比提示由 UI 补充） */
export function formatConflict(c: BrakingConflict): string {
  const stageText =
    c.stage === 'initial'
      ? '实验初始帧（释放前的当前占位）'
      : c.stage === 'command'
        ? `命令拍（第 0 拍）第 ${c.micro} 微步`
        : `制动递减第 ${c.tick} 拍第 ${c.micro} 微步`;
  const where = c.kind === 'out-of-track' ? '越出轨界' : '占格碰撞';
  return `最早冲突：${stageText}（全局第 ${c.round} 微步轮）${where}。${c.message}`;
}

// ---------------------------------------------------------------- 主预测

/**
 * 命令放行前的整段制动预测。
 * 纯函数：同一输入必然得到同一结果；不修改 cfg，不推进任何时钟。
 */
export function predictBraking(cfg: BrakingConfig): BrakingPrediction {
  const signature = configSignature(cfg);
  const configError = validateBrakingConfig(cfg);
  const empty: BrakingPrediction = {
    ok: false,
    earliest: null,
    frames: [],
    ticks: [],
    adoptedSpeeds: {},
    requestedSpeeds: {},
    clamped: [],
    finalHeads: {},
    totalDisplacement: {},
    totalRounds: 0,
    signature,
    configError,
  };
  if (configError) return empty;

  const requestedSpeeds: Record<string, number> = {};
  const adoptedSpeeds: Record<string, number> = {};
  const clamped: ClampedSpeed[] = [];
  for (const t of cfg.trains) {
    requestedSpeeds[t.id] = t.command;
    const adopted = effectiveSpeed(t.speed, t.command);
    adoptedSpeeds[t.id] = adopted;
    if (adopted !== t.command) {
      clamped.push({ id: t.id, requested: t.command, adopted, prev: t.speed });
    }
  }

  const frames: MicroFrame[] = [];
  const ticks: PredictedTick[] = [];
  let earliest: BrakingConflict | null = null;
  let round = 0;

  const pushFrame = (
    tick: number,
    micro: number,
    stage: FrameStage,
    heads: Record<string, number>,
    speeds: Record<string, number>,
    startHeads: Record<string, number>,
  ): MicroFrame => {
    const trainFrames = buildTrainFrames(cfg, heads, speeds, startHeads);
    const problems = detectFrameProblems(cfg, trainFrames);
    const frame: MicroFrame = { tick, micro, round, stage, trains: trainFrames, problems };
    frames.push(frame);
    if (!earliest && problems.length > 0) earliest = makeConflict(frame, problems[0]);
    return frame;
  };

  // 初始帧（命令执行前的当前占位）：初始就越界/重叠也要拒绝
  const initialHeads: Record<string, number> = {};
  const currentSpeeds0: Record<string, number> = {};
  for (const t of cfg.trains) {
    initialHeads[t.id] = t.head;
    currentSpeeds0[t.id] = t.speed;
  }
  pushFrame(-1, 0, 'initial', initialHeads, currentSpeeds0, initialHeads);

  // 逐拍：tick0 = 命令采用速度；其后每拍速度 -1 直到全 0
  let currentHeads: Record<string, number> = { ...initialHeads };
  let currentSpeeds: Record<string, number> = { ...adoptedSpeeds };
  let tickIndex = 0;
  while (tickIndex < MAX_TICKS && Object.values(currentSpeeds).some((v) => v > 0)) {
    const stage: FrameStage = tickIndex === 0 ? 'command' : 'braking';
    const maxMicro = Math.max(...Object.values(currentSpeeds));
    const startHeads = { ...currentHeads };
    const tickFrames: MicroFrame[] = [];

    // 同一微步轮：所有车按 min(轮次, 本拍速度) 同时前进；走完的保持
    for (let m = 1; m <= maxMicro; m += 1) {
      round += 1;
      const heads: Record<string, number> = {};
      for (const t of cfg.trains) {
        heads[t.id] = startHeads[t.id] + Math.min(m, currentSpeeds[t.id] ?? 0);
      }
      const f = pushFrame(tickIndex, m, stage, heads, currentSpeeds, startHeads);
      tickFrames.push(f);
    }

    const endHeads: Record<string, number> = {};
    for (const t of cfg.trains) {
      endHeads[t.id] = startHeads[t.id] + (currentSpeeds[t.id] ?? 0);
    }
    ticks.push({
      index: tickIndex,
      stage: tickIndex === 0 ? 'command' : 'braking',
      speeds: { ...currentSpeeds },
      maxMicro,
      frames: tickFrames,
      endHeads,
    });

    currentHeads = endHeads;
    currentSpeeds = Object.fromEntries(
      cfg.trains.map((t) => [t.id, Math.max(BRAKING_MIN_SPEED, (currentSpeeds[t.id] ?? 0) - 1)]),
    );
    tickIndex += 1;
  }

  const finalHeads = { ...currentHeads };
  const totalDisplacement: Record<string, number> = {};
  for (const t of cfg.trains) totalDisplacement[t.id] = finalHeads[t.id] - t.head;

  return {
    ok: earliest === null,
    earliest,
    frames,
    ticks,
    adoptedSpeeds,
    requestedSpeeds,
    clamped,
    finalHeads,
    totalDisplacement,
    totalRounds: round,
    signature,
    configError: null,
  };
}

/**
 * 只按「拍末帧」做朴素核验（用于对照演示：会漏掉拍内中间微步冲突）。
 * 检查初始帧与每个拍的最后一个微步帧。
 */
export function checkTickEndsOnly(prediction: BrakingPrediction): {
  ok: boolean;
  conflict: BrakingConflict | null;
} {
  if (prediction.configError) return { ok: false, conflict: null };
  const endFrames: MicroFrame[] = [prediction.frames[0]]; // 初始帧
  for (const tk of prediction.ticks) {
    const last = tk.frames[tk.frames.length - 1];
    if (last) endFrames.push(last);
  }
  for (const f of endFrames) {
    if (f.problems.length > 0) return { ok: false, conflict: makeConflict(f, f.problems[0]) };
  }
  return { ok: true, conflict: null };
}

/**
 * 实际执行一个命令拍：只跑 tick0 的微步序列（与 predictBraking 的命令拍
 * 使用同一套同步微步规则），返回该拍帧与拍末边界。调用方在预测放行后才调用。
 */
export function simulateCommandTick(cfg: BrakingConfig): {
  adoptedSpeeds: Record<string, number>;
  frames: MicroFrame[];
  endHeads: Record<string, number>;
  endSpeeds: Record<string, number>;
  earliest: BrakingConflict | null;
} {
  const prediction = predictBraking(cfg);
  const commandTick = prediction.ticks.find((t) => t.index === 0) ?? null;
  return {
    adoptedSpeeds: { ...prediction.adoptedSpeeds },
    frames: commandTick ? commandTick.frames : [],
    endHeads: commandTick ? { ...commandTick.endHeads } : { ...prediction.finalHeads },
    endSpeeds: { ...prediction.adoptedSpeeds },
    earliest: prediction.earliest && prediction.earliest.tick === 0 ? prediction.earliest : null,
  };
}

/** 一次命令释放的裁决结果：拒绝时不带执行拍，接受时携带命令拍记录 */
export interface ReleaseResult {
  accepted: boolean;
  prediction: BrakingPrediction;
  /** 接受时的命令拍微步帧（即实际运行要逐微步播放的轨迹） */
  commandFrames: MicroFrame[];
  endHeads: Record<string, number>;
  endSpeeds: Record<string, number>;
}

export function releaseCommand(cfg: BrakingConfig): ReleaseResult {
  const prediction = predictBraking(cfg);
  if (!prediction.ok) {
    return {
      accepted: false,
      prediction,
      commandFrames: [],
      endHeads: {},
      endSpeeds: {},
    };
  }
  const tick0 = prediction.ticks.find((t) => t.index === 0);
  return {
    accepted: true,
    prediction,
    commandFrames: tick0 ? tick0.frames : [],
    endHeads: tick0 ? { ...tick0.endHeads } : { ...prediction.finalHeads },
    endSpeeds: { ...prediction.adoptedSpeeds },
  };
}

// ---------------------------------------------------------------- 第二条路径：停车占用曲线

/** 单列的停车占用曲线点（按联合微步轮对齐，含该列已走完后的保持轮） */
export interface CurvePoint {
  round: number;
  tick: number;
  micro: number;
  head: number;
  cells: number[];
}

export interface BrakingCurve {
  trainId: string;
  key: string;
  length: number;
  adopted: number;
  points: CurvePoint[];
}

/**
 * 路径二：为每列预建整段制动停车占用曲线。
 * 曲线按联合微步轮展开——同一拍内所有车共享轮次，速度小的车在其走完后
 * 的轮次上位置不变（与主扫描的同步语义一致）。
 */
export function buildBrakingCurves(cfg: BrakingConfig): BrakingCurve[] {
  const p = predictBraking(cfg);
  return cfg.trains.map((t) => {
    const points: CurvePoint[] = [];
    // 初始轮
    points.push({ round: 0, tick: -1, micro: 0, head: t.head, cells: trainCellRange(t.head, t.length).cells });
    for (const tk of p.ticks) {
      for (const f of tk.frames) {
        const tf = f.trains.find((x) => x.id === t.id)!;
        points.push({ round: f.round, tick: f.tick, micro: f.micro, head: tf.head, cells: [...tf.cells] });
      }
    }
    return {
      trainId: t.id,
      key: `${t.id}#${t.length}#${t.head}#${t.speed}#${t.command}`,
      length: t.length,
      adopted: p.adoptedSpeeds[t.id] ?? effectiveSpeed(t.speed, t.command),
      points,
    };
  });
}

/** 路径二的区间冲突核验：逐轮比较各曲线占用区间 + 轨界，返回最早冲突 */
export function checkCurvesByInterval(
  cfg: BrakingConfig,
  curves?: BrakingCurve[],
): { ok: boolean; earliest: BrakingConflict | null; roundsChecked: number } {
  if (validateBrakingConfig(cfg)) return { ok: false, earliest: null, roundsChecked: 0 };
  const cs = curves ?? buildBrakingCurves(cfg);
  const byId = new Map(cs.map((c) => [c.trainId, c]));
  const rounds = cs[0]?.points.length ?? 0;
  let roundsChecked = 0;
  for (let i = 0; i < rounds; i += 1) {
    roundsChecked += 1;
    const frameLike: MicroFrame = {
      tick: cs[0].points[i].tick,
      micro: cs[0].points[i].micro,
      round: cs[0].points[i].round,
      stage: cs[0].points[i].tick === -1 ? 'initial' : cs[0].points[i].tick === 0 ? 'command' : 'braking',
      trains: cfg.trains.map((t) => {
        const pt = byId.get(t.id)!.points[i];
        return {
          id: t.id,
          head: pt.head,
          tail: pt.cells[0],
          length: t.length,
          cells: pt.cells,
          moved: 0,
          speed: 0,
        };
      }),
      problems: [],
    };
    const problems = detectFrameProblems(cfg, frameLike.trains);
    if (problems.length > 0) {
      return { ok: false, earliest: makeConflict(frameLike, problems[0]), roundsChecked };
    }
  }
  return { ok: true, earliest: null, roundsChecked };
}

/**
 * 曲线缓存：未改车（车长/车头/速度/命令/轨长不变）时复用已建曲线；
 * 任一关键输入变动后对应 key 失效，必须重建——调用方在配置变更后
 * 调用 invalidate（或直接 clear），杜绝旧曲线给新命令放行。
 */
export class BrakingCurveCache {
  private cache = new Map<string, BrakingCurve>();

  keyOf(t: BrakingTrainSpec, trackLength: number): string {
    return `${trackLength}|${t.id}|${t.length}|${t.head}|${t.speed}|${t.command}`;
  }

  get(t: BrakingTrainSpec, trackLength: number): BrakingCurve | undefined {
    return this.cache.get(this.keyOf(t, trackLength));
  }

  set(curve: BrakingCurve): void {
    this.cache.set(curve.key, curve);
  }

  /** 废掉指定列车的曲线；不传 id 则清空全部 */
  invalidate(trainId?: string): void {
    if (!trainId) {
      this.cache.clear();
      return;
    }
    for (const key of [...this.cache.keys()]) {
      if (key.includes(`|${trainId}|`)) this.cache.delete(key);
    }
  }

  clear(): void {
    this.cache.clear();
  }

  get size(): number {
    return this.cache.size;
  }
}

// ---------------------------------------------------------------- 父任务车串投影

/**
 * 把父任务（调车棋盘）当前选定车串投影到直线实验：
 * 只投影【车长 = 链上节数】与配色/名称，几何上放到同一有向直轨的
 * 指定车头格；不含道岔、挂脱操作。chain.vehicles 已按链序排列，
 * 首车在含唯一机车时为机车端（buildChainGraph 的约定）。
 */
export function projectChainToTrain(
  chain: {
    ids: string[];
    vehicles: Array<{ id: string; label: string; color: ColorId; kind: string }>;
  },
  head = 10,
  opts: { speed?: number; command?: number; id?: string } = {},
): BrakingTrainSpec {
  const headVeh = chain.vehicles[0];
  const length = Math.max(1, chain.ids.length);
  return {
    id: opts.id ?? `proj-${chain.ids[0] ?? 'chain'}`,
    label: `投影车串·${headVeh?.label ?? '选定车串'}（${length} 节）`,
    color: headVeh?.color ?? 'blue',
    length,
    head,
    speed: opts.speed ?? 3,
    command: opts.command ?? opts.speed ?? 3,
  };
}

// ---------------------------------------------------------------- 内置强制预设

export interface BrakingPreset {
  id: string;
  name: string;
  short: string;
  lesson: string;
  config: BrakingConfig;
}

/** 例题：车头10、长度2、速度3，下一拍保持3后 2→1→0，共再走 6 格，终头16 */
export const PRESET_CANONICAL: BrakingPreset = {
  id: 'bk-canonical-10-2-3',
  name: '例题 · 头10 长2 速3（制动再走6格→头16）',
  short: '10/2/3 制动例题',
  lesson: '保持3的命令拍走3格，之后每拍减1（2、1），整段再走 3+2+1=6 格，最终车头16；不能只按一步3格算停车位置。',
  config: {
    trackLength: 24,
    trains: [
      { id: 't-demo', label: '示例列车（车头10·车长2·速度3）', color: 'blue', length: 2, head: 10, speed: 3, command: 3 },
    ],
  },
};

/**
 * 强制例 C：前车停止（头12·长1·速0），后车速度3（头10·长1·命令保持3）。
 * 命令拍 micro2 两车同在格12（最早冲突=拍0·微步2）；拍末 micro3 后车到13、
 * 前车仍在12，拍末帧不重叠——只查拍末会错误放行。
 */
export const PRESET_MID_CATCH: BrakingPreset = {
  id: 'bk-mid-catch',
  name: '强制例 · 拍末不重叠但中间微步追及',
  short: '中间追及陷阱',
  lesson: '后车在第 2 微步与停止前车同格（格12）；到第 3 微步后车错开至13，拍末占格反而不重叠。微步扫描在拍0·微步2 即拒绝并定位。',
  config: {
    trackLength: 20,
    trains: [
      { id: 'rear', label: '后车 R（头10·长1·速3）', color: 'red', length: 1, head: 10, speed: 3, command: 3 },
      { id: 'front', label: '前车 F（头12·长1·停止）', color: 'gray', length: 1, head: 12, speed: 0, command: 0 },
    ],
  },
};

/** 强制例 D：车尾初始越边界（头3、长5 → 尾格 -1，轨外格 -1、0） */
export const PRESET_REAR_OOB: BrakingPreset = {
  id: 'bk-rear-oob',
  name: '强制例 · 车尾初始越出边界',
  short: '车尾初始越界',
  lesson: '车头虽在轨内（格3），但车长5使车尾延伸到格 -1、0；初始帧即越界，任何命令都拒绝。',
  config: {
    trackLength: 12,
    trains: [
      { id: 't-oob', label: '越界列车（头3·长5·速0）', color: 'orange', length: 5, head: 3, speed: 0, command: 0 },
    ],
  },
};

/** 强制例 E：同一 10/2/3 列车，轨长15；制动末段车头到16，越过终端格15 */
export const PRESET_HEAD_TERMINAL: BrakingPreset = {
  id: 'bk-head-terminal',
  name: '强制例 · 车头制动越过终端',
  short: '车头越终端',
  lesson: '整段制动位移6格：命令拍到13、制动拍到15（恰在终端格），再下一拍微步车头16 > 轨长15，最早越界在制动第2拍·微步1。',
  config: {
    trackLength: 15,
    trains: [
      { id: 't-term', label: '终端前列车（头10·长2·速3）', color: 'purple', length: 2, head: 10, speed: 3, command: 3 },
    ],
  },
};

/** 强制例 F / 恢复：间隔充足的安全双车构型；放行后实际微步轨迹必须与预测逐微步一致 */
export const PRESET_RECOVERY: BrakingPreset = {
  id: 'bk-recovery-consistency',
  name: '恢复 · 安全命令后预测与实际微步一致',
  short: '恢复·一致性',
  lesson: '前车停在格17，后车10/长1/速3 整段最多到16（3+2+1），全程不接触。释放后实际运行逐微步回放，与预测命令拍帧在每个微步（含中间微步2）完全一致。',
  config: {
    trackLength: 22,
    trains: [
      { id: 'rear', label: '后车 R（头10·长1·速3）', color: 'green', length: 1, head: 10, speed: 3, command: 3 },
      { id: 'front', label: '前车 F（头17·长1·停止）', color: 'gray', length: 1, head: 17, speed: 0, command: 0 },
    ],
  },
};

export const BRAKING_PRESETS: BrakingPreset[] = [
  PRESET_MID_CATCH,
  PRESET_CANONICAL,
  PRESET_HEAD_TERMINAL,
  PRESET_REAR_OOB,
  PRESET_RECOVERY,
];

export function cloneConfig(cfg: BrakingConfig): BrakingConfig {
  return structuredClone(cfg);
}
