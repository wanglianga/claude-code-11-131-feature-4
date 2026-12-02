import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Action, ColorId, Dir, GameState, Level } from '../engine/types';
import { createGame, dispatch } from '../engine/engine';
import { evaluateGoals, Evaluation } from '../engine/goals';
import { BUILTIN_LEVELS, createBlankLevel } from '../engine/seed';
import * as idb from '../db/idb';
import {
  EditorTool,
  OpResult,
  addGoal as opAddGoal,
  addLink as opAddLink,
  addVehicle as opAddVehicle,
  appendGoalCell as opAppendGoalCell,
  deleteVehicle as opDeleteVehicle,
  eraseAt as opEraseAt,
  moveVehicleTo as opMoveVehicleTo,
  paintCell as opPaintCell,
  removeGoal as opRemoveGoal,
  removeGoalSlot as opRemoveGoalSlot,
  removeLink as opRemoveLink,
  renameGoal as opRenameGoal,
  resizeDoc as opResizeDoc,
  setGoalExpect as opSetGoalExpect,
  updateVehicle as opUpdateVehicle,
  validateDoc,
} from '../editor/ops';

export type Mode = 'play' | 'edit';
export type TabId = 'play' | 'edit' | 'log' | 'checks';
export type ModalId = null | 'library' | 'checks' | 'help' | 'braking';
/** 直线制动实验打开时的种子：默认强制预设，或投影当前选中车串 */
export type BrakingSeedKind = 'default' | 'selection';

export interface Selection {
  kind: 'vehicle' | 'cell' | 'link' | null;
  id?: string;
}

export interface Interaction {
  mode: 'normal' | 'couple-pick' | 'unlink-pick';
  firstId?: string;
}

