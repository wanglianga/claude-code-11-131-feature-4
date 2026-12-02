// 直线制动实验视图的 React 状态：实验参数、实际运行时钟、微步回放光标。
// 预测永远由当前 liveConfig 经纯函数 predictBraking 现算（useMemo + 签名），
// 释放时再用最新配置直接调用 releaseCommand，因此修改速度/命令后旧预测
// 不可能给新命令放行；预测失败只记录拒绝，绝不推进 tick 时钟。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Chain } from '../engine/chains';
import {
  BRAKING_PRESETS,
  PRESET_MID_CATCH,
  cloneConfig,
  checkTickEndsOnly,
  predictBraking,
  projectChainToTrain,
  releaseCommand,
  simulateCommandTick,
} from '../engine/braking';
import type { BrakingConfig, BrakingConflict, BrakingTrainSpec, MicroFrame } from '../engine/braking';

export type BrakingSeed =
  | { kind: 'preset'; presetId?: string }
  | { kind: 'selection'; chain: Chain | null };

export interface Boundary {
  head: number;
  speed: number;
}

/** 一次已放行并实际执行的命令拍（帧即当时预测的命令拍微步帧） */
export interface ExecutedTick {
  index: number;
  adopted: Record<string, number>;
  frames: MicroFrame[];
  startBoundary: Record<string, Boundary>;
  endBoundary: Record<string, Boundary>;
  predictionSignature: string;
  /** 独立重跑命令拍模拟器与预测帧逐微步比对结果 */
  consistent: boolean;
}

