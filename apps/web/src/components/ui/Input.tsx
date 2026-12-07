"use client";

import type {
  InputHTMLAttributes,
  SelectHTMLAttributes,
  TextareaHTMLAttributes,
} from "react";

const FIELD_BASE =
  "w-full rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-950 placeholder:text-zinc-400 transition-colors focus:border-blue-600 focus:outline-none focus:ring-1 focus:ring-blue-600 disabled:bg-zinc-100 disabled:text-zinc-500";

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  error?: string;
  hint?: string;
}

export function Input({
  label,
  error,
  hint,
  id,
  className = "",
  ...props
}: InputProps) {
  return (
    <div className="space-y-1">
      {label ? (
        <label
          htmlFor={id}
          className="block text-xs font-medium text-zinc-700"
        >
          {label}
        </label>
      ) : null}
      <input
        id={id}
        className={`${FIELD_BASE} h-9 ${error ? "border-rose-300 focus:border-rose-500 focus:ring-rose-500" : ""} ${className}`}
        {...props}
      />
      {error ? (
        <p className="text-xs text-rose-600">{error}</p>
      ) : hint ? (
        <p className="text-xs text-zinc-500">{hint}</p>
      ) : null}
    </div>
  );
}

export interface TextareaProps
  extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  label?: string;
  error?: string;
  hint?: string;
}

export function Textarea({
  label,
  error,
  hint,
  id,
  className = "",
  ...props
}: TextareaProps) {
  return (
    <div className="space-y-1">
      {label ? (
        <label
          htmlFor={id}
          className="block text-xs font-medium text-zinc-700"
        >
          {label}
        </label>
      ) : null}
      <textarea
        id={id}
        className={`${FIELD_BASE} py-2 ${error ? "border-rose-300 focus:border-rose-500 focus:ring-rose-500" : ""} ${className}`}
        {...props}
      />
      {error ? (
        <p className="text-xs text-rose-600">{error}</p>
      ) : hint ? (
        <p className="text-xs text-zinc-500">{hint}</p>
      ) : null}
    </div>
  );
}

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  label?: string;
  error?: string;
}

export function Select({
  label,
  error,
  id,
  className = "",
  children,
  ...props
}: SelectProps) {
  return (
    <div className="space-y-1">
      {label ? (
        <label
          htmlFor={id}
          className="block text-xs font-medium text-zinc-700"
        >
          {label}
        </label>
      ) : null}
      <select
        id={id}
        className={`${FIELD_BASE} h-9 ${error ? "border-rose-300 focus:border-rose-500 focus:ring-rose-500" : ""} ${className}`}
        {...props}
      >
        {children}
      </select>
      {error ? <p className="text-xs text-rose-600">{error}</p> : null}
    </div>
  );
}