export interface Toast {
  id: number;
  kind: 'error' | 'ok' | 'info';
  text: string;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function useStudio() {
  const [customLevels, setCustomLevels] = useState<Level[]>([]);
  const [doc, setDoc] = useState<Level>(BUILTIN_LEVELS[0]);
  const [draft, setDraft] = useState<Level>(() => structuredClone(BUILTIN_LEVELS[0]));
  const [mode, setMode] = useState<Mode>('play');
  const [tab, setTab] = useState<TabId>('play');
  const [modal, setModal] = useState<ModalId>(null);
  const [brakingSeed, setBrakingSeed] = useState<BrakingSeedKind>('default');

  const [play, setPlay] = useState<GameState>(() => createGame(BUILTIN_LEVELS[0]));
  const [playPast, setPlayPast] = useState<GameState[]>([]);
  const [playFuture, setPlayFuture] = useState<GameState[]>([]);

  const [editPast, setEditPast] = useState<Level[]>([]);
  const [editFuture, setEditFuture] = useState<Level[]>([]);
  const [dirty, setDirty] = useState(false);

  const [selection, setSelection] = useState<Selection>(() => {
    const firstLoco = BUILTIN_LEVELS[0].vehicles.find((v) => v.kind === 'loco');
    return firstLoco ? { kind: 'vehicle', id: firstLoco.id } : { kind: null };
  });
  const [tool, setTool] = useState<EditorTool>('select');
  const [paintPiece, setPaintPiece] = useState<
    | { kind: 'plain'; ports: [Dir, Dir] }
    | { kind: 'switch'; trunk: Dir; branchA: Dir; branchB: Dir; choice: 'A' | 'B' }
    | { kind: 'buffer'; port: Dir }
  >({ kind: 'plain', ports: [3, 1] });
  const [vehicleColor, setVehicleColor] = useState<ColorId>('red');
  const [activeGoalId, setActiveGoalId] = useState<string | null>(null);

  const [interaction, setInteraction] = useState<Interaction>({ mode: 'normal' });
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [demoRunning, setDemoRunning] = useState(false);
  const [idbReady, setIdbReady] = useState(false);
  const demoToken = useRef(0);
  const toastId = useRef(0);
  const autosaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const levels = useMemo(() => {
    const byId = new Map<string, Level>();
    for (const l of BUILTIN_LEVELS) byId.set(l.id, l);
    for (const l of customLevels) byId.set(l.id, l); // 已保存工程覆盖同名内置关
    return [...byId.values()];
  }, [customLevels]);

  const pushToast = useCallback((kind: Toast['kind'], text: string) => {
    const id = ++toastId.current;
    setToasts((t) => [...t.slice(-4), { id, kind, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 5200);
  }, []);

  // 启动时加载 IndexedDB 工程库
  useEffect(() => {
    idb
      .listProjects()
      .then((ls) => {
        setCustomLevels(ls);
        setIdbReady(true);
      })
      .catch((e) => {
        setIdbReady(true);
        console.warn('IndexedDB 工程加载失败', e);
      });
  }, []);

  // 试玩进度自动保存（防抖）
  useEffect(() => {
    if (mode !== 'play') return;
    if (autosaveTimer.current) clearTimeout(autosaveTimer.current);
    autosaveTimer.current = setTimeout(() => {
      idb.saveSession(play).catch(() => undefined);
    }, 900);
    return () => {
      if (autosaveTimer.current) clearTimeout(autosaveTimer.current);
    };
  }, [play, mode]);

  const evaluation: Evaluation = useMemo(() => {
    if (mode === 'play') return evaluateGoals(doc, play);
    return evaluateGoals(draft, createGame(draft));
  }, [mode, doc, draft, play]);

  // ---------------- 关卡打开 / 模式切换 ----------------

  const openLevel = useCallback(
    (lv: Level, asEdit = false) => {
      demoToken.current += 1;
      setDemoRunning(false);
      setDoc(lv);
      setDraft(structuredClone(lv));
      setPlay(createGame(lv));
      setPlayPast([]);
      setPlayFuture([]);
      setEditPast([]);
      setEditFuture([]);
      setDirty(false);
      setInteraction({ mode: 'normal' });
      setTool('select');
      const firstLoco = lv.vehicles.find((v) => v.kind === 'loco');
      setSelection(firstLoco ? { kind: 'vehicle', id: firstLoco.id } : { kind: null });
      setMode(asEdit ? 'edit' : 'play');
      setTab(asEdit ? 'edit' : 'play');
      setModal(null);
    },
    [],
  );

  const newProject = useCallback(() => {
    const lv = createBlankLevel('我的调车场');
    openLevel(lv, true);
    pushToast('info', '已创建空白工程：先用「轨道」工具在网格上画格。');
  }, [openLevel, pushToast]);

  const switchMode = useCallback(
    (m: Mode) => {
      demoToken.current += 1;
      setDemoRunning(false);
      setInteraction({ mode: 'normal' });
      if (m === 'edit') {
        setDraft((d) => (d.id === doc.id ? d : structuredClone(doc)));
        setMode('edit');
        setTab('edit');
      } else {
        // 以编辑稿作为试玩工程，重置运行态
        setDoc(draft);
        setPlay(createGame(draft));
        setPlayPast([]);
        setPlayFuture([]);
        setSelection((s) => {
          if (s.kind === 'vehicle' && draft.vehicles.some((v) => v.id === s.id)) return s;
          const loco = draft.vehicles.find((v) => v.kind === 'loco');
          return loco ? { kind: 'vehicle', id: loco.id } : { kind: null };
        });
        setMode('play');
        setTab('play');
      }
    },
    [doc, draft],
  );

  // ---------------- 试玩动作 + 撤销/重做 ----------------

  const runAction = useCallback(
    (action: Action): boolean => {
      const res = dispatch(doc, play, action);
      if (res.ok) {
        setPlayPast((p) => [...p.slice(-99), { ...play, lastMove: null }]);
        setPlayFuture([]);
      }
      setPlay(res.state);
      if (!res.ok && res.rejection) {
        pushToast('error', res.rejection.message);
      }
      return res.ok;
    },
    [doc, play, pushToast],
  );

  const undoPlay = useCallback(() => {
    setPlayPast((past) => {
      if (past.length === 0) return past;
      const prev = past[past.length - 1];
      setPlayFuture((f) => [play, ...f].slice(0, 100));
      setPlay({ ...prev, lastMove: null, lastError: null });
      return past.slice(0, -1);
    });
  }, [play]);

  const redoPlay = useCallback(() => {
    setPlayFuture((future) => {
      if (future.length === 0) return future;
      const next = future[0];
      setPlayPast((p) => [...p.slice(-99), { ...play, lastMove: null }]);
      setPlay({ ...next, lastMove: null, lastError: null });
      return future.slice(1);
    });
  }, [play]);

  const resetPlay = useCallback(() => {
    demoToken.current += 1;
    setDemoRunning(false);
    setPlay(createGame(doc));
    setPlayPast([]);
    setPlayFuture([]);
    setInteraction({ mode: 'normal' });
    pushToast('info', '试玩状态已重置为关卡初始布局。');
  }, [doc, pushToast]);

  const stopDemo = useCallback(() => {
    demoToken.current += 1;
    setDemoRunning(false);
  }, []);

  /** 播放内置/当前工程附带的已验证解法（动画只演已裁决步骤） */
  const playDemo = useCallback(async () => {
    const script = doc.solution;
    if (!script || script.length === 0) {
      pushToast('info', '当前工程没有附带解法脚本；可在「自检」面板运行内置关卡验证。');
      return;
    }
    const token = ++demoToken.current;
    setDemoRunning(true);
    setMode('play');
    setTab('play');
    setPlay(createGame(doc));
    setPlayPast([]);
    setPlayFuture([]);
    let cur = createGame(doc);
    for (let i = 0; i < script.length; i++) {
      if (demoToken.current !== token) return; // 被停止/切换
      await wait(300); // 等上一步动画接近播完
      if (demoToken.current !== token) return;
      const res = dispatch(doc, cur, script[i]);
      cur = res.state;
      setPlay(cur);
      if (!res.ok) {
        pushToast('error', `解法第 ${i + 1} 步被拒：${res.rejection?.message ?? ''}`);
        setDemoRunning(false);
        return;
      }
    }
    setDemoRunning(false);
    pushToast('ok', `解法播放完成（${script.length} 步），终点判定：${evaluateGoals(doc, cur).allOk ? '成功' : '未达成'}`);
  }, [doc, pushToast]);

  const savePlaySession = useCallback(async () => {
    try {
      await idb.saveSession(play);
      pushToast('ok', '试玩进度已保存到 IndexedDB（sessions 仓库）。');
    } catch (e) {
      pushToast('error', `保存失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }, [play, pushToast]);

  const loadPlaySession = useCallback(async () => {
    try {
      const s = await idb.loadSession(doc.id);
      if (!s) {
        pushToast('info', '该关卡还没有存档进度。');
        return;
      }
      demoToken.current += 1;
      setDemoRunning(false);
      setPlay(s);
      setPlayPast([]);
      setPlayFuture([]);
      pushToast('ok', `已恢复 ${doc.name} 的试玩存档（第 ${s.seq} 步）。`);
    } catch (e) {
      pushToast('error', `读取存档失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }, [doc, pushToast]);

  // ---------------- 编辑器历史与提交 ----------------

  const commitDraft = useCallback(
    (next: Level | OpResult, errorToast = true): boolean => {
      const doc2: Level = 'doc' in next ? next.doc : next;
      const error = 'error' in next ? next.error : undefined;
      if (error) {
        if (errorToast) pushToast('error', error);
        return false;
      }
      setEditPast((p) => [...p.slice(-79), structuredClone(draft)]);
      setEditFuture([]);
      setDraft(doc2);
      setDirty(true);
      return true;
    },
    [draft, pushToast],
  );

  /** 文本输入等高频变更：直接更新草稿，不进撤销栈（结构性变更仍走 commitDraft） */
  const patchDraft = useCallback((next: Level) => {
    setDraft(next);
    setDirty(true);
  }, []);

  const undoEdit = useCallback(() => {
    setEditPast((past) => {
      if (past.length === 0) return past;
      const prev = past[past.length - 1];
      setEditFuture((f) => [structuredClone(draft), ...f].slice(0, 80));
      setDraft(prev);
      setDirty(true);
      return past.slice(0, -1);
    });
  }, [draft]);

  const redoEdit = useCallback(() => {
    setEditFuture((future) => {
      if (future.length === 0) return future;
      const next = future[0];
      setEditPast((p) => [...p.slice(-79), structuredClone(draft)]);
      setDraft(next);
      setDirty(true);
      return future.slice(1);
    });
  }, [draft]);

  const saveProject = useCallback(async () => {
    const toSave: Level = { ...draft, updatedAt: Date.now() };
    setDraft(toSave);
    try {
      await idb.saveProject(toSave);
      const ls = await idb.listProjects();
      setCustomLevels(ls);
      setDirty(false);
      pushToast('ok', `工程「${toSave.name}」已保存到 IndexedDB，可在「工程库」中重新打开。`);
    } catch (e) {
      pushToast('error', `工程保存失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }, [draft, pushToast]);

  const deleteProject = useCallback(
    async (id: string) => {
      await idb.deleteProject(id);
      const ls = await idb.listProjects();
      setCustomLevels(ls);
      if (doc.id === id) openLevel(BUILTIN_LEVELS[0]);
      pushToast('info', '工程已从 IndexedDB 删除。');
    },
    [doc.id, openLevel, pushToast],
  );

  // ---------------- 画布交互（编辑器） ----------------

  const editorPaintAt = useCallback(
    (x: number, y: number) => {
      const cellId = `cell-${x}-${y}`;
      if (tool === 'track') {
        commitDraft(opPaintCell(draft, x, y, paintPiece.kind === 'plain' ? paintPiece : { kind: 'plain', ports: [3, 1] }));
      } else if (tool === 'switch') {
        const piece = paintPiece.kind === 'switch' ? paintPiece : { kind: 'switch' as const, trunk: 3 as Dir, branchA: 1 as Dir, branchB: 0 as Dir, choice: 'A' as const };
        commitDraft(opPaintCell(draft, x, y, piece));
      } else if (tool === 'buffer') {
        const port = paintPiece.kind === 'buffer' ? paintPiece.port : (1 as Dir);
        commitDraft(opPaintCell(draft, x, y, { kind: 'buffer', port }));
      } else if (tool === 'loco' || tool === 'wagon') {
        const r = opAddVehicle(draft, tool, vehicleColor, x, y);
        if (commitDraft(r)) {
          const added = r.doc.vehicles[r.doc.vehicles.length - 1];
          setSelection({ kind: 'vehicle', id: added.id });
        }
      } else if (tool === 'erase') {
        commitDraft(opEraseAt(draft, x, y));
      } else if (tool === 'goal') {
        if (!draft.cells.some((c) => c.id === cellId)) {
          pushToast('error', '目标读格必须是已绘制的轨道格。');
          return;
        }
        const goalId = activeGoalId && draft.goals.some((g) => g.id === activeGoalId)
          ? activeGoalId
          : draft.goals[draft.goals.length - 1]?.id ?? null;
        const r = opAppendGoalCell(draft, goalId, cellId);
        if (commitDraft(r)) {
          const gid = r.doc.goals[r.doc.goals.length - 1]?.id;
          // appendGoalCell 可能新建了目标；找到包含该格的目标
          const owner = r.doc.goals.find((g) => g.cells.includes(cellId));
          setActiveGoalId(owner?.id ?? gid ?? null);
        }
      }
    },
    [tool, paintPiece, vehicleColor, draft, commitDraft, activeGoalId, pushToast],
  );

  const editorClickCell = useCallback(
    (cellId: string, x: number, y: number) => {
      if (mode !== 'edit') return;
      if (tool === 'select') setSelection({ kind: 'cell', id: cellId });
      else editorPaintAt(x, y);
    },
    [mode, tool, editorPaintAt],
  );

  const editorClickVehicle = useCallback(
    (v: Level['vehicles'][number]) => {
      if (mode !== 'edit') return;
      if (tool === 'link') {
        if (selection.kind !== 'vehicle') {
          setSelection({ kind: 'vehicle', id: v.id });
          pushToast('info', `已选 ${v.label} 作为挂接一端，请点击相邻的另一端车辆。`);
        } else if (selection.id === v.id) {
          setSelection({ kind: null });
        } else {
          const r = opAddLink(draft, selection.id!, v.id);
          if (commitDraft(r)) {
            setSelection({ kind: 'vehicle', id: v.id });
            pushToast('ok', '挂接已建立（可用「拆钩」工具或撤销移除）。');
          }
        }
        return;
      }
      if (tool === 'erase') {
        commitDraft(opDeleteVehicle(draft, v.id));
        setSelection({ kind: null });
        return;
      }
      // select / 车辆工具下点击已有车辆：选中并在属性面板编辑
      setSelection({ kind: 'vehicle', id: v.id });
    },
    [mode, tool, draft, selection, commitDraft, pushToast],
  );

  const editorPlaceVehicleAt = useCallback(
    (kind: 'loco' | 'wagon', color: import('../engine/types').ColorId, x: number, y: number) => {
      const r = opAddVehicle(draft, kind, color, x, y);
      if (commitDraft(r)) {
        const added = r.doc.vehicles[r.doc.vehicles.length - 1];
        setSelection({ kind: 'vehicle', id: added.id });
      }
    },
    [draft, commitDraft],
  );

  const editorMoveVehicle = useCallback(
    (vehicleId: string, x: number, y: number) => {
      const r = opMoveVehicleTo(draft, vehicleId, x, y);
      commitDraft(r);
    },
    [draft, commitDraft],
  );

  const editorClickLink = useCallback(
    (linkId: string) => {
      if (mode !== 'edit') return;
      if (tool === 'unlink' || tool === 'erase') {
        commitDraft(opRemoveLink(draft, linkId));
        setSelection({ kind: null });
      } else {
        setSelection({ kind: 'link', id: linkId });
      }
    },
    [mode, tool, draft, commitDraft],
  );

  // ---------------- 试玩画布交互 ----------------

  const playClickVehicle = useCallback(
    (v: GameState['vehicles'][number]) => {
      if (mode !== 'play') return;
      if (interaction.mode === 'couple-pick') {
        if (!interaction.firstId) {
          setInteraction({ mode: 'couple-pick', firstId: v.id });
          setSelection({ kind: 'vehicle', id: v.id });
          pushToast('info', `挂接第一端：${v.label}。请点击与它隔一条接通轨道的端部车辆（可在棋盘上先移动到位）。`);
        } else if (interaction.firstId === v.id) {
          setInteraction({ mode: 'normal' });
        } else {
          const ok = runAction({ type: 'couple', a: interaction.firstId, b: v.id });
          setInteraction({ mode: 'normal' });
          if (ok) setSelection({ kind: 'vehicle', id: v.id });
        }
        return;
      }
      if (interaction.mode === 'unlink-pick') {
        pushToast('info', '脱钩模式请点击两车之间的连接器（棋盘上的小挂钩）。');
        return;
      }
      setSelection({ kind: 'vehicle', id: v.id });
    },
    [mode, interaction, runAction, pushToast],
  );

  const playClickLink = useCallback(
    (linkId: string) => {
      if (mode !== 'play') return;
      if (interaction.mode === 'unlink-pick') {
        runAction({ type: 'uncouple', linkId });
        setInteraction({ mode: 'normal' });
      } else {
        setSelection({ kind: 'link', id: linkId });
      }
    },
    [mode, interaction, runAction],
  );

  const playClickCell = useCallback(
    (cellId: string, kind: string) => {
      if (mode !== 'play') return;
      if (kind === 'switch') {
        runAction({ type: 'switch', cellId });
      } else if (interaction.mode === 'normal') {
        setSelection({ kind: null });
      }
    },
    [mode, runAction, interaction.mode],
  );

  const startCoupleMode = useCallback(() => {
    setInteraction({ mode: 'couple-pick' });
    pushToast('info', '挂接模式：依次点击要连接的两个车列端部车辆。');
  }, [pushToast]);

  const startUnlinkMode = useCallback(() => {
    setInteraction({ mode: 'unlink-pick' });
    pushToast('info', '脱钩模式：点击要断开的那一处连接器。');
  }, [pushToast]);

  const cancelInteraction = useCallback(() => setInteraction({ mode: 'normal' }), []);

  /** 打开直线制动实验视图；selection 时把当前选中车串投影为实验车长 */
  const openBrakingLab = useCallback((seed: BrakingSeedKind = 'default') => {
    setBrakingSeed(seed);
    setModal('braking');
  }, []);

  // ---------------- 键盘快捷键 ----------------

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
      if (e.key === 'Escape') {
        setModal(null);
        setInteraction({ mode: 'normal' });
        return;
      }
      if (typing) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (mode === 'play') (e.shiftKey ? redoPlay : undoPlay)();
        else (e.shiftKey ? redoEdit : undoEdit)();
        return;
      }
      if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        if (mode === 'play') redoPlay();
        else redoEdit();
        return;
      }
      if (mode === 'play' && !modal && selection.kind === 'vehicle') {
        if (e.key === 'h' || e.key === 'H') runAction({ type: 'move', vehicleId: selection.id!, end: 'head' });
        if (e.key === 't' || e.key === 'T') runAction({ type: 'move', vehicleId: selection.id!, end: 'tail' });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mode, modal, selection, runAction, undoPlay, redoPlay, undoEdit, redoEdit]);

  const editorWarnings = useMemo(() => validateDoc(draft), [draft]);

  return {
    // data
    levels, doc, draft, mode, tab, modal,
    play, evaluation, customLevels, idbReady,
    selection, tool, paintPiece, vehicleColor, interaction, toasts,
    demoRunning, editorWarnings, dirty, activeGoalId,
    playPastCount: playPast.length, playFutureCount: playFuture.length,
    editPastCount: editPast.length, editFutureCount: editFuture.length,
    // setters
    setTab, setModal, setSelection, setTool, setPaintPiece, setVehicleColor, setActiveGoalId,
    setMode: switchMode,
    brakingSeed, openBrakingLab,
    // level lifecycle
    openLevel, newProject, saveProject, deleteProject,
    // play
    runAction, undoPlay, redoPlay, resetPlay, playDemo, stopDemo,
    savePlaySession, loadPlaySession,
    startCoupleMode, startUnlinkMode, cancelInteraction,
    playClickVehicle, playClickLink, playClickCell,
    // editor
    commitDraft, patchDraft, undoEdit, redoEdit,
    editorPaintAt, editorClickCell, editorClickVehicle, editorPlaceVehicleAt,
    editorMoveVehicle, editorClickLink,
    ops: {
      addGoal: opAddGoal, removeGoal: opRemoveGoal, renameGoal: opRenameGoal,
      removeGoalSlot: opRemoveGoalSlot, setGoalExpect: opSetGoalExpect,
      updateVehicle: opUpdateVehicle, deleteVehicle: opDeleteVehicle,
      removeLink: opRemoveLink, resize: opResizeDoc, appendGoalCell: opAppendGoalCell,
    },
    pushToast,
  };
}

export type Studio = ReturnType<typeof useStudio>;
