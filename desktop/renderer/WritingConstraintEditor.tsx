import { useLayoutEffect, useRef, useState } from "react";
import {
  CONSTRAINT_KINDS, CONSTRAINT_LABELS, MAX_CONSTRAINT_TEXT,
  type ConstraintSelection, type WritingConstraint,
} from "./writing-constraints";

export type ConstraintEdit = { item: WritingConstraint; editing: boolean };

export function WritingConstraintEditor({ items, changedRanges, edit, disabled, readSelection, onStart,
  onChange, onApply, onRemove, onCancel, open, onToggle }: {
  items: WritingConstraint[];
  changedRanges: Set<string>;
  edit: ConstraintEdit | null;
  disabled: boolean;
  readSelection: () => ConstraintSelection | null;
  onStart: (item?: WritingConstraint) => void;
  onChange: (item: WritingConstraint) => void;
  onApply: () => void;
  onRemove: (id: string) => void;
  onCancel: () => void;
  open: boolean;
  onToggle: (open: boolean) => void;
}) {
  const [composing, setComposing] = useState(false);
  const [selectionError, setSelectionError] = useState(false);
  const kind = useRef<HTMLSelectElement>(null);
  const direct = useRef<HTMLButtonElement>(null);
  const needsReturnFocus = useRef(false);
  const editId = edit?.item.id;
  useLayoutEffect(() => {
    if (editId) kind.current?.focus();
    else if (needsReturnFocus.current) direct.current?.focus();
    needsReturnFocus.current = !!editId;
    setSelectionError(false);
    setComposing(false);
  }, [editId]);

  const item = edit?.item;
  const tooLong = item != null && [...item.text].length > MAX_CONSTRAINT_TEXT;
  const rangeChanged = item != null && changedRanges.has(item.id);
  return (
    <details className="writing-conditions" open={open} onToggle={event => onToggle(event.currentTarget.open)}>
      <summary>작성 조건{items.length > 0 && ` · ${items.length}개`}</summary>
      <p className="writing-field-note">메모에서 범위를 선택하거나 직접 입력하세요. 제외로 지정한 문구는 AI에 보내기 전에 가립니다.</p>
      {items.length > 0 && (
        <ul className="condition-list" aria-label="작성 조건 목록">
          {items.map(entry => (
            <li key={entry.id}>
              <div className="condition-row">
                <div className="condition-copy">
                  <div className="condition-heading">
                    <strong>{CONSTRAINT_LABELS[entry.kind]}</strong>
                    <span className="writing-field-note">{entry.range ? "메모 선택 영역" : "직접 입력"}</span>
                  </div>
                  <p className="condition-text">{entry.text}</p>
                  {changedRanges.has(entry.id) && <p className="panel-error" role="status">메모가 바뀌었어요. 범위를 다시 지정해 주세요.</p>}
                </div>
                <div className="writing-actions">
                  <button type="button" disabled={disabled || !!edit} onClick={() => onStart(entry)}>조건 수정</button>
                  <button type="button" disabled={disabled || !!edit} onClick={event => {
                    const row = event.currentTarget.closest("li");
                    const next = row?.nextElementSibling ?? row?.previousElementSibling;
                    onRemove(entry.id);
                    (next?.querySelector("button") ?? direct.current)?.focus();
                  }}>조건 삭제</button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
      {!item && <div className="writing-actions">
        <button ref={direct} type="button" disabled={disabled || items.length >= 32} onClick={() => onStart()}>조건 직접 입력</button>
      </div>}
      {items.length >= 32 && <p className="writing-field-note">작성 조건은 32개까지 저장할 수 있어요.</p>}
      {item && <section className="condition-form" aria-label="작성 조건 편집">
        <div className="writing-field">
          <label htmlFor="writing-constraint-kind">조건 유형</label>
          <select ref={kind} id="writing-constraint-kind" value={item.kind} onChange={event => {
            const value = CONSTRAINT_KINDS.find(kind => kind === event.currentTarget.value);
            if (value) onChange({ ...item, kind: value });
          }}>
            {CONSTRAINT_KINDS.map(kind => <option key={kind} value={kind}>{CONSTRAINT_LABELS[kind]}</option>)}
          </select>
        </div>
        {item.range ? (
          <div>
            <p className="condition-text selected-condition-text" tabIndex={0} aria-label="선택한 메모 범위">{item.text}</p>
            <button type="button" onClick={() => {
              const selection = readSelection();
              setSelectionError(!selection);
              if (selection) onChange({ ...item, ...selection });
            }}>현재 메모 선택으로 교체</button>
            {selectionError && <p className="panel-error" role="alert">먼저 메모에서 범위를 선택해 주세요.</p>}
            {rangeChanged && <p className="panel-error" role="alert">메모가 바뀌었어요. 새 범위를 선택한 뒤 교체해 주세요.</p>}
          </div>
        ) : (
          <div className="writing-field">
            <label htmlFor="writing-constraint-text">조건 내용</label>
            <textarea id="writing-constraint-text" rows={2} value={item.text}
              onCompositionStart={() => setComposing(true)}
              onCompositionEnd={() => setComposing(false)}
              onChange={event => onChange({ ...item, text: event.currentTarget.value })} />
          </div>
        )}
        {tooLong && <p className="panel-error" role="alert">조건은 8,000자까지 입력할 수 있어요.</p>}
        <div className="writing-actions">
          <button type="button" disabled={disabled || composing || !item.text.trim() || tooLong || rangeChanged}
            onClick={onApply}>{edit.editing ? "조건 변경" : "조건에 추가"}</button>
          <button type="button" disabled={composing} onClick={onCancel}>조건 편집 취소</button>
        </div>
      </section>}
    </details>
  );
}
