import { describe, expect, it } from 'vitest';
import {
  BRAKING_PRESETS,
  BrakingCurveCache,
  PRESET_CANONICAL,
  PRESET_HEAD_TERMINAL,
  PRESET_MID_CATCH,
  PRESET_REAR_OOB,
  PRESET_RECOVERY,
  checkCurvesByInterval,
  checkTickEndsOnly,
  cloneConfig,
  effectiveSpeed,
  predictBraking,
  projectChainToTrain,
  releaseCommand,
  simulateCommandTick,
} from '../src/engine/braking';

describe('直线制动 · 速度采用与微步规则', () => {
  it('命令速度相对上一拍最多 ±1，并钳在 0..3', () => {
    expect(effectiveSpeed(0, 3)).toBe(1); // 急加速被限到 +1
    expect(effectiveSpeed(0, 0)).toBe(0);
    expect(effectiveSpeed(1, 3)).toBe(2);
    expect(effectiveSpeed(2, 0)).toBe(1); // 急减速被限到 -1
    expect(effectiveSpeed(3, 0)).toBe(2);
    expect(effectiveSpeed(3, 3)).toBe(3); // 保持
    expect(effectiveSpeed(3, 1)).toBe(2);
    expect(effectiveSpeed(0, 9)).toBe(1);
    expect(effectiveSpeed(3, -5)).toBe(2);
  });

  it('例题：车头10/长2/速3，保持3后减2、1，总共再走6格，最终车头16', () => {
    const p = predictBraking(PRESET_CANONICAL.config);
    expect(p.configError).toBeNull();
    expect(p.ok).toBe(true);
    expect(p.adoptedSpeeds['t-demo']).toBe(3);
    expect(p.ticks.map((t) => t.speeds['t-demo'])).toEqual([3, 2, 1]);
    expect(p.totalDisplacement['t-demo']).toBe(6);
    expect(p.finalHeads['t-demo']).toBe(16);
    expect(p.totalRounds).toBe(6);
    // 全部微步车头序列：命令拍 11/12/13，制动拍 14/15，末拍 16
    const heads = p.frames.filter((f) => f.micro > 0).map((f) => f.trains[0].head);
    expect(heads).toEqual([11, 12, 13, 14, 15, 16]);
    // 最终帧占格 [15,16]，长度保持
    const last = p.frames[p.frames.length - 1].trains[0];
    expect(last.cells).toEqual([15, 16]);
    expect(last.length).toBe(2);
  });
});

describe('直线制动 · 五个强制验证场景', () => {
  it('中间追及：拍末不重叠但第2微步同格 → 拒绝并定位最早冲突', () => {
    const cfg = PRESET_MID_CATCH.config;
    const p = predictBraking(cfg);
    expect(p.ok).toBe(false);
    expect(p.earliest).not.toBeNull();
    const c = p.earliest!;
    expect(c.kind).toBe('overlap');
    expect(c.stage).toBe('command');
    expect([c.tick, c.micro, c.round]).toEqual([0, 2, 2]);
    expect(c.cells).toEqual([12]);
    expect(c.trainIds.sort()).toEqual(['front', 'rear']);
    // 命令拍末帧（micro3）：后车13、前车12，占格不重叠 —— 朴素拍末检查会放行
    const tick0End = p.ticks[0].frames[p.ticks[0].frames.length - 1];
    expect(tick0End.micro).toBe(3);
    expect(tick0End.problems).toHaveLength(0);
    expect(tick0End.trains.map((t) => [t.id, t.head])).toEqual([
      ['rear', 13],
      ['front', 12],
    ]);
    const naive = checkTickEndsOnly(p);
    expect(naive.ok).toBe(true); // 只查拍末漏检
    // 全部中间微步都被枚举：初始1 + 3 + 2 + 1 = 7 帧
    expect(p.frames).toHaveLength(7);
    expect(p.frames.some((f) => f.problems.some((pr) => pr.kind === 'overlap' && pr.cells.includes(12)))).toBe(true);
    // 释放被拒：不产生执行拍、时钟不推进
    const rel = releaseCommand(cfg);
    expect(rel.accepted).toBe(false);
    expect(rel.commandFrames).toHaveLength(0);
  });

  it('车尾初始越界：初始帧即拒绝，定位轨外格 -1、0', () => {
    const p = predictBraking(PRESET_REAR_OOB.config);
    expect(p.ok).toBe(false);
    const c = p.earliest!;
    expect(c.kind).toBe('out-of-track');
    expect(c.stage).toBe('initial');
    expect([c.tick, c.micro]).toEqual([-1, 0]);
    expect(c.cells).toEqual([-1, 0]);
    expect(c.trainIds).toEqual(['t-oob']);
    expect(p.frames[0].trains[0].cells).toEqual([-1, 0, 1, 2, 3]);
  });

  it('车头制动越终端：轨长15时最早越界在制动第2拍微步1（车头16）', () => {
    const p = predictBraking(PRESET_HEAD_TERMINAL.config);
    expect(p.ok).toBe(false);
    const c = p.earliest!;
    expect(c.kind).toBe('out-of-track');
    expect([c.tick, c.micro]).toEqual([2, 1]);
    expect(c.cells).toEqual([16]);
    // 对照：轨长16 时同一制动曲线恰好停在终端格16，放行
    const safe = cloneConfig(PRESET_HEAD_TERMINAL.config);
    safe.trackLength = 16;
    const p16 = predictBraking(safe);
    expect(p16.ok).toBe(true);
    expect(p16.finalHeads['t-term']).toBe(16);
  });

  it('恢复：安全构型放行，实际命令拍微步与预测逐微步一致（含中间微步2）', () => {
    const cfg = PRESET_RECOVERY.config;
    const p = predictBraking(cfg);
    expect(p.ok).toBe(true);
    const rel = releaseCommand(cfg);
    expect(rel.accepted).toBe(true);
    // 独立重跑命令拍模拟器，帧序列与预测命令拍完全一致
    const sim = simulateCommandTick(cfg);
    expect(sim.frames).toEqual(p.ticks[0].frames);
    expect(rel.commandFrames).toEqual(p.ticks[0].frames);
    expect(JSON.stringify(sim.frames)).toBe(JSON.stringify(p.ticks[0].frames));
    // 中间微步（micro=2）：后车车头12，与预测帧逐字段一致
    const midActual = rel.commandFrames[1]; // frames[0]=micro1, [1]=micro2
    expect(midActual.micro).toBe(2);
    const rearMid = midActual.trains.find((t) => t.id === 'rear')!;
    expect(rearMid.head).toBe(12);
    const midPred = p.ticks[0].frames[1];
    expect(midActual).toEqual(midPred);
    // 拍末边界：后车13、前车17；采用速度均为命令速度
    expect(rel.endHeads).toEqual({ rear: 13, front: 17 });
    expect(rel.endSpeeds).toEqual({ rear: 3, front: 0 });
  });

  it('修改命令速度后旧预测不得给新命令放行（签名变化 + 重新裁决）', () => {
    const hot = cloneConfig(PRESET_HEAD_TERMINAL.config); // 命令3 → 越终端拒绝
    const p3 = predictBraking(hot);
    expect(p3.ok).toBe(false);
    expect(p3.signature).toContain('3');
    // 把命令改为 0：上一拍速度3，本拍只能降到2；制动总位移 2+1=3，终头13 安全
    const cool = cloneConfig(hot);
    cool.trains[0].command = 0;
    const p0 = predictBraking(cool);
    expect(p0.signature).not.toBe(p3.signature);
    expect(p0.adoptedSpeeds['t-term']).toBe(2);
    expect(p0.ok).toBe(true);
    expect(p0.finalHeads['t-term']).toBe(13);
    // 用新配置走释放裁决：接受；旧配置的释放结果仍为拒绝（输入绑定，无陈旧放行）
    expect(releaseCommand(cool).accepted).toBe(true);
    expect(releaseCommand(hot).accepted).toBe(false);
  });
});

