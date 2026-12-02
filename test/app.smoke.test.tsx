// @vitest-environment jsdom
// React 运行时冒烟：真实挂载 App，验证渲染、试玩动作、场景自检弹窗（含 IndexedDB）、工程库。
import 'fake-indexeddb/auto';
import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import App from '../src/App';

// jsdom 不实现 rAF，Board 动画钩子需要；并开启 React act 环境标记
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
if (!globalThis.requestAnimationFrame) {
  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) =>
    setTimeout(() => cb(performance.now()), 16) as unknown as number) as typeof requestAnimationFrame;
  globalThis.cancelAnimationFrame = ((id: number) => clearTimeout(id)) as typeof cancelAnimationFrame;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function buttonByText(text: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll('button')].find((b) => (b.textContent ?? '').includes(text)) as
    | HTMLButtonElement
    | undefined;
}

async function clickButton(text: string): Promise<void> {
  const btn = buttonByText(text);
  expect(btn, `找不到按钮：${text}`).toBeTruthy();
  await act(async () => {
    btn!.click();
    await sleep(30);
  });
}

async function waitForText(text: string, timeoutMs = 15000): Promise<void> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if ((document.body.textContent ?? '').includes(text)) return;
    await act(async () => {
      await sleep(100);
    });
  }
  throw new Error(`等待文本超时：${text}`);
}

describe('App React 运行时冒烟', () => {
  let container: HTMLElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    document.body.innerHTML = '<div id="smoke-root"></div>';
    container = document.getElementById('smoke-root')!;
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
      await sleep(20);
    });
  });

  it('挂载后渲染棋盘、默认选中机车，首端推进改变车串坐标', async () => {
    await act(async () => {
      root.render(<App />);
      await sleep(120); // 等 IndexedDB 工程列表 effect
    });

    expect(document.body.textContent).toContain('调车轨道工坊');
    expect(document.querySelector('svg.board-svg')).toBeTruthy();
    // 默认关卡是装车关，默认选中机车 L1（车串面板显示完整名称与坐标 1,5）
    const coordNode = () => document.querySelector('.chain-coord')?.textContent ?? '';
    expect(document.body.textContent).toContain('L1 机车');
    expect(coordNode()).toBe('1,5');
    // 棋盘上有 SVG 轨道路径与车辆标签
    expect(document.querySelectorAll('.rail-line').length).toBeGreaterThan(10);

    // 点击「首端推进（H）」：机车 (1,5) -> (2,5)
    await clickButton('首端推进');
    await sleep(340); // 等动画钩子跑完
    expect(document.body.textContent).toContain('第 1 次裁决');
    expect(coordNode()).toBe('2,5');
    // 撤销按钮可用，点击后坐标回到 1,5 且撤销按钮重新禁用
    const undo = buttonByText('撤销');
    expect(undo?.disabled).toBe(false);
    await clickButton('撤销');
    expect(coordNode()).toBe('1,5');
    expect(buttonByText('撤销')?.disabled).toBe(true);
  }, 30000);

  it('场景自检弹窗在浏览器环境跑完 7 个场景且全部通过', async () => {
    await act(async () => {
      root.render(<App />);
      await sleep(100);
    });
    await clickButton('场景自检');
    await waitForText('7/7 场景通过', 20000);
    const summary = document.querySelector('.check-summary')?.textContent ?? '';
    expect(summary).toContain('7/7 场景通过');
    // 七个场景卡片都渲染了断言
    expect(document.querySelectorAll('.check-card').length).toBe(7);
    expect(document.querySelectorAll('.assert-row.fail').length).toBe(0);
    // 关闭弹窗
    await act(async () => {
      (document.querySelector('.modal-close') as HTMLButtonElement).click();
      await sleep(50);
    });
    expect(document.querySelector('.modal')).toBeFalsy();
  }, 40000);

  it('直线制动实验视图：中间追及拒绝且时钟不进，恢复预设放行并记录逐微步一致', async () => {
    await act(async () => {
      root.render(<App />);
      await sleep(120); // 等 IndexedDB effect
    });

    // 顶栏入口打开制动实验（默认载入「中间追及陷阱」强制预设）
    await clickButton('直线制动实验');
    await waitForText('时空占用条带', 5000);
    expect(document.body.textContent).toContain('最早冲突');
    // 条带渲染 7 帧（初始 + 命令拍3微步 + 制动2 + 制动1）
    expect(document.querySelectorAll('[data-testid="band-row"]').length).toBe(7);
    const clockText = () => document.querySelector('[data-testid="blab-clock"]')?.textContent ?? '';
    expect(clockText()).toContain('第 0 拍');

    // 释放被拒：裁决横幅为拒绝，时钟保持第 0 拍
    await clickButton('校验并释放');
    await sleep(120);
    expect(clockText()).toContain('第 0 拍');
    expect(document.querySelector('[data-testid="blab-verdict"]')?.textContent).toContain('命令拒绝');

    // 切换到「恢复·一致性」安全预设：实时预测转为放行
    await clickButton('恢复·一致性');
    await waitForText('命令放行', 5000);
    await clickButton('校验并释放');
    await act(async () => {
      await sleep(650); // 等微步回放定时器推进
    });
    expect(clockText()).toContain('第 1 拍');
    expect(document.body.textContent).toContain('预测=实际 逐微步一致');
    expect(document.querySelectorAll('[data-testid="consistency-badge"]').length).toBeGreaterThan(0);

    // 模态内「投影选中车串」：默认选中装车关机车 L1（单车链 → 车长1）
    await clickButton('投影选中车串');
    await waitForText('投影车串', 5000);
    expect(document.body.textContent).toContain('投影车串·L1 机车（1 节）');
    expect(clockText()).toContain('第 0 拍'); // 投影是新实验，时钟归零

    // 命令速度按钮可点且改变实时裁决（车头越终端预设 + 命令0 降速放行）
    await clickButton('车头越终端');
    await waitForText('命令拒绝', 5000);
    const cmd0 = document.querySelector('[data-testid="cmd-btn"][data-train="t-term"][data-speed="0"]') as HTMLButtonElement;
    expect(cmd0).toBeTruthy();
    await act(async () => {
      cmd0!.click();
      await sleep(80);
    });
    expect(document.querySelector('[data-testid="blab-verdict"]')?.textContent).toContain('命令放行');
  }, 45000);

  it('工程库列出内置关卡；编辑模式显示工具与目标编辑', async () => {
    await act(async () => {
      root.render(<App />);
      await sleep(100);
    });
    await clickButton('工程库');
    await waitForText('装车作业 · 三色货车入线', 5000);
    expect(document.querySelectorAll('.lib-card').length).toBeGreaterThanOrEqual(5);
    await act(async () => {
      (document.querySelector('.modal-close') as HTMLButtonElement).click();
      await sleep(50);
    });
    // 切换到编辑模式
    await clickButton('编辑创作');
    await waitForText('绘制工具', 3000);
    expect(document.querySelectorAll('.tool-btn').length).toBe(10);
    expect(document.body.textContent).toContain('作者诊断');
    // 保存工程按钮存在
    expect(buttonByText('保存工程')).toBeTruthy();
  }, 30000);
});
