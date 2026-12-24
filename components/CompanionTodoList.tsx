"use client";

import { useI18n } from "@/hooks/useI18n";

import { useEffect, useRef, useState, type PointerEvent } from "react";
import { createCompanionId, MAX_COMPANION_TODOS, type CompanionTodo } from "@/lib/companion-store";
import { AliIcon } from "./AliIcon";
import styles from "./CompanionTodoList.module.css";

type Point = { x: number; y: number };
type DropTarget = { id: string; position: "before" | "after" };
type TodoDrag = { id: string; pointerId: number; startY: number; point: Point | null };

function findDropTarget(list: HTMLDivElement | null, { x, y }: Point, sourceId: string): DropTarget | null {
  const row = list?.ownerDocument.elementFromPoint(x, y)?.closest<HTMLElement>("[data-todo-id]");
  const id = row?.dataset.todoId;
  if (!row || row.parentElement !== list || !id || id === sourceId) return null;
  const bounds = row.getBoundingClientRect();
  return { id, position: y < bounds.top + bounds.height / 2 ? "before" : "after" };
}

function keepMatchingTarget(current: DropTarget | null, next: DropTarget | null) {
  return current?.id === next?.id && current?.position === next?.position ? current : next;
}

export function CompanionTodoList({ todos, busy, onChange }: {
  todos: CompanionTodo[]; busy: boolean;
  onChange: (update: (current: CompanionTodo[]) => CompanionTodo[]) => Promise<boolean>;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState("");
  const [reminder, setReminder] = useState(true);
  const [showCompleted, setShowCompleted] = useState(false);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const [removed, setRemoved] = useState<{ todo: CompanionTodo; index: number } | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
  const [orderNotice, setOrderNotice] = useState("");
  const drag = useRef<TodoDrag | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const active = todos.filter((todo) => !todo.completed).length;
  const visible = todos.filter((todo) => (showCompleted || !todo.completed) && todo.text.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));

  useEffect(() => {
    const scroller = list.current?.closest<HTMLElement>('[role="tabpanel"]');
    if (!dragging || !scroller) return;
    let frame: number;
    const scrollAtEdge = () => {
      const current = drag.current;
      if (!current?.point) return;
      const { x, y } = current.point;
      const bounds = scroller.getBoundingClientRect();
      if (x >= bounds.left && x < bounds.right && y >= bounds.top && y < bounds.bottom) {
        const previous = scroller.scrollTop;
        if (y - bounds.top < 24) scroller.scrollTop -= 10;
        else if (bounds.bottom - y < 24) scroller.scrollTop += 10;
        if (scroller.scrollTop !== previous) {
          const target = findDropTarget(list.current, current.point, current.id);
          setDropTarget(existing => keepMatchingTarget(existing, target));
        }
      }
      frame = requestAnimationFrame(scrollAtEdge);
    };
    frame = requestAnimationFrame(scrollAtEdge);
    return () => cancelAnimationFrame(frame);
  }, [dragging]);

  const add = async () => {
    const text = draft.trim();
    if (busy || !text || todos.length >= MAX_COMPANION_TODOS) return;
    const now = Date.now();
    if (await onChange((current) => [{ id: createCompanionId("todo"), text, completed: false, progress: 0, reminderEnabled: reminder, createdAt: now, updatedAt: now }, ...current])) {
      setDraft((current) => current.trim() === text ? "" : current);
      input.current?.focus();
    }
  };
  const update = (id: string, patch: Partial<CompanionTodo>) => onChange((current) => current.map((todo) => todo.id === id ? { ...todo, ...patch, updatedAt: Date.now() } : todo));
  const saveEdit = async () => {
    if (!editing || !editText.trim() || busy) return;
    if (await update(editing, { text: editText.trim() })) setEditing(null);
  };
  const clearDrag = (pointerId: number) => {
    const current = drag.current;
    if (!current || current.pointerId !== pointerId) return null;
    drag.current = null;
    setDragging(null);
    setDropTarget(null);
    if (list.current?.hasPointerCapture(pointerId)) list.current.releasePointerCapture(pointerId);
    return current;
  };
  const move = async (sourceId: string, targetId: string, position: DropTarget["position"]) => {
    if (busy || editing || sourceId === targetId) return;
    if (await onChange((current) => {
      const source = current.find(todo => todo.id === sourceId);
      if (!source || !current.some(todo => todo.id === targetId)) return current;
      const next = current.filter(todo => todo.id !== sourceId);
      const targetIndex = next.findIndex(todo => todo.id === targetId);
      next.splice(targetIndex + (position === "after" ? 1 : 0), 0, source);
      return next;
    })) setOrderNotice(t("pocketTodo.reordered"));
  };
  const startDrag = (event: PointerEvent<HTMLButtonElement>, id: string) => {
    if (busy || editing || drag.current || !event.isPrimary || event.button !== 0 || !list.current) return;
    // Keep the release in this list instead of starting a native drag from the desktop window.
    list.current.setPointerCapture(event.pointerId);
    drag.current = { id, pointerId: event.pointerId, startY: event.clientY, point: null };
  };
  const trackDrag = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || event.pointerId !== current.pointerId) return;
    if (!current.point) {
      if (Math.abs(event.clientY - current.startY) < 4) return;
      setDragging(current.id);
    }
    const point = { x: event.clientX, y: event.clientY };
    current.point = point;
    const target = findDropTarget(event.currentTarget, point, current.id);
    setDropTarget(existing => keepMatchingTarget(existing, target));
  };
  const finishDrag = (event: PointerEvent<HTMLDivElement>) => {
    const current = clearDrag(event.pointerId);
    if (!current?.point) return;
    const target = findDropTarget(event.currentTarget, { x: event.clientX, y: event.clientY }, current.id);
    if (target) void move(current.id, target.id, target.position);
  };

  return <section className={styles.todos} aria-label={t("pocketTodo.list")}>
    <header className={styles.heading}><div><h1>{t("pocketTodo.title")}</h1><p>{t("pocketTodo.progress", { active, completed: todos.length - active })}</p></div><button type="button" aria-pressed={showCompleted} onClick={() => setShowCompleted(!showCompleted)}>{showCompleted ? t("pocketTodo.hide") : t("pocketTodo.show")}</button></header>
    <form className={styles.capture} onSubmit={(event) => { event.preventDefault(); void add(); }}>
      <input ref={input} aria-label={t("pocketTodo.new")} placeholder={t("pocketTodo.addHint")} maxLength={240} value={draft} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => { if (event.nativeEvent.isComposing && event.key === "Enter") event.preventDefault(); }} />
      <button className={styles.reminder} type="button" aria-label={t("pocketTodo.newReminder")} aria-pressed={reminder} title={reminder ? t("pocketTodo.remindersOn") : t("pocketTodo.remindersOff")} onClick={() => setReminder(!reminder)}><AliIcon name={reminder ? "bell" : "bell-off"} size={17} /></button>
      <button className={styles.add} disabled={busy || !draft.trim() || todos.length >= MAX_COMPANION_TODOS}>{t("pocketTodo.add")}</button>
    </form>
    <p className={styles.hint}>{todos.length >= MAX_COMPANION_TODOS ? t("pocketTodo.full") : t("pocketTodo.hint")}</p>
    {todos.length > 5 || query ? <input className={styles.search} aria-label={t("pocketTodo.search")} placeholder={t("pocketTodo.searchHint")} value={query} onChange={(event) => setQuery(event.target.value)} /> : null}
    <div ref={list} className={styles.list} onPointerMove={trackDrag} onPointerUp={finishDrag}
      onPointerCancel={event => clearDrag(event.pointerId)}
      onLostPointerCapture={event => { if (event.target === event.currentTarget) clearDrag(event.pointerId); }}
      onKeyDown={event => {
        if (event.key === "Escape" && drag.current) {
          clearDrag(drag.current.pointerId);
          event.preventDefault();
        }
      }}>
      {visible.map((todo, index) => <article className={styles.row} data-todo-id={todo.id} data-done={todo.completed} data-dragging={dragging === todo.id} data-drop-position={dropTarget?.id === todo.id ? dropTarget.position : undefined} key={todo.id}>
      <button className={styles.dragHandle} type="button" aria-label={t("pocketTodo.sort", { text: todo.text })} title={t("pocketTodo.drag")} disabled={busy || editing !== null}
        onPointerDown={event => startDrag(event, todo.id)}
        onKeyDown={event => {
          if (drag.current || !event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
          event.preventDefault();
          const target = visible[index + (event.key === "ArrowUp" ? -1 : 1)];
          if (target) void move(todo.id, target.id, event.key === "ArrowUp" ? "before" : "after");
        }}><AliIcon name="menu" size={14} /></button>
      <button className={styles.check} type="button" aria-label={t(todo.completed ? "pocketTodo.reopen" : "pocketTodo.complete", { text: todo.text })} aria-pressed={todo.completed} disabled={busy} onClick={() => void update(todo.id, { completed: !todo.completed, progress: todo.completed ? 0 : 100 })}>{todo.completed ? "✓" : ""}</button>
      {editing === todo.id ? <form className={styles.edit} onSubmit={(event) => { event.preventDefault(); void saveEdit(); }}>
        <input autoFocus aria-label={t("pocketTodo.editHint")} maxLength={240} value={editText} onChange={(event) => setEditText(event.target.value)} onKeyDown={(event) => { if (event.key === "Escape") setEditing(null); if (event.key === "Enter" && event.nativeEvent.isComposing) event.preventDefault(); }} />
        <button disabled={busy || !editText.trim()}>{t("pocketTodo.save")}</button><button type="button" onClick={() => setEditing(null)}>{t("pocketTodo.cancel")}</button>
      </form> : <button className={styles.title} type="button" aria-label={t("pocketTodo.edit", { text: todo.text })} onClick={() => { setEditing(todo.id); setEditText(todo.text); }}>{todo.text}</button>}
      <div className={styles.actions}>
        {!todo.completed ? <button type="button" className={styles.reminder} aria-label={t("pocketTodo.reminder", { text: todo.text })} aria-pressed={Boolean(todo.reminderEnabled)} title={todo.reminderEnabled ? t("pocketTodo.disable") : t("pocketTodo.enable")} disabled={busy} onClick={() => void update(todo.id, { reminderEnabled: !todo.reminderEnabled })}><AliIcon name={todo.reminderEnabled ? "bell" : "bell-off"} size={16} /></button> : null}
        <button type="button" aria-label={t("pocketTodo.delete", { text: todo.text })} title={t("pocketTodo.deleteHint")} disabled={busy} onClick={async () => { const index = todos.findIndex((item) => item.id === todo.id); if (await onChange((current) => current.filter((item) => item.id !== todo.id))) { setRemoved({ todo, index }); if (editing === todo.id) setEditing(null); } }}><AliIcon name="delete" size={16} /></button>
      </div>
    </article>)}</div>
    {!visible.length ? <div className={styles.empty}><AliIcon name="check-circle" size={32} /><b>{query ? t("pocketTodo.noResults") : active === 0 && todos.length ? t("pocketTodo.allDone") : t("pocketTodo.empty")}</b><span>{query ? t("pocketTodo.tryAgain") : t("pocketTodo.emptyHint")}</span></div> : null}
    <footer className={styles.feedback} role="status">{removed ? <><span>{t("pocketTodo.deleted", { text: removed.todo.text })}</span><button type="button" disabled={busy || todos.length >= MAX_COMPANION_TODOS} onClick={async () => { if (await onChange((current) => { if (current.some((todo) => todo.id === removed.todo.id)) return current; const next = [...current]; next.splice(Math.min(removed.index, next.length), 0, removed.todo); return next; })) setRemoved(null); }}>{t("pocketTodo.undo")}</button></> : <span>{orderNotice || t("pocketTodo.shortcuts")}</span>}</footer>
  </section>;
}