export interface ReleaseOutcome {
  ok: boolean;
  conflict: BrakingConflict | null;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const MICRO_PLAY_MS = 260;

function presetConfig(presetId: string): BrakingConfig {
  const p = BRAKING_PRESETS.find((x) => x.id === presetId) ?? PRESET_MID_CATCH;
  return cloneConfig(p.config);
}

/** 父任务选定车串 → 直线实验种子：投影节数为车长，另配一列停止参照车 */
function selectionConfig(chain: Chain | null): BrakingConfig {
  if (chain && chain.ids.length > 0) {
    const projected = projectChainToTrain(chain, 10, { speed: 3, command: 3 });
    const front: BrakingTrainSpec = {
      id: 'front-ref',
      label: '前车参照（停止·长1）',
      color: 'gray',
      length: 1,
      head: 18,
      speed: 0,
      command: 0,
    };
    return { trackLength: 24, trains: [projected, front] };
  }
  return presetConfig(PRESET_MID_CATCH.id);
}

function initialBoundary(cfg: BrakingConfig): Record<string, Boundary> {
  return Object.fromEntries(cfg.trains.map((t) => [t.id, { head: t.head, speed: t.speed }]));
}

export function useBrakingLab(seed: BrakingSeed) {
  const [setup, setSetup] = useState<BrakingConfig>(() =>
    seed.kind === 'selection' ? selectionConfig(seed.chain) : presetConfig(seed.presetId ?? PRESET_MID_CATCH.id),
  );
  const [presetId, setPresetId] = useState<string>(() =>
    seed.kind === 'preset' ? seed.presetId ?? PRESET_MID_CATCH.id : 'projection',
  );
  const [tick, setTick] = useState(0);
  const [boundary, setBoundary] = useState<Record<string, Boundary>>(() => initialBoundary(setup));
  const [history, setHistory] = useState<ExecutedTick[]>([]);
  const [lastOutcome, setLastOutcome] = useState<ReleaseOutcome | null>(null);
  const [cursor, setCursor] = useState<{ hi: number; fi: number } | null>(null);
  const [playing, setPlaying] = useState(false);
  const [inspectRound, setInspectRound] = useState<number | null>(null);
  const [autoRunning, setAutoRunning] = useState(false);

  const autoToken = useRef(0);
  const playTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const liveConfigRef = useRef<BrakingConfig>(setup);
  const historyRef = useRef<ExecutedTick[]>([]);
  const boundaryRef = useRef(boundary);

  // 实时配置：实验参数中的 head/speed 是初始值；运行后用边界状态覆盖
  const liveConfig = useMemo<BrakingConfig>(
    () => ({
      trackLength: setup.trackLength,
      trains: setup.trains.map((t) => ({
        ...t,
        head: boundary[t.id]?.head ?? t.head,
        speed: boundary[t.id]?.speed ?? t.speed,
      })),
    }),
    [setup, boundary],
  );
  const prediction = useMemo(() => predictBraking(liveConfig), [liveConfig]);
  const naiveEnds = useMemo(() => checkTickEndsOnly(prediction), [prediction]);

  useEffect(() => {
    liveConfigRef.current = liveConfig;
    boundaryRef.current = boundary;
  }, [liveConfig, boundary]);
  useEffect(() => {
    historyRef.current = history;
  }, [history]);

  // 卸载清理计时器与自动循环
  useEffect(() => {
    return () => {
      autoToken.current += 1;
      if (playTimer.current) clearTimeout(playTimer.current);
    };
  }, []);

  /** 重置运行时钟到实验初始构型（结构性参数变化 / 切换预设 / 投影时调用） */
  const resetRun = useCallback((next?: BrakingConfig, nextPreset?: string) => {
    autoToken.current += 1;
    setAutoRunning(false);
    if (playTimer.current) clearTimeout(playTimer.current);
    setPlaying(false);
    setCursor(null);
    setInspectRound(null);
    setHistory([]);
    historyRef.current = [];
    setTick(0);
    setLastOutcome(null);
    const cfg = next ?? setup;
    if (next) setSetup(next);
    if (nextPreset !== undefined) setPresetId(nextPreset);
    const b = initialBoundary(cfg);
    setBoundary(b);
    boundaryRef.current = b;
  }, [setup]);

  const loadPreset = useCallback(
    (id: string) => {
      resetRun(presetConfig(id), id);
    },
    [resetRun],
  );

  const applyProjection = useCallback(
    (chain: Chain | null) => {
      resetRun(selectionConfig(chain), 'projection');
    },
    [resetRun],
  );

  /** 仅改本拍命令速度：不重置时钟，预测随签名立即重算 */
  const setCommand = useCallback((trainId: string, command: number) => {
    setSetup((s) => ({
      ...s,
      trains: s.trains.map((t) => (t.id === trainId ? { ...t, command } : t)),
    }));
    setLastOutcome(null);
  }, []);

  /** 改结构性实验参数（车长/初始车头/初始速度）：实验构型变化，时钟归零 */
  const editTrain = useCallback(
    (trainId: string, patch: Partial<Pick<BrakingTrainSpec, 'length' | 'head' | 'speed'>>) => {
      const next: BrakingConfig = {
        ...setup,
        trains: setup.trains.map((t) => (t.id === trainId ? { ...t, ...patch } : t)),
      };
      resetRun(next, 'custom');
    },
    [setup, resetRun],
  );

  const editTrackLength = useCallback(
    (n: number) => {
      const v = Math.max(1, Math.min(60, Math.floor(n) || 1));
      resetRun({ ...setup, trackLength: v }, 'custom');
    },
    [setup, resetRun],
  );

  /**
   * 释放当前命令：用最新配置现算裁决。
   * 拒绝 → 记录冲突、时钟不动；接受 → 追加实际拍并启动微步回放。
   */
  const release = useCallback((): ReleaseOutcome => {
    const cfg = liveConfigRef.current;
    const res = releaseCommand(cfg);
    if (!res.accepted) {
      const outcome: ReleaseOutcome = { ok: false, conflict: res.prediction.earliest };
      setLastOutcome(outcome);
      setPlaying(false);
      return outcome;
    }
    const sim = simulateCommandTick(cfg);
    const consistent = JSON.stringify(sim.frames) === JSON.stringify(res.commandFrames);
    const startBoundary: Record<string, Boundary> = Object.fromEntries(
      cfg.trains.map((t) => [t.id, { head: t.head, speed: t.speed }]),
    );
    const endBoundary: Record<string, Boundary> = Object.fromEntries(
      cfg.trains.map((t) => [t.id, { head: res.endHeads[t.id], speed: res.endSpeeds[t.id] }]),
    );
    const hi = historyRef.current.length;
    const rec: ExecutedTick = {
      index: hi,
      adopted: { ...res.prediction.adoptedSpeeds },
      frames: res.commandFrames,
      startBoundary,
      endBoundary,
      predictionSignature: res.prediction.signature,
      consistent,
    };
    historyRef.current = [...historyRef.current, rec];
    setHistory(historyRef.current);
    setBoundary(endBoundary);
    boundaryRef.current = endBoundary;
    setTick(hi + 1);
    setLastOutcome({ ok: true, conflict: null });
    setInspectRound(null);
    setCursor({ hi, fi: 0 });
    setPlaying(true);
    return { ok: true, conflict: null };
  }, []);

  const releaseRef = useRef(release);
  useEffect(() => {
    releaseRef.current = release;
  }, [release]);

  // 微步回放定时器
  useEffect(() => {
    if (!playing || !cursor) return;
    const rec = history[cursor.hi];
    if (!rec) {
      setPlaying(false);
      return;
    }
    if (cursor.fi >= rec.frames.length - 1) {
      setPlaying(false);
      return;
    }
    playTimer.current = setTimeout(() => {
      setCursor((c) => (c ? { ...c, fi: Math.min(c.fi + 1, rec.frames.length - 1) } : c));
    }, MICRO_PLAY_MS);
    return () => {
      if (playTimer.current) clearTimeout(playTimer.current);
    };
  }, [playing, cursor, history]);

  const stepPlay = useCallback(
    (delta: number) => {
      setPlaying(false);
      setCursor((c) => {
        if (!c) {
          const hi = historyRef.current.length - 1;
          if (hi < 0) return null;
          return { hi, fi: 0 };
        }
        const rec = historyRef.current[c.hi];
        const maxFi = rec ? rec.frames.length - 1 : 0;
        return { ...c, fi: Math.max(0, Math.min(maxFi, c.fi + delta)) };
      });
    },
    [],
  );

  const replayTick = useCallback((hi: number) => {
    if (!historyRef.current[hi]) return;
    setInspectRound(null);
    setCursor({ hi, fi: 0 });
    setPlaying(true);
  }, []);

  const stopPlayback = useCallback(() => setPlaying(false), []);

  const selectInspectRound = useCallback((round: number) => {
    setPlaying(false);
    setCursor(null);
    setInspectRound(round);
  }, []);

  const backToActual = useCallback(() => setInspectRound(null), []);

  /** 连续按当前命令逐拍释放，直到被拒、全部停车或用户停止 */
  const startAuto = useCallback(async () => {
    const token = ++autoToken.current;
    setAutoRunning(true);
    for (;;) {
      if (token !== autoToken.current) break;
      const out = releaseRef.current();
      if (!out.ok) break;
      await wait(MICRO_PLAY_MS * 4 + 250);
      if (token !== autoToken.current) break;
      const b = boundaryRef.current;
      if (Object.values(b).every((x) => x.speed === 0)) break;
    }
    if (token === autoToken.current) setAutoRunning(false);
  }, []);

  const stopAuto = useCallback(() => {
    autoToken.current += 1;
    setAutoRunning(false);
    setPlaying(false);
  }, []);

  /** 轨道视图当前应渲染的帧：实际回放光标 > 条带点检预测帧 > 当前实际边界帧 */
  const viewFrame = useMemo<MicroFrame | null>(() => {
    if (cursor) {
      const rec = history[cursor.hi];
      if (rec) return rec.frames[Math.min(cursor.fi, rec.frames.length - 1)] ?? null;
    }
    if (inspectRound !== null) {
      return prediction.frames.find((f) => f.round === inspectRound) ?? prediction.frames[0] ?? null;
    }
    return prediction.frames[0] ?? null;
  }, [cursor, history, inspectRound, prediction]);

  const cursorFrameIndex = cursor ? cursor.fi : null;

  return {
    // 数据
    setup,
    liveConfig,
    prediction,
    naiveEnds,
    presetId,
    tick,
    boundary,
    history,
    lastOutcome,
    cursor,
    cursorFrameIndex,
    playing,
    inspectRound,
    autoRunning,
    viewFrame,
    // 动作
    loadPreset,
    applyProjection,
    setCommand,
    editTrain,
    editTrackLength,
    release,
    resetRun: () => resetRun(),
    stepPlay,
    replayTick,
    stopPlayback,
    selectInspectRound,
    backToActual,
    startAuto,
    stopAuto,
  };
}

export type BrakingLab = ReturnType<typeof useBrakingLab>;
