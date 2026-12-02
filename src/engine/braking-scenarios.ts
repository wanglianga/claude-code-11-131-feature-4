// 直线制动实验的可执行自检组：与 test/braking.test.ts 共用 src/engine/braking.ts。
// 覆盖题目强制的全部验证点：
//  1. 头10/长2/速3 保持3→2→1→0，再走6格终头16
//  2. 前车停止+后车速3：拍末不重叠但中间微步追及 → 最早冲突定位 + 朴素拍末漏检对照
//  3. 车尾初始越界拒绝
//  4. 车头制动越终端（轨长15 拒绝 / 轨长16 恰好安全）
//  5. 恢复构型放行后，实际命令拍微步与预测逐微步一致（含中间微步）
//  6. 修改命令速度后签名变化、旧预测不再放行新命令
//  7. 逐拍重算路径与停车曲线区间核验两路一致；曲线缓存随关键输入作废
//  8. 父任务车串（装车关真实链图）节数投影
import type { Assertion, CheckResult } from './scenarios';
import { buildChainGraph } from './chains';
import { LEVEL_LOADING } from './seed';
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
} from './braking';

export function runBrakingLabCheck(): CheckResult {
  const t0 = Date.now();
  const assertions: Assertion[] = [];
  const check = (name: string, cond: boolean, detail: string): void => {
    assertions.push({ name, pass: !!cond, detail });
  };

  try {
    // ---- 1. 例题数值 ----
    const cp = predictBraking(PRESET_CANONICAL.config);
    check('例题配置合法且预测放行', cp.configError === null && cp.ok, cp.configError ?? 'ok');
    check('例题命令拍采用速度=3（保持）', cp.adoptedSpeeds['t-demo'] === 3, `adopted=${cp.adoptedSpeeds['t-demo']}`);
    check('例题制动拍速度序列为 3→2→1', JSON.stringify(cp.ticks.map((t) => t.speeds['t-demo'])) === JSON.stringify([3, 2, 1]), JSON.stringify(cp.ticks.map((t) => t.speeds['t-demo'])));
    check('例题整段总位移=6、最终车头=16', cp.totalDisplacement['t-demo'] === 6 && cp.finalHeads['t-demo'] === 16, `disp=${cp.totalDisplacement['t-demo']} final=${cp.finalHeads['t-demo']}`);
    const canonicalHeads = cp.frames.filter((f) => f.micro > 0).map((f) => f.trains[0].head);
    check('例题全部微步车头序列 [11,12,13,14,15,16]', JSON.stringify(canonicalHeads) === JSON.stringify([11, 12, 13, 14, 15, 16]), JSON.stringify(canonicalHeads));
    check('例题末帧车长保持2、占格[15,16]', JSON.stringify(cp.frames[cp.frames.length - 1].trains[0].cells) === '[15,16]', JSON.stringify(cp.frames[cp.frames.length - 1].trains[0].cells));

    // ---- 2. 中间追及陷阱 ----
    const mp = predictBraking(PRESET_MID_CATCH.config);
    check('中间追及命令被拒绝', mp.ok === false && mp.earliest !== null, mp.ok ? '误放行' : mp.earliest?.message ?? '');
    const mc = mp.earliest!;
    check('最早冲突=命令拍μ2/全局轮2/格12/重叠', mc.kind === 'overlap' && mc.tick === 0 && mc.micro === 2 && mc.round === 2 && JSON.stringify(mc.cells) === '[12]', `${mc.kind} t${mc.tick}m${mc.micro}r${mc.round} cells=${JSON.stringify(mc.cells)}`);
    check('冲突归因包含后车rear与前车front', mc.trainIds.includes('rear') && mc.trainIds.includes('front'), JSON.stringify(mc.trainIds));
    const tick0End = mp.ticks[0].frames[mp.ticks[0].frames.length - 1];
    check('命令拍末帧μ3无冲突且车头为 rear13/front12（拍末不重叠）', tick0End.problems.length === 0 && JSON.stringify(tick0End.trains.map((t) => [t.id, t.head])) === JSON.stringify([['rear', 13], ['front', 12]]), JSON.stringify(tick0End.trains.map((t) => [t.id, t.head])));
    const naive = checkTickEndsOnly(mp);
    check('朴素拍末核验会误判安全（证明必须查中间微步）', naive.ok === true && naive.conflict === null, `naive.ok=${naive.ok}`);
    check('预测枚举全部7帧（初始+3+2+1微步）', mp.frames.length === 7, `frames=${mp.frames.length}`);
    const midRel = releaseCommand(PRESET_MID_CATCH.config);
    check('拒绝释放不产生执行帧（时钟不推进）', midRel.accepted === false && midRel.commandFrames.length === 0, `accepted=${midRel.accepted}`);

    // ---- 3. 车尾初始越界 ----
    const op = predictBraking(PRESET_REAR_OOB.config);
    const oc = op.earliest!;
    check('车尾初始越界被拒绝且定位初始帧', op.ok === false && oc.kind === 'out-of-track' && oc.stage === 'initial' && oc.tick === -1 && oc.micro === 0, `${oc.kind} stage=${oc.stage} t${oc.tick}m${oc.micro}`);
    check('越界格为 -1、0', JSON.stringify(oc.cells) === '[-1,0]', JSON.stringify(oc.cells));

    // ---- 4. 车头制动越终端 ----
    const tp = predictBraking(PRESET_HEAD_TERMINAL.config);
    const tc = tp.earliest!;
    check('轨长15：车头制动越终端，最早=制动T2μ1格16', tp.ok === false && tc.kind === 'out-of-track' && tc.tick === 2 && tc.micro === 1 && JSON.stringify(tc.cells) === '[16]', `${tc.kind} t${tc.tick}m${tc.micro} cells=${JSON.stringify(tc.cells)}`);
    const term16 = cloneConfig(PRESET_HEAD_TERMINAL.config);
    term16.trackLength = 16;
    const tp16 = predictBraking(term16);
    check('对照轨长16：同一曲线恰好停在终端格16并放行', tp16.ok === true && tp16.finalHeads['t-term'] === 16, `ok=${tp16.ok} final=${tp16.finalHeads['t-term']}`);

    // ---- 5. 恢复 + 预测/实际微步一致 ----
    const rp = predictBraking(PRESET_RECOVERY.config);
    check('恢复构型预测放行', rp.ok === true, rp.earliest?.message ?? 'ok');
    const rr = releaseCommand(PRESET_RECOVERY.config);
    check('恢复命令释放成功且有3个命令拍微步帧', rr.accepted === true && rr.commandFrames.length === 3, `accepted=${rr.accepted} frames=${rr.commandFrames.length}`);
    const sim = simulateCommandTick(PRESET_RECOVERY.config);
    check('独立命令拍模拟器与预测命令拍逐帧深相等', JSON.stringify(sim.frames) === JSON.stringify(rp.ticks[0].frames), 'frames equal');
    const midFrame = rr.commandFrames[1];
    const rearMid = midFrame.trains.find((t) => t.id === 'rear')!;
    check('中间微步μ2实际后车车头=12且与预测帧逐字段一致', midFrame.micro === 2 && rearMid.head === 12 && JSON.stringify(midFrame) === JSON.stringify(rp.ticks[0].frames[1]), `μ${midFrame.micro} rearHead=${rearMid.head}`);
    check('恢复拍末边界 rear13 / front17，采用速度 3/0', rr.endHeads['rear'] === 13 && rr.endHeads['front'] === 17 && rr.endSpeeds['rear'] === 3 && rr.endSpeeds['front'] === 0, JSON.stringify(rr.endHeads));

    // ---- 6. 改速度/命令后旧预测不放行 ----
    const hot = cloneConfig(PRESET_HEAD_TERMINAL.config);
    const pCmd3 = predictBraking(hot);
    check('命令3（上拍速3保持）在轨长15被拒', pCmd3.ok === false, 'reject');
    const cool = cloneConfig(hot);
    cool.trains[0].command = 0;
    check('命令0受±1钳制实际采用2', effectiveSpeed(3, 0) === 2 && predictBraking(cool).adoptedSpeeds['t-term'] === 2, 'adopted=2');
    const pCmd0 = predictBraking(cool);
    check('改命令后新预测放行且终头13（签名变化）', pCmd0.ok === true && pCmd0.finalHeads['t-term'] === 13 && pCmd0.signature !== pCmd3.signature, `ok=${pCmd0.ok} final=${pCmd0.finalHeads['t-term']}`);
    check('释放裁决与当前输入绑定：新命令接受、旧命令仍拒绝', releaseCommand(cool).accepted === true && releaseCommand(hot).accepted === false, 'bound to input');

    // ---- 7. 两路一致 + 缓存作废 ----
    for (const preset of BRAKING_PRESETS) {
      const p = predictBraking(preset.config);
      const curve = checkCurvesByInterval(preset.config);
      const keyOf = (c: typeof p.earliest) => (c ? `${c.kind}|t${c.tick}m${c.micro}|${c.cells.join(',')}` : 'SAFE');
      check(`两路核验一致：${preset.id}`, keyOf(curve.earliest) === keyOf(p.earliest), `path1=${keyOf(p.earliest)} path2=${keyOf(curve.earliest)}`);
    }
    const cache = new BrakingCurveCache();
    const demo = PRESET_CANONICAL.config.trains[0];
    const key = cache.keyOf(demo, PRESET_CANONICAL.config.trackLength);
    cache.set({ trainId: demo.id, key, length: demo.length, adopted: 3, points: [] });
    check('曲线缓存命中未改车', cache.get(demo, 24)?.key === key, 'hit');
    const changed = { ...demo, command: 0 };
    check('命令变动后曲线 key 变化、旧曲线不复用', cache.keyOf(changed, 24) !== key && cache.get(changed, 24) === undefined, 'invalidated by command');
    cache.invalidate(demo.id);
    check('invalidate(trainId) 清空对应曲线', cache.size === 0, `size=${cache.size}`);
    check('车长变动同样换 key', cache.keyOf({ ...demo, length: 3 }, 24) !== key, 'length key');

    // ---- 8. 父任务真实车串投影 ----
    const graph = buildChainGraph(LEVEL_LOADING.vehicles, LEVEL_LOADING.links);
    const locoChain = graph.chainOf.get('load-loco')!;
    const projLoco = projectChainToTrain(locoChain, 10);
    check('装车关默认选中机车链投影车长=1并继承黄色', projLoco.length === 1 && projLoco.color === 'yellow', `len=${projLoco.length} color=${projLoco.color}`);
    const wagonChain = graph.chainOf.get('load-red')!;
    const projWagons = projectChainToTrain(wagonChain, 10);
    check('红蓝蓝三节货车链投影车长=3', projWagons.length === 3, `len=${projWagons.length}`);
    const projPred = predictBraking({ trackLength: 30, trains: [projWagons] });
    check('投影车串可直接进入制动预测且配置合法', projPred.configError === null, projPred.configError ?? 'ok');
  } catch (e) {
    check('制动自检组无异常', false, e instanceof Error ? e.stack ?? e.message : String(e));
  }

  const ok = assertions.every((a) => a.pass);
  const passed = assertions.filter((a) => a.pass).length;
  return {
    id: 'braking-lab',
    title: '直线制动实验：微步追及·越界·终端·预测实际一致',
    ok,
    summary: ok ? `制动强制场景全部通过（${passed}/${assertions.length} 断言）` : `存在失败断言（${passed}/${assertions.length}）`,
    assertions,
    ms: Date.now() - t0,
  };
}