describe('直线制动 · 两条核验路径一致 + 曲线缓存作废', () => {
  it('全部内置预设：逐拍重算路径与停车曲线区间核验给出相同最早冲突', () => {
    for (const preset of BRAKING_PRESETS) {
      const p = predictBraking(preset.config);
      const curve = checkCurvesByInterval(preset.config);
      const key = (c: typeof p.earliest | null) =>
        c ? `${c.kind}|t${c.tick}m${c.micro}r${c.round}|${c.cells.join(',')}` : 'SAFE';
      expect(key(curve.earliest), preset.id).toBe(key(p.earliest));
      // 曲线路径逐轮核验全部微步：安全预设查完所有帧；拒绝预设查到最早冲突帧为止
      const expectedChecked = p.earliest ? p.frames.indexOf(p.earliest.frame) + 1 : p.frames.length;
      expect(curve.roundsChecked, preset.id).toBe(expectedChecked);
    }
  });

  it('曲线缓存按 车长/车头/速度/命令/轨长 作废旧曲线', () => {
    const cache = new BrakingCurveCache();
    const cfg = PRESET_CANONICAL.config;
    const t = cfg.trains[0];
    const k1 = cache.keyOf(t, cfg.trackLength);
    const c1 = { trainId: t.id, key: k1, length: t.length, adopted: 3, points: [] };
    cache.set(c1);
    expect(cache.get(t, cfg.trackLength)?.key).toBe(k1);
    // 改命令 → key 变化，旧 key 不再命中
    const t2 = { ...t, command: 0 };
    expect(cache.keyOf(t2, cfg.trackLength)).not.toBe(k1);
    expect(cache.get(t2, cfg.trackLength)).toBeUndefined();
    // invalidate(id) 废掉该列车全部曲线
    cache.invalidate(t.id);
    expect(cache.size).toBe(0);
    // 改轨长同样换 key
    expect(cache.keyOf(t, 20)).not.toBe(k1);
  });
});

describe('父任务车串投影', () => {
  it('把选定链的节数投影为正整数车长并继承首车颜色/名称', () => {
    const chain4 = {
      ids: ['loco', 'r', 'b', 'g'],
      vehicles: [
        { id: 'loco', label: 'L1 机车', color: 'yellow' as const, kind: 'loco' },
        { id: 'r', label: 'R1 红车', color: 'red' as const, kind: 'wagon' },
        { id: 'b', label: 'B1 蓝车', color: 'blue' as const, kind: 'wagon' },
        { id: 'g', label: 'G1 绿车', color: 'green' as const, kind: 'wagon' },
      ],
    };
    const train = projectChainToTrain(chain4, 10);
    expect(train.length).toBe(4);
    expect(train.head).toBe(10);
    expect(train.color).toBe('yellow');
    expect(train.label).toContain('4 节');
    const p = predictBraking({ trackLength: 30, trains: [train] });
    expect(p.configError).toBeNull();
    expect(p.ok).toBe(true); // 长4 时尾格 7，制动终头16 → 占 [13,16]，在轨内
  });

  it('单车链投影车长为1', () => {
    const chain1 = {
      ids: ['load-loco'],
      vehicles: [{ id: 'load-loco', label: 'L1 机车', color: 'yellow' as const, kind: 'loco' }],
    };
    expect(projectChainToTrain(chain1, 12).length).toBe(1);
  });
});
