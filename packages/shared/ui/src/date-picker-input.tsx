"use client"

import { CalendarIcon } from "lucide-react"
import type { Locale } from "react-day-picker"
import { Button } from "./button"
import { Calendar } from "./calendar"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "./popover"
import { cn } from "./cn"

function parseDateInput(value: string | null | undefined): Date | undefined {
  if (!value) return undefined
  const parts = value.split("-")
  if (parts.length !== 3) return undefined
  const [year, month, day] = parts.map((part) => Number(part))
  if (!year || !month || !day) return undefined
  const date = new Date(year, month - 1, day)
  if (Number.isNaN(date.getTime())) return undefined
  return date
}

function formatDateInput(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, "0")
  const day = String(date.getDate()).padStart(2, "0")
  return `${year}-${month}-${day}`
}

interface DatePickerInputProps {
  id?: string
  /** The date as `YYYY-MM-DD`, or "" for none. */
  value: string
  onChange: (value: string) => void
  placeholder?: string
  name?: string
  disabled?: boolean
  className?: string
  /** The calendar's locale (a date-fns locale). Defaults to US English. */
  locale?: Locale
  /** Shown when there's no value and no `placeholder`. Apps pass a translation. */
  pickDateLabel?: string
  /** Turns the `YYYY-MM-DD` value into the text on the button. Apps pass their own date formatter. */
  formatDate?: (value: string) => string
}

function DatePickerInput({
  id,
  value,
  onChange,
  placeholder,
  name,
  disabled = false,
  className,
  locale,
  pickDateLabel = "Pick a date",
  formatDate,
}: DatePickerInputProps) {
  const selected = parseDateInput(value)
  const displayValue = value
    ? formatDate
      ? formatDate(value)
      : (selected?.toLocaleDateString(locale?.code) ?? value)
    : null

  return (
    <div className={className}>
      {name ? <input type="hidden" name={name} value={value} /> : null}
      <Popover>
        <PopoverTrigger asChild>
          <Button
            id={id}
            type="button"
            variant="outline"
            disabled={disabled}
            className={cn(
              "w-full justify-start text-left font-normal",
              !value && "text-muted-foreground"
            )}
          >
            <CalendarIcon className="mr-2 h-4 w-4" />
            {displayValue ?? placeholder ?? pickDateLabel}
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-auto p-0" align="start">
          <Calendar
            mode="single"
            locale={locale}
            selected={selected}
            onSelect={(date) => onChange(date ? formatDateInput(date) : "")}
            className="rounded-lg border"
          />
        </PopoverContent>
      </Popover>
    </div>
  )
}

export { DatePickerInput, type DatePickerInputProps }
