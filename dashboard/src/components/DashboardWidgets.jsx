import { useEffect, useRef, useState } from "react";
import {
  formatArgentineDate,
  parseArgentineDate,
} from "../utils/dashboardUtils.js";

export function ArgentineDateInput({
  label,
  value,
  onChange,
  disabled = false,
  hint,
}) {
  const calendarInputRef = useRef(null);
  const calendarValue = /^\d{4}-\d{2}-\d{2}$/.test(String(value ?? ""))
    ? String(value)
    : "";
  const [draft, setDraft] = useState(
    formatArgentineDate(value) === "—" ? "" : formatArgentineDate(value),
  );

  useEffect(() => {
    setDraft(formatArgentineDate(value) === "—" ? "" : formatArgentineDate(value));
  }, [value]);

  const openCalendar = () => {
    const calendarInput = calendarInputRef.current;
    if (!calendarInput || disabled) return;
    if (typeof calendarInput.showPicker === "function") {
      try {
        calendarInput.showPicker();
        return;
      } catch {
        calendarInput.focus();
      }
    }
    calendarInput.click();
  };

  return (
    <label>
      {label}
      <span className="argentine-date-control">
        <input
          className="argentine-date-text"
          type="text"
          inputMode="numeric"
          placeholder="dd/mm/aaaa"
          value={draft}
          onChange={(event) => {
            const nextValue = event.target.value;
            setDraft(nextValue);
            if (!nextValue.trim()) {
              onChange("");
              return;
            }
            const parsed = parseArgentineDate(nextValue);
            if (parsed) onChange(parsed);
          }}
          onBlur={() => {
            if (draft && !parseArgentineDate(draft)) {
              setDraft(formatArgentineDate(value) === "—" ? "" : formatArgentineDate(value));
            }
          }}
          disabled={disabled}
          aria-label={`${label} (dd/mm/aaaa)`}
        />
        <button
          className="argentine-date-calendar-button"
          type="button"
          onClick={openCalendar}
          disabled={disabled}
          aria-label={`Abrir calendario para ${label.toLocaleLowerCase("es-AR")}`}
          title="Abrir calendario"
        >
          <span aria-hidden="true">▦</span>
        </button>
        <input
          ref={calendarInputRef}
          className="argentine-date-calendar"
          type="date"
          value={calendarValue}
          onChange={(event) => {
            const nextValue = event.target.value;
            setDraft(nextValue ? formatArgentineDate(nextValue) : "");
            onChange(nextValue);
          }}
          disabled={disabled}
          tabIndex={-1}
          aria-hidden="true"
        />
      </span>
      {hint && <small>{hint}</small>}
    </label>
  );
}

export function KpiCard({ label, value, icon, tone = "indigo" }) {
  return (
    <article className={`card kpi-card ${tone}`}>
      <span className="kpi-icon">{icon}</span>
      <span>{label}</span>
      <strong>{value}</strong>
    </article>
  );
}

export function ControlAnswerInput({ control, value, onChange }) {
  if (control.value_type === "date") {
    return (
      <ArgentineDateInput
        label={`${control.label}${control.is_required ? " *" : ""}`}
        value={value ?? ""}
        onChange={onChange}
      />
    );
  }
  return (
    <label key={control.id}>
      {control.label}{control.is_required ? " *" : ""}
      {control.value_type === "boolean" ? (
        <select value={value ?? ""} onChange={(event) => onChange(event.target.value)}>
          <option value="">Seleccionar</option>
          <option value="true">Sí / Conforme</option>
          <option value="false">No / No conforme</option>
        </select>
      ) : (
        <input
          type="text"
          value={value ?? ""}
          maxLength={control.value_type === "text" ? 2000 : undefined}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </label>
  );
}

export function KpiBreakdown({ title, items, labelKey, valueKey }) {
  const maximum = Math.max(1, ...items.map((item) => Number(item[valueKey] ?? 0)));
  return (
    <article className="card kpi-breakdown">
      <h2>{title}</h2>
      {items.length > 0 ? items.map((item, index) => {
        const value = Number(item[valueKey] ?? 0);
        return (
          <div className="kpi-breakdown-row" key={`${item[labelKey]}-${index}`}>
            <div><span>{item[labelKey]}</span><strong>{value}</strong></div>
            <div className="kpi-bar-track"><span style={{ width: `${(value / maximum) * 100}%` }} /></div>
          </div>
        );
      }) : <p className="table-empty">Sin datos para el período.</p>}
    </article>
  );
}

export function ValidationCard({ label, valid, date }) {
  return (
    <div className={`validation-card ${valid ? "valid" : "invalid"}`}>
      <span>{valid ? "✓" : "!"}</span>
      <div><strong>{label}</strong><small>{date || "Sin vencimiento cargado"}</small></div>
      <b>{valid ? "VIGENTE" : "BLOQUEADO"}</b>
    </div>
  );
}

export function LegalDocumentCheck({
  routeId,
  label,
  date,
  value,
  onChange,
  disabled,
  disabledReason,
}) {
  const status = value === true ? "valid" : value === false ? "invalid" : "pending";
  return (
    <div className={`validation-card ${status}`}>
      <span>{value === true ? "✓" : value === false ? "✕" : "?"}</span>
      <div>
        <strong>{label}</strong>
        <small>{date || "Sin vencimiento cargado"}</small>
        <div className="legal-check-options" role="radiogroup" aria-label={`Control de ${label}`}>
          <label><input type="radio" name={`legal-${routeId}-${label}`} checked={value === true} disabled={disabled} onChange={() => onChange(true)} /> Conforme</label>
          <label><input type="radio" name={`legal-${routeId}-${label}`} checked={value === false} disabled={disabled} onChange={() => onChange(false)} /> No conforme</label>
        </div>
        {disabled && disabledReason && <small className="legal-check-lock-reason">{disabledReason}</small>}
      </div>
    </div>
  );
}
