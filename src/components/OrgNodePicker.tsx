"use client";

import { useId, useMemo, useRef, useState } from "react";

export type OrgNodeType = "ministry" | "governorate" | "city" | "education_directorate" | "exam_venue" | "committee";
export type OrgNodeOption = { id: string; name: string; node_type: OrgNodeType; parent_id: string | null; path?: string };

type PickerBase = {
  label: string;
  nodes: OrgNodeOption[];
  options: OrgNodeOption[];
  disabled?: boolean;
  required?: boolean;
  placeholder?: string;
};
type SinglePickerProps = PickerBase & {
  multiple?: false;
  value: string;
  onChange: (value: string) => void;
};
type MultiplePickerProps = PickerBase & {
  multiple: true;
  value: string[];
  onChange: (value: string[]) => void;
};
type Props = SinglePickerProps | MultiplePickerProps;

const NODE_LABELS: Record<OrgNodeType, string> = {
  ministry: "الوزارة",
  governorate: "المحافظة",
  city: "المدينة",
  education_directorate: "الإدارة التعليمية",
  exam_venue: "المقر",
  committee: "اللجنة",
};

function nodePath(node: OrgNodeOption, nodesById: Map<string, OrgNodeOption>) {
  if (node.path) return node.path;
  const path = [node];
  let parent = node.parent_id ? nodesById.get(node.parent_id) : undefined;
  while (parent && path.length < 8) {
    path.unshift(parent);
    parent = parent.parent_id ? nodesById.get(parent.parent_id) : undefined;
  }
  return path.map((item) => `${NODE_LABELS[item.node_type]} · ${item.name}`).join(" / ");
}

export function OrgNodePicker(props: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const searchId = useId();
  const [query, setQuery] = useState("");
  const nodesById = useMemo(() => new Map(props.nodes.map((node) => [node.id, node])), [props.nodes]);
  const paths = useMemo(() => new Map(props.options.map((node) => [node.id, nodePath(node, nodesById)])), [nodesById, props.options]);
  const filteredOptions = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase("ar");
    return props.options.filter((node) => !needle || paths.get(node.id)?.toLocaleLowerCase("ar").includes(needle));
  }, [paths, props.options, query]);
  const selectedIds = props.multiple ? props.value : props.value ? [props.value] : [];
  const selectedOptions = props.options.filter((node) => selectedIds.includes(node.id));
  const selectedLabel = props.multiple
    ? selectedOptions.length ? `تم اختيار ${selectedOptions.length} لجنة` : props.placeholder ?? "اختر من القائمة"
    : selectedOptions[0] ? paths.get(selectedOptions[0].id) : props.placeholder ?? "اختر النطاق";

  function openPicker() {
    setQuery("");
    dialogRef.current?.showModal();
  }

  function choose(nodeId: string) {
    if (props.multiple) {
      props.onChange(props.value.includes(nodeId)
        ? props.value.filter((id) => id !== nodeId)
        : [...props.value, nodeId]);
      return;
    }
    props.onChange(nodeId);
    dialogRef.current?.close();
  }

  return (
    <div className="org-node-picker">
      <button
        className="field org-node-picker-trigger"
        type="button"
        onClick={openPicker}
        disabled={props.disabled}
        aria-haspopup="dialog"
        aria-label={props.label}
        aria-required={props.required}
      >
        <span className={selectedOptions.length ? "" : "text-muted"}>{selectedLabel}</span>
        <span className="org-node-picker-chevron" aria-hidden="true">⌄</span>
      </button>
      <dialog ref={dialogRef} className="org-node-picker-dialog" aria-label={props.label}>
        <div className="org-node-picker-header">
          <div>
            <h2>{props.label}</h2>
            <p>{props.options.length} خيار متاح</p>
          </div>
          <button className="org-node-picker-close" type="button" onClick={() => dialogRef.current?.close()} aria-label="إغلاق">×</button>
        </div>
        <label className="sr-only" htmlFor={searchId}>بحث في النطاقات</label>
        <input
          id={searchId}
          className="field"
          type="search"
          autoComplete="off"
          autoFocus
          placeholder="ابحث بالاسم أو المحافظة أو المدينة"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <div className="org-node-picker-results" role={props.multiple ? "group" : "listbox"} aria-label={props.label}>
          {filteredOptions.map((node) => {
            const selected = selectedIds.includes(node.id);
            return props.multiple ? (
              <label key={node.id} className={`org-node-picker-option ${selected ? "org-node-picker-option-selected" : ""}`}>
                <input type="checkbox" checked={selected} onChange={() => choose(node.id)} />
                <span>
                  <strong>{node.name}</strong>
                  <small>{paths.get(node.id)}</small>
                </span>
              </label>
            ) : (
              <button
                key={node.id}
                className={`org-node-picker-option ${selected ? "org-node-picker-option-selected" : ""}`}
                type="button"
                role="option"
                aria-selected={selected}
                onClick={() => choose(node.id)}
              >
                <span>
                  <strong>{node.name}</strong>
                  <small>{paths.get(node.id)}</small>
                </span>
                {selected && <span className="org-node-picker-check" aria-hidden="true">✓</span>}
              </button>
            );
          })}
          {!filteredOptions.length && <p className="org-node-picker-empty">لا توجد نتائج مطابقة</p>}
        </div>
        {props.multiple && <div className="org-node-picker-footer">
          <span>{props.value.length} لجنة محددة</span>
          <button className="btn btn-primary" type="button" onClick={() => dialogRef.current?.close()}>تم</button>
        </div>}
      </dialog>
    </div>
  );
}
